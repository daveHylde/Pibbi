// The automatic retro's script: the day's suggestions and `/retro`'s review.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { DAY, DUE, SHIPPED, accepted, agree, box, candidate, candidates, later, note, notes, refuse, review, searches, ship, suggestion, twice, week } from "./retro-box.ts";

test("given an answered card, when check runs, then the next run may start; after five that day it may not", () => {
	const b = box();
	b.at(5);
	b.reply(candidates(...[1, 2, 3, 4, 5, 6].map((i) => candidate(`C${i}`, 10 - i))), agree);
	for (let i = 1; i <= 5; i++) {
		if (i > 1) b.reply(agree);
		assert.equal(b.retro().code, 0);
		assert.equal(b.read().suggestion.title, `C${i}`);
		assert.equal(b.run("opened", "--state", b.state).code, 0);
		assert.equal(b.check(), "none", "an open card blocks the next");
		const made = b.calls().length;
		b.retro();
		assert.equal(b.calls().length, made, "never two open");
		assert.equal(b.answer("no").code, 0);
		assert.equal(b.check(), i < 5 ? "run" : "none");
	}
	const made = b.calls().length;
	b.retro();
	assert.equal(b.calls().length, made, "five suggestions a day");
	b.at(5 + DAY);
	b.record({ kind: "tool", at: 5 + DAY });
	assert.equal(b.check(), "run");
});

test("at most five proposing runs a day, also when none of them gives a card", () => {
	const b = box();
	b.at(5);
	const no = { agree: false, objections: "Not so." };
	for (let i = 0; i < 5; i++) {
		const first = i ? [] : [candidates(...Array.from({ length: 10 }, (_, n) => candidate(`C${n}`, 1)))];
		b.reply(...first, no, candidate(`R${i}`, 100), no);
		assert.equal(b.retro().code, 0);
	}
	assert.equal(b.read().suggestion, undefined);
	assert.ok(b.read().candidates.length > 0);
	assert.equal(b.calls().length, 16);
	assert.equal(b.check(), "none");
	b.retro();
	assert.equal(b.calls().length, 16);
});

test("candidates are ranked by their gain, hours first and then tokens, whatever order the proposer gives, and the card says what it was calculated from", () => {
	const b = box();
	b.at(5);
	b.reply(candidates(candidate("Tokens only", 0, 9_000_000), candidate("Small", 1), candidate("Big", 5), candidate("Small with tokens", 1, 500)), agree);
	for (const [i, title] of ["Big", "Small with tokens", "Small", "Tokens only"].entries()) {
		if (i) b.reply(agree);
		assert.equal(b.retro().code, 0);
		const s = b.read().suggestion;
		assert.equal(s.title, title);
		assert.ok(s.body.includes(`Calculated from: ${title} as the report counts it`), s.body);
		assert.equal(b.answer("no").code, 0);
	}
});

test("a later run of the day takes a kept candidate with the day's report and reads no area again", () => {
	const b = box();
	b.at(5);
	b.reply(candidates(candidate("First", 2), candidate("Second", 1)), agree);
	refuse(b, "First");
	const read = b.read().read;
	b.at(10);
	b.reply(agree);
	refuse(b, "Second");
	assert.equal(b.calls().length, 3, "the challenger alone");
	assert.match(b.calls()[2].at(-1)!, /<report>\n[\s\S]*<\/report>/);
	b.at(15);
	b.reply(candidates(candidate("Third", 1)), agree);
	refuse(b, "Third");
	assert.match(b.calls()[3].at(-1)!, /<report>\n[\s\S]*<\/report>/);
	assert.doesNotMatch(b.calls()[3].at(-1)!, /<texts area=/);
	assert.deepEqual(b.read().read, read);
});

test("new friction in a later run goes to the proposer with what is kept, and the bigger gain comes first", () => {
	const b = box();
	b.at(5);
	b.reply(candidates(candidate("First", 3), candidate("Kept", 1)), agree);
	refuse(b, "First");
	twice(b);
	b.at(10);
	b.reply(candidates(candidate("From friction", 2, 0, { problems: [1] })), agree);
	refuse(b, "From friction");
	const prompt = b.calls()[2].at(-1)!;
	assert.match(prompt, /<friction>[\s\S]*cannot lock/);
	assert.match(prompt, /Kept/);
	assert.doesNotMatch(prompt, /<texts area=/);
	assert.deepEqual(b.read().candidates.map((c: { title: string }) => c.title), ["Kept"]);
});

test("a kept candidate with the refused one's cause is dropped", () => {
	const b = box();
	twice(b);
	b.at(5);
	b.reply(candidates(candidate("Lock A", 5, 0, { problems: [1] }), candidate("Lock B", 3, 0, { problems: [1] }), candidate("Other", 1)), agree);
	refuse(b, "Lock A");
	b.reply(agree);
	refuse(b, "Other");
});

test("a kept candidate whose friction is a week old, or whose note is closed, is dropped", () => {
	const b = box();
	twice(b);
	b.at(7 * DAY - 60);
	b.reply(candidates(candidate("First", 5), candidate("Lock", 3, 0, { problems: [1] }), candidate("Other", 1)), agree);
	refuse(b, "First");
	b.at(7 * DAY + 60);
	b.reply(agree);
	refuse(b, "Other");

	const c = box();
	notes(c, note(7));
	c.at(5);
	c.reply(candidates(candidate("First", 5), candidate("Noted", 3, 0, { note: "o/x#7" }), candidate("Other", 1)), agree);
	refuse(c, "First");
	fs.writeFileSync(path.join(c.T, "view.json"), JSON.stringify({ state: "CLOSED", labels: [], body: "" }));
	fs.writeFileSync(path.join(c.T, "notes.json"), "[]");
	c.reply(agree);
	refuse(c, "Other");
});

test("a run that finds nothing ends the day, unless new friction or a new note arrives", () => {
	const b = box();
	b.at(5);
	b.reply({ none: true, why: "ordinary" });
	assert.equal(b.retro().code, 0);
	b.record({ kind: "tool", at: 6 });
	b.at(10);
	assert.equal(b.check(), "none");
	b.at(80);
	twice(b);
	assert.equal(b.check(), "run");
	b.reply({ none: true, why: "ordinary" });
	assert.equal(b.retro().code, 0);
	b.at(150);
	assert.equal(b.check(), "none", "the same friction");
	notes(b, note(7));
	const looked = searches(b).length;
	b.at(155);
	assert.equal(b.check(), "none", "notes are looked for once an hour");
	assert.equal(searches(b).length, looked);
	b.at(220);
	assert.equal(b.check(), "run");
	assert.equal(b.calls().length, 2, "check calls no model");
	b.reply({ none: true, why: "ordinary" });
	assert.equal(b.retro().code, 0);
	assert.match(b.calls()[2].at(-1)!, /The snag of note 7/);
	b.at(300);
	assert.equal(b.check(), "none", "the same note");
});

test("a state from before the next-at-once rule loads: its card is answered and the next run needs no close reading", () => {
	const b = box();
	b.at(10);
	const at = Date.parse(later(5));
	const old = { title: "Waiting", repo: "o/x", body: "**Kind:** doc", priorities: [], problems: [], at };
	fs.writeFileSync(b.state, JSON.stringify({ since: 1, handled: {}, ran: at, read: { skills: at }, suggestion: old, history: [] }));
	assert.equal(b.check(), "card");
	assert.equal(b.answer("no").code, 0);
	assert.equal(b.check(), "run");
	assert.equal(b.retro().code, 0);
	assert.equal(b.calls().length, 0, "nothing was kept from that day");
	assert.equal(b.check(), "none");
});

test("an undo card waits when the day has had its five suggestions", () => {
	const b = accepted();
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 5, 1000);
	b.at(DUE);
	fs.writeFileSync(b.state, JSON.stringify({ ...b.read(), day: { from: Date.parse(later(DUE - 10)), runs: 5, cards: 5 } }));
	assert.equal(b.measure().code, 0);
	assert.equal(b.read().suggestion, undefined);
	b.at(DUE - 10 + DAY); // the day is over
	assert.equal(b.measure().code, 0);
	assert.equal(b.read().suggestion.title, "Undo or rework: Say that a branch lock is stale");
});

const areaOfRun = (b: ReturnType<typeof box>) => /<texts area="([^"]+)">\n/.exec(b.calls().at(-1)!.at(-1)!)?.[1];

test("/retro shows its repo's report and records the area it reads, so the automatic retro takes the next", () => {
	const b = box();
	b.record({ kind: "tool" });
	b.at(3);
	const read = review(b, "o/x");
	assert.match(read.text, /<report>\nSetup report, .*, o\/x\. /);
	assert.equal(read.area, "workflow");
	assert.deepEqual(Object.keys(b.read().read), ["workflow"]);
	assert.equal(b.calls().length, 0, "no model");
	b.reply({ none: true, why: "ordinary" });
	assert.equal(b.retro().code, 0);
	assert.equal(areaOfRun(b), "rules and system prompts");
});

test("/retro all reports every covered repo and reads another area than the automatic retro did", () => {
	const b = box();
	b.reply({ none: true, why: "ordinary" });
	b.at(3);
	assert.equal(b.retro().code, 0);
	assert.equal(areaOfRun(b), "workflow");
	const read = review(b);
	assert.match(read.text, /<report>\nSetup report, .*, o\/x, o\/tools\. /);
	assert.equal(read.area, "rules and system prompts");
	assert.equal(review(b).area, "MD files");
});

test("the automatic retro claims its area before the models run, and frees it when the run fails", () => {
	const b = box();
	b.at(3);
	assert.equal(b.retro().code, 1, "no model answers");
	assert.equal(review(b).area, "workflow");

	const during = path.join(b.T, "state-during-the-run");
	fs.writeFileSync(path.join(b.bin, "pi"), `#!/bin/sh\ncp "${b.state}" "${during}"\necho '{"none":true,"why":"ordinary"}'\n`);
	b.at(3 + DAY);
	assert.equal(b.retro().code, 0);
	assert.equal(JSON.parse(fs.readFileSync(during, "utf8")).read["rules and system prompts"], Date.parse(later(3 + DAY)));
});

test("the review of /retro lists what is on the automatic retro's card and what was refused, with its evidence", () => {
	const b = box();
	assert.doesNotMatch(review(b).text, /on the card:|refused /);
	twice(b);
	b.at(3);
	b.reply(suggestion(), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.match(review(b).text, /on the card: Say that a branch lock is stale \(o\/x\)/);
	assert.equal(b.answer("no").code, 0);
	const after = review(b).text;
	assert.doesNotMatch(after, /on the card:/);
	assert.match(after, /refused 2026-12-22: Say that a branch lock is stale \(o\/x\)\n- bash `wt switch`: .*2 sessions/);
});

test("a refused suggestion from a note names the note", () => {
	const b = box();
	b.record({ kind: "tool" });
	fs.writeFileSync(path.join(b.T, "notes.json"), JSON.stringify([{ repository: { nameWithOwner: "o/x" }, number: 7, title: "Locks", body: "**Kind:** doc\n**Seen:** 1\n", labels: [] }]));
	b.at(3);
	b.reply(suggestion({ problems: [], note: "o/x#7" }), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.match(review(b).text, /on the card: .*\(o\/x#7\)/);
	assert.equal(b.answer("no").code, 0);
	assert.match(review(b).text, /refused .*\(o\/x#7\)/);
});

test("/retro may not file text that names a private repo in a public one", () => {
	const b = box();
	fs.writeFileSync(path.join(b.T, "private"), "o/tools\n");
	const body = path.join(b.T, "finding.md");
	const mayFile = (repo: string, text: string, title = "A stale lock blocks wt") => {
		fs.writeFileSync(body, text);
		return b.prompted("may-file", { "<repo>": repo, "<one line naming the snag>": title, "<body file>": body });
	};
	assert.equal(mayFile("o/x", "Two failures in two sessions.").code, 0);
	const refused = mayFile("o/x", "Do as o/tools does.");
	assert.equal(refused.code, 1);
	assert.match(refused.err, /names o\/tools, which is private/);
	assert.equal(mayFile("o/x", "Two failures.", "The o/tools lock").code, 1);
	assert.equal(mayFile("o/tools", "Do as o/tools does.").code, 0);
});
