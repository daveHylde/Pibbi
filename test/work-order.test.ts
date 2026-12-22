import assert from "node:assert/strict";
import { test } from "node:test";

import { type Issue, orderWork, type WorkInput } from "../scripts/work-order.ts";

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

const order = (issues: Issue[], over: Partial<WorkInput> = {}) => orderWork({ repo: REPO, priorityField: true, issues, marks: [], holds: [], pause: null, now: NOW, ...over });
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
	assert.deepEqual(result.order.map((i) => [i.number, i.priority]), [[20, "Urgent"], [10, "Urgent"], [30, "High"]]);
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
