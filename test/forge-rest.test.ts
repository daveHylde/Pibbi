import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { squashMessage, withoutSkips } from "../scripts/lib/squash-message.ts";
import { tmpDir } from "./sandbox.ts";

// What forge answers over REST on GitHub, and what it leaves to gh: every session shares GraphQL's hourly quota (#688).
const FORGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bin/forge");
const PR = {
	number: 12, title: "Thing", body: null, html_url: "https://github.com/o/r/pull/12", state: "open", merged_at: null, draft: false, changed_files: 3,
	labels: [{ id: 1, node_id: "L1", name: "bug", description: null, color: "fff" }],
	head: { ref: "feat", sha: "abc", repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } },
	auto_merge: { enabled_by: { login: "ann" }, merge_method: "squash" }, mergeable: null, mergeable_state: "behind",
};
const run = (id: number, name: string, conclusion: string | null, suite = 1) => ({ id, name, status: conclusion ? "completed" : "in_progress", conclusion, check_suite: { id: suite }, app: { slug: "github-actions" }, details_url: `https://x/${id}`, output: {}, started_at: "s", completed_at: "c" });

/** Runs forge in a GitHub checkout with a `gh` answering `api <path>` from `answers`; a list answers call by call, the last repeating. */
function forge(args: string[], answers: Record<string, unknown> = {}) {
	const dir = tmpDir("rest-");
	fs.writeFileSync(path.join(dir, "answers"), JSON.stringify(answers));
	fs.writeFileSync(
		path.join(dir, "gh"),
		`#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2), log = ${JSON.stringify(path.join(dir, "log"))};
const at = (args[1] ?? "").replace("repos/{owner}/{repo}", "").replace(/\\?.*/, "");
const before = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n").filter((l) => l.startsWith("api " + at + " ")).length : 0;
fs.appendFileSync(log, (args[0] === "api" ? ["api", at, ...args.slice(2), process.env.GH_REPO ?? ""] : args).join(" ") + "\\n");
if (args[0] !== "api") { console.log("gh itself"); process.exit(0); }
let a = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, "answers"))}, "utf8"))[at];
if (a?.each) a = a.each[Math.min(before, a.each.length - 1)];
if (a === undefined || a.fail) { console.error(a?.fail ?? "no answer: " + at); process.exit(1); }
console.log(JSON.stringify(a));
`,
		{ mode: 0o755 },
	);
	execFileSync("git", ["init", "-q", dir], { timeout: 60_000 });
	execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/o/r.git"], { timeout: 60_000 });
	const done = spawnSync(FORGE, args, { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8", timeout: 60_000 });
	const log = path.join(dir, "log");
	return { ...done, calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [] };
}
const checksOf = (...runs: unknown[]) => [{ check_runs: runs }];
const NONE = [{ statuses: [] }];

test("pr view answers in gh's words from one REST call", () => {
	const done = forge(["pr", "view", "12", "--json", "state,isDraft,mergeable,mergeStateStatus,headRefOid,labels,changedFiles,body,autoMergeRequest"], { "/pulls/12": PR });
	assert.equal(done.status, 0, done.stderr);
	assert.deepEqual(JSON.parse(done.stdout), {
		state: "OPEN", isDraft: false, mergeable: "UNKNOWN", mergeStateStatus: "BEHIND", headRefOid: "abc", changedFiles: 3, body: "",
		labels: [{ id: "L1", name: "bug", description: "", color: "fff" }],
		autoMergeRequest: { enabledBy: { login: "ann" }, mergeMethod: "SQUASH", commitHeadline: "", commitBody: "" },
	});
	assert.equal(done.calls.length, 1);
	const state = (pr: object) => forge(["pr", "view", "https://github.com/x/y/pull/12", "--json", "state,mergeable", "-q", "[.state,.mergeable]|join(\" \")"], { "/pulls/12": { ...PR, ...pr } });
	assert.equal(state({ state: "closed", merged_at: "t" }).stdout, "MERGED UNKNOWN\n");
	assert.equal(state({ state: "closed", mergeable: false }).stdout, "CLOSED CONFLICTING\n");
	assert.match(state({ mergeable: true }).calls[0], /x\/y$/);
});

test("issue view, repo view and pr list are read over REST", () => {
	assert.equal(forge(["issue", "view", "7", "-R", "x/y", "--json", "labels,state", "-q", ".labels[].name,.state"], { "/issues/7": { ...PR, number: 7 } }).stdout, "bug\nOPEN\n");
	assert.equal(forge(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { "": { full_name: "o/r" } }).stdout, "o/r\n");
	assert.equal(forge(["pr", "list", "--limit", "100", "--json", "number,headRefName", "-q", ".[]|[.number,.headRefName]|tostring"], { "/pulls": [PR] }).stdout, '[12,"feat"]\n');
});

test("what REST cannot answer goes to gh as it is", () => {
	for (const args of [
		["pr", "view", "12"],
		["pr", "view", "--json", "state"],
		["pr", "view", "feat", "--json", "state"],
		["pr", "view", "12", "--json", "state,closingIssuesReferences"],
		["pr", "list", "--json", "number,mergeStateStatus"],
		["pr", "list", "--search", "x", "--json", "number"],
		["pr", "list", "--state", "all", "--json", "number"],
		["pr", "checks", "12", "--required"],
		["pr", "checks", "12", "--json", "workflow"],
		["pr", "checks", "12", "--watch", "--json", "name"],
		["pr", "checks", "12", "--jq", ".[].name"],
		["pr", "update-branch", "12", "--rebase"],
		["issue", "view", "7", "--comments"],
	]) {
		const done = forge(args);
		assert.deepEqual([done.stdout, done.calls], ["gh itself\n", [args.join(" ")]], args.join(" "));
	}
});

test("a refused call says gh's words last and fails", () => {
	const done = forge(["pr", "view", "12", "--json", "state"], { "/pulls/12": { fail: "gh: API rate limit exceeded (HTTP 403)" } });
	assert.deepEqual([done.status, done.stdout, done.stderr], [1, "", "gh: API rate limit exceeded (HTTP 403)\n"]);
});

const look = (runs: unknown, more: Record<string, unknown> = {}, ...args: string[]) =>
	forge(["pr", "checks", "12", ...args], { "/pulls/12": PR, "/commits/abc/check-runs": runs, "/commits/abc/status": NONE, ...more });

test("pr checks exits as gh does", () => {
	assert.equal(look(checksOf(run(1, "a", "success"), run(2, "b", "skipped"))).status, 0);
	assert.equal(look(checksOf(run(1, "a", "success"), run(2, "b", "timed_out"))).status, 1);
	assert.equal(look(checksOf(run(1, "a", "success"), run(2, "b", null))).status, 8);
	const status = look(checksOf(run(1, "a", "success")), { "/commits/abc/status": [{ statuses: [{ context: "ext", state: "failure" }] }] });
	assert.equal(status.status, 1);
	assert.match(status.stdout, /^ext\tfail\t/m);
	const none = look(checksOf());
	assert.deepEqual([none.status, none.stderr], [1, "no checks reported on the 'feat' branch\n"]);
});

test("of two checks with one name the newest of a workflow and event counts", () => {
	const runs = checksOf(run(1, "a", "failure", 1), run(2, "a", "success", 2));
	// The second check's run is on the second page.
	const from = (event: string) => ({ "/actions/runs": [{ workflow_runs: [{ check_suite_id: 1, workflow_id: 5, event: "push" }] }, { workflow_runs: [{ check_suite_id: 2, workflow_id: 5, event }] }] });
	assert.equal(look(runs, from("push")).status, 0);
	assert.equal(look(runs, from("pull_request")).status, 1);
});

test("a watch asks once a look, and ends at the first failure or when all is settled", () => {
	const watch = ["--watch", "--fail-fast", "--interval", "0.01"];
	const running = checksOf(run(1, "a", null), run(2, "b", null));
	const green = look({ each: [running, running, checksOf(run(1, "a", "success"), run(2, "b", "success"))] }, {}, ...watch);
	assert.equal(green.status, 0, green.stderr);
	assert.equal(green.calls.length, 5, green.calls.join("\n")); // the PR, three looks, the statuses at the end
	assert.equal(look({ each: [running, checksOf(run(1, "a", "failure"), run(2, "b", null))] }, {}, ...watch).status, 1);
});

test("every list is read to its last page", () => {
	const pages = [...checksOf(run(1, "a", "success", 1)), ...checksOf(run(2, "a", "failure", 2))];
	const done = look(pages, { "/actions/runs": [{ workflow_runs: [] }] });
	assert.equal(done.status, 1, done.stderr);
	for (const at of ["/commits/abc/check-runs", "/actions/runs", "/commits/abc/status"])
		assert.match(done.calls.find((call) => call.startsWith(`api ${at} `)) ?? "", / --paginate --slurp\b/, at);
});

test("a watch goes on while a commit status is pending", () => {
	const status = (state: string) => [{ statuses: [{ context: "ext", state }] }];
	const done = look(checksOf(run(1, "a", "success")), { "/commits/abc/status": { each: [status("pending"), status("failure")] } }, "--watch", "--interval", "0.01");
	assert.equal(done.status, 1, done.stderr);
	assert.match(done.stdout, /^ext\tfail\t/m);
});

test("a cancelled check is no failure, and ends no fail-fast watch", () => {
	const alone = look(checksOf(run(1, "a", "cancelled")), {}, "--watch", "--fail-fast");
	assert.equal(alone.status, 0, alone.stderr);
	assert.match(alone.stdout, /^a\tcancel\t/m);
	const beside = (b: string | null) => checksOf(run(1, "a", "cancelled"), run(2, "b", b));
	const done = look({ each: [beside(null), beside("failure")] }, {}, "--watch", "--fail-fast", "--interval", "0.01");
	assert.equal(done.status, 1, done.stdout);
	assert.match(done.stdout, /^b\tfail\t/m);
});

test("an interval that is no positive number is refused", () => {
	for (const interval of ["x", "0"]) {
		const done = look(checksOf(run(1, "a", null)), {}, "--watch", "--interval", interval);
		assert.deepEqual([done.status, done.stderr], [1, `--interval ${interval}: not a positive number\n`]);
	}
});

test("pr update-branch levels a branch, and nothing to do is no failure", () => {
	const done = forge(["pr", "update-branch", "12"], { "/pulls/12/update-branch": {} });
	assert.deepEqual([done.status, done.calls.length], [0, 1]);
	assert.match(done.calls[0], /-X PUT/);
	const level = forge(["pr", "update-branch", "12"], { "/pulls/12/update-branch": { fail: "gh: There are no new commits on the base branch. (HTTP 422)" } });
	assert.deepEqual([level.status, level.stdout], [0, "PR branch already up-to-date\n"]);
	assert.equal(forge(["pr", "update-branch", "12"], { "/pulls/12/update-branch": { fail: "gh: merge conflict (HTTP 422)" } }).status, 1);
});

test("a squash message has nothing that skips CI, in any spelling, and no base merges", () => {
	const skips = ["[skip ci]", "[ci skip]", "[no ci]", "[skip actions]", "[actions skip]", "skip-checks: true", "[Skip CI]", "[skip [skip ci] ci]"];
	for (const skip of skips) assert.equal(withoutSkips(`a ${skip}`), "a", skip);
	const commit = (message: string, parents = 1) => ({ message, parents: Array(parents).fill({}) });
	assert.equal(
		squashMessage({ number: 3, title: "T [no ci]" }, [commit("one [skip ci]\n\nWhy.\n\nskip-checks: true"), commit("Merge main", 2), commit("two")]),
		"T (#3)\n\n* one\n\nWhy.\n\n* two",
	);
	assert.equal(squashMessage({ number: 3, title: "T" }, [commit("[skip ci]")]), "T (#3)\n\nPull request #3");
	const done = forge(["pr", "squash-message", "12"], { "/pulls/12": PR, "/pulls/12/commits": [[{ commit: { message: "one" }, parents: [{}] }]] });
	assert.equal(done.stdout, "Thing (#12)\n\n* one\n");
});
