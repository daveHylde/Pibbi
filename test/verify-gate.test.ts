import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { expect } from "./expect.ts";
import { inParts } from "./parts.ts";
import verifyGate from "../extensions/verify-gate/index.ts";
import { findHeavy } from "../scripts/lib/find-heavy.ts";
import { retryable } from "../extensions/verify-gate/lib.ts";
import { execGroup } from "../extensions/group-exec.ts";
import { allDead, forty, scoped, smallCaps } from "./caps.ts";
import { branchIssue, issueFits, CHECK_TIMEOUT_MS, checkConfig, followUpLines, REREVIEW_KEY, conversation, describeCheck, diffStat, fastForwarded, findingsOf, gateCommand, gateSettings, isCode, issuesText, judge as judgeReports, mergeAdjusted, nextStep, overall, provePrompt, MAX_TIMEOUT_MINUTES, REVIEW_TIMEOUT_MS, reviewTimeoutMs, repoReport, reviewersFor, TIMEOUT_KEY, reviewPrompts, snapshot, taskStart } from "../extensions/verify-gate/lib.ts";

const test = inParts(7); // also run by verify-gate.part*.test.ts

const tempDirs: string[] = [];
async function tempDir(prefix: string, base = tmpdir()) {
	const dir = await mkdtemp(join(base, prefix));
	tempDirs.push(dir);
	return dir;
}
after(() => Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

test("isCode skips docs, lockfiles and .pi runtime state but keeps agent prompts", () => {
	for (const f of ["src/a.ts", "Makefile", "agent/agents/Explore.md", "AGENTS.md", "agent/AGENTS.md", "skills/x/SKILL.md", ".pi/agents/Foo.md", ".pi/settings.json", ".pi/extensions/guard.ts", "pi/.pi/agent/settings.json"]) expect(isCode(f)).toBe(true);
	for (const f of ["README.md", "docs/guide.md", "bun.lock", "pnpm-lock.yaml", ".pi/README.md", ".pi/subagent-schedules/a.json", "app/.pi/chrome-screenshots/a.png", "skills/x/notes.md", ""]) expect(isCode(f)).toBe(false);
});

const two = ["SpecReviewer", "StandardsReviewer"]; // sorted, as the harness tests compare them

test("reviewersFor: under 50 changed lines in at most 2 code files gets the combined reviewer, else Standards + Spec; a CI workflow change always gets both", () => {
	const f = (file: string, lines: number) => ({ file, lines });
	const combined = ["CombinedReviewer"];
	const cases: [{ file: string; lines: number }[], boolean, string[]][] = [
		[[], false, []], // no diff: gate skipped
		[[f("pnpm-lock.yaml", 500), f(".pi/tasks/a.json", 3)], true, []], // only lockfiles and pi runtime state
		[[f(".pi/settings.json", 3)], false, combined], // committed pi config is reviewed
		[[f("src/a.ts", 1)], false, combined],
		[[f("src/a.ts", 30), f("src/b.ts", 19)], false, combined], // 49 lines in 2 files
		[[f("src/a.ts", 50)], false, two],
		[[f("src/a.ts", 1), f("src/b.ts", 1), f("src/c.ts", 1)], false, two],
		[[f("README.md", 400)], false, combined], // docs-only
		[[f("src/a.ts", 1), f("README.md", 400), f("docs/x.md", 9), f("bun.lock", 900)], false, combined], // docs and lockfiles are not counted
		[[f("skills/x/SKILL.md", 60)], false, two], // agent prompts count as code
		[[f("logo.png", 0)], false, combined], // binary: a file, no lines
		[[f(".github/workflows/ci.yaml", 3)], false, two], // CI workflows run with secrets: always both
		[[f("src/a.ts", 1), f("app/.github/workflows/ci.yml", 1)], false, two], // nested repo's workflows too
		[[f(".github/dependabot.yml", 3)], false, combined], // other .github files stay sized
		[[f("src/a.ts", 1)], true, two], // full forces both
		[[f("README.md", 1)], true, two],
	];
	for (const [diff, full, want] of cases) expect({ diff, full, got: [...reviewersFor(diff, full)].sort() }).toEqual({ diff, full, got: want });
});

test("diffStat reads `git diff --numstat -z`: added plus deleted lines per file, binary files as 0", () => {
	expect(diffStat("3\t2\ta.ts\u00000\t7\tdir/b c.ts\u0000-\t-\tlogo.png\u0000")).toEqual([
		{ file: "a.ts", lines: 5 },
		{ file: "dir/b c.ts", lines: 7 },
		{ file: "logo.png", lines: 0 },
	]);
	expect(diffStat("")).toEqual([]);
});

const cfg = (verifyGate: unknown) => JSON.stringify({ pibbi: { verifyGate } });

test("gateSettings: modes on and off; light reads as on, full as on with the full review; unknown values fall back to on", () => {
	const cases: [string | undefined, string][] = [
		[undefined, "on"],
		["{", "on"],
		[cfg({}), "on"],
		[cfg({ mode: "on" }), "on"],
		[cfg({ mode: "light" }), "on"],
		[cfg({ mode: "heavy" }), "on"],
		[cfg({ mode: "full" }), "full"],
		[cfg({ mode: "off" }), "off"],
	];
	for (const [json, mode] of cases) expect(gateSettings(json).mode).toBe(mode);
});

test("checkConfig: pibbi.verifyGate.check wins; legacy quickTest and .pi/verify-gate.json still work, marked deprecated", () => {
	const gateFile = '{"command": "make test"}';
	const cases: [string | undefined, string | undefined, Record<string, unknown>][] = [
		[undefined, undefined, {}],
		["{", undefined, {}],
		[cfg({ check: "" }), undefined, {}],
		[cfg({ check: "bun test" }), undefined, { command: "bun test" }],
		[cfg({ check: "bun test", quickTest: "q" }), gateFile, { command: "bun test" }],
		// quickTest took the changed files appended; the check gets them as "$@"
		[cfg({ quickTest: "npx vitest related --run" }), gateFile, { command: 'npx vitest related --run "$@"', deprecated: "quickTest" }],
		[undefined, gateFile, { command: "make test", deprecated: ".pi/verify-gate.json" }],
		[undefined, "{", { command: ".pi/verify-gate.json", deprecated: ".pi/verify-gate.json" }],
		// the prove-it-works skill is captured with the check
		[cfg({ check: "bun test", proveItWorks: " prove-app " }), undefined, { command: "bun test", prove: "prove-app" }],
		[cfg({ proveItWorks: "prove-app" }), undefined, { prove: "prove-app" }],
	];
	for (const [settings, gate, want] of cases) expect(checkConfig(settings, gate)).toMatchObject(want);
	expect(checkConfig(undefined, "{}").error).toContain("command"); // a broken legacy file fails closed
	expect(checkConfig(undefined, gateFile).error).toBeUndefined();
	expect(checkConfig(undefined, undefined)).toEqual({});
	for (const prove of ["", "  ", 3, ["prove-app"]]) expect(checkConfig(cfg({ check: "bun test", proveItWorks: prove }), undefined)).toEqual({ command: "bun test" });
});

test("checkConfig: pibbi.verifyGate.checkTimeoutMinutes overrides the 20-minute cap; invalid values fall back with a warning", () => {
	expect(checkConfig(cfg({ check: "bun test", checkTimeoutMinutes: 25 }), undefined)).toEqual({ command: "bun test", timeoutMs: 25 * 60_000 });
	expect(checkConfig(cfg({ check: "bun test", checkTimeoutMinutes: 2.5 }), undefined).timeoutMs).toBe(150_000);
	expect(checkConfig(cfg({ check: "bun test", checkTimeoutMinutes: MAX_TIMEOUT_MINUTES }), undefined).timeoutMs).toBeLessThanOrEqual(2 ** 31 - 1); // setTimeout's limit
	const bigOrInfinite = ['{"pibbi":{"verifyGate":{"check":"bun test","checkTimeoutMinutes":1e999}}}', cfg({ check: "bun test", checkTimeoutMinutes: MAX_TIMEOUT_MINUTES + 1 })];
	expect(checkConfig(cfg({ check: "bun test" }), undefined)).toEqual({ command: "bun test" }); // unset: the default, no warning
	for (const settings of [...[0, -5, "25", null, true, [25], {}].map((bad) => cfg({ check: "bun test", checkTimeoutMinutes: bad })), ...bigOrInfinite]) {
		const got = checkConfig(settings, undefined);
		expect(got.timeoutMs).toBeUndefined();
		expect(got.warning).toBe(`${TIMEOUT_KEY} must be a positive number of minutes, at most 35791; using 20`);
	}
});

test("checkConfig: pibbi.verifyGate.rereviewLines sets the re-review threshold; invalid values keep 150 with a warning, beside a timeout warning", () => {
	expect(checkConfig(cfg({ check: "bun test", rereviewLines: 40 }), undefined)).toEqual({ command: "bun test", rereviewLines: 40 });
	expect(checkConfig(cfg({ check: "bun test", rereviewLines: 0 }), undefined).rereviewLines).toBe(0); // 0: any follow-up change re-reviews
	for (const bad of [-1, 2.5, "40", null, [40]]) {
		const got = checkConfig(cfg({ check: "bun test", rereviewLines: bad }), undefined);
		expect(got.rereviewLines).toBeUndefined();
		expect(got.warning).toBe(`${REREVIEW_KEY} must be a whole number of lines, 0 or more; using 150`);
	}
	expect(checkConfig(cfg({ check: "bun test", checkTimeoutMinutes: 0, rereviewLines: -1 }), undefined).warning).toBe(
		`${TIMEOUT_KEY} must be a positive number of minutes, at most 35791; using 20; ${REREVIEW_KEY} must be a whole number of lines, 0 or more; using 150`,
	);
});

test("followUpLines counts the changed lines of code files that are not tests", () => {
	const f = (file: string, lines: number) => ({ file, lines });
	expect(followUpLines([f("src/a.ts", 10), f("README.md", 100), f("bun.lock", 50), f("skills/x/SKILL.md", 3)])).toBe(13);
	expect(followUpLines([f("run.sh", 0), f("test/x.test.ts", 0)])).toBe(1); // a mode change or binary has no line count
	for (const t of ["test/a.test.ts", "src/tests/b.ts", "src/__tests__/c.ts", "src/a.spec.ts", "pkg/a_test.go", "Jobbi.Tests/FooTests.cs", "src/FooTests.cs", "src/FooTest.cs"]) expect({ t, n: followUpLines([f(t, 99)]) }).toEqual({ t, n: 0 });
	for (const c of ["src/Latest.cs", "src/Contest.cs", "src/Attest.cs"]) expect({ c, n: followUpLines([f(c, 99)]) }).toEqual({ c, n: 99 }); // code whose name merely ends in "test"
});

const ok = "FINDINGS: NONE";
// Per-reviewer status flattened next to the verdict, for the one-level toMatchObject.
const judge = (...args: Parameters<typeof judgeReports>) => {
	const j = judgeReports(...args);
	return { ...j, ...j.status };
};
const pair = (standards: string, spec: string) => ({ StandardsReviewer: standards, SpecReviewer: spec });
const prover = "(general-purpose timed out after 20 minutes)";

test("the prove-it-works report passes only on VERDICT: PASS; FAIL, UNVERIFIABLE, a crash or no verdict line fail closed", () => {
	const cases: [string, string, string, boolean | undefined][] = [
		["Ran it.\nVERDICT: PASS", "passed", "PASS", true],
		["VERDICT: pass", "passed", "PASS", true],
		["**VERDICT:** `PASS`", "passed", "PASS", true],
		["End with `VERDICT: PASS` or `VERDICT: FAIL`.\nThe page 500s.\nVERDICT: FAIL", "problems found", "FAIL", false], // the last line wins
		["VERDICT: FAIL earlier\nVERDICT: PASS", "passed", "PASS", true],
		["VERDICT: UNVERIFIABLE", "problems found", "UNVERIFIABLE", false],
		["(general-purpose could not start: Unknown agent type)", "problems found", "UNKNOWN", false],
		["Looks fine.", "problems found", "UNKNOWN", false],
		[prover, "not verified", "not verified", undefined],
		["(general-purpose failed: 429 rate_limit_error)", "not verified", "not verified", undefined],
	];
	for (const [report, verdict, prove, checksOk] of cases) {
		const j = judgeReports({ CombinedReviewer: ok }, check(true), report);
		expect({ report, verdict: j.verdict, prove: j.prove, checksOk: j.checksOk }).toEqual({ report, verdict, prove, checksOk });
	}
	expect(judgeReports({ CombinedReviewer: ok }, check(true)).prove).toBeUndefined(); // not launched: no status
	expect(judge({ CombinedReviewer: "FINDINGS: 1" }, check(true), "VERDICT: PASS")).toMatchObject({ verdict: "problems found", checksOk: true });
	expect(judge({ CombinedReviewer: ok }, check(false), prover)).toMatchObject({ verdict: "problems found", checksOk: false }); // a failed check sticks
});

test("only the launched reviewers are judged", () => {
	expect(judge({ SpecReviewer: ok })).toMatchObject({ verdict: "passed", checksOk: true, SpecReviewer: "clean" });
	expect(judge({ SpecReviewer: "FINDINGS: 2" }).verdict).toBe("problems found");
	expect(judge({ CombinedReviewer: ok }).status).toEqual({ CombinedReviewer: "clean" });
});

test("a timed-out or throttled reviewer is not verified, not a pass", () => {
	const timeout = "(StandardsReviewer timed out after 10 minutes)";
	expect(judge(pair(timeout, ok))).toMatchObject({ verdict: "not verified", checksOk: true, StandardsReviewer: "not verified" });
	expect(judge(pair("(StandardsReviewer failed: 429 rate_limit_error)", ok))).toMatchObject({ verdict: "not verified", StandardsReviewer: "not verified" });
	expect(judge({ SpecReviewer: "Usage limit reached for 5 hour" }).verdict).toBe("not verified");
	// a real report that merely mentions rate limits is judged on its final line
	expect(judge({ SpecReviewer: "The retry on 429 rate limit looks right.\nFINDINGS: NONE" }).verdict).toBe("passed");
	// a real problem elsewhere still wins: there is something to fix
	expect(judge(pair(timeout, "FINDINGS: 1")).verdict).toBe("problems found");
	// refused as unknown: the package changed under the session, nothing was reviewed
	const stale = '(StandardsReviewer could not start: Unknown or disabled agent type: "StandardsReviewer".)';
	expect(judge(pair(stale, ok))).toMatchObject({ verdict: "not verified", StandardsReviewer: "not verified" });
	expect(judge({ CombinedReviewer: ok }, check(true), '(general-purpose could not start: Unknown or disabled agent type: "general-purpose".)')).toMatchObject({ verdict: "not verified", prove: "not verified" });
});

function check(ok: boolean, killed = false) {
	return { command: "make test", ok, code: ok ? 0 : killed ? 137 : 2, output: "", killed };
}

test("retryable: a timed-out or throttled report without a findings line, not a real report or a refused spawn", () => {
	expect(retryable("(CombinedReviewer timed out after 10 minutes)", "FINDINGS")).toBe(true);
	expect(retryable("(CombinedReviewer failed: 429 rate_limit_error)", "FINDINGS")).toBe(true);
	// a real report ends in its verdict line, even when it mentions a timeout
	expect(retryable("The check timed out after a retry.\nFINDINGS: NONE", "FINDINGS")).toBe(false);
	// a refused spawn is not worth a retry: the agent type is gone
	expect(retryable('(CombinedReviewer could not start: Unknown or disabled agent type: "CombinedReviewer".)', "FINDINGS")).toBe(false);
});

test("a failing check finds problems that cannot be dismissed, with or without reviewers", () => {
	expect(judge({}, check(false))).toMatchObject({ verdict: "problems found", checksOk: false });
	expect(judge({ CombinedReviewer: ok }, check(false))).toMatchObject({ verdict: "problems found", checksOk: false });
	expect(judge(pair(ok, ok), check(false))).toMatchObject({ verdict: "problems found", checksOk: false });
	expect(judge(pair("(StandardsReviewer timed out after 10 minutes)", ok), check(false))).toMatchObject({ verdict: "problems found", checksOk: false });
});

test("a passing check leaves the verdict to the reviewers; a killed one, or none configured, is not verified", () => {
	expect(judge({ CombinedReviewer: ok }, check(true))).toMatchObject({ verdict: "passed", checksOk: true });
	expect(judge({ CombinedReviewer: "FINDINGS: 1" }, check(true)).verdict).toBe("problems found");
	expect(judge({}, check(false, true))).toMatchObject({ verdict: "not verified", checksOk: undefined });
	expect(judge({ CombinedReviewer: "(CombinedReviewer timed out after 5 minutes)" }, check(true)).verdict).toBe("not verified");
	expect(judge({ CombinedReviewer: ok }, "unconfigured").verdict).toBe("not verified");
	expect(judge({ CombinedReviewer: "FINDINGS: 2" }, "unconfigured").verdict).toBe("problems found");
	expect(judge({ CombinedReviewer: ok }).verdict).toBe("passed"); // no check ran (docs-only diff): not a gap
});

test("nextStep: findings go back once; a failing check loops until 3 rounds have failed it, then stops; a 20-minute check cap, 10-minute reviewers", () => {
	expect(CHECK_TIMEOUT_MS).toBe(20 * 60_000);
	expect(REVIEW_TIMEOUT_MS).toBe(10 * 60_000);
	// A reviewer's budget grows a minute per 100 changed lines past the base 10 minutes, up to 30.
	expect([0, 99, 100, 550, 2000, 100_000].map(reviewTimeoutMs)).toEqual([10, 10, 11, 15, 30, 30].map((m) => m * 60_000));
	// The count is the rounds whose check (or prove-it-works) failed, this one included; review-only rounds do not count.
	const cases: [Parameters<typeof nextStep>, string][] = [
		[["passed", 0], "done"],
		[["not verified", 0], "not verified"],
		[["not verified", 3], "not verified"],
		[["problems found", 0], "fix"], // reviewer findings: fix (the fix is reviewed) or dismiss
		[["problems found", 3], "fix"], // reviewers that ran after failing checks still get their one answer
		[["problems found", 1, true], "fix"],
		[["problems found", 2, true], "fix"],
		[["problems found", 3, true], "stop"],
		[["problems found", 4, true], "stop"],
	];
	for (const [args, step] of cases) expect({ args, step: nextStep(...args) }).toEqual({ args, step });
});

test("describeCheck: the reviewers' note and the round's status for each check result, said once", () => {
	const cases: [Parameters<typeof describeCheck>[0], string, string | undefined][] = [
		[check(true), "The repo's checks `make test` already ran on the changed files and passed; do not rerun them.", "Checks pass"],
		[check(false), "The repo's checks `make test` did not pass.", "Checks FAIL (exit 2)"],
		[check(false, true), "The repo's checks `make test` did not pass.", "Checks not verified (timed out)"],
		["unconfigured", "No checks are configured; run none.", "Checks not verified (none configured)"],
		[undefined, "No tests ran; do not run any.", undefined],
	];
	for (const [c, note, status] of cases) expect({ c, ...describeCheck(c) }).toEqual({ c, note, ...(status && { status }) });
});

test("reviewPrompts and provePrompt: each reviewer gets the scope and its own brief", () => {
	const scope = { root: "/r", base: "B", state: "S", files: ["a.ts", "b.ts"] };
	const p = reviewPrompts(scope, "change a.ts", "User: go", "NOTE");
	const cases: [string, string, string[], string[]][] = [
		["CombinedReviewer", p.CombinedReviewer, ["git diff B S", "a.ts, b.ts", "standards", "Skip anything tooling enforces", "NOTE", "change a.ts", "User: go", "Quote the spec line"], []],
		["StandardsReviewer", p.StandardsReviewer, ["git diff B S", "not the spec", "Skip anything tooling enforces", "NOTE"], ["change a.ts", "User: go"]],
		["SpecReviewer", p.SpecReviewer, ["git diff B S", "change a.ts", "User: go", "Check the spec only", "Quote the spec line"], ["NOTE", "tooling"]],
		["prove", provePrompt("prove-app", scope), ["`prove-app` skill", "git diff B S", "Modify no files", "`VERDICT: PASS` or `VERDICT: FAIL`"], ["FINDINGS"]],
	];
	for (const [who, prompt, has, hasNot] of cases) {
		for (const s of has) expect({ who, s, has: prompt.includes(s) }).toEqual({ who, s, has: true });
		for (const s of hasNot) expect({ who, s, has: prompt.includes(s) }).toEqual({ who, s, has: false });
	}
	for (const r of ["CombinedReviewer", "StandardsReviewer", "SpecReviewer"] as const) expect(p[r]).toContain("`- <file>:<line> — <short text>`");
});

test("reviewPrompts adds the branch's issues to the spec block of Spec and Combined only; none leaves the prompts as they were", () => {
	const scope = { root: "/r", base: "B", state: "S", files: ["a.ts"] };
	const plain = reviewPrompts(scope, "change a.ts", "User: go", "NOTE");
	expect(reviewPrompts(scope, "change a.ts", "User: go", "NOTE", "")).toEqual(plain);
	const p = reviewPrompts(scope, "change a.ts", "User: go", "NOTE", "#12 Spec\nISSUE-TEXT");
	for (const r of ["CombinedReviewer", "SpecReviewer"] as const) {
		expect(p[r]).toContain("ISSUE-TEXT");
		expect(p[r]).toContain("User: go"); // the conversation still counts
		expect(p[r]).toContain("decisions recorded on them");
	}
	expect(p.StandardsReviewer).toBe(plain.StandardsReviewer);
});

test("branchIssue reads the issue number of `<n>-<slug>` and `spec/<n>-<slug>` branches only", () => {
	const cases: [string | undefined, number | undefined][] = [
		["spec/12-foo", 12],
		["196-spec-review", 196],
		["feature-x", undefined],
		["12", undefined],
		["spec/foo-12", undefined],
		["other/12-foo", undefined],
		[undefined, undefined],
	];
	for (const [branch, n] of cases) expect({ branch, n: branchIssue(branch) }).toEqual({ branch, n });
});

test("issueFits: most of the branch slug's words start like words of the issue title (slugs abridge), else not", () => {
	const raw = (title: unknown) => JSON.stringify({ number: 1, title });
	const cases: [string, string, boolean][] = [
		["spec/256-verify-gate-recipe-prelude-fixes", "Spec: verify-gate, recipe and prelude fixes batch", true],
		["229-rerun-checks-after-main-merge", "shippediduda step 7: rerun checks when merging main touches files the PR changed", true],
		["105-sized-reviewers-one-round", "Verify gate sizes reviewers by diff and reviews once per task", true],
		["231-handoff-never-commit-default-branch", "handoff_session: never commit the handoff doc on the default branch", true],
		["99-register-skills-as-bare-commands", "feat: register every skill as a bare /name command; drop thin prompt wrappers", true],
		["2-column-layout", "Fix the login redirect", false],
		["20261216-hotfix", "Retro notes are issues", false],
		["12-foo-bar-baz", "Foo only", false],
	];
	for (const [branch, title, fits] of cases) expect({ branch, fits: issueFits(branch, raw(title)) }).toEqual({ branch, fits });
	for (const bad of ["not json", raw(undefined)]) expect(issueFits("12-foo", bad)).toBe(false);
});

test("issuesText: each issue's title, body and comments in order, bounded per issue and overall; unreadable JSON skipped", () => {
	const issue = (number: number, body: string, comments: string[]) =>
		JSON.stringify({ number, title: `T${number}`, body, comments: comments.map((c, i) => ({ author: { login: `u${i}` }, body: c })) });
	expect(issuesText([issue(12, "spec body", ["keep 4 KB", "vendor main"]), "not json", issue(13, "ticket body", [])])).toBe(
		"#12 T12\nspec body\nComments, oldest first:\nu0: keep 4 KB\nu1: vendor main\n\n#13 T13\nticket body",
	);
	// A long body and thread: the body is cut, the newest comments kept within the issue's budget.
	const long = issuesText([issue(1, "b".repeat(5000), [...Array.from({ length: 20 }, () => "old ".repeat(100)), "NEWEST"])], 3000);
	expect(long.length).toBeLessThanOrEqual(3000);
	expect(long).toContain("NEWEST");
	expect(long).toContain("b…");
	// Past the overall budget, later issues are dropped.
	const many = issuesText(Array.from({ length: 20 }, (_, i) => issue(i + 1, "x".repeat(2000), [])), 3000, 10000);
	expect(many.length).toBeLessThanOrEqual(10000);
	expect(many).toContain("#1 T1");
	expect(many).not.toContain("#20 T20");
});

test("repoReport: the round's status line per repo, and its full text with every report under its own heading", () => {
	const base = { root: "/r", check: check(true) as Parameters<typeof repoReport>[0]["check"], reviewers: ["CombinedReviewer"] as const, reports: { CombinedReviewer: ok }, spent: false };
	const cases: [string, Partial<Parameters<typeof repoReport>[0]>, string][] = [
		["passed", {}, "/r: Checks pass · CombinedReviewer clean"],
		["failing check, no reviewers", { check: check(false), reviewers: [], reports: {} }, "/r: Checks FAIL (exit 2)"],
		["unconfigured", { check: "unconfigured" }, "/r: Checks not verified (none configured) · CombinedReviewer clean"],
		["docs only", { check: undefined }, "/r: CombinedReviewer clean"],
		["spent", { reviewers: [], reports: {}, spent: true }, "/r: Checks pass · reviewed earlier"],
		["re-reviewed", { why: "re-reviewed (200 lines changed since the last review, over 150)" }, "/r: Checks pass · CombinedReviewer clean · re-reviewed (200 lines changed since the last review, over 150)"],
		["prove", { skill: "prove-app", proveReport: "VERDICT: PASS" }, "/r: Checks pass · CombinedReviewer clean · Prove-it-works PASS"],
		["deprecated", { deprecated: "quickTest" }, '/r: Checks pass · CombinedReviewer clean (`quickTest` is deprecated; set pibbi.verifyGate.check in .pi/settings.json, files arrive as "$@")'],
	];
	for (const [name, over, line] of cases) {
		const r = { ...base, ...over } as Parameters<typeof repoReport>[0];
		const got = repoReport({ ...r, judgement: judgeReports(r.reports, r.check, r.proveReport) });
		expect({ name, line: got.line }).toEqual({ name, line });
		expect(got.text.startsWith(`### /r\n${line.slice("/r: ".length)}`)).toBe(true);
	}
	const full = repoReport({ ...base, reports: { CombinedReviewer: "- a.ts:1 — x\nFINDINGS: 1" }, judgement: judgeReports({ CombinedReviewer: "- a.ts:1 — x\nFINDINGS: 1" }, check(true)), skill: "prove-app", proveReport: "VERDICT: PASS" });
	expect(full.text).not.toContain("#### Checks"); // a passing check posts no output
	expect(full.text).toContain("#### CombinedReviewer\n- a.ts:1 — x\nFINDINGS: 1");
	expect(full.text).toContain("#### Prove-it-works (`prove-app` skill)\nVERDICT: PASS");
});

test("repoReport: only a check that did not pass gets its output block", () => {
	const report = (c: Parameters<typeof repoReport>[0]["check"]) =>
		repoReport({ root: "/r", check: c, reviewers: [], reports: {}, judgement: judgeReports({}, c), spent: false }).text;
	expect(report({ ...check(true), output: "all green" })).toBe("### /r\nChecks pass\n\n");
	expect(report({ ...check(false), output: "boom" })).toBe("### /r\nChecks FAIL (exit 2)\n\n#### Checks `make test` (exit 2)\n```\nboom\n```\n\n");
	expect(report({ ...check(false, true), output: "slow" })).toContain("#### Checks `make test` (exit 137)\n```\nslow\n```");
	expect(report("unconfigured")).not.toContain("#### Checks");
});

test("overall: problems found beat not verified, which beats passed", () => {
	expect(overall(["passed", "passed"])).toBe("passed");
	expect(overall(["passed", "not verified"])).toBe("not verified");
	expect(overall(["not verified", "problems found", "passed"])).toBe("problems found");
});

test("a timed-out combined reviewer is not verified; its findings are problems", () => {
	expect(judge({ CombinedReviewer: "(CombinedReviewer timed out after 5 minutes)" })).toMatchObject({ verdict: "not verified", CombinedReviewer: "not verified" });
	expect(judge({ CombinedReviewer: "FINDINGS: 1" })).toMatchObject({ verdict: "problems found", checksOk: true });
	expect(judge({ CombinedReviewer: ok }).verdict).toBe("passed");
});

test("gateCommand: missing file is no gate, a broken file throws", () => {
	expect(gateCommand(undefined)).toBeUndefined();
	expect(gateCommand('{"command": "pnpm test && pnpm lint"}')).toBe("pnpm test && pnpm lint");
	for (const bad of ["{", "{}", '{"command": ""}', '{"command": ["a"]}', "null"]) expect(() => gateCommand(bad)).toThrow();
});

test("reviewers pass only with FINDINGS: NONE or 0", () => {
	expect(judge(pair("FINDINGS: 0", ok)).verdict).toBe("passed");
	expect(judge(pair("FINDINGS: 2", ok))).toMatchObject({ verdict: "problems found", StandardsReviewer: "issues" });
	expect(judge(pair(ok, "(SpecReviewer could not start)"))).toMatchObject({ verdict: "not verified", SpecReviewer: "not verified" });
});

test("the last line wins over echoed instructions", () => {
	expect(judge(pair("End with `FINDINGS: NONE` or `FINDINGS: <count>`.\nFINDINGS: 3", ok)).status.StandardsReviewer).toBe("issues");
	expect(judge(pair("FINDINGS: 2 in the last round\nFINDINGS: NONE", ok)).verdict).toBe("passed");
});

test("markdown around the value still parses", () => {
	expect(judge(pair("**FINDINGS:** NONE", "FINDINGS: `0`")).verdict).toBe("passed");
	expect(judge(pair("**FINDINGS:** `2`", ok)).status.StandardsReviewer).toBe("issues");
});

test("findingsOf: the top-level `<file>:<line>` list items, else every top-level item; none in a clean report", () => {
	const cases: [string, string, string[]][] = [
		["requested format", "Two problems.\n- a.ts:1 — off by one\n  It skips the last row.\n- b.ts:9 — unused import\nFINDINGS: 2", ["a.ts:1 — off by one", "b.ts:9 — unused import"]],
		["numbered and starred", "1. a.ts:1 — x\n* src/b.ts:20 - y\nFINDINGS: 2", ["a.ts:1 — x", "src/b.ts:20 - y"]],
		["why-lines and nested items dropped", "- a.ts:1 — x\n- Why: it breaks callers\n  - a.ts:2 — nested\nFINDINGS: 1", ["a.ts:1 — x"]],
		["no file:line: every top-level item", "- missing tests for the parser\n- README not updated\nFINDINGS: 2", ["missing tests for the parser", "README not updated"]],
		["clean", "FINDINGS: NONE", []],
		["prose only", "Something is off.\nFINDINGS: 1", []],
	];
	for (const [name, report, want] of cases) expect({ name, got: findingsOf(report) }).toEqual({ name, got: want });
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
	const { writeFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const dir = await tempDir("vg-test-");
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

test("mergeAdjusted drops the default branch's changes merged in, keeps the task's own", async () => {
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
	const adjusted = await mergeAdjusted(git, base, head, "main");
	expect(await diff(adjusted, state)).toEqual(["after.ts", "mine.ts"]); // pre-task dirty.ts stays out too
});

test("mergeAdjusted keeps the plain base without merges, without a head, or when HEAD was rewritten", async () => {
	const { git, write, commit } = await repo();
	const base = (await snapshot(git))!;
	const head = (await git(["rev-parse", "HEAD"]))!;
	await write("mine.ts", "y");
	await commit("mine");
	expect(await mergeAdjusted(git, base, head, "main")).toBe(base);
	expect(await mergeAdjusted(git, base, undefined, "main")).toBe(base);
	await git(["checkout", "-q", "--orphan", "fresh"]);
	await commit("rewritten");
	expect(await mergeAdjusted(git, base, head, "main")).toBe(base);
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
	expect(await mergeAdjusted(git, base, head, "main")).toBe(base);
});

test("fastForwarded moves the base over the default branch's fast-forwarded commits and carries uncommitted changes", async () => {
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
	const moved = await fastForwarded(git, base, "main");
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
	expect(await fastForwarded(git, clean, "main")).toEqual(clean); // HEAD has not moved
	await git(["merge", "-q", "--ff-only", "other"]);
	expect(await fastForwarded(git, dirty, "main")).toEqual(dirty);
	expect(await fastForwarded(git, { tree: clean.tree }, "main")).toEqual({ tree: clean.tree });
	await git(["reset", "-q", "--hard", head]);
	await write("mine.ts", "y");
	await commit("mine"); // the task's own commit is not skipped
	expect(await fastForwarded(git, clean, "main")).toEqual(clean);
});

test("without the default branch's ref, or on a branch with its own commits, a landed branch stays in the diff", async () => {
	const { git, write, commit } = await repo();
	await git(["checkout", "-qb", "spec"]);
	await write("spec.ts", "s");
	await commit("spec's own");
	const base = { tree: (await snapshot(git))!, head: (await git(["rev-parse", "HEAD"]))! };
	await git(["checkout", "-qb", "ticket"]);
	await write("ticket.ts", "t");
	await commit("ticket");
	await git(["checkout", "-q", "spec"]);
	await git(["merge", "-q", "--ff-only", "ticket"]);
	expect(await fastForwarded(git, base, "main")).toEqual(base);
	expect(await fastForwarded(git, base, "gone")).toEqual(base);
	await git(["reset", "-q", "--hard", base.head]);
	await git(["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-ff", "--no-edit", "ticket"]);
	expect(await mergeAdjusted(git, base.tree, base.head, "main")).toBe(base.tree);
	expect(await mergeAdjusted(git, base.tree, base.head, "gone")).toBe(base.tree);
});

test("snapshot ignores changes made before it and sees edits, new files and commits after", async () => {
	const { writeFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const dir = await tempDir("vg-test-");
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

// Racy git: an edit in the same second the index was written keeps the cached size and mtime, so only the index's own
// mtime tells git to rehash it. Faked with fixed mtimes (ctime ignored) instead of waiting for a second boundary.
test("snapshot sees a same-size edit made in the same second the index was written", async () => {
	const { utimes } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const { git, write, commit } = await repo();
	const file = join((await git(["rev-parse", "--show-toplevel"]))!, "a.ts");
	const t = new Date(Date.now() - 60_000);
	await git(["config", "core.trustctime", "false"]);
	await write("a.ts", "1\n");
	await utimes(file, t, t);
	await commit("a");
	const before = await snapshot(git);
	await write("a.ts", "2\n"); // same size, same inode
	await utimes(file, t, t);
	const index = (await git(["rev-parse", "--path-format=absolute", "--git-path", "index"]))!;
	await utimes(index, t, t);
	expect(await snapshot(git)).not.toBe(before);
});

// A subagent's final text for its type and prompt; the default passes.
type Reply = (type: string, prompt: string) => string;
const passReply: Reply = () => "STRICT: no\nFINDINGS: NONE";

// The gate driven end to end through a fake host: real git in a temp repo, a stub subagent fleet that records
// which reviewers were spawned (and their prompts) and answers through `host.reply`, passing by default; set it to
// return findings. `files` are committed with the initial state.
// statfs of a file system with this much of its inodes and space used, in percent.
const tmpUse = (inodes: number, space: number) => ({ files: 1000, ffree: 1000 - inodes * 10, blocks: 1000, bfree: 1000 - space * 10, bavail: 1000 - space * 10 });

// `heavy`: the slot command the gate finds; none by default, so no test depends on the machine it runs on. null: the
// gate looks on PATH itself.
async function gateHost(settings?: object, files: Record<string, string> = {}, heavy: string | null | undefined = undefined) {
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { dirname, join } = await import("node:path");
	const dir = await tempDir("vg-host-");
	const sh = (cmd: string, args: string[], cwd = dir) => spawnSync(cmd, args, { cwd, encoding: "utf8" });
	const write = async (f: string, s: string) => {
		await mkdir(dirname(join(dir, f)), { recursive: true });
		await writeFile(join(dir, f), s);
	};
	const settingsJson = (verifyGate: object) => JSON.stringify({ pibbi: { verifyGate } });
	sh("git", ["init", "-q", "-b", "main"]);
	await write("a.ts", "1\n");
	if (settings) await write(".pi/settings.json", settingsJson(settings));
	for (const [f, s] of Object.entries(files)) await write(f, s);
	sh("git", ["add", "-A"]);
	sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
	sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	const spawned: string[] = [];
	const options: any[] = []; // the options of each spawn, in the order of `spawned`
	let userSettings: object = {}; // what pi.getSettings() returns: the profile
	let available = [{ provider: "relay", id: "big" }, { provider: "relay", id: "bigger" }];
	const prompts: Record<string, string> = {}; // agent type -> its latest prompt
	let reply: Reply = passReply;
	let spawnError: string | undefined; // set: every spawn is refused with it
	const refused = new Set<string>(); // agent types pi-subagents no longer knows, as after a package update
	let gitFails = (_args: string[]) => false; // git calls that exit 128
	const execs: { command: string; args: string[]; timeout?: number }[] = [];
	// `forge` never reaches the network: each call is recorded and answered by `host.gh` (default: fails, as without auth).
	const ghCalls: string[][] = [];
	let gh: (args: string[]) => { code: number; stdout: string } = () => ({ code: 1, stdout: "" });
	const order: string[] = []; // checks and reviewer spawns, in the order they started
	const messages: string[] = [];
	const usage: any[] = []; // what the gate reported to usage stats
	const running: boolean[] = []; // whether a round runs, as the session state hears it
	const bus = new Map<string, Array<(d: any) => void>>([
		["pibbi:usage", [(d) => usage.push(d)]],
		["pibbi:verify-gate", [(d) => running.push(d.running)]],
	]);
	let stale = false; // set once the session has shut down: pi then throws on any use of its pi or ctx
	const live = () => {
		if (stale) throw new Error("This extension ctx is stale");
	};
	const emit = (name: string, d: any) => {
		for (const h of bus.get(name) ?? []) h(d);
	};
	const handlers = new Map<string, (e: any, ctx: any) => unknown>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const pi = {
		on: (name: string, h: any) => handlers.set(name, h),
		events: {
			on: (name: string, h: (d: any) => void) => {
				bus.set(name, [...(bus.get(name) ?? []), h]);
				return () => bus.set(name, (bus.get(name) ?? []).filter((x) => x !== h));
			},
			emit: (name: string, d: any) => {
				live();
				if (name === "subagents:rpc:spawn") {
					spawned.push(d.type);
					options.push(d.options);
					order.push(d.type);
					prompts[d.type] = d.prompt;
					const id = `agent-${spawned.length}`;
					const result = reply(d.type, d.prompt);
					setImmediate(() => {
						if (refused.has(d.type)) return emit(`subagents:rpc:spawn:reply:${d.requestId}`, { success: false, error: `Unknown or disabled agent type: "${d.type}".` });
						if (spawnError) return emit(`subagents:rpc:spawn:reply:${d.requestId}`, { success: false, error: spawnError });
						emit(`subagents:rpc:spawn:reply:${d.requestId}`, { success: true, data: { id } });
						emit("subagents:completed", { id, result });
					});
				} else emit(name, d);
			},
		},
		getSettings: () => {
			live();
			return userSettings;
		},
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: (name: string, c: any) => commands.set(name, c),
		registerMessageRenderer: () => {},
		sendMessage: (m: any) => {
			live();
			messages.push(m.content);
		},
		exec: async (command: string, args: string[], opts: { cwd?: string; timeout?: number }) => {
			live();
			if (command === "forge") {
				ghCalls.push(args);
				return { ...gh(args), stderr: "", killed: false };
			}
			if (gitFails(args)) return { code: 128, stdout: "", stderr: "fatal", killed: false };
			const p = sh(command, args, opts.cwd);
			return { code: p.status, stdout: p.stdout, stderr: p.stderr, killed: false };
		},
	};
	let disk = tmpUse(50, 50); // how full the temp directory's file system says it is, faked
	let fullDir: string | undefined; // set: only this directory's file system is full
	// The check runs through the group runner: recorded, `sleep` stands in for a timeout. Through `heavy` it is run for
	// real, by the runner itself.
	const load = () => verifyGate(pi as any, async (command, args, opts) => {
		execs.push({ command, args, timeout: opts.timeout });
		order.push("check");
		if (command !== "bash" || opts.signal?.aborted) return execGroup(command, args, opts);
		if (args.join(" ").includes("sleep")) return { code: 137, stdout: "", stderr: "", killed: true };
		const p = sh(command, args, opts.cwd);
		return { code: p.status ?? 1, stdout: p.stdout, stderr: p.stderr, killed: false };
	}, async (path: string) => (fullDir === undefined ? disk : path === fullDir ? tmpUse(100, 100) : tmpUse(10, 10)), heavy === null ? undefined : () => heavy);
	load();
	const ctx = {
		cwd: dir,
		modelRegistry: { getAvailable: () => available },
		hasUI: true,
		isIdle: () => true,
		hasPendingMessages: () => false,
		waitForIdle: async () => {},
		sessionManager: { getBranch: () => (live(), session) },
		ui: { notify: () => live(), setStatus: () => live() },
	};
	const session: any[] = []; // the session's entries, as pi's getBranch gives them
	const newTask = () => handlers.get("before_agent_start")!({ prompt: "change a.ts" }, ctx);
	await newTask();
	return {
		tools,
		ctx,
		newTask,
		restart: load, // a fresh session on the same worktree: the extension starts with no state
		session,
		dir,
		spawned,
		options,
		set userSettings(s: object) {
			userSettings = s;
		},
		set available(models: typeof available) {
			available = models;
		},
		prompts,
		set reply(r: Reply) {
			reply = r;
		},
		refused,
		set spawnError(e: string) {
			spawnError = e;
		},
		set fullDir(d: string) {
			fullDir = d;
		},
		set disk(d: ReturnType<typeof tmpUse>) {
			disk = d;
		},
		execs,
		ghCalls,
		set gitFails(f: (args: string[]) => boolean) {
			gitFails = f;
		},
		set gh(g: (args: string[]) => { code: number; stdout: string }) {
			gh = g;
		},
		order,
		messages,
		usage,
		running,
		sh,
		write,
		settings: (verifyGate: object) => write(".pi/settings.json", settingsJson(verifyGate)),
		remove: async (f: string) => (await import("node:fs/promises")).rm(join(dir, f)),
		commit: (m: string) => {
			sh("git", ["add", "-A"]);
			sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", m]);
		},
		taskDone: async () => {
			await tools.get("task_done").execute();
			await handlers.get("agent_settled")!({}, ctx);
		},
		verifyGate: async (signal?: AbortSignal): Promise<string> => (await tools.get("verify_gate").execute("id", { path: dir }, signal, undefined, ctx)).content[0].text,
		shutdown: async () => {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
			stale = true;
		},
		verify: (args: string) => commands.get("verify").handler(args, ctx),
		bash: (command: string) => handlers.get("tool_call")!({ toolName: "bash", input: { command } }, ctx),
	};
}

// A second repo the task touches (tracked through a `cd`), with its own check settings.
async function otherRepo(h: Awaited<ReturnType<typeof gateHost>>, settings?: object) {
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { dirname, join } = await import("node:path");
	const dir = await tempDir("vg-other-");
	const write = async (f: string, s: string) => {
		await mkdir(dirname(join(dir, f)), { recursive: true });
		await writeFile(join(dir, f), s);
	};
	h.sh("git", ["init", "-q", "-b", "main"], dir);
	await write("b.ts", "1\n");
	if (settings) await write(".pi/settings.json", JSON.stringify({ pibbi: { verifyGate: settings } }));
	h.sh("git", ["add", "-A"], dir);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], dir);
	await h.bash(`cd ${dir}`);
	return { dir, write };
}

const passing = { check: "true" };

test("the check runs first on task_done, /verify and verify_gate; only /verify and verify_gate launch reviewers after it", async () => {
	const runs: [string, (h: Awaited<ReturnType<typeof gateHost>>) => Promise<unknown>, string[]][] = [
		["task_done", (h) => h.taskDone(), ["check"]],
		["/verify", (h) => h.verify(""), ["check", "CombinedReviewer"]],
		["verify_gate", (h) => h.verifyGate(), ["check", "CombinedReviewer"]],
	];
	for (const [name, run, order] of runs) {
		const h = await gateHost(passing);
		await h.write("a.ts", "2\n");
		const text = await run(h);
		expect({ name, order: h.order, checks: h.execs.length }).toEqual({ name, order, checks: 1 });
		expect(typeof text === "string" ? text : h.messages.at(-1)).toContain("passed");
	}
});

test("/verify with a diff launches exactly the one combined light reviewer by default", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.messages.at(-1)).toContain("passed");
});

test("task_done with a diff runs the check and launches no reviewer; a pass posts the summary line only, no check output", async () => {
	const h = await gateHost({ check: "echo check-output; true" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.order).toEqual(["check"]);
	expect(h.running).toEqual([true, false]);
	expect(h.spawned).toEqual([]);
	const root = h.sh("git", ["rev-parse", "--show-toplevel"]).stdout.trim();
	expect(h.messages).toEqual([`verify-gate round 1: passed\n  ${root}: Checks pass`]);
});

test("task_done with a failing check returns its output; past 1500 characters only the tail plus the full output's log path", async () => {
	const { readFile, rm } = await import("node:fs/promises");
	const { join } = await import("node:path");
	// A script, so the markers are not in the command the report names.
	const h = await gateHost({ check: "bash fail.sh" }, { "fail.sh": "echo HEAD-MARK; for i in $(seq 1 400); do echo line-$i; done; echo TAIL-MARK >&2; exit 1\n" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	const full = ["HEAD-MARK", ...Array.from({ length: 400 }, (_, i) => `line-${i + 1}`), "", "TAIL-MARK"].join("\n");
	const report = h.messages.at(-1)!;
	expect(h.spawned).toEqual([]);
	expect(report).toContain("problems found");
	expect(report).not.toContain("HEAD-MARK");
	const m = report.match(/```\n…([\s\S]*)\n\(full output: (.*)\)\n```/)!;
	expect(m[1]).toBe(full.slice(-1500));
	expect(m[1].endsWith("TAIL-MARK")).toBe(true);
	expect(m[2].startsWith(join(tmpdir(), "pibbi-verify-gate", ""))).toBe(true);
	expect(await readFile(m[2], "utf8")).toBe(full);
	await rm(m[2]);
});

const lines = (n: number) => Array.from({ length: n }, (_, i) => `${i}\n`).join("");

test("a small diff gets the combined reviewer; 50 changed lines or 3 code files get Standards + Spec", async () => {
	const cases: [string, Record<string, string>, string[]][] = [
		["1 line", { "a.ts": "2\n" }, ["CombinedReviewer"]],
		["49 lines in 2 files", { "a.ts": lines(26), "b.ts": lines(24) }, ["CombinedReviewer"]], // a.ts keeps its line "1": 25 added
		["50 lines", { "a.ts": lines(51) }, two],
		["3 code files", { "a.ts": "2\n", "b.ts": "b\n", "c.ts": "c\n" }, two],
		["docs are not counted", { "a.ts": "2\n", "notes.md": lines(200), "guide.md": "g\n" }, ["CombinedReviewer"]],
	];
	for (const [name, files, want] of cases) {
		const h = await gateHost(passing);
		for (const [f, s] of Object.entries(files)) await h.write(f, s);
		await h.verify("");
		expect({ name, spawned: [...h.spawned].sort() }).toEqual({ name, spawned: want });
		expect(h.messages.at(-1)).toContain("passed");
	}
});

test("the reviewers' prompts name every changed file: docs and .pi files beside code, lockfiles as needing no review", async () => {
	for (const n of [2, 60]) {
		const h = await gateHost(passing);
		await h.write("a.ts", lines(n));
		await h.write("runbook.md", "r\n");
		await h.write("bun.lock", "l\n");
		await h.write(".pi/extensions/guard.ts", "g\n");
		await h.verify("");
		const prompts = Object.values(h.prompts);
		expect(prompts.length).toBe(n === 2 ? 1 : 2);
		for (const p of prompts) expect(p).toContain("Changed files: .pi/extensions/guard.ts, a.ts, runbook.md. Also changed, no review needed: bun.lock.");
	}
});

test("the reviewers' prompts: Standards skips what tooling enforces, Spec quotes the spec line, combined covers both", async () => {
	const big = await gateHost(passing);
	await big.write("a.ts", lines(60));
	await big.verify("");
	expect(big.prompts.StandardsReviewer).toContain("Skip anything tooling enforces");
	expect(big.prompts.StandardsReviewer).not.toContain("change a.ts"); // no spec: that is the Spec reviewer's
	expect(big.prompts.SpecReviewer).toContain("change a.ts");
	expect(big.prompts.SpecReviewer).toContain("Quote the spec line");
	const small = await gateHost(passing);
	await small.write("a.ts", "2\n");
	await small.verify("");
	expect(small.prompts.CombinedReviewer).toContain("Skip anything tooling enforces");
	expect(small.prompts.CombinedReviewer).toContain("change a.ts");
	for (const p of [big.prompts.StandardsReviewer, big.prompts.SpecReviewer, small.prompts.CombinedReviewer]) {
		expect(p).toContain("`- <file>:<line> — <short text>`");
	}
});

// forge's answers for spec #12 ("Foo the bar", fitting a `12-foo` branch) with ticket #13, each with a decision posted as a comment.
const ghSpec = (args: string[]) => {
	const view = (number: number, body: string, comment: string) => ({
		code: 0,
		stdout: JSON.stringify({ number, title: number === 12 ? "Foo the bar" : `Issue ${number}`, body, comments: [{ author: { login: "owner" }, body: comment }] }),
	});
	if (args.join(" ") === "issue view 12 --json subIssues --jq .subIssues.nodes[].number") return { code: 0, stdout: "13\n" };
	if (args.slice(0, 3).join(" ") === "issue view 12") return view(12, "SPEC-BODY", "SPEC-DECISION");
	if (args.slice(0, 3).join(" ") === "issue view 13") return view(13, "TICKET-BODY", "TICKET-DECISION");
	return { code: 1, stdout: "" };
};

test("on a `spec/<n>-<slug>` branch the Spec and Combined reviewers get the issue, its sub-issues and their comments; `feature-x` gets none", async () => {
	for (const [size, who] of [[lines(60), "SpecReviewer"], ["2\n", "CombinedReviewer"]] as const) {
		const h = await gateHost(passing);
		h.gh = ghSpec;
		h.sh("git", ["checkout", "-qb", "spec/12-foo"]);
		await h.write("a.ts", size);
		await h.verify("");
		for (const s of ["SPEC-BODY", "SPEC-DECISION", "TICKET-BODY", "TICKET-DECISION", "change a.ts"]) expect({ who, s, has: h.prompts[who].includes(s) }).toEqual({ who, s, has: true });
		if (who === "SpecReviewer") expect(h.prompts.StandardsReviewer).not.toContain("SPEC-DECISION");
		expect(h.messages.at(-1)).toContain("passed");
	}
	const plain = await gateHost(passing);
	const other = await gateHost(passing);
	other.gh = ghSpec;
	other.sh("git", ["checkout", "-qb", "feature-x"]);
	for (const h of [plain, other]) {
		await h.write("a.ts", "2\n");
		await h.verify("");
	}
	expect(other.ghCalls).toEqual([]);
	expect(other.prompts.CombinedReviewer.replaceAll(other.dir, "DIR")).toBe(plain.prompts.CombinedReviewer.replaceAll(plain.dir, "DIR"));
});

test("an issue whose title does not fit the branch's slug leaves the spec block unchanged", async () => {
	const plain = await gateHost(passing);
	await plain.write("a.ts", "2\n");
	await plain.verify("");
	const h = await gateHost(passing);
	h.gh = ghSpec;
	h.sh("git", ["checkout", "-qb", "12-column-layout"]); // issue 12 is "Foo the bar"
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.ghCalls.length > 0).toBe(true);
	expect(h.prompts.CombinedReviewer.replaceAll(h.dir, "DIR")).toBe(plain.prompts.CombinedReviewer.replaceAll(plain.dir, "DIR"));
	expect(h.messages.at(-1)).toContain("passed");
});

test("a failing or missing forge leaves the spec block unchanged and the gate still runs", async () => {
	const failures: [string, (args: string[]) => { code: number; stdout: string }][] = [
		["fails", () => ({ code: 1, stdout: "" })],
		["missing", () => {
			throw new Error("spawn forge ENOENT");
		}],
		["garbage", () => ({ code: 0, stdout: "not json" })],
	];
	const plain = await gateHost(passing);
	await plain.write("a.ts", "2\n");
	await plain.verify("");
	for (const [name, gh] of failures) {
		const h = await gateHost(passing);
		h.gh = gh;
		h.sh("git", ["checkout", "-qb", "spec/12-foo"]);
		await h.write("a.ts", "2\n");
		await h.verify("");
		expect({ name, called: h.ghCalls.length > 0 }).toEqual({ name, called: true });
		expect({ name, prompt: h.prompts.CombinedReviewer.replaceAll(h.dir, "DIR") }).toEqual({ name, prompt: plain.prompts.CombinedReviewer.replaceAll(plain.dir, "DIR") });
		expect(h.messages.at(-1)).toContain("passed");
	}
});

test("/verify posts findings per reviewer, verbatim and side by side; the next task_done runs the checks only", async () => {
	const h = await gateHost(passing);
	h.reply = (type) => `Report of ${type}.\n- a.ts:1 — ${type} finding\nFINDINGS: 1`;
	await h.write("a.ts", lines(60));
	await h.verify("");
	const report = h.messages.at(-1)!;
	expect(report).toContain("problems found");
	expect(report).toContain("#### StandardsReviewer\nReport of StandardsReviewer.\n- a.ts:1 — StandardsReviewer finding\nFINDINGS: 1");
	expect(report).toContain("#### SpecReviewer\nReport of SpecReviewer.\n- a.ts:1 — SpecReviewer finding\nFINDINGS: 1");
	expect(report).toContain("dismiss");
	expect(report).toContain("verify_gate or /verify also reviews just what changed after this review, tests and docs included (task_done does not)");
	await h.write("a.ts", lines(61)); // the fix
	await h.taskDone();
	expect([...h.spawned].sort()).toEqual(two); // no second review round
	expect(h.execs.length).toBe(2);
	expect(h.messages.at(-1)).toContain("round 2: passed");
	await h.newTask(); // the task ended with that pass: the next one is reviewed again
	await h.write("a.ts", `${lines(61)}new task\n`);
	await h.verify("");
	expect(h.spawned.length).toBe(3);
});

test("reviewer findings from /verify can be dismissed by calling task_done unchanged", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("problems found");
	const posted = h.messages.length;
	await h.taskDone(); // unchanged: dismissed
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.execs.length).toBe(1);
	expect(h.messages.length).toBe(posted);
});

test("a failing check spends no review round: once it passes, the reviewers run", async () => {
	const h = await gateHost({ check: "test ! -f broken" });
	await h.write("a.ts", "2\n");
	await h.write("broken", "x");
	await h.verify("");
	expect(h.spawned).toEqual([]);
	await h.remove("broken");
	await h.verify("");
	expect(h.order).toEqual(["check", "check", "CombinedReviewer"]);
	expect(h.messages.at(-1)).toContain("round 2: passed");
});

test("check failures in the checks-only rounds loop back until 3 rounds have failed, then go to the user", async () => {
	const h = await gateHost({ check: "test ! -f broken || { echo still-broken; exit 1; }" });
	h.reply = () => "- a.ts:1 — bug\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	await h.verify(""); // round 1: findings
	await h.write("a.ts", "3\n");
	await h.write("broken", "x");
	await h.taskDone(); // round 2: checks only, failing
	expect(h.messages.at(-1)).toContain("round 2: problems found");
	expect(h.messages.at(-1)).toContain("still-broken");
	expect(h.messages.at(-1)).toContain("Fix");
	await h.write("a.ts", "4\n");
	await h.taskDone(); // round 3: the second failing check; the review round does not count toward the cap
	expect(h.messages.at(-1)).toContain("round 3: problems found");
	expect(h.messages.at(-1)).not.toContain("stopping");
	await h.write("a.ts", "5\n");
	await h.taskDone(); // round 4: the third failing check, cap reached
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.execs.length).toBe(4);
	expect(h.messages.at(-1)).toContain("round 4: problems found — stopping after 3 rounds with failing checks; over to you");
	expect(h.messages.at(-1)).toContain("still-broken");
});

// The words a full file system gives, put together so this file and the test names never hold them whole.
const NO_SPACE = ["No space left", "on device"].join(" ");
const QUOTA = ["Disk quota", "exceeded"].join(" ");

test("a failed check with the temp directory full is reported as that, with its output, and counts no fix round", async () => {
	const cases: [string, ReturnType<typeof tmpUse>, string, string][] = [
		["inodes at 98%", tmpUse(98, 10), "boom", "inodes 98% used, space 10% used"],
		["space at 99%", tmpUse(10, 99), "boom", "inodes 10% used, space 99% used"],
		["the output says so", tmpUse(10, 20), `mktemp: ${NO_SPACE}`, "inodes 10% used, space 20% used"],
		["a full user quota", tmpUse(10, 80), `write /tmp/x: ${QUOTA}`, "inodes 10% used, space 80% used"],
	];
	for (const [name, disk, output, use] of cases) {
		const h = await gateHost({ check: `echo '${output}'; exit 1` });
		h.disk = disk;
		for (let i = 2; i < 6; i++) {
			await h.write("a.ts", `${i}\n`);
			await h.taskDone();
			const report = h.messages.at(-1)!;
			expect({ name, report: report.split("\n")[0] }).toEqual({ name, report: `verify-gate round 1: not verified — NOT VERIFIED: the temp directory is full (${tmpdir()}: ${use}): the failed check says nothing about your code, so do not look for a fault there, and this round counts as no fix round, so this work is not verified; run /verify later.` });
			expect(report).toContain(`\n${output}\n`);
		}
		expect(h.spawned).toEqual([]);
	}
});

test("a check that fails while /tmp is full is not verified either, though the session's temp directory has room", async () => {
	const h = await gateHost({ check: "echo boom; exit 1" });
	h.fullDir = "/tmp";
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("NOT VERIFIED: the temp directory is full (/tmp: inodes 100% used, space 100% used)");
});

test("a full temp directory keeps the fix rounds already counted, and verify_gate says not to push", async () => {
	const h = await gateHost({ check: "echo boom; exit 1" });
	for (let i = 2; i < 4; i++) {
		await h.write("a.ts", `${i}\n`);
		await h.taskDone(); // two real failures
	}
	h.disk = tmpUse(100, 10);
	await h.write("a.ts", "4\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("NOT VERIFIED: the temp directory is full");
	expect(h.messages.at(-1)).not.toContain("still fail");
	h.commit("change");
	const shipped = await h.verifyGate();
	expect(shipped).toContain("NOT VERIFIED: the temp directory is full");
	expect(shipped).toContain("Do not push or merge");
	h.disk = tmpUse(10, 10);
	await h.write("a.ts", "5\n");
	await h.taskDone(); // the third real failure
	expect(h.messages.at(-1)).toContain("stopping after 3 rounds with failing checks");
});

test("a failed check with room left is a normal failure, and a passed check on a full temp directory stays passed", async () => {
	const failed = await gateHost({ check: "echo boom; exit 1" });
	failed.disk = tmpUse(97.9, 97.9);
	await failed.write("a.ts", "2\n");
	await failed.taskDone();
	expect(failed.messages.at(-1)).toContain("round 1: problems found");
	expect(failed.messages.at(-1)).not.toContain("temp directory is full");

	const passed = await gateHost({ check: `echo '${NO_SPACE}'` });
	passed.disk = tmpUse(100, 100);
	await passed.write("a.ts", "2\n");
	await passed.taskDone();
	expect(passed.messages.at(-1)).toContain("round 1: passed");
	expect(passed.messages.at(-1)).not.toContain("temp directory is full");
});

test("the check-failure cap counts per repo: verify_gate passing in one repo does not reset another's count", async () => {
	const h = await gateHost(passing);
	const other = await otherRepo(h, { check: "echo still-broken; exit 1" });
	for (let i = 2; i < 4; i++) {
		await other.write("b.ts", `${i}\n`);
		await h.taskDone(); // the other repo's check fails: its rounds 1 and 2
		expect(h.messages.at(-1)).not.toContain("stopping");
	}
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("passed");
	await other.write("b.ts", "4\n");
	await h.taskDone(); // the other repo's third failing round
	expect(h.messages.at(-1)).toContain("stopping after 3 rounds with failing checks; over to you");
});

test("verify_gate sizes the reviewers over the whole branch diff from the fork point; the fix gets one reviewer, on the fix alone", async () => {
	const small = await gateHost(passing);
	await small.write("a.ts", "2\n");
	small.commit("small");
	expect(await small.verifyGate()).toContain("passed");
	expect(small.spawned).toEqual(["CombinedReviewer"]);
	expect(existsSync(join(small.dir, ".git", "pibbi-reviewed"))).toBe(false); // the default branch gets no marker
	const big = await gateHost(passing);
	big.reply = () => "- a.ts:1 — bug\nFINDINGS: 1";
	for (let i = 0; i < 3; i++) {
		await big.write("a.ts", lines(20 * (i + 1)));
		big.commit(`part ${i}`); // three commits of under 50 lines, 60 on the branch
	}
	const text = await big.verifyGate();
	expect([...big.spawned].sort()).toEqual(two);
	expect(text).toContain("call verify_gate again");
	big.reply = () => "FINDINGS: NONE";
	await big.write("a.ts", lines(61));
	big.commit("fix");
	expect(await big.verifyGate()).toContain("round 2: passed");
	expect(big.spawned.slice(2)).toEqual(["CombinedReviewer"]);
	expect(big.prompts.CombinedReviewer).toContain("re-reviews only the changes made since");
	expect(big.execs.length).toBe(2);
});

test("verify_gate reviews the whole branch from the fork point, but after /verify spent the task's review round only what changed since", async () => {
	const fresh = await gateHost(passing);
	fresh.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await fresh.write("a.ts", "2\n");
	fresh.commit("change");
	expect(await fresh.verifyGate()).toContain("round 1: problems found");
	expect(fresh.prompts.CombinedReviewer).toContain(`git diff ${fresh.sh("git", ["rev-parse", "origin/main^{tree}"]).stdout.trim()} `);
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	await h.verify(""); // the task's review round is spent
	h.reply = () => "FINDINGS: NONE";
	await h.write("a.ts", "3\n");
	h.commit("fix");
	expect(await h.verifyGate()).toContain("round 2: passed");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain("re-reviews only the changes made since");
	expect(h.execs.length).toBe(2);
});

test("verify_gate unchanged after a round says nothing is new since it; only a branch empty against its fork point says no changes", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found");
	expect(await h.verifyGate()).toBe("verify-gate: no new changes since round 1; checks reused — passed."); // findings dismissed
	expect(h.execs.length).toBe(1);
	const empty = await gateHost(passing);
	expect(await empty.verifyGate()).toBe("verify-gate: no changes on this branch to verify — passed.");
	expect(empty.execs.length).toBe(0);
});

// A ticket branch landed on its spec branch, the way `land` does it, in the worktree the gate then runs on.
const landTicket = async (h: Awaited<ReturnType<typeof gateHost>>, land: string[]) => {
	h.sh("git", ["checkout", "-qb", "spec/1-x"]);
	h.sh("git", ["checkout", "-qb", "ticket"]);
	await h.write("a.ts", "2\n");
	h.commit("ticket");
	h.sh("git", ["checkout", "-q", "spec/1-x"]);
	await h.newTask();
	expect(h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...land, "ticket"]).status).toBe(0);
};
const mainTree = (h: Awaited<ReturnType<typeof gateHost>>) => h.sh("git", ["rev-parse", "origin/main^{tree}"]).stdout.trim();

const merges = [["merge", "-q", "--ff-only"], ["merge", "-q", "--no-ff", "--no-edit"]];
for (const land of [...merges, ["cherry-pick"]]) {
	test(`verify_gate reviews a ticket landed on its spec branch with git ${land.join(" ")}: the whole diff against main, not \"no changes\" or only what came after`, async () => {
		const h = await gateHost(passing);
		await landTicket(h, land);
		const out = await h.verifyGate();
		expect(out).toContain("round 1: passed");
		expect(out).toContain("CombinedReviewer clean · reviewers got the whole branch: 1 file changed, 1 insertion(+), 1 deletion(-)");
		expect(h.order).toEqual(["check", "CombinedReviewer"]);
		const leftover = await gateHost(passing);
		await landTicket(leftover, land);
		await leftover.write("RESUME.md", "notes\n");
		leftover.commit("resume");
		expect(await leftover.verifyGate()).toContain("round 1: passed");
		const [, from, to] = leftover.prompts.CombinedReviewer.match(/git diff ([0-9a-f]{40}) ([0-9a-f]{40})/)!;
		expect(from).toBe(mainTree(leftover));
		expect(to).toBe(leftover.sh("git", ["rev-parse", "HEAD^{tree}"]).stdout.trim());
		expect(leftover.execs[0].args).toContain("a.ts");
	});
}

for (const land of merges) {
	test(`main brought in by a ticket landed with git ${land.join(" ")} is not reviewed; the ticket is`, async () => {
		const h = await gateHost(passing);
		h.sh("git", ["checkout", "-qb", "ticket"]);
		await h.write("a.ts", "2\n");
		h.commit("ticket");
		h.sh("git", ["checkout", "-q", "main"]);
		await h.write("b.ts", lines(300));
		h.commit("main moves on");
		h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
		h.sh("git", ["checkout", "-qb", "spec/1-x", "HEAD~1"]);
		h.sh("git", ["checkout", "-q", "ticket"]);
		h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
		h.sh("git", ["checkout", "-q", "spec/1-x"]);
		await h.taskDone(); // the setup's changes: end that task, so the next base is taken here
		h.execs.length = 0;
		await h.newTask();
		h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...land, "ticket"]);
		await h.verify("");
		expect(h.spawned).toEqual(["CombinedReviewer"]);
		expect(h.execs[0].args.slice(-1)).toEqual(["a.ts"]);
		expect(h.execs[0].args).not.toContain("b.ts");
	});
}

// The reported sequences (Jobbi #3309): the session's cwd is the spec worktree, seen while it is at main; each ticket is
// built on its own branch in another worktree and landed here with `git merge <land>`.
const specWorktree = async (settings: object = passing) => {
	const h = await gateHost(settings);
	h.sh("git", ["checkout", "-qb", "spec/1-x"]);
	await h.newTask();
	return h;
};
const landFromWorktree = async (h: Awaited<ReturnType<typeof gateHost>>, ticket: string, files: Record<string, string>, land: string[]) => {
	const { writeFile } = await import("node:fs/promises");
	const dir = join(await tempDir("vg-ticket-"), "wt");
	expect(h.sh("git", ["worktree", "add", "-q", "-b", ticket, dir, "spec/1-x"]).status).toBe(0);
	for (const [f, s] of Object.entries(files)) await writeFile(join(dir, f), s);
	h.sh("git", ["add", "-A"], dir);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", ticket], dir);
	expect(h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", ...land, ticket]).status).toBe(0);
};
const headTree = (h: Awaited<ReturnType<typeof gateHost>>) => h.sh("git", ["rev-parse", "HEAD^{tree}"]).stdout.trim();
const reviewedDiff = (h: Awaited<ReturnType<typeof gateHost>>, who: string) => h.prompts[who].match(/git diff ([0-9a-f]{40}) ([0-9a-f]{40})/)!.slice(1);

for (const tickets of [1, 3]) {
	for (const fresh of [false, true]) {
		test(`#3309 no changes: ${tickets} ticket(s) from another worktree landed --ff-only on a spec branch first seen at main are reviewed whole, and a second call ${fresh ? "in a fresh session" : "in the same session"} does not say "no changes"`, async () => {
			const h = await specWorktree();
			for (let i = 1; i <= tickets; i++) await landFromWorktree(h, `ticket-${i}`, { [`t${i}.ts`]: `${i}\n` }, ["--ff-only"]);
			const first = await h.verifyGate();
			expect(first).toContain("round 1: passed");
			expect(first).not.toContain("no changes");
			const who = tickets > 2 ? "SpecReviewer" : "CombinedReviewer";
			expect(reviewedDiff(h, who)).toEqual([mainTree(h), headTree(h)]);
			if (fresh) await h.newTask();
			const second = await h.verifyGate();
			expect(second).toContain("passed");
			expect(second).not.toContain("no changes");
		});
	}
}

for (const land of [["--ff-only"], ["--no-ff", "--no-edit"]]) {
	for (const checkedFirst of [false, true]) {
		test(`#3309 leftover diff: large tickets landed ${land[0]}, then a RESUME.md commit, ${checkedFirst ? "after" : "without"} a task_done round: Standards + Spec read the whole branch, and the fix is reviewed`, async () => {
			const h = await specWorktree();
			for (const t of ["a", "b"]) await landFromWorktree(h, `ticket-${t}`, { [`${t}1.ts`]: lines(30), [`${t}2.ts`]: lines(30), [`${t}3.ts`]: lines(30) }, land);
			await h.write("RESUME.md", "notes\n");
			h.commit("resume note");
			if (checkedFirst) {
				await h.taskDone();
				expect(h.spawned).toEqual([]);
				await h.newTask();
			}
			h.reply = () => "- a1.ts:1 — bug\nFINDINGS: 1";
			expect(await h.verifyGate()).toContain("round 1: problems found");
			expect([...h.spawned].sort()).toEqual(two);
			const whole = [mainTree(h), headTree(h)];
			expect(reviewedDiff(h, "StandardsReviewer")).toEqual(whole);
			expect(reviewedDiff(h, "SpecReviewer")).toEqual(whole);
			h.reply = () => "FINDINGS: NONE";
			await h.write("a1.ts", lines(31));
			h.commit("fix");
			const second = await h.verifyGate();
			expect(second).toContain("round 2: passed");
			expect(second).toContain("re-reviewed (1 lines changed since the last review)");
			expect(reviewedDiff(h, "CombinedReviewer")).toEqual([whole[1], headTree(h)]);
		});
	}
}

test("/verify on a branch with earlier unreviewed commits does not spend the branch's review: verify_gate still reviews it whole", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("b.ts", lines(100));
	h.commit("before the task");
	await h.taskDone(); // checks only: that work was never reviewed
	await h.newTask();
	await h.write("a.ts", "2\n");
	h.commit("the task");
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(await h.verifyGate()).toContain("passed");
	expect([...h.spawned.slice(1)].sort()).toEqual(two);
	expect(h.prompts.StandardsReviewer).toContain(`git diff ${mainTree(h)} `);
});

test("an old review marker does not let /verify pass off a later unreviewed landing as reviewed", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed"); // writes the marker
	h.sh("git", ["checkout", "-qb", "ticket"]);
	await h.write("b.ts", lines(300));
	h.commit("ticket");
	h.sh("git", ["checkout", "-q", "feat"]);
	await h.newTask();
	h.sh("git", ["merge", "-q", "--ff-only", "ticket"]);
	await h.taskDone(); // checks only
	await h.newTask();
	await h.write("a.ts", "3\n");
	await h.verify("");
	h.commit("one line");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("re-reviewed (302 lines changed since the last review, over 150)");
	expect([...h.spawned].sort()).toEqual(two);
});

test("/verify right after a recorded review covers the branch, so its round moves the marker", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	await h.newTask();
	await h.write("a.ts", "3\n");
	await h.verify("");
	h.commit("follow-up");
	expect(await h.verifyGate()).toContain("Checks pass · reviewed earlier · whole branch: 1 file changed, 1 insertion(+), 1 deletion(-)\n");
});

test("/verify on a branch with earlier unreviewed commits is spent for the task: the next /verify reviews only what changed since, and the findings say so", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("b.ts", lines(100));
	h.commit("before the task");
	await h.taskDone();
	await h.newTask();
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("this task's review round is spent (it did not see the branch's earlier unreviewed commits");
	await h.write("a.ts", "3\n");
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(h.messages.at(-1)).toContain("re-reviewed (2 lines changed since the last review)");
});

const mainMoves = async (h: Awaited<ReturnType<typeof gateHost>>, back: string) => {
	h.sh("git", ["checkout", "-q", "main"]);
	await h.write("m.ts", lines(300));
	h.commit("main moves on");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", back]);
};

test("a branch rebased onto main mid-ship, before its review: that review is of the branch alone and is recorded", async () => {
	const h = await gateHost({ check: "test ! -e broken" });
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("broken", "");
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found"); // the check fails: no review yet
	await mainMoves(h, "feat");
	await h.remove("broken");
	h.commit("fix the check");
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "rebase", "-q", "main"]);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	expect(await h.verifyGate()).toContain("round 2: problems found");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain(`git diff ${mainTree(h)} `);
	await h.write("a.ts", "3\n");
	expect(await h.verifyGate()).toContain("re-reviewed (2 lines changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
});

test("/verify on a branch made off a newer main than the task's base covers the branch", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["branch", "old"]);
	await mainMoves(h, "old");
	await h.taskDone();
	await h.newTask(); // the base is taken on the older commit
	h.sh("git", ["checkout", "-qb", "feat", "main"]);
	await h.write("a.ts", "2\n");
	await h.verify("");
	h.commit("change");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("Checks pass · reviewed earlier · whole branch: 1 file changed, 1 insertion(+), 1 deletion(-)\n");
	expect(h.spawned).toEqual([]);
});

test("a review on a ticket branch says nothing about the spec branch checked out in the same worktree", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	h.sh("git", ["checkout", "-qb", "spec/1-x"]);
	h.sh("git", ["checkout", "-qb", "ticket"]);
	await h.write("a.ts", "2\n");
	await h.verify("");
	h.commit("ticket");
	h.sh("git", ["checkout", "-q", "spec/1-x"]);
	await h.write("b.ts", "another ticket\n");
	h.commit("another ticket");
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "ticket"]);
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("problems found");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain(`git diff ${mainTree(h)} `);
});

test("main pulled in the same checkout before switching back does not move the branch's base past its fork point", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	h.sh("git", ["checkout", "-qb", "remote", "main"]);
	await h.write("m.ts", lines(300));
	h.commit("main moves on");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "main"]);
	const fork = mainTree(h) && h.sh("git", ["rev-parse", "HEAD^{tree}"]).stdout.trim();
	h.sh("git", ["merge", "-q", "--ff-only", "origin/main"]);
	h.sh("git", ["checkout", "-q", "feat"]);
	expect(await h.verifyGate()).toContain("round 1: problems found");
	expect(h.prompts.CombinedReviewer).toContain(`git diff ${fork} `);
	await h.write("a.ts", "3\n");
	expect(await h.verifyGate()).toContain("re-reviewed (2 lines changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
});

test("a small checked-only follow-up before the task keeps its /verify from passing off the branch as reviewed", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	await h.newTask();
	await h.write("a.ts", "3\n");
	h.commit("small fix");
	await h.taskDone(); // checks only
	await h.newTask();
	await h.write("b.ts", lines(200));
	await h.verify("");
	h.commit("follow-up");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("re-reviewed (202 lines changed since the last review, over 150)");
	expect([...h.spawned].sort()).toEqual(two);
});

test("a checked-only tests commit before the task keeps its /verify from passing off the branch as reviewed", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const recorded = headTree(h);
	await h.newTask();
	await h.write("a.test.ts", "t\n");
	h.commit("tests");
	await h.taskDone(); // checks only
	await h.newTask();
	await h.write("a.ts", "3\n");
	await h.verify("");
	h.commit("follow-up");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (2 lines changed since the last review)");
	expect(reviewedDiff(h, "CombinedReviewer")).toEqual([recorded, headTree(h)]);
});

test("a task_done round in the middle of a ship is no ship round: the next verify_gate still reviews", async () => {
	const h = await gateHost({ check: "test ! -e broken" });
	const other = await otherRepo(h, { check: "false" });
	h.session.push({ type: "message", id: "1", message: { role: "user", content: "the ticket's request" } });
	await other.write("b.ts", "2\n");
	await h.write("broken", "");
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found"); // the check fails: no reviewer
	await h.remove("broken");
	h.commit("fix the check");
	await h.taskDone(); // passes here, fails in the other repo: task and ship stay open
	expect(h.spawned).toEqual([]);
	expect(await h.verifyGate()).not.toContain("no new changes");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain("the ticket's request"); // task_done's checkpoint does not cut it off
});

test("a later round of a ship still reviews when the branch turns the gate off, and says so when it cannot read the tree, never \"no new changes\"", async () => {
	const ship = async () => {
		const h = await gateHost(passing);
		h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
		await h.write("a.ts", "2\n");
		h.commit("change");
		expect(await h.verifyGate()).toContain("round 1: problems found");
		await h.write("b.ts", lines(300));
		return h;
	};
	const unreadable = await ship();
	unreadable.sh("chmod", ["000", "b.ts"]);
	expect(await unreadable.verifyGate()).toContain("not verified — git could not snapshot the working tree");
	const off = await ship();
	await off.settings({ ...passing, mode: "off" });
	expect(await off.verifyGate()).toContain("re-reviewed");
});

test("a branch cannot switch off its own verify_gate, committed or not; a gate off at the fork point stays off", async () => {
	// The settings at the fork point (none: the gate is on), and whether the branch commits its `off`.
	for (const [settings, commit] of [[passing, true], [passing, false], [undefined, true]] as const) {
		const h = await gateHost(settings);
		h.reply = () => "FINDINGS: NONE";
		await h.settings({ ...passing, mode: "off" });
		if (commit) h.commit("gate off");
		expect(await h.verifyGate()).toContain("CombinedReviewer clean");
	}
	const off = await gateHost({ ...passing, mode: "off" });
	await off.settings(passing);
	off.commit("gate on");
	expect(await off.verifyGate()).toContain("the gate is off in this repo");
	expect(off.order).toEqual([]);
});

test("a branch that changes only .pi/settings.json gets the check and a review; one with only .pi runtime files gets neither", async () => {
	const h = await gateHost(passing);
	h.reply = () => "FINDINGS: NONE";
	await h.settings({ ...passing, rereviewLines: 99 });
	h.commit("gate settings");
	const out = await h.verifyGate();
	expect(out).toContain("Checks pass · CombinedReviewer clean");
	const runtime = await gateHost(passing);
	await runtime.write(".pi/subagent-schedules/a.json", "{}\n");
	runtime.commit("runtime");
	expect(await runtime.verifyGate()).toContain("only lockfiles or .pi runtime state");
});

test("a branch ahead of main never reads as \"no changes\": a lockfile-only diff and a gate turned off say so", async () => {
	const lock = await gateHost(passing);
	await lock.write("bun.lock", "x\n");
	lock.commit("lock");
	expect(await lock.verifyGate()).toContain("only lockfiles or .pi runtime state");
	const off = await gateHost({ ...passing, mode: "off" });
	await off.write("a.ts", "2\n");
	off.commit("change");
	expect(await off.verifyGate()).toContain("the gate is off in this repo");
	expect(off.order).toEqual([]);
	const unreadable = await gateHost(passing);
	await unreadable.write("b.ts", "2\n");
	unreadable.sh("chmod", ["000", "b.ts"]); // git cannot snapshot the working tree
	expect(await unreadable.verifyGate()).toContain("not verified — git could not snapshot the working tree");
});

// Lines sharing nothing with "2\n", so a rewrite of it counts every line.
const xs = (n: number) => Array.from({ length: n }, (_, i) => `x${i}\n`).join("");

test("verify_gate re-reviews only the diff since the last review and only over 150 non-test code lines with more than one reviewer", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found");
	const reviewedTree = h.sh("git", ["rev-parse", "HEAD^{tree}"]).stdout.trim();
	await h.write("a.ts", xs(149)); // 150 lines against "2\n": at the threshold, not over
	await h.write("test/a.test.ts", lines(500)); // tests do not count
	h.commit("small follow-up");
	const fixed = headTree(h);
	const small = await h.verifyGate();
	expect(small).toContain("round 2: problems found");
	expect(small).toContain("re-reviewed (150 lines changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]); // one, however long the test files
	expect(reviewedDiff(h, "CombinedReviewer")).toEqual([reviewedTree, fixed]); // #3309 form 3: the fix, from the reviewed state to now
	await h.write("test/a.test.ts", lines(900));
	h.commit("tests only");
	const testsOnly = await h.verifyGate();
	expect(testsOnly).toContain("round 3: problems found");
	expect(testsOnly).toContain("CombinedReviewer issues · re-reviewed (only tests or docs changed since the last review) · reviewers got 1 file changed, 400 insertions(+); whole branch: 2 files changed, 1049 insertions(+), 1 deletion(-); the rest was reviewed earlier");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer", "CombinedReviewer"]); // one, whatever its size
	expect(reviewedDiff(h, "CombinedReviewer")).toEqual([fixed, headTree(h)]);
	const unchanged = await h.verifyGate(); // that state is the reviewed one now
	expect(unchanged).toContain("no new changes since round 3");
	expect(h.spawned.length).toBe(3);
	const testsTree = headTree(h);
	await h.write("a.ts", `${xs(149)}${lines(151)}`); // 151 more since that review
	h.commit("new feature");
	const big = await h.verifyGate(); // round 3 passed and ended the ship: a new one, its review round spent on the branch
	expect(big).toContain("round 1: problems found");
	expect(big).toContain("re-reviewed (151 lines changed since the last review, over 150)");
	expect([...h.spawned.slice(3)].sort()).toEqual(two); // sized over the follow-up diff alone
	expect(h.prompts.StandardsReviewer).toContain(`git diff ${testsTree} `);
	expect(h.prompts.SpecReviewer).toContain("re-reviews only the changes made since");
	h.reply = () => "FINDINGS: NONE";
	await h.write("a.ts", `${xs(149)}${lines(151)}fix\n`); // counted from the re-reviewed state
	h.commit("fix");
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (1 lines changed since the last review)");
	expect(h.spawned.length).toBe(6);
});

test("a docs-only follow-up gets one CombinedReviewer; a lockfile-only one passes unread and the result states its size", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	await h.newTask();
	await h.write("notes.md", lines(900));
	h.commit("docs");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (only tests or docs changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	await h.newTask();
	expect(await h.verifyGate()).toContain("Checks pass · reviewed earlier · whole branch: 2 files changed, 901 insertions(+), 1 deletion(-)\n");
	expect(h.spawned.length).toBe(1);
	await h.newTask();
	await h.write("bun.lock", "l\n");
	h.commit("lockfile");
	const out = await h.verifyGate();
	expect(out).toContain("round 1: passed");
	expect(out).toContain("reviewed earlier · no reviewer read 1 file changed, 1 insertion(+); whole branch: 3 files changed, 902 insertions(+), 1 deletion(-); the rest was reviewed earlier");
	expect(h.spawned.length).toBe(1);
});

test("rereviewLines sets the threshold; a later session reads the reviewed state from the branch marker; a marker line without it gets the whole branch reviewed", async () => {
	const { readFile, writeFile } = await import("node:fs/promises");
	const h = await gateHost({ ...passing, rereviewLines: 5 });
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const markerFile = join(h.dir, ".git", "pibbi-reviewed");
	expect((await readFile(markerFile, "utf8")).split("\t")[0]).toBe("feat");
	await h.newTask(); // another session on the branch
	await h.write("a.ts", xs(5)); // 6 lines since the review
	h.commit("feature");
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (6 lines changed since the last review, over 5)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	await h.newTask();
	await writeFile(markerFile, "feat\n"); // written before the marker kept the reviewed state
	await h.write("a.ts", lines(50));
	h.commit("more");
	const text = await h.verifyGate();
	expect(text).toContain("re-reviewed the whole branch (the last review kept no reviewed state) · reviewers got the whole branch: 1 file changed, 49 insertions(+)");
	expect(reviewedDiff(h, "CombinedReviewer")).toEqual([h.sh("git", ["rev-parse", "origin/main"]).stdout.trim(), headTree(h)]);
	expect((await readFile(markerFile, "utf8")).split("\t")[1]).toBe(headTree(h));
	await h.newTask();
	await writeFile(markerFile, `feat\t${"0".repeat(40)}\t\n`); // a reviewed tree git has since pruned
	await h.write("a.ts", lines(60));
	h.commit("more still");
	const pruned = await h.verifyGate();
	expect(pruned).toContain("re-reviewed the whole branch (git no longer has the reviewed state)");
	expect(h.spawned.length).toBe(5); // both, as the branch's 61 lines ask for
});

// feat's reviewed work is a.ts; the default branch is then merged in, before the first review and again after it.
test("main merged into the branch, before and after a review, is in neither count", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	const merge = async (f: string) => {
		h.sh("git", ["checkout", "-q", "main"]);
		await h.write(f, lines(300));
		h.commit("main moves on");
		h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
		h.sh("git", ["checkout", "-q", "feat"]);
		h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	};
	await merge("m.ts");
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · reviewers got the whole branch: 1 file changed, 1 insertion(+), 1 deletion(-)\n");
	await merge("n.ts");
	await h.newTask();
	await h.write("c.ts", "c\n");
	h.commit("follow-up");
	expect(await h.verifyGate()).toContain("re-reviewed (1 lines changed since the last review) · reviewers got 1 file changed, 1 insertion(+); whole branch: 2 files changed, 2 insertions(+), 1 deletion(-); the rest was reviewed earlier\n");
});

test("a marker line without a reviewed state gets even a tests-only branch reviewed", async () => {
	const { writeFile } = await import("node:fs/promises");
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.test.ts", "t\n");
	h.commit("test");
	await writeFile(join(h.dir, ".git", "pibbi-reviewed"), "feat\n");
	expect(await h.verifyGate()).toContain("re-reviewed the whole branch (the last review kept no reviewed state)");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("a follow-up git cannot read is not verified, and the branch is not marked as reviewed again", async () => {
	const { readFile, rm } = await import("node:fs/promises");
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const marker = () => readFile(join(h.dir, ".git", "pibbi-reviewed"), "utf8");
	const before = await marker();
	const blob = h.sh("git", ["rev-parse", "HEAD:a.ts"]).stdout.trim();
	await h.newTask();
	await h.write("a.ts", "3\n");
	h.commit("follow-up");
	await rm(join(h.dir, ".git", "objects", blob.slice(0, 2), blob.slice(2))); // the reviewed a.ts: git cannot diff from it
	for (let i = 0; i < 2; i++) {
		const out = await h.verifyGate();
		expect(out).toContain("round 1: not verified");
		expect(out).toContain("git could not read the diff since the last review, so this work is not verified. Do not push or merge");
		expect(out).not.toContain("Passed: go ahead");
	}
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(await marker()).toBe(before);
});

test("/verify fails closed too on a follow-up git cannot read", async () => {
	const { rm } = await import("node:fs/promises");
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	await h.verify("");
	const blob = h.sh("git", ["hash-object", "a.ts"]).stdout.trim();
	await h.write("a.ts", "3\n");
	await rm(join(h.dir, ".git", "objects", blob.slice(0, 2), blob.slice(2))); // the reviewed a.ts: git cannot diff from it
	await h.verify("");
	expect(h.messages.at(-1)).toContain("round 2: not verified");
	expect(h.messages.at(-1)).toContain("git could not read the diff since the last review, so this work is not verified; run /verify later");
	expect(h.messages.at(-1)).not.toContain("reviewed earlier");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("a round whose counts git cannot read is not verified", async () => {
	const h = await gateHost(passing);
	h.gitFails = (args) => args.includes("--shortstat");
	await h.write("a.ts", "2\n");
	h.commit("change");
	const out = await h.verifyGate();
	expect(out).toContain("git could not count the diff, so this work is not verified");
	expect(out).not.toContain("Passed: go ahead");
});

test("coverage is verify_gate's alone, and a failed check claims none", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.messages.at(-1)).not.toContain("whole branch");
	const failed = await gateHost({ check: "false" });
	await failed.write("a.ts", "2\n");
	failed.commit("change");
	const out = await failed.verifyGate();
	expect(out).toContain("problems found");
	expect(out).not.toContain("whole branch");
});

test("a round whose check failed does not claim an earlier review, in verify_gate or task_done", async () => {
	const h = await gateHost({ check: "test ! -e broken" });
	h.sh("git", ["checkout", "-qb", "feat"]);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found");
	await h.write("broken", "");
	await h.write("a.ts", "3\n");
	const out = await h.verifyGate();
	expect(out).toContain("Checks FAIL (exit 1)");
	expect(out).not.toContain("reviewed earlier");
	await h.write("a.ts", "4\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("Checks FAIL (exit 1)");
	expect(h.messages.at(-1)).not.toContain("reviewed earlier");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("a task_done round whose check passed does not claim an earlier review: it did not look at the fix", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found");
	await h.write("a.ts", "3\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("Checks pass");
	expect(h.messages.at(-1)).not.toContain("reviewed earlier");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("main merged in after the review is not counted as follow-up work", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	h.sh("git", ["checkout", "-q", "main"]);
	await h.write("b.ts", lines(300));
	h.commit("main moves on");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "feat"]);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	await h.newTask();
	await h.write("a.ts", "3\n");
	h.commit("follow-up");
	expect(await h.verifyGate()).toContain("re-reviewed (2 lines changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
});

test("a branch rebased onto main after the review does not count main's changes as follow-up work", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	h.sh("git", ["checkout", "-q", "main"]);
	await h.write("b.ts", lines(300));
	h.commit("main moves on");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "feat"]);
	expect(h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "rebase", "-q", "main"]).status).toBe(0);
	await h.newTask();
	await h.write("a.ts", "3\n");
	h.commit("follow-up");
	expect(await h.verifyGate()).toContain("re-reviewed (2 lines changed since the last review)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
});

// feat is reviewed with `mine`; then main moves on with `theirs` (undefined: deleted) in a.ts, merged in and resolved to `resolved`.
const conflicted = async (mine: string, theirs: string | undefined, resolved: string) => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", mine);
	await h.write("c.ts", "1\n"); // so the branch still has a change when the resolution takes main's a.ts
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	h.sh("git", ["checkout", "-q", "main"]);
	if (theirs === undefined) await h.remove("a.ts");
	else await h.write("a.ts", theirs);
	await h.write("b.ts", lines(300));
	h.commit("main moves on, touching a.ts too");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "feat"]);
	expect(h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]).status).not.toBe(0);
	await h.write("a.ts", resolved);
	h.commit("merge main");
	await h.newTask();
	h.spawned.length = 0;
	return h;
};

test("main merged in with a conflict against the reviewed state is not counted; what the resolution dropped of either side is reviewed", async () => {
	for (const [resolved, n] of [["2\nmain\n", 3], ["2\n", 4], ["main\n", 4]] as const) { // both kept; main's line dropped; the reviewed line dropped
		const h = await conflicted("2\n", "main\n", resolved);
		expect(await h.verifyGate()).toContain(`re-reviewed (${n} lines changed since the last review)`);
		expect(h.spawned).toEqual(["CombinedReviewer"]);
		expect(h.prompts.CombinedReviewer).not.toContain("b.ts");
		expect(h.prompts.CombinedReviewer).toContain("judge whether the resolution lost anything of either side");
	}
});

test("#3309 form 4: main merged in with a hand-resolved conflict in package.json is reviewed; a later clean merge of main launches no reviewer", async () => {
	const pkg = (version: string) => `{ "version": "${version}" }\n`;
	const h = await gateHost(passing, { "package.json": pkg("1") });
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("package.json", pkg("2"));
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const reviewedState = headTree(h);
	const mainCommits = async (f: string, s: string) => {
		h.sh("git", ["checkout", "-q", "main"]);
		await h.write(f, s);
		h.commit("main moves on");
		h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
		h.sh("git", ["checkout", "-q", "feat"]);
		return h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]).status;
	};
	expect(await mainCommits("package.json", pkg("3"))).not.toBe(0);
	await h.write("package.json", pkg("4"));
	h.commit("merge main");
	await h.newTask();
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	const [from, to] = reviewedDiff(h, "CombinedReviewer");
	expect(to).toBe(headTree(h));
	const diff = h.sh("git", ["diff", from, to]).stdout;
	expect(from).not.toBe(reviewedState); // the reviewed state carried onto main, its conflict marked
	for (const dropped of [pkg("2"), pkg("3")]) expect(diff).toContain(`-${dropped}`);
	expect(diff).toContain(`+${pkg("4")}`);
	expect(await mainCommits("m.ts", lines(300))).toBe(0);
	await h.newTask();
	h.spawned.length = 0;
	const clean = await h.verifyGate();
	expect(clean).toContain("round 1: passed");
	expect(h.spawned).toEqual([]);
});

test("a hand-resolved conflict in tests or docs only is reviewed", async () => {
	for (const file of ["a.test.ts", "notes.md"]) {
		const h = await gateHost(passing, { [file]: "1\n" });
		h.sh("git", ["checkout", "-qb", "feat"]);
		await h.write(file, "mine\n");
		h.commit("change");
		expect(await h.verifyGate()).toContain("round 1: passed");
		h.sh("git", ["checkout", "-q", "main"]);
		await h.write(file, "theirs\n");
		h.commit("main moves on");
		h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
		h.sh("git", ["checkout", "-q", "feat"]);
		expect(h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]).status).not.toBe(0);
		await h.write(file, "resolved\n");
		h.commit("merge main");
		await h.newTask();
		h.spawned.length = 0;
		expect(await h.verifyGate()).toContain("CombinedReviewer clean · re-reviewed (only tests or docs changed since the last review)");
		expect(h.spawned).toEqual(["CombinedReviewer"]);
		expect(h.prompts.CombinedReviewer).toContain("judge whether the resolution lost anything of either side");
	}
});

test("a reviewed file main deleted since: the whole branch is reviewed again, by as many as its size asks for", async () => {
	const h = await conflicted(lines(60), undefined, lines(61));
	expect(await h.verifyGate()).toContain("re-reviewed the whole branch (the default branch brought in since conflicts with the reviewed state)");
	expect([...h.spawned].sort()).toEqual(two);
	expect(h.prompts.StandardsReviewer).toContain(`git diff ${h.sh("git", ["rev-parse", "origin/main"]).stdout.trim()} `);
	expect(h.prompts.StandardsReviewer).not.toContain("re-reviews only");
	expect(h.prompts.StandardsReviewer).not.toContain("b.ts");
});

test("a whole-branch re-review clears a partial round: verify_gate does not review the branch once more", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("before the task");
	await h.taskDone();
	await h.newTask();
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("c.ts", "1\n");
	h.commit("the task");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("did not see the branch's earlier unreviewed commits");
	h.sh("git", ["checkout", "-q", "main"]);
	await h.remove("a.ts");
	await h.write("b.ts", lines(9)); // other content than a.ts, or git takes it for a rename
	h.commit("main deletes a.ts");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "feat"]);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	await h.write("a.ts", "2\n");
	h.commit("merge main, keeping a.ts");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("re-reviewed the whole branch");
	expect(h.messages.at(-1)).not.toContain("did not see the branch's earlier unreviewed commits");
	h.spawned.length = 0;
	expect(await h.verifyGate()).toContain("passed");
	expect(h.spawned).toEqual([]);
});

test("a pruned reviewed state: the whole branch is reviewed again, and main merged in since is not called a conflict", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const marker = join(h.dir, ".git", "pibbi-reviewed");
	const tree = h.sh("git", ["rev-parse", "HEAD^{tree}"]).stdout.trim();
	const text = readFileSync(marker, "utf8");
	expect(text).toContain(tree);
	writeFileSync(marker, text.replaceAll(tree, "1".repeat(40)));
	await mainMoves(h, "feat");
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	await h.newTask();
	await h.write("a.ts", "3\n");
	h.commit("fix");
	const out = await h.verifyGate();
	expect(out).toContain("re-reviewed the whole branch (git no longer has the reviewed state)");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(out).not.toContain("conflicts");
});

test("a binary file main changed too: git cannot show the resolution, so the whole branch is reviewed again", async () => {
	const h = await conflicted("\0mine\n", "\0main\n", "\0mine\n");
	expect(await h.verifyGate()).toContain("re-reviewed the whole branch (the default branch brought in since conflicts with the reviewed state)");
});

test("a small follow-up gets both reviewers with mode full or on a workflow change", async () => {
	for (const [cfg, file] of [[{ ...passing, mode: "full" }, "a.ts"], [passing, ".github/workflows/ci.yml"], [passing, ".github/workflows/e2e-test.yml"]] as const) {
		const h = await gateHost(cfg);
		await h.write("a.ts", "2\n");
		h.commit("change");
		h.reply = () => "- a.ts:1 — bug\nFINDINGS: 1";
		await h.verifyGate();
		h.reply = () => "FINDINGS: NONE";
		h.spawned.length = 0;
		await h.write(file, "3\n");
		h.commit("fix");
		expect(await h.verifyGate()).toContain("round 2: passed");
		expect([...h.spawned].sort()).toEqual(two);
	}
});

test("verify_gate reviews a branch once: a later task on it reviews only what changed since; another branch and /verify still review", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	await h.newTask(); // the pass ended the task; a ship agent fixing CI review comments starts another
	await h.write("a.ts", "3\n");
	h.commit("ci fix");
	expect(await h.verifyGate()).toContain("passed");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain("re-reviews only the changes made since");
	expect(h.execs.length).toBe(2);
	h.sh("git", ["checkout", "-qb", "other", "main"]);
	await h.write("a.ts", "4\n");
	h.commit("other");
	await h.newTask();
	expect(await h.verifyGate()).toContain("passed");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer", "CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).not.toContain("re-reviews only");
	h.sh("git", ["checkout", "-q", "feat"]);
	await h.newTask(); // back on feat, reviewed before "other" was: still only what changed since
	await h.write("a.ts", "5\n");
	h.commit("another fix");
	expect(await h.verifyGate()).toContain("passed");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer", "CombinedReviewer", "CombinedReviewer"]);
	expect(h.prompts.CombinedReviewer).toContain("re-reviews only the changes made since");
	await h.newTask();
	await h.write("a.ts", "6\n");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("passed");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer", "CombinedReviewer", "CombinedReviewer", "CombinedReviewer"]);
});

test("verify_gate takes the check from the fork point; absent there, the one captured at task start, else the working tree", async () => {
	const checks = (h: Awaited<ReturnType<typeof gateHost>>) => h.execs.map((e) => e.args[1]);
	// the branch weakening its own check does not count
	const weakened = await gateHost(passing);
	await weakened.settings({ check: "false" });
	await weakened.write("a.ts", "2\n");
	weakened.commit("weaken");
	expect(await weakened.verifyGate()).toContain("passed");
	expect(checks(weakened)).toEqual(["true"]);
	// the fork point wins over the config captured at task start
	const moved = await gateHost(passing);
	await moved.settings({ check: "true # fork" });
	moved.commit("config on main");
	moved.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	await moved.write("a.ts", "2\n");
	moved.commit("change");
	await moved.verifyGate();
	expect(checks(moved)).toEqual(["true # fork"]);
	// none at the fork point: the config captured at task start (none here), not the branch's
	const captured = await gateHost();
	await captured.settings({ check: "false" });
	await captured.write("a.ts", "2\n");
	captured.commit("add config");
	expect(await captured.verifyGate()).toContain("no checks configured");
	expect(captured.execs).toEqual([]);
	// nothing captured either: the working tree
	const fresh = await gateHost();
	await fresh.taskDone(); // no diff: the task ends and its base goes
	await fresh.settings(passing);
	await fresh.write("a.ts", "2\n");
	fresh.commit("add config");
	expect(await fresh.verifyGate()).toContain("passed");
	expect(checks(fresh)).toEqual(["true"]);
	// a settings file at the fork point with no check falls back too: a branch may add the repo's first check
	const modeOnly = await gateHost({ mode: "on" });
	await modeOnly.taskDone();
	await modeOnly.settings({ mode: "on", ...passing });
	await modeOnly.write("a.ts", "2\n");
	modeOnly.commit("add check");
	expect(await modeOnly.verifyGate()).toContain("passed");
	expect(checks(modeOnly)).toEqual(["true"]);
	// legacy keys at the fork point still work
	const legacy = await gateHost({ quickTest: "true" });
	await legacy.settings({ check: "false" });
	await legacy.write("a.ts", "2\n");
	legacy.commit("change");
	await legacy.verifyGate();
	expect(checks(legacy)).toEqual(['true "$@"']);
});

test("/verify full and mode full force Standards + Spec on a small diff; plain /verify sizes it", async () => {
	const full = await gateHost(passing);
	await full.write("a.ts", "2\n");
	await full.verify("full");
	expect([...full.spawned].sort()).toEqual(two);
	const plain = await gateHost(passing);
	await plain.write("a.ts", "2\n");
	await plain.verify("");
	expect(plain.spawned).toEqual(["CombinedReviewer"]);
});

test("mode full makes /verify run Standards + Spec; task_done reviews in no mode; mode off skips task_done while /verify still runs", async () => {
	const full = await gateHost({ ...passing, mode: "full" });
	await full.write("a.ts", "2\n");
	await full.taskDone();
	expect(full.order).toEqual(["check"]);
	const manual = await gateHost({ ...passing, mode: "full" });
	await manual.write("a.ts", "2\n");
	await manual.verify("");
	expect([...manual.spawned].sort()).toEqual(two);
	const off = await gateHost({ ...passing, mode: "off" });
	await off.write("a.ts", "2\n");
	await off.taskDone();
	expect(off.spawned).toEqual([]);
	expect(off.messages).toEqual([]);
	await off.verify("");
	expect(off.order).toEqual(["check", "CombinedReviewer"]);
	expect(off.messages.at(-1)).toContain("passed");
	const on = await gateHost({ ...passing, mode: "on" });
	await on.write("a.ts", "2\n");
	await on.taskDone();
	expect(on.order).toEqual(["check"]);
});

test("a failing check launches no reviewer, posts its output to main, and cannot be dismissed: an unchanged task_done runs it again, up to the cap", async () => {
	const h = await gateHost({ check: "echo boom-output; exit 1" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.spawned).toEqual([]);
	expect(h.messages.at(-1)).toContain("problems found");
	expect(h.messages.at(-1)).toContain("boom-output");
	expect(h.messages.at(-1)).not.toContain("full output"); // short output stays whole, no log file
	expect(h.messages.at(-1)).toContain("Fix");
	expect(h.messages.at(-1)).toContain("outside the branch (a flaky test, a loaded machine)");
	await h.taskDone(); // unchanged: runs again, dismisses nothing
	expect(h.execs.length).toBe(2);
	expect(h.messages.at(-1)).toContain("round 2: problems found");
	await h.taskDone();
	expect(h.execs.length).toBe(3);
	expect(h.messages.at(-1)).toContain("round 3: problems found — stopping after 3 rounds with failing checks; over to you");
	expect(h.spawned).toEqual([]);
});

// A check that fails until the file `pass` exists, outside the repo: a failure that is not the branch's.
const flaky = async () => {
	const pass = join(await tempDir("vg-flaky-"), "pass");
	return { settings: { check: `test -f ${pass} || { echo flaky-output; exit 1; }` }, recover: () => writeFileSync(pass, "") };
};

test("an unchanged verify_gate after a failed check runs the check again, and once it passes launches the reviewers", async () => {
	const { settings, recover } = await flaky();
	const h = await gateHost(settings);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: problems found");
	recover();
	expect(await h.verifyGate()).toContain("round 2: passed");
	expect(h.order).toEqual(["check", "check", "CombinedReviewer"]);
});

test("an unchanged verify_gate that keeps failing stops at the 3-round cap", async () => {
	const h = await gateHost({ check: "exit 1" });
	await h.write("a.ts", "2\n");
	h.commit("change");
	await h.verifyGate();
	expect(await h.verifyGate()).toContain("round 2: problems found");
	expect(await h.verifyGate()).toContain("round 3: problems found — stopping after 3 rounds with failing checks; do not push or merge");
	expect(h.execs.length).toBe(3);
	expect(h.spawned).toEqual([]);
});

test("an unchanged task_done after a failed check runs the check again, and passing it passes", async () => {
	const { settings, recover } = await flaky();
	const h = await gateHost(settings);
	await h.write("a.ts", "2\n");
	await h.taskDone();
	recover();
	await h.taskDone();
	expect(h.execs.length).toBe(2);
	expect(h.messages.at(-1)).toContain("round 2: passed");
});

test("after a failed check whose changes were reverted nothing runs, and the gate says the failure is the last run's", async () => {
	const h = await gateHost({ check: "exit 1" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	await h.write("a.ts", "1\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("task closed NOT VERIFIED");
	expect(h.messages.at(-1)).toContain("have not passed since; this call got no new result for that failure, so that is the last run's");
	await h.write("a.ts", "2\n");
	await h.verifyGate();
	await h.write("a.ts", "1\n");
	const reverted = await h.verifyGate();
	expect(reverted).toContain("have not passed since");
	expect(reverted).toContain("Do not push or merge");
	expect(h.execs.length).toBe(2);
});

test("a findings-only round says nothing about running a failure again", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).not.toContain("flaky");
});

test("a failing check from verify_gate returns its output and launches no reviewer", async () => {
	const h = await gateHost({ check: "echo boom-output; exit 1" });
	await h.write("a.ts", "2\n");
	const text = await h.verifyGate();
	expect(h.spawned).toEqual([]);
	expect(text).toContain("boom-output");
	expect(text).toContain("call verify_gate again");
});

test("the check gets the changed code files as \"$@\", deletions and docs left out; 10-minute cap", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	await h.write("b.ts", "new\n");
	await h.write("notes.md", "docs\n");
	await h.taskDone();
	expect(h.execs).toEqual([{ command: "bash", args: ["-c", "true", "check", "a.ts", "b.ts"], timeout: CHECK_TIMEOUT_MS }]);
	const del = await gateHost(passing);
	await del.remove("a.ts");
	await del.write("c.ts", "new\n");
	await del.taskDone();
	expect(del.execs.map((e) => e.args.slice(3))).toEqual([["c.ts"]]);
});

test("a deletion-only code diff still runs the check, with no file arguments", async () => {
	const gone = await gateHost(passing);
	await gone.remove("a.ts");
	await gone.taskDone();
	expect(gone.execs.map((e) => e.args)).toEqual([["-c", "true", "check"]]);
	expect(gone.order).toEqual(["check"]);
	expect(gone.messages.at(-1)).toContain("passed");
	const unset = await gateHost();
	await unset.remove("a.ts");
	await unset.taskDone();
	expect(unset.messages.at(-1)).toContain("no checks configured");
});

test("a docs-only diff runs no check: task_done passes it, /verify still reviews it to a pass", async () => {
	for (const settings of [passing, undefined]) {
		const done = await gateHost(settings);
		await done.write("notes.md", "docs\n");
		await done.taskDone();
		expect(done.execs).toEqual([]);
		expect(done.spawned).toEqual([]);
		expect(done.messages.at(-1)).toContain("passed");
		const docs = await gateHost(settings);
		await docs.write("notes.md", "docs\n");
		await docs.verify("");
		expect(docs.execs).toEqual([]);
		expect(docs.spawned).toEqual(["CombinedReviewer"]);
		expect(docs.messages.at(-1)).toContain("passed");
	}
});

test("the check command is the one configured when the task started; edits during the task are ignored", async () => {
	const h = await gateHost(passing);
	await h.settings({ check: "false" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.execs.map((e) => e.args[1])).toEqual(["true"]);
	expect(h.messages.at(-1)).toContain("passed");
});

test("with no check configured the result is not verified, naming the key; /verify and verify_gate still review", async () => {
	const h = await gateHost();
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.execs).toEqual([]);
	expect(h.spawned).toEqual([]);
	expect(h.messages.at(-1)).toContain("not verified");
	expect(h.messages.at(-1)).toContain("no checks configured");
	expect(h.messages.at(-1)).toContain("pibbi.verifyGate.check");
	const manual = await gateHost();
	await manual.write("a.ts", "2\n");
	await manual.verify("");
	expect(manual.execs).toEqual([]);
	expect(manual.spawned).toEqual(["CombinedReviewer"]);
	expect(manual.messages.at(-1)).toContain("not verified");
	expect(manual.messages.at(-1)).toContain("no checks configured");
	const ship = await gateHost();
	await ship.write("a.ts", "2\n");
	const text = await ship.verifyGate();
	expect(ship.spawned).toEqual(["CombinedReviewer"]);
	expect(text).toContain("no checks configured");
	expect(text).toContain("Do not push or merge");
});

test("in a no-check repo a not verified round keeps the review: each later one reads only what changed since, across two repos and a re-called verify_gate", async () => {
	const h = await gateHost();
	const other = await otherRepo(h);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	for (let i = 2; i < 6; i++) {
		await h.write("a.ts", `${i}\n`);
		await other.write("b.ts", `${i}\n`);
		await h.verify(""); // no check configured: not verified every round
		expect(h.messages.at(-1)).toContain("not verified");
	}
	expect(h.spawned.length).toBe(8); // one per repo and round
	expect(h.prompts.CombinedReviewer).toContain("re-reviews only the changes made since");
	h.commit("change");
	expect(await h.verifyGate()).toContain("no checks configured");
	expect(await h.verifyGate()).toContain("no checks configured");
	expect(h.spawned.length).toBe(8);
});

test("a reviewer type unknown after a package update asks for a restart, spending no review round", async () => {
	const h = await gateHost(passing);
	h.refused.add("CombinedReviewer");
	await h.write("a.ts", "2\n");
	const text = await h.verifyGate();
	expect(text).toContain("not verified");
	expect(text).toContain("Pibbi was updated under this session; restart pi");
	expect(text).toContain("Do not push or merge");
	expect(text).not.toContain("timed out");
	h.refused.clear();
	expect(await h.verifyGate()).toContain("passed"); // the next round reviews again
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
});

test("legacy quickTest and .pi/verify-gate.json still run as the check, with a deprecation note", async () => {
	const quick = await gateHost({ quickTest: "true" });
	await quick.write("a.ts", "2\n");
	await quick.taskDone();
	expect(quick.execs.map((e) => e.args)).toEqual([["-c", 'true "$@"', "check", "a.ts"]]);
	expect(quick.messages.at(-1)).toContain("passed");
	expect(quick.messages.at(-1)).toContain("`quickTest` is deprecated");
	const file = await gateHost(undefined, { ".pi/verify-gate.json": '{"command": "true"}' });
	await file.write("a.ts", "2\n");
	await file.taskDone();
	expect(file.execs.map((e) => e.args[1])).toEqual(["true"]);
	expect(file.messages.at(-1)).toContain("passed");
	expect(file.messages.at(-1)).toContain("`.pi/verify-gate.json` is deprecated");
	const broken = await gateHost(undefined, { ".pi/verify-gate.json": "{}" });
	await broken.write("a.ts", "2\n");
	await broken.taskDone();
	expect(broken.execs).toEqual([]);
	expect(broken.spawned).toEqual([]);
	expect(broken.messages.at(-1)).toContain("problems found");
	expect(broken.messages.at(-1)).toContain("invalid config");
});

test("a pi package install under the agent dir is never tracked, even through a symlinked agent dir", async () => {
	const { mkdir, symlink, writeFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const real = await tempDir("vg-agent-");
	const pkg = join(real, "git", "github.com", "o", "pkg");
	await mkdir(pkg, { recursive: true });
	const sh = (args: string[]) => spawnSync("git", args, { cwd: pkg, encoding: "utf8" });
	sh(["init", "-q"]);
	await writeFile(join(pkg, "x.ts"), "1\n");
	sh(["add", "-A"]);
	sh(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
	const link = join(await tempDir("vg-home-"), "agent");
	await symlink(real, link);
	const saved = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = link;
	try {
		const h = await gateHost(passing);
		await h.bash(`cd ${join(link, "git", "github.com", "o", "pkg")} && npm install`);
		await writeFile(join(pkg, "x.ts"), "2\n");
		await h.taskDone();
		expect({ spawned: h.spawned, checks: h.execs.length }).toEqual({ spawned: [], checks: 0 });
	} finally {
		if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = saved;
	}
});

test("a project-scope pi package install under <project>/.pi/git is never tracked either", async () => {
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const h = await gateHost(passing);
	const pkg = join(h.dir, ".pi", "git", "github.com", "o", "pkg");
	await mkdir(pkg, { recursive: true });
	const sh = (args: string[]) => spawnSync("git", args, { cwd: pkg, encoding: "utf8" });
	sh(["init", "-q"]);
	await writeFile(join(pkg, "x.ts"), "1\n");
	sh(["add", "-A"]);
	sh(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
	await h.bash(`cd ${pkg} && pi update`);
	await writeFile(join(pkg, "x.ts"), "2\n");
	await h.taskDone();
	expect({ spawned: h.spawned, checks: h.execs.length }).toEqual({ spawned: [], checks: 0 });
});

test("an agent dir given as ~/... still excludes its package installs", async () => {
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { homedir } = await import("node:os");
	const { join, relative } = await import("node:path");
	const real = await tempDir(".vg-agent-", homedir());
	const pkg = join(real, "git", "github.com", "o", "pkg");
	await mkdir(pkg, { recursive: true });
	const sh = (args: string[]) => spawnSync("git", args, { cwd: pkg, encoding: "utf8" });
	sh(["init", "-q"]);
	await writeFile(join(pkg, "x.ts"), "1\n");
	sh(["add", "-A"]);
	sh(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
	const saved = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = `~/${relative(homedir(), real)}`;
	try {
		const h = await gateHost(passing);
		await h.bash(`cd ${pkg} && pi update`);
		await writeFile(join(pkg, "x.ts"), "2\n");
		await h.taskDone();
		expect({ spawned: h.spawned, checks: h.execs.length }).toEqual({ spawned: [], checks: 0 });
	} finally {
		if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = saved;
	}
});

test("task_done with no diff launches no reviewer, runs no check and posts nothing", async () => {
	const h = await gateHost(passing);
	await h.taskDone();
	expect(h.spawned).toEqual([]);
	expect(h.messages).toEqual([]);
	expect(h.execs).toEqual([]);
});

test("execGroup kills the whole process group on timeout: no orphaned child survives", async () => {
	const r = await execGroup("bash", ["-c", "sleep 30 & echo $!; wait"], { timeout: 300 });
	expect(r.killed).toBe(true);
	const pid = Number(r.stdout.trim());
	expect(pid > 0).toBe(true);
	const alive = () => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	for (let i = 0; i < 40 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
	expect(alive()).toBe(false);
	const ok = await execGroup("bash", ["-c", "echo hi; exit 3"], { timeout: 5_000 });
	expect(ok).toEqual({ code: 3, stdout: "hi\n", stderr: "", killed: false });
});

// Whether `pid` is gone, given 2 seconds to go.
async function gone(pid: number) {
	for (let i = 0; i < 40; i++) {
		try {
			process.kill(pid, 0);
		} catch {
			return true;
		}
		await sleep(50);
	}
	return false;
}

test("execGroup with startSignal: a wait longer than the timeout before the signal on fd 3 is not killed", async () => {
	const r = await execGroup("bash", ["-c", "sleep 1; echo >&3; echo hi; exit 3"], { timeout: 300, startSignal: true });
	expect(r).toEqual({ code: 3, stdout: "hi\n", stderr: "", killed: false, started: true });
});

test("execGroup with startSignal: a command that ends without the signal is reported as not started", async () => {
	const r = await execGroup("bash", ["-c", "echo no >&2; exit 1"], { timeout: 30_000, startSignal: true });
	expect(r).toEqual({ code: 1, stdout: "", stderr: "no\n", killed: false, started: false });
});

test("execGroup with startSignal: running past the timeout after the signal kills the whole group", async () => {
	const r = await execGroup("bash", ["-c", "echo >&3; exec 3>&-; sleep 30 & echo $!; wait"], { timeout: 300, startSignal: true });
	expect(r.killed).toBe(true);
	const pid = Number(r.stdout.trim());
	expect(pid > 0).toBe(true);
	expect(await gone(pid)).toBe(true);
});

test("execGroup with startSignal: a background child still holding fd 3 does not delay the result", async () => {
	const started = Date.now();
	const r = await execGroup("bash", ["-c", "echo >&3; sleep 10 >/dev/null 2>&1 & echo $!"], { timeout: 30_000, startSignal: true });
	const took = Date.now() - started;
	process.kill(Number(r.stdout.trim()), "SIGKILL");
	expect(r.killed).toBe(false);
	expect(took < 5_000).toBe(true);
});

test("execGroup: aborting the signal kills the whole group, before and after the start signal", async () => {
	const cases = [
		["waiting in line", "sleep 30 & echo $!; wait", false],
		["running", "echo >&3; sleep 30 & echo $!; wait", true],
	] as const;
	for (const [name, script, started] of cases) {
		const cancel = new AbortController();
		setTimeout(() => cancel.abort(), 500);
		const r = await execGroup("bash", ["-c", script], { timeout: 30_000, startSignal: true, signal: cancel.signal });
		expect({ name, aborted: r.aborted, killed: r.killed, started: r.started }).toEqual({ name, aborted: true, killed: false, started });
		const pid = Number(r.stdout.trim());
		expect(pid > 0).toBe(true);
		expect({ name, gone: await gone(pid) }).toEqual({ name, gone: true });
	}
});

test("execGroup: a signal already aborted runs nothing", async () => {
	const ran = join(await tempDir("vg-abort-"), "ran");
	const r = await execGroup("bash", ["-c", `touch '${ran}'`], { timeout: 30_000, signal: AbortSignal.abort() });
	expect(r).toEqual({ code: 1, stdout: "", stderr: "", killed: false, aborted: true });
	await sleep(200);
	expect(existsSync(ran)).toBe(false);
});

test("a check that runs past its cap leaves the round not verified and launches no reviewer", async () => {
	const h = await gateHost({ check: "sleep 999" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.spawned).toEqual([]);
	expect(h.messages.at(-1)).toContain("verify-gate round 1: not verified");
	expect(h.messages.at(-1)).toContain("Checks not verified (timed out)");
	expect(h.messages.at(-1)).toContain("killed after 20 minutes");
});

test("checkTimeoutMinutes sets the check's cap and the report says so; an invalid value warns and keeps 20 minutes", async () => {
	const long = await gateHost({ check: "true", checkTimeoutMinutes: 25 });
	await long.write("a.ts", "2\n");
	await long.taskDone();
	expect(long.execs.map((e) => e.timeout)).toEqual([25 * 60_000]);
	const killed = await gateHost({ check: "sleep 999", checkTimeoutMinutes: 25 });
	await killed.write("a.ts", "2\n");
	await killed.taskDone();
	expect(killed.messages.at(-1)).toContain("killed after 25 minutes");
	const bad = await gateHost({ check: "true", checkTimeoutMinutes: "25" });
	await bad.write("a.ts", "2\n");
	await bad.taskDone();
	expect(bad.execs.map((e) => e.timeout)).toEqual([CHECK_TIMEOUT_MS]);
	expect(bad.messages.at(-1)).toContain("passed");
	expect(bad.messages.at(-1)).toContain(`${TIMEOUT_KEY} must be a positive number of minutes, at most 35791; using 20`);
});

// A stand-in for `heavy` in a temp directory: notes the call, waits `wait` seconds in line, then runs the command.
async function fakeHeavy(wait = 0, refuses = "") {
	const dir = await tempDir("vg-heavy-");
	const path = join(dir, "heavy");
	const calls = join(dir, "calls");
	writeFileSync(path, `#!/usr/bin/env bash\necho called >> '${calls}'\nsleep ${wait}\n${refuses}\n"$@"\n`);
	await chmod(path, 0o755);
	return { dir, path, calls: () => (existsSync(calls) ? readFileSync(calls, "utf8") : "") };
}

test("with heavy, the check goes through it with its changed files as \"$@\", and its exit code and output reach the report", async () => {
	const heavy = await fakeHeavy();
	const check = 'printf "<%s>" "$0" "$@"; if [ -e /proc/$$/fd/3 ]; then echo fd3-open; fi; exit 7';
	const h = await gateHost({ check }, {}, heavy.path);
	await h.write("a b.ts", "1\n");
	await h.write(`it's "q".ts`, "1\n");
	await h.taskDone();
	expect(heavy.calls()).toBe("called\n");
	expect(h.execs.map((e) => e.command)).toEqual([heavy.path]);
	const report = h.messages.at(-1)!;
	expect(report).toContain(`<check><a b.ts><it's "q".ts>`);
	expect(report).toContain("exit 7");
	expect(report.includes("fd3-open\n")).toBe(false);
});

test("with heavy, the check's cap starts after the wait in line", async () => {
	const settings = { checkTimeoutMinutes: 0.01 }; // 600 ms
	const waits = await gateHost({ ...settings, check: "true" }, {}, (await fakeHeavy(1.5)).path);
	await waits.write("a.ts", "2\n");
	await waits.taskDone();
	expect(waits.execs.map((e) => e.timeout)).toEqual([600]);
	expect(waits.messages.at(-1)).toContain("passed");
	const slow = await gateHost({ ...settings, check: "sleep 30" }, {}, (await fakeHeavy()).path);
	await slow.write("a.ts", "2\n");
	await slow.taskDone();
	expect(slow.messages.at(-1)).toContain("Checks not verified (timed out)");
	expect(slow.messages.at(-1)).toContain("killed after 0.01 minutes");
});

test("a heavy that exits without running the check leaves the round not verified: no reviewer, no failed round", async () => {
	const refusal = "heavy: cannot read /run/heavy/queue";
	const broken = await fakeHeavy(0, `echo '${refusal}' >&2; exit 1`);
	const h = await gateHost(passing, {}, broken.path);
	await h.write("a.ts", "2\n");
	h.commit("change");
	for (let i = 0; i < 4; i++) {
		const text = await h.verifyGate();
		expect(text.split("\n")[0]).toBe("verify-gate round 1: not verified — NOT VERIFIED: heavy did not start the check: its output says why, it says nothing about your code, and this round counts as no fix round, so this work is not verified. Do not push or merge; stop and report this to the user.");
		expect(text).toContain("NOT VERIFIED: heavy did not start the check (exit 1)");
		expect(text).toContain("#### heavy (exit 1), checks `true` not run");
		expect(text).toContain(refusal);
	}
	expect(h.spawned).toEqual([]);
	await h.verify("");
	expect(h.messages.at(-1)).toContain("heavy did not start the check");
	expect(h.spawned).toEqual([]);
});

// A `heavy` that keeps its job in line while the `hold` file is there, noting the job's pid.
async function heldHeavy() {
	const dir = await tempDir("vg-held-");
	const [hold, pid] = [join(dir, "hold"), join(dir, "pid")];
	writeFileSync(hold, "");
	const heavy = await fakeHeavy(0, `if [ -e '${hold}' ]; then echo $$ > '${pid}'; sleep 30; fi`);
	return { ...heavy, hold, job: () => waitForPid(pid) };
}
// The pid a process writes to `file`, once it has.
async function waitForPid(file: string) {
	for (let i = 0; i < 200; i++) {
		const pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
		if (pid > 0) return pid;
		await sleep(50);
	}
	throw new Error(`no pid in ${file}`);
}
const CANCELLED = "verify-gate round 1: not verified — NOT VERIFIED: the check was cancelled: it says nothing about your code, and this round counts as no fix round, so this work is not verified. Do not push or merge; stop and report this to the user.";

test("cancelling verify_gate while the check waits in line or runs ends the round as cancelled, and the next one runs the check again", async () => {
	for (const where of ["waiting", "running"]) {
		const heavy = await heldHeavy();
		const started = join(heavy.dir, "started");
		const check = where === "waiting" ? "true" : `if [ -e '${heavy.hold}.run' ]; then echo $$ > '${started}'; sleep 30; fi`;
		const h = await gateHost({ check }, {}, heavy.path);
		if (where === "running") {
			await rm(heavy.hold);
			writeFileSync(`${heavy.hold}.run`, "");
		}
		await h.write("a.ts", "2\n");
		h.commit("change");
		for (let i = 0; i < 4; i++) {
			await rm(join(heavy.dir, "pid"), { force: true });
			await rm(started, { force: true });
			const cancel = new AbortController();
			const round = h.verifyGate(cancel.signal);
			const job = where === "waiting" ? await heavy.job() : await waitForPid(started);
			cancel.abort();
			const text = await round;
			expect({ where, header: text.split("\n")[0] }).toEqual({ where, header: CANCELLED });
			expect(text).toContain("NOT VERIFIED: the check was cancelled");
			expect(/timed out|killed after|#### /.test(text)).toBe(false);
			expect({ where, gone: await gone(job) }).toEqual({ where, gone: true });
		}
		expect(h.spawned).toEqual([]);
		await rm(where === "waiting" ? heavy.hold : `${heavy.hold}.run`);
		const next = await h.verifyGate();
		expect(next).toContain("verify-gate round 1: passed");
		expect(h.execs.length).toBe(5);
		expect(h.spawned).toEqual(["CombinedReviewer"]);
		expect(h.running.at(-1)).toBe(false);
	}
});

test("after a cancelled verify_gate, /verify runs the check again", async () => {
	const heavy = await fakeHeavy();
	const h = await gateHost(passing, {}, heavy.path);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate(AbortSignal.abort())).toContain("the check was cancelled");
	expect(heavy.calls()).toBe("");
	await h.verify("");
	expect(heavy.calls()).toBe("called\n");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("without heavy, a cancelled verify_gate does not run the check either", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate(AbortSignal.abort())).toContain("the check was cancelled");
	expect(h.spawned).toEqual([]);
});

test("session_shutdown cancels a check still in line, however the round was started, and the gate touches nothing stale", async () => {
	const rounds: [string, (h: Awaited<ReturnType<typeof gateHost>>) => Promise<unknown>][] = [
		["verify_gate", (h) => h.verifyGate(new AbortController().signal)],
		["task_done", (h) => h.taskDone()],
		["/verify", (h) => h.verify("")],
	];
	for (const [name, start] of rounds) {
		const heavy = await heldHeavy();
		const h = await gateHost(passing, {}, heavy.path);
		await h.write("a.ts", "2\n");
		const round = start(h);
		const job = await heavy.job();
		await h.shutdown();
		const result = await round;
		if (name === "verify_gate") expect(result).toBe("verify-gate: NOT VERIFIED — cancelled: the session shut down before the round ended. Do not push or merge.");
		expect({ name, gone: await gone(job) }).toEqual({ name, gone: true });
		expect({ name, spawned: h.spawned, messages: h.messages }).toEqual({ name, spawned: [], messages: [] });
	}
});

test("without heavy, the check is run by bash itself", async () => {
	const h = await gateHost({ check: "true" });
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.execs).toEqual([{ command: "bash", args: ["-c", "true", "check", "a.ts"], timeout: CHECK_TIMEOUT_MS }]);
});

test("the gate takes the heavy on PATH", async () => {
	const heavy = await fakeHeavy();
	const h = await gateHost({ check: "true" }, {}, null);
	await h.write("a.ts", "2\n");
	const path = process.env.PATH;
	process.env.PATH = `${heavy.dir}:${path}`;
	try {
		await h.taskDone();
	} finally {
		process.env.PATH = path;
	}
	expect(h.execs.map((e) => e.command)).toEqual([heavy.path]);
	expect(heavy.calls()).toBe("called\n");
});

test("findHeavy: the first executable file called heavy in an absolute PATH entry", async () => {
	const [none, plain, folder] = [await tempDir("vg-path-"), await tempDir("vg-path-"), await tempDir("vg-path-")];
	writeFileSync(join(plain, "heavy"), "", { mode: 0o644 });
	await mkdir(join(folder, "heavy"));
	const first = await fakeHeavy();
	const second = await fakeHeavy();
	expect(findHeavy([none, plain, folder, first.dir, second.dir].join(":"))).toBe(first.path);
	expect(findHeavy([none, plain, folder].join(":"))).toBe(undefined);
	expect(findHeavy("")).toBe(undefined);
	expect(findHeavy(undefined)).toBe(undefined);
});

const proving = { ...passing, proveItWorks: "prove-app" };
const PROVER = "general-purpose";
const proved = (verdict: string): Reply => (type) => (type === PROVER ? `Ran \`bun run build\`: ok.\nScreenshot: /tmp/shot.png\n${verdict}` : "FINDINGS: NONE");

test("verify_gate runs the configured prove-it-works skill once, after the check passes, and passes on VERDICT: PASS", async () => {
	const h = await gateHost(proving);
	h.reply = proved("VERDICT: PASS");
	await h.write("a.ts", "2\n");
	h.commit("change");
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer", PROVER]);
	expect(h.prompts[PROVER]).toContain("`prove-app` skill");
	expect(h.prompts[PROVER]).toContain("VERDICT: PASS");
	expect(text).toContain("Prove-it-works PASS");
	expect(text).toContain("passed");
});

test("the prove-it-works agent gets the check's cap, checkTimeoutMinutes included; reviewers get 10 minutes for a small diff", async () => {
	const delays: number[] = [];
	const real = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: any[]) => {
		delays.push(ms ?? 0);
		return (real as any)(fn, ms, ...rest);
	}) as typeof setTimeout;
	try {
		for (const [settings, cap] of [[proving, CHECK_TIMEOUT_MS], [{ ...proving, checkTimeoutMinutes: 25 }, 25 * 60_000]] as const) {
			const h = await gateHost(settings);
			h.reply = proved("VERDICT: PASS");
			await h.write("a.ts", "2\n");
			h.commit("change");
			delays.length = 0;
			expect(await h.verifyGate()).toContain("Prove-it-works PASS");
			expect(h.execs.map((e) => e.timeout)).toEqual([cap]);
			expect(delays.filter((ms) => ms >= 60_000).sort((a, b) => a - b)).toEqual([REVIEW_TIMEOUT_MS, cap].sort((a, b) => a - b));
		}
	} finally {
		globalThis.setTimeout = real;
	}
});

test("a fork point with prove-it-works but no check keeps its skill when the check falls back", async () => {
	const h = await gateHost({ proveItWorks: "prove-app" });
	await h.taskDone(); // no diff: the task ends and its base goes
	await h.settings(passing); // the branch adds a check and drops the skill
	await h.write("a.ts", "2\n");
	h.commit("add check");
	h.reply = proved("VERDICT: PASS");
	expect(await h.verifyGate()).toContain("Prove-it-works PASS");
	expect(h.order).toEqual(["check", "CombinedReviewer", PROVER]);
});

test("task_done and /verify never run the prove-it-works stage, even when it is configured", async () => {
	const runs: [(h: Awaited<ReturnType<typeof gateHost>>) => Promise<unknown>, string[]][] = [
		[(h) => h.taskDone(), ["check"]],
		[(h) => h.verify(""), ["check", "CombinedReviewer"]],
	];
	for (const [run, order] of runs) {
		const h = await gateHost(proving);
		await h.write("a.ts", "2\n");
		await run(h);
		expect(h.order).toEqual(order);
		expect(h.messages.at(-1)).toContain("passed");
		expect(h.messages.at(-1)).not.toContain("Prove-it-works");
	}
});

test("without the setting verify_gate skips the prove-it-works stage silently", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	h.commit("change");
	const text = await h.verifyGate();
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(text).toContain("passed");
	expect(text.toLowerCase()).not.toContain("prove");
});

test("prove-it-works runs only after a check that ran and passed: not when none is configured or none ran", async () => {
	const unset = await gateHost({ proveItWorks: "prove-app" });
	unset.reply = proved("VERDICT: PASS");
	await unset.write("a.ts", "2\n");
	unset.commit("change");
	expect(await unset.verifyGate()).toContain("no checks configured");
	expect(unset.spawned).toEqual(["CombinedReviewer"]);
	const docs = await gateHost(proving);
	docs.reply = proved("VERDICT: PASS");
	await docs.write("notes.md", "docs\n");
	docs.commit("docs");
	expect(await docs.verifyGate()).toContain("passed");
	expect(docs.spawned).toEqual(["CombinedReviewer"]);
});

test("a failing check runs no prove-it-works stage", async () => {
	const h = await gateHost({ ...proving, check: "exit 1" });
	await h.write("a.ts", "2\n");
	h.commit("change");
	await h.verifyGate();
	expect(h.spawned).toEqual([]);
});

test("prove-it-works FAIL counts as a failing check: its evidence goes back, and calling verify_gate unchanged proves it again", async () => {
	const h = await gateHost(proving);
	h.reply = proved("VERDICT: FAIL");
	await h.write("a.ts", "2\n");
	h.commit("change");
	const text = await h.verifyGate();
	expect(text).toContain("problems found");
	expect(text).toContain("Prove-it-works FAIL");
	expect(text).toContain("Screenshot: /tmp/shot.png");
	expect(text).toContain("call verify_gate again");
	expect(text).toContain("cannot be dismissed");
	const again = await h.verifyGate(); // unchanged: dismisses nothing
	expect(again).toContain("round 2: problems found");
	h.reply = proved("VERDICT: PASS");
	expect(await h.verifyGate()).toContain("round 3: passed");
	expect(h.spawned.filter((t) => t === PROVER).length).toBe(3);
	expect(h.spawned.filter((t) => t === "CombinedReviewer").length).toBe(1); // the review round is spent
});

for (const [call, run] of [
	["task_done", (h: Awaited<ReturnType<typeof gateHost>>) => h.taskDone()],
	["/verify", (h: Awaited<ReturnType<typeof gateHost>>) => h.verify("")],
] as const) {
	test(`an unchanged ${call} after a prove-it-works FAIL does not dismiss it: NOT VERIFIED, and no prover runs`, async () => {
		const h = await gateHost(proving);
		h.reply = proved("VERDICT: FAIL");
		await h.write("a.ts", "2\n");
		h.commit("change");
		await h.verifyGate();
		const spawned = h.spawned.length;
		await run(h);
		expect(h.messages.at(-1)).toContain("task closed NOT VERIFIED");
		expect(h.messages.at(-1)).not.toMatch(/round \d+: passed/);
		expect(h.spawned.length).toBe(spawned);
	});
}

test("after a prove-it-works FAIL, a re-run that never proves does not let an unchanged task_done or /verify pass; a prover that passes does", async () => {
	const flag = join(await tempDir("vg-unproved-"), "flag");
	const heavy = await fakeHeavy(0, `[ -e '${flag}.heavy' ] && exit 1`);
	const breaks = {
		cancelled: async () => AbortSignal.abort(),
		"never started": async () => void writeFileSync(`${flag}.heavy`, ""),
		"check failed once": async () => void writeFileSync(flag, ""),
	};
	for (const [how, breakIt] of Object.entries(breaks)) {
		for (const call of ["task_done", "/verify", "verify_gate"] as const) {
			const h = await gateHost({ ...proving, check: `test ! -e '${flag}'` }, {}, heavy.path);
			h.reply = proved("VERDICT: FAIL");
			await h.write("a.ts", "2\n");
			h.commit("change");
			await h.verifyGate();
			await h.verifyGate((await breakIt()) || undefined);
			await rm(flag, { force: true });
			await rm(`${flag}.heavy`, { force: true });
			if (call === "verify_gate") {
				h.reply = proved("VERDICT: PASS");
				expect({ how, passed: (await h.verifyGate()).includes(": passed") }).toEqual({ how, passed: true });
				continue;
			}
			await (call === "task_done" ? h.taskDone() : h.verify(""));
			expect({ how, call, closed: h.messages.at(-1)!.includes("task closed NOT VERIFIED") }).toEqual({ how, call, closed: true });
			expect(h.messages.at(-1)).not.toMatch(/round \d+: passed/);
		}
	}
});

test("a timed-out re-run of a failed check keeps the failure and its count", async () => {
	const flag = join(await tempDir("vg-slow-"), "flag");
	const settings = { check: `if [ -e '${flag}' ]; then sleep 30; fi; exit 1`, checkTimeoutMinutes: 0.01 };
	const heavy = await fakeHeavy();
	const h = await gateHost(settings, {}, heavy.path);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("problems found");
	writeFileSync(flag, "");
	expect(await h.verifyGate()).toContain("Checks not verified (timed out)");
	await rm(flag);
	expect(await h.verifyGate()).not.toContain("stopping after");
	expect(await h.verifyGate()).toContain("stopping after 3 rounds");
	const reverted = await gateHost(settings, {}, heavy.path);
	await reverted.write("a.ts", "2\n");
	await reverted.taskDone();
	writeFileSync(flag, "");
	await reverted.taskDone();
	await reverted.write("a.ts", "1\n");
	await reverted.verify("");
	expect(reverted.messages.at(-1)).toContain("task closed NOT VERIFIED");
});

test("prove-it-works FAIL loops back like a check until it passes; the passing round re-proves", async () => {
	const h = await gateHost(proving);
	h.reply = proved("VERDICT: FAIL");
	await h.write("a.ts", "2\n");
	h.commit("change");
	await h.verifyGate();
	h.reply = proved("VERDICT: PASS");
	await h.write("a.ts", "3\n");
	h.commit("fix");
	expect(await h.verifyGate()).toContain("round 2: passed");
	expect([...h.spawned].sort()).toEqual([PROVER, PROVER, "CombinedReviewer", "CombinedReviewer"].sort());
	const stuck = await gateHost(proving);
	stuck.reply = proved("VERDICT: FAIL");
	let last = "";
	for (let i = 2; i <= 4; i++) {
		await stuck.write("a.ts", `${i}\n`);
		stuck.commit(`try ${i}`);
		last = await stuck.verifyGate();
	}
	expect(last).toContain("round 3: problems found — stopping after 3 rounds with failing checks");
});

test("a timed-out prove-it-works agent leaves the work not verified; a report without a verdict line finds problems", async () => {
	const slow = await gateHost(proving);
	slow.reply = (type) => (type === PROVER ? `(${PROVER} timed out after 10 minutes)` : "FINDINGS: NONE");
	await slow.write("a.ts", "2\n");
	slow.commit("change");
	const text = await slow.verifyGate();
	expect(text).toContain("not verified");
	expect(text).toContain("prove-it-works stage (pibbi.verifyGate.proveItWorks) timed out");
	expect(text).toContain("Do not push or merge");
	const vague = await gateHost(proving);
	vague.reply = (type) => (type === PROVER ? "Looks fine to me." : "FINDINGS: NONE");
	await vague.write("a.ts", "2\n");
	vague.commit("change");
	const out = await vague.verifyGate();
	expect(out).toContain("problems found");
	expect(out).toContain("Prove-it-works UNKNOWN");
});

test("a reviewer that timed out or was throttled is retried once with a fresh budget and its retry judged", async () => {
	for (const [name, first] of [
		["timed out", "(CombinedReviewer timed out after 10 minutes)"],
		["throttled", "(CombinedReviewer failed: 429 rate_limit_error)"],
	] as const) {
		const h = await gateHost(passing);
		let run = 0;
		h.reply = () => (run++ === 0 ? first : "FINDINGS: NONE");
		await h.write("a.ts", "2\n");
		await h.verify("");
		expect({ name, spawned: h.spawned }).toEqual({ name, spawned: ["CombinedReviewer", "CombinedReviewer"] });
		expect(h.messages.at(-1)).toContain("passed");
	}
});

test("a reviewer whose retry also fails leaves the round not verified; a refused spawn is not retried", async () => {
	const h = await gateHost(passing);
	h.reply = () => "(CombinedReviewer timed out after 10 minutes)";
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]); // the retry had its fresh budget
	expect(h.messages.at(-1)).toContain("not verified");
	const stale = await gateHost(passing);
	stale.refused.add("CombinedReviewer");
	await stale.write("a.ts", "2\n");
	await stale.verify("");
	expect(stale.spawned).toEqual(["CombinedReviewer"]); // gone for good: no retry
	expect(stale.messages.at(-1)).toContain("restart pi");
});

const strongProfile = (strong?: object) => ({ pibbi: { profile: "t", profiles: { t: { provider: "relay", model: "big", thinkingLevel: "low", tiers: strong ? { strong } : {} } } } });

test("reviewers run on the profile's strong tier, model and thinking, the retry too; without one they follow the session", async () => {
	const h = await gateHost(passing);
	h.userSettings = strongProfile({ model: "bigger", thinkingLevel: "max" });
	h.reply = () => "(CombinedReviewer timed out after 10 minutes)";
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	for (const o of h.options) expect(o).toMatchObject({ model: { provider: "relay", id: "bigger" }, thinkingLevel: "max" });
	const plain = await gateHost(passing);
	plain.userSettings = strongProfile();
	await plain.write("a.ts", "2\n");
	await plain.verify("full");
	expect(plain.spawned.length).toBe(2);
	for (const o of plain.options) expect([o.model, o.thinkingLevel]).toEqual([undefined, undefined]);
});

test("a strong tier whose exact model is not available starts no reviewer: not verified, and the report says why", async () => {
	const h = await gateHost(passing);
	h.userSettings = strongProfile({ model: "bigger" });
	h.available = [{ provider: "relay", id: "big" }];
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(h.spawned).toEqual([]);
	for (const part of ["not verified", "strong tier", "relay/bigger"]) expect(h.messages.at(-1)).toContain(part);
});

// On a feature branch, where a strict mark would be kept, with a strong tier that is declared unless `strong` says not.
async function tierBranch(strong: object | null = { model: "bigger" }, content = "2\n") {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	h.userSettings = strongProfile(strong ?? undefined);
	await h.write("a.ts", content);
	const run = async () => {
		await h.verify("");
		return h.messages.at(-1)!.split("\n")[0];
	};
	return { h, run, marked: () => existsSync(join(h.dir, ".git", "pibbi-strict")) };
}

test("a reviewer that never started on an unavailable strong tier leaves no strict mark, and the one-line reason says why", async () => {
	const { h, run, marked } = await tierBranch({ model: "bigger" }, lines(200));
	h.available = [{ provider: "relay", id: "big" }];
	const header = await run();
	expect(header).toContain("not verified");
	expect(header).toContain("a reviewer not started: profile t, strong tier: relay/bigger is not available");
	expect(header.split("relay/bigger").length).toBe(2); // two reviewers, one reason
	expect(header).not.toContain("`FINDINGS:` verdict");
	expect(marked()).toBe(false);
});

test("a refused start on the strong tier is not retried, leaves no strict mark, and gives the refusal's first line as the reason", async () => {
	const { h, run, marked } = await tierBranch();
	// pi-subagents' model scope refusal, as it words it
	h.spawnError = 'Model not in scope: "relay/bigger".\n\nAllowed models (from enabledModels):\n  relay/big';
	const header = await run();
	expect(header).toContain('a reviewer could not start: Model not in scope: "relay/bigger", so this work is not verified');
	expect(h.spawned).toEqual(["CombinedReviewer"]);
	expect(marked()).toBe(false);
});

test("an unknown agent type under a strong tier asks for a restart, not reported as a tier refusal", async () => {
	const { h, run, marked } = await tierBranch();
	h.refused.add("CombinedReviewer");
	const header = await run();
	expect(header).toContain("restart pi");
	expect(header).not.toContain("could not start");
	expect(marked()).toBe(false);
});

test("without a strong tier a refused start is retried once and counts as a missing verdict", async () => {
	const { h, run, marked } = await tierBranch(null);
	h.spawnError = "spawn failed";
	const header = await run();
	expect(header).toContain("a reviewer gave no `FINDINGS:` verdict");
	expect(header).not.toContain("could not start");
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(marked()).toBe(false);
});

test("a report that is not a pass records the guard, content-free; a passed one does not", async () => {
	const h = await gateHost(passing);
	const guards = () => h.usage.filter((u) => u.kind === "guard");
	h.reply = () => "FINDINGS: NONE";
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(guards()).toEqual([]);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	// the passed round closed the task: without a new one, /verify takes its base from the tree as written here
	await h.newTask();
	await h.write("a.ts", "3\n");
	await h.verify("");
	expect(guards()).toEqual([{ kind: "guard", name: "verify-gate" }]);
});

const findingsLogged = (h: Awaited<ReturnType<typeof gateHost>>) => h.usage.filter((u) => u.kind === "findings");

test("each reviewer finding goes to usage stats with the repo, the reviewer and its short text", async () => {
	const h = await gateHost(passing);
	h.reply = (type) => (type === "StandardsReviewer" ? "Bugs.\n- a.ts:1 — off by one\n  Skips the last row.\n- a.ts:7 — unused var\nFINDINGS: 2" : "FINDINGS: NONE");
	await h.write("a.ts", lines(60));
	await h.verify("");
	expect(findingsLogged(h)).toEqual([
		{
			kind: "findings",
			name: (await import("node:path")).basename(h.dir),
			findings: [
				{ reviewer: "StandardsReviewer", text: "a.ts:1 — off by one" },
				{ reviewer: "StandardsReviewer", text: "a.ts:7 — unused var" },
			],
		},
	]);
});

test("findings are logged from /verify and verify_gate too, under the origin repo's name", async () => {
	for (const run of [(h: Awaited<ReturnType<typeof gateHost>>) => h.verify(""), (h: Awaited<ReturnType<typeof gateHost>>) => h.verifyGate()]) {
		const h = await gateHost(passing);
		h.sh("git", ["remote", "add", "origin", "git@github.com:someone/Widget.git"]);
		h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
		await h.write("a.ts", "2\n");
		await run(h);
		expect(findingsLogged(h)).toEqual([{ kind: "findings", name: "Widget", findings: [{ reviewer: "CombinedReviewer", text: "a.ts:1 — nit" }] }]);
	}
});

test("a round whose reviewers never reported keeps history: the findings line carries their timeout mark", async () => {
	const h = await gateHost(passing);
	h.reply = () => "(CombinedReviewer timed out after 10 minutes)";
	await h.write("a.ts", "2\n");
	await h.verify("");
	expect(findingsLogged(h)).toEqual([
		{
			kind: "findings",
			name: (await import("node:path")).basename(h.dir),
			findings: [{ reviewer: "CombinedReviewer", text: "(CombinedReviewer timed out after 10 minutes)" }],
		},
	]);
});

test("real findings and a timeout mark share the line; a refused spawn marks nothing", async () => {
	const h = await gateHost(passing);
	h.reply = (type) => (type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "(SpecReviewer failed: 429 rate_limit_error)");
	await h.write("a.ts", lines(60));
	await h.verify("");
	expect(findingsLogged(h)).toEqual([
		{
			kind: "findings",
			name: (await import("node:path")).basename(h.dir),
			findings: [
				{ reviewer: "StandardsReviewer", text: "a.ts:1 — bug" },
				{ reviewer: "SpecReviewer", text: "(SpecReviewer failed: 429 rate_limit_error)" },
			],
		},
	]);
	const stale = await gateHost(passing);
	stale.refused.add("CombinedReviewer");
	await stale.write("a.ts", "2\n");
	await stale.verify("");
	expect(findingsLogged(stale)).toEqual([]);
});

test("no findings line when the reviewers are clean or a failing check launched none", async () => {
	const clean = await gateHost(passing);
	await clean.write("a.ts", "2\n");
	await clean.verify("");
	expect(clean.spawned).toEqual(["CombinedReviewer"]);
	expect(clean.messages.at(-1)).toContain("passed");
	const failed = await gateHost({ check: "false" });
	failed.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await failed.write("a.ts", "2\n");
	await failed.taskDone();
	expect(failed.messages.at(-1)).toContain("problems found");
	expect([...findingsLogged(clean), ...findingsLogged(failed)]).toEqual([]);
});

test("verify_gate in one batch with a commit sees that commit, and a later edit waits for it", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	const slowCommit = {
		name: "commit",
		label: "commit",
		description: "",
		parameters: { type: "object", properties: { file: { type: "string" } } },
		execute: async (_id: string, { file }: any) => {
			await sleep(100);
			await h.write(file, lines(200));
			h.commit(file);
			return { content: [], details: undefined };
		},
	};
	const gate = h.tools.get("verify_gate");
	const batch = [
		{ name: "commit", arguments: { file: "before.ts" } },
		{ name: "verify_gate", arguments: { path: h.dir } },
		{ name: "commit", arguments: { file: "after.ts" } },
	].map((c, i) => ({ type: "toolCall", id: `${i}`, ...c }));
	const results: any[] = [];
	let turn = 0;
	// pi's own agent loop, as pi builds the tool from its definition; the model sends the batch, then stops
	await runAgentLoop(
		[{ role: "user", content: "ship", timestamp: 0 }],
		{ messages: [], tools: [slowCommit, { ...gate, execute: (id: string, p: any, s: any, u: any) => gate.execute(id, p, s, u, h.ctx) }] } as any,
		{ model: { provider: "test" }, convertToLlm: (m: any) => m } as any,
		(e: any) => void (e.type === "tool_execution_end" && results.push(e)),
		undefined,
		(() => {
			const stream = createAssistantMessageEventStream();
			const message: any = turn++ === 0 ? { role: "assistant", content: batch, stopReason: "toolUse" } : { role: "assistant", content: [], stopReason: "stop" };
			stream.push({ type: "done", reason: message.stopReason, message });
			return stream;
		}) as any,
	);
	expect(results.map((r) => r.toolName)).toEqual(["commit", "verify_gate", "commit"]);
	expect(results[1].result.content[0].text).toContain("200 lines changed since the last review");
	expect(h.prompts.StandardsReviewer).toContain("before.ts");
	expect(h.prompts.StandardsReviewer).not.toContain("after.ts");
});

for (const [who, run] of [
	["verify_gate", async (h: Awaited<ReturnType<typeof gateHost>>) => h.verifyGate()],
	["/verify", async (h: Awaited<ReturnType<typeof gateHost>>) => (await h.verify(""), h.messages.at(-1)!)],
] as const) {
	test(`${who}: a reviewer that ended without a FINDINGS verdict records no review, so an unchanged call launches it again`, async () => {
		const h = await gateHost(passing);
		h.sh("git", ["checkout", "-qb", "feat"]);
		h.reply = () => "(CombinedReviewer failed: boom)";
		await h.write("a.ts", "2\n");
		if (who === "verify_gate") h.commit("change");
		for (let i = 1; i <= 2; i++) {
			const out = await run(h);
			expect(out).toContain("round 1: not verified");
			expect(out).toContain("a reviewer gave no `FINDINGS:` verdict, so this work is not verified");
			expect(out).not.toContain("review round is spent");
			expect(out).not.toContain("without changing anything");
			expect(out).not.toContain("reviewers got");
			expect(h.spawned.length).toBe(2 * i); // each call retries once
		}
		expect(existsSync(join(h.dir, ".git", "pibbi-reviewed"))).toBe(false);
		if (who === "verify_gate") {
			h.restart();
			const fresh = await run(h);
			expect(fresh).toContain("round 1: not verified");
			expect(fresh).not.toContain("reviewed earlier");
			expect(h.spawned.length).toBe(6);
		}
		h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
		const found = await run(h);
		expect(found).toContain("To dismiss them all, say why and");
		expect(found).not.toContain("gave no `FINDINGS:` verdict");
		const spawns = h.spawned.length;
		if (who === "verify_gate") expect(await h.verifyGate()).toContain("checks reused — passed");
		else await h.verify("");
		expect(h.spawned.length).toBe(spawns);
	});
}

test("one reviewer of two without a verdict records no review of a follow-up, and the round claims none", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	await h.write("a.ts", lines(200));
	h.commit("follow-up");
	h.reply = (type) => (type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "(SpecReviewer timed out after 12 minutes)");
	for (const verdict of ["round 1: problems found", "round 2: not verified"]) {
		const out = await h.verifyGate();
		expect(out).toContain(verdict);
		expect(out).not.toContain("re-reviewed");
		expect(out).not.toContain("reviewers got");
		expect(out).not.toContain("review round is spent");
	}
	expect(h.spawned.filter((t) => t === "StandardsReviewer").length).toBe(2);
});

test("/verify reports a diff git cannot read as not verified and keeps the base, so a later /verify reviews it", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	h.gitFails = (args) => args.includes("--numstat");
	await h.verify("");
	expect(h.messages.at(-1)).toContain("not verified — git could not read the diff, so this work is not verified; run /verify later");
	expect(h.spawned).toEqual([]);
	h.gitFails = () => false;
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("task_done says a diff git cannot read is not verified, not \"no diff\"", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	h.gitFails = (args) => args.includes("--numstat");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("not verified — git could not read the diff");
	expect(h.usage.filter((u) => u.kind === "task_done").map((u) => u.name)).toEqual(["not verified"]);
	h.gitFails = () => false;
	await h.verify("");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

test("task_done names the full temp directory when snapshot fails, not \"no diff\"", async () => {
	const h = await gateHost(passing);
	await h.write("a.ts", "2\n");
	h.fullDir = tmpdir();
	h.gitFails = (args) => args.includes("add");
	await h.taskDone();
	const message = h.messages.at(-1);
	expect(message).toContain("not verified");
	expect(message).toContain("the temp directory is full");
	expect(message).toContain(tmpdir());
	expect(message).not.toContain("no diff");
	expect(h.usage.filter((u) => u.kind === "task_done").map((u) => u.name)).toEqual(["not verified"]);
});

test("after a round without a verdict, a diff git cannot read is not passed as nothing new", async () => {
	const h = await gateHost(passing);
	h.reply = () => "(CombinedReviewer failed: boom)";
	await h.write("a.ts", "2\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: not verified");
	h.gitFails = (args) => args.includes("--numstat");
	expect(await h.verifyGate()).toContain("NOT VERIFIED — this branch has changes, but the gate could not read its diff");
});

test("a verify_gate round with nothing new since the review states the whole branch's count", async () => {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	await h.write("b.ts", "b\n");
	h.commit("change");
	expect(await h.verifyGate()).toContain("round 1: passed");
	await h.newTask();
	expect(await h.verifyGate()).toContain("Checks pass · reviewed earlier · whole branch: 2 files changed, 2 insertions(+), 1 deletion(-)\n");
});

test("a round that launches no reviewer claims no re-review: the branch restored to main's content, the reviewed tree gone", async () => {
	const { rm } = await import("node:fs/promises");
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	await h.write("a.ts", "2\n");
	h.commit("before the task");
	await h.taskDone(); // ends the setup's task
	await h.newTask();
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "3\n");
	await h.verify("");
	const reviewedTree = reviewedDiff(h, "CombinedReviewer")[1];
	await h.write("a.ts", "1\n"); // main's content
	await rm(join(h.dir, ".git", "objects", reviewedTree.slice(0, 2), reviewedTree.slice(2)));
	await h.verify("");
	expect(h.messages.at(-1)).toContain("round 2: passed");
	expect(h.messages.at(-1)).not.toContain("re-reviewed");
	expect(h.spawned).toEqual(["CombinedReviewer"]);
});

// Main and the branch each merged the other's earlier commit, so they have two merge bases and git names the newer one,
// the branch's own: main's other commit is then left out of the reviewers' diff but counted against the fork point.
test("a first review that got less than the diff from the fork point (two merge bases) is not verified", async () => {
	const h = await gateHost(passing);
	const git = (args: string[], at: number) => {
		const date = `2026-01-01T00:00:0${at}Z`;
		const p = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: h.dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: "utf8" });
		expect(p.status).toBe(0);
		return p.stdout.trim();
	};
	await h.write("m.ts", "m\n");
	git(["add", "-A"], 1);
	git(["commit", "-qm", "main's"], 1);
	const mains = git(["rev-parse", "HEAD"], 1);
	git(["checkout", "-qb", "feat", "HEAD~1"], 1);
	await h.write("a.ts", "2\n");
	git(["add", "-A"], 2);
	git(["commit", "-qm", "branch's"], 2);
	const branchs = git(["rev-parse", "HEAD"], 2);
	git(["merge", "-q", "--no-edit", mains], 3);
	await h.write("c.ts", "c\n");
	git(["add", "-A"], 4);
	git(["commit", "-qm", "more"], 4);
	git(["checkout", "-q", "main"], 4);
	git(["merge", "-q", "--no-edit", branchs], 5);
	git(["update-ref", "refs/remotes/origin/main", "HEAD"], 5);
	git(["checkout", "-q", "feat"], 5);
	const out = await h.verifyGate();
	expect(out).toContain("round 1: not verified");
	expect(out).toContain("part of the branch has no recorded review");
});

const silentReason = "a reviewer gave no `FINDINGS:` verdict, so this work is not verified";

// A branch with one committed change, ready for verify_gate.
async function featHost(reply: Reply, content = "2\n") {
	const h = await gateHost(passing);
	h.sh("git", ["checkout", "-qb", "feat"]);
	h.reply = reply;
	await h.write("a.ts", content);
	h.commit("change");
	return h;
}

test("a verdict is NONE or a number after the last `FINDINGS:` label, on its line; anything else is retried once and not verified", async () => {
	const none = [
		"Next I will write up the findings: first I need to read b.ts",
		"FINDINGS: <count>",
		"End with exactly one line: `FINDINGS: NONE` or `FINDINGS: <count>`.",
		"FINDINGS: NONE\nWait, one more thing. Findings: still reading",
		"Findings:\n- a.ts:1 — bug",
		"Findings:\n1. a.ts:1 — bug",
		"FINDINGS:\n\n2",
		"FINDINGS: 2.5",
		"Findings: none so far, next I will read b.ts",
		"I will end with `FINDINGS: NONE` if nothing turns up.",
		"I will end with `FINDINGS: NONE`",
		"Findings: 0 so far",
		"FINDINGS: NONE\nMy FINDINGS: line comes last",
	];
	for (const report of none) {
		const h = await featHost(() => report);
		const out = await h.verifyGate();
		expect({ report, notVerified: out.includes("round 1: not verified") && out.includes(silentReason), spawned: h.spawned.length }).toEqual({ report, notVerified: true, spawned: 2 });
		expect(judge({ CombinedReviewer: report }).verdict).toBe("not verified");
		expect(existsSync(join(h.dir, ".git", "pibbi-reviewed"))).toBe(false);
	}
	for (const [report, verdict] of [
		["FINDINGS: NONE", "passed"],
		["**FINDINGS:** `0`.", "passed"],
		["findings: **none**", "passed"],
		["**FINDINGS:** NONE", "passed"],
		["FINDINGS: 2.", "problems found"],
		["FINDINGS: 2 in the last round\nFINDINGS: NONE", "passed"],
		["FINDINGS: **2**", "problems found"],
		["- a.ts:1 — bug\nFINDINGS: 1\r\n", "problems found"],
	]) {
		const h = await featHost(() => report);
		const out = await h.verifyGate();
		expect({ report, has: out.includes(`round 1: ${verdict}`), spawned: h.spawned.length }).toEqual({ report, has: true, spawned: 1 });
	}
});

test("findings listed in a cut-off report still go to usage stats", async () => {
	const h = await featHost(() => "- a.ts:1 — bug\nNext the findings: first I need more");
	await h.verifyGate();
	expect(h.usage.filter((u) => u.kind === "findings")[0].findings).toEqual([{ reviewer: "CombinedReviewer", text: "a.ts:1 — bug" }]);
});

test("a reviewer without a verdict is launched once more, and the retry's verdict passes; an unknown agent type is not", async () => {
	let n = 0;
	const h = await featHost(() => (n++ === 0 ? "still reading" : "FINDINGS: NONE"));
	expect(await h.verifyGate()).toContain("round 1: passed");
	expect(h.spawned.length).toBe(2);
	const stale = await featHost(() => "unused");
	stale.refused.add("CombinedReviewer");
	expect(await stale.verifyGate()).toContain("restart pi");
	expect(stale.spawned.length).toBe(1);
});

test("real findings beside a missing verdict go back once per ship, then the round is not verified, findings included", async () => {
	for (const changed of [true, false]) {
		const h = await featHost((type) => (type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "still reading"), lines(200));
		// a /verify round does not use up the ship's fix round
		await h.write("a.ts", lines(201));
		await h.verify("");
		expect(h.messages.at(-1)).toContain("problems found");
		h.commit("fix for /verify");
		const first = await h.verifyGate();
		expect(first).toContain("problems found");
		expect(first).toContain("call verify_gate again");
		if (changed) {
			await h.write("a.ts", lines(202));
			h.commit("fix");
		}
		const second = await h.verifyGate();
		expect(second).toContain(": not verified — " + silentReason);
		expect(second).toContain("stop and report this to the user");
		expect(second).toContain("a.ts:1 — bug");
		// the ship stopped: the next one has its own fix round
		expect(await h.verifyGate()).toContain("round 1: problems found");
	}
});

test("a failed prove-it-works stage goes back before a missing verdict ends the ship, under its own cap", async () => {
	const h = await gateHost({ check: "true", proveItWorks: "prove-app" });
	h.sh("git", ["checkout", "-qb", "feat"]);
	h.reply = (type) => (type === PROVER ? "VERDICT: FAIL" : type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "still reading");
	await h.write("a.ts", lines(200));
	h.commit("change");
	for (let i = 1; i <= 2; i++) expect(await h.verifyGate()).toContain(`round ${i}: problems found`);
	expect(await h.verifyGate()).toContain("stopping after 3 rounds with failing checks");
});

test("/verify with findings beside a missing verdict asks for /verify again, never task_done", async () => {
	const h = await gateHost(passing);
	h.reply = (type) => (type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "still reading");
	await h.write("a.ts", lines(200));
	await h.verify("");
	expect(h.messages.at(-1)).toContain("Fix the real problems below, then ask the user to run `/verify` again.");
	expect(h.messages.at(-1)).not.toContain("call task_done again");
});

for (const [name, silent] of [
	["no verdict", "still reading"],
	["a timeout", "(CombinedReviewer timed out after 10 minutes)"],
] as const) {
	test(`after a /verify round with ${name}, passing task_done rounds keep the base and the next /verify launches the reviewers`, async () => {
		const h = await gateHost(passing);
		h.reply = () => silent;
		await h.write("a.ts", "2\n");
		await h.verify("");
		expect(h.messages.at(-1)).toContain("not verified");
		for (let i = 0; i < 2; i++) {
			await h.taskDone();
			expect(h.messages.at(-1)).toContain("passed");
			await h.newTask();
		}
		h.reply = () => "FINDINGS: NONE";
		const spawns = h.spawned.length;
		await h.verify("");
		expect(h.spawned.length).toBe(spawns + 1);
		expect(reviewedDiff(h, "CombinedReviewer")[0]).toBeDefined();
		// every verdict given: task_done closes the task as before
		await h.write("a.ts", "3\n");
		await h.taskDone();
		await h.verify("");
		expect(h.spawned.length).toBe(spawns + 1);
	});
}

test("a task_done round after a verify_gate round without a verdict keeps the base too", async () => {
	const h = await featHost(() => "still reading");
	await h.write("a.ts", "3\n");
	await h.verifyGate();
	await h.taskDone();
	h.reply = () => "FINDINGS: NONE";
	const spawns = h.spawned.length;
	await h.verify("");
	expect(h.spawned.length).toBe(spawns + 1);
});

for (const [who, run] of [
	["verify_gate", async (h: Awaited<ReturnType<typeof gateHost>>) => void (await h.verifyGate())],
	["/verify", async (h: Awaited<ReturnType<typeof gateHost>>) => void (await h.verify(""))],
] as const) {
	test(`${who} launches the reviewers a repo is still owed after a task_done round that another repo's check failed`, async () => {
		const h = await featHost((type) => (type === "StandardsReviewer" ? "- a.ts:1 — bug\nFINDINGS: 1" : "still reading"), lines(200));
		const other = await otherRepo(h, { check: "false" });
		expect(await h.verifyGate()).toContain("round 1: problems found");
		await other.write("b.ts", "2\n");
		await h.taskDone();
		expect(h.messages.at(-1)).toContain("problems found");
		const spawns = h.spawned.length;
		await run(h);
		expect(h.spawned.length > spawns).toBe(true);
	});
}

for (const [ending, breakIt] of [
	[
		"closed still failing by /verify",
		async (h: Awaited<ReturnType<typeof gateHost>>) => {
			await h.write("a.ts", "bad\n");
			await h.taskDone();
			await h.write("a.ts", "1\n"); // reverted: nothing to run the check on
			await h.verify("");
			expect(h.messages.at(-1)).toContain("task closed NOT VERIFIED");
		},
	],
	[
		"stopped at the 3-round cap",
		async (h: Awaited<ReturnType<typeof gateHost>>) => {
			for (let i = 1; i <= 3; i++) {
				await h.write("a.ts", `bad ${i}\n`);
				await h.taskDone();
			}
			expect(h.messages.at(-1)).toContain("stopping after 3 rounds");
		},
	],
] as const) {
	test(`work owed a verdict keeps its base when the task is ${ending}`, async () => {
		const h = await gateHost({ check: "! grep -q bad a.ts" });
		h.reply = () => "still reading";
		await h.write("a.ts", "2\n");
		await h.verify("");
		const [base] = reviewedDiff(h, "CombinedReviewer");
		await breakIt(h);
		await h.newTask();
		await h.write("a.ts", "3\n");
		await h.taskDone();
		expect(h.messages.at(-1)).toContain("passed");
		h.reply = () => "FINDINGS: NONE";
		const spawns = h.spawned.length;
		await h.verify("");
		expect(h.spawned.length).toBe(spawns + 1);
		expect(reviewedDiff(h, "CombinedReviewer")[0]).toBe(base);
	});
}

test("a task ending with a verdict owed keeps the base but reads the check again, so a renamed check does not stick", async () => {
	const h = await gateHost({ check: "sh old.sh" }, { "old.sh": "true\n" });
	h.reply = () => "still reading";
	await h.write("a.ts", "2\n");
	await h.verify("");
	const [base] = reviewedDiff(h, "CombinedReviewer");
	await h.remove("old.sh");
	await h.write("new.sh", "true\n");
	await h.settings({ check: "sh new.sh" });
	await h.taskDone(); // the check captured for this task still runs
	expect(h.messages.at(-1)).toContain("problems found");
	await h.verify("");
	await h.verify(""); // the old check again, to the cap
	expect(h.messages.at(-1)).toContain("stopping after 3 rounds");
	await h.newTask();
	h.reply = () => "FINDINGS: NONE";
	const spawns = h.spawned.length;
	await h.verify("");
	expect(h.execs.at(-1)!.args.join(" ")).toContain("sh new.sh");
	expect(h.spawned.length > spawns).toBe(true);
	const who = h.spawned.at(-1)!;
	expect(reviewedDiff(h, who)[0]).toBe(base);
});

test("a passed /verify round that launches no reviewer clears an owed verdict, so the base moves on", async () => {
	const h = await gateHost(passing);
	h.reply = () => "- a.ts:1 — nit\nFINDINGS: 1";
	await h.write("a.ts", "2\n");
	await h.verify("");
	const [, reviewedTree] = reviewedDiff(h, "CombinedReviewer");
	h.reply = () => "still reading";
	await h.write("a.ts", "3\n");
	await h.verify("");
	await h.write("a.ts", "2\n"); // back to the reviewed state: nothing unread is left
	const spawns = h.spawned.length;
	await h.verify("");
	expect(h.messages.at(-1)).toContain("passed");
	expect(h.spawned.length).toBe(spawns);
	await h.newTask();
	h.reply = () => "FINDINGS: NONE";
	await h.write("a.ts", "4\n");
	await h.verify("");
	expect(reviewedDiff(h, "CombinedReviewer")[0]).toBe(reviewedTree);
});

test("a failed repo is run again when another repo's round comes: its failure fails that round, and passing it passes", async () => {
	const h = await gateHost(passing);
	const { settings, recover } = await flaky();
	const other = await otherRepo(h, settings);
	await h.write("a.ts", "2\n");
	await other.write("b.ts", "2\n");
	await h.taskDone();
	await h.write("a.ts", "3\n"); // the other repo is left as it failed
	await h.taskDone();
	expect(h.execs.length).toBe(4);
	expect(h.messages.at(-1)).toContain("round 2: problems found");
	expect(h.messages.at(-1)).toContain("flaky-output");
	recover();
	await h.write("a.ts", "4\n");
	await h.taskDone();
	expect(h.execs.length).toBe(6);
	expect(h.messages.at(-1)).toContain("round 3: passed");
});

test("a round that passes one repo while another's failed changes were reverted closes the task not verified", async () => {
	const h = await gateHost(passing);
	const other = await otherRepo(h, { check: "false" });
	await h.write("a.ts", "2\n");
	await other.write("b.ts", "2\n");
	await h.taskDone();
	await h.write("a.ts", "3\n");
	await other.write("b.ts", "1\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("task closed NOT VERIFIED — the checks failed in");
});

// A repo that names a targeted check beside its full check (spec #614).
const both = { check: "true # full", targetedCheck: "true # targeted" };
const commands = (h: Awaited<ReturnType<typeof gateHost>>) => h.execs.map((e) => e.args[1].replace("true # ", ""));
// On branch `1-x`, with one committed code change.
async function targetedHost(settings: object = both, files: Record<string, string> = {}) {
	const h = await gateHost(settings, files);
	h.sh("git", ["checkout", "-qb", "1-x"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	return h;
}
const finding: Reply = () => "- a.ts:1 — nit\nSTRICT: no\nFINDINGS: 1";
// A full check that fails while the file `fail` exists, outside the repo.
const breakable = async () => {
	const fail = join(await tempDir("vg-full-"), "fail");
	return { settings: { check: `test ! -f ${fail}`, targetedCheck: "true # targeted" }, break: () => writeFileSync(fail, ""), mend: () => rm(fail) };
};

test("a named targeted check: targeted check, reviewers, then the full check in the same call, and the gate says go ahead", async () => {
	const h = await targetedHost();
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer", "check"]);
	expect(commands(h)).toEqual(["targeted", "full"]);
	expect(text).toContain("Targeted check pass · Full check pass");
	expect(text).toContain("Passed: go ahead and push.");
	expect(h.prompts.CombinedReviewer).toContain("targeted check `true # targeted` already ran");
});

test("open findings hold the full check back; dismissing them unchanged runs it before go ahead", async () => {
	const h = await targetedHost();
	h.reply = finding;
	const first = await h.verifyGate();
	expect(commands(h)).toEqual(["targeted"]);
	expect(first).toContain("Full check not run: it runs once no finding is open");
	expect(first).not.toContain("go ahead");
	const second = await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full"]);
	expect(second).toContain("Targeted check pass (passed on this state in an earlier round) · Full check pass");
	expect(second).toContain("Passed: go ahead and push.");
});

test("after a failed full check the fix gets a targeted check and a review before the full check runs again", async () => {
	const full = await breakable();
	const h = await targetedHost(full.settings);
	full.break();
	const failed = await h.verifyGate();
	expect(failed).toContain("problems found");
	expect(failed).toContain("Full check FAIL (exit 1)");
	expect(failed).not.toContain("Fix or dismiss each reviewer finding");
	await full.mend();
	await h.write("a.ts", "3\n");
	h.commit("fix");
	h.order.length = 0;
	expect(await h.verifyGate()).toContain("Passed: go ahead and push.");
	expect(h.order).toEqual(["check", "CombinedReviewer", "check"]);
});

test("a failed full check runs again on an unchanged call, counts toward the cap and is never dismissed", async () => {
	const full = await breakable();
	const h = await targetedHost(full.settings);
	full.break();
	await h.verifyGate();
	expect(await h.verifyGate()).toContain("round 2: problems found");
	expect(await h.verifyGate()).toContain("stopping after 3 rounds with failing checks");
	expect(commands(h).filter((c) => c !== "targeted")).toHaveLength(3);
	expect(commands(h).filter((c) => c === "targeted")).toHaveLength(1);
});

test("a failed targeted check launches no reviewer, runs no full check, and runs again on the next call", async () => {
	const h = await targetedHost({ check: "true # full", targetedCheck: "echo boom; exit 1" });
	const text = await h.verifyGate();
	expect(text).toContain("Targeted check FAIL (exit 1)");
	expect(text).toContain("boom");
	await h.verifyGate();
	expect(commands(h)).toEqual(["echo boom; exit 1", "echo boom; exit 1"]);
	expect(h.spawned).toEqual([]);
});

test("an invalid targetedCheck gives the full check before the reviewers and a note in the report", async () => {
	for (const targetedCheck of ["", "  ", 3, ["x"], null]) {
		const h = await targetedHost({ check: "true # full", targetedCheck });
		const text = await h.verifyGate();
		expect(h.order).toEqual(["check", "CombinedReviewer"]);
		expect(commands(h)).toEqual(["full"]);
		expect(text).toContain("pibbi.verifyGate.targetedCheck must be a command; running the full check in every round");
	}
});

test("the targeted check is read at the branch's fork point: the branch cannot name or change it", async () => {
	const h = await targetedHost();
	await h.settings({ check: "true # full", targetedCheck: "true # weaker" });
	h.commit("weaker");
	await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full"]);
	const none = await targetedHost({ check: "true # full" });
	await none.settings(both);
	none.commit("name one");
	await none.verifyGate();
	expect(commands(none)).toEqual(["full"]);
});

const fullPassFile = (h: Awaited<ReturnType<typeof gateHost>>) => join(h.dir, ".git", "pibbi-full-pass");
// The files each targeted check run got.
const targetedArgs = (h: Awaited<ReturnType<typeof gateHost>>) => h.execs.filter((e) => e.args[1].endsWith("targeted")).map((e) => e.args.slice(3));

test("a new session knows the branch's full pass: the same state gets no check again, a changed one gets both", async () => {
	const h = await targetedHost();
	await h.verifyGate();
	h.restart();
	await h.newTask();
	const again = await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full"]);
	expect(again).toContain("Full check pass (already passed on this exact state)");
	expect(again).toContain("Passed: go ahead and push.");
	await h.write("b.ts", "new\n");
	h.commit("more");
	await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full", "targeted", "full"]);
});

for (const [when, config] of [
	["last", {}],
	["before the review of a strict branch", { strictPaths: ["a.ts"] }],
] as const) {
	test(`a tree that changed during the full check gets no full pass and no go ahead: ${when}`, async () => {
		const h = await targetedHost({ ...both, ...config, check: "echo late >> a.ts # full" });
		const text = await h.verifyGate();
		expect(commands(h).some((c) => c.endsWith("# full"))).toBe(true);
		expect(existsSync(fullPassFile(h))).toBe(false);
		expect(text).toContain("the working tree changed during the full check");
		expect(text).not.toContain("go ahead");
	});
}

test("a full check that heavy never started keeps the recorded full pass and sets no debt", async () => {
	const flag = join(await tempDir("vg-refuse-"), "refuse");
	const heavy = await fakeHeavy(0, `case "$*" in *"# full"*) if [ -e '${flag}' ]; then exit 1; fi;; esac`);
	const h = await gateHost(both, {}, heavy.path);
	h.sh("git", ["checkout", "-qb", "1-x"]);
	await h.write("a.ts", "2\n");
	h.commit("change");
	await h.verifyGate();
	const pass = readFileSync(fullPassFile(h), "utf8");
	writeFileSync(flag, "");
	await h.write("a.ts", "3\n");
	h.commit("fix");
	expect(await h.verifyGate()).toContain("heavy did not start the check");
	expect(readFileSync(fullPassFile(h), "utf8")).toBe(pass);
	expect(readFileSync(join(h.dir, ".git", "pibbi-full-owed"), "utf8").trim()).toBe("");
});

test("the full check runs when git cannot tell what changed since the last full pass", async () => {
	const h = await fixAfterPass();
	h.gitFails = (args) => args.includes("--diff-filter=d") && args.includes("--name-only");
	const text = await h.verifyGate();
	expect(commands(h)).toEqual(["full"]);
	expect(text).toContain("git could not read what changed since the last full pass");
});

test("merging the default branch in after a full pass is not a docs-only fix: the targeted check runs", async () => {
	const h = await targetedHost();
	await h.verifyGate();
	h.gh = openPr;
	h.execs.length = 0;
	h.sh("git", ["checkout", "-q", "main"]);
	await h.write("main.ts", "from main\n");
	h.commit("main moves");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "1-x"]);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	expect(await h.verifyGate()).not.toContain("only docs changed");
	expect(commands(h)).toEqual(["targeted"]);
});

test("a docs-only fix after a full pass runs no targeted check; a deletion does, without files", async () => {
	const h = await targetedHost();
	await h.write("b.ts", "1\n");
	h.commit("b");
	await h.verifyGate();
	h.gh = openPr;
	h.execs.length = 0;
	await h.write("notes.md", "docs\n");
	h.commit("docs");
	const text = await h.verifyGate();
	expect(commands(h)).toEqual([]);
	expect(text).toContain("only docs changed since the last full pass");
	expect(text).toContain("left to CI");
	await h.remove("b.ts");
	h.commit("drop b");
	await h.verifyGate();
	expect(targetedArgs(h)).toEqual([[]]);
});

test("the targeted check gets the code files changed since the last full pass, without what the default branch brought in", async () => {
	const h = await targetedHost();
	await h.write("notes.md", "docs\n");
	await h.write("b.ts", "new\n");
	h.commit("piece");
	await h.verifyGate();
	expect(targetedArgs(h)).toEqual([["a.ts", "b.ts"]]); // no full pass yet: since the fork point
	h.sh("git", ["checkout", "-q", "main"]);
	await h.write("main.ts", "from main\n");
	h.commit("main moves");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "1-x"]);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	await h.write("c.ts", "new\n");
	await h.remove("b.ts");
	h.commit("after the pass");
	await h.verifyGate();
	expect(targetedArgs(h).at(-1)).toEqual(["c.ts"]);
});

test("a missing or unreadable full pass counts as none", async () => {
	const h = await targetedHost();
	await h.verifyGate();
	writeFileSync(fullPassFile(h), "1-x\tnot-a-tree\n\0garbage");
	h.restart();
	await h.newTask();
	await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full", "targeted", "full"]);
	expect(targetedArgs(h).at(-1)).toEqual(["a.ts"]);
});

test("a full check that fails on a state that had passed drops that pass", async () => {
	const full = await breakable();
	const h = await targetedHost(full.settings);
	h.reply = () => "cut off"; // no verdict: the task keeps its base, so /verify reads the same state again
	await h.verify("");
	full.break();
	await h.verify("");
	expect(h.messages.at(-1)).toContain("Full check FAIL (exit 1) (/verify)");
	h.reply = passReply;
	expect(await h.verifyGate()).not.toContain("go ahead");
});

test("task_done runs the targeted check on a branch, and the full check on the default branch or a detached HEAD", async () => {
	const branch = await gateHost(both);
	branch.sh("git", ["checkout", "-qb", "1-x"]);
	await branch.write("a.ts", "2\n");
	await branch.taskDone();
	expect(commands(branch)).toEqual(["targeted"]);
	expect(branch.messages.at(-1)).toContain("Targeted check pass · Full check not run: task_done; it runs at ship");
	for (const leave of [[], ["checkout", "-q", "--detach"]]) {
		const h = await gateHost(both);
		if (leave.length) h.sh("git", leave);
		await h.write("a.ts", "2\n");
		await h.taskDone();
		expect(commands(h)).toEqual(["full"]);
		expect(h.messages.at(-1)).toContain("Full check pass (no ship follows on the default branch or a detached HEAD)");
	}
});

test("prove-it-works runs only once the full check has passed, not after a targeted check alone", async () => {
	const h = await targetedHost({ ...both, proveItWorks: "prove-app" });
	h.reply = (who) => (who === "general-purpose" ? "VERDICT: PASS" : "- a.ts:1 — nit\nSTRICT: no\nFINDINGS: 1");
	await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	h.order.length = 0;
	expect(await h.verifyGate()).toContain("Prove-it-works PASS");
	expect(h.order).toEqual(["check", "general-purpose"]);
	const clean = await targetedHost({ ...both, proveItWorks: "prove-app" });
	clean.reply = (who) => (who === "general-purpose" ? "VERDICT: FAIL" : "STRICT: no\nFINDINGS: NONE");
	expect(await clean.verifyGate()).toContain("problems found");
	expect(clean.order).toEqual(["check", "CombinedReviewer", "check", "general-purpose"]);
	const failed = await targetedHost({ check: "exit 1", targetedCheck: "true # targeted", proveItWorks: "prove-app" });
	await failed.verifyGate();
	expect(failed.spawned).toEqual(["CombinedReviewer"]);
});

test("a tree changed while the reviewers ran gets no full check and no go ahead", async () => {
	const h = await targetedHost();
	h.reply = () => {
		writeFileSync(join(h.dir, "a.ts"), "changed meanwhile\n");
		return "STRICT: no\nFINDINGS: NONE";
	};
	const text = await h.verifyGate();
	expect(commands(h)).toEqual(["targeted"]);
	expect(text).toContain("the working tree changed after the snapshot the reviewers read");
	expect(text).not.toContain("go ahead");
});

test("a branch with no targeted check runs its full check before the reviewers in every round", async () => {
	const h = await targetedHost({ check: "true # full" });
	h.reply = finding;
	await h.verifyGate();
	await h.write("a.ts", "3\n");
	h.commit("fix");
	h.reply = passReply;
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer", "check", "CombinedReviewer"]);
	expect(text).toContain("Checks pass");
});

test("the full pass is recorded for the tree the full check ran on, also after a targeted check that rewrites files", async () => {
	const h = await targetedHost({ check: "true # full", targetedCheck: "echo 3 > a.ts # targeted" });
	await h.verifyGate();
	await h.verifyGate(); // the full check reads the rewrite
	h.sh("git", ["checkout", "-q", "a.ts"]); // the state before the rewrite, which no full check read
	h.restart();
	await h.newTask();
	expect(await h.verifyGate()).not.toContain("already passed on this exact state");
	expect(h.execs.filter((e) => e.args[1] === "true # full")).toHaveLength(1);
});

test("a targeted check that rewrites files gets no full check and no go ahead; the next call reviews the rewrite", async () => {
	const h = await targetedHost({ check: "true # full", targetedCheck: "echo 3 > a.ts # targeted" });
	const first = await h.verifyGate();
	expect(commands(h)).toEqual(["echo 3 > a.ts # targeted"]);
	expect(first).toContain("the working tree changed after the snapshot the reviewers read");
	expect(first).not.toContain("go ahead");
	const second = await h.verifyGate();
	expect(h.spawned).toEqual(["CombinedReviewer", "CombinedReviewer"]);
	expect(commands(h).at(-1)).toBe("full");
	expect(second).toContain("Passed: go ahead and push.");
});

// The strict group (#616): the full check in every round.
// On branch `1-x`, with `file` committed there.
async function branchWith(file: string, settings: object = both, files: Record<string, string> = {}) {
	const h = await gateHost(settings, files);
	h.sh("git", ["checkout", "-qb", "1-x"]);
	await h.write(file, "new\n");
	h.commit("change");
	return h;
}

test("a branch that touches a strict path gets the full check before the reviewers in every round, and the report says why", async () => {
	const h = await branchWith("deploy/run.sh");
	h.reply = finding;
	const first = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["full"]);
	expect(first).toContain("Strict branch: `deploy/run.sh` is a strict path");
	await h.write("b.ts", "fix\n");
	h.commit("fix");
	h.reply = passReply;
	expect(await h.verifyGate()).toContain("Passed: go ahead and push.");
	expect(h.order).toEqual(["check", "CombinedReviewer", "check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["full", "full"]);
	await h.verifyGate();
	expect(commands(h)).toEqual(["full", "full"]); // a full pass on the same state is not repeated
});

test("the strict mark is kept for the branch: a new session knows it, also once the strict path is gone", async () => {
	const h = await branchWith("deploy/run.sh");
	await h.verifyGate();
	await h.remove("deploy/run.sh");
	await h.write("b.ts", "new\n");
	h.commit("back out");
	h.restart();
	await h.newTask();
	expect(await h.verifyGate()).toContain("Strict branch: `deploy/run.sh` is a strict path");
	expect(commands(h)).toEqual(["full", "full"]);
});

test("a renamed file's old path counts, docs do not, agent prompts do", async () => {
	const moved = await gateHost(both, { "auth/token.ts": "export const token = 1;\n" });
	moved.sh("git", ["checkout", "-qb", "1-x"]);
	moved.sh("git", ["mv", "auth/token.ts", "token.ts"]);
	moved.commit("rename");
	await moved.verifyGate();
	expect(commands(moved)).toEqual(["full"]);
	const docs = await branchWith("docs/deploy.md");
	await docs.write("a.ts", "2\n");
	docs.commit("code");
	await docs.verifyGate();
	expect(commands(docs)).toEqual(["targeted", "full"]);
	const prompt = await branchWith("agents/auth.md");
	await prompt.verifyGate();
	expect(commands(prompt)).toEqual(["full"]);
});

test("a repo adds strict paths, read at the fork point; a branch can neither add nor remove them", async () => {
	const own = { ...both, strictPaths: ["billing/*", "**/ledger.ts", "src/{pay,refund}?.ts"] };
	for (const file of ["billing/deep/x.ts", "ledger.ts", "a/b/ledger.ts", "src/pay1.ts", "deploy/x.sh"]) {
		const h = await branchWith(file, own);
		await h.verifyGate();
		expect(commands(h)).toEqual(["full"]);
	}
	const removed = await branchWith("billing/x.ts", own);
	await removed.settings(both);
	removed.commit("drop strict paths");
	await removed.verifyGate();
	expect(commands(removed)).toEqual(["full"]);
	const added = await branchWith("billing/x.ts");
	await added.settings(own);
	added.commit("add strict paths");
	await added.verifyGate();
	expect(commands(added)).toEqual(["targeted", "full"]);
});

test("invalid strictPaths give the full check before the reviewers and a note in the report", async () => {
	for (const strictPaths of ["billing/*", [3], [""], ["[z-a]"], null]) {
		const h = await targetedHost({ ...both, strictPaths });
		const text = await h.verifyGate();
		expect(h.order).toEqual(["check", "CombinedReviewer"]);
		expect(commands(h)).toEqual(["full"]);
		expect(text).toContain("pibbi.verifyGate.strictPaths must be a list of path globs; running the full check in every round");
	}
});

test("changed paths that cannot be read make the branch strict", async () => {
	const h = await targetedHost();
	h.gitFails = (args) => args.includes("--name-only") && args.includes("--no-renames") && !args.includes("--diff-filter=d");
	const text = await h.verifyGate();
	expect(commands(h)).toEqual(["full"]);
	expect(text).toContain("Strict branch: the changed paths could not be read");
	const noFork = await gateHost(both);
	noFork.sh("git", ["checkout", "-qb", "1-x"]);
	noFork.sh("git", ["update-ref", "-d", "refs/remotes/origin/main"]);
	await noFork.write("a.ts", "2\n");
	await noFork.taskDone();
	expect(commands(noFork)).toEqual(["full"]);
});

test("task_done runs the full check when the change is strict by path", async () => {
	const h = await gateHost(both);
	h.sh("git", ["checkout", "-qb", "1-x"]);
	await h.write("deploy/run.sh", "new\n");
	await h.taskDone();
	expect(commands(h)).toEqual(["full"]);
	expect(h.messages.at(-1)).toContain("Strict branch: `deploy/run.sh` is a strict path");
});

test("each reviewer is asked whether the change is strict, naming the five kinds", () => {
	const prompts = reviewPrompts({ root: "/r", base: "a", state: "b", files: ["a.ts"] }, "req", "hist", "note");
	for (const prompt of Object.values(prompts)) {
		expect(prompt).toContain("`STRICT: yes` or `STRICT: no`");
		expect(prompt).toContain("production, databases, login and access, secrets or deletion of data");
	}
});

test("a reviewer that says strict, or gives no clear STRICT line, makes the branch strict from then on", async () => {
	for (const [line, why] of [
		["STRICT: yes\n", "CombinedReviewer says the change is strict"],
		["**STRICT:** YES\n", "CombinedReviewer says the change is strict"],
		["", "CombinedReviewer gave no clear `STRICT:` line"],
		["STRICT: yes or no\n", "CombinedReviewer gave no clear `STRICT:` line"],
		["STRICT: no, apart from the database\n", "CombinedReviewer gave no clear `STRICT:` line"],
	]) {
		const h = await targetedHost();
		h.reply = () => `- a.ts:1 — nit\n${line}FINDINGS: 1`;
		expect(await h.verifyGate()).toContain(`Strict branch: ${why}`);
		await h.write("a.ts", "3\n");
		h.commit("fix");
		h.restart();
		await h.newTask();
		h.reply = passReply;
		h.order.length = 0;
		expect(await h.verifyGate()).toContain(`Strict branch: ${why}`);
		expect(h.order).toEqual(["check", "CombinedReviewer"]);
		expect(commands(h)).toEqual(["targeted", "full"]);
	}
});

test("one strict answer among two reviewers is enough", async () => {
	const h = await targetedHost();
	await h.write("big.ts", "x\n".repeat(60));
	h.commit("big");
	h.reply = (who) => (who === "SpecReviewer" ? "STRICT: yes\nFINDINGS: NONE" : "STRICT: no\nFINDINGS: NONE");
	expect(await h.verifyGate()).toContain("Strict branch: SpecReviewer says the change is strict");
	await h.write("a.ts", "3\n");
	h.commit("fix");
	await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full", "full"]);
});

test("a reviewer's strict answer is kept also where no targeted check is named yet", async () => {
	const h = await targetedHost({ check: "true # full" });
	h.reply = () => "STRICT: yes\nFINDINGS: NONE";
	expect(await h.verifyGate()).not.toContain("Strict branch");
	// the default branch names a targeted check, and the branch brings it in
	h.sh("git", ["checkout", "-q", "main"]);
	await h.settings(both);
	h.commit("name a targeted check");
	h.sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	h.sh("git", ["checkout", "-q", "1-x"]);
	h.sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	await h.write("a.ts", "3\n");
	h.commit("fix");
	h.reply = passReply;
	h.order.length = 0;
	expect(await h.verifyGate()).toContain("Strict branch: CombinedReviewer says the change is strict");
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["full", "full"]);
});

// The REST answer to the gate's PR lookup, as `gh api repos/{owner}/{repo}/pulls` gives it: this repo's open,
// ready PR with head `1-x` unless `over` says otherwise.
const pull = (over: { draft?: boolean; from?: string | null; ref?: string } = {}) => ({
	number: 12,
	state: "open",
	draft: over.draft ?? false,
	head: { ref: over.ref ?? "1-x", repo: over.from === null ? null : { full_name: over.from ?? "o/r" } },
	base: { repo: { full_name: "o/r" } },
});
type Gh = (args: string[]) => { code: number; stdout: string };
const isLookup = (args: string[]) => args[0] === "api" && args[1].includes("/pulls?");
const pulls = (...list: object[]): Gh => (args) => (isLookup(args) ? { code: 0, stdout: JSON.stringify(list) } : { code: 1, stdout: "" });
const openPr = pulls(pull());
// A branch with a recorded full pass (from a round before the PR was there), then a committed fix.
async function fixAfterPass(settings: object = both) {
	const h = await targetedHost(settings);
	await h.verifyGate();
	await h.write("a.ts", "3\n");
	h.commit("fix");
	h.execs.length = 0;
	h.order.length = 0;
	return h;
}

test("on an open PR that is not a draft, a fix after a full pass gets the targeted check and its review only", async () => {
	const h = await fixAfterPass();
	h.gh = openPr;
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["targeted"]);
	expect(text).toContain("Full check not run: left to CI on the open PR #12");
	expect(text).toContain("Passed: go ahead and push.");
	expect(h.ghCalls.filter(isLookup)).toEqual([["api", "repos/{owner}/{repo}/pulls?state=open&head={owner}:1-x"]]);
});

test("no PR, a draft, a fork's branch or a lookup that fails or answers unclearly gives the full check", async () => {
	const lookups: [string, Gh][] = [
		["no PR", pulls()],
		["a draft", pulls(pull({ draft: true }))],
		["a draft beside a ready one", pulls(pull(), pull({ draft: true }))],
		["a fork's branch of the same name", pulls(pull({ from: "someone/r" }))],
		["a deleted fork", pulls(pull({ from: null }))],
		["another branch", pulls(pull({ ref: "other" }))],
		["gh fails", () => ({ code: 1, stdout: JSON.stringify([pull()]) })],
		["no JSON", () => ({ code: 0, stdout: "<html>" })],
		["not a list", () => ({ code: 0, stdout: '{"message":"Not Found"}' })],
		["an entry that is not a PR", pulls({})],
	];
	for (const [name, gh] of lookups) {
		const h = await fixAfterPass();
		h.gh = gh;
		const text = await h.verifyGate();
		expect({ name, commands: commands(h) }).toEqual({ name, commands: ["targeted", "full"] });
		expect(text).not.toContain("left to CI");
	}
});

test("without a recorded full pass an open PR shortens nothing", async () => {
	const h = await targetedHost();
	h.gh = openPr;
	expect(await h.verifyGate()).toContain("Passed: go ahead and push.");
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("the PR is looked up after the reviewers: one turned draft during the round gets the full check", async () => {
	const h = await fixAfterPass();
	h.gh = openPr;
	h.reply = () => {
		h.gh = pulls(pull({ draft: true }));
		return "STRICT: no\nFINDINGS: NONE";
	};
	await h.verifyGate();
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("a PR made a draft after a go ahead that left the full check to CI gets the full check on the same state", async () => {
	const h = await fixAfterPass();
	h.gh = openPr;
	await h.verifyGate();
	h.gh = pulls(pull({ draft: true }));
	expect(await h.verifyGate()).toContain("Full check pass");
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("on an open PR, findings and a missing verdict still hold back the go ahead", async () => {
	const h = await fixAfterPass();
	h.gh = openPr;
	h.reply = finding;
	const open = await h.verifyGate();
	expect(open).not.toContain("go ahead");
	expect(open).toContain("Full check not run: it runs once no finding is open");
	expect(await h.verifyGate()).toContain("Passed: go ahead and push."); // dismissed
	expect(commands(h)).toEqual(["targeted"]);

	const silent = await fixAfterPass();
	silent.gh = openPr;
	silent.reply = () => "cut off";
	const text = await silent.verifyGate();
	expect(text).toContain("not verified");
	expect(text).not.toContain("go ahead");
});

test("a targeted check that rewrote files on an open PR is not left to CI", async () => {
	const h = await fixAfterPass({ check: "true # full", targetedCheck: "echo 9 >> a.ts # targeted" });
	h.gh = openPr;
	expect(await h.verifyGate()).not.toContain("left to CI");
});

test("a full check that failed since the last full pass runs again on an open PR, unchanged or fixed, in a new session too", async () => {
	const full = await breakable();
	const h = await fixAfterPass(full.settings);
	full.break();
	await h.verifyGate(); // no PR found: the full check runs, and fails
	h.gh = openPr;
	h.restart();
	await h.newTask();
	const again = await h.verifyGate();
	expect(again).toContain("Full check FAIL (exit 1)");
	expect(again).not.toContain("go ahead");
	await full.mend();
	await h.write("a.ts", "4\n");
	h.commit("fix the full check");
	expect(await h.verifyGate()).toContain("Full check pass");
	// that pass clears it
	await h.write("a.ts", "5\n");
	h.commit("another fix");
	expect(await h.verifyGate()).toContain("left to CI");
});

test("a prove-it-works FAIL is not left to CI: its fix gets the full check and is proven again", async () => {
	const h = await fixAfterPass({ ...both, proveItWorks: "prove-app" });
	h.reply = (type) => (type === "general-purpose" ? "VERDICT: FAIL" : "STRICT: no\nFINDINGS: NONE");
	await h.verifyGate(); // no PR found: full check and proof, which fails
	h.gh = openPr;
	h.reply = (type) => (type === "general-purpose" ? "VERDICT: PASS" : "STRICT: no\nFINDINGS: NONE");
	await h.write("a.ts", "4\n");
	h.commit("fix the proof");
	h.order.length = 0;
	expect(await h.verifyGate()).toContain("Passed: go ahead and push.");
	expect(h.order).toEqual(["check", "CombinedReviewer", "check", "general-purpose"]);
});

test("a passed /verify does not pay for a failed proof: the next ship proves it again", async () => {
	const h = await fixAfterPass({ ...both, proveItWorks: "prove-app" });
	h.reply = (type) => (type === "general-purpose" ? "VERDICT: FAIL" : "STRICT: no\nFINDINGS: NONE");
	await h.verifyGate();
	h.gh = openPr;
	h.reply = (type) => (type === "general-purpose" ? "VERDICT: PASS" : "STRICT: no\nFINDINGS: NONE");
	await h.write("a.ts", "4\n");
	h.commit("fix the proof");
	await h.verify("");
	await h.write("a.ts", "5\n");
	h.commit("another edit");
	h.order.length = 0;
	expect(await h.verifyGate()).not.toContain("left to CI");
	expect(h.order).toContain("general-purpose");
});

// Where the strict group (#616) and the open-PR shortcut (#617) meet.
// An open ready PR, keeping each PR lookup in `lookups`.
const watched = (lookups: string[][]): Gh => (args) => {
	if (isLookup(args)) lookups.push(args);
	return openPr(args);
};

test("a branch strict by path gets the full check before the reviewers, also with an open PR and a recorded full pass", async () => {
	const h = await fixAfterPass();
	await h.write("deploy/run.sh", "new\n");
	h.commit("deploy");
	const lookups: string[][] = [];
	h.gh = watched(lookups);
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["full"]);
	expect(text).toContain("Strict branch: `deploy/run.sh` is a strict path");
	expect(text).not.toContain("left to CI");
	expect(lookups).toEqual([]);
});

test("a reviewer that says strict, or gives no clear STRICT line, stops the open-PR shortcut in that same round", async () => {
	for (const line of ["STRICT: yes\n", "", "STRICT: maybe\n"]) {
		const h = await fixAfterPass();
		const lookups: string[][] = [];
		h.gh = watched(lookups);
		h.reply = () => `${line}FINDINGS: NONE`;
		const text = await h.verifyGate();
		expect(h.order).toEqual(["check", "CombinedReviewer", "check"]);
		expect(commands(h)).toEqual(["targeted", "full"]);
		expect(text).toContain("Strict branch: CombinedReviewer");
		expect(text).toContain("Full check pass (no finding is open)");
		expect(text).not.toContain("left to CI");
		expect(lookups).toEqual([]);
	}
});

test("an invalid strictPaths never reaches the open-PR shortcut", async () => {
	const h = await fixAfterPass({ ...both, strictPaths: "billing/*" });
	const lookups: string[][] = [];
	h.gh = watched(lookups);
	const text = await h.verifyGate();
	expect(h.order).toEqual(["check", "CombinedReviewer"]);
	expect(commands(h)).toEqual(["full"]);
	expect(text).toContain("pibbi.verifyGate.strictPaths must be a list of path globs");
	expect(text).not.toContain("left to CI");
	expect(lookups).toEqual([]);
});

// CI's result for HEAD (#733): green check runs count as the full check passed.
const ciChecks = ["build", "load smoke (pi 1)"];
const ciBoth = { ...both, ciChecks };
const ciOnly = { check: "true # full", ciChecks };
const isRunsLookup = (args: string[]) => args[0] === "api" && args[1].includes("/check-runs?");
const ciRun = (name: string, sha: string, over: object = {}) => ({ name, status: "completed", conclusion: "success", head_sha: sha, ...over });
type Answer = (name: string, sha: string) => unknown;
const greenAnswer: Answer = (name, sha) => ({ total_count: 1, check_runs: [ciRun(name, sha)] });
// Answers each check-runs lookup by its name and commit (undefined: forge fails), and the PR lookup with `list`.
const ci = (answer: Answer = greenAnswer, list: object[] = []): Gh => (args) => {
	if (!isRunsLookup(args)) return pulls(...list)(args);
	const [, sha = "", query = ""] = /\/commits\/([^/]+)\/check-runs\?(.*)$/.exec(args[1]) ?? [];
	const out = answer(new URLSearchParams(query).get("check_name")!, sha);
	return out === undefined ? { code: 1, stdout: "" } : { code: 0, stdout: typeof out === "string" ? out : JSON.stringify(out) };
};
type Host = Awaited<ReturnType<typeof gateHost>>;
const headOf = (h: Host) => h.sh("git", ["rev-parse", "HEAD"]).stdout.trim();
const lookupsOf = (h: Host) => h.ghCalls.filter(isRunsLookup);
const gitDirLines = (h: Host, name: string) => {
	const file = join(h.dir, ".git", name);
	return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};
const ciSaid = (h: Host) => `CI passed it on this commit, ${headOf(h).slice(0, 7)}`;
const ciSaidTargeted = (h: Host) => `CI passed the full check on this commit, ${headOf(h).slice(0, 7)}`;
// A verify_gate round with a targeted check looks up every name twice: for the targeted check, then for the full one.
const duringFull = (h: Host) => lookupsOf(h).length > ciChecks.length;

test("green CI on HEAD counts as both checks, without any PR: none is run, the reviewers are, and the pass is recorded", async () => {
	const h = await targetedHost(ciBoth);
	h.gh = ci();
	const text = await h.verifyGate();
	expect(h.order).toEqual(["CombinedReviewer"]);
	expect(h.execs).toEqual([]);
	expect(text).toContain(`Targeted check pass (${ciSaidTargeted(h)}) · Full check pass (${ciSaid(h)})`);
	expect(text).toContain("Passed: go ahead and push.");
	const paths = ciChecks.map((name) => `repos/{owner}/{repo}/commits/${headOf(h)}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100`);
	expect(lookupsOf(h).map((args) => args[1])).toEqual([...paths, ...paths]);
	expect(gitDirLines(h, "pibbi-full-pass")).toHaveLength(1);
	h.restart();
	await h.newTask();
	expect(await h.verifyGate()).toContain("already passed on this exact state");
});

test("green CI counts on a draft PR; a ready PR with a recorded full pass takes the targeted check from CI and leaves the full one to it", async () => {
	const draft = await fixAfterPass(ciBoth);
	draft.gh = ci(greenAnswer, [pull({ draft: true })]);
	expect(await draft.verifyGate()).toContain(`Full check pass (${ciSaid(draft)})`);
	expect(commands(draft)).toEqual([]);
	const ready = await fixAfterPass(ciBoth);
	ready.gh = ci(greenAnswer, [pull()]);
	ready.ghCalls.length = 0;
	const text = await ready.verifyGate();
	expect(text).toContain(`Targeted check pass (${ciSaidTargeted(ready)})`);
	expect(text).toContain("left to CI on the open PR #12");
	expect(commands(ready)).toEqual([]);
	// the targeted check's lookups only
	expect(lookupsOf(ready)).toHaveLength(ciChecks.length);
});

test("open findings after a targeted check from CI record no full pass; dismissing them asks CI for the full check only", async () => {
	const h = await targetedHost(ciBoth);
	h.gh = ci();
	h.reply = finding;
	const first = await h.verifyGate();
	expect(first).toContain(`Targeted check pass (${ciSaidTargeted(h)})`);
	expect(first).toContain("Full check not run: it runs once no finding is open");
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
	expect(lookupsOf(h)).toHaveLength(ciChecks.length);
	const second = await h.verifyGate();
	expect(second).toContain(`Targeted check pass (passed on this state in an earlier round) · Full check pass (${ciSaid(h)})`);
	expect(lookupsOf(h)).toHaveLength(2 * ciChecks.length);
	expect(h.execs).toEqual([]);
});

test("CI green for the targeted check but not when asked again for the full one: the full check runs locally", async () => {
	const h = await targetedHost(ciBoth);
	h.gh = ci((name, sha) => (duringFull(h) ? undefined : greenAnswer(name, sha)));
	const text = await h.verifyGate();
	expect(commands(h)).toEqual(["full"]);
	expect(text).toContain(`Targeted check pass (${ciSaidTargeted(h)}) · Full check pass`);
	expect(text).not.toContain("CI passed it");
});

test("the checks run locally when CI is not green on HEAD, a change is uncommitted or a workflow file changed", async () => {
	const red = await targetedHost(ciBoth);
	red.gh = ci(() => undefined);
	const dirty = await targetedHost(ciBoth);
	await dirty.write("a.ts", "uncommitted\n");
	dirty.gh = ci();
	const workflow = await branchWith(".github/workflows/ci.yml", ciBoth);
	await workflow.write("b.ts", "1\n");
	workflow.commit("more");
	workflow.gh = ci();
	// a workflow file is a strict path too, so that branch gets the full check alone
	for (const [what, h, ran] of [["red", red, ["targeted", "full"]], ["dirty", dirty, ["targeted", "full"]], ["workflow", workflow, ["full"]]] as const) {
		const text = await h.verifyGate();
		expect({ what, ran: commands(h), ci: text.includes("CI passed") }).toEqual({ what, ran, ci: false });
	}
	expect(lookupsOf(dirty)).toEqual([]);
	expect(lookupsOf(workflow)).toEqual([]);
});

test("green CI stands for the full check of a repo with no targeted check, before the reviewers", async () => {
	const h = await branchWith("a.ts", ciOnly);
	h.gh = ci();
	const text = await h.verifyGate();
	expect(h.order).toEqual(["CombinedReviewer"]);
	expect(h.execs).toEqual([]);
	expect(text).toContain(`Checks pass (${ciSaid(h)})`);
});

test("a strict branch takes green CI as its full check", async () => {
	const h = await branchWith("deploy/run.sh", ciBoth);
	h.gh = ci();
	const text = await h.verifyGate();
	expect(h.order).toEqual(["CombinedReviewer"]);
	expect(h.execs).toEqual([]);
	expect(text).toContain("Strict branch: `deploy/run.sh` is a strict path");
	expect(text).toContain(`Full check pass (${ciSaid(h)})`);
});

test("CI that is not green on HEAD for every name runs the check locally", async () => {
	const runs = (...list: object[]) => ({ total_count: list.length, check_runs: list });
	const second = (answer: Answer): Answer => (name, sha) => (name === ciChecks[1] ? answer(name, sha) : greenAnswer(name, sha));
	const cases: [string, Answer][] = [
		["no answer", () => undefined],
		["bad JSON", () => "not json"],
		["no runs in the answer", () => ({ message: "Not Found" })],
		["missing", second(() => runs())],
		["red", second((name, sha) => runs(ciRun(name, sha, { conclusion: "failure" })))],
		["still running", second((name, sha) => runs(ciRun(name, sha, { status: "in_progress", conclusion: null })))],
		["skipped", second((name, sha) => runs(ciRun(name, sha, { conclusion: "skipped" })))],
		["cancelled", second((name, sha) => runs(ciRun(name, sha, { conclusion: "cancelled" })))],
		["one of two runs red", second((name, sha) => runs(ciRun(name, sha), ciRun(name, sha, { conclusion: "failure" })))],
		["another commit", second((name) => runs(ciRun(name, "0".repeat(40))))],
		["another name", second((name, sha) => runs(ciRun(`${name} 2`, sha)))],
		["more runs than answered", second((name, sha) => ({ total_count: 101, check_runs: [ciRun(name, sha)] }))],
	];
	for (const [what, answer] of cases) {
		const h = await branchWith("a.ts", ciOnly);
		h.gh = ci(answer);
		const text = await h.verifyGate();
		expect({ what, ran: commands(h), ci: text.includes("CI passed") }).toEqual({ what, ran: ["full"], ci: false });
	}
});

test("CI does not count for an uncommitted change, committed or not by path", async () => {
	for (const file of ["a.ts", "new.ts"]) {
		const h = await branchWith("a.ts", ciOnly);
		await h.write(file, "uncommitted\n");
		h.gh = ci();
		await h.verifyGate();
		expect(commands(h)).toEqual(["full"]);
		expect(lookupsOf(h)).toEqual([]);
	}
});

test("CI does not count on a branch that changes a workflow file, or whose diff cannot be read", async () => {
	const workflow = await branchWith(".github/workflows/ci.yml", ciOnly);
	await workflow.write("b.ts", "1\n");
	workflow.commit("more");
	workflow.gh = ci();
	await workflow.verifyGate();
	expect(commands(workflow)).toEqual(["full"]);
	expect(lookupsOf(workflow)).toEqual([]);
	const gitea = await branchWith(".gitea/workflows/ci.yaml", ciOnly);
	gitea.gh = ci();
	await gitea.verifyGate();
	expect(commands(gitea)).toEqual(["full"]);
	expect(lookupsOf(gitea)).toEqual([]);
	const unread = await branchWith("a.ts", ciOnly);
	unread.gh = ci();
	const head = headOf(unread);
	unread.gitFails = (args) => args.includes("--numstat") && args.includes(head);
	await unread.verifyGate();
	expect(commands(unread)).toEqual(["full"]);
	expect(lookupsOf(unread)).toEqual([]);
});

test("a tree that changes during the full check's CI lookup is not verified and records no full pass", async () => {
	const h = await targetedHost(ciBoth);
	h.gh = ci((name, sha) => {
		if (duringFull(h)) writeFileSync(join(h.dir, "late.ts"), "during the lookup\n");
		return greenAnswer(name, sha);
	});
	const text = await h.verifyGate();
	expect(duringFull(h)).toBe(true);
	expect(text).toContain("round 1: not verified");
	expect(text).toContain("the working tree changed during the full check");
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
});

test("a tree that changes during the targeted check's CI lookup is not verified and records no full pass", async () => {
	const h = await targetedHost(ciBoth);
	h.gh = ci((name, sha) => {
		writeFileSync(join(h.dir, "late.ts"), "during the lookup\n");
		return greenAnswer(name, sha);
	});
	const text = await h.verifyGate();
	expect(text).toContain("round 1: not verified");
	expect(text).toContain("the working tree changed after the snapshot the reviewers read");
	expect(lookupsOf(h)).toHaveLength(ciChecks.length);
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
});

test("verify_gate cancelled during the full check's CI lookup records no full pass and gives no go ahead", async () => {
	const h = await targetedHost(ciBoth);
	const cancel = new AbortController();
	h.gh = ci((name, sha) => {
		if (duringFull(h)) cancel.abort();
		return greenAnswer(name, sha);
	});
	const text = await h.verifyGate(cancel.signal);
	expect(duringFull(h)).toBe(true);
	expect(text).not.toContain("go ahead");
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
});

test("verify_gate cancelled during the targeted check's CI lookup records no full pass and gives no go ahead", async () => {
	const h = await targetedHost(ciBoth);
	const cancel = new AbortController();
	h.gh = ci((name, sha) => {
		cancel.abort();
		return greenAnswer(name, sha);
	});
	const text = await h.verifyGate(cancel.signal);
	expect(lookupsOf(h)).not.toEqual([]);
	expect(text).not.toContain("CI passed");
	expect(text).not.toContain("go ahead");
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
});

test("CI does not count for a tree edited after the round's snapshot, before the lookup", async () => {
	const h = await branchWith("a.ts", ciOnly);
	h.gh = ci();
	// the round's first `--numstat` diff follows its snapshot; HEAD's tree still equals that snapshot
	let edited = false;
	h.gitFails = (args) => {
		if (!edited && args.includes("--numstat")) {
			edited = true;
			writeFileSync(join(h.dir, "late.ts"), "before the lookup\n");
		}
		return false;
	};
	const text = await h.verifyGate();
	expect(edited).toBe(true);
	expect(commands(h)).toEqual(["full"]);
	expect(lookupsOf(h)).toEqual([]);
	expect(text).not.toContain("CI passed");
});

test("a full pass from CI pays what a failed full check owed", async () => {
	const full = await breakable();
	const h = await targetedHost({ ...full.settings, ciChecks });
	full.break();
	await h.verifyGate();
	expect(gitDirLines(h, "pibbi-full-owed")).toHaveLength(1);
	h.gh = ci();
	expect(await h.verifyGate()).toContain("Passed: go ahead and push.");
	expect(gitDirLines(h, "pibbi-full-owed")).toEqual([]);
});

test("prove it works runs after a full pass from CI, and a proof without a PASS stays owed", async () => {
	for (const settings of [ciBoth, ciOnly]) {
		const h = await branchWith("a.ts", { ...settings, proveItWorks: "prove-app" });
		h.gh = ci();
		h.reply = (type) => (type === "general-purpose" ? "VERDICT: FAIL" : "STRICT: no\nFINDINGS: NONE");
		const text = await h.verifyGate();
		expect(h.order).toContain("general-purpose");
		expect(text).toContain("CI passed it on this commit");
		expect(text).toContain("Prove-it-works FAIL");
		expect(gitDirLines(h, "pibbi-full-owed")[0]).toContain("proof");
	}
});

test("no check-run lookup for task_done, /verify, or without ciChecks", async () => {
	const rounds: [string, object, (h: Host) => Promise<unknown>, string?][] = [
		["task_done", ciOnly, (h) => h.taskDone()],
		["task_done with a targeted check", ciBoth, (h) => h.taskDone(), "targeted"],
		["/verify", ciOnly, (h) => h.verify("")],
		["unset", { check: "true # full" }, (h) => h.verifyGate()],
	];
	for (const [what, settings, round, ran = "full"] of rounds) {
		const h = await branchWith("a.ts", settings);
		h.gh = ci();
		await round(h);
		expect({ what, ran: commands(h), lookups: lookupsOf(h) }).toEqual({ what, ran: [ran], lookups: [] });
	}
});

test("an invalid ciChecks is ignored with a warning", async () => {
	for (const bad of ["build", [], [""], ["build", 1], {}]) {
		const h = await branchWith("a.ts", { check: "true # full", ciChecks: bad });
		h.gh = ci();
		const text = await h.verifyGate();
		expect({ bad, ran: commands(h), lookups: lookupsOf(h) }).toEqual({ bad, ran: ["full"], lookups: [] });
		expect(text).toContain("pibbi.verifyGate.ciChecks must be a list of CI check names");
	}
});

test("ciChecks is read at the branch's fork point: the branch cannot name or drop it", async () => {
	const added = await branchWith("a.ts", { check: "true # full" });
	await added.settings(ciOnly);
	added.commit("name ciChecks");
	added.gh = ci();
	await added.verifyGate();
	expect(commands(added)).toEqual(["full"]);
	expect(lookupsOf(added)).toEqual([]);
	const dropped = await branchWith("a.ts", ciOnly);
	await dropped.settings({ check: "true # full" });
	dropped.commit("drop ciChecks");
	dropped.gh = ci();
	expect(await dropped.verifyGate()).toContain("CI passed it on this commit");
	expect(commands(dropped)).toEqual([]);
});

const inCi = { ...both, fullCheckInCi: true };
test("fullCheckInCi leaves the full check to CI from the first ship, with no PR or full pass", async () => {
	const h = await targetedHost(inCi);
	const text = await h.verifyGate();
	expect(text).toContain("Full check not run: left to CI (fullCheckInCi)");
	expect(text).toContain("Passed: go ahead and push.");
	expect(commands(h)).toEqual(["targeted"]);
	expect(gitDirLines(h, "pibbi-full-pass")).toEqual([]);
});

test("fullCheckInCi still runs the full check locally where CI cannot stand for it", async () => {
	const strict = await targetedHost({ ...inCi, strictPaths: ["a.ts"] });
	await strict.verifyGate();
	expect(commands(strict)).toEqual(["full"]);

	const byReviewer = await targetedHost(inCi);
	byReviewer.reply = () => "STRICT: YES\nFINDINGS: NONE";
	await byReviewer.verifyGate();
	expect(commands(byReviewer)).toEqual(["targeted", "full"]);

	const workflow = await targetedHost(inCi);
	await workflow.write(".gitea/workflows/ci.yaml", "on: push\n");
	workflow.commit("change CI");
	expect(await workflow.verifyGate()).not.toContain("left to CI");
	expect(commands(workflow)).toContain("full");

	const proof = await targetedHost({ ...inCi, proveItWorks: "prove-app" });
	proof.reply = (type) => (type === "general-purpose" ? "VERDICT: PASS" : "STRICT: no\nFINDINGS: NONE");
	await proof.verifyGate();
	expect(commands(proof)).toEqual(["targeted", "full"]);
	expect(proof.order).toContain("general-purpose");
});

test("fullCheckInCi keeps the full check local on a detached HEAD, where a failed one is not recorded", async () => {
	const h = await targetedHost(inCi);
	h.sh("git", ["checkout", "-q", "--detach"]);
	expect(await h.verifyGate()).not.toContain("left to CI");
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("fullCheckInCi with a prove-it-works stage leaves the full check to CI after a full pass, without a PR", async () => {
	const h = await targetedHost({ ...inCi, proveItWorks: "prove-app" });
	h.reply = (type) => (type === "general-purpose" ? "VERDICT: PASS" : "STRICT: no\nFINDINGS: NONE");
	await h.verifyGate();
	await h.write("a.ts", "3\n");
	h.commit("fix");
	h.execs.length = 0;
	expect(await h.verifyGate()).toContain("left to CI (fullCheckInCi)");
	expect(commands(h)).toEqual(["targeted"]);
});

test("fullCheckInCi: false is the default, without a warning", async () => {
	const h = await targetedHost({ ...both, fullCheckInCi: false });
	expect(await h.verifyGate()).not.toContain("fullCheckInCi");
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("fullCheckInCi does not let an open finding through", async () => {
	const h = await targetedHost(inCi);
	h.reply = finding;
	const text = await h.verifyGate();
	expect(text).not.toContain("go ahead");
	expect(text).not.toContain("left to CI");
});

test("a fullCheckInCi that is not a boolean is ignored with a warning", async () => {
	const h = await targetedHost({ ...both, fullCheckInCi: "yes" });
	expect(await h.verifyGate()).toContain("pibbi.verifyGate.fullCheckInCi must be true or false");
	expect(commands(h)).toEqual(["targeted", "full"]);
});

test("a check over its command cap is stopped, reported as that and not recorded as a failed test", scoped, async () => {
	const pids = join(await tempDir("vg-cap-"), "pids");
	await smallCaps(async () => {
		// gateHost runs a check for real only through a `heavy`.
		const h = await gateHost({ check: `echo before; ${forty(pids)}` }, {}, (await fakeHeavy(1)).path);
		await h.write("a.ts", "2\n");
		await h.taskDone();
		const report = h.messages.at(-1)!;
		expect(report).toContain("verify-gate round 1: not verified");
		expect(report).toContain("Checks not verified (stopped: the command reached its limit of 20 processes and threads. All its processes were killed.)");
		expect(report).toContain("before");
		expect(report).not.toContain("FAIL");
		expect(h.spawned).toEqual([]);
		await allDead(pids);
	});
});

test("a check through heavy that heavy stopped at the job's cap is reported as that", async () => {
	const said = "the job reached its limit of 24 GB of memory. All its processes were killed.";
	const heavy = await fakeHeavy(0, `echo >&3; echo 'heavy: stopped: ${said}' >&2; exit 137`);
	const h = await gateHost({ check: "true" }, {}, heavy.path);
	await h.write("a.ts", "2\n");
	await h.taskDone();
	expect(h.messages.at(-1)).toContain("verify-gate round 1: not verified");
	expect(h.messages.at(-1)).toContain(`Checks not verified (stopped: ${said})`);
	expect(h.messages.at(-1)).not.toContain("FAIL");
});

test("with heavy and a command cap, the start signal still arrives and the check keeps its exit code", scoped, async () => {
	await smallCaps(async () => {
		const heavy = await fakeHeavy(1);
		const h = await gateHost({ check: "cat /proc/self/cgroup; ls /proc/$$/fd; exit 7", checkTimeoutMinutes: 0.01 }, {}, heavy.path);
		await h.write("a.ts", "2\n");
		await h.taskDone();
		const report = h.messages.at(-1)!;
		expect(report).toContain("pibbi-cmd-");
		expect(report).toContain("exit 7");
		expect(report).not.toMatch(/^[349]$/m);
		expect(heavy.calls()).toBe("called\n");
	});
});

test("execGroup capped: where no scope can be made, the command runs as before, exactly once", async () => {
	const bin = await tempDir("vg-nocap-");
	const ran = join(bin, "ran");
	writeFileSync(join(bin, "systemd-run"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const r = await execGroup("bash", ["-c", `echo ran >>'${ran}'; echo out; echo err >&2; exit 4`], { timeout: 30_000, capped: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
	expect(r).toEqual({ code: 4, stdout: "out\n", stderr: "err\n", killed: false });
	expect(readFileSync(ran, "utf8")).toBe("ran\n");
});

for (const stop of ["timeout", "cancel"] as const) {
	test(`execGroup capped: ${stop} kills what left the process group too`, scoped, async () => {
		const pids = join(await tempDir("vg-capstop-"), "pids");
		await smallCaps(async () => {
			const cancel = new AbortController();
			if (stop === "cancel") setTimeout(() => cancel.abort(), 1000);
			const r = await execGroup("bash", ["-c", `setsid sleep 30 >/dev/null 2>&1 & echo $! >'${pids}'; wait`], { timeout: stop === "timeout" ? 1000 : 30_000, capped: true, signal: cancel.signal });
			expect(stop === "timeout" ? r.killed : r.aborted).toBe(true);
			await allDead(pids);
		});
	});
}
