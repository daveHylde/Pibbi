import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's start.sh against a fake herdr first on PATH: one tab per <dir>/<pane>.json, a session file written
// with the first user message as pi does, and faults taken from <dir>/faults.json, each used up as it happens.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../skills/pibbi/herr-nilsson/start.sh");

const FAKE_HERDR = `#!/usr/bin/env node
const fs = require("node:fs");
const T = process.env.FAKE;
const [group, verb, ...args] = process.argv.slice(2);
if (verb !== "get" && verb !== "list") fs.appendFileSync(T + "/calls.log", [group, verb, ...args].join(" ") + "\\n");
const flag = (name) => args[args.indexOf(name) + 1];
const file = (pane) => T + "/" + pane + ".pane";
const load = (pane) => JSON.parse(fs.readFileSync(file(pane), "utf8"));
const save = (p) => { fs.writeFileSync(file(p.pane) + process.pid, JSON.stringify(p)); fs.renameSync(file(p.pane) + process.pid, file(p.pane)); };
const panes = () => fs.readdirSync(T).filter((f) => f.endsWith(".pane")).map((f) => load(f.slice(0, -5)));
const find = (t) => panes().find((p) => p.agent && (p.pane === t || p.name === t));
const use = (fault) => {
  const faults = fs.existsSync(T + "/faults.json") ? JSON.parse(fs.readFileSync(T + "/faults.json", "utf8")) : {};
  if (!(faults[fault] > 0)) return false;
  faults[fault]--;
  fs.writeFileSync(T + "/faults.json", JSON.stringify(faults));
  return true;
};
const fail = (code, message) => { console.error(JSON.stringify({ error: { code, message } })); process.exit(1); };
const out = (result) => console.log(JSON.stringify({ result }));
// What is due by now: a slow turn shows up, its message written to the session file.
const settle = (p) => {
  if (p.due && Date.now() >= p.due) {
    fs.writeFileSync(p.session, '{"type":"message","message":{"role":"user","content":' + JSON.stringify(p.prompt) + "}}\\n", { flag: "a" });
    delete p.due;
    save(p);
  }
  return p;
};
const view = (p) => ({ agent: "pi", name: p.name, pane_id: p.pane, tab_id: p.tab, workspace_id: "w1", agent_status: p.booting > 0 ? "unknown" : p.status,
  ...(p.session ? { agent_session: { kind: "path", value: p.session } } : {}) });

if (group === "tab" && verb === "create") {
  let n = 1;
  for (; ; n++) try { fs.mkdirSync(T + "/slot" + n); break; } catch {}
  save({ pane: "w1:p" + n, tab: "w1:t" + n, label: flag("--label"), cwd: flag("--cwd") });
  out({ tab: { tab_id: "w1:t" + n }, root_pane: { pane_id: "w1:p" + n } });
} else if (group === "tab" && verb === "close") {
  if (use("close-fails")) fail("tab_busy", "cannot close");
  for (const p of panes()) if (p.tab === args[0]) fs.rmSync(file(p.pane));
} else if (group === "agent" && verb === "list") {
  out({ agents: panes().filter((p) => p.agent).map(view) });
} else if (group === "agent" && verb === "get") {
  const p = find(args[0]);
  if (!p) fail("agent_not_found", "agent target " + args[0] + " not found");
  settle(p);
  out({ agent: view(p) });
  if (p.booting > 0) { p.booting--; save(p); }
} else if (group === "agent" && verb === "start") {
  const [name] = args;
  if (use("start-fails")) fail("agent_start_failed", "pane is not at a shell prompt");
  if (panes().some((p) => p.agent && p.name === name)) fail("agent_name_taken", "agent name " + name + " is already used");
  const p = load(flag("--pane"));
  Object.assign(p, { agent: true, name, status: "idle", booting: use("not-ready") ? 3 : 0, session: use("no-session") ? undefined : T + "/" + p.pane + ".jsonl" });
  save(p);
} else if (group === "agent" && verb === "rename") {
  const p = find(args[0]);
  if (!p || use("rename-fails")) fail("agent_not_found", "no such agent");
  p.name = args[1];
  save(p);
} else if (group === "agent" && verb === "prompt") {
  const [target, prompt] = args;
  const p = find(target);
  if (!p || use("agent-not-ready")) fail("agent_not_ready", "agent " + target + " is not an active named agent");
  if (p.booting > 0) fs.appendFileSync(T + "/early.log", "prompted before ready\\n");
  p.prompt = prompt;
  if (use("agent-dies")) p.agent = false;
  else if (!use("prompt-lost")) {
    if (use("stays-working")) p.status = "working";
    else { p.status = "done"; p.due = Date.now() + (use("slow") ? 800 : 0); }
  }
  if (use("name-lost")) delete p.name;
  save(p);
}
`;

function fleet() {
	const T = tmpDir("start-");
	const bin = path.join(T, "bin");
	const state = path.join(T, "state");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "herdr"), FAKE_HERDR, { mode: 0o755 });
	for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/o/x.git"]]) spawnSync("git", args, { cwd: T });
	const record = path.join(state, "herr-nilsson", "dispatch", "o_x.approvals.json");
	fs.mkdirSync(path.dirname(record), { recursive: true });
	const approve = (...issues: number[]) => fs.writeFileSync(record, JSON.stringify({ version: 1, repo: "o/x", entries: issues.map((issue) => ({ issue, approved: "2026-12-20T08:00:00.000Z", how: "test" })) }));
	approve(7, 8);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: T, XDG_STATE_HOME: state, PIBBI_START_WAIT: "2" };
	const run = (name = "spec7-owner", prompt = "do it") =>
		new Promise<{ code: number | null; err: string }>((done) => {
			const child = spawn("bash", [SCRIPT, name, "w1", "#7 Search", prompt, T], { env });
			let err = "";
			child.stderr.on("data", (d) => (err += d));
			child.on("close", (code) => done({ code, err }));
		});
	const fault = (faults: Record<string, number>) => fs.writeFileSync(path.join(T, "faults.json"), JSON.stringify(faults));
	const calls = (prefix = "") => (fs.existsSync(path.join(T, "calls.log")) ? fs.readFileSync(path.join(T, "calls.log"), "utf8").trim().split("\n") : []).filter((c) => c.startsWith(prefix));
	const panes = () => fs.readdirSync(T).filter((f) => f.endsWith(".pane")).map((f) => JSON.parse(fs.readFileSync(path.join(T, f), "utf8")));
	// How often each session got a user message.
	const messages = () => fs.readdirSync(T).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(path.join(T, f), "utf8").trim().split("\n").length);
	const mark = (name: string, expires: number) => {
		fs.mkdirSync(path.join(state, "pibbi", "restarting"), { recursive: true });
		fs.writeFileSync(path.join(state, "pibbi", "restarting", `${name}.json`), JSON.stringify({ name, expires }));
	};
	return { T, run, fault, calls, panes, messages, mark, approve, record };
}

test("start.sh starts no implementation session David has not approved (#686)", async () => {
	const o = fleet();
	const refused = async (name: string, message: RegExp) => {
		const r = await o.run(name);
		assert.equal(r.code, 1, r.err);
		assert.match(r.err, message);
		assert.deepEqual(o.calls(), []);
	};
	await refused("spec9-owner", /^refused: David has not approved the start of #9/);
	await refused("spec9-tools-owner", /#9/);
	fs.writeFileSync(o.record, "{");
	await refused("spec7-owner", /^refused: .*is not an approval record/s);
	fs.rmSync(o.record);
	await refused("spec7-owner", /has not approved/);
	assert.equal((await o.run("grill-search")).code, 0, "another session needs no yes");
});

test("start.sh lets an unapproved spec<n>-owner through only while the dispatcher is starting the proposal of exactly that issue (#686)", async () => {
	const o = fleet();
	const proposal = o.record.replace(".approvals.json", ".proposal.json");
	for (const text of ["{", "{}", '{"issue":9}', '{"issue":8,"starting":true}', '{"issue":"9","starting":true}']) {
		fs.writeFileSync(proposal, text);
		const r = await o.run("spec9-owner");
		assert.equal(r.code, 1, text);
		assert.match(r.err, /has not approved the start of #9/, text);
	}
	fs.writeFileSync(proposal, '{"issue":9,"starting":true}');
	assert.equal((await o.run("spec9-tools-owner")).code, 1, "the name the dispatcher gives, no other");
	assert.deepEqual(o.calls(), []);
	const r = await o.run("spec9-owner");
	assert.equal(r.code, 0, r.err);
});

test("start.sh opens a tab without focus, starts the agent, prompts it once and succeeds when the turn is in the session file", async () => {
	const o = fleet();
	const r = await o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.calls(), [
		`tab create --workspace w1 --cwd ${o.T} --label #7 Search --no-focus`,
		"agent start spec7-owner --kind pi --pane w1:p1 -- --mcp-project-servers allow",
		"agent prompt spec7-owner do it",
	]);
	assert.deepEqual(o.messages(), [1], "a turn that was over at once still counts");
});

test("start.sh waits for an agent that is not ready at first, and takes a working agent as a begun turn", async () => {
	const o = fleet();
	o.fault({ "not-ready": 1, "stays-working": 1 });
	const r = await o.run();
	assert.equal(r.code, 0, r.err);
	assert.ok(!fs.existsSync(path.join(o.T, "early.log")));
	assert.equal(o.calls("agent prompt").length, 1);
});

test("start.sh sends again when herdr says agent_not_ready or the prompt is lost, in the same session", async () => {
	for (const fault of ["agent-not-ready", "prompt-lost"]) {
		const o = fleet();
		o.fault({ [fault]: 1 });
		const r = await o.run();
		assert.equal(r.code, 0, `${fault}: ${r.err}`);
		assert.equal(o.calls("agent prompt").length, 2);
		assert.equal(o.calls("tab create").length, 1);
		assert.deepEqual(o.messages(), [1], "one user message");
	}
});

test("start.sh never sends a prompt twice that ran but was slow to show", async () => {
	const o = fleet();
	o.fault({ slow: 1 });
	const r = await o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.calls("agent prompt").length, 1);
});

test("start.sh neither resends nor closes when it cannot tell whether the prompt ran", async () => {
	const o = fleet();
	o.fault({ "no-session": 1 });
	const r = await o.run();
	assert.equal(r.code, 1);
	assert.match(r.err, /^turn: no turn began within 2s of the prompt \(a turn has begun or may have: the session is left in tab w1:t1\)\n$/);
	assert.equal(o.calls("agent prompt").length, 1);
	assert.equal(o.calls("tab close").length, 0);
});

test("start.sh renames a session that lost its name, and leaves a begun one it cannot rename", async () => {
	const o = fleet();
	o.fault({ "name-lost": 1 });
	const r = await o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.panes()[0].name, "spec7-owner");
	assert.equal(o.calls("agent prompt").length, 1);

	const bad = fleet();
	bad.fault({ "name-lost": 1, "rename-fails": 9 });
	const failed = await bad.run();
	assert.equal(failed.code, 1);
	assert.match(failed.err, /^name: a turn began, but the agent in pane w1:p1 is not named spec7-owner .*session is left in tab w1:t1/);
	assert.equal(bad.calls("tab close").length, 0);
});

test("start.sh tries once more in a fresh tab when the start fails, and after two failures leaves no tab", async () => {
	const once = fleet();
	once.fault({ "start-fails": 1 });
	const r = await once.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(once.panes().length, 1);

	const twice = fleet();
	twice.fault({ "start-fails": 2 });
	const failed = await twice.run();
	assert.equal(failed.code, 1);
	assert.match(failed.err, /^agent start: .*pane is not at a shell prompt/);
	assert.deepEqual(
		twice.calls().map((c) => c.split(" ").slice(0, 2).join(" ")),
		["tab create", "agent start", "tab close", "tab create", "agent start", "tab close"],
		"the second tab only once the first is closed",
	);
	assert.deepEqual(twice.panes(), []);

	const stuck = fleet();
	stuck.fault({ "start-fails": 1, "close-fails": 1 });
	const left = await stuck.run();
	assert.equal(left.code, 1);
	assert.match(left.err, /tab w1:t1 could not be closed, so no second one was made/);
	assert.equal(stuck.calls("tab create").length, 1);
});

test("start.sh replaces an agent that died with its prompt, and closes the tab when no turn ever begins", async () => {
	const died = fleet();
	died.fault({ "agent-dies": 1 });
	const r = await died.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(died.calls("tab close").length, 1);
	assert.deepEqual(died.messages(), [1]);

	const mute = fleet();
	mute.fault({ "prompt-lost": 2 });
	const failed = await mute.run();
	assert.equal(failed.code, 1);
	assert.match(failed.err, /^turn: no turn began within 2s of the prompt\n$/);
	assert.equal(mute.calls("agent prompt").length, 2);
	assert.deepEqual(mute.panes(), []);
});

test("start.sh refuses a name herdr already has or that is being restarted, until the mark expires", async () => {
	const o = fleet();
	assert.equal((await o.run()).code, 0);
	const before = o.calls().length;
	const again = await o.run();
	assert.equal(again.code, 1);
	assert.match(again.err, /^refused: herdr already has an agent named spec7-owner/);

	o.mark("spec8-owner", Date.now() + 60_000);
	const marked = await o.run("spec8-owner");
	assert.equal(marked.code, 1);
	assert.match(marked.err, /^refused: spec8-owner is being restarted/);
	assert.equal(o.calls().length, before, "nothing was made");

	o.mark("spec8-owner", Date.now() - 1);
	const r = await o.run("spec8-owner");
	assert.equal(r.code, 0, r.err);
});

test("start.sh runs several at once for different names, and never makes two sessions of one name", async () => {
	const o = fleet();
	const both = await Promise.all([o.run("throwaway-a", "first"), o.run("throwaway-b", "second")]);
	assert.deepEqual(both.map((r) => r.code), [0, 0], both.map((r) => r.err).join());
	assert.deepEqual(o.panes().map((p) => [p.name, p.prompt]).sort(), [["throwaway-a", "first"], ["throwaway-b", "second"]]);
	assert.deepEqual(o.messages(), [1, 1]);

	const same = fleet();
	const two = await Promise.all([same.run(), same.run()]);
	assert.deepEqual(two.map((r) => r.code).sort(), [0, 1], two.map((r) => r.err).join());
	assert.equal(same.panes().length, 1);
});
