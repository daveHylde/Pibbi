import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's restart.sh against a fake herdr and fake pi processes first on PATH. The fake pi is a real process
// (restart.sh reads its /proc cmdline) that runs the real restart-quit and nilsson-inbox extensions on a fake host.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../skills/pibbi/herr-nilsson/restart.sh");
const MAIL = path.resolve(HERE, "../skills/pibbi/herr-nilsson/mail.sh");
const EXT = path.resolve(HERE, "../extensions");
const PANE = "w1:p2";
const NAME = "spec7-owner";

// Files in $FAKE steer it: busy, queued, editor (unsent text), old-code (no restart-quit), start-fails, lose-name,
// mail-on-quit (mail arrives while pi is shutting down).
const FAKE_PI = `#!/usr/bin/env node
(async () => {
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const F = process.env.FAKE, has = (f) => fs.existsSync(F + "/" + f);
const args = process.argv.slice(2);
const session = args[args.indexOf("--session") + 1];
const handlers = [], bus = [];
const pi = {
  on: (n, h) => handlers.push([n, h]),
  events: { on: (n, h) => bus.push([n, h]), emit: (n, d) => bus.filter((b) => b[0] === n).forEach((b) => b[1](d)) },
  sendUserMessage: (text) => fs.appendFileSync(F + "/delivered.log", process.pid + " " + text + "\\n"),
};
const fire = (n) => handlers.filter((h) => h[0] === n).forEach((h) => h[1]({}, ctx));
const ctx = {
  hasUI: true,
  isIdle: () => !has("busy"),
  hasPendingMessages: () => has("queued"),
  sessionManager: { getSessionFile: () => session },
  shutdown: () => {
    if (has("mail-on-quit")) execFileSync("bash", [${JSON.stringify(MAIL)}, "send", ${JSON.stringify(NAME)}, "sent mid-restart"]);
    setTimeout(() => { fire("session_shutdown"); process.exit(0); }, 300);
  },
};
(await import(${JSON.stringify(`${EXT}/nilsson-inbox.ts`)})).default(pi, { intervalMs: 20 });
if (!has("old-code")) (await import(${JSON.stringify(`${EXT}/restart-quit.ts`)})).default(pi, { intervalMs: 20 });
fire("session_start");
setInterval(() => {
  if (!has("keys")) return;
  fs.rmSync(F + "/keys");
  if (!has("editor")) process.exit(0);
}, 20);
fs.writeFileSync(F + "/ready-" + process.pid, "");
})();
`;

// agent list/get show a pane's agent only while its pi process lives, as herdr does.
const FAKE_HERDR = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const F = process.env.FAKE, has = (f) => fs.existsSync(F + "/" + f);
const argv = process.argv.slice(2), [group, verb] = argv;
fs.appendFileSync(F + "/herdr.log", argv.join(" ") + "\\n");
const world = JSON.parse(fs.readFileSync(F + "/world.json", "utf8"));
const save = () => fs.writeFileSync(F + "/world.json", JSON.stringify(world));
const alive = (pid) => { try { return fs.readFileSync("/proc/" + pid + "/stat", "utf8").split(") ").pop()[0] !== "Z"; } catch { return false; } };
const shown = (a) => ({ agent: "pi", pane_id: a.pane, name: a.name, cwd: a.cwd, agent_status: a.status, focused: false,
  agent_session: a.session && { kind: "path", value: a.session } });
const agents = () => world.filter((a) => alive(a.pid)).map(shown);
const out = (result) => console.log(JSON.stringify({ result }));
const pane = () => world.find((a) => a.pane === argv[argv.indexOf("--pane") + 1]);
if (group === "agent" && verb === "list") out({ agents: agents() });
else if (group === "agent" && verb === "get") { const a = agents().find((x) => x.pane_id === argv[2]); if (!a) process.exit(1); out({ agent: a }); }
else if (group === "pane" && verb === "process-info") { const a = pane(); out({ process_info: { foreground_processes: alive(a.pid) ? [{ name: "pi", pid: a.pid }] : [] } }); }
else if (group === "agent" && verb === "send-keys") fs.writeFileSync(F + "/keys", "");
else if (group === "agent" && verb === "rename") { delete world.find((a) => a.pane === argv[2]).name; save(); }
else if (group === "agent" && verb === "start") {
  const a = pane(), name = argv[2];
  for (const f of fs.existsSync(F + "/state/pibbi/restarting") ? fs.readdirSync(F + "/state/pibbi/restarting") : [])
    fs.appendFileSync(F + "/marks.log", f + " " + fs.readFileSync(F + "/state/pibbi/restarting/" + f, "utf8"));
  if (has("start-fails")) { console.error("agent did not become ready"); process.exit(1); }
  const args = argv.slice(argv.indexOf("--") + 1);
  const child = spawn(F + "/bin/pi", args, { cwd: a.cwd, detached: true, stdio: ["ignore", "ignore", fs.openSync(F + "/pi.err", "a")], env: { ...process.env, HERDR_PANE_ID: a.pane } });
  child.unref();
  const wait = () => {
    if (!has("ready-" + child.pid)) return setTimeout(wait, 20);
    Object.assign(a, { pid: child.pid, status: "idle", session: args[args.indexOf("--session") + 1], name });
    if (has("lose-name")) delete a.name;
    save();
  };
  wait();
} else process.exit(2);
`;

const started: number[] = [];
after(() => {
	for (const pid of started) try { process.kill(pid, "SIGKILL"); } catch {}
});

function fleet(opts: { args?: (session: string) => string[]; name?: string | null; oldCode?: boolean } = {}) {
	const T = tmpDir("restart-");
	const bin = path.join(T, "bin");
	const state = path.join(T, "state");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "pi"), FAKE_PI, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "herdr"), FAKE_HERDR, { mode: 0o755 });
	const session = path.join(T, "session.jsonl");
	fs.writeFileSync(session, "the conversation\n");
	const name = opts.name === null ? undefined : (opts.name ?? NAME);
	fs.writeFileSync(path.join(T, "world.json"), JSON.stringify([{ pane: PANE, cwd: T, pid: 0 }]));
	if (opts.oldCode) fs.writeFileSync(path.join(T, "old-code"), "");
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: T, XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PIBBI_RESTART_WAIT: "2" };
	execFileSync(path.join(bin, "herdr"), ["agent", "start", name ?? "x", "--kind", "pi", "--pane", PANE, "--", ...(opts.args?.(session) ?? ["--session", session])], { env });
	const world = () => JSON.parse(fs.readFileSync(path.join(T, "world.json"), "utf8"))[0];
	const set = (change: object) => {
		const w = { ...world(), ...change };
		fs.writeFileSync(path.join(T, "world.json"), JSON.stringify([w]));
	};
	set({ session });
	if (!name) set({ name: undefined });
	const first = world().pid as number;
	started.push(first);
	const run = (args: string[] = [NAME], extra: NodeJS.ProcessEnv = {}) => {
		const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 });
		if (world().pid) started.push(world().pid);
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const read = (f: string) => (fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), "utf8") : "");
	const herdr = () => read("herdr.log").trim().split("\n").slice(1);
	const touch = (f: string) => fs.writeFileSync(path.join(T, f), "");
	const argv = () => fs.readFileSync(`/proc/${world().pid}/cmdline`, "utf8").split("\0").slice(2, -1);
	const alive = (pid: number) => fs.existsSync(`/proc/${pid}`) && !fs.readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ");
	const files = (d: string) => (fs.existsSync(path.join(state, "pibbi", d)) ? fs.readdirSync(path.join(state, "pibbi", d)) : []);
	const mail = (...args: string[]) => execFileSync("bash", [MAIL, ...args], { env: { ...env, HERDR_PANE_ID: PANE }, encoding: "utf8" });
	return { T, state, session, first, env, run, read, herdr, touch, world, set, argv, alive, files, mail };
}

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));

test("restart.sh restarts a session on the same conversation, name, pane, directory and flags, never the prompt", () => {
	const flags = ["--mcp-project-servers", "allow", "--approve", "--model", "a b/c", "-e", "./x y.ts", "--api-key", "sk-secret", "--plan", "--thinking=low"];
	const o = fleet({ args: (session) => [...flags.slice(0, 3), "--continue", ...flags.slice(3), "--session", session, "--fork", "abc", "-r", "--resume", "--session-id", "i", "do the whole task again", "@notes.md", "--", "and more"] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.notEqual(o.world().pid, o.first);
	assert.equal(o.alive(o.first), false);
	assert.deepEqual(o.argv(), [...flags, "--session", o.session]);
	assert.equal(o.world().name, NAME);
	assert.equal(o.world().cwd, o.T);
	assert.equal(o.read("session.jsonl"), "the conversation\n");
	assert.match(r.out, new RegExp(`resume by hand: cd ${o.T} && pi --mcp-project-servers allow .*--api-key \\\\\\*\\\\\\*\\\\\\* .*--session ${o.session}`));
	assert.doesNotMatch(r.out, /sk-secret/);
	assert.ok(!o.herdr().some((c) => / focus|--focus/.test(c)), o.herdr().join("\n"));
	assert.match(o.read("marks.log"), new RegExp(`^${NAME}\\.json \\{"name":"${NAME}","pane":"${PANE}","pid":${o.first},"sessionFile":"${o.session}","since":\\d+,"expires":\\d+\\}`, "m"));
	assert.deepEqual(o.files("restarting"), []);
	assert.deepEqual(o.files("quit"), []);
});

test("restart.sh by pane claims the inbox again and mail sent mid-restart is delivered to the new process", async () => {
	const o = fleet();
	o.mail("claim", NAME);
	o.touch("mail-on-quit");
	const r = o.run([PANE]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, new RegExp(`inbox ${NAME}`));
	await tick();
	assert.equal(o.read("delivered.log"), `${o.world().pid} sent mid-restart\n`);
	assert.equal(fs.readFileSync(path.join(o.state, "herr-nilsson/mail", NAME, "pane"), "utf8"), `${PANE}\n`);
});

test("an unnamed session is restarted and stays unnamed", () => {
	const o = fleet({ name: null });
	const r = o.run([PANE]);
	assert.equal(r.code, 0, r.err);
	assert.equal(o.world().name, undefined);
	assert.ok(o.herdr().includes(`agent rename ${PANE} --clear`));
});

test("restart.sh refuses, with the reason, what it may not restart, and leaves it running", () => {
	const o = fleet();
	const refused = (pattern: RegExp, args?: string[], env?: NodeJS.ProcessEnv) => {
		const r = o.run(args, env);
		assert.equal(r.code, 1, r.out);
		assert.match(r.err, pattern);
		assert.ok(o.alive(o.first));
	};
	for (const status of ["working", "blocked"]) {
		o.set({ status });
		refused(new RegExp(`refused: ${NAME} is ${status}`));
	}
	o.set({ status: "idle" });
	refused(/outside herdr cannot be restarted/, ["nobody"]);
	refused(/own pane/, [NAME], { HERDR_PANE_ID: PANE });
	o.set({ session: undefined });
	refused(/no session file/);
	o.set({ session: path.join(o.T, "never-written.jsonl") });
	refused(/no session file/);
	fs.writeFileSync(path.join(o.T, "bin/herdr"), "#!/bin/sh\nexit 1\n");
	refused(/only a session in herdr/);
	assert.equal(o.run([]).code, 2);
});

test("a turn or a queued message that started just before the quit wins", () => {
	const o = fleet();
	// herdr still says idle: only the session itself knows.
	for (const [file, reason] of [["busy", "a turn is running"], ["queued", "messages are queued"]]) {
		o.touch(file);
		const r = o.run(["--old-code", NAME]);
		assert.equal(r.code, 1);
		assert.match(r.err, new RegExp(`refused: ${NAME}: ${reason}`));
		assert.ok(o.alive(o.first));
		assert.ok(!o.herdr().some((c) => c.startsWith("agent send-keys") || c.startsWith("agent start " + NAME + " --kind pi --pane " + PANE + " --timeout")));
		assert.deepEqual([o.files("restarting"), o.files("quit")], [[], []]);
		fs.rmSync(path.join(o.T, file));
	}
});

test("a session on older code does not answer: nothing changes, unless --old-code quits it by keys", () => {
	const o = fleet({ oldCode: true });
	const no = o.run();
	assert.equal(no.code, 1);
	assert.match(no.err, /did not answer .*--old-code/);
	assert.ok(o.alive(o.first));
	assert.deepEqual([o.files("restarting"), o.files("quit")], [[], []]);
	assert.ok(!o.herdr().some((c) => c.startsWith("agent send-keys")));

	o.touch("editor");
	const typed = o.run(["--old-code", NAME]);
	assert.equal(typed.code, 1);
	assert.match(typed.err, /did not quit .*unsent text/s);
	assert.match(typed.err, new RegExp(`resume by hand: .*--session ${o.session}`));
	assert.ok(o.alive(o.first));

	fs.rmSync(path.join(o.T, "editor"));
	const yes = o.run(["--old-code", NAME]);
	assert.equal(yes.code, 0, yes.err);
	assert.ok(o.herdr().includes(`agent send-keys ${PANE} ctrl+d`));
	assert.notEqual(o.world().pid, o.first);
});

test("a quit request left behind never quits: expired, or for another conversation", async () => {
	const o = fleet();
	const file = path.join(o.state, "pibbi/quit", `${o.first}.json`);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	for (const stale of [{ expires: Date.now() - 1, sessionFile: o.session }, { expires: Date.now() + 60_000, sessionFile: "/other.jsonl" }]) {
		fs.writeFileSync(file, JSON.stringify({ id: "1", pid: o.first, ...stale }));
		await tick();
		assert.ok(o.alive(o.first));
		assert.ok(!fs.existsSync(file));
	}
	assert.match(fs.readFileSync(path.join(o.state, "pibbi/quit", `${o.first}.answer.json`), "utf8"), /"ok":false,"reason":"it is on another conversation/);
});

test("it fails and says what is missing when the session does not come back or loses its name", () => {
	const gone = fleet();
	gone.touch("start-fails");
	const r = gone.run();
	assert.equal(r.code, 1);
	assert.match(r.err, /is not back\. Missing: a ready agent \(agent did not become ready\).*a new pi process.*the same session file/);
	assert.match(r.err, new RegExp(`session: ${gone.session}\\n.*resume by hand: cd ${gone.T} && pi --session ${gone.session}`));
	assert.deepEqual(gone.files("restarting"), []);

	const nameless = fleet();
	nameless.touch("lose-name");
	const l = nameless.run();
	assert.equal(l.code, 1);
	assert.match(l.err, new RegExp(`Missing: the name '${NAME}' \\(herdr agent rename ${PANE} ${NAME}\\); \\n`));
});

test("a restarting mark refuses a second restart until it expires, as after a crash", () => {
	const o = fleet();
	const mark = path.join(o.state, "pibbi/restarting", `${NAME}.json`);
	fs.mkdirSync(path.dirname(mark), { recursive: true });
	fs.writeFileSync(mark, JSON.stringify({ name: NAME, expires: Date.now() + 60_000 }));
	const r = o.run();
	assert.equal(r.code, 1);
	assert.match(r.err, /already being restarted/);
	assert.ok(fs.existsSync(mark), "another command's mark is left alone");
	assert.ok(o.alive(o.first));

	fs.writeFileSync(mark, JSON.stringify({ name: NAME, expires: Date.now() - 1 }));
	const again = o.run();
	assert.equal(again.code, 0, again.err);
	assert.deepEqual(o.files("restarting"), []);
});
