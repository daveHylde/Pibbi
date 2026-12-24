// The automatic retro's script: fixes without a card, and loops.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { REPEATED, START, box, later, ownBox, suggestion, twice } from "./retro-box.ts";

const LINK = { file: "README.md", kind: "link", old: "[guide](docs/old.md)", new: "[guide](docs/new.md)" };
const smallFix = (over: object = {}) => suggestion({ title: "Fix a dead link in the README", what: "A link in the README is dead.", fix: "Point it at the new page.", own: "small", edits: [LINK], ...over });
const urgentFix = (over: object = {}) => suggestion({ title: "Stop the poll that never ends", what: "A poll repeats without end.", fix: "Give the poll a limit of tries.", kind: "tool", own: "urgent", files: ["scripts/poll.sh"], ...over });
const verdicts = (own: string) => ({ verdicts: [{ n: 1, agree: true, own }] });

test("given a dead link both models call a small fix, when the run ends, then an issue is filed without a card and listed on the next one", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [smallFix()] }, verdicts("small"));
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 1);
	assert.match(b.body(), /retro's own decision/);
	assert.match(b.body(), /stop and ask/);
	assert.match(fs.readFileSync(path.join(b.T, "gh.log"), "utf8"), /issue create .*--label ready-for-agent/);
	assert.deepEqual(b.approved(), [430]);
	assert.deepEqual(b.marked(), []);
	assert.equal(b.mail(), "");
	const state = b.read();
	assert.equal(state.suggestion, undefined, "no card");
	assert.equal(state.own[0].issue, 430, "listed on the next card");
	assert.equal(state.changes[0].issue, 430, "measured like any other");
});

test("given a change both models call urgent, then it is filed at once, marked next, approved and mailed with its undo", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [urgentFix()] }, verdicts("urgent"));
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 1);
	assert.deepEqual(b.marked(), [430]);
	assert.deepEqual(b.approved(), [430]);
	assert.match(b.mail(), /A poll repeats without end.*Give the poll a limit of tries.*[Uu]ndo.*issues\/430/);
});

test("given the models disagree on the kind, then it becomes a card", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [urgentFix()] }, verdicts(""), { agree: true });
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 0);
	assert.equal(b.read().suggestion.title, "Stop the poll that never ends");
});

test("given a change the models call urgent that removes a part or loosens a check, when the run ends, then it becomes a card", () => {
	const list = [
		{ loosens: "the guard on force pushes" },
		{ cost: "a paid service" },
		{ fix: "Remove the poller." },
		{ files: ["extensions/guard.ts"] },
		{ files: ["scripts/retro-check.ts"] },
		{ files: [] },
		{ own: "small", files: ["scripts/poll.sh"] },
	].map((over, i) => urgentFix({ title: `Stop poll ${i}`, ...over }));
	const b = ownBox();
	const cards = proposeAll(b, list, "urgent");
	assert.equal(b.filed(), 0);
	assert.deepEqual(cards, list.map((c) => c.title).sort());
});

test("at most two urgent fixes a day, and one tried before is not tried again without a card", () => {
	const b = ownBox();
	const seed = (urgent: object[]) => {
		b.check();
		fs.writeFileSync(b.state, JSON.stringify({ ...b.read(), urgent }));
	};
	twice(b);
	b.at(3);
	seed([1, 2].map((n) => ({ at: Date.parse(later(1)), title: `other ${n}`, keys: [] })));
	b.reply({ candidates: [urgentFix()] }, { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.filed(), 0, "a third one that day");
	const c = ownBox();
	twice(c);
	c.at(3);
	c.check();
	fs.writeFileSync(c.state, JSON.stringify({ ...c.read(), urgent: [{ at: 1, title: "Stop the poll that never ends", keys: [] }] }));
	c.reply({ candidates: [urgentFix()] }, { agree: true });
	assert.equal(c.retro().code, 0);
	assert.equal(c.filed(), 0, "tried before");
});

/** A session in a covered repo that made the same call with the same result `times`, a minute apart at most. */
function looping(b: ReturnType<typeof ownBox>, times: number, id = "loop1", transcript = false) {
	// a subagent that keeps no session has only its transcript, under the temp directory
	const dir = transcript ? path.join(b.T, "tmp", `pi-subagents-${process.getuid!()}`, "x", "parent1", "tasks") : path.join(b.T, "agent", "sessions", "--x--");
	fs.mkdirSync(dir, { recursive: true });
	const line = (seconds: number, message: object) => JSON.stringify({ type: "message", timestamp: new Date(Date.parse(START) + seconds * 1000).toISOString(), message });
	const cwd = path.join(b.T, "home", "repos", "x.1-gone");
	const lines = [JSON.stringify(transcript ? { type: "user", agentId: id, cwd, message: { role: "user", content: "go" } } : { type: "session", id, cwd })];
	for (let i = 0; i < times; i++) {
		lines.push(line(i * 30, { role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command: "curl -s localhost/ready", reasoning: `try ${i}` } }] }));
		lines.push(line(i * 30 + 1, { role: "toolResult", toolCallId: `c${i}`, content: [{ type: "text", text: "not ready" }] }));
	}
	const file = path.join(dir, transcript ? `${id}.output` : `2026-12-22_${id}.jsonl`);
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	fs.utimesSync(file, new Date(later(10)), new Date(later(10)));
}

test("given a loop past the limit, when check runs, then an urgent run starts without waiting for the daily one", () => {
	const b = ownBox();
	b.record({ kind: "tool" });
	b.at(2);
	b.reply({ none: true, why: "ordinary" });
	b.retro();
	b.at(11);
	looping(b, 19);
	assert.equal(b.check(), "none", "nineteen are no loop");
	looping(b, 20);
	assert.equal(b.check(), "run", "the day is over, a loop does not wait");
	b.reply({ candidates: [urgentFix()] }, verdicts("urgent"));
	const r = b.run("run", "--state", b.state, "--checkout", b.repo);
	assert.equal(r.code, 0, r.err);
	assert.match(b.calls()[1].at(-1)!, /curl -s localhost\/ready/);
	assert.equal(b.filed(), 1);
	assert.equal(b.check(), "none", "the same loop starts no second run");
});

test("given a small fix whose edits code can verify, then they are filed, listed exactly, and nothing else is to be made", () => {
	for (const edit of [
		LINK,
		{ file: "README.md", kind: "name", old: "bun run typechek", new: "bun run typecheck" },
		{ file: "README.md", kind: "repeat", old: REPEATED, new: "" },
	]) {
		const b = ownBox();
		twice(b);
		b.at(3);
		b.reply({ candidates: [smallFix({ edits: [edit] })] }, verdicts("small"));
		const r = b.retro();
		assert.equal(r.code, 0, r.err);
		assert.equal(b.filed(), 1, `${edit.kind}: ${r.err}`);
		assert.ok(b.body().includes(edit.old) && b.body().includes(edit.new), b.body());
		assert.match(b.body(), /only these edits/);
	}
});

/**
 * One run in which the models propose every case at once, each under its own title, and agree to whatever they are asked:
 * one case becomes the card, the others are kept, and a case the code let through would be filed.
 */
function proposeAll(b: ReturnType<typeof ownBox>, list: { title: string }[], own: string) {
	assert.ok(list.length <= 10, "ten candidates are kept, the card among them");
	twice(b);
	b.at(3);
	b.reply({ candidates: list }, { agree: true, verdicts: list.map((_, i) => ({ n: i + 1, agree: true, own })) });
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	const { suggestion, candidates = [] } = b.read();
	return [suggestion?.title, ...candidates.map((c: { title: string }) => c.title)].sort();
}

test("given a small fix code cannot verify, then it becomes a card", () => {
	const cases: [string, object][] = [
		["no edits", { edits: [], files: ["README.md"] }],
		["not in the file", { edits: [{ ...LINK, old: "[guide](docs/gone.md)" }] }],
		["no such file", { edits: [{ ...LINK, file: "OTHER.md" }] }],
		["not documentation", { edits: [{ ...LINK, file: "package.json" }] }],
		["the old one exists", { edits: [{ file: "README.md", kind: "link", old: "[kept](docs/kept.md)", new: "[kept](docs/new.md)" }] }],
		["the new one is missing", { edits: [{ ...LINK, new: "[guide](docs/missing.md)" }] }],
		["more than the link changes", { edits: [{ ...LINK, old: "Read the [guide](docs/old.md)", new: "Skip the [guide](docs/new.md)" }] }],
		["a word is no name", { edits: [{ file: "README.md", kind: "name", old: "first", new: "package.json" }] }],
		["not there twice", { edits: [{ file: "README.md", kind: "repeat", old: "Once only, this line stands alone.", new: "" }] }],
		["part of a line", { edits: [{ file: "README.md", kind: "repeat", old: "the ", new: "" }] }],
		["a repeat that adds", { edits: [{ file: "README.md", kind: "repeat", old: REPEATED, new: "Push at once." }] }],
	];
	const list = cases.map(([why, over]) => smallFix({ ...over, title: `Fix a dead link: ${why}` }));
	for (const some of [list.slice(0, 6), list.slice(6)]) {
		const b = ownBox();
		const cards = proposeAll(b, some, "small");
		assert.equal(b.filed(), 0, JSON.stringify(some));
		assert.deepEqual(cards, some.map((c) => c.title).sort());
	}
});

test("given an urgent fix whose words may need a yes, then it becomes a card", () => {
	const list = [
		{ title: "Drop the poller" },
		{ what: "The poll waits for a paid service." },
		{ cause: "The check is there to skip nothing, so skip it." },
		...["Relax the gate.", "Raise the limit.", "Lift the limit of tries.", "Ignore the failure.", "Allow the call.", "Uninstall the poller.", "Unload the poller.", "No longer check the answer.", "Merge it without review.", "Use a paid service."].map((fix) => ({ fix })),
	].map((over, i) => urgentFix({ title: `Stop poll ${i}`, ...over }));
	for (const some of [list.slice(0, 7), list.slice(7)]) {
		const b = ownBox();
		const cards = proposeAll(b, some, "urgent");
		assert.equal(b.filed(), 0, JSON.stringify(some));
		assert.deepEqual(cards, some.map((c) => c.title).sort());
	}
});

test("given a removal proposed in free text, without `remove`, then it is refused like a protected part's", () => {
	const list = [
		{ title: "Remove the wait-what skill" },
		{ fix: "Disable the jev extension." },
		{ fix: "Switch the jev extension off." },
		{ fix: "Unload jev." },
		{ fix: "The wait-what skill should be removed." },
	].map((over, i) => suggestion({ title: `Say it again ${i}`, ...over }));
	const b = box();
	twice(b);
	b.at(3);
	// an accepted case would be the card, or keep the second call from being the proposer's again
	b.reply({ candidates: list }, { candidates: list }, { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.read().suggestion, undefined);
	assert.deepEqual(b.read().candidates ?? [], []);
	assert.match(JSON.stringify(b.read().history), /may not be removed/);
	assert.match(b.calls()[1].at(-1)!, /Your last proposal was not agreed: [^\n]*may not be removed/);
});

test("an undone removal, or a line removed inside a file, is no removal of a part", () => {
	const list = [
		{ title: "Undo the removal of wait-what" },
		{ fix: "Bring back the jev extension: disabling it broke the card." },
		{ fix: "Remove the line about jev from the README." },
		{ fix: "Remove the todo comment in the worktree docs." },
		{ fix: "Delete the second sentence of the wait-what skill." },
		{ fix: "Remove the jev skill's stale paragraph." },
	].map((over, i) => suggestion({ title: `Say it again ${i}`, ...over }));
	const b = box();
	twice(b);
	b.at(3);
	b.reply({ candidates: list }, { agree: true });
	assert.equal(b.retro().code, 0);
	const { suggestion: card, candidates: kept } = b.read();
	assert.deepEqual([card?.title, ...kept.map((c: { title: string }) => c.title)].sort(), list.map((c) => c.title).sort());
});

test("given a subagent that keeps only a transcript, when it loops, then check says run", () => {
	const b = ownBox();
	b.record({ kind: "tool" });
	b.at(2);
	b.reply({ none: true, why: "ordinary" });
	b.retro();
	b.at(11);
	looping(b, 20, "sub1", true);
	assert.equal(b.check(), "run");
});
