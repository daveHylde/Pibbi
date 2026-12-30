// The automatic retro's script: removing unused parts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { type Box, DAY, DUE, SCRIPT, SHIPPED, accepted, agree, box, candidate, candidates, comments, day, later, log, refuse, removal, ship, week } from "./retro-box.ts";

/** A hundred sessions that had both parts in the last 30 days, and one before them; none used either. */
function unused(b: Box, sessions = 100) {
	log(b, "old", day(-45));
	for (let i = 0; i < sessions; i++) log(b, `had${i}`, day(-10));
}

const removable = (prompt: string) => /<removals>\n([\s\S]*?)\n<\/removals>/.exec(prompt)?.[1] ?? "";

test("given an unused protected part, when the retro runs, then its removal is never suggested", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(removal("tool:verify_gate"), removal("tool:verify_gate"));
	assert.equal(b.retro().code, 0);
	const listed = removable(b.calls()[0].at(-1)!);
	assert.match(listed, /skill:wait-what/);
	assert.doesNotMatch(listed, /verify_gate/);
	assert.equal(b.read().suggestion, undefined);
	assert.equal(b.calls().length, 2, "nothing to challenge");
	const byHand = removable(b.run("review", "--state", b.state, "--checkout", b.repo).out);
	assert.match(byHand, /skill:wait-what/);
	assert.doesNotMatch(byHand, /verify_gate/);
});

test("a part is offered for removal only with a hundred sessions that had it and data from before the 30 days", () => {
	for (const [sessions, old, offered] of [[99, true, false], [100, false, false], [100, true, true]] as const) {
		const b = box();
		unused(b, sessions);
		if (!old) fs.rmSync(path.join(b.T, "agent", "sessions", "--parts--", `${day(-45).replace(/[:.]/g, "-")}_old.jsonl`));
		b.at(5);
		b.reply({ none: true, why: "ordinary" });
		assert.equal(b.retro().code, 0);
		assert.equal(removable(b.calls()[0].at(-1)!).includes("skill:wait-what"), offered, `${sessions} sessions, older data: ${old}`);
	}
});

test("given an accepted removal, when agents try to use the part three times, then the undo card comes at once", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(removal("skill:wait-what"), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.match(b.read().suggestion.body, /## What it is for\n\nStop\. That last message did not land: re-pitch it\.\n\n[\s\S]*## What it costs[\s\S]*## Signals of harm/);
	assert.equal(b.answer("yes").code, 0);
	assert.equal(b.read().changes[0].metric.path, "part.skill:wait-what");
	ship(b, 60);
	const attempt = (id: string, minute: number) => log(b, id, later(minute), [{ name: "read", arguments: { path: "/s/skills/wait-what/SKILL.md" } }]);
	attempt("t1", 70);
	attempt("t2", 80);
	b.at(90);
	assert.equal(b.measure().code, 0);
	assert.equal(b.read().suggestion, undefined, "two attempts are not yet harm");
	attempt("t3", 100);
	b.at(110);
	const r = b.measure();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.read().suggestion.undoes, "skill:wait-what");
	assert.equal(b.check(), "card");
	assert.equal(b.answer("yes").code, 0);
	assert.deepEqual(b.read().removals, []);
	assert.ok(b.read().kept["skill:wait-what"], "never suggested again");
});

test("given another change aimed at the same number in the same week, when the result is posted, then it says the effect cannot be told apart", () => {
	const b = accepted();
	const state = b.read();
	state.changes.push({ ...state.changes[0], issue: 431, title: "Clear stale locks in wt" });
	fs.writeFileSync(b.state, JSON.stringify(state));
	ship(b);
	week(b, SHIPPED - 60, 4, 1000);
	week(b, SHIPPED + 60, 1, 1000);
	b.at(DUE);
	const r = b.measure();
	assert.equal(r.code, 0, r.err);
	assert.match(comments(b), /cannot tell/);
	assert.match(comments(b), /o\/x#431/);
	assert.deepEqual(b.read().history.slice(-2).map((h: { outcome: string }) => h.outcome), ["cannot tell", "cannot tell"]);
	assert.equal(b.read().suggestion, undefined, "no undo card for what cannot be told");
});

test("a part made to load on demand is measured by its cost, and offered for deletion after 30 more days without use", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(removal("skill:wait-what"), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	ship(b, 60);
	// twice as busy after: twice the findings and failures at the same rate are no harm
	const findings = (at: number, n: number) => b.record({ at, kind: "findings", findings: Array.from({ length: n }, () => ({})) });
	week(b, 30, 4, 1000);
	findings(30, 6);
	week(b, 120, 8, 2000);
	findings(120, 12);
	b.at(60 + 7 * DAY);
	const unmeasured = fs.readFileSync(b.state, "utf8");
	assert.equal(b.measure().code, 0);
	assert.match(comments(b), /Seven days after shipping: helped/);
	assert.match(comments(b), /\| Failed tool calls per 1000 calls \| 4 \| 4 \|/);
	assert.match(comments(b), /`part\.skill:wait-what`: \d+ when suggested, \d+ in the week after/);
	assert.match(comments(b), /\| Attempts to use it \| 0 \| 0 \|/);
	assert.match(comments(b), /not proof/);
	const measured = fs.readFileSync(b.state, "utf8");
	// more than noise: 20 more failures in the same week
	fs.writeFileSync(b.state, unmeasured);
	fs.rmSync(path.join(b.T, "comments"));
	week(b, 130, 20, 0);
	assert.equal(b.measure().code, 0);
	assert.match(comments(b), /did not help[\s\S]*There are signs of harm/);
	fs.writeFileSync(b.state, measured);
	b.at(31 * DAY);
	b.reply({ none: true, why: "ordinary" });
	assert.equal(b.retro().code, 0);
	assert.match(removable(b.calls().at(-1)!.at(-1)!), /^- skill:wait-what: delete it/m);
});

test("a rise in a week of few tool calls is no harm, and gate rounds are judged only when both weeks had a merged PR", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(removal("skill:wait-what"), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	ship(b, 60);
	week(b, 30, 0, 100);
	week(b, 120, 20, 100);
	b.record(...Array.from({ length: 6 }, () => ({ at: 120, kind: "verdict" })));
	const merged = (...minutes: number[]) => fs.writeFileSync(path.join(b.T, "prs.json"), JSON.stringify(minutes.map((m) => ({ url: `https://github.com/o/x/pull/${m}`, title: "t", mergedAt: later(m) }))));
	b.at(60 + 7 * DAY);
	const unmeasured = fs.readFileSync(b.state, "utf8");
	merged(30);
	assert.equal(b.measure().code, 0);
	assert.match(comments(b), /no evidence either way/);
	assert.match(comments(b), /No sign of harm/);
	assert.equal(b.read().suggestion, undefined);
	fs.writeFileSync(b.state, unmeasured);
	fs.rmSync(path.join(b.T, "comments"));
	merged(30, 120);
	assert.equal(b.measure().code, 0);
	assert.match(comments(b), /\| Gate rounds per merged PR \| 0 \| 3 \|[\s\S]*There are signs of harm/);
	assert.equal(b.read().suggestion.undoes, "skill:wait-what");
});

// Where removals meet the kept candidates and the day.
/** The day's first run over unused parts: "Ranked first" gets the card, the removal of wait-what is kept. */
function keptRemoval() {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(candidates(candidate("Ranked first", 9), removal("skill:wait-what")), agree);
	refuse(b, "Ranked first");
	b.at(10);
	return b;
}

test("a kept removal is checked again before it is suggested: protected or used since, it is dropped", () => {
	const protectedOne = keptRemoval();
	const state = protectedOne.read();
	const [kept] = state.candidates;
	state.candidates.unshift({ ...kept, title: "Load verify_gate on demand", gain: { ...kept.gain, hours: 3 }, removal: { ...kept.removal, part: "tool:verify_gate" } });
	fs.writeFileSync(protectedOne.state, JSON.stringify(state));
	protectedOne.reply(agree);
	assert.equal(protectedOne.retro().code, 0);
	assert.equal(protectedOne.read().suggestion.removal.part, "skill:wait-what");
	assert.deepEqual(protectedOne.read().candidates, []);

	const used = keptRemoval();
	log(used, "used", later(8), [{ name: "read", arguments: { path: "/s/skills/wait-what/SKILL.md" } }]);
	used.reply({ none: true, why: "ordinary" });
	assert.equal(used.retro().code, 0);
	assert.equal(used.read().suggestion, undefined);
	assert.deepEqual(used.read().candidates, []);
});

test("the 30-day evidence of the day's first run is what later runs that day judge a removal by", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(candidates(candidate("Ranked first", 9)), agree);
	refuse(b, "Ranked first");
	// a rebuilt report would find no session that had the part
	fs.rmSync(path.join(b.T, "agent", "sessions", "--parts--"), { recursive: true });
	b.at(10);
	b.reply(removal("skill:wait-what"), agree);
	assert.equal(b.retro().code, 0);
	assert.match(removable(b.calls().at(-2)!.at(-1)!), /^- skill:wait-what: /m);
	assert.equal(b.read().suggestion.removal.part, "skill:wait-what");
});

test("a kept removal keeps its step, its number and its value to the card and the accepted change", () => {
	const b = keptRemoval();
	const [kept] = b.read().candidates;
	assert.equal(kept.metric.path, "part.skill:wait-what");
	b.reply(agree);
	assert.equal(b.retro().code, 0);
	const card = b.read().suggestion;
	assert.deepEqual([card.removal, card.metric], [kept.removal, kept.metric]);
	assert.match(card.body, /## The step[\s\S]*## Signals of harm/);
	assert.ok(card.body.includes(`was ${kept.metric.value} on 2026-12-22.`), card.body);
	assert.equal(b.answer("yes").code, 0);
	const { changes, removals } = b.read();
	assert.deepEqual([changes.at(-1).removal, changes.at(-1).metric], ["skill:wait-what", kept.metric]);
	assert.deepEqual([removals[0].part, removals[0].stage], ["skill:wait-what", "on-demand"]);
});

test("the card that brings a removed part back comes before the kept candidates, within the day's five and beside no other card", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(candidates(removal("skill:wait-what"), candidate("Ranked", 0)), agree);
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	ship(b, 60);
	for (const minute of [70, 80, 100]) log(b, `t${minute}`, later(minute), [{ name: "read", arguments: { path: "/s/skills/wait-what/SKILL.md" } }]);
	b.at(110);
	const day = b.read().day;
	const measured = (over: object) => {
		fs.writeFileSync(b.state, JSON.stringify({ ...b.read(), ...over }));
		const r = b.measure();
		assert.equal(r.code, 0, r.err);
		return b.read();
	};
	assert.equal(measured({ day: { ...day, cards: 5 } }).suggestion, undefined, "the day has had its five");
	const other = { title: "Another", repo: "o/x", body: "", priorities: [], problems: [], at: 0 };
	assert.equal(measured({ day, suggestion: other }).suggestion.title, "Another");
	const state = measured({ day, suggestion: undefined });
	assert.equal(state.suggestion.undoes, "skill:wait-what");
	assert.equal(state.day.cards, day.cards + 1);
	assert.equal(b.check(), "card");
	assert.deepEqual(state.candidates.map((c: { title: string }) => c.title), ["Ranked"]);
});

test("a typed command is an attempt to use a removed skill, a failed read of its files is counted, a torn line is not", () => {
	const b = box();
	unused(b);
	b.at(5);
	b.reply(removal("skill:wait-what"), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	// before the forge can say what shipped, neither the change nor the removal can be followed
	b.at(DUE);
	const failed = b.measure();
	assert.notEqual(failed.code, 0);
	assert.match(failed.err, /o\/x#430: [\s\S]*; o\/x#430: /);
	ship(b, 60);
	const at = later(70);
	const entry = (role: string, more: object) => JSON.stringify({ type: "message", timestamp: at, message: { role, ...more } });
	const file = path.join(b.T, "agent", "sessions", "--parts--", "2026-12-22_harm.jsonl");
	fs.writeFileSync(file, [
		JSON.stringify({ type: "session", id: "harm", cwd: b.repo, timestamp: at }),
		entry("user", { content: "/skill:wait-what now" }),
		entry("assistant", { content: [{ type: "toolCall", id: "r1", name: "read", arguments: { path: "/s/skills/wait-what/SKILL.md" } }] }),
		entry("toolResult", { toolCallId: "r1", isError: true, content: [{ type: "text", text: "ENOENT" }] }),
		'{"torn": "wait-what',
	].join("\n"));
	fs.utimesSync(file, new Date(at), new Date(at));
	b.at(90);
	const r = b.measure();
	assert.equal(r.code, 0, r.err);
	const [watched] = b.read().removals;
	assert.equal(watched.attempts.length, 2);
	assert.equal(watched.failedReads, 1);
});

test("a removal of a part without a description of its own says what it is for, or it is not filed", () => {
	const b = box();
	unused(b);
	const own = path.join(b.T, "agent", "skills", "wait-what");
	fs.mkdirSync(own, { recursive: true });
	fs.writeFileSync(path.join(own, "SKILL.md"), "Recap.\n");
	b.at(5);
	b.reply(removal("skill:wait-what"), { agree: true });
	const r = b.retro();
	assert.equal(r.code, 1);
	assert.match(r.err, /lacks purpose/);
	const by = box();
	unused(by);
	fs.cpSync(path.join(b.T, "agent", "skills"), path.join(by.T, "agent", "skills"), { recursive: true });
	by.at(5);
	by.reply({ ...removal("skill:wait-what"), purpose: "Has the last answer put again, for /home/david." }, { agree: true });
	assert.equal(by.retro().code, 0);
	assert.match(by.read().suggestion.body, /## What it is for\n\nHas the last answer put again/);
	assert.doesNotMatch(by.read().suggestion.body, /\/home\/david/);
});

test("a removal accepted through /retro by hand is recorded as a yes on the card is, and a protected part is not", () => {
	const b = box();
	unused(b);
	b.at(5);
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", title: "Load wait-what on demand", body: "**Kind:** skill\n**Seen:** 1\n" }));
	const accept = (part: string) => b.prompted("accept", { "<repo>": "o/x", "<n>": "430", "--remove <part id>": `--remove ${part} --state ${b.state}` });
	const refused = accept("tool:verify_gate");
	assert.equal(refused.code, 1);
	assert.match(refused.err, /may not be removed: tool:verify_gate/);
	for (const _ of [1, 2]) assert.equal(accept("skill:wait-what").code, 0);
	const { removals, changes } = b.read();
	assert.equal(removals.length, 1);
	assert.deepEqual([removals[0].part, removals[0].stage, removals[0].repo, removals[0].issue], ["skill:wait-what", "on-demand", "o/x", 430]);
	assert.equal(changes.length, 1);
	assert.deepEqual([changes[0].removal, changes[0].metric.path, changes[0].kind], ["skill:wait-what", "part.skill:wait-what", "skill"]);
	ship(b, 60);
	for (const minute of [70, 80, 100]) log(b, `t${minute}`, later(minute), [{ name: "read", arguments: { path: "/s/skills/wait-what/SKILL.md" } }]);
	b.at(110);
	assert.equal(b.measure().code, 0);
	assert.equal(b.read().suggestion.undoes, "skill:wait-what");
});

/** `accept` run by hand on issue `issue` of `repo`, which GitHub titles `title`. */
function byHand(b: Box, issue: number, what: string[], { repo = "o/x", title = "Load wait-what on demand" } = {}) {
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", title, body: "**Kind:** skill\n" }));
	return b.run("accept", "--repo", repo, "--issue", String(issue), ...what, "--state", b.state);
}

test("a removal by hand follows the suggested removals' rule and step, and a repeat of it changes nothing", () => {
	const wait = ["--remove", "skill:wait-what"];
	const refusals: [string, number, object, RegExp][] = [
		["too few sessions", 99, {}, /may not be removed: skill:wait-what: fewer than 100 sessions/],
		["refused on a card", 100, { kept: { "skill:wait-what": 1 } }, /refused before/],
	];
	for (const [why, sessions, state, said] of refusals) {
		const b = box();
		unused(b, sessions);
		b.at(5);
		fs.writeFileSync(b.state, JSON.stringify({ ...b.read(), ...state }));
		const before = fs.readFileSync(b.state, "utf8");
		const r = byHand(b, 430, wait);
		assert.equal(r.code, 1, why);
		assert.match(r.err, said);
		assert.equal(fs.readFileSync(b.state, "utf8"), before, why);
	}

	const b = box();
	unused(b);
	b.at(5);
	assert.equal(byHand(b, 430, wait).code, 0);
	/** Repeating `accept` of `issue` leaves the state as it is. */
	const repeat = (issue: number) => {
		const before = fs.readFileSync(b.state, "utf8");
		const r = byHand(b, issue, wait);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /recorded already/);
		assert.equal(fs.readFileSync(b.state, "utf8"), before, `repeat of ${issue}`);
	};
	repeat(430);
	ship(b, 60);
	b.at(90);
	assert.equal(b.measure().code, 0);
	assert.ok(b.read().removals[0].shipped);
	repeat(430);
	const soon = byHand(b, 431, wait);
	assert.equal(soon.code, 1);
	assert.match(soon.err, /30 more days/);
	for (let i = 0; i < 100; i++) log(b, `later${i}`, day(25));
	b.at(31 * DAY);
	const deleted = byHand(b, 431, wait);
	assert.equal(deleted.code, 0, deleted.err);
	const [removal] = b.read().removals;
	assert.deepEqual([removal.stage, removal.issue], ["delete", 431]);
	repeat(431);
	repeat(430);
});

test("accept by hand refuses what it cannot follow, and records a number to measure", () => {
	const b = box();
	unused(b);
	b.at(5);
	const number = ["--metric", "part.skill:wait-what"];
	const refusals: [ReturnType<typeof byHand>, RegExp][] = [];
	const before = fs.readFileSync(b.state, "utf8");
	refusals.push([byHand(b, 430, number, { repo: "o/other" }), /does not cover o\/other/]);
	refusals.push([byHand(b, 430, []), /nothing to follow/]);
	refusals.push([byHand(b, 430, number, { title: "Remove the wait-what skill" }), /worded as a removal without --remove/]);
	refusals.push([byHand(b, 430, ["--metric", "part.skill:nothing"]), /has no number part\.skill:nothing/]);
	for (const [r, said] of refusals) {
		assert.equal(r.code, 1, String(said));
		assert.match(r.err, said);
	}
	assert.equal(fs.readFileSync(b.state, "utf8"), before);
	const r = byHand(b, 430, number);
	assert.equal(r.code, 0, r.err);
	const { removals = [], changes, history } = b.read();
	assert.deepEqual(removals, []);
	assert.deepEqual([changes[0].issue, changes[0].metric.path, typeof changes[0].metric.value], [430, "part.skill:wait-what", "number"]);
	assert.equal(history.length, 1);
	assert.equal(byHand(b, 430, number).code, 0);
	// With its host the repo is the same one, for the coverage and for the repeat.
	const again = byHand(b, 430, number, { repo: "github.com/o/x" });
	assert.equal(again.code, 0, again.err);
	assert.match(again.out, /recorded already/);
	assert.equal(b.read().history.length, 1);
});

test("accept by hand refuses a removal when the report over its days cannot be made", () => {
	const b = box();
	unused(b);
	b.at(5);
	const before = fs.readFileSync(b.state, "utf8");
	// only the report over the removals' days is asked with --days
	const preload = path.join(b.T, "no-long.cjs");
	fs.writeFileSync(preload, 'if (process.argv.includes("--days")) process.exit(1);\n');
	const options = process.env.NODE_OPTIONS;
	process.env.NODE_OPTIONS = `--require=${preload}`;
	try {
		const r = byHand(b, 430, ["--remove", "skill:wait-what"]);
		assert.equal(r.code, 1);
		assert.match(r.err, /may not be removed: skill:wait-what: the setup report could not be made/);
	} finally {
		if (options === undefined) delete process.env.NODE_OPTIONS;
		else process.env.NODE_OPTIONS = options;
	}
	assert.equal(fs.readFileSync(b.state, "utf8"), before);
});

test("two accepts of one number at once record it once", () => {
	const b = box();
	unused(b);
	b.at(5);
	// while the first asks GitHub for the issue, a second session's runs to its end
	const gh = path.join(b.bin, "gh");
	fs.renameSync(gh, `${gh}-real`);
	const second = `node --experimental-strip-types '${SCRIPT}' accept --repo o/x --issue 430 --metric part.skill:wait-what --state '${b.state}'`;
	fs.writeFileSync(gh, `#!/usr/bin/env bash\nmkdir '${b.T}/second' 2>/dev/null && ${second} >'${b.T}/second.out'\nexec '${gh}-real' "$@"\n`, { mode: 0o755 });
	const r = byHand(b, 430, ["--metric", "part.skill:wait-what"]);
	assert.equal(r.code, 0, r.err);
	assert.match(fs.readFileSync(path.join(b.T, "second.out"), "utf8"), /recorded o\/x#430/);
	assert.match(r.out, /recorded already/);
	const { history, removals, changes } = b.read();
	assert.deepEqual([history.length, removals, changes.length], [1, undefined, 1]);
});
