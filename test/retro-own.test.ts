// The automatic retro's script: fixes without a card, and loops.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
	assert.deepEqual(b.marked(), []);
	const state = b.read();
	assert.equal(state.suggestion, undefined, "no card");
	assert.equal(state.own[0].issue, 430, "listed on the next card");
	assert.equal(state.changes[0].issue, 430, "measured like any other");
});

test("given a change both models call urgent, then it is filed at once, and marked next", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [urgentFix()] }, verdicts("urgent"));
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.filed(), 1);
	assert.deepEqual(b.marked(), [430]);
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
function proposeAll(b: ReturnType<typeof ownBox>, list: { title: string }[], own: string, ...more: object[]) {
	assert.ok(list.length <= 10, "ten candidates are kept, the card among them");
	twice(b);
	b.at(3);
	b.reply({ candidates: list }, { agree: true, verdicts: list.map((_, i) => ({ n: i + 1, agree: true, own })) }, ...more);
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
		{ fix: "Disable the bang-panel extension." },
		{ fix: "Switch the bang-panel extension off." },
		{ fix: "Unload bang-panel." },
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
		{ fix: "Bring back the bang-panel extension: disabling it broke the card." },
		{ fix: "Remove the line about bang-panel from the README." },
		{ fix: "Remove the todo comment in the worktree docs." },
		{ fix: "Delete the second sentence of the wait-what skill." },
		{ fix: "Remove the bang-panel skill's stale paragraph." },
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

/** Runs a second small fix, with the first one's issue and the open pull requests as given. */
function secondSmallFix(b: ReturnType<typeof ownBox>, labels: { name: string }[] = [], prs: object[] = []) {
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", labels, body: "The first fix." }));
	fs.writeFileSync(path.join(b.T, "prs.json"), JSON.stringify(prs));
	const other = { detail: "npm run typechek", error: "error: Missing script Command exited with code 1" };
	b.record({ ...other, session: "s3", at: 4 }, { ...other, session: "s4", at: 4 });
	b.at(5);
	b.reply({ candidates: [smallFix({ title: "Name the right script", edits: [{ file: "README.md", kind: "name", old: "bun run typechek", new: "bun run typecheck" }] })] }, verdicts("small"));
	return b.retro();
}

test("a second small fix joins the issue no session has started on", () => {
	const b = ownBox();
	twice(b);
	b.at(3);
	b.reply({ candidates: [smallFix()] }, verdicts("small"));
	assert.equal(b.retro().code, 0);
	const r = secondSmallFix(b);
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

for (const [how, labels, prs] of [
	["has a session's mark", [{ name: "on:box" }], []],
	["has an open pull request that closes it", [], [{ headRefName: "links", closingIssuesReferences: [{ number: 430 }] }]],
	["has an open pull request from its branch", [], [{ headRefName: "430-small-fixes", closingIssuesReferences: [] }]],
] as const) {
	test(`a small fix gets an issue of its own when the gathering one ${how}`, () => {
		const b = ownBox();
		twice(b);
		b.at(3);
		b.reply({ candidates: [smallFix()] }, verdicts("small"));
		assert.equal(b.retro().code, 0);
		const r = secondSmallFix(b, [...labels], [...prs]);
		assert.equal(r.code, 0, r.err);
		assert.equal(b.filed(), 2);
		assert.doesNotMatch(b.body(), /# Also:/);
	});
}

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
		"./extensions/bang-panel.ts", "/extensions/bang-panel.ts", "extensions/bang-panel/../verify-gate/index.ts", "../README.md", "docs//guide.md", "~/notes.md", "docs\\guide.md",
		"Extensions/Verify-Gate/index.ts", "SKILLS/Engineering/TDD/notes.md", "Agents/SpecReviewer.MD",
		"./scripts/poll.sh", "scripts/../package.json", "Scripts/Slots.ts", "Package.JSON", "skills/LICENSE", "extensions/tool-rows.ts", "extensions/settings-file.ts", ".pi/skills/misc/SKILL.md",
	];
	assert.deepEqual(paths.filter(urgentFor), []);
});

test("given a file of no part that a protected part, the checks or the retro's limits rest on, then the fix is a card", () => {
	const paths = [
		// run or imported by a protected extension, skill or agent, or by what those run
		"scripts/slots.ts", "scripts/slot-line.ts", "scripts/named-locks.ts", "scripts/work-order.ts",
		"scripts/bin/forge", "scripts/lib/forge-run.ts", "scripts/pibbi-setup", "scripts/setup-report.ts", "scripts/lock.ts",
		// checks, CI and lint configuration, and what they run
		"package.json", "package-lock.json", "tsconfig.json", "eslint.config.js", "biome.json", ".github/workflows/smoke.yml", ".pi/settings.json",
		"smoke.ts", "scripts/targeted-check.ts", "scripts/diff-coverage.ts", "scripts/changelog-verified.ts", "scripts/own-tmp.ts", "scripts/vendor-drift.ts",
		"tmp-clean/main.go",
	];
	assert.deepEqual(paths.filter(urgentFor), []);
});

test("given a plain script or an ordinary configuration file, then an urgent fix may change it", () => {
	const paths = ["scripts/poll.sh", "themes/matte-black.json", "poll.toml", "config/poll.yaml", "config/poll.json"];
	assert.deepEqual(paths.filter((file) => !urgentFor(file)), []);
});

test("given a word the path list shares, in the proposal's text, then the fix is a card", () => {
	const fix = (what: string) => ownFix(urgentFix({ what, files: ["scripts/poll.sh"] }), "o/Pibbi", false);
	for (const word of ["prod", "passwords", "passphrase", "invoices", "payments", "databases", "secrets"]) assert.equal(fix(`The poll reads ${word}.`), undefined, word);
	assert.ok(fix("The poll burns tokens."));
});

test("a removable part and a plain document may be changed", () => {
	const paths = ["extensions/bang-panel.ts", "skills/productivity/teach/SKILL.md", "agents/Researcher.md", "prompts/to-spec.md", "vendor/pi-starship/index.ts", "docs/guide.md", "skills/productivity/README.md"];
	assert.deepEqual(paths.filter((file) => !urgentFor(file)), []);
});

/** Made-up files of a product: each is on #610's card list by its name. */
const LIVE = [
	"infra/tofu/edge_firewall.tf", "infra/tofu/db.tf", "infra/tofu/bucket_storage.tf", "scripts/prune-backups.sh", "scripts/fix_rows.sql", ".githooks/pre-push",
];

test("given infrastructure, stored data, access or a git hook by its name, then the fix is a card", () => {
	const paths = [
		...LIVE,
		// one for each thing the lists name
		"infrastructure/notes.txt", "Terraform/main.json", "tofu/plan.sh", "modules/x.tf", "env/prod.tfvars", "packer/x.hcl", "docker/entry.sh", "Dockerfile", "compose.yaml",
		"docker-compose.yml", "k8s/app.yaml", "kube/app.yaml", "kubernetes/app.yaml", "kustomization.yaml", "helm/values.yaml", "ansible/site.yml", "playbooks/site.yml",
		"systemd/poll.conf", "units/poll.service", "units/poll.timer", "units/poll.socket", "db/schema.sql", "cache.sqlite", "scripts/database-reset.sh", "scripts/backup-poll.sh",
		"scripts/dump.sh", "config/storage.yaml", "scripts/firewall-poll.sh", "ssh/config", "sshd_config", "gpg/agent.conf", "iam/roles.json", "keys/x.json", "server.key",
		"server.pem", "ca.crt", "id.pub", "certs/x.conf", "scripts/certificate.sh", ".husky/x", "git-hooks/x", "hooks/x.sh", "scripts/pre-commit", "scripts/post-merge", "commit-msg",
	];
	assert.deepEqual(paths.filter(urgentFor), []);
});

/** Some words of each of #610's categories. */
const CARD_WORDS = [
	"approval", "budget", "limit",
	"prod", "production", "release", "rollout", "rollback", "publish", "staging", "environment",
	"cluster", "server", "network", "dns", "host", "proxy", "k8s",
	"access", "user", "member", "role", "permission", "policy", "acl", "sudo", "login", "session", "oauth", "sso", "admin",
	"password", "passwd", "key", "cert", "pem", "vault", "token", "secret",
	"account", "tenant", "customer",
	"database", "db", "postgres", "mysql", "sqlite", "redis", "schema", "seed", "snapshot", "restore", "retention", "bucket",
	"billing", "payment", "invoice", "subscription", "price", "quota", "cost",
	"githook", "husky", "precommit",
	"ci", "workflow", "pipeline", "check", "lint", "gate", "verify", "coverage",
];

/** Words of the table that a name may also write apart, in the capitals each part has of its own. */
const CARD_COMPOUNDS = [
	"git hook", "pre commit", "pre push", "pre rebase", "pre receive", "post commit", "post merge", "post checkout", "post receive", "commit msg",
	"My SQL", "Postgre SQL", "Mongo DB", "sign up", "roll back", "roll out", "key store", "key ring", "type check", "back up", "fire wall", "work flow",
];

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);
const plural = (word: string) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : word.endsWith("ss") ? `${word}es` : `${word}s`);

/** `word` in each way a file name writes it, its parts together and apart; a plural need not be English. */
function written(word: string): string[] {
	const own = word.split(" ");
	const parts = own.map((part) => part.toLowerCase());
	const one = parts.join("");
	const [up, cap, many] = [one.toUpperCase(), capital(one), plural(one)];
	const forms = [
		`zz/poll-${one}.sh`, `zz/${one}_poll.sh`, `zz/poll${cap}.ts`, `zz/${one}Poll.ts`, `zz/${cap}Poll.ts`, `zz/POLL_${up}.ts`, `zz/${up}Poll.ts`,
		`zz/${one}2.ts`, `zz/${many}.json`, `zz/poll${cap}s.ts`, `zz/${up}s.txt`, `${one}/poll.sh`,
	];
	if (parts.length === 1) return forms;
	const [kebab, snake, pascal, mixed] = [parts.join("-"), parts.join("_"), parts.map(capital).join(""), own.map(capital).join("")];
	const camel = parts[0] + parts.slice(1).map(capital).join("");
	return [
		...forms,
		`zz/poll-${kebab}.sh`, `zz/install-${plural(kebab)}.sh`, `zz/${snake}.sh`, `zz/POLL_${snake.toUpperCase()}.ts`, `zz/${camel}.ts`, `zz/poll${pascal}.ts`,
		`zz/${pascal}s.ts`, `zz/poll${mixed}.ts`, `zz/${mixed}Poll.ts`, `zz/${kebab}2.ts`, `${kebab}/poll.sh`,
	];
}

test("given a word of #610's categories in a path, however it is written, then the fix is a card", () => {
	assert.deepEqual([...CARD_WORDS, ...CARD_COMPOUNDS].flatMap(written).filter(urgentFor), []);
	const spelled = ["zz/install-git-hooks.sh", "zz/git-hook.sh", "zz/gitHook.ts", "zz/install-pre-commit.sh", "zz/pollMySQL.ts", "zz/poll-sql.sh"];
	assert.deepEqual(spelled.filter(urgentFor), []);
	const contained = ["product", "reproduce", "accessory", "keyboard", "monkey", "dbl", "hostile", "userland", "tokenizer", "circle", "checkerboard", "seedling"];
	const others = contained.flatMap((word) => [`zz/${word}.sh`, `zz/poll-${word}.ts`, `zz/poll${word[0].toUpperCase()}${word.slice(1)}.ts`]);
	// words are joined within one segment only
	others.push("zz/git/hook.sh", "scripts/poll.sh", "scripts/changelog-join.ts");
	assert.deepEqual(others.filter(urgentFor), others);
	assert.deepEqual(["zz/prod.md", "docs/userAccounts.md"].filter(urgentFor), ["zz/prod.md", "docs/userAccounts.md"]);
});

test("given test code, then the fix is a card: tests are checks, and documentation among them is not", () => {
	const tests = [
		"test/poll.ts", "tests/poll.sh", "src/__tests__/poll.ts", "lib/Test/data.txt", "src/poll.test.ts", "src/poll.spec.js", "pkg/poll_test.go", "gate/ready.cases.sh",
	];
	assert.deepEqual(tests.filter(urgentFor), []);
	const others = ["test/README.md", "tests/how-to.md", "src/poll.spec.md", "scripts/contest/poll.sh", "src/latest.ts", "src/testing.ts", "scripts/cases.sh"];
	assert.deepEqual(others.filter(urgentFor), others);
});

/** `ownFix` of an urgent fix of `file`, as the box's machine answers it. */
function inBox(b: ReturnType<typeof ownBox>, repo: string, file: string) {
	const before = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
	Object.assign(process.env, { HOME: path.join(b.T, "home"), PI_CODING_AGENT_DIR: path.join(b.T, "agent") });
	try {
		return ownFix(urgentFix({ files: [file] }), repo, false);
	} finally {
		Object.assign(process.env, before);
	}
}

const passing = (b: ReturnType<typeof ownBox>, repo: string, files: string[]) => files.filter((file) => inBox(b, repo, file));

function put(root: string, files: Record<string, string>) {
	for (const [file, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), text);
	}
}

const git = (dir: string, ...args: string[]) => assert.equal(spawnSync("git", ["-C", dir, ...args]).status, 0, args.join(" "));

/** Links the agent dir's `name` to a file or directory of a checkout, as dotfiles are linked. */
const linkIntoAgent = (b: ReturnType<typeof ownBox>, name: string, target: string) => fs.symlinkSync(target, path.join(b.T, "agent", name));

test("given a product repo, then only what an unprotected part of it names or imports may be changed", () => {
	const b = ownBox();
	// helpers a skill runs, each with a test in one layout
	const layouts = ["test/poll.sh", "tests/poll.sh", "src/__tests__/poll.ts", "src/poll.test.ts", "src/poll.spec.ts", "pkg/poll_test.go", "gate/poll.cases.sh"];
	const helpers = layouts.map((_, i) => `scripts/helper-${i}.sh`);
	const scripts = ["scripts/wait-ready.sh", "scripts/lib/poll.ts", "scripts/lib/pick/index.ts", "scripts/tdd-run.sh", "scripts/both.sh", "scripts/never.sh", "src/app.ts", ".pi/skills/teach/beside.sh"];
	put(b.repo, {
		...Object.fromEntries([...scripts, ...helpers, ...LIVE, "config/poll.yaml"].map((file) => [file, "x\n"])),
		...Object.fromEntries(layouts.map((file, i) => [file, `${helpers[i]}\n`])),
		"src/app.ts": "// scripts/never.sh\n",
		".pi/skills/teach/SKILL.md": `Run scripts/wait-ready.sh, then scripts/both.sh. Never ${LIVE.join(" or ")}. See https://example.com/src/app.ts. Then ${helpers.join(" ")}.\n`,
		".pi/extensions/bang-panel.ts": 'import "../../scripts/lib/poll";\nimport "../../scripts/lib/pick";\n',
		".pi/skills/tdd/SKILL.md": "Run scripts/tdd-run.sh and scripts/both.sh.\n",
		// no part, so what it names stays a card
		"docs/run.md": "Run scripts/never.sh.\n",
	});
	linkIntoAgent(b, "above", path.join(b.T, "home", "repos"));
	assert.deepEqual(passing(b, "o/x", [...scripts, ...helpers, ...LIVE, "config/poll.yaml", "scripts/new.sh"]), ["scripts/wait-ready.sh", "scripts/lib/poll.ts", "scripts/lib/pick/index.ts", ".pi/skills/teach/beside.sh", ...helpers]);
});

test("given dotfiles the agent dir is linked into, then only files of the setup may be changed", () => {
	const b = ownBox();
	const dots = b.other;
	put(dots, {
		"pi/.pi/agent/conf/poll.yaml": "x\n",
		"shared/RULES.md": "x\n",
		"shared/one.conf": "x\n",
		"shell/poll.conf": "x\n",
		"pi/.pi/agent/conf/ignored.yaml": "x\n",
		"pi/.pi/agent/conf/gone.yaml": "x\n",
		".gitignore": "ignored.yaml\n",
	});
	linkIntoAgent(b, "conf", path.join(dots, "pi/.pi/agent/conf"));
	linkIntoAgent(b, "one.conf", path.join(dots, "shared/one.conf"));
	linkIntoAgent(b, "nowhere", path.join(b.T, "gone"));
	git(dots, "add", "pi/.pi/agent/conf/gone.yaml");
	fs.rmSync(path.join(dots, "pi/.pi/agent/conf/gone.yaml"));
	const files = ["pi/.pi/agent/conf/poll.yaml", "shared/one.conf", "shell/poll.conf", "pi/.pi/agent/conf/ignored.yaml", "pi/.pi/agent/conf/new.yaml", "pi/.pi/agent/conf/gone.yaml"];
	assert.deepEqual(passing(b, "o/tools", files), ["pi/.pi/agent/conf/poll.yaml", "shared/one.conf"]);

	// the whole agent dir a link: everything below where it really is
	const c = ownBox();
	const real = path.join(c.other, "pi/.pi/agent");
	fs.mkdirSync(path.dirname(real), { recursive: true });
	fs.renameSync(path.join(c.T, "agent"), real);
	fs.symlinkSync(real, path.join(c.T, "agent"));
	put(c.other, { "pi/.pi/agent/deep/er/poll.yaml": "x\n", "shell/poll.conf": "x\n" });
	assert.deepEqual(passing(c, "o/tools", ["pi/.pi/agent/deep/er/poll.yaml", "shell/poll.conf"]), ["pi/.pi/agent/deep/er/poll.yaml"]);
});

/** Dotfiles whose protected extension names links that lead inside and outside the checkout, and a submodule. */
function linkedDots() {
	const b = ownBox();
	const dots = b.other;
	const conf = (name: string) => `pi/.pi/agent/conf/${name}.yaml`;
	const outside = path.join(b.T, "elsewhere");
	put(outside, { "run.sh": "cat from-outside.yaml\n", "deeper/more.sh": "cat from-deeper.yaml\n" });
	put(dots, {
		...Object.fromEntries(["poll", "from-held", "from-inside", "from-outside", "from-deeper", "from-module", "from-nested", "from-file"].map((name) => [conf(name), "x\n"])),
		"pi/.pi/agent/extensions/verify-gate.ts": "// runs helpers, outside-tools, module, nested, alias.sh, lost and empty\n",
		"lib/stuff/run.sh": "cat from-inside.yaml\n",
		"lib/held/run.sh": "cat from-held.yaml\n",
		"lib/real.sh": "cat from-file.yaml\n",
		"pi/.pi/agent/module/run.sh": "cat from-module.yaml\n",
		"pi/.pi/agent/nested/run.sh": "cat from-nested.yaml\n",
	});
	for (const name of ["empty", "idle"]) fs.mkdirSync(path.join(dots, "pi/.pi/agent", name), { recursive: true });
	git(path.join(dots, "pi/.pi/agent/nested"), "init", "-q");
	fs.mkdirSync(path.join(dots, "pi/.pi/agent/skills"));
	const links = { "skills/held": "../../../../lib/held", helpers: "../../../lib/stuff", "outside-tools": outside, "alias.sh": "../../../lib/real.sh", lost: path.join(b.T, "gone"), unnamed: path.join(b.T, "gone-too"), "same.yaml": "conf/poll.yaml" };
	for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(dots, "pi/.pi/agent", name));
	// a link inside a linked directory, back to it
	fs.symlinkSync(".", path.join(outside, "again"));
	git(dots, "add", "pi/.pi/agent/extensions", ...Object.keys(links).map((name) => `pi/.pi/agent/${name}`));
	for (const name of ["module", "empty", "idle"]) git(dots, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},pi/.pi/agent/${name}`);
	linkIntoAgent(b, "tree", path.join(dots, "pi/.pi/agent"));
	return { b, dots, conf };
}

test("given links to directories and submodules, then what lies behind them is read and a fix may not go through them", () => {
	const { b, conf } = linkedDots();
	const cards = ["from-held", "from-inside", "from-outside", "from-deeper", "from-module", "from-nested", "from-file"].map(conf);
	const through = ["pi/.pi/agent/helpers/run.sh", "pi/.pi/agent/helpers/new.sh", "pi/.pi/agent/helpers", "pi/.pi/agent/alias.sh", "pi/.pi/agent/same.yaml", "pi/.pi/agent/module", "pi/.pi/agent/idle", "pi/.pi/agent/conf", "lib/stuff/run.sh", "pi/.pi/agent/conf/poll.yaml/x"];
	assert.deepEqual(passing(b, "o/tools", [conf("poll"), ...cards, ...through]), [conf("poll")]);
});

test("given a part's file that cannot be read, then every file of no part is a card", { skip: process.getuid?.() === 0 }, () => {
	const b = ownBox();
	put(b.other, { "pi/conf.yaml": "x\n", "pi/extensions/verify-gate.ts": "//\n" });
	linkIntoAgent(b, "tree", path.join(b.other, "pi"));
	fs.chmodSync(path.join(b.other, "pi/extensions/verify-gate.ts"), 0);
	assert.equal(inBox(b, "o/tools", "pi/conf.yaml"), undefined);
});

test("given a linked directory too large to read, then every file of no part is a card", () => {
	const b = ownBox();
	const huge = path.join(b.T, "huge");
	put(huge, Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`${i}`, ""])));
	put(b.other, { "pi/conf.yaml": "x\n", "pi/extensions/verify-gate.ts": "// huge\n" });
	fs.symlinkSync(huge, path.join(b.other, "pi/huge"));
	linkIntoAgent(b, "tree", path.join(b.other, "pi"));
	assert.equal(inBox(b, "o/tools", "pi/conf.yaml"), undefined);
});

test("given no way to find out whether a file may be changed, then the fix is a card, neither dropped nor a failed run", () => {
	const b = ownBox();
	const settings = path.join(b.T, "agent", "settings.json");
	const set = JSON.parse(fs.readFileSync(settings, "utf8"));
	set.pibbi.retroRepos.push("o/fine", "o/ghost", "o/broken", "o/gone");
	fs.writeFileSync(settings, JSON.stringify(set));
	/** A checkout whose one config file is of the setup, so it would pass. */
	const checkout = (name: string) => {
		const dir = path.join(b.T, "home", "repos", name);
		git(b.T, "init", "-q", dir);
		git(dir, "remote", "add", "origin", `git@github.com:o/${name}.git`);
		put(dir, { "pi/conf.yaml": "x\n", "pi/extensions/verify-gate.ts": "//\n" });
		git(dir, "add", ".");
		linkIntoAgent(b, `tree-${name}`, path.join(dir, "pi"));
		return dir;
	};
	checkout("fine");
	fs.writeFileSync(path.join(checkout("broken"), ".git", "index"), "no index");
	fs.rmSync(path.join(checkout("gone"), "pi/extensions/verify-gate.ts"));
	assert.ok(inBox(b, "o/fine", "pi/conf.yaml"));
	assert.deepEqual(["o/broken", "o/gone"].map((repo) => inBox(b, repo, "pi/conf.yaml")), [undefined, undefined]);
	// none passes, so whichever a run takes first would show as filed
	for (const repo of ["o/broken", "o/gone"]) {
		const list = [urgentFix({ title: `Stop the poll of ${repo}`, repo, files: ["pi/conf.yaml"] })];
		const c = b.read();
		fs.writeFileSync(b.state, JSON.stringify({ ...c, suggestion: undefined, candidates: [] }));
		assert.deepEqual(proposeAll(b, list, "urgent"), [list[0].title]);
	}
	assert.equal(b.filed(), 0);
	// a covered repo with no checkout here is offered to no run, so the lookup is asked itself
	assert.equal(inBox(b, "o/ghost", "pi/conf.yaml"), undefined);
});
