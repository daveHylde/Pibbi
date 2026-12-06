import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	type Base,
	conversation,
	fastForwarded,
	type Gate,
	gateCommand,
	gateSettings,
	isCode,
	judge,
	LIMITS,
	mergeAdjusted,
	nextStep,
	overall,
	QUICK_TEST_TIMEOUT_MS,
	type Review,
	type Reviewer,
	reviewersFor,
	snapshot,
	taskStart,
	type Verdict,
} from "./lib.ts";
import { execGroup } from "../group-exec.ts";
import { USAGE_EVENT } from "../usage-stats.ts";

// Verify/review gate. It runs automatically when the agent calls `task_done` and the task left a diff, with or
// without a todo plan; no diff skips it silently. `/verify` runs the same gate on demand. The repo's
// `.pi/settings.json` `pibbi.verifyGate.mode` picks the review: light (default; one combined LightReviewer, 1 round,
// plus the repo's `quickTest` on the changed files when set), full (Verifier, CorrectnessReviewer and SpecReviewer in
// parallel, up to 2 rounds) or off. verify_gate and `/verify full` always run full.
// Every round ends in one verdict (passed, problems found, not verified), posted through `conclude`. Autoship calls the blocking `verify_gate` tool before pushing: it
// reviews the whole branch (from its fork point off the default branch) in the given repo and returns the findings as
// the tool result, so the agent fixes and calls it again inside the same turn. For every git repo touched during the task
// (session cwd, edit/write targets, `cd` targets in bash — so `wt` worktrees count), diff a
// snapshot of the working tree (the repo's base) against one taken now. The base is taken when the repo is
// first seen, moves to the reviewed state when the repo passes a round (checkpoint), and is carried over
// fast-forwards and merges made since, so `git pull` / `git merge origin/main` is not reviewed as the task's work.
// That catches uncommitted work and commits made during the task (across prompts), but not changes
// that were already lying around before it. Failures/findings go back to the main agent, which fixes and calls
// task_done again. A timed-out or throttled reviewer makes the round not verified: reported to the user, nothing to
// fix, and the repo stays unchecked so a later /verify reviews it.
// The SpecReviewer sees only the user's requests since the repo's base was taken or checkpointed.
// The task (and its snapshots) ends when a round passes or task_done finds nothing new to check.
// Reviewer findings can be dismissed by calling task_done unchanged; a Verifier failure cannot — closing
// with one unresolved ends the task with a warning to the user, not a silent close. After the round cap (LIMITS) of failed
// rounds the gate also ends the task and hands the findings to the user. Either way state is reset, never stuck.
// shortcut: work never verified (no gate run passed) keeps its snapshots, so the next gate run or /verify reviews it too; add a reset command if that bites.
const CD = /(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;

// `tests`: the changed code files that still exist, the quickTest's arguments.
type Change = { root: string; base: string; files: string[]; tests: string[]; review: Review; reviewers: Reviewer[]; quickTest?: string; state: string; head?: string; since?: string };

// `exec` runs quickTest and the fixed gate in their own process group (tests stub it).
export default function verifyGate(pi: ExtensionAPI, exec = execGroup) {
	let rounds = 0;
	let prompt = "";
	let running = false;
	let done = false; // set by task_done when the gate should auto-run, consumed when the agent settles
	const bases = new Map<string, Base>(); // repo root -> working-tree snapshot (and HEAD) when first seen or last passed
	const checked = new Map<string, string>(); // repo root -> snapshot the gate last ran on
	const failing = new Set<string>(); // repo roots whose last Verifier run did not pass

	// pi.exec has no env option, so env vars go through `env`.
	const git = async (cwd: string, args: string[], env: Record<string, string> = {}) => {
		const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
		const r = await pi.exec("env", [...vars, "git", ...args], { cwd, timeout: 60_000 }).catch(() => undefined);
		return r?.code === 0 ? r.stdout.trim() : undefined;
	};
	const snap = (root: string) => snapshot((args, env) => git(root, args, env));

	// Record the repo containing `dir` (if any) with its working-tree snapshot, once per prompt.
	let notify = (_msg: string) => {};
	async function track(dir: string, ctx: ExtensionContext) {
		const root = await git(dir, ["rev-parse", "--show-toplevel"]);
		if (!root || bases.has(root)) return;
		const tree = await snap(root);
		if (tree) bases.set(root, { tree, head: await git(root, ["rev-parse", "HEAD"]), since: taskStart(ctx.sessionManager.getBranch()) });
		else notify(`verify-gate: could not snapshot ${root}; changes there will not be checked`);
	}

	// `force` (verify_gate, `/verify full`) overrides each repo's configured mode. `off` lists repos skipped as off.
	async function changes(only?: string, force?: Review, off: string[] = []): Promise<Change[]> {
		const out: Change[] = [];
		for (const [root, stored] of bases) {
			if (only && root !== only) continue;
			const settings = gateSettings(await readFile(join(root, ".pi", "settings.json"), "utf8").catch(() => undefined));
			const review = force ?? settings.mode;
			if (review === "off") {
				off.push(root);
				continue;
			}
			const g = (args: string[], env?: Record<string, string>) => git(root, args, env);
			const b = await fastForwarded(g, stored);
			bases.set(root, b);
			const state = await snap(root);
			if (!state) notify(`verify-gate: could not snapshot ${root}; skipped`);
			if (!state || state === b.tree || checked.get(root) === state) continue;
			const base = await mergeAdjusted(g, b.tree, b.head);
			const changed = ((await git(root, ["diff", "--name-only", base, state])) ?? "").split("\n").filter(Boolean);
			const reviewers = reviewersFor(changed, review);
			const code = changed.filter(isCode);
			const files = code.length > 0 ? code : changed;
			const kept = ((await git(root, ["diff", "--name-only", "--diff-filter=d", base, state])) ?? "").split("\n").filter(Boolean);
			const tests = kept.filter(isCode);
			if (reviewers.length > 0) out.push({ root, base, files, tests, review, reviewers, quickTest: settings.quickTest, state, head: await git(root, ["rev-parse", "HEAD"]), since: b.since });
		}
		return out;
	}

	// Spawn one subagent through pi-subagents' cross-extension RPC and await its final text.
	function runAgent(type: string, task: string, cwd: string, timeoutMs: number): Promise<string> {
		return new Promise((resolveText) => {
			let id: string | undefined;
			const early = new Map<string, any>();
			const offs: Array<() => void> = [];
			let finished = false;
			const done = (text: string) => {
				if (finished) return;
				finished = true;
				clearTimeout(timer);
				for (const off of offs) off();
				resolveText(text);
			};
			const timer = setTimeout(() => {
				// Report the timeout before stopping: the stop's own failed event would otherwise win as "no output".
				done(`(${type} timed out after ${timeoutMs / 60_000} minutes)`);
				if (id !== undefined) pi.events.emit("subagents:rpc:stop", { requestId: randomUUID(), agentId: id });
			}, timeoutMs);
			const settle = (d: any) => {
				// Claim the result so pi-subagents does not also notify the main agent.
				pi.events.emit("subagents:rpc:consume", { requestId: randomUUID(), agentId: d.id });
				done(d.result || `(${type} ${d.status ?? "failed"}: ${d.error ?? "no output"})`);
			};
			const onEnd = (d: any) => {
				if (id === undefined) early.set(d.id, d); // finished before the spawn reply arrived
				else if (d.id === id) settle(d);
			};
			offs.push(pi.events.on("subagents:completed", onEnd), pi.events.on("subagents:failed", onEnd));
			const requestId = randomUUID();
			offs.push(
				pi.events.on(`subagents:rpc:spawn:reply:${requestId}`, (r: any) => {
					if (!r.success) return done(`(${type} could not start: ${r.error})`);
					id = r.data.id;
					if (early.has(id!)) settle({ ...early.get(id!), id });
				}),
			);
			pi.events.emit("subagents:rpc:spawn", {
				requestId,
				type,
				prompt: task,
				options: { description: `verify-gate ${type}`, cwd, maxTurns: 40 },
			});
		});
	}

	// Run the repo's fixed gate, read from the task's base snapshot so the agent cannot weaken it mid-task.
	// No config: undefined, and the Verifier picks the commands as before.
	async function runGate(c: Change): Promise<Gate | undefined> {
		let command: string | undefined;
		try {
			command = gateCommand(await git(c.root, ["show", `${c.base}:.pi/verify-gate.json`]));
		} catch (e) {
			return { command: ".pi/verify-gate.json", ok: false, code: 1, output: `invalid config: ${(e as Error).message}` };
		}
		if (command === undefined) return undefined;
		return run(command, [], c.root, LIMITS.full.timeoutMs);
	}

	// The light review's quickTest: the repo's command with the changed code files as its arguments (`"$@"`).
	// No config or no code files: undefined, no test runs.
	async function runQuick(c: Change): Promise<Gate | undefined> {
		if (!c.quickTest || c.tests.length === 0) return undefined;
		return run(c.quickTest, c.tests, c.root, QUICK_TEST_TIMEOUT_MS);
	}

	async function run(command: string, files: string[], cwd: string, timeout: number): Promise<Gate> {
		const args = files.length > 0 ? ["-c", `${command} "$@"`, "quick-test", ...files] : ["-c", command];
		const r = await exec("bash", args, { cwd, timeout });
		const out = `${r.stdout}\n${r.stderr}`.trim();
		const output = (r.killed ? `(killed after ${timeout / 60_000} minutes)\n` : "") + (out.length > 4000 ? `…${out.slice(-4000)}` : out);
		return { command, ok: !r.killed && r.code === 0, code: r.code, output, killed: r.killed };
	}

	// Collapsed: the short summary (or the content itself when it is already short). Expanded: everything the agent got.
	pi.registerMessageRenderer("verify-gate", (message, { expanded }, theme) => {
		const summary = (message.details as { summary?: string } | undefined)?.summary;
		const full = typeof message.content === "string" ? message.content : "";
		const text = expanded || !summary ? full : `${summary}\n${theme.fg("dim", "(expand for the full reports)")}`;
		const box = new Box(1, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(text, 0, 0));
		return box;
	});

	pi.registerTool({
		name: "task_done",
		label: "Task done",
		description:
			"Declare the current coding task completely finished. If the task left a diff, the verify gate reviews it once this turn ends: by default one combined light reviewer (correctness and spec); repos can configure full review or none.",
		promptSnippet: "Declare a coding task finished (the verify gate then reviews any diff it left)",
		promptGuidelines: [
			"Call task_done once, at the end of the turn, when a coding task is fully finished: every requested change made and nothing left to ask the user. Do not call it for read-only answers, partial progress, or when stopping to ask a question. The verify gate then reviews whatever the task changed; with no diff it is skipped. After fixing verify-gate findings, call it again.",
		],
		parameters: Type.Object({}),
		async execute() {
			done = true;
			return { content: [{ type: "text", text: "Noted. The verify gate reviews any diff when this turn ends." }], details: undefined };
		},
	});

	pi.registerCommand("verify", {
		description: "Run the verify gate (the repo's mode; `full`: Verifier, CorrectnessReviewer and SpecReviewer) on the changes not yet verified",
		handler: async (args, ctx) => {
			await ctx.waitForIdle();
			if (running) return ctx.ui.notify("verify-gate: already running", "warning");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
			await gate(ctx, true, undefined, args.trim() === "full" ? "full" : undefined);
		},
	});

	pi.on("before_agent_start", async (event: any, ctx) => {
		if (event.messageType === "custom") return; // our own feedback turn
		done = false;
		prompt = String(event.prompt ?? "").slice(0, 4000);
		if (ctx.hasUI) {
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
		}
	});

	pi.on("tool_call", async (event: any, ctx) => {
		if (!ctx.hasUI) return;
		const input = event.input ?? {};
		const dirs: string[] = [];
		if ((event.toolName === "edit" || event.toolName === "write") && typeof input.path === "string") {
			dirs.push(dirname(resolve(ctx.cwd, input.path)));
		} else if (event.toolName === "bash" && typeof input.command === "string") {
			for (const m of input.command.matchAll(CD)) {
				const p = m[1].replace(/^["']|["']$/g, "").replace(/^~(?=\/|$)/, process.env.HOME ?? "~");
				dirs.push(isAbsolute(p) ? p : resolve(ctx.cwd, p));
			}
		}
		for (const d of dirs) await track(d, ctx);
	});

	pi.on("agent_settled", async (event: any, ctx) => {
		if (event.aborted || running || !ctx.hasUI || !ctx.isIdle() || ctx.hasPendingMessages() || !done) return;
		done = false;
		await gate(ctx, false);
	});

	pi.registerTool({
		name: "verify_gate",
		label: "Verify gate",
		description:
			"Run the full verify gate (Verifier, CorrectnessReviewer and SpecReviewer) on everything the current branch of a repo changed since it forked from the default branch, and wait for the result. Used by autoship before pushing.",
		promptSnippet: "Run the verify gate on a branch and wait for the result (autoship calls it before pushing)",
		parameters: Type.Object({ path: Type.String({ description: "Any path inside the repo/worktree being shipped" }) }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const text = (s: string) => ({ content: [{ type: "text" as const, text: s }], details: undefined });
			if (running) return text("verify-gate: already running; wait for it and call verify_gate again.");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			const root = await git(resolve(ctx.cwd, params.path), ["rev-parse", "--show-toplevel"]);
			if (!root) return text(`verify-gate: ${params.path} is not inside a git repo.`);
			if (rounds === 0 || !bases.has(root)) {
				// A new ship check (or a repo no earlier round tracked): review the whole branch, not just this session's changes.
				const upstream = (await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])) ?? "origin/main";
				const fork = await git(root, ["merge-base", "HEAD", upstream]);
				const tree = fork && (await git(root, ["rev-parse", `${fork}^{tree}`]));
				if (!tree) return text(`verify-gate: could not find where ${root} forked from ${upstream}.`);
				bases.set(root, { tree, head: fork });
				checked.delete(root);
			}
			return text((await gate(ctx, false, root, "full")) ?? "verify-gate: no changes on this branch to verify — passed.");
		},
	});

	// One gate round over every tracked repo with unchecked changes. `manual` (/verify) only changes the empty case.
	// With `only` (verify_gate), it checks just that repo and returns the result instead of posting it as a message.
	// `force` overrides the repos' configured modes.
	async function gate(ctx: ExtensionContext, manual: boolean, only?: string, force?: Review): Promise<string | undefined> {
		running = true;
		let result: string | undefined;
		const post = (content: string, details?: { summary: string }, trigger = false) => {
			if (only) result = content;
			else pi.sendMessage({ customType: "verify-gate", content, display: true, details }, trigger ? { triggerTurn: true, deliverAs: "followUp" } : undefined);
		};
		// A round started by task_done (not /verify, not verify_gate) also reports the task_done outcome to usage stats.
		const usage = (kind: string, name: string) => pi.events.emit(USAGE_EVENT, { kind, name });
		const fromTask = !manual && !only;
		// The one place a gate verdict leaves the gate.
		const conclude = (verdict: Verdict, content: string, details?: { summary: string }, trigger = false) => {
			usage("verdict", verdict);
			if (fromTask) usage("task_done", verdict);
			post(content, details, trigger);
		};
		// verify_gate (`only`) settles just its repo; other repos' pending reviews and failures stay.
		const endTask = () => {
			for (const m of [bases, checked]) only ? m.delete(only) : m.clear();
			only ? failing.delete(only) : failing.clear();
			rounds = 0;
		};
		const failingHere = () => (only ? [...failing].filter((r) => r === only) : [...failing]);
		// Shown to the user only; no turn is triggered, so the agent cannot talk its way past it.
		const stillFailing = () => {
			const repos = failingHere().join(", ");
			endTask();
			conclude(
				"problems found",
				only
					? `verify-gate: NOT VERIFIED — the Verifier still fails in ${repos}. Do not push or merge; stop and report this to the user as a blocker.`
					: `verify-gate: task closed NOT VERIFIED — the Verifier still fails in ${repos}. The agent closed it without fixing that; check it yourself.`,
			);
		};
		try {
			const off: string[] = [];
			const todo = await changes(only, force, off);
			if (todo.length === 0) {
				if (manual) ctx.ui.notify(off.length > 0 ? "verify-gate: off for this repo (pibbi.verifyGate.mode); /verify full still runs" : "verify-gate: no unverified changes", "info");
				if (failingHere().length > 0) stillFailing();
				else {
					if (fromTask) usage("task_done", off.length > 0 ? "gate off" : "no diff");
					// A repo with the gate off keeps its base, so a later `/verify full` reviews the task's work.
					if (off.length === 0) endTask();
				}
				return result;
			}
			rounds++;
			// A round with any full repo gets the full round cap.
			const review: Review = todo.some((c) => c.review === "full") ? "full" : "light";
			ctx.ui.setStatus("verify-gate", `verify-gate: ${review} round ${rounds} on ${todo.length} repo(s)…`);

			const branch = ctx.sessionManager.getBranch();
			const reports = await Promise.all(
				todo.map(async (c) => {
					checked.set(c.root, c.state);
					const history = conversation(branch, 6000, c.since);
					const scope = `Repo ${c.root}. The change is \`git diff ${c.base} ${c.state}\` (two tree snapshots: before this task or its last passed review, and now; the working tree matches the second). Ignore other uncommitted changes — they predate the task. Changed files: ${c.files.join(", ")}.`;
					const ending = "Do not modify files. End with exactly one line: `VERDICT: PASS`, `VERDICT: FAIL` or `VERDICT: UNVERIFIABLE`.";
					const findings = "End with exactly one line: `FINDINGS: NONE` or `FINDINGS: <count>`.";
					let gate: Gate | undefined;
					let quick: Gate | undefined;
					const spec = `Spec — the user's request:\n"""\n${prompt}\n"""\nThe user's messages since this change began, oldest first. Decisions the user made here (including answers to clarifying questions) are part of the spec:\n"""\n${history}\n"""\nThese requests may concern other repos: judge only what belongs in this repo, and never report a request as missing when the change it asks for belongs to another repo.`;
					const timeout = LIMITS[c.review].timeoutMs;
					const tasks: Record<Reviewer, () => Promise<string>> = {
						// The quickTest runs first, so the reviewer reads its result instead of running tests itself.
						LightReviewer: async () => {
							quick = await runQuick(c);
							const tests = quick
								? `The repo's quickTest \`${quick.command}\` already ran on the changed files and ${quick.killed ? `was killed after ${QUICK_TEST_TIMEOUT_MS / 60_000} minutes` : `exited ${quick.code}`}:\n\`\`\`\n${quick.output}\n\`\`\`\nReport its failures as findings; do not rerun it.`
								: "No tests ran; do not run any.";
							return runAgent("LightReviewer", `${scope}\nReview correctness and spec in one pass. Report only real problems, not style.\n${tests}\n${spec}\n${findings}`, c.root, timeout);
						},
						// The fixed gate runs before the Verifier so the two never run the test suite at the same time.
						Verifier: async () => {
							gate = await runGate(c);
							const task = gate
								? `${scope}\nThe repo's fixed gate \`${gate.command}\` already ran and exited ${gate.code}; do not rerun it. Run only checks it does not cover that exercise the changed code. ${ending}`
								: `${scope}\nRun this repo's real gate (tests, type-check, lint, build) and any check that exercises the changed code. ${ending}`;
							return runAgent("Verifier", task, c.root, timeout);
						},
						CorrectnessReviewer: () => runAgent("CorrectnessReviewer", `${scope}\nReview correctness, safety and edge cases. Report only real problems, not style. ${findings}`, c.root, timeout),
						SpecReviewer: () => runAgent("SpecReviewer", `${scope}\n${spec}\n${findings}`, c.root, timeout),
					};
					const texts = await Promise.all(c.reviewers.map((r) => tasks[r]()));
					const reports = Object.fromEntries(c.reviewers.map((r, i) => [r, texts[i]])) as Partial<Record<Reviewer, string>>;
					const j = judge(reports, gate, quick);
					// Checkpoint: the next round reviews only what changes after this passed state, against later requests.
					if (j.verdict === "passed") bases.set(c.root, { tree: c.state, head: c.head, since: branch.at(-1)?.id });
					// Not verified: nothing was judged, so a later /verify reviews the same state again.
					if (j.verdict === "not verified") checked.delete(c.root);
					if (j.verifierOk === true) failing.delete(c.root);
					else if (j.verifierOk === false) failing.add(c.root);
					const quickStatus = quick ? [`quickTest ${quick.killed ? "not verified (timed out)" : quick.ok ? "pass" : `FAIL (exit ${quick.code})`}`] : [];
					const status = [...(gate ? [`Gate ${j.gateOk ? "pass" : `FAIL (exit ${gate.code})`}`] : []), ...quickStatus, ...c.reviewers.map((r) => `${r} ${j.status[r]}`)].join(" · ");
					const gateText = [gate && ["Gate", gate], quick && ["quickTest", quick]]
						.filter((x): x is [string, Gate] => !!x)
						.map(([name, g]) => `#### ${name} \`${g.command}\` (exit ${g.code})\n\`\`\`\n${g.output}\n\`\`\`\n\n`)
						.join("");
					const sections = c.reviewers.map((r) => `#### ${r === "SpecReviewer" ? "SpecReviewer (standards + spec)" : r}\n${reports[r]}`).join("\n\n");
					return { verdict: j.verdict, line: `${c.root}: ${status}`, text: `### ${c.root}\n${status}\n\n${gateText}${sections}` };
				}),
			);

			const verdict = overall(reports.map((r) => r.verdict));
			const body = reports.map((r) => r.text).join("\n\n");
			const header = `verify-gate round ${rounds}: ${verdict}`;
			// Shown collapsed in the terminal; the full reports stay in `content` for the agent and the expanded view.
			const summary = (head: string) => [head, ...reports.map((r) => `  ${r.line}`)].join("\n");
			const step = nextStep(verdict, rounds, review);
			if ((step === "done" || step === "not verified") && failingHere().length > 0) {
				stillFailing(); // another repo's earlier Verifier failure is unresolved
				return result;
			}
			if (step === "done") {
				endTask();
				conclude(verdict, only ? `${summary(header)}\nPassed: go ahead and push.` : summary(header));
				return result;
			}
			if (step === "not verified") {
				// Nothing to fix, so no turn; the unverified repos keep their base for a later /verify.
				rounds = 0;
				const why = "a reviewer or test timed out or was throttled, so this work is not verified";
				const tail = only ? `${why}. Do not push or merge; stop and report this to the user.` : `${why}; run /verify later.`;
				conclude(verdict, `${header} — ${tail}\n\n${body}`, { summary: summary(`${header} — ${tail}`) });
				return result;
			}
			if (step === "stop") {
				endTask(); // handing over: the user decides; a later task starts fresh
				const cap = LIMITS[review].rounds;
				const after = `stopping after ${cap} round${cap === 1 ? "" : "s"}`;
				const stop = only ? `${after}; do not push or merge, stop and report the findings to the user as a blocker` : `${after}; over to you`;
				conclude(verdict, `${header} — ${stop}.\n\n${body}`, { summary: summary(`${header} — ${stop}.`) });
				return result;
			}
			const again = only ? "call verify_gate again" : "call task_done again";
			const instruction = `Fix the real problems below, then ${again}; the gate will re-check. Reviewer points you judge wrong may be ignored: say why, and ${again} without changing anything. A Verifier failure cannot be dismissed that way — fix it, or stop and tell the user why it cannot be fixed.`;
			conclude(verdict, `${header}\n\n${instruction}\n\n${body}`, { summary: summary(header) }, true);
			return result;
		} finally {
			running = false;
			ctx.ui.setStatus("verify-gate", undefined);
		}
	}
}
