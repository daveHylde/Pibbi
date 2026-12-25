// The automatic retro's script: what a shipped change did.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { mergedPr, BROKEN, type Box, DAY, DUE, SHIPPED, accepted, box, comments, issueIs, last, later, log, posts, ship, suggestion, twice, week } from "./retro-box.ts";

test("seven days after its PR merged, a change is compared per tool call and the result is one comment on its issue", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 4, 2000);
	b.at(DUE - 1);
	assert.equal(b.measure().code, 0);
	assert.equal(posts(b), 0, "not before the seven days are up");
	b.at(DUE);
	const r = b.measure();
	assert.equal(r.code, 0, r.err);
	assert.match(b.gh(), /issue comment 430 -R o\/x --body-file -/);
	assert.match(comments(b), /helped/);
	assert.match(comments(b), /https:\/\/github\.com\/o\/x\/pull\/440/);
	assert.match(comments(b), /\| Times seen \| 4 \| 4 \|\n\| Tool calls \| 1000 \| 2000 \|\n\| Per 1000 calls \| 4\.0 \| 2\.0 \|/);
	assert.equal(last(b).outcome, "helped");
	assert.equal(b.read().suggestion, undefined);
	b.at(DUE + 2 * DAY);
	b.measure();
	assert.equal(posts(b), 1, "once");
	assert.equal(b.calls().length, 2, "no model measures");
});

test("a quiet week is no improvement: fewer failures at the same rate did not help", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 4000);
	week(b, SHIPPED + 60, 1, 1000);
	b.at(DUE);
	b.measure();
	assert.equal(last(b).outcome, "did not help");
});

test("a change that did not help becomes a suggestion to undo or rework it, on the same card, and never one about itself", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 5, 1000);
	b.at(DUE);
	b.measure();
	assert.match(comments(b), /did not help/);
	assert.equal(b.check(), "card", "it takes the card, and no run starts on the same friction");
	const s = b.read().suggestion;
	assert.equal(s.title, "Undo or rework: Say that a branch lock is stale");
	assert.equal(s.repo, "o/x");
	assert.match(s.body, /^\*\*Kind:\*\* doc\n\*\*Seen:\*\* 5\n/);
	assert.match(s.body, /#430[\s\S]*pull\/440/);
	for (const part of ["## Cause", "## Fix", "## Risk", "## Number it should improve", "Loosens a safety check:", "Adds running cost:", "## Evidence"]) assert.ok(s.body.includes(part), part);
	assert.equal(b.answer("yes").code, 0);
	// The undo ships too and does not help either: recorded, but no third suggestion.
	ship(b, 24 * DAY);
	week(b, 23 * DAY, 3, 1000);
	week(b, 25 * DAY, 9, 1000);
	fs.rmSync(path.join(b.T, "comments")); // the undo has its own issue
	b.at(31 * DAY);
	b.measure();
	assert.equal(posts(b), 2);
	assert.equal(last(b).outcome, "did not help");
	assert.equal(b.read().suggestion, undefined);
	assert.deepEqual(b.read().changes, []);
});

test("a no to the undo is remembered", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 5, 1000);
	b.at(DUE);
	b.measure();
	assert.equal(b.answer("no").code, 0);
	b.at(DUE + 2 * DAY);
	b.measure();
	assert.notEqual(b.check(), "card");
	assert.equal(last(b).outcome, "refused");
	assert.equal(posts(b), 1);
});

test("the undo waits while another suggestion has the card, and while its repo's Priority field cannot be read", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 5, 1000);
	const second = { detail: "gh pr view", error: "error: no pull requests found Command exited with code 1", at: DUE - 61 };
	b.record(second, second);
	b.at(DUE - 60);
	b.reply(suggestion({ title: "Another one" }), { agree: true });
	b.retro();
	b.at(DUE);
	b.measure();
	assert.equal(posts(b), 1, "the result is not held back");
	assert.equal(b.read().suggestion.title, "Another one");
	b.answer("no");
	fs.writeFileSync(path.join(b.T, "fields-fail"), "");
	const failed = b.measure();
	assert.equal(failed.code, 1);
	assert.match(failed.err, /no fields/);
	assert.equal(b.read().suggestion, undefined);
	fs.rmSync(path.join(b.T, "fields-fail"));
	assert.equal(b.measure().code, 0, "not asked again at once");
	assert.equal(b.read().suggestion, undefined);
	b.at(DUE + DAY);
	b.measure();
	assert.match(b.read().suggestion.title, /^Undo or rework/);
	assert.equal(posts(b), 1);
});

test("too little data is said so, never success, and is final", () => {
	const cases: [string, (b: Box) => void, number, RegExp][] = [
		["little work after", (b) => (week(b, SHIPPED - 60, 4, 1000), week(b, SHIPPED + 60, 0, 999)), SHIPPED, /fewer than 1000 tool calls/],
		["little work before", (b) => (week(b, SHIPPED - 60, 4, 999), week(b, SHIPPED + 60, 0, 1000)), SHIPPED, /fewer than 1000 tool calls/],
		["no friction before", (b) => (week(b, SHIPPED - 60, 1, 1000), week(b, SHIPPED + 60, 0, 1000)), SHIPPED, /fewer than twice/],
		["statistics too young", (b) => (week(b, 5 * DAY, 4, 1000), week(b, 7 * DAY, 0, 1000)), 6 * DAY, /do not reach back/],
		["no statistics", (b) => fs.rmSync(path.join(b.T, "agent", "pibbi-stats.jsonl")), SHIPPED, /do not reach back/],
	];
	for (const [name, fill, at, why] of cases) {
		const b = accepted();
		ship(b, at);
		fill(b);
		b.at(at + 7 * DAY);
		assert.equal(b.measure().code, 0, name);
		assert.match(comments(b), /too little data/, name);
		assert.match(comments(b), why, name);
		assert.doesNotMatch(comments(b), /: helped|did not help/, name);
		assert.equal(last(b).outcome, "too little data", name);
		assert.equal(b.read().suggestion, undefined, name);
		assert.deepEqual(b.read().changes, [], name);
	}
});

test("bash failures from before their errors were recorded are no data, not a week without friction", () => {
	const b = accepted();
	const stats = path.join(b.T, "agent", "pibbi-stats.jsonl");
	fs.writeFileSync(stats, "");
	b.record({ detail: BROKEN.detail, at: 1 });
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 0, 1000);
	b.at(DUE);
	b.measure();
	assert.equal(last(b).outcome, "too little data");
});

test("gate rounds are counted as they were raised: failed rounds of any session with five or more", () => {
	const b = box();
	const rounds = (at: number, session: string, n: number) => b.record(...Array.from({ length: n }, () => ({ at, session, kind: "verdict", name: "problems found" })));
	rounds(1, "g1", 5);
	b.at(61);
	b.reply(suggestion(), { agree: true });
	assert.equal(b.retro().code, 0);
	b.answer("yes");
	ship(b);
	rounds(SHIPPED - 60, "g2", 6);
	rounds(SHIPPED - 60, "g3", 4);
	rounds(SHIPPED + 60, "g4", 7);
	week(b, SHIPPED - 60, 0, 1000);
	week(b, SHIPPED + 60, 0, 1000);
	b.at(DUE);
	b.measure();
	assert.match(comments(b), /\| Times seen \| 6 \| 7 \|/);
	assert.equal(last(b).outcome, "did not help");
});

test("only a merged PR ships: an open issue is looked at once a day, one closed without a PR is never measured, a squash commit counts by its PR", () => {
	const b = accepted();
	const looks = () => b.gh().split("\n").filter((l) => l.includes("CLOSED_EVENT")).length;
	issueIs(b, "OPEN");
	b.at(6 * DAY);
	b.measure();
	assert.equal(looks(), 0, "it cannot be due yet");
	b.at(8 * DAY);
	b.measure();
	b.measure();
	assert.equal(looks(), 1);
	issueIs(b, "CLOSED", null);
	b.at(9 * DAY);
	b.measure();
	assert.equal(looks(), 2);
	assert.deepEqual(b.read().changes, []);
	assert.equal(last(b).outcome, "accepted");
	assert.equal(posts(b), 0);

	const c = accepted();
	issueIs(c, "CLOSED", { __typename: "Commit", associatedPullRequests: { nodes: [{ merged: false }, mergedPr()] } });
	c.at(DUE);
	c.measure();
	assert.equal(posts(c), 1);
});

test("a crash between the comment and the state does not post twice, and a failed comment is tried again", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 1, 1000);
	fs.writeFileSync(path.join(b.T, "comment-fail"), "");
	b.at(DUE);
	const r = b.measure();
	assert.equal(r.code, 1);
	assert.match(r.err, /#430.*HTTP 502/);
	fs.rmSync(path.join(b.T, "comment-fail"));
	fs.writeFileSync(path.join(b.T, "crash"), "");
	b.at(DUE + DAY);
	assert.notEqual(b.measure().code, 0);
	assert.equal(posts(b), 1);
	assert.equal(b.read().changes.length, 1, "the state never heard of it");
	fs.rmSync(path.join(b.T, "crash"));
	b.at(DUE + 2 * DAY);
	assert.equal(b.measure().code, 0);
	assert.equal(posts(b), 1);
	assert.equal(last(b).outcome, "helped");
});

test("the comment and the undo are masked", () => {
	const b = accepted({ title: "Lock for naia@example.com" });
	const state = b.read();
	state.changes[0].problems[0].error = "error: token=ghp_abcdef123 for naia@example.com in /home/david/x";
	fs.writeFileSync(b.state, JSON.stringify(state));
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 5, 1000);
	b.at(DUE);
	b.measure();
	assert.match(comments(b), /error: token=\*\*\*/i);
	const { title, body } = b.read().suggestion;
	assert.match(body, /error: token=\*\*\*/i);
	for (const text of [comments(b), title, body]) assert.doesNotMatch(text, /ghp_abc|naia@|\/home\/david/);
});

test("changes that shipped the same day are measured with one setup report", () => {
	const b = box();
	// a session the report can count tokens in
	log(b, "used", later(-DAY));
	twice(b);
	b.at(3);
	b.reply(suggestion({ metric: "tokens.new" }), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	const state = b.read();
	state.changes.push({ ...state.changes[0], issue: 431, title: "Clear stale locks in wt" });
	fs.writeFileSync(b.state, JSON.stringify(state));
	ship(b);
	b.at(DUE);
	const reports = path.join(b.T, "reports");
	const hook = path.join(b.T, "reports.cjs");
	fs.writeFileSync(hook, `if (process.argv[1]?.endsWith("setup-report.ts")) require("node:fs").appendFileSync(${JSON.stringify(reports)}, "made\\n");`);
	const options = process.env.NODE_OPTIONS;
	process.env.NODE_OPTIONS = `--require ${hook}`;
	try {
		assert.equal(b.measure().code, 0);
	} finally {
		if (options === undefined) delete process.env.NODE_OPTIONS;
		else process.env.NODE_OPTIONS = options;
	}
	assert.equal(posts(b), 2);
	assert.equal(fs.readFileSync(reports, "utf8"), "made\n");
	assert.equal(b.read().measuring, undefined);
});

test("nothing is measured before the first check or while a run or another measure has the state, and no run starts beside a measure", () => {
	const b = accepted();
	ship(b);
	b.at(DUE);
	fs.writeFileSync(b.state, JSON.stringify({ ...b.read(), running: Date.parse(later(DUE - 5)) }));
	assert.equal(b.measure().code, 0);
	assert.equal(posts(b), 0);
	const { running, ...idle } = b.read();
	fs.writeFileSync(b.state, JSON.stringify({ ...idle, measuring: running }));
	assert.equal(b.measure().code, 0);
	assert.equal(posts(b), 0);
	// new friction would start a run
	week(b, DUE - 3, 2, 0);
	b.at(DUE);
	assert.equal(b.check(), "none");
	assert.equal(b.retro().code, 0);
	assert.equal(b.read().running, undefined);
	assert.equal(b.read().suggestion, undefined);
	assert.equal(b.calls().length, 2, "no model beyond the accepted suggestion's two");
	fs.rmSync(b.state);
	assert.equal(b.measure().code, 0);
	assert.ok(!fs.existsSync(b.state));
});
