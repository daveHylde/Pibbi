import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { type Base, conversation, fastForwarded, type Gate, gateCommand, isCode, judge, mergeAdjusted, planActive, snapshot, taskStart } from "./lib.ts";

// Verify/review gate. It runs automatically when the agent calls `task_done` only during plan work
// (`planActive`: the todo list was touched since the user's last message, or a task is in_progress) or while
// a gate run's findings are being fixed (rounds > 0). Otherwise task_done only acknowledges and the user runs
// `/verify`, which runs the same gate on demand. Autoship calls the blocking `verify_gate` tool before pushing: it
// reviews the whole branch (from its fork point off the default branch) in the given repo and returns the findings as
// the tool result, so the agent fixes and calls it again inside the same turn. For every git repo touched during the task
// (session cwd, edit/write targets, `cd` targets in bash — so `wt` worktrees count), diff a
// snapshot of the working tree (the repo's base) against one taken now. The base is taken when the repo is
// first seen, moves to the reviewed state when the repo passes a round (checkpoint), and is carried over
// fast-forwards and merges made since, so `git pull` / `git merge origin/main` is not reviewed as the task's work.
// That catches uncommitted work and commits made during the task (across prompts), but not changes
// that were already lying around before it. If code changed: Verifier + CorrectnessReviewer + SpecReviewer
// run in parallel; failures/findings go back to the main agent, which fixes and calls task_done again.
// The SpecReviewer sees only the user's requests since the repo's base was taken or checkpointed.
// The task (and its snapshots) ends when a round passes or task_done finds nothing new to check.
// Reviewer findings can be dismissed by calling task_done unchanged; a Verifier failure cannot — closing
// with one unresolved ends the task with a warning to the user, not a silent close. After MAX_ROUNDS failed
// rounds the gate also ends the task and hands the findings to the user. Either way state is reset, never stuck.
// shortcut: work never verified (no gate run passed) keeps its snapshots, so the next gate run or /verify reviews it too; add a reset command if that bites.
const CD = /(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;

const MAX_ROUNDS = 3;
const AGENT_TIMEOUT_MS = 15 * 60_000; // a subagent that never reports back fails its check instead of wedging the gate

type Change = { root: string; base: string; files: string[]; state: string; head?: string; since?: string };

export default function verifyGate(pi: ExtensionAPI) {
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

	async function changes(only?: string): Promise<Change[]> {
		const out: Change[] = [];
		for (const [root, stored] of bases) {
			if (only && root !== only) continue;
			const g = (args: string[], env?: Record<string, string>) => git(root, args, env);
			const b = await fastForwarded(g, stored);
			bases.set(root, b);
			const state = await snap(root);
			if (!state) notify(`verify-gate: could not snapshot ${root}; skipped`);
			if (!state || state === b.tree || checked.get(root) === state) continue;
			const base = await mergeAdjusted(g, b.tree, b.head);
			const files = ((await git(root, ["diff", "--name-only", base, state])) ?? "").split("\n").filter(isCode);
			if (files.length > 0) out.push({ root, base, files, state, head: await git(root, ["rev-parse", "HEAD"]), since: b.since });
		}
		return out;
	}

	// Spawn one subagent through pi-subagents' cross-extension RPC and await its final text.
	function runAgent(type: string, task: string, cwd: string): Promise<string> {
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
				done(`(${type} timed out after ${AGENT_TIMEOUT_MS / 60_000} minutes)`);
				if (id !== undefined) pi.events.emit("subagents:rpc:stop", { requestId: randomUUID(), agentId: id });
			}, AGENT_TIMEOUT_MS);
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
		const r = await pi.exec("bash", ["-c", command], { cwd: c.root, timeout: AGENT_TIMEOUT_MS }).catch((e) => ({ code: 1, stdout: "", stderr: String(e), killed: false }));
		const out = `${r.stdout}\n${r.stderr}`.trim();
		const output = (r.killed ? `(killed after ${AGENT_TIMEOUT_MS / 60_000} minutes)\n` : "") + (out.length > 4000 ? `…${out.slice(-4000)}` : out);
		return { command, ok: !r.killed && r.code === 0, code: r.code, output };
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
			"Declare the current coding task completely finished. During plan work (an active todo list) the verify gate (Verifier, CorrectnessReviewer, SpecReviewer) then reviews everything the task changed once this turn ends; otherwise it only acknowledges, and the user reviews with /verify.",
		promptSnippet: "Declare a coding task finished (auto-verifies plan work; otherwise the user runs /verify)",
		promptGuidelines: [
			"Call task_done once, at the end of the turn, when a coding task is fully finished: every requested change made and nothing left to ask the user. Do not call it for read-only answers, partial progress, or when stopping to ask a question. The verify gate runs automatically only for plan work tracked in the todo list; for small follow-ups task_done just acknowledges and the user can run /verify. After fixing verify-gate findings, call it again.",
		],
		parameters: Type.Object({}),
		async execute(_id, _params, _signal, _onUpdate, ctx) {
			done = rounds > 0 || planActive(ctx.sessionManager.getBranch());
			const text = done ? "Noted. The verify gate runs when this turn ends." : "Noted. No active plan, so the verify gate does not run automatically; the user can run /verify to review.";
			return { content: [{ type: "text", text }], details: undefined };
		},
	});

	pi.registerCommand("verify", {
		description: "Run the verify gate (Verifier, CorrectnessReviewer, SpecReviewer) on the changes not yet verified",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			if (running) return ctx.ui.notify("verify-gate: already running", "warning");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
			await gate(ctx, true);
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
			"Run the verify gate (Verifier, CorrectnessReviewer, SpecReviewer) on everything the current branch of a repo changed since it forked from the default branch, and wait for the result. Used by autoship before pushing.",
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
			return text((await gate(ctx, false, root)) ?? "verify-gate: no code changes on this branch to verify — passed.");
		},
	});

	// One gate round over every tracked repo with unchecked changes. `manual` (/verify) only changes the empty case.
	// With `only` (verify_gate), it checks just that repo and returns the result instead of posting it as a message.
	async function gate(ctx: ExtensionContext, manual: boolean, only?: string): Promise<string | undefined> {
		running = true;
		let result: string | undefined;
		const post = (content: string, details?: { summary: string }, trigger = false) => {
			if (only) result = content;
			else pi.sendMessage({ customType: "verify-gate", content, display: true, details }, trigger ? { triggerTurn: true, deliverAs: "followUp" } : undefined);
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
			post(
				only
					? `verify-gate: NOT VERIFIED — the Verifier still fails in ${repos}. Do not push or merge; stop and report this to the user as a blocker.`
					: `verify-gate: task closed NOT VERIFIED — the Verifier still fails in ${repos}. The agent closed it without fixing that; check it yourself.`,
			);
		};
		try {
			const todo = await changes(only);
			if (todo.length === 0) {
				if (manual) ctx.ui.notify("verify-gate: no unverified code changes", "info");
				failingHere().length > 0 ? stillFailing() : endTask();
				return result;
			}
			rounds++;
			ctx.ui.setStatus("verify-gate", `verify-gate: round ${rounds} on ${todo.length} repo(s)…`);

			const branch = ctx.sessionManager.getBranch();
			const reports = await Promise.all(
				todo.map(async (c) => {
					checked.set(c.root, c.state);
					const history = conversation(branch, 6000, c.since);
					const scope = `Repo ${c.root}. The change is \`git diff ${c.base} ${c.state}\` (two tree snapshots: before this task or its last passed review, and now; the working tree matches the second). Ignore other uncommitted changes — they predate the task. Changed code files: ${c.files.join(", ")}.`;
					const ending = "Do not modify files. End with exactly one line: `VERDICT: PASS`, `VERDICT: FAIL` or `VERDICT: UNVERIFIABLE`.";
					// The gate runs before the Verifier so the two never run the test suite at the same time.
					const verify = async (): Promise<[Gate | undefined, string]> => {
						const gate = await runGate(c);
						const task = gate
							? `${scope}\nThe repo's fixed gate \`${gate.command}\` already ran and exited ${gate.code}; do not rerun it. Run only checks it does not cover that exercise the changed code. ${ending}`
							: `${scope}\nRun this repo's real gate (tests, type-check, lint, build) and any check that exercises the changed code. ${ending}`;
						return [gate, await runAgent("Verifier", task, c.root)];
					};
					const [[gate, verdict], correctness, spec] = await Promise.all([
						verify(),
						runAgent("CorrectnessReviewer", `${scope}\nReview correctness, safety and edge cases. Report only real problems, not style. End with exactly one line: \`FINDINGS: NONE\` or \`FINDINGS: <count>\`.`, c.root),
						runAgent("SpecReviewer", `${scope}\nSpec — the user's request:\n"""\n${prompt}\n"""\nThe user's messages since this change began, oldest first. Decisions the user made here (including answers to clarifying questions) are part of the spec:\n"""\n${history}\n"""\nThese requests may concern other repos: judge only what belongs in this repo, and never report a request as missing when the change it asks for belongs to another repo.\nEnd with exactly one line: \`FINDINGS: NONE\` or \`FINDINGS: <count>\`.`, c.root),
					]);
					const j = judge(verdict, correctness, spec, gate);
					// Checkpoint: the next round reviews only what changes after this passed state, against later requests.
					if (!j.failed) bases.set(c.root, { tree: c.state, head: c.head, since: branch.at(-1)?.id });
					if (j.verifierOk) failing.delete(c.root);
					else failing.add(c.root);
					const status = `Gate ${gate ? (j.gateOk ? "pass" : `FAIL (exit ${gate.code})`) : "none"} · Verifier ${j.verdict} · CorrectnessReviewer ${j.correctnessClean ? "clean" : "issues"} · SpecReviewer ${j.specClean ? "clean" : "issues"}`;
					const gateText = gate ? `#### Gate \`${gate.command}\` (exit ${gate.code})\n\`\`\`\n${gate.output}\n\`\`\`\n\n` : "";
					return {
						failed: j.failed,
						line: `${c.root}: ${status}`,
						text: `### ${c.root}\n${status}\n\n${gateText}#### Verifier\n${verdict}\n\n#### CorrectnessReviewer\n${correctness}\n\n#### SpecReviewer (standards + spec)\n${spec}`,
					};
				}),
			);

			const anyFailed = reports.some((r) => r.failed);
			const body = reports.map((r) => r.text).join("\n\n");
			const header = `verify-gate round ${rounds}: ${anyFailed ? "problems found" : "all clear"}`;
			// Shown collapsed in the terminal; the full reports stay in `content` for the agent and the expanded view.
			const summary = (head: string) => [head, ...reports.map((r) => `  ${r.line}`)].join("\n");
			if (!anyFailed) {
				if (failingHere().length > 0) {
					stillFailing(); // another repo's earlier Verifier failure is unresolved
					return result;
				}
				endTask();
				post(only ? `${summary(header)}\nPassed: go ahead and push.` : summary(header));
				return result;
			}
			if (rounds >= MAX_ROUNDS) {
				endTask(); // handing over: the user decides; a later task starts fresh
				const stop = only ? `stopping after ${MAX_ROUNDS} rounds; do not push or merge, stop and report the findings to the user as a blocker` : `stopping after ${MAX_ROUNDS} rounds; over to you`;
				post(`${header} — ${stop}.\n\n${body}`, { summary: summary(`${header} — ${stop}.`) });
				return result;
			}
			const again = only ? "call verify_gate again" : "call task_done again";
			const instruction = `Fix the real problems below, then ${again}; the gate will re-check. Reviewer points you judge wrong may be ignored: say why, and ${again} without changing anything. A Verifier failure cannot be dismissed that way — fix it, or stop and tell the user why it cannot be fixed.`;
			post(`${header}\n\n${instruction}\n\n${body}`, { summary: summary(header) }, true);
			return result;
		} finally {
			running = false;
			ctx.ui.setStatus("verify-gate", undefined);
		}
	}
}
