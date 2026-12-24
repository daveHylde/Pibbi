// The automatic retro's script: fixes without a card, and loops.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ownFix } from "../scripts/retro-own.ts";
import { PROTECTED } from "../scripts/retro-protected.ts";
import { ROOT } from "../scripts/setup-inventory.ts";
import { DUE, REPEATED, START, box, later, ownBox, posts, ship, suggestion, twice } from "./retro-box.ts";

const LINK = { file: "README.md", kind: "link", old: "[guide](docs/old.md)", new: "[guide](docs/new.md)" };
const smallFix = (over: object = {}) => suggestion({ title: "Fix a dead link in the README", what: "A link in the README is dead.", fix: "Point it at the new page.", own: "small", edits: [LINK], ...over });
const urgentFix = (over: object = {}) => suggestion({ title: "Stop the poll that never ends", what: "A poll repeats without end.", fix: "Give the poll a limit of tries.", kind: "tool", own: "urgent", files: [".pi/skills/teach/poll.sh"], ...over });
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
		{ own: "small", files: [".pi/skills/teach/poll.sh"] },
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
function looping(b: ReturnType<typeof ownBox>, times: number, id = "loop1", transcript = false, command = "curl -s localhost/ready", from = 0) {
	// a subagent that keeps no session has only its transcript, under the temp directory
	const dir = transcript ? path.join(b.T, "tmp", `pi-subagents-${process.getuid!()}`, "x", "parent1", "tasks") : path.join(b.T, "agent", "sessions", "--x--");
	fs.mkdirSync(dir, { recursive: true });
	const line = (seconds: number, message: object) => JSON.stringify({ type: "message", timestamp: new Date(Date.parse(START) + from * 60_000 + seconds * 1000).toISOString(), message });
	const cwd = path.join(b.T, "home", "repos", "x.1-gone");
	const lines = [JSON.stringify(transcript ? { type: "user", agentId: id, cwd, message: { role: "user", content: "go" } } : { type: "session", id, cwd })];
	for (let i = 0; i < times; i++) {
		lines.push(line(i * 30, { role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command, reasoning: `try ${i}` } }] }));
		lines.push(line(i * 30 + 1, { role: "toolResult", toolCallId: `c${i}`, content: [{ type: "text", text: "not ready" }] }));
	}
	const file = path.join(dir, transcript ? `${id}.output` : `2026-12-22_${id}.jsonl`);
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	fs.utimesSync(file, new Date(later(from + 10)), new Date(later(from + 10)));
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
	// no reply: the model call fails
	assert.equal(b.run("run", "--state", b.state, "--checkout", b.repo).code, 1);
	assert.equal(b.read().history.at(-1).outcome, "failed");
	assert.match(b.read().history.at(-1).reason, /usage limit/);
	assert.equal(b.check(), "none", "not tried again every round");
	b.at(75);
	looping(b, 20, "loop1", false, "curl -s localhost/ready", 64);
	assert.equal(b.check(), "run", "the loop goes on and was never weighed");
	b.reply({ candidates: [urgentFix()] }, verdicts("urgent"));
	const r = b.run("run", "--state", b.state, "--checkout", b.repo);
	assert.equal(r.code, 0, r.err);
	assert.match(b.calls()[2].at(-1)!, /curl -s localhost\/ready/);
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

test("a loop whose change needs a card takes it when it is free, and waits among the candidates otherwise", () => {
	const b = ownBox();
	const run = () => b.run("run", "--state", b.state, "--checkout", b.repo);
	const card = (title: string) => suggestion({ title, problems: [1] });
	b.at(11);
	looping(b, 20);
	b.reply(card("Stop the first loop"), { agree: true });
	assert.equal(run().code, 0);
	assert.equal(b.read().suggestion.title, "Stop the first loop");
	looping(b, 20, "loop2", false, "curl -s localhost/live");
	// a torn line, and a log that does not say where it ran
	const sessions = path.join(b.T, "agent", "sessions", "--x--");
	fs.appendFileSync(path.join(sessions, "2026-12-22_loop2.jsonl"), '{"toolCall\n');
	looping(b, 20, "lost", false, "curl -s localhost/lost");
	const lost = path.join(sessions, "2026-12-22_lost.jsonl");
	fs.writeFileSync(lost, fs.readFileSync(lost, "utf8").replace(/^.*/, "not json"));
	for (const file of fs.readdirSync(sessions)) fs.utimesSync(path.join(sessions, file), new Date(later(10)), new Date(later(10)));
	b.reply(card("Stop the second loop"), { agree: true });
	const r = run();
	assert.equal(r.code, 0, r.err);
	assert.doesNotMatch(b.calls()[2].at(-1)!, /localhost\/lost/);
	assert.equal(b.read().suggestion.title, "Stop the first loop");
	assert.deepEqual(b.read().candidates.map((c: { title: string }) => c.title), ["Stop the second loop"]);
});

test("a second small fix joins the issue no session has started on", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [smallFix()] }, verdicts("small"));
	assert.equal(b.retro().code, 0);
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", labels: [], body: "The first fix." }));
	const other = { detail: "npm run typechek", error: "error: Missing script Command exited with code 1" };
	b.record({ ...other, session: "s3", at: 4 }, { ...other, session: "s4", at: 4 });
	b.at(5);
	b.reply({ candidates: [smallFix({ title: "Name the right script", edits: [{ file: "README.md", kind: "name", old: "bun run typechek", new: "bun run typecheck" }] })] }, verdicts("small"));
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 1);
	assert.match(b.body(), /^The first fix\.\n\n---\n\n# Also: Name the right script\n/);
	// each fix on the one issue is measured, and says its own result
	const titles = ["Fix a dead link in the README", "Name the right script"];
	assert.deepEqual(b.read().changes.map((c: { title: string }) => c.title), titles);
	ship(b);
	b.at(DUE);
	assert.equal(b.measure().code, 0);
	assert.equal(posts(b), 2);
	assert.deepEqual(b.read().changes, []);
	assert.deepEqual(b.read().history.slice(-2).map((h: { title: string }) => h.title), titles);
});

test("given a repo whose approval record cannot be read, then a fix is filed and said to be unapproved", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [smallFix()] }, verdicts("small"));
	const record = path.join(b.T, "home", "state", "herr-nilsson", "dispatch", "o_x.approvals.json");
	fs.writeFileSync(record, "no record");
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 1);
	assert.match(r.err, /#430 of o\/x is not approved: .*is not an approval record/);
});

test("given a name fix in a checkout whose package.json cannot be read, then it becomes a card", () => {
	const b = ownBox();
	fs.writeFileSync(path.join(b.repo, "package.json"), "no json");
	twice(b);
	b.at(3);
	b.reply({ candidates: [smallFix({ edits: [{ file: "README.md", kind: "name", old: "bun run typechek", new: "bun run typecheck" }] })] }, { agree: true });
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 0);
	assert.ok(b.read().suggestion);
});

/** Every path through which a protected entry can be changed. */
function pathsTo(pattern: string): string[] {
	const [kind, name] = [pattern.slice(0, pattern.indexOf(":")), pattern.slice(pattern.indexOf(":") + 1)];
	if (kind === "extension") return [`extensions/${name}.ts`, `extensions/${name}/index.ts`, `extensions/${name}/deep/lib.ts`, `vendor/${name}/index.ts`, `vendor/${name}/README.md`];
	if (kind === "skill") return [`skills/engineering/${name}/SKILL.md`, `skills/pibbi/${name}/reference.md`, `skills/misc/${name}/scripts/run.sh`, `.pi/skills/${name}/SKILL.md`];
	if (kind === "agent" || kind === "prompt") return [`${kind}s/${name}.md`, `.pi/${kind}s/${name}.md`];
	if (kind === "md") return [name.replace(/^\*/, "").replace(/\*$/, ".md"), `docs/${name.replace(/^\*/, "x-").replace(/\*$/, "-y.md")}`];
	if (kind === "setting") return ["settings.json", ".pi/settings.json"];
	if (kind === "rule") return ["AGENTS.md", "extensions/core-rules.ts"];
	// tools and guards: the code in this repo that registers them
	const registers = kind === "guard" ? /\b(?:recordGuard|blockCall|refuse)\(\s*(?:pi,\s*)?"[a-z0-9-]+"/ : new RegExp(`\\bregisterTool\\(\\s*\\{\\s*name:\\s*"${name}"`);
	return ["extensions", "vendor"].flatMap((top) =>
		fs
			.readdirSync(path.join(ROOT, top), { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".ts") && !file.includes("node_modules") && registers.test(fs.readFileSync(path.join(ROOT, top, file), "utf8")))
			.map((file) => `${top}/${file}`),
	);
}

const urgentFor = (file: string) => ownFix({ ...urgentFix({ files: [file] }) }, "o/Pibbi", false);

test("given a protected part, when a fix names any path that can change it, then it is a card", () => {
	const allowed = PROTECTED.flatMap((group) => group.parts)
		.flatMap(pathsTo)
		.filter((file) => urgentFor(file));
	assert.deepEqual(allowed, []);
});

test("given a disguised path, or a loose file among the parts, then the fix is a card", () => {
	const paths = [
		"./extensions/jev.ts", "/extensions/jev.ts", "extensions/jev/../verify-gate/index.ts", "../README.md", "docs//guide.md", "~/notes.md", "docs\\guide.md",
		"Extensions/Verify-Gate/index.ts", "SKILLS/Engineering/TDD/notes.md", "Agents/SpecReviewer.MD",
		"./scripts/poll.sh", "scripts/../package.json", "Scripts/Slots.ts", "Package.JSON", "skills/LICENSE", "extensions/tool-rows.ts", "extensions/settings-file.ts", ".pi/skills/misc/SKILL.md",
	];
	assert.deepEqual(paths.filter(urgentFor), []);
});

test("given a file of no part that a protected part, the checks or the retro's limits rest on, then the fix is a card", () => {
	const paths = [
		// run or imported by a protected extension, skill or agent, or by what those run
		"scripts/slots.ts", "scripts/slot-line.ts", "scripts/named-locks.ts", "scripts/approvals.ts", "scripts/work-order.ts", "scripts/agent-mail.ts",
		"scripts/bin/forge", "scripts/lib/forge-run.ts", "scripts/pibbi-setup", "scripts/setup-report.ts", "scripts/lock.ts",
		// checks, CI and lint configuration, and what they run
		"package.json", "package-lock.json", "tsconfig.json", "eslint.config.js", "biome.json", ".github/workflows/smoke.yml", ".pi/settings.json",
		"smoke.ts", "scripts/targeted-check.ts", "scripts/diff-coverage.ts", "scripts/changelog-verified.ts", "scripts/own-tmp.ts", "scripts/vendor-drift.ts",
		"tingfinn/main.go",
	];
	assert.deepEqual(paths.filter(urgentFor), []);
});

test("given a plain script or an ordinary configuration file, then an urgent fix may change it", () => {
	const paths = ["scripts/poll.sh", "themes/matte-black.json", "poll.toml", "config/poll.yaml", "config/poll.json"];
	assert.deepEqual(paths.filter((file) => !urgentFor(file)), []);
});

test("a removable part and a plain document may be changed", () => {
	const paths = ["extensions/jev.ts", "skills/productivity/teach/SKILL.md", "agents/Researcher.md", "prompts/to-spec.md", "vendor/pi-starship/index.ts", "docs/guide.md", "skills/productivity/README.md"];
	assert.deepEqual(paths.filter((file) => !urgentFor(file)), []);
});
