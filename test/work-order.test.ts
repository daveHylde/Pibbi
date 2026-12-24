import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { addMark, dropMark, type Issue, main, orderWork, readMarks, type WorkInput } from "../scripts/work-order.ts";
import { tmpDir } from "./sandbox.ts";

const REPO = "o/r";
const NOW = new Date("2026-12-22T12:00:00Z");
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T08:00:00Z`;

/** An open issue of o/r, ready for an agent, opened on 1 December unless said otherwise. */
function issue(number: number, over: Partial<Issue> = {}): Issue {
	return { number, title: `issue ${number}`, labels: ["ready-for-agent"], createdAt: day(1), priority: null, parent: null, blockedBy: [], started: false, ...over };
}
/** The parent field of a ticket under the open, ready-for-agent spec `number`. */
const under = (number: number, over: Partial<NonNullable<Issue["parent"]>> = {}): Issue["parent"] => ({
	repo: REPO,
	number,
	open: true,
	labels: ["ready-for-agent"],
	priority: null,
	...over,
});
const by = (...numbers: number[]) => numbers.map((number) => ({ repo: REPO, number }));

const order = (issues: Issue[], over: Partial<WorkInput> = {}) => orderWork({ repo: REPO, priorityField: true, issues, marks: [], holds: [], pause: null, locks: [], now: NOW, ...over });
const inLine = (issues: Issue[], over: Partial<WorkInput> = {}) => order(issues, over).order.map((i) => i.number);

test("a Low ticket blocking an Urgent spec stands with the Urgent work, also through another ticket", () => {
	const issues = [
		issue(1, { priority: "High" }),
		issue(2, { priority: "Low" }),
		issue(3, { priority: "Low", blockedBy: by(2) }),
		issue(4, { priority: "Urgent", blockedBy: by(3) }),
	];
	const result = order(issues);
	assert.deepEqual(result.order.map((i) => [i.number, i.priority]), [[2, "Urgent"], [1, "High"]]);
	assert.match(result.order[0].reason, /^Urgent \(from #4\)/);
});

test("a blocker inside another spec lifts that whole spec and the blockers of its other tickets", () => {
	const issues = [
		issue(1, { priority: "Urgent", blockedBy: by(11) }),
		issue(10, { priority: "Low" }),
		issue(11, { parent: under(10) }),
		issue(12, { parent: under(10), blockedBy: by(20) }),
		issue(20, { priority: "Low" }),
		issue(30, { priority: "High" }),
	];
	const result = order(issues);
	assert.deepEqual(result.order.map((i) => [i.number, i.priority]), [[10, "Urgent"], [20, "Urgent"], [30, "High"]]);
});

test("a ticket gets the highest of its own, its parent's and its blocked work's Priority", () => {
	// Tickets under a parent that is no spec (not ready, not started), so each is listed itself.
	const umbrella = (priority: Issue["priority"]) => under(9, { labels: ["needs-triage"], priority });
	const issues = [
		issue(9, { labels: ["needs-triage"], priority: "High" }),
		issue(1, { priority: "Low", parent: umbrella("High") }),
		issue(2, { priority: "Urgent", parent: umbrella("High") }),
		issue(3, { priority: "Low", parent: umbrella("High") }),
		issue(4, { priority: "Urgent", blockedBy: by(3) }),
		// A closed parent still hands down its Priority.
		issue(5, { parent: under(99, { open: false, priority: "Medium" }) }),
	];
	const result = order(issues);
	assert.deepEqual(Object.fromEntries(result.order.map((i) => [i.number, i.priority])), { 1: "High", 2: "Urgent", 3: "Urgent", 5: "Medium" });
});

test("a ticket whose parent is a spec is not listed by itself; a parent that is no spec hides nothing", () => {
	const issues = [
		issue(10, { priority: "High" }),
		issue(11, { parent: under(10) }),
		issue(12, { parent: under(10), labels: ["ready-for-agent", "on-hold"] }),
		// Started, so still a spec without the label.
		issue(20, { labels: ["needs-info"], priority: "High", started: true }),
		issue(21, { parent: under(20, { labels: ["needs-info"] }), priority: "High" }),
		issue(30, { labels: ["needs-triage"] }),
		issue(31, { parent: under(30, { labels: ["needs-triage"] }), priority: "Low" }),
		// A ticket of another repo's spec belongs to that spec.
		issue(40, { parent: { repo: "o/other", number: 1, open: true, labels: ["ready-for-agent"], priority: "Urgent" } }),
	];
	const result = order(issues);
	assert.deepEqual(result.order.map((i) => i.number), [10, 31]);
	assert.deepEqual(result.waiting, []);
});

test("within a Priority: started before new, then what unblocks most, then oldest", () => {
	const issues = [
		issue(1, { priority: "High", createdAt: day(2) }),
		issue(2, { priority: "High", createdAt: day(1) }),
		issue(3, { priority: "High", createdAt: day(5) }),
		issue(4, { priority: "High", createdAt: day(9), started: true }),
		// #3 unblocks two, the second through the first; neither is ready for an agent.
		issue(5, { labels: [], blockedBy: by(3) }),
		issue(6, { labels: [], blockedBy: by(5) }),
	];
	const result = order(issues);
	assert.deepEqual(result.order.map((i) => i.number), [4, 3, 2, 1]);
	assert.equal(result.order[0].reason, "High · started · opened 13 days ago");
	assert.equal(result.order[1].reason, "High · unblocks 2 · opened 17 days ago");
});

test("a spec unblocks what its tickets unblock, not its own tickets", () => {
	const issues = [
		issue(10, { priority: "Low", createdAt: day(5) }),
		issue(11, { parent: under(10) }),
		issue(12, { parent: under(10), blockedBy: by(11) }),
		issue(13, { labels: [], blockedBy: by(12) }),
		issue(2, { priority: "Low", createdAt: day(1) }),
	];
	const result = order(issues);
	assert.deepEqual(result.order.map((i) => [i.number, i.unblocks]), [[10, 1], [2, 0]]);
});

test("labelled on-hold, blocked, held, paused or without a Priority: waiting, with the reason", () => {
	const issues = [
		issue(1, { priority: "Low", labels: ["ready-for-agent", "on-hold"] }),
		issue(2, { priority: "Low", blockedBy: [...by(9), { repo: "o/other", number: 3 }] }),
		issue(3),
		issue(4, { priority: "Low" }),
		issue(5, { priority: "Low" }),
		issue(6, { labels: ["needs-triage"] }),
		issue(9, { labels: ["ready-for-human"] }),
	];
	const holds = [{ issue: 4, why: "not before January" }];
	const result = order(issues, { holds });
	assert.deepEqual(result.order.map((i) => i.number), [5]);
	assert.deepEqual(Object.fromEntries(result.waiting.map((i) => [i.number, i.reason])), {
		1: "labelled on-hold",
		2: "blocked by #9, o/other#3",
		3: "no Priority",
		4: "held by the standing orders: not before January",
	});

	const paused = order(issues, { holds, pause: "moving house" });
	assert.deepEqual(paused.order, []);
	assert.equal(paused.waiting.find((i) => i.number === 5)?.reason, "paused: moving house");
	assert.equal(paused.waiting.find((i) => i.number === 3)?.reason, "paused: moving house; no Priority");
});

test("a repo without a Priority field needs no Priority", () => {
	const result = order([issue(2, { createdAt: day(3) }), issue(1, { createdAt: day(2) })], { priorityField: false });
	assert.deepEqual(result.order.map((i) => [i.number, i.priority, i.reason]), [
		[1, null, "opened 20 days ago"],
		[2, null, "opened 19 days ago"],
	]);
});

test("an item marked next stands first, the latest mark first, and never passes a blocker, hold or pause", () => {
	const issues = [
		issue(1, { priority: "Urgent" }),
		issue(2, { priority: "Low" }),
		issue(3, { priority: "Low" }),
		issue(4, { priority: "Low", blockedBy: by(1) }),
		issue(5, { priority: "Low", labels: ["ready-for-agent", "on-hold"] }),
		issue(6, { priority: "Low" }),
	];
	const mark = (n: number, hour: number, repo = REPO) => ({ repo, issue: n, at: `2026-12-22T0${hour}:00:00Z` });
	const marks = [mark(2, 1), mark(3, 2), mark(4, 3), mark(5, 4), mark(6, 5), mark(1, 6, "o/other")];
	const result = order(issues, { marks, holds: [{ issue: 6, why: "no" }] });
	assert.deepEqual(result.order.map((i) => i.number), [3, 2, 1]);
	assert.match(result.order[0].reason, /^next \(marked 2026-12-22T02:00:00Z\) · Low/);
	// The mark lifts nothing: #1 is Urgent by itself, and #4 stays waiting.
	assert.deepEqual(result.waiting.map((i) => i.number), [6, 5, 4]);
	assert.deepEqual(order(issues, { marks, pause: "x" }).order, []);
});

test("dependencies in a circle are named, their items wait, and the rest is ordered", () => {
	const issues = [
		issue(1, { priority: "Low", blockedBy: by(3) }),
		issue(2, { priority: "Urgent", blockedBy: by(1) }),
		issue(3, { priority: "Low", blockedBy: by(2) }),
		issue(4, { priority: "Low" }),
		issue(5, { priority: "Low", blockedBy: by(1) }),
	];
	const result = order(issues);
	assert.deepEqual(result.circles, [[1, 2, 3]]);
	assert.deepEqual(result.order.map((i) => i.number), [4]);
	assert.equal(result.waiting.find((i) => i.number === 1)?.reason, "blocked by #3; in a dependency circle: #1, #2, #3");
	assert.equal(result.waiting.find((i) => i.number === 5)?.reason, "blocked by #1");
});

test("a circle that closes through a spec and its own ticket is one too", () => {
	// Ticket 11 is built by spec 10, which waits for 20, which waits for 11.
	const issues = [issue(10, { priority: "Low", blockedBy: by(20) }), issue(11, { parent: under(10) }), issue(20, { priority: "Low", blockedBy: by(11) })];
	const result = order(issues);
	assert.deepEqual(result.circles, [[10, 11, 20]]);
	assert.deepEqual(result.order, []);
});

test("at the limit on unfinished specs only Urgent work and work that unblocks a started spec stays in line", () => {
	const issues = [
		issue(1, { priority: "Low", started: true, subIssues: 1, blockedBy: by(4) }),
		issue(2, { priority: "High" }),
		issue(3, { priority: "Urgent" }),
		issue(4, { priority: "Low" }),
		issue(10, { priority: "Low", started: true }),
		issue(11, { parent: under(10), blockedBy: by(5) }),
		issue(5, { priority: "Low" }),
		issue(6, { priority: "Medium", blockedBy: by(3) }),
	];
	const result = order(issues, { unfinished: { used: 20, limit: 20 }, marks: [{ repo: REPO, issue: 2, at: "2026-12-22T02:00:00Z" }] });
	// #1 and #10 are started; #4 unblocks #1, #5 a ticket of #10. Neither a mark nor being a lone ticket passes the limit.
	assert.deepEqual(result.order.map((i) => i.number), [3, 10, 4, 5]);
	assert.equal(result.waiting.find((i) => i.number === 2)?.reason, "limit on unfinished specs (20 of 20)");
	assert.equal(result.waiting.find((i) => i.number === 6)?.reason, "blocked by #3; limit on unfinished specs (20 of 20)");
	assert.ok(order(issues, { unfinished: { used: 19, limit: 20 } }).order.some((i) => i.number === 2), "under the limit");
	assert.ok(order(issues).order.some((i) => i.number === 2), "a count nobody knows holds nothing back");
});

test("each waiting item says whether an issue blocks it; the items in line do not", () => {
	const issues = [
		issue(1, { priority: "Low" }),
		issue(2, { priority: "Low", blockedBy: by(1), labels: ["ready-for-agent", "on-hold"] }),
		issue(3, { priority: "Low", blockedBy: [{ repo: "o/other", number: 9 }] }),
		issue(4, { priority: "Low", labels: ["ready-for-agent", "on-hold"] }),
		issue(5),
		// A ticket's blocker is its own wait, not the spec's.
		issue(6, { priority: "Low", labels: ["ready-for-agent", "on-hold"] }),
		issue(7, { parent: under(6), blockedBy: by(1) }),
	];
	const result = order(issues);
	assert.deepEqual(result.waiting.map((i) => [i.number, i.blocked]).sort((a, b) => Number(a[0]) - Number(b[0])), [[2, true], [3, true], [4, false], [5, false], [6, false]]);
	assert.ok(result.order.length > 0 && result.order.every((i) => !("blocked" in i)));
});

// The command: `gh` faked on PATH, answering in the shape GitHub does; marks and standing orders in a temp home.
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/work-order.ts");

const list = <T>(nodes: T[], totalCount = nodes.length) => ({ totalCount, nodes });
const labels = (...names: string[]) => list(names.map((name) => ({ name })));
const prio = (name?: string) => list(name ? [{}, { name, field: { name: "Priority" } }] : [{}]);
type Node = Record<string, unknown>;
const node = (number: number, over: Node = {}): Node => ({
	number,
	title: `issue ${number}`,
	createdAt: day(1),
	subIssuesSummary: { total: 0 },
	labels: labels("ready-for-agent"),
	issueFieldValues: prio("Low"),
	parent: null,
	blockedBy: list([]),
	projectItems: list([]),
	...over,
});
const blocker = (number: number, state = "OPEN") => ({ number, state, repository: { nameWithOwner: "O/R" } });
const issuePage = (nodes: Node[], hasNextPage = false, fields = [{}, { name: "Priority" }], projects: unknown = list([])) => ({
	data: { repository: { nameWithOwner: "O/R", issueFields: { nodes: fields }, projectsV2: projects, issues: { pageInfo: { hasNextPage, endCursor: "c" }, nodes } } },
});
/** A project linked to the repo, and an issue's item on one; all made up. */
const project = (id: string, closed = false, field = true) => ({ id, closed, fields: list([{}, { name: "Status" }, ...(field ? [{ name: "Priority" }] : [])]) });
const item = (id: string, priority?: string) => ({ project: { id }, fieldValueByName: priority ? { name: priority } : null });
const branch = (name: string, all: number, open: number) => ({ name, all: { totalCount: all }, open: { totalCount: open } });
const branchPage = (nodes: unknown[]) => ({ data: { repository: { refs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } });

function fake(issues: unknown, branches: unknown = [branchPage([])]) {
	const dir = tmpDir("work-order-");
	const bin = path.join(dir, "bin");
	const checkout = path.join(dir, "checkout");
	const agent = path.join(dir, "agent");
	for (const d of [bin, checkout, path.join(agent, "herr-nilsson")]) fs.mkdirSync(d, { recursive: true });
	spawnSync("git", ["init", "-q"], { cwd: checkout });
	spawnSync("git", ["remote", "add", "origin", "git@github.com:O/R.git"], { cwd: checkout });
	fs.writeFileSync(path.join(dir, "issues.json"), JSON.stringify(issues));
	fs.writeFileSync(path.join(dir, "branches.json"), JSON.stringify(branches));
	fs.writeFileSync(
		path.join(bin, "gh"),
		`#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${dir}/gh.log"
case "$*" in *'){field(name:'*|*' field(name:'*) echo "gh: Could not resolve to a Unions::ProjectV2FieldConfiguration with the name Priority" >&2; exit 1 ;; esac
[ -f "${dir}/fail" ] && { echo "gh: HTTP 502" >&2; cat "${dir}/issues.json"; exit 1; }
case "$*" in "pr list "*) echo '[]' ;; "issue view "*) echo '{"state":"OPEN"}' ;; *"refs("*) cat "${dir}/branches.json" ;; *) cat "${dir}/issues.json" ;; esac
`,
		{ mode: 0o755 },
	);
	const state = path.join(dir, "state");
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, XDG_CONFIG_HOME: path.join(dir, "config"), PI_CODING_AGENT_DIR: agent };
	const run = (...args: string[]) => {
		const r = spawnSync("node", ["--experimental-strip-types", SCRIPT, ...args], { cwd: checkout, env, encoding: "utf8" });
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const orders = (text: string) => fs.writeFileSync(path.join(agent, "herr-nilsson", "O_R.orders.md"), text);
	return { dir, state, checkout, env, run, orders };
}

test("the command reads GitHub and prints the order with each reason, also with --json", () => {
	const { dir, run, orders } = fake(
		[
			issuePage(
				[
					node(1, { issueFieldValues: prio("High") }),
					node(2),
					node(3, { issueFieldValues: prio("Urgent"), blockedBy: list([blocker(2), blocker(8, "CLOSED")]) }),
				],
				true,
			),
			issuePage([
				node(4, { issueFieldValues: prio(), parent: { number: 5, state: "OPEN", repository: { nameWithOwner: "O/R" }, labels: labels(), issueFieldValues: prio() } }),
				node(5, { labels: labels("needs-info"), issueFieldValues: prio("Medium") }),
				node(6, { labels: labels("ready-for-agent", "on-hold") }),
				node(7, { createdAt: day(2) }),
				node(9, { createdAt: day(3) }),
			]),
		],
		// #5 is started through its open PR's branch, so #4 is its ticket; #7's branch has no PR yet; #9's PR was merged.
		[branchPage([branch("spec/5-five", 2, 1), branch("spec/7-seven", 0, 0), branch("spec/9-nine", 1, 0), branch("spec/notes", 0, 0)])],
	);
	orders("- rule: x\n- hold-spec: #1 waits for David\n");
	const json = run("--json");
	assert.equal(json.code, 0, json.err);
	const result = JSON.parse(json.out);
	assert.equal(result.repo, "O/R");
	assert.deepEqual(result.order.map((i: { number: number }) => i.number), [2, 7, 9]);
	assert.deepEqual(result.waiting.map((i: { number: number; reason: string; blocked: boolean }) => [i.number, i.reason, i.blocked]), [
		[3, "blocked by #2", true],
		[1, "held by the standing orders: waits for David", false],
		[6, "labelled on-hold", false],
	]);
	const text = run("order", "--repo", "O/R");
	assert.equal(text.code, 0, text.err);
	assert.match(text.out, /^Order of O\/R\n 1\. #2 issue 2 — Urgent \(from #3\) · unblocks 1 · opened /);
	assert.match(text.out, /\nWaiting\n {2}#3 issue 3 — blocked by #2\n/);
	const log = fs.readFileSync(path.join(dir, "gh.log"), "utf8");
	assert.match(log, /--paginate --slurp/);
	assert.doesNotMatch(log, /mutation/);
});

test("a repo without the field needs none, a pause line holds all, and circles are printed", () => {
	const nodes = [node(1, { issueFieldValues: prio(), blockedBy: list([blocker(2)]) }), node(2, { issueFieldValues: prio(), blockedBy: list([blocker(1)]) }), node(3, { issueFieldValues: prio() })];
	const { run, orders } = fake([issuePage(nodes, false, [])]);
	const free = run();
	assert.equal(free.code, 0, free.err);
	assert.match(free.out, / 1\. #3 /);
	assert.match(free.out, /\nDependency circles\n {2}#1, #2\n/);
	orders("- pause: moving\n");
	assert.match(run().out, /#3 issue 3 — paused: moving\n/);
});

test("a read from GitHub that fails or is partial exits non-zero and prints no order", () => {
	const whole = [issuePage([node(1)])];
	const failed = fake(whole);
	fs.writeFileSync(path.join(failed.dir, "fail"), "");
	const cases: [string, ReturnType<typeof fake>, RegExp][] = [
		["gh fails", failed, /HTTP 502/],
		["errors beside data", fake([{ ...issuePage([node(1)]), errors: [{ message: "timed out" }] }]), /timed out/],
		["a page missing", fake([issuePage([node(1)], true)]), /partial/],
		["a list cut short", fake([issuePage([node(1, { blockedBy: list([], 60) })])]), /partial/],
		["no data", fake([{ data: { repository: null } }]), /could not read/],
		["not JSON", fake("x"), /could not read/],
		["branches unread", fake(whole, [{ data: {} }]), /could not read/],
	];
	for (const [name, f, message] of cases) {
		const r = f.run("--json");
		assert.equal(r.code, 1, name);
		assert.equal(r.out, "", name);
		assert.match(r.err, message, name);
	}
	// Standing orders that are there but cannot be read might hold a pause.
	const unreadable = fake(whole);
	fs.mkdirSync(path.join(unreadable.dir, "agent", "herr-nilsson", "O_R.orders.md"));
	assert.equal(unreadable.run().code, 1);
});

test("Priority comes from the issue field, else from the item on the lowest-numbered open linked project", () => {
	const field = [{ name: "Priority" }];
	const linked = list([project("closed", true), project("board"), project("later")]);
	const read = (fields: { name: string }[], projects: unknown, nodes: Node[]) => {
		const r = fake([issuePage(nodes, false, fields, projects)]).run("--json");
		assert.equal(r.code, 0, r.err);
		const { order, waiting } = JSON.parse(r.out);
		return Object.fromEntries([...order, ...waiting].map((i: { number: number; priority: string | null; reason: string }) => [i.number, /no Priority/.test(i.reason) ? "none" : i.priority]));
	};
	const onBoard = (number: number, over: Node = {}) =>
		node(number, { issueFieldValues: prio(), projectItems: list([item("closed", "Urgent"), item("later", "Urgent"), item("elsewhere", "Urgent"), item("board", "High")]), ...over });

	assert.deepEqual(read(field, list([project("board", false, false)]), [node(1), node(2, { issueFieldValues: prio() })]), { 1: "Low", 2: "none" }, "only the issue field");
	const parent = { number: 9, state: "CLOSED", repository: { nameWithOwner: "O/R" }, labels: labels(), issueFieldValues: prio(), projectItems: list([item("board", "Urgent")]) };
	assert.deepEqual(
		read([], linked, [
			onBoard(1),
			node(2, { issueFieldValues: prio(), projectItems: list([item("closed", "Urgent"), item("later", "Urgent")]) }),
			node(3, { issueFieldValues: prio(), projectItems: list([item("board")]) }),
			node(4, { issueFieldValues: prio(), parent }),
			node(5, { issueFieldValues: prio(), blockedBy: list([blocker(6)]) }),
			onBoard(6, { projectItems: list([]) }),
			onBoard(5 + 2, { blockedBy: list([blocker(6)]) }),
		]),
		{ 1: "High", 2: "none", 3: "none", 4: "Urgent", 5: "none", 6: "High", 7: "High" },
		"only the project field",
	);
	assert.deepEqual(read(field, linked, [onBoard(1, { issueFieldValues: prio("Medium") }), onBoard(2)]), { 1: "Medium", 2: "High" }, "both: the issue field wins");
	for (const projects of [list([]), list([project("board", false, false), project("later")]), list([project("closed", true)])]) {
		assert.deepEqual(read([], projects, [node(1, { issueFieldValues: prio() })]), { 1: null }, "no field: none needed");
	}
});

test("a project that cannot be read is a failed read, never no Priority", () => {
	const page = (projects: unknown, over: Node = {}) => issuePage([node(1, { issueFieldValues: prio(), ...over })], false, [], projects);
	const linked = list([project("board")]);
	const cases: [string, unknown, RegExp][] = [
		["no scope", { ...page(linked), errors: [{ message: "your token has not been granted the required scopes: read:project" }] }, /read:project/],
		["a hidden linked project", page(list([], 1)), /partial/],
		["a null linked project", page(list([null])), /project/],
		["a hidden item", page(linked, { projectItems: list([], 1) }), /partial/],
		["a null item", page(linked, { projectItems: list([null]) }), /project/],
		["a hidden project of an item", page(linked, { projectItems: list([{ project: null, fieldValueByName: null }]) }), /project/],
		["no project answer", page(null), /could not read|project/],
	];
	for (const [name, answer, message] of cases) {
		const r = fake([answer]).run("--json");
		assert.equal(r.code, 1, name);
		assert.equal(r.out, "", name);
		assert.match(r.err, message, name);
	}
});

test("a mark waits for whoever holds the marks' lock, and marks made at once are all kept", async () => {
	const { state, checkout, env } = fake([issuePage([])]);
	const file = path.join(state, "pibbi", "next.json");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const start = (...args: string[]) => {
		const child = spawn("node", ["--experimental-strip-types", SCRIPT, ...args], { cwd: checkout, env, stdio: "ignore" });
		return new Promise<number | null>((done) => child.on("exit", done));
	};
	const lock = fs.openSync(`${file}.lock`, "a");
	assert.equal(spawnSync("flock", ["3"], { stdio: ["ignore", "ignore", "inherit", lock] }).status, 0);
	const waiting = [start("next", "1"), start("unnext", "99")];
	await new Promise((done) => setTimeout(done, 700));
	assert.equal(fs.existsSync(file), false);
	fs.closeSync(lock);
	assert.deepEqual(await Promise.all(waiting), [0, 0]);
	const numbers = [2, 3, 4, 5, 6, 7, 8, 9];
	assert.deepEqual(await Promise.all(numbers.map((n) => start("next", String(n)))), numbers.map(() => 0));
	assert.deepEqual(readMarks(file).map((m) => m.issue).sort(), [1, ...numbers]);
});

test("slots.ts hands order, next and unnext to the command, and says so in its usage", () => {
	const { state, checkout, env } = fake([issuePage([node(1)])]);
	const slots = (...args: string[]) => spawnSync("node", ["--experimental-strip-types", path.join(path.dirname(SCRIPT), "slots.ts"), ...args], { cwd: checkout, env, encoding: "utf8" });
	assert.equal(slots("next", "1").status, 0);
	assert.equal(readMarks(path.join(state, "pibbi", "next.json")).length, 1);
	assert.match(slots("order", "--repo", "O/R").stdout, /^Order of O\/R\n 1\. #1 issue 1 — next /);
	assert.equal(JSON.parse(slots("order", "--json").stdout).order.length, 1);
	assert.match(slots("unnext", "1").stdout, /no longer next/);
	assert.match(slots("bogus").stderr, /order \[--json\] \[--cached\] \| next\|unnext <issue>/);
});

test("next and unnext store marks in the per-user file, and the order follows them", () => {
	const { state, run } = fake([issuePage([node(1), node(2, { createdAt: day(2) })])]);
	const file = path.join(state, "pibbi", "next.json");
	assert.equal(run("next", "#2").code, 0);
	assert.deepEqual(readMarks(file).map((m) => [m.repo, m.issue]), [["O/R", 2]]);
	assert.match(run().out, / 1\. #2 .*next \(marked /);
	assert.equal(run("unnext", "2", "--repo", "o/r").code, 0);
	assert.deepEqual(readMarks(file), []);
	assert.match(run("unnext", "2").out, /was not marked/);
	for (const args of [["next"], ["next", "x"], ["order", "1"], ["bogus"], ["--repo"], ["--repo", "nope"]]) assert.equal(run(...args).code, 2, args.join(" "));
	fs.writeFileSync(file, "{}");
	assert.equal(run().code, 1);
});

test("a mark is replaced by a later one, and dropped alone", () => {
	const file = path.join(tmpDir("marks-"), "next.json");
	addMark(file, "o/r", 1, new Date("2026-12-22T01:00:00Z"));
	addMark(file, "o/r", 2, new Date("2026-12-22T02:00:00Z"));
	addMark(file, "O/R", 1, new Date("2026-12-22T03:00:00Z"));
	assert.deepEqual(readMarks(file).map((m) => [m.issue, m.at]), [[2, "2026-12-22T02:00:00.000Z"], [1, "2026-12-22T03:00:00.000Z"]]);
	assert.equal(dropMark(file, "o/r", 2), true);
	assert.equal(dropMark(file, "o/r", 2), false);
	assert.deepEqual(readMarks(file).map((m) => m.issue), [1]);
	assert.equal(main(["bogus"]), 2);
});

const held = (lock: string, spec: number, repo = REPO) => ({ lock, repo, spec, since: day(20) });
const db = ["ready-for-agent", "lock:db"];

test("an item whose own lock another spec holds waits, naming both, and a next mark does not pass it", () => {
	const issues = [issue(1, { priority: "Urgent", labels: db }), issue(2, { priority: "Low", labels: db }), issue(3, { priority: "Low" })];
	const marks = [{ repo: REPO, issue: 1, at: day(21) }];
	const result = order(issues, { marks, locks: [held("db", 2)] });
	assert.deepEqual(result.order.map((i) => i.number), [2, 3]);
	assert.deepEqual(result.waiting.map((i) => [i.number, i.reason]), [[1, "lock db is held by o/r#2"]]);
	assert.deepEqual(order(issues, { locks: [held("db", 2, "o/other")] }).waiting.map((i) => i.number), [1, 2]);
});

test("a lock on only some tickets does not hold a spec back: only when all its unblocked tickets need taken locks", () => {
	const spec = (n: number, second: Partial<Issue>) => [issue(n, { priority: "Low" }), issue(n + 1, { parent: under(n), labels: db }), issue(n + 2, { parent: under(n), ...second })];
	const issues = [
		...spec(10, {}),
		...spec(20, { labels: db }),
		// The one ticket without a lock is blocked.
		...spec(30, { blockedBy: by(31) }),
		// A lock on the spec itself.
		issue(40, { priority: "Low", labels: db }),
		issue(41, { parent: under(40) }),
		// #53 needs no lock of db, but the spec takes mail and db at once.
		issue(50, { priority: "Low" }),
		issue(51, { parent: under(50), labels: ["lock:mail"] }),
		issue(52, { parent: under(50), labels: db, blockedBy: by(51) }),
	];
	const result = order(issues, { locks: [held("db", 9)] });
	assert.deepEqual(result.order.map((i) => i.number), [10]);
	assert.deepEqual(result.waiting.map((i) => [i.number, i.reason]), [20, 30, 40, 50].map((n) => [n, "lock db is held by o/r#9"]));
	// The holder's own tickets are not held back.
	assert.deepEqual(order(spec(10, { labels: db }), { locks: [held("db", 10)] }).order.map((i) => i.number), [10]);
});

test("the command counts a started spec until its PR is merged or closed, and holds new specs at the limit", () => {
	const prio = () => list([{ name: "Low", field: { name: "Priority" } }]);
	const nodes = [1, 2, 3, 4].map((n) => node(n, { issueFieldValues: prio(), subIssuesSummary: { total: 1 } }));
	// #1 has an open PR, #2 a merged or closed one, #3 only its branch.
	const { dir, state, env, run } = fake([issuePage(nodes)], [branchPage([branch("spec/1-a", 1, 1), branch("spec/2-b", 1, 0), branch("spec/3-c", 0, 0)])]);
	fs.mkdirSync(path.join(dir, "config"));
	const machine = path.join(dir, "machine.json");
	fs.writeFileSync(machine, JSON.stringify({ spec: 1, agent: 1, heavy: 1, unfinishedSpecs: 2 }));
	Object.assign(env, { SLOTS_MACHINE_FILE: machine });
	const result = JSON.parse(run("--json").out);
	assert.deepEqual(result.order.map((i: { number: number }) => i.number), [1, 3]);
	assert.equal(result.waiting.find((i: { number: number }) => i.number === 4).reason, "limit on unfinished specs (2 of 2)");
	assert.equal(JSON.parse(fs.readFileSync(path.join(state, "slots", "order", "o_r.json"), "utf8")).work.repo.toLowerCase(), "o/r", "the read is kept for status");
});

test("a read that cannot be kept still prints the order", () => {
	const { state, run } = fake([issuePage([node(1, { issueFieldValues: list([{ name: "Low", field: { name: "Priority" } }]) })])]);
	fs.mkdirSync(path.join(state, "slots"), { recursive: true });
	fs.writeFileSync(path.join(state, "slots", "order"), "a file where the folder belongs");
	const r = run("--json");
	assert.equal(r.code, 0);
	assert.deepEqual(JSON.parse(r.out).order.map((i: { number: number }) => i.number), [1]);
	assert.match(r.err, /the work is not cached/);
});

test("a mark ends when the item starts: no effect on the order, and order removes it", () => {
	const started = order([issue(1, { priority: "Urgent" }), issue(2, { priority: "Low", started: true })], { marks: [{ repo: REPO, issue: 2, at: day(20) }] });
	assert.deepEqual(started.order.map((i) => [i.number, i.next]), [[1, null], [2, null]]);
	assert.doesNotMatch(started.order[1].reason, /next/);

	const { state, run } = fake([issuePage([node(1), node(2), node(3)])], [branchPage([branch("spec/2-two", 0, 0)])]);
	const file = path.join(state, "pibbi", "next.json");
	const marked = () => readMarks(file).map((m) => `${m.repo}#${m.issue}`);
	// #9 is not among the issues read, so its state is unknown; o/other#2 is another repo's.
	for (const [repo, n] of [["o/r", 2], ["o/r", 3], ["o/r", 9], ["o/other", 2]] as const) addMark(file, repo, n, new Date(day(20)));

	// A write that fails leaves the order printed.
	fs.mkdirSync(`${file}.new`);
	const failed = run();
	assert.equal(failed.code, 0);
	assert.match(failed.out, /Order of O\/R/);
	assert.match(failed.err, /work-order: started marks not removed: /);
	assert.equal(marked().length, 4);

	fs.rmdirSync(`${file}.new`);
	assert.equal(run().code, 0);
	assert.deepEqual(marked(), ["o/r#3", "o/r#9", "o/other#2"]);
});

test("next refuses an item that has started", () => {
	const { state, run } = fake([issuePage([node(2)])], [branchPage([branch("spec/2-two", 0, 0)])]);
	const r = run("next", "2");
	assert.equal(r.code, 1);
	assert.match(r.err, /work-order: #2 of O\/R has started: a next mark ends when work starts/);
	assert.deepEqual(readMarks(path.join(state, "pibbi", "next.json")), []);
});

/** The fake's `gh` calls so far, and the stored work of o/r with its age set in milliseconds. */
function reads({ dir, state }: { dir: string; state: string }) {
	const log = path.join(dir, "gh.log");
	const file = path.join(state, "slots", "order", "o_r.json");
	const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").match(/^api graphql/gm)!.length : 0);
	const age = (ms: number) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), at: Date.now() - ms }));
	return { file, calls, age };
}
const SIX_MINUTES = 6 * 60_000;

test("order --cached answers from work stored under 6 minutes ago without calling gh, else reads once and stores it", async () => {
	const gh = fake([issuePage([node(1), node(2)])]);
	const { calls, age, file } = reads(gh);
	const load = () => {
		const r = gh.run("order", "--json", "--cached", "--repo", "o/r");
		assert.equal(r.code, 0, r.err);
		return JSON.parse(r.out);
	};
	assert.equal(gh.run("--json").code, 0);
	const one = calls();
	assert.equal(one, 2, "a read is the issues and the branches");

	age(SIX_MINUTES - 30_000);
	for (let i = 0; i < 3; i++) assert.deepEqual(load().order.map((i: { number: number }) => i.number), [1, 2]);
	assert.equal(calls(), one, "three loads, no read");

	age(SIX_MINUTES + 1000);
	load();
	load();
	assert.equal(calls(), 2 * one, "one read, then what it stored");

	fs.rmSync(file);
	load();
	assert.equal(calls(), 3 * one, "none stored");
	fs.writeFileSync(file, "{");
	load();
	assert.equal(calls(), 4 * one, "an unreadable one");

	// Old enough that the count of unfinished specs would read it again too, had this read not stored it first.
	age(2 * 3_600_000);
	load();
	await new Promise((done) => setTimeout(done, 1500));
	assert.equal(calls(), 5 * one, "no read in the background beside it");
	assert.ok(!fs.existsSync(`${file}.try`));
});

test("order --cached reads marks, holds and the pause fresh, and drops no mark from what it stored", () => {
	const gh = fake([issuePage([node(1), node(2), node(3)])], [branchPage([branch("spec/3-three", 0, 0)])]);
	const { calls } = reads(gh);
	const marks = path.join(gh.state, "pibbi", "next.json");
	const load = () => JSON.parse(gh.run("--json", "--cached").out);
	assert.equal(gh.run("--json").code, 0);

	assert.equal(gh.run("next", "2").code, 0);
	const after = calls();
	assert.equal(load().order[0].number, 2);
	assert.ok(load().order[0].next);

	// #3 had started in what is stored; that may be outdated, and `next` asks GitHub itself.
	addMark(marks, "o/r", 3, new Date(day(20)));
	assert.equal(load().order.find((i: { number: number }) => i.number === 3).next, null);
	assert.deepEqual(readMarks(marks).map((m) => m.issue), [2, 3]);

	gh.orders("- pause: out of quota\n- hold-spec: #1 David's\n");
	assert.equal(load().waiting.find((i: { number: number }) => i.number === 1).reason, "paused: out of quota; held by the standing orders: David's");
	assert.equal(calls(), after, "none of this calls gh");

	gh.orders("");
	assert.equal(gh.run("--json").code, 0);
	assert.deepEqual(readMarks(marks).map((m) => m.issue), [2], "a fresh read drops it");
});

test("--cached is for order only", () => {
	const { run } = fake([issuePage([node(1)])]);
	for (const args of [["next", "1"], ["unnext", "1"], ["pause"]]) {
		const r = run(...args, "--cached");
		assert.equal(r.code, 2, args.join(" "));
		assert.match(r.err, /usage/);
	}
	assert.equal(run("--cached").code, 0, "without --json too");
});

test("order --cached reads the locks fresh over what it stored", () => {
	const gh = fake([issuePage([node(1, { labels: labels("ready-for-agent", "lock:db") }), node(2)])]);
	const { calls } = reads(gh);
	assert.equal(gh.run("--json").code, 0);
	const after = calls();

	fs.writeFileSync(path.join(gh.state, "slots", "locks.json"), JSON.stringify({ holds: [held("db", 9)], waiting: [] }));
	const r = gh.run("order", "--json", "--cached");
	assert.equal(r.code, 0, r.err);
	const result = JSON.parse(r.out);
	assert.deepEqual(result.order.map((i: { number: number }) => i.number), [2]);
	assert.deepEqual(result.waiting.map((i: { number: number; reason: string }) => [i.number, i.reason]), [[1, "lock db is held by o/r#9"]]);
	assert.equal(calls(), after, "no read of the order");
	assert.match(fs.readFileSync(path.join(gh.dir, "gh.log"), "utf8"), /^pr list /m, "whether the lock is released is asked");
});

test("order --cached does not take work stored at a time in the future as fresh", () => {
	const gh = fake([issuePage([node(1)])]);
	const { calls, age } = reads(gh);
	assert.equal(gh.run("--json").code, 0);
	const one = calls();

	age(-60_000); // the clock was set back
	assert.equal(gh.run("--json", "--cached").code, 0);
	assert.equal(calls(), 2 * one);
});

test("order --cached finds what it stored under the name asked for, though GitHub answers another", () => {
	const page = issuePage([node(1)]);
	page.data.repository.nameWithOwner = "O/New"; // the repo was renamed
	const gh = fake([page]);
	const { calls } = reads(gh);
	// The count of unfinished specs would read the new name in the background: it is left as just begun.
	fs.mkdirSync(path.join(gh.state, "slots", "order"), { recursive: true });
	fs.writeFileSync(path.join(gh.state, "slots", "order", "o_new.json.try"), "");

	for (let i = 0; i < 2; i++) {
		const r = gh.run("order", "--json", "--cached", "--repo", "o/r");
		assert.equal(r.code, 0, r.err);
	}
	assert.equal(calls(), 2, "one read: the issues and the branches");
});

test("the command marks who David approved, read fresh also with --cached; a record it cannot read approves nobody and says so (#686)", () => {
	const { run, state } = fake([issuePage([node(1, { issueFieldValues: prio("High") }), node(2, { issueFieldValues: prio("Low") })])]);
	const record = path.join(state, "herr-nilsson", "dispatch", "o_r.approvals.json");
	const approved = () => {
		const r = run("--json", "--cached");
		assert.equal(r.code, 0, r.err);
		const { order, approvals } = JSON.parse(r.out);
		return { approved: order.map((i: { approved: boolean }) => i.approved), approvals };
	};
	assert.deepEqual(approved(), { approved: [false, false], approvals: undefined });
	fs.mkdirSync(path.dirname(record), { recursive: true });
	fs.writeFileSync(record, JSON.stringify({ version: 1, repo: "O/R", entries: [{ issue: 2, approved: day(20), how: "x" }, { issue: 1, approved: day(20), how: "x", ended: day(21), end: "withdrawn" }] }));
	assert.deepEqual(approved(), { approved: [false, true], approvals: undefined });
	assert.match(run().out, / 2\. #2 [^\n]*ago · approved$/m);
	assert.doesNotMatch(run().out, /#1 [^\n]*approved/);
	fs.writeFileSync(record, "{");
	const broken = approved();
	assert.deepEqual(broken.approved, [false, false]);
	assert.match(broken.approvals, /is not an approval record/);
	assert.match(run().out, /is not an approval record/);
});

test("holds prints the hold-spec lines of the standing orders without reading GitHub (#686)", () => {
	const { run, orders, dir } = fake([]);
	assert.deepEqual(JSON.parse(run("holds").out), []);
	orders("- hold-spec: #4 waits\n- pause: x\n* hold-spec: 7\n");
	assert.deepEqual(JSON.parse(run("holds", "--repo", "O/R").out), [{ issue: 4, why: "waits" }, { issue: 7, why: "" }]);
	assert.ok(!fs.existsSync(path.join(dir, "gh.log")));
});
