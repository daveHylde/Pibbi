import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { conversation, fastForwarded, gateCommand, isCode, judge, mergeAdjusted, planActive, snapshot, taskStart } from "../extensions/verify-gate/lib.ts";

test("isCode skips docs, lockfiles and .pi runtime state but keeps agent prompts", () => {
	for (const f of ["src/a.ts", "Makefile", "agent/agents/Verifier.md", "AGENTS.md", "agent/AGENTS.md", "skills/x/SKILL.md", ".pi/agents/Foo.md"]) expect(isCode(f)).toBe(true);
	for (const f of ["README.md", "docs/guide.md", "bun.lock", "pnpm-lock.yaml", ".pi/remote-pi/config.json", "skills/x/notes.md", ""]) expect(isCode(f)).toBe(false);
});

const ok = "FINDINGS: NONE";

test("verifier PASS and UNVERIFIABLE pass; FAIL, crash and missing verdict fail", () => {
	expect(judge("VERDICT: PASS", ok, ok).failed).toBe(false);
	expect(judge("VERDICT: UNVERIFIABLE", ok, ok)).toMatchObject({ failed: false, verdict: "UNVERIFIABLE" });
	expect(judge("VERDICT: FAIL", ok, ok)).toMatchObject({ failed: true, verifierOk: false });
	expect(judge("VERDICT: PASS", "FINDINGS: 1", ok)).toMatchObject({ failed: true, verifierOk: true });
	expect(judge("(Verifier could not start: Unknown agent type)", ok, ok)).toMatchObject({ failed: true, verdict: "UNKNOWN" });
	expect(judge("VERDICT: pass", ok, ok)).toMatchObject({ failed: false, verdict: "PASS" });
});

test("a fixed gate's exit code overrides a passing Verifier; no gate keeps the old behaviour", () => {
	const gate = (ok: boolean) => ({ command: "make test", ok, code: ok ? 0 : 2, output: "" });
	expect(judge("VERDICT: PASS", ok, ok, gate(false))).toMatchObject({ failed: true, verifierOk: false, gateOk: false });
	expect(judge("VERDICT: UNVERIFIABLE", ok, ok, gate(true))).toMatchObject({ failed: false, gateOk: true });
	expect(judge("VERDICT: FAIL", ok, ok, gate(true))).toMatchObject({ failed: true, verifierOk: false });
	expect(judge("VERDICT: PASS", ok, ok)).toMatchObject({ failed: false, gateOk: true });
});

test("gateCommand: missing file is no gate, a broken file throws", () => {
	expect(gateCommand(undefined)).toBeUndefined();
	expect(gateCommand('{"command": "pnpm test && pnpm lint"}')).toBe("pnpm test && pnpm lint");
	for (const bad of ["{", "{}", '{"command": ""}', '{"command": ["a"]}', "null"]) expect(() => gateCommand(bad)).toThrow();
});

test("reviewers pass only with FINDINGS: NONE or 0", () => {
	expect(judge("VERDICT: PASS", "FINDINGS: 0", ok).failed).toBe(false);
	expect(judge("VERDICT: PASS", "FINDINGS: 2", ok)).toMatchObject({ failed: true, correctnessClean: false });
	expect(judge("VERDICT: PASS", ok, "(SpecReviewer could not start)")).toMatchObject({ failed: true, specClean: false });
});

test("the last line wins over echoed instructions", () => {
	const echoed = "End with `VERDICT: PASS`, `VERDICT: FAIL` or `VERDICT: UNVERIFIABLE`.";
	expect(judge(`${echoed}\nTests broke.\nVERDICT: FAIL`, ok, ok)).toMatchObject({ failed: true, verdict: "FAIL" });
	expect(judge("VERDICT: FAIL earlier round\nVERDICT: PASS", ok, ok).failed).toBe(false);
	expect(judge("VERDICT: PASS", "End with `FINDINGS: NONE` or `FINDINGS: <count>`.\nFINDINGS: 3", ok).correctnessClean).toBe(false);
});

test("markdown around the value still parses", () => {
	expect(judge("**VERDICT:** PASS", "**FINDINGS:** NONE", "FINDINGS: `0`").failed).toBe(false);
	expect(judge("VERDICT: `FAIL`", ok, ok).verdict).toBe("FAIL");
});

const msg = (message: any) => ({ type: "message", message });

test("conversation keeps user messages and clarifying answers in order, drops the rest", () => {
	const out = conversation([
		msg({ role: "user", content: [{ type: "text", text: "rename it?" }] }),
		msg({ role: "assistant", content: [{ type: "text", text: "ignored" }] }),
		msg({ role: "toolResult", toolName: "bash", content: [{ type: "text", text: "ignored" }] }),
		msg({ role: "toolResult", toolName: "ask_user_question", content: [{ type: "text", text: '"Name?"="SpecReviewer"' }] }),
		{ type: "custom_message", customType: "verify-gate", content: "ignored" },
		msg({ role: "user", content: "go" }),
	]);
	expect(out).toBe('User: rename it?\nAnswers to clarifying questions: "Name?"="SpecReviewer"\nUser: go');
});

test("conversation keeps the most recent lines within the budget", () => {
	const entries = Array.from({ length: 50 }, (_, i) => msg({ role: "user", content: `message ${i} ${"x".repeat(200)}` }));
	const out = conversation(entries, 1000);
	expect(out.length).toBeLessThanOrEqual(1000);
	expect(out.endsWith(`message 49 ${"x".repeat(200)}`)).toBe(true);
	expect(out).not.toContain("message 0 ");
});

test("conversation since a checkpoint keeps only later lines; an unknown checkpoint keeps everything", () => {
	const entries = [
		{ id: "a", ...msg({ role: "user", content: "old request" }) },
		{ id: "b", ...msg({ role: "assistant", content: "done" }) },
		{ id: "c", ...msg({ role: "toolResult", toolName: "ask_user_question", content: "yes" }) },
		{ id: "d", ...msg({ role: "user", content: "new request" }) },
	];
	expect(conversation(entries, 6000, "b")).toBe("Answers to clarifying questions: yes\nUser: new request");
	expect(conversation(entries, 6000, "d")).toBe("");
	expect(conversation(entries, 6000, "gone")).toBe("User: old request\nAnswers to clarifying questions: yes\nUser: new request");
	expect(conversation(entries, 6000, undefined)).toBe("User: old request\nAnswers to clarifying questions: yes\nUser: new request");
});

test("taskStart is the entry before the latest user message", () => {
	const u = (id: string) => ({ id, ...msg({ role: "user", content: id }) });
	const a = (id: string) => ({ id, ...msg({ role: "assistant", content: id }) });
	expect(taskStart([u("1"), a("2"), u("3"), a("4")])).toBe("2");
	expect(taskStart([u("1"), a("2")])).toBeUndefined(); // first message: the whole history is the task
	expect(taskStart([a("1")])).toBeUndefined();
	expect(taskStart([])).toBeUndefined();
});

const user = msg({ role: "user", content: "go" });
const todo = (...status: string[]) => msg({ role: "toolResult", toolName: "todo", details: { tasks: status.map((s, i) => ({ id: i + 1, subject: "t", status: s })), nextId: 9 } });
const todoEntry = (...status: string[]) => ({ type: "custom", customType: "rpiv-todo-state", data: { tasks: status.map((s, i) => ({ id: i + 1, subject: "t", status: s })), nextId: 9 } });

test("planActive: todo list touched since the user's last message", () => {
	expect(planActive([user, todo("completed", "completed")])).toBe(true); // plan just finished in this prompt
	expect(planActive([user, todoEntry("pending")])).toBe(true); // custom state entry counts too
	expect(planActive([user, todo("in_progress"), msg({ role: "assistant", content: "x" })])).toBe(true);
});

test("planActive: no plan, finished plan followed by a tweak, cleared or all-deleted list", () => {
	expect(planActive([])).toBe(false);
	expect(planActive([user, msg({ role: "toolResult", toolName: "bash", details: { tasks: [{ status: "pending" }] } })])).toBe(false);
	expect(planActive([user, todo("completed"), user])).toBe(false); // follow-up tweak after the plan
	expect(planActive([user, todo("pending", "completed"), user])).toBe(false); // leftover pending tasks do not count
	expect(planActive([user, todo()])).toBe(false); // clear
	expect(planActive([user, todo("deleted")])).toBe(false);
});

test("planActive: a steering message mid-plan keeps an in_progress plan active", () => {
	expect(planActive([user, todo("in_progress", "pending"), user])).toBe(true);
});

async function repo() {
	const { mkdtemp, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "vg-test-"));
	const git = async (args: string[], env: Record<string, string> = {}) => {
		const p = spawnSync("git", args, { cwd: dir, env: { ...process.env, ...env } });
		return p.status === 0 ? p.stdout.toString().trim() : undefined;
	};
	const write = (f: string, s: string) => writeFile(join(dir, f), s);
	const commit = async (m: string) => {
		await git(["add", "-A"]);
		await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", m]);
	};
	const diff = async (a: string, b: string) => (await git(["diff", "--name-only", a, b]))!.split("\n").filter(Boolean);
	await git(["init", "-q", "-b", "main"]);
	await write("shared.ts", "1\n");
	await commit("init");
	return { git, write, commit, diff };
}

test("mergeAdjusted drops changes merged in from another branch, keeps the task's own", async () => {
	const { git, write, commit, diff } = await repo();
	await git(["checkout", "-qb", "other"]);
	await write("theirs.ts", "x");
	await commit("theirs");
	await git(["checkout", "-q", "main"]);
	await write("dirty.ts", "before the task");
	const base = (await snapshot(git))!;
	const head = await git(["rev-parse", "HEAD"]);
	await write("mine.ts", "y");
	await commit("mine");
	await git(["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "other"]);
	await write("after.ts", "z");
	const state = (await snapshot(git))!;
	expect(await diff(base, state)).toEqual(["after.ts", "mine.ts", "theirs.ts"]);
	const adjusted = await mergeAdjusted(git, base, head);
	expect(await diff(adjusted, state)).toEqual(["after.ts", "mine.ts"]); // pre-task dirty.ts stays out too
});

test("mergeAdjusted keeps the plain base without merges, without a head, or when HEAD was rewritten", async () => {
	const { git, write, commit } = await repo();
	const base = (await snapshot(git))!;
	const head = (await git(["rev-parse", "HEAD"]))!;
	await write("mine.ts", "y");
	await commit("mine");
	expect(await mergeAdjusted(git, base, head)).toBe(base);
	expect(await mergeAdjusted(git, base, undefined)).toBe(base);
	await git(["checkout", "-q", "--orphan", "fresh"]);
	await commit("rewritten");
	expect(await mergeAdjusted(git, base, head)).toBe(base);
});

test("mergeAdjusted falls back to the plain base when the merge conflicts with the base", async () => {
	const { git, write, commit } = await repo();
	await git(["checkout", "-qb", "other"]);
	await write("shared.ts", "theirs\n");
	await commit("theirs");
	await git(["checkout", "-q", "main"]);
	await write("shared.ts", "dirty\n"); // uncommitted at task start, conflicts with other
	const base = (await snapshot(git))!;
	const head = await git(["rev-parse", "HEAD"]);
	await git(["checkout", "-q", "--", "shared.ts"]);
	await git(["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "other"]);
	expect(await mergeAdjusted(git, base, head)).toBe(base);
});

test("fastForwarded moves the base over fast-forwarded commits and carries uncommitted changes", async () => {
	const { git, write, commit, diff } = await repo();
	await git(["checkout", "-qb", "other"]);
	await write("theirs.ts", "x");
	await commit("theirs");
	await git(["checkout", "-q", "main"]);
	await write("dirty.ts", "before the task");
	const base = { tree: (await snapshot(git))!, head: (await git(["rev-parse", "HEAD"]))! };
	await git(["merge", "-q", "--ff-only", "other"]); // what `git pull` of a merged PR does
	await write("after.ts", "z");
	const state = (await snapshot(git))!;
	const moved = await fastForwarded(git, base);
	expect(moved.head).toBe((await git(["rev-parse", "HEAD"]))!);
	expect(await diff(moved.tree, state)).toEqual(["after.ts"]);
});

test("fastForwarded keeps the base over the task's own commits, without a head, or on conflict", async () => {
	const { git, write, commit } = await repo();
	await git(["checkout", "-qb", "other"]);
	await write("shared.ts", "theirs\n");
	await commit("theirs");
	await git(["checkout", "-q", "main"]);
	const head = (await git(["rev-parse", "HEAD"]))!;
	await write("shared.ts", "dirty\n"); // uncommitted at task start, conflicts with other
	const dirty = { tree: (await snapshot(git))!, head };
	await git(["checkout", "-q", "--", "shared.ts"]);
	const clean = { tree: (await snapshot(git))!, head };
	expect(await fastForwarded(git, clean)).toEqual(clean); // HEAD has not moved
	await git(["merge", "-q", "--ff-only", "other"]);
	expect(await fastForwarded(git, dirty)).toEqual(dirty);
	expect(await fastForwarded(git, { tree: clean.tree })).toEqual({ tree: clean.tree });
	await git(["reset", "-q", "--hard", head]);
	await write("mine.ts", "y");
	await commit("mine"); // the task's own commit is not skipped
	expect(await fastForwarded(git, clean)).toEqual(clean);
});

test("snapshot ignores changes made before it and sees edits, new files and commits after", async () => {
	const { mkdtemp, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "vg-test-"));
	const git = async (args: string[], env: Record<string, string> = {}) => {
		const p = spawnSync("git", args, { cwd: dir, env: { ...process.env, ...env } });
		return p.status === 0 ? p.stdout.toString().trim() : undefined;
	};
	const diff = async (a?: string, b?: string) => (await git(["diff", "--name-only", a!, b!]))!.split("\n").filter(Boolean);
	await git(["init", "-q"]);
	await writeFile(join(dir, "a.ts"), "1");
	await git(["add", "."]);
	await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
	await writeFile(join(dir, "a.ts"), "dirty before the task");
	const before = await snapshot(git);
	expect(await snapshot(git)).toBe(before); // nothing done yet: no change
	await writeFile(join(dir, "b.ts"), "new");
	await git(["add", "b.ts"]);
	await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "b"]);
	await writeFile(join(dir, "c.ts"), "untracked");
	expect(await diff(before, await snapshot(git))).toEqual(["b.ts", "c.ts"]);
	expect(await git(["status", "--short", "a.ts"])).toBe("M a.ts"); // real index untouched
});
