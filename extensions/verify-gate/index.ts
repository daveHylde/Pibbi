import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	type Base,
	CHECK_KEY,
	CHECK_TIMEOUT_MS,
	type CheckConfig,
	checkConfig,
	conversation,
	diffStat,
	fastForwarded,
	findingsOf,
	type Gate,
	gateSettings,
	isCode,
	judge,
	mergeAdjusted,
	nextStep,
	overall,
	PROVE_KEY,
	PROVE_TIMEOUT_MS,
	REVIEW_TIMEOUT_MS,
	type Reviewer,
	reviewersFor,
	snapshot,
	taskStart,
	type Verdict,
} from "./lib.ts";
import { execGroup } from "../group-exec.ts";
import { USAGE_EVENT } from "../usage-stats.ts";

// Verify/review gate. It runs automatically when the agent calls `task_done` and the task left a diff, with or
// without a todo plan; no diff skips it silently. `/verify` runs the same gate on demand. Every round first runs the
// repo's check command (`pibbi.verifyGate.check` in `.pi/settings.json`, captured from the working tree when the
// repo's base is taken, and by verify_gate as committed at the branch's fork point, so the agent cannot weaken it) with the changed code files as `"$@"`. A failing
// check goes straight back to the agent, no reviewer launched, and cannot be dismissed; a timed-out one or none
// configured leaves the round not verified (a docs-only diff runs no check and that is no gap; one whose code changes
// are all deletions runs it with no arguments).
// `pibbi.verifyGate.mode` is on (default; `light` reads as on) or off (task_done skips the gate, /verify still runs).
// The diff's size picks the reviewers (`reviewersFor`): under 50 changed lines in at most 2 code files, one
// CombinedReviewer; anything larger, StandardsReviewer and SpecReviewer in parallel, their reports posted side by
// side, unmerged. Mode `full` (read as on) and `/verify full` force the two. A task gets one review round per repo
// (`reviewed`): main fixes or dismisses the findings, and later rounds run the checks only. A not verified round
// frees it again, so a repo without a check or with a timed-out one is not locked out of review. A failing check loops back
// until it passes or CHECK_ROUNDS rounds have failed it (review-only rounds do not count), then goes to the user.
// The legacy `quickTest` and `.pi/verify-gate.json` still serve as the check, with a deprecation note.
// Prove it works: `pibbi.verifyGate.proveItWorks` names a skill (captured with the check). On verify_gate only, once
// the check ran and passed, one agent (PROVER) follows that skill against the real build, beside the reviewers, and
// ends with its evidence and `VERDICT: PASS` or `VERDICT: FAIL`. Anything but PASS counts as a failing check; a
// timeout is not verified. It runs on every verify_gate round, like the check. Unset, the stage is skipped silently.
// Every round ends in one verdict (passed, problems found, not verified), posted through `conclude`. Each reviewer
// finding (its `<file>:<line> — <short text>` line, `findingsOf`) also goes to usage stats as a `findings` event per
// repo, which /retro reads to propose checks for repeats. Autoship calls the blocking `verify_gate` tool before pushing: it
// reviews the whole branch (from its fork point off the default branch, sized over that diff) in the given repo and returns the findings as
// the tool result, so the agent fixes and calls it again inside the same turn. Each ship (`shipping`) starts with a fresh
// review round even when task_done spent one; its later rounds run the checks only. For every git repo touched during the task
// (session cwd, edit/write targets, `cd` targets in bash — so `wt` worktrees count), diff a
// snapshot of the working tree (the repo's base) against one taken now. The base is taken when the repo is
// first seen, moves to the reviewed state when the repo passes a round (checkpoint), and is carried over
// fast-forwards and merges made since, so `git pull` / `git merge origin/main` is not reviewed as the task's work.
// That catches uncommitted work and commits made during the task (across prompts), but not changes
// that were already lying around before it. Failures/findings go back to the main agent, which fixes and calls
// task_done again. A timed-out or throttled reviewer or check makes the round not verified: reported to the user,
// nothing to fix, and the repo stays unchecked so a later /verify reviews it.
// The SpecReviewer sees only the user's requests since the repo's base was taken or checkpointed.
// The task (and its snapshots) ends when a round passes or task_done finds nothing new to check.
// Reviewer findings can be dismissed by calling task_done unchanged; a check or prove-it-works failure cannot — closing
// with one unresolved ends the task with a warning to the user, not a silent close. After CHECK_ROUNDS rounds with a
// failing check the gate also ends the task and hands the failures to the user. Either way state is reset, never stuck.
// shortcut: work never verified (no gate run passed) keeps its snapshots, so the next gate run or /verify reviews it too; add a reset command if that bites.
const CD = /(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;
// The prove-it-works agent: it must load skills and run the app, so the general agent, told to modify no files.
const PROVER = "general-purpose";

// `code`: any code file changed (deletions too), so the check runs. `tests`: the changed code files that still exist, the
// check's arguments.
type Change = { root: string; base: string; files: string[]; code: boolean; tests: string[]; reviewers: Reviewer[]; check: CheckConfig; state: string; head?: string; since?: string };

// `exec` runs the check in its own process group (tests stub it).
export default function verifyGate(pi: ExtensionAPI, exec = execGroup) {
	let rounds = 0;
	let failedRounds = 0; // rounds whose check or prove-it-works stage failed: the CHECK_ROUNDS cap counts these
	let prompt = "";
	let running = false;
	let done = false; // set by task_done when the gate should auto-run, consumed when the agent settles
	const bases = new Map<string, Base>(); // repo root -> working-tree snapshot (and HEAD) when first seen or last passed
	const checked = new Map<string, string>(); // repo root -> snapshot the gate last ran on
	const failing = new Set<string>(); // repo roots whose last check or prove-it-works run did not pass
	const reviewed = new Set<string>(); // repo roots whose review round this task is spent: later rounds run checks only
	const shipping = new Set<string>(); // repo roots with a verify_gate ship under way: its later rounds keep its base

	// pi.exec has no env option, so env vars go through `env`.
	const git = async (cwd: string, args: string[], env: Record<string, string> = {}) => {
		const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
		const r = await pi.exec("env", [...vars, "git", ...args], { cwd, timeout: 60_000 }).catch(() => undefined);
		return r?.code === 0 ? r.stdout.trim() : undefined;
	};
	const snap = (root: string) => snapshot((args, env) => git(root, args, env));
	// A name that stays the same across worktrees and clones: the origin remote's repo name, else the main worktree's folder.
	const repoName = async (root: string) => {
		const url = await git(root, ["remote", "get-url", "origin"]);
		const common = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
		return basename(url ? url.replace(/\.git$/, "") : common ? dirname(common) : root);
	};
	// The repo's check config as it is now in the working tree, taken with each new base; with `rev`, as committed
	// there, and undefined when neither config file exists at `rev`.
	const readCheck = async (root: string, rev?: string): Promise<CheckConfig | undefined> => {
		const read = (f: string) => (rev ? git(root, ["show", `${rev}:.pi/${f}`]) : readFile(join(root, ".pi", f), "utf8").catch(() => undefined));
		const settings = await read("settings.json");
		const gateFile = await read("verify-gate.json");
		return rev && settings === undefined && gateFile === undefined ? undefined : checkConfig(settings, gateFile);
	};

	// Record the repo containing `dir` (if any) with its working-tree snapshot, once per prompt.
	let notify = (_msg: string) => {};
	async function track(dir: string, ctx: ExtensionContext) {
		const root = await git(dir, ["rev-parse", "--show-toplevel"]);
		if (!root || bases.has(root)) return;
		const tree = await snap(root);
		if (tree) bases.set(root, { tree, head: await git(root, ["rev-parse", "HEAD"]), since: taskStart(ctx.sessionManager.getBranch()), check: await readCheck(root) });
		else notify(`verify-gate: could not snapshot ${root}; changes there will not be checked`);
	}

	// `full` (`/verify full`) forces Standards + Spec; `manual` (/verify) ignores `off`. `off` lists repos skipped as off.
	async function changes(manual: boolean, only?: string, full = false, off: string[] = []): Promise<Change[]> {
		const out: Change[] = [];
		for (const [root, stored] of bases) {
			if (only && root !== only) continue;
			const mode = gateSettings(await readFile(join(root, ".pi", "settings.json"), "utf8").catch(() => undefined)).mode;
			if (mode === "off" && !manual) {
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
			const diff = diffStat((await git(root, ["diff", "--numstat", "-z", "--no-renames", base, state])) ?? "");
			const changed = diff.map((d) => d.file);
			const reviewers = reviewersFor(diff, full || mode === "full");
			const code = changed.filter(isCode);
			const files = code.length > 0 ? code : changed;
			const kept = ((await git(root, ["diff", "--name-only", "--diff-filter=d", base, state])) ?? "").split("\n").filter(Boolean);
			const tests = kept.filter(isCode);
			if (reviewers.length > 0) out.push({ root, base, files, code: code.length > 0, tests, reviewers, check: b.check ?? {}, state, head: await git(root, ["rev-parse", "HEAD"]), since: b.since });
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

	// The repo's check, with the changed code files that still exist as its arguments (`"$@"`; none when the code
	// changes are all deletions). No code changed (docs only): undefined, nothing runs.
	// None configured: "unconfigured". A broken legacy config fails closed as a failed check.
	async function runCheck(c: Change): Promise<Gate | "unconfigured" | undefined> {
		if (!c.code) return undefined;
		const { command, error } = c.check;
		if (error) return { command: command ?? "check", ok: false, code: 1, output: error };
		if (command === undefined) return "unconfigured";
		const r = await exec("bash", ["-c", command, "check", ...c.tests], { cwd: c.root, timeout: CHECK_TIMEOUT_MS });
		const out = `${r.stdout}\n${r.stderr}`.trim();
		const output = (r.killed ? `(killed after ${CHECK_TIMEOUT_MS / 60_000} minutes)\n` : "") + (out.length > 4000 ? `…${out.slice(-4000)}` : out);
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
			"Declare the current coding task completely finished. If the task left a diff, the verify gate checks it once this turn ends: the repo's check command first, then reviewers sized by the diff, once per task (later calls re-run the checks only); repos can force the two-reviewer set or turn the gate off.",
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
		description: "Run the verify gate (the repo's check, then reviewers sized by the diff; `full`: StandardsReviewer and SpecReviewer) on the changes not yet verified, even with the gate off",
		handler: async (args, ctx) => {
			await ctx.waitForIdle();
			if (running) return ctx.ui.notify("verify-gate: already running", "warning");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
			await gate(ctx, true, undefined, args.trim() === "full");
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
			"Run the verify gate (the repo's check, then reviewers sized by the diff and the repo's prove-it-works skill if configured) on everything the current branch of a repo changed since it forked from the default branch, and wait for the result. Used by autoship before pushing.",
		promptSnippet: "Run the verify gate on a branch and wait for the result (autoship calls it before pushing)",
		parameters: Type.Object({ path: Type.String({ description: "Any path inside the repo/worktree being shipped" }) }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const text = (s: string) => ({ content: [{ type: "text" as const, text: s }], details: undefined });
			if (running) return text("verify-gate: already running; wait for it and call verify_gate again.");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			const root = await git(resolve(ctx.cwd, params.path), ["rev-parse", "--show-toplevel"]);
			if (!root) return text(`verify-gate: ${params.path} is not inside a git repo.`);
			if (!shipping.has(root)) {
				// A new ship: review the whole branch from its fork point with a fresh review round, even when task_done
				// already spent one on part of it. Later verify_gate rounds of the same ship run the checks only.
				const upstream = (await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])) ?? "origin/main";
				const fork = await git(root, ["merge-base", "HEAD", upstream]);
				const tree = fork && (await git(root, ["rev-parse", `${fork}^{tree}`]));
				if (!tree) return text(`verify-gate: could not find where ${root} forked from ${upstream}.`);
				// The check as committed at the fork point, so the branch cannot weaken it; a fork point without one falls
				// back to the config captured at task start, else the working tree.
				const check = (await readCheck(root, fork)) ?? bases.get(root)?.check ?? (await readCheck(root));
				bases.set(root, { tree, head: fork, check });
				checked.delete(root);
				reviewed.delete(root);
				shipping.add(root);
				rounds = 0;
				failedRounds = 0;
			}
			return text((await gate(ctx, false, root)) ?? "verify-gate: no changes on this branch to verify — passed.");
		},
	});

	// One gate round over every tracked repo with unchecked changes. `manual` (/verify) only changes the empty case.
	// With `only` (verify_gate), it checks just that repo and returns the result instead of posting it as a message.
	// `full` forces Standards + Spec.
	async function gate(ctx: ExtensionContext, manual: boolean, only?: string, full = false): Promise<string | undefined> {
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
			for (const s of [failing, reviewed, shipping]) only ? s.delete(only) : s.clear();
			rounds = 0;
			failedRounds = 0;
		};
		const failingHere = () => (only ? [...failing].filter((r) => r === only) : [...failing]);
		// Shown to the user only; no turn is triggered, so the agent cannot talk its way past it.
		const stillFailing = () => {
			const repos = failingHere().join(", ");
			endTask();
			conclude(
				"problems found",
				only
					? `verify-gate: NOT VERIFIED — the checks still fail in ${repos} (the repo's check command or the prove-it-works skill). Do not push or merge; stop and report this to the user as a blocker.`
					: `verify-gate: task closed NOT VERIFIED — the checks still fail in ${repos} (the repo's check command or the prove-it-works skill). The agent closed it without fixing that; check it yourself.`,
			);
		};
		try {
			const off: string[] = [];
			const todo = await changes(manual, only, full, off);
			if (todo.length === 0) {
				if (manual) ctx.ui.notify("verify-gate: no unverified changes", "info");
				if (failingHere().length > 0) stillFailing();
				else {
					if (fromTask) usage("task_done", off.length > 0 ? "gate off" : "no diff");
					// A repo with the gate off keeps its base, so a later `/verify` reviews the task's work.
					if (off.length === 0) endTask();
				}
				return result;
			}
			rounds++;
			ctx.ui.setStatus("verify-gate", `verify-gate: round ${rounds} on ${todo.length} repo(s)…`);

			const branch = ctx.sessionManager.getBranch();
			const reports = await Promise.all(
				todo.map(async (c) => {
					checked.set(c.root, c.state);
					const history = conversation(branch, 6000, c.since);
					const scope = `Repo ${c.root}. The change is \`git diff ${c.base} ${c.state}\` (two tree snapshots: before this task or its last passed review, and now; the working tree matches the second). Ignore other uncommitted changes — they predate the task. Changed files: ${c.files.join(", ")}.`;
					const findings = "List each finding on its own line as `- <file>:<line> — <short text>`, then why it matters. End with exactly one line: `FINDINGS: NONE` or `FINDINGS: <count>`.";
					const tooling = "Skip anything tooling enforces (type-check, lint, format, tests).";
					// The check runs before any reviewer; one that did not pass launches none. A spent review round: checks only.
					const check = await runCheck(c);
					const ran = typeof check === "object" ? check : undefined;
					const spent = reviewed.has(c.root);
					const checkFailed = !!ran && !ran.ok;
					const reviewers = checkFailed || spent ? [] : c.reviewers;
					// verify_gate only, every round whose check ran and passed: like the check, it re-proves the current state.
					const skill = only && ran?.ok ? c.check.prove : undefined;
					const checkNote = ran
						? `The repo's checks \`${ran.command}\` already ran on the changed files and passed; do not rerun them.`
						: check === "unconfigured"
							? "No checks are configured; run none."
							: "No tests ran; do not run any.";
					const spec = `Spec — the user's request:\n"""\n${prompt}\n"""\nThe user's messages since this change began, oldest first. Decisions the user made here (including answers to clarifying questions) are part of the spec:\n"""\n${history}\n"""\nThese requests may concern other repos: judge only what belongs in this repo, and never report a request as missing when the change it asks for belongs to another repo.`;
					const timeout = REVIEW_TIMEOUT_MS;
					const tasks: Record<Reviewer, () => Promise<string>> = {
						// The check already ran, so the reviewers read its result instead of running tests themselves.
						CombinedReviewer: () =>
							runAgent(
								"CombinedReviewer",
								`${scope}\nReview standards (bugs, callers, the repo's coding standards) and spec in one pass. ${tooling} Report only real problems.\n${checkNote}\n${spec}\nQuote the spec line behind each spec finding.\n${findings}`,
								c.root,
								timeout,
							),
						StandardsReviewer: () =>
							runAgent("StandardsReviewer", `${scope}\nReview bugs, callers of changed code and the repo's coding standards; not the spec. ${tooling} Report only real problems.\n${checkNote}\n${findings}`, c.root, timeout),
						SpecReviewer: () => runAgent("SpecReviewer", `${scope}\n${spec}\nCheck the spec only. Quote the spec line behind each finding.\n${findings}`, c.root, timeout),
					};
					const reviewing = Promise.all(reviewers.map((r) => tasks[r]()));
					const proving = skill
						? runAgent(
								PROVER,
								`Read and follow the \`${skill}\` skill (load its SKILL.md) to prove that the change works against the real build of this repo. ${scope}\nModify no files. Report the commands you ran with their output, and the paths of any screenshots. End with exactly one line: \`VERDICT: PASS\` or \`VERDICT: FAIL\`.`,
								c.root,
								PROVE_TIMEOUT_MS,
							)
						: undefined;
					const [texts, proveReport] = await Promise.all([reviewing, proving]);
					const reports = Object.fromEntries(reviewers.map((r, i) => [r, texts[i]])) as Partial<Record<Reviewer, string>>;
					const j = judge(reports, check, proveReport);
					// Every reviewer finding goes to usage stats, so /retro can spot repeats and propose a check for them.
					const found = reviewers.filter((r) => j.status[r] === "issues").flatMap((r) => findingsOf(reports[r] ?? "").map((text) => ({ reviewer: r, text })));
					if (found.length > 0) pi.events.emit(USAGE_EVENT, { kind: "findings", name: await repoName(c.root), findings: found });
					// The task's one review round is spent once its reviewers all reported (not timed out or throttled).
					if (reviewers.length > 0 && reviewers.every((r) => j.status[r] !== "not verified")) reviewed.add(c.root);
					// Checkpoint: the next round reviews only what changes after this passed state, against later requests.
					if (j.verdict === "passed") bases.set(c.root, { tree: c.state, head: c.head, since: branch.at(-1)?.id, check: c.check });
					// Not verified: nothing was judged, so a later /verify reviews the same state again.
					if (j.verdict === "not verified") checked.delete(c.root);
					if (j.checksOk === true) failing.delete(c.root);
					else if (j.checksOk === false) failing.add(c.root);
					const checkStatus = ran
						? [`Checks ${ran.killed ? "not verified (timed out)" : ran.ok ? "pass" : `FAIL (exit ${ran.code})`}`]
						: check === "unconfigured"
							? ["Checks not verified (none configured)"]
							: [];
					const proveStatus = j.prove ? [`Prove-it-works ${j.prove}`] : [];
					const status = [...checkStatus, ...reviewers.map((r) => `${r} ${j.status[r]}`), ...proveStatus, ...(spent ? ["reviewed earlier this task"] : [])].join(" · ");
					const checkText = ran ? `#### Checks \`${ran.command}\` (exit ${ran.code})\n\`\`\`\n${ran.output}\n\`\`\`\n\n` : "";
					const proveText = proveReport === undefined ? "" : `\n\n#### Prove-it-works (\`${skill}\` skill)\n${proveReport}`;
					// On the summary line too: a passed round posts only the summary.
					const deprecated = c.check.deprecated ? ` (\`${c.check.deprecated}\` is deprecated; set ${CHECK_KEY} in .pi/settings.json, files arrive as "$@")` : "";
					// Each reviewer's report verbatim under its own heading: never merged or reranked.
					const sections = reviewers.map((r) => `#### ${r}\n${reports[r]}`).join("\n\n");
					return {
						verdict: j.verdict,
						checkFailed: j.checksOk === false,
						reviewedNow: reviewers.length > 0,
						unconfigured: check === "unconfigured",
						stalled: !!ran?.killed || reviewers.some((r) => j.status[r] === "not verified"),
						proveMissing: j.prove === "not verified",
						line: `${c.root}: ${status}${deprecated}`,
						text: `### ${c.root}\n${status}${deprecated}\n\n${checkText}${sections}${proveText}`,
					};
				}),
			);

			const verdict = overall(reports.map((r) => r.verdict));
			const body = reports.map((r) => r.text).join("\n\n");
			const header = `verify-gate round ${rounds}: ${verdict}`;
			// Shown collapsed in the terminal; the full reports stay in `content` for the agent and the expanded view.
			const summary = (head: string) => [head, ...reports.map((r) => `  ${r.line}`)].join("\n");
			const checkFailed = reports.some((r) => r.checkFailed);
			if (checkFailed) failedRounds++;
			const step = nextStep(verdict, failedRounds, checkFailed);
			if ((step === "done" || step === "not verified") && failingHere().length > 0) {
				stillFailing(); // another repo's earlier check or prove-it-works failure is unresolved
				return result;
			}
			if (step === "done") {
				endTask();
				conclude(verdict, only ? `${summary(header)}\nPassed: go ahead and push.` : summary(header));
				return result;
			}
			if (step === "not verified") {
				// Nothing to fix, so no turn; the unverified repos keep their base for a later /verify, which reviews them again.
				rounds = 0;
				failedRounds = 0;
				for (const c of todo) {
					reviewed.delete(c.root);
					shipping.delete(c.root); // the ship stopped: the next verify_gate starts a new one
				}
				const reasons = [
					...(reports.some((r) => r.unconfigured) ? [`no checks configured (set ${CHECK_KEY} in .pi/settings.json)`] : []),
					...(reports.some((r) => r.stalled) ? ["a check or reviewer timed out or was throttled"] : []),
					...(reports.some((r) => r.proveMissing) ? [`the prove-it-works stage (${PROVE_KEY}) timed out or was throttled`] : []),
				];
				const why = `${reasons.join("; ")}, so this work is not verified`;
				const tail = only ? `${why}. Do not push or merge; stop and report this to the user.` : `${why}; run /verify later.`;
				conclude(verdict, `${header} — ${tail}\n\n${body}`, { summary: summary(`${header} — ${tail}`) });
				return result;
			}
			if (step === "stop") {
				const after = `stopping after ${failedRounds} rounds with failing checks`;
				endTask(); // handing over: the user decides; a later task starts fresh
				const stop = only ? `${after}; do not push or merge, stop and report the failing checks to the user as a blocker` : `${after}; over to you`;
				conclude(verdict, `${header} — ${stop}.\n\n${body}`, { summary: summary(`${header} — ${stop}.`) });
				return result;
			}
			const again = only ? "call verify_gate again" : "call task_done again";
			const findingsNote = reports.some((r) => r.reviewedNow)
				? ` Fix or dismiss each reviewer finding, giving the reason for a dismissal; this task's review round is spent, so the gate re-runs only the checks. To dismiss them all, say why and ${again} without changing anything.`
				: "";
			const instruction = `Fix the real problems below, then ${again}.${findingsNote} A failing check or prove-it-works FAIL cannot be dismissed — fix it, or stop and tell the user why it cannot be fixed.`;
			conclude(verdict, `${header}\n\n${instruction}\n\n${body}`, { summary: summary(header) }, true);
			return result;
		} finally {
			running = false;
			ctx.ui.setStatus("verify-gate", undefined);
		}
	}
}
