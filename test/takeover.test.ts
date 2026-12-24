import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's takeover.sh, the one-time move of a live run off the old org (#342), with herdr faked on PATH and the
// real mail.sh delivering into a temp state dir, where the old orchestrator's inbox is read back.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, "../skills/pibbi/herr-nilsson");
const SCRIPT = path.join(SKILL, "takeover.sh");
const ME = "herr-nilsson-x";
const OLD = "lille-gubben-x";

type Agent = { name: string; workspace_id?: string; tab_id?: string; pane_id?: string };

/** The old org's single board JSON, as the retired orchestrator last wrote it. */
const OLD_BOARD = {
	version: 1,
	repo: "o/x",
	updated_at: "2026-12-20T01:00:00Z",
	merge_mode: { mode: "safe-only", set_at: "2026-12-19" },
	waiting: [
		{ machine: "", tab: OLD, what: "approve the schema", since: "2026-12-20T00:00:00Z", pr: 43 },
		{ machine: "", tab: "spec7-owner", what: "stripe keys", since: "2026-12-20T00:30:00Z" },
	],
	upcoming: [{ what: "wizard: dns", waits_for: "spec7-owner PR #44 merged" }],
	kids: [
		{ name: "spec7-owner", role: "implementation", branch: "spec/7-snapshot", issue: 7, title: "Snapshot", state: "working", pr: 44 },
		{ name: "spec9-owner", role: "implementation", issue: 9, title: "Search", state: "working" },
		{ name: "grill-dns", role: "spec", title: "DNS", state: "grilling" },
		{ name: "kid-a", machine: "", issue: 5, title: "Dashboard", state: "working", pr: 43 },
	],
	owners: { "44": "lille-gubben", "45": "spec7-owner", "46": OLD },
	plan: [{ item: "Search (#9)" }, { item: "Land #44 once CI is green (#44)" }],
};

function run_() {
	const T = tmpDir("takeover-");
	const bin = path.join(T, "bin");
	const state = path.join(T, "state");
	const board = path.join(T, "board");
	const box = path.join(state, "herr-nilsson", "mail", OLD);
	for (const d of [bin, board, path.join(box, "new"), path.join(box, "tmp"), path.join(box, "cur")]) fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(box, "pane"), "w1:p2\n");
	const base = path.join(board, "o_x");
	const calls = path.join(T, "herdr.log");
	fs.writeFileSync(
		path.join(bin, "herdr"),
		`#!/usr/bin/env bash
case "$1 $2" in
  "agent list") [ -f "${T}/list-fail" ] && { echo "no server" >&2; exit 1; }; cat "${T}/agents.json" ;;
  "pane get") echo '{"id":"cli:pane:get","result":{"pane":{"pane_id":"w1:p2","tab_id":"w1:t2","workspace_id":"w1"},"type":"pane_info"}}' ;;
  *) printf '%s\\n' "$*" >>"${calls}" ;;
esac
`,
		{ mode: 0o755 },
	);
	const agents = (list: Agent[]) =>
		fs.writeFileSync(path.join(T, "agents.json"), JSON.stringify({ result: { agents: list.map((a) => ({ agent: "pi", workspace_id: "w1", tab_id: "w1:t3", pane_id: "w1:p3", ...a })) } }));
	agents([{ name: ME, tab_id: "w1:t1", pane_id: "w1:p1" }]);
	const run = (...args: string[]) => {
		const r = spawnSync("bash", [SCRIPT, ...args], {
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state },
			encoding: "utf8",
		});
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const herdr = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : []);
	const oldInbox = () =>
		fs
			.readdirSync(path.join(box, "new"))
			.sort()
			.map((f) => fs.readFileSync(path.join(box, "new", f), "utf8"));
	const json = (kind: string) => JSON.parse(fs.readFileSync(`${base}.${kind}.json`, "utf8"));
	const files = () => fs.readdirSync(board).sort();
	return { T, base, agents, run, herdr, oldInbox, json, files, writeOld: (b: object = OLD_BOARD) => fs.writeFileSync(`${base}.nilsson.json`, JSON.stringify(b)), listFails: () => fs.writeFileSync(path.join(T, "list-fail"), "") };
}

const prompts = (calls: string[]) => calls.filter((c) => c.startsWith("agent prompt "));

test("takeover.sh does nothing on a fresh run: no old orchestrator, no old board JSON", () => {
	const o = run_();
	const r = o.run(ME, o.base);
	assert.equal(r.code, 0, r.err);
	assert.equal(r.out, "");
	assert.deepEqual(o.herdr(), []);
	assert.deepEqual(o.files(), []);
});

test("takeover.sh retires a live old orchestrator, splits its board JSON and re-points each live session once", () => {
	const o = run_();
	o.writeOld();
	fs.writeFileSync(`${o.base}.md`, "# old ledger\n");
	o.agents([
		{ name: ME, tab_id: "w1:t1", pane_id: "w1:p1" },
		{ name: OLD, tab_id: "w1:t1", pane_id: "w1:p2" },
		{ name: "spec7-owner", pane_id: "w1:p7" },
		{ name: "spec12-owner", pane_id: "w1:p12" }, // started by the old org, not on its board
		{ name: "spec13-owner", workspace_id: "w2" }, // another repo's
		{ name: "kid-a", pane_id: "w1:p5" },
		{ name: "grill-dns", pane_id: "w1:p8" },
	]);
	const r = o.run(ME, o.base);
	assert.equal(r.code, 0, r.err);

	// 1-2: told to finish, waited for, its pane closed.
	assert.equal(o.oldInbox().length, 1);
	assert.match(o.oldInbox()[0], /^from herr-nilsson-x: takeover: .*Finish the step you are on/);
	const calls = o.herdr();
	assert.equal(calls[0], `agent wait ${OLD} --until working --timeout 30000`);
	assert.equal(calls[1], `agent wait ${OLD} --timeout 600000`);
	assert.equal(calls[2], "pane close w1:p2");

	// 3: the split. herr-nilsson's decisions; the dispatcher's sessions; the old orchestrator's PRs fall to herr-nilsson.
	const d = o.json("decisions");
	assert.equal(d.version, 1);
	assert.equal(d.repo, "o/x");
	assert.match(d.updated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
	assert.deepEqual(d.merge_mode, OLD_BOARD.merge_mode);
	assert.deepEqual(d.waiting, [{ ...OLD_BOARD.waiting[0], tab: ME }, OLD_BOARD.waiting[1]]);
	assert.deepEqual(d.upcoming, OLD_BOARD.upcoming);
	assert.deepEqual(d.plan, OLD_BOARD.plan);
	assert.deepEqual(d.adopted, [{ ...OLD_BOARD.kids[3], inbox: "kid-a" }]);
	assert.equal(d.goal, undefined, "the goal comes from the ledger at Start step 5");
	const s = o.json("sessions");
	assert.equal(s.version, 1);
	assert.equal(s.repo, "o/x");
	assert.deepEqual(s.kids, [
		{ ...OLD_BOARD.kids[0], inbox: "spec7-owner" },
		{ ...OLD_BOARD.kids[1], inbox: "spec9-owner" },
		OLD_BOARD.kids[2],
		{ name: "spec12-owner", role: "implementation", issue: 12, inbox: "spec12-owner", state: "working" },
	]);
	assert.deepEqual(s.owners, { "45": "spec7-owner" });
	assert.deepEqual(o.files(), ["o_x.decisions.json", "o_x.decisions.json.lock", "o_x.md", "o_x.nilsson.json.pre-takeover", "o_x.pre-takeover.md", "o_x.sessions.json", "o_x.takeover"]);

	// 4: each live implementation session (spec9-owner is gone: the dispatcher restarts it) and adopted session, once.
	const p = prompts(calls);
	assert.deepEqual(
		p.map((c) => c.split(" ")[2]),
		["spec7-owner", "spec12-owner", "kid-a"],
	);
	const mail = path.join(SKILL, "mail.sh");
	for (const name of ["spec7-owner", "spec12-owner"]) {
		const text = p.find((c) => c.startsWith(`agent prompt ${name} `)) ?? "";
		assert.match(text, /started by herr-nilsson-x/, "the inbox extension's after-compaction reminder matches it");
		assert.match(text, /a decision that is the user's you open yourself as a card \(ask_user_question\) in your own tab/);
		assert.doesNotMatch(text, /never ask or notify/);
		assert.ok(text.includes(`${mail} claim ${name}`), text);
		assert.ok(text.includes(`${mail} send ${ME} 'from ${name}: …'`), text);
		assert.ok(text.includes(path.resolve(SKILL, "../merge-train/ready-gate.sh")), text);
		assert.ok(text.includes(path.resolve(SKILL, "../../../prompts/implement-spec.md")), text);
		assert.match(text, /lille-gubben-x is retired/);
	}
	const kid = p.find((c) => c.startsWith("agent prompt kid-a ")) ?? "";
	assert.ok(kid.includes(`${mail} claim kid-a`), kid);
	assert.ok(kid.includes(path.resolve(SKILL, "../merge-train/ready-gate.sh")), kid);
	assert.match(r.out, /dispatch\.sh --approve <n>… only on their yes/);

	// A second Start with the old orchestrator still listed (its pane did not close) prompts nobody again.
	assert.equal(o.run(ME, o.base).code, 0);
	assert.equal(prompts(o.herdr()).length, 3);
	assert.deepEqual(o.json("decisions").plan, OLD_BOARD.plan);

	// Once it is gone and the old JSON is moved aside, Start finds nothing to take over.
	o.agents([{ name: ME, tab_id: "w1:t1", pane_id: "w1:p1" }]);
	const before = o.herdr().length;
	const again = o.run(ME, o.base);
	assert.equal(again.out, "");
	assert.equal(o.herdr().length, before);
});

test("takeover.sh splits an old board JSON left by an old orchestrator that already quit, keeping files that exist", () => {
	const o = run_();
	o.writeOld();
	const mine = { version: 1, repo: "o/x", goal: "ship it", merge_mode: { mode: "all", set_at: "2026-12-20" }, plan: [] };
	fs.writeFileSync(`${o.base}.decisions.json`, JSON.stringify(mine));
	const r = o.run(ME, o.base);
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.oldInbox(), []);
	assert.ok(!o.herdr().some((c) => c.startsWith("agent wait") || c.startsWith("pane close")));
	assert.deepEqual(o.json("decisions"), mine, "an existing decisions file wins");
	assert.match(r.out, /kept .*decisions\.json/);
	assert.deepEqual(
		o.json("sessions").kids.map((k: { name: string }) => k.name),
		["spec7-owner", "spec9-owner", "grill-dns"],
	);
	assert.ok(!fs.existsSync(`${o.base}.nilsson.json`));
});

test("takeover.sh writes the decisions file under the lock tingfinn's writers hold", async () => {
	const o = run_();
	o.writeOld();
	const [decisions, held] = [`${o.base}.decisions.json`, path.join(o.T, "held")];
	const mine = { version: 1, repo: "o/x", goal: "written while locked" };
	const writer = spawn("bash", ["-c", 'exec 9>"$1.lock"; flock 9; touch "$2"; sleep 1; printf %s "$3" >"$1"', "bash", decisions, held, JSON.stringify(mine)]);
	const done = new Promise((resolve) => writer.on("close", resolve));
	while (!fs.existsSync(held)) await new Promise((resolve) => setTimeout(resolve, 20));
	const r = o.run(ME, o.base);
	await done;
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.json("decisions"), mine, "takeover waited for the lock, then kept the other writer's file");
});

test("takeover.sh waits as long as --wait says, and fails without touching anything when herdr cannot list agents", () => {
	const o = run_();
	o.agents([
		{ name: ME, pane_id: "w1:p1" },
		{ name: OLD, pane_id: "w1:p2" },
	]);
	assert.equal(o.run(ME, o.base, "--wait", "60").code, 0);
	assert.equal(o.herdr()[1], `agent wait ${OLD} --timeout 60000`);
	assert.ok(fs.existsSync(`${o.base}.sessions.json`), "a live old orchestrator without a board JSON still yields the board files");

	const f = run_();
	f.writeOld();
	f.listFails();
	const r = f.run(ME, f.base);
	assert.equal(r.code, 1);
	assert.match(r.err, /herdr agent list/);
	assert.deepEqual(f.files(), ["o_x.nilsson.json"]);
});

test("takeover.sh refuses bad arguments with exit 2", () => {
	const o = run_();
	assert.equal(o.run(ME).code, 2);
	assert.equal(o.run("someone-x", o.base).code, 2);
	assert.equal(o.run(ME, o.base, "--wait", "soon").code, 2);
});
