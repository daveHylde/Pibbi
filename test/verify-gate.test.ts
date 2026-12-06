import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { conversation, fastForwarded, gateCommand, isCode, judge as judgeReports, MAX_ROUNDS, mergeAdjusted, nextStep, numstat, overall, reviewersFor, SMALL_DIFF_LINES, snapshot, taskStart } from "../extensions/verify-gate/lib.ts";

test("isCode skips docs, lockfiles and .pi runtime state but keeps agent prompts", () => {
	for (const f of ["src/a.ts", "Makefile", "agent/agents/Verifier.md", "AGENTS.md", "agent/AGENTS.md", "skills/x/SKILL.md", ".pi/agents/Foo.md"]) expect(isCode(f)).toBe(true);
	for (const f of ["README.md", "docs/guide.md", "bun.lock", "pnpm-lock.yaml", ".pi/remote-pi/config.json", "skills/x/notes.md", ""]) expect(isCode(f)).toBe(false);
});

const all = ["Verifier", "CorrectnessReviewer", "SpecReviewer"];

test("reviewersFor scales with the diff: none, docs-only, small code, large code", () => {
	expect(reviewersFor([])).toEqual([]); // no diff: gate skipped
	expect(reviewersFor([{ file: "pnpm-lock.yaml", lines: 900 }, { file: ".pi/remote-pi/config.json", lines: 2 }])).toEqual([]); // only lockfiles and pi runtime state
	expect(reviewersFor([{ file: "README.md", lines: 400 }, { file: "docs/a.md", lines: 3 }])).toEqual(["SpecReviewer"]);
	expect(reviewersFor([{ file: "src/a.ts", lines: 4 }, { file: "README.md", lines: 300 }])).toEqual(["Verifier"]);
	expect(reviewersFor([{ file: "src/a.ts", lines: SMALL_DIFF_LINES }])).toEqual(["Verifier"]);
	expect(reviewersFor([{ file: "src/a.ts", lines: 30 }, { file: "src/b.ts", lines: SMALL_DIFF_LINES - 29 }])).toEqual(all);
	expect(reviewersFor([{ file: "skills/x/SKILL.md", lines: 200 }])).toEqual(all); // agent prompts are code
});

test("numstat counts added plus removed lines per file; binary files count zero", () => {
	expect(numstat("3\t2\tsrc/a.ts\n0\t10\tREADME.md\n-\t-\tlogo.png\n")).toEqual([
		{ file: "src/a.ts", lines: 5 },
		{ file: "README.md", lines: 10 },
		{ file: "logo.png", lines: 0 },
	]);
	expect(numstat("")).toEqual([]);
});

const ok = "FINDINGS: NONE";
// Per-reviewer status flattened next to the verdict, for the one-level toMatchObject.
const judge = (...args: Parameters<typeof judgeReports>) => {
	const j = judgeReports(...args);
	return { ...j, ...j.status };
};
const three = (verifier: string, correctness: string, spec: string) => ({ Verifier: verifier, CorrectnessReviewer: correctness, SpecReviewer: spec });

test("verifier PASS and UNVERIFIABLE pass; FAIL, crash and missing verdict find problems", () => {
	expect(judge(three("VERDICT: PASS", ok, ok)).verdict).toBe("passed");
	expect(judge(three("VERDICT: UNVERIFIABLE", ok, ok))).toMatchObject({ verdict: "passed", Verifier: "UNVERIFIABLE" });
	expect(judge(three("VERDICT: FAIL", ok, ok))).toMatchObject({ verdict: "problems found", verifierOk: false });
	expect(judge(three("VERDICT: PASS", "FINDINGS: 1", ok))).toMatchObject({ verdict: "problems found", verifierOk: true });
	expect(judge(three("(Verifier could not start: Unknown agent type)", ok, ok))).toMatchObject({ verdict: "problems found", Verifier: "UNKNOWN" });
	expect(judge(three("VERDICT: pass", ok, ok))).toMatchObject({ verdict: "passed", Verifier: "PASS" });
});

test("only the launched reviewers are judged", () => {
	expect(judge({ SpecReviewer: ok })).toMatchObject({ verdict: "passed", verifierOk: true, SpecReviewer: "clean" });
	expect(judge({ SpecReviewer: "FINDINGS: 2" }).verdict).toBe("problems found");
	expect(judge({ Verifier: "VERDICT: PASS" })).toMatchObject({ verdict: "passed", Verifier: "PASS" });
	expect(judge({ Verifier: "VERDICT: FAIL" }).verdict).toBe("problems found");
});

test("a timed-out or throttled reviewer is not verified, not a pass", () => {
	const timeout = "(Verifier timed out after 10 minutes)";
	expect(judge({ Verifier: timeout })).toMatchObject({ verdict: "not verified", verifierOk: undefined, Verifier: "not verified" });
	expect(judge(three("VERDICT: PASS", "(CorrectnessReviewer failed: 429 rate_limit_error)", ok))).toMatchObject({ verdict: "not verified", CorrectnessReviewer: "not verified" });
	expect(judge({ SpecReviewer: "Usage limit reached for 5 hour" }).verdict).toBe("not verified");
	// a real report that merely mentions rate limits is judged on its final line
	expect(judge({ SpecReviewer: "The retry on 429 rate limit looks right.\nFINDINGS: NONE" }).verdict).toBe("passed");
	// a real problem elsewhere still wins: there is something to fix
	expect(judge(three(timeout, "FINDINGS: 1", ok)).verdict).toBe("problems found");
});

test("a fixed gate's exit code overrides a passing Verifier; no gate keeps the old behaviour", () => {
	const gate = (ok: boolean) => ({ command: "make test", ok, code: ok ? 0 : 2, output: "" });
	expect(judge(three("VERDICT: PASS", ok, ok), gate(false))).toMatchObject({ verdict: "problems found", verifierOk: false, gateOk: false });
	expect(judge(three("VERDICT: UNVERIFIABLE", ok, ok), gate(true))).toMatchObject({ verdict: "passed", gateOk: true });
	expect(judge(three("VERDICT: FAIL", ok, ok), gate(true))).toMatchObject({ verdict: "problems found", verifierOk: false });
	expect(judge(three("VERDICT: PASS", ok, ok))).toMatchObject({ verdict: "passed", gateOk: true });
	expect(judge({ Verifier: "(Verifier timed out after 10 minutes)" }, gate(false))).toMatchObject({ verdict: "problems found", verifierOk: false });
});

test("overall: problems found beat not verified, which beats passed", () => {
	expect(overall(["passed", "passed"])).toBe("passed");
	expect(overall(["passed", "not verified"])).toBe("not verified");
	expect(overall(["not verified", "problems found", "passed"])).toBe("problems found");
});

test("round cap: problems go back for fixing once, then stop at round 2", () => {
	expect(MAX_ROUNDS).toBe(2);
	expect(nextStep("problems found", 1)).toBe("fix");
	expect(nextStep("problems found", 2)).toBe("stop");
	expect(nextStep("passed", 1)).toBe("done");
	expect(nextStep("not verified", 1)).toBe("not verified");
	expect(nextStep("not verified", 2)).toBe("not verified");
});

test("gateCommand: missing file is no gate, a broken file throws", () => {
	expect(gateCommand(undefined)).toBeUndefined();
	expect(gateCommand('{"command": "pnpm test && pnpm lint"}')).toBe("pnpm test && pnpm lint");
	for (const bad of ["{", "{}", '{"command": ""}', '{"command": ["a"]}', "null"]) expect(() => gateCommand(bad)).toThrow();
});

test("reviewers pass only with FINDINGS: NONE or 0", () => {
	expect(judge(three("VERDICT: PASS", "FINDINGS: 0", ok)).verdict).toBe("passed");
	expect(judge(three("VERDICT: PASS", "FINDINGS: 2", ok))).toMatchObject({ verdict: "problems found", CorrectnessReviewer: "issues" });
	expect(judge(three("VERDICT: PASS", ok, "(SpecReviewer could not start)"))).toMatchObject({ verdict: "problems found", SpecReviewer: "issues" });
});

test("the last line wins over echoed instructions", () => {
	const echoed = "End with `VERDICT: PASS`, `VERDICT: FAIL` or `VERDICT: UNVERIFIABLE`.";
	expect(judge(three(`${echoed}\nTests broke.\nVERDICT: FAIL`, ok, ok))).toMatchObject({ verdict: "problems found", Verifier: "FAIL" });
	expect(judge(three("VERDICT: FAIL earlier round\nVERDICT: PASS", ok, ok)).verdict).toBe("passed");
	expect(judge(three("VERDICT: PASS", "End with `FINDINGS: NONE` or `FINDINGS: <count>`.\nFINDINGS: 3", ok)).status.CorrectnessReviewer).toBe("issues");
});

test("markdown around the value still parses", () => {
	expect(judge(three("**VERDICT:** PASS", "**FINDINGS:** NONE", "FINDINGS: `0`")).verdict).toBe("passed");
	expect(judge(three("VERDICT: `FAIL`", ok, ok)).status.Verifier).toBe("FAIL");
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
