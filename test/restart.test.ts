import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CARRY_ON } from "../extensions/drain.ts";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's restart.sh against a fake herdr and fake pi processes first on PATH. The fake pi is a real process
// (restart.sh reads its /proc cmdline) that runs the real restart-quit, session-state, drain and nilsson-inbox
// extensions on a fake host.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../skills/pibbi/herr-nilsson/restart.sh");
const MAIL = path.resolve(HERE, "../skills/pibbi/herr-nilsson/mail.sh");
const EXT = path.resolve(HERE, "../extensions");
const PANE = "w1:p2";
const NAME = "spec7-owner";

// Files in $FAKE steer it: busy (a turn runs), queued, editor (unsent text), old-code (none of the restart
// extensions), no-state (no session-state after the start), stale-version, start-fails, lose-name, mail-on-quit (mail
// arrives while pi is shutting down), question (one is open), subagent (one runs), subagent-done (it ends), deliver
// (its result reaches the session), handoff (it goes on to another conversation), slow-exit (pi takes 5 s to quit), and call-agent (the session calls the Agent tool; the answer lands in tool.log).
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
  events: {
    on: (n, h) => { const b = [n, h]; bus.push(b); return () => bus.splice(bus.indexOf(b), 1); },
    emit: (n, d) => bus.filter((b) => b[0] === n).forEach((b) => b[1](d)),
  },
  sendUserMessage: (text) => fs.appendFileSync(F + "/delivered.log", process.pid + " " + text + "\\n"),
};
const fire = (n, e = {}) => handlers.filter((h) => h[0] === n).map((h) => h[1](e, ctx));
const ctx = {
  hasUI: true,
  isIdle: () => !has("busy"),
  // "late": messages are queued when, and only when, the session is first asked for its quit
  hasPendingMessages: () => has("queued") || (new Error().stack.includes("restart-quit.ts") && has("late") && (fs.rmSync(F + "/late"), true)),
  sessionManager: { getSessionFile: () => (has("handoff") ? F + "/other.jsonl" : session), getBranch: () => [] },
  ui: { notify: () => {}, getEditorText: () => (has("editor") ? "half a sent" : "") },
  shutdown: () => {
    if (has("mail-on-quit")) execFileSync("bash", [${JSON.stringify(MAIL)}, "send", ${JSON.stringify(NAME)}, "sent mid-restart"]);
    setTimeout(() => { fire("session_shutdown"); process.exit(0); }, has("slow-exit") ? 5000 : 300);
  },
};
let running = false;
globalThis[Symbol.for("pi-subagents:manager")] = { hasRunning: () => running, getRecord: () => ({ resultConsumed: false }) };
(await import(${JSON.stringify(`${EXT}/nilsson-inbox.ts`)})).default(pi, { intervalMs: 20 });
if (!has("old-code")) {
  if (has("stale-version")) globalThis[Symbol.for("pibbi:loaded-head")] = new Map([[F + "/install", "0".repeat(40)]]);
  (await import(${JSON.stringify(`${EXT}/restart-quit.ts`)})).default(pi, { intervalMs: 20 });
  (await import(${JSON.stringify(`${EXT}/drain.ts`)})).default(pi, { intervalMs: 20 });
  if (!has("no-state")) (await import(${JSON.stringify(`${EXT}/session-state.ts`)})).default(pi, { pollMs: 50, root: F + "/install" });
}
fire("session_start");
setInterval(() => { try { process.kill(Number(process.env.TEST_PID), 0); } catch { process.exit(0); } }, 1000); // a killed test run cleans nothing up
const take = (f) => has(f) && (fs.rmSync(F + "/" + f), true);
setInterval(() => {
  if (has("subagent") && !running) { running = true; fs.rmSync(F + "/subagent"); }
  if (take("subagent-done")) { running = false; pi.events.emit("subagents:completed", { id: "a1" }); }
  if (take("deliver")) fire("message_start", { message: { role: "custom", customType: "subagent-notification", details: { id: "a1" } } });
  if (take("question")) pi.events.emit("herdr:blocked", { active: true });
  if (take("answered")) pi.events.emit("herdr:blocked", { active: false });
  if (take("call-agent")) fs.appendFileSync(F + "/tool.log", JSON.stringify(fire("tool_call", { toolName: "Agent" }).find(Boolean) ?? null) + "\\n");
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
else if (group === "pane" && verb === "get") out({ pane: { foreground_cwd: has("elsewhere") ? "/elsewhere" : world.find((a) => a.pane === argv[2]).cwd, focused: has("focused") } });
else if (group === "pane" && verb === "send-keys") {}
else if (group === "agent" && verb === "send-keys") fs.writeFileSync(F + "/keys", "");
else if (group === "agent" && verb === "rename") { delete world.find((a) => a.pane === argv[2]).name; save(); }
else if (group === "agent" && verb === "start") {
  const a = pane(), name = argv[2];
  for (const f of fs.existsSync(F + "/state/pibbi/restarting") ? fs.readdirSync(F + "/state/pibbi/restarting") : [])
    fs.appendFileSync(F + "/marks.log", f + " " + fs.readFileSync(F + "/state/pibbi/restarting/" + f, "utf8"));
  if (has("start-fails")) { console.error("agent did not become ready"); process.exit(1); }
  const args = argv.slice(argv.indexOf("--") + 1);
  // As text typed at the prompt does: another conversation opens, and herdr still reports the one it was asked for.
  const real = has("opens-other") ? args.map((x, i) => (args[i - 1] === "--session" ? F + "/other.jsonl" : x)) : args;
  const child = spawn(F + "/bin/pi", real, { cwd: a.cwd, detached: true, stdio: ["ignore", "ignore", fs.openSync(F + "/pi.err", "a")], env: { ...process.env, HERDR_PANE_ID: a.pane } });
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

// Never the sync calls for what takes long: the tests run at once.
const execFileP = promisify(execFile);

async function fleet(t: TestContext, opts: { args?: (session: string) => string[]; name?: string | null; oldCode?: boolean } = {}) {
	const T = tmpDir("restart-");
	const started: number[] = [];
	// After the test: what it left running would slow down the others.
	t.after(() => {
		for (const pid of started) try { process.kill(pid, "SIGKILL"); } catch {}
	});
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
	const install = path.join(T, "install");
	execFileSync("git", ["init", "--quiet", install]);
	execFileSync("git", ["-C", install, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "one"]);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: T, TEST_PID: String(process.pid), XDG_STATE_HOME: state, PIBBI_WIZARD_STATE: path.join(T, "wizards"), HERDR_PANE_ID: "w1:p1", PIBBI_RESTART_WAIT: "2" };
	await execFileP(path.join(bin, "herdr"), ["agent", "start", name ?? "x", "--kind", "pi", "--pane", PANE, "--", ...(opts.args?.(session) ?? ["--session", session])], { env });
	const world = () => JSON.parse(fs.readFileSync(path.join(T, "world.json"), "utf8"))[0];
	const set = (change: object) => {
		const w = { ...world(), ...change };
		fs.writeFileSync(path.join(T, "world.json"), JSON.stringify([w]));
	};
	set({ session });
	if (!name) set({ name: undefined });
	const first = world().pid as number;
	started.push(first);
	const run = async (args: string[] = [NAME], extra: NodeJS.ProcessEnv = {}) => {
		const r = await new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
			const child = execFile("bash", [SCRIPT, ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 }, (_error, out, err) => resolve({ code: child.exitCode, out, err }));
		});
		if (world().pid) started.push(world().pid);
		return r;
	};
	const read = (f: string) => (fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), "utf8") : "");
	const herdr = () => read("herdr.log").trim().split("\n").slice(1);
	const touch = (f: string) => fs.writeFileSync(path.join(T, f), "");
	const argv = () => fs.readFileSync(`/proc/${world().pid}/cmdline`, "utf8").split("\0").slice(2, -1);
	// one read, no check first: the process can end in between
	const alive = (pid: number) => {
		try {
			return !fs.readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ");
		} catch {
			return false;
		}
	};
	const files = (d: string) => (fs.existsSync(path.join(state, "pibbi", d)) ? fs.readdirSync(path.join(state, "pibbi", d)) : []);
	const mail = (...args: string[]) => execFileSync("bash", [MAIL, ...args], { env: { ...env, HERDR_PANE_ID: PANE }, encoding: "utf8" });
	/** The command in the background, for a drain that waits while the test drives the session. */
	const start = (args: string[] = ["--drain", NAME]) => {
		const child = spawn("bash", [SCRIPT, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
		started.push(child.pid!);
		const got = { out: "", err: "" };
		child.stdout.on("data", (d) => (got.out += d));
		child.stderr.on("data", (d) => (got.err += d));
		const done = new Promise<number | null>((resolve, reject) => {
			const late = setTimeout(() => reject(new Error(`restart.sh did not end:\n${got.out}${got.err}`)), 120_000);
			child.on("close", (code) => {
				clearTimeout(late);
				if (world().pid) started.push(world().pid);
				resolve(code);
			});
		});
		return { child, got, done };
	};
	const callAgent = async () => {
		const before = read("tool.log").split("\n").length;
		touch("call-agent");
		await until(() => read("tool.log").split("\n").length > before);
		return JSON.parse(read("tool.log").trim().split("\n").at(-1)!) as { block: boolean; reason: string } | null;
	};
	const published = () => {
		try {
			return JSON.parse(read(`state/pibbi/sessions/${world().pid}.json`)) as { safe: boolean; reasons: string[] };
		} catch {
			return undefined;
		}
	};
	const drainMark = () => (files("drain").includes(`${NAME}.json`) ? JSON.parse(read(`state/pibbi/drain/${NAME}.json`)) : undefined);
	return { started, T, state, session, first, env, run, start, callAgent, published, drainMark, read, herdr, touch, world, set, argv, alive, files, mail };
}

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 60_000) {
	for (const from = Date.now(); !check(); ) {
		if (Date.now() - from > ms) assert.fail("timed out waiting");
		await tick(20);
	}
}

// Each test has its own pane, state and install. More at a time gains nothing in CI: they are limited by the CPU.
describe("restart.sh", { concurrency: 3 }, () => {
	test("restart.sh restarts a session on the same conversation, name, pane, directory and flags, never the prompt", async (t) => {
		const flags = ["--mcp-project-servers", "allow", "--approve", "--model", "a b/c", "-e", "./x y.ts", "--api-key", "sk-secret", "--plan", "--thinking=low"];
		const o = await fleet(t, { args: (session) => [...flags.slice(0, 3), "--continue", ...flags.slice(3), "--session", session, "--fork", "abc", "-r", "--resume", "--session-id", "i", "do the whole task again", "@notes.md", "--", "and more"] });
		const r = await o.run();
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

	test("restart.sh by pane claims the inbox again and mail sent mid-restart is delivered to the new process", async (t) => {
		const o = await fleet(t);
		o.mail("claim", NAME);
		o.touch("mail-on-quit");
		const r = await o.run([PANE]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, new RegExp(`inbox ${NAME}`));
		await tick();
		assert.equal(o.read("delivered.log"), `${o.world().pid} sent mid-restart\n`);
		assert.equal(fs.readFileSync(path.join(o.state, "herr-nilsson/mail", NAME, "pane"), "utf8"), `${PANE}\n`);
	});

	test("an unnamed session is restarted and stays unnamed", async (t) => {
		const o = await fleet(t, { name: null });
		const r = await o.run([PANE]);
		assert.equal(r.code, 0, r.err);
		assert.equal(o.world().name, undefined);
		assert.ok(o.herdr().includes(`agent rename ${PANE} --clear`));
	});

	test("restart.sh refuses, with the reason, what it may not restart, and leaves it running", async (t) => {
		const o = await fleet(t);
		const refused = async (pattern: RegExp, args?: string[], env?: NodeJS.ProcessEnv) => {
			const r = await o.run(args, env);
			assert.equal(r.code, 1, r.out);
			assert.match(r.err, pattern);
			assert.ok(o.alive(o.first));
		};
		for (const status of ["working", "blocked"]) {
			o.set({ status });
			await refused(new RegExp(`refused: ${NAME} is ${status}`));
		}
		o.set({ status: "idle" });
		await refused(/outside herdr cannot be restarted/, ["nobody"]);
		await refused(/own pane/, [NAME], { HERDR_PANE_ID: PANE });
		o.set({ session: undefined });
		await refused(/no session file/);
		o.set({ session: path.join(o.T, "never-written.jsonl") });
		await refused(/no session file/);
		fs.writeFileSync(path.join(o.T, "bin/herdr"), "#!/bin/sh\nexit 1\n");
		await refused(/only a session in herdr/);
		assert.equal((await o.run([])).code, 2);
	});

	test("a turn or a queued message that started just before the quit wins", async (t) => {
		const o = await fleet(t);
		// herdr still says idle: only the session itself knows.
		for (const [file, reason] of [["busy", "in a turn"], ["queued", "queued messages"]]) {
			o.touch(file);
			const r = await o.run(["--old-code", NAME]);
			assert.equal(r.code, 1);
			assert.match(r.err, new RegExp(`refused: ${NAME}: ${reason}`));
			assert.ok(o.alive(o.first));
			assert.ok(!o.herdr().some((c) => c.startsWith("agent send-keys") || c.startsWith("agent start " + NAME + " --kind pi --pane " + PANE + " --timeout")));
			assert.deepEqual([o.files("restarting"), o.files("quit"), o.files("failed")], [[], [], []]);
			fs.rmSync(path.join(o.T, file));
		}
	});

	test("a session on older code does not answer: nothing changes, unless --old-code quits it by keys", async (t) => {
		const o = await fleet(t, { oldCode: true });
		const no = await o.run();
		assert.equal(no.code, 1);
		assert.match(no.err, /did not answer .*--old-code/);
		assert.ok(o.alive(o.first));
		assert.deepEqual([o.files("restarting"), o.files("quit"), o.files("failed")], [[], [], []]);
		assert.ok(!o.herdr().some((c) => c.startsWith("agent send-keys")));

		o.touch("editor");
		const typed = await o.run(["--old-code", NAME]);
		assert.equal(typed.code, 4);
		assert.match(typed.err, /did not quit .*unsent text/s);
		assert.match(typed.err, new RegExp(`resume by hand: .*--session ${o.session}`));
		assert.ok(o.alive(o.first));

		fs.rmSync(path.join(o.T, "editor"));
		const yes = await o.run(["--old-code", NAME]);
		assert.equal(yes.code, 0, yes.err);
		assert.ok(o.herdr().includes(`agent send-keys ${PANE} ctrl+d`));
		assert.notEqual(o.world().pid, o.first);
	});

	test("a quit request left behind never quits: expired, or for another conversation", async (t) => {
		const o = await fleet(t);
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

	test("it fails and says what is missing when the session does not come back or loses its name", async (t) => {
		const gone = await fleet(t);
		gone.touch("start-fails");
		const r = await gone.run();
		assert.equal(r.code, 4);
		assert.match(r.err, /is not back\. Missing: a ready agent \(agent did not become ready\).*a new pi process.*the same session file/);
		assert.match(r.err, new RegExp(`session: ${gone.session}\\n.*resume by hand: cd ${gone.T} && pi --session ${gone.session}`));
		assert.deepEqual(gone.files("restarting"), []);

		const nameless = await fleet(t);
		nameless.touch("lose-name");
		const l = await nameless.run();
		assert.equal(l.code, 4);
		assert.match(l.err, new RegExp(`Missing: the name '${NAME}' \\(herdr agent rename ${PANE} ${NAME}\\); \\n`));
	});

	test("--retry starts a session that did not come back: same conversation and flags, once, and never one with a secret", async (t) => {
		const o = await fleet(t, { args: (session) => ["--model", "a b/c", "--session", session] });
		assert.equal((await o.run(["--retry", NAME])).code, 1, "nothing failed yet");
		o.touch("start-fails");
		assert.equal((await o.run()).code, 4);
		assert.deepEqual(o.files("failed"), [`${NAME}.json`]);
		assert.equal((await o.run(["--retry", NAME])).code, 4);
		assert.deepEqual(o.files("failed"), [`${NAME}.json`], "kept for the next try");
		fs.rmSync(path.join(o.T, "start-fails"));
		const r = await o.run(["--retry", NAME]);
		assert.equal(r.code, 0, r.err);
		assert.ok(o.alive(o.world().pid));
		assert.equal(o.world().name, NAME);
		assert.deepEqual(o.argv(), ["--model", "a b/c", "--session", o.session]);
		assert.deepEqual([o.files("failed"), o.files("restarting")], [[], []]);
		const { pid } = o.world();
		assert.equal((await o.run(["--retry", NAME])).code, 1);
		assert.equal(o.world().pid, pid);

		const secret = await fleet(t, { args: (session) => ["--api-key", "sk-secret", "--session", session] });
		secret.touch("start-fails");
		assert.equal((await secret.run()).code, 4);
		assert.deepEqual(secret.files("failed"), []);
	});

	test("--retry leaves a pane alone that something else runs in, is in another directory or, with --unfocused, is focused", async (t) => {
		const o = await fleet(t);
		o.touch("start-fails");
		assert.equal((await o.run()).code, 4);
		fs.rmSync(path.join(o.T, "start-fails"));
		for (const [file, reason] of [["elsewhere", /is in \/elsewhere, not/], ["focused", /is focused/]] as const) {
			o.touch(file);
			const no = await o.run(["--unfocused", "--retry", NAME]);
			assert.equal(no.code, 1);
			assert.match(no.err, reason);
			fs.rmSync(path.join(o.T, file));
		}
		assert.deepEqual(o.files("failed"), [`${NAME}.json`]);
		// A pi somebody started in the pane meanwhile.
		o.set({ pid: spawn("sleep", ["60"], { stdio: "ignore" }).pid! });
		o.started.push(o.world().pid);
		const r = await o.run(["--retry", NAME]);
		assert.equal(r.code, 1);
		assert.match(r.err, /something else runs in pane/);
		assert.ok(!o.herdr().slice(-3).some((c) => c.startsWith("agent start")));
	});

	test("--turn quits only once the turn is free, and keeps it after a success", async (t) => {
		const o = await fleet(t);
		const turn = path.join(o.T, "turn");
		fs.writeFileSync(turn, "w1:p9\n");
		const d = o.start(["--drain", "--turn", turn, NAME]);
		await until(() => o.drainMark() !== undefined);
		await tick(1500);
		assert.ok(o.alive(o.first));
		fs.rmSync(turn);
		assert.equal(await d.done, 0, d.got.err);
		assert.notEqual(o.world().pid, o.first);
		assert.equal(fs.readFileSync(turn, "utf8"), `${PANE}\n`);
	});

	test("a drain ends when it waits too long for its turn, its session goes on to another conversation or its caller is gone", async (t) => {
		const o = await fleet(t);
		const turn = path.join(o.T, "turn");
		fs.writeFileSync(turn, "w1:p9\n");
		const late = await o.run(["--drain", "--wait", "1", "--turn", turn, NAME]);
		assert.equal(late.code, 1);
		assert.match(late.err, /was not safe within 1s \(another session has the turn\)/);
		assert.equal(o.drainMark(), undefined);

		o.touch("question");
		await until(() => o.published()?.safe === false);
		const caller = spawn("bash", ["-c", 'bash "$@" & wait', "caller", SCRIPT, "--drain", "--with-caller", NAME], { env: o.env, stdio: "ignore" });
		await until(() => o.drainMark() !== undefined);
		caller.kill("SIGKILL");
		await until(() => o.drainMark() === undefined);
		o.touch("answered");

		const d = o.start(["--drain", "--turn", turn, NAME]);
		await until(() => o.drainMark() !== undefined);
		o.touch("handoff");
		assert.equal(await d.done, 1);
		assert.match(d.got.err, /went on to another conversation/);
		assert.equal(o.drainMark(), undefined);
		assert.ok(o.alive(o.first));
		assert.equal(fs.readFileSync(turn, "utf8"), "w1:p9\n");
		assert.deepEqual(o.files("failed"), []);
	});

	test("a session that quits only after the command gave up, or whose command is killed, can still be started with --retry", async (t) => {
		for (const killed of [false, true]) {
			const o = await fleet(t);
			o.touch("slow-exit");
			const turn = path.join(o.T, "turn");
			const d = o.start(["--drain", "--turn", turn, NAME]);
			if (killed) {
				await until(() => o.files("quit").includes(`${o.first}.answer.json`));
				d.child.kill("SIGKILL");
				await d.done;
				for (const f of o.files("restarting")) fs.rmSync(path.join(o.state, "pibbi/restarting", f)); // expired
			} else assert.equal(await d.done, 4, d.got.err);
			assert.equal(fs.readFileSync(turn, "utf8"), `${PANE}\n`, "no other session quits after it");
			await until(() => !o.alive(o.first));
			assert.deepEqual(o.files("failed"), [`${NAME}.json`]);
			const r = await o.run(["--retry", NAME]);
			assert.equal(r.code, 0, r.err);
			assert.deepEqual(o.files("failed"), []);
		}
	});

	test("an interrupt before the session takes the quit request withdraws it, and nothing is left to retry", async (t) => {
		const o = await fleet(t, { oldCode: true });
		const d = o.start([NAME]);
		await until(() => o.files("quit").includes(`${o.first}.json`));
		assert.deepEqual(o.files("failed"), [`${NAME}.json`]);
		d.child.kill("SIGTERM");
		assert.equal(await d.done, 130);
		assert.deepEqual([o.files("quit"), o.files("failed"), o.files("restarting")], [[], [], []]);
		assert.ok(o.alive(o.first));
	});

	test("--retry never opens a conversation that is open in another pi, in herdr or not", async (t) => {
		const o = await fleet(t);
		o.touch("start-fails");
		assert.equal((await o.run()).code, 4);
		fs.rmSync(path.join(o.T, "start-fails"));
		const started = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").pop()!.split(" ")[19];
		const file = path.join(o.state, "pibbi/sessions/other.json");
		fs.writeFileSync(file, JSON.stringify({ pid: process.pid, started, sessionFile: o.session }));
		const r = await o.run(["--retry", NAME]);
		assert.equal(r.code, 1);
		assert.match(r.err, new RegExp(`the conversation of ${NAME} is open in pid ${process.pid}`));
		fs.writeFileSync(file, JSON.stringify({ pid: process.pid, started: "1", sessionFile: o.session }));
		assert.equal((await o.run(["--retry", NAME])).code, 0, "a dead pi's file whose pid is used again");
	});

	test("another conversation in the pane is a failure, whatever herdr reports, and gets none of the mail", async (t) => {
		for (const oldCode of [false, true]) {
			const o = await fleet(t);
			o.mail("claim", NAME);
			fs.copyFileSync(o.session, `${o.T}/other.jsonl`);
			o.touch("opens-other");
			if (oldCode) o.touch("old-code");
			o.touch("mail-on-quit");
			const r = await o.run(oldCode ? ["--old-code", NAME] : [NAME]);
			assert.equal(r.code, 4, r.out);
			assert.match(r.err, oldCode ? /Missing: the same session file \(not in pi's arguments\)/ : /Missing: the same session file \(pi opened .*other\.jsonl\)/);
			assert.match(r.err, new RegExp(`resume by hand: .*mail is held until then: .*mail\\.sh claim ${NAME}`));
			const box = path.join(o.state, "herr-nilsson/mail", NAME);
			assert.equal(fs.readFileSync(`${box}/pane`, "utf8"), `restarting ${PANE}\n`);
			await tick();
			assert.equal(o.read("delivered.log"), "");
		}
	});

	test("text left at the shell prompt is cleared before pi is started", async (t) => {
		const o = await fleet(t);
		assert.equal((await o.run()).code, 0);
		const log = o.herdr();
		const at = log.findIndex((l) => l.startsWith("agent start"));
		assert.ok(at > 0 && log.slice(0, at).includes(`pane send-keys ${PANE} ctrl+u`), log.join("\n"));
	});

	test("a restarting mark refuses a second restart until it expires, as after a crash", async (t) => {
		const o = await fleet(t);
		const mark = path.join(o.state, "pibbi/restarting", `${NAME}.json`);
		fs.mkdirSync(path.dirname(mark), { recursive: true });
		fs.writeFileSync(mark, JSON.stringify({ name: NAME, expires: Date.now() + 60_000 }));
		const r = await o.run();
		assert.equal(r.code, 1);
		assert.match(r.err, /already being restarted/);
		assert.ok(fs.existsSync(mark), "another command's mark is left alone");
		assert.ok(o.alive(o.first));

		fs.writeFileSync(mark, JSON.stringify({ name: NAME, expires: Date.now() - 1 }));
		const again = await o.run();
		assert.equal(again.code, 0, again.err);
		assert.deepEqual(o.files("restarting"), []);
	});

	test("the scripts' clock is right in the first 100 ms of a second, and none asks date for milliseconds", () => {
		const dir = path.dirname(SCRIPT);
		const at = (time: string) =>
			execFileSync("bash", ["-c", 'source "$1"; unset EPOCHREALTIME; EPOCHREALTIME=$2; now_ms', "_", path.join(dir, "agent-checks.sh"), time], { encoding: "utf8" }).trim();
		assert.equal(at("1766400000.007123"), "1766400000007");
		assert.equal(at("1766400000,042999"), "1766400000042");
		for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sh"))) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), "utf8"), /^[^#]*%3N/m, f);
	});

	test("--drain waits for the running subagent and its result, restarts, and the session carries on exactly once", async (t) => {
		const o = await fleet(t);
		o.touch("subagent");
		await until(() => o.published()?.safe === false);
		o.set({ status: "working" });
		const d = o.start();
		await until(() => o.drainMark() !== undefined);
		assert.match((await o.callAgent())!.reason, /end your turn/);
		await until(() => /waiting for spec7-owner: subagents are running/.test(d.got.out));
		o.set({ status: "idle" });
		o.touch("subagent-done");
		await until(() => /not reached the session/.test(d.got.out));
		assert.ok(o.alive(o.first), "a finished subagent's result is not delivered yet");
		o.touch("deliver");
		assert.equal(await d.done, 0, d.got.err);
		assert.notEqual(o.world().pid, o.first);
		// It failed once in CI and never here, so a next time says what the new session saw.
		await until(() => o.read("delivered.log") !== "").catch((e) => {
			const facts = { now: Date.now(), mark: o.drainMark(), oldRuns: o.alive(o.first), newRuns: o.alive(o.world().pid), piErr: o.read("pi.err") };
			throw new Error(`no carry-on: ${JSON.stringify(facts)}`, { cause: e });
		});
		await tick();
		assert.equal(o.read("delivered.log"), `${o.world().pid} ${CARRY_ON}\n`);
		assert.deepEqual([o.files("drain"), o.files("restarting"), o.files("quit")], [[], [], []]);
	});

	test("a drained session that did not come back carries on after the --retry that starts it, however late", async (t) => {
		const o = await fleet(t);
		o.touch("subagent");
		await until(() => o.published()?.safe === false);
		const d = o.start();
		await until(() => o.drainMark() !== undefined);
		o.touch("start-fails");
		o.touch("subagent-done");
		o.touch("deliver");
		assert.equal(await d.done, 4, d.got.err);
		for (const f of o.files("drain")) fs.rmSync(path.join(o.state, "pibbi", "drain", f)); // expired long ago
		assert.equal((await o.run(["--retry", NAME])).code, 4);
		fs.rmSync(path.join(o.T, "start-fails"));
		const r = await o.run(["--retry", NAME]);
		assert.equal(r.code, 0, r.err);
		await until(() => o.read("delivered.log") !== "");
		assert.equal(o.read("delivered.log"), `${o.world().pid} ${CARRY_ON}\n`);
	});

	test("--drain restarts a session that was idle when asked, and leaves it idle", async (t) => {
		const o = await fleet(t);
		const d = o.start();
		assert.equal(await d.done, 0, d.got.err);
		assert.notEqual(o.world().pid, o.first);
		await tick(600);
		assert.equal(o.read("delivered.log"), "");
		assert.deepEqual(o.files("drain"), []);
	});

	test("--drain waits while a question is open, without answering it", async (t) => {
		const o = await fleet(t);
		o.touch("question");
		await until(() => o.published()?.safe === false);
		o.set({ status: "blocked" });
		const d = o.start();
		await until(() => /a question is open/.test(d.got.out));
		await tick(1500);
		assert.ok(o.alive(o.first));
		assert.ok(!o.herdr().some((c) => c.startsWith("agent send") || c.startsWith("agent prompt")));
		o.set({ status: "idle" });
		o.touch("answered");
		assert.equal(await d.done, 0, d.got.err);
	});

	test("a drain ends on the wait limit, an interrupt or --drain-off, and subagents start as before", async (t) => {
		const o = await fleet(t);
		o.touch("subagent");
		await until(() => o.published()?.safe === false);

		const late = await o.run(["--drain", "--wait", "0", NAME]);
		assert.equal(late.code, 1);
		assert.match(late.err, /was not safe within 0s \(subagents are running\): the drain is called off/);
		assert.equal(o.drainMark(), undefined);
		assert.equal(await o.callAgent(), null);

		const interrupted = o.start();
		await until(() => o.drainMark() !== undefined);
		assert.equal((await o.callAgent())!.block, true);
		const first = o.drainMark().expires;
		await until(() => o.drainMark().expires > first); // refreshed while the command waits
		interrupted.child.kill("SIGTERM");
		await interrupted.done;
		assert.equal(o.drainMark(), undefined);
		assert.equal(await o.callAgent(), null);

		const off = o.start();
		await until(() => o.drainMark() !== undefined);
		assert.match((await o.run(["--drain", NAME])).err, /already being drained/);
		const called = await o.run(["--drain-off", PANE]);
		assert.equal(called.code, 0, called.err);
		assert.equal(await off.done, 1);
		assert.match(off.got.err, /was called off/);
		assert.equal(await o.callAgent(), null);
		assert.ok(o.alive(o.first));
		assert.match((await o.run(["--drain-off", NAME])).err, /no drain to call off/);
	});

	// A jq of the command's own: the script gets the real one's path.
	const wrapJq = (o: { T: string }, script: (jq: string) => string) => {
		const jq = execFileSync("bash", ["-c", "command -v jq"], { encoding: "utf8" }).trim();
		fs.writeFileSync(path.join(o.T, "bin/jq"), `#!/bin/bash\n${script(jq)}`, { mode: 0o755 });
	};

	test("a drain goes on when one read of its mark does not parse, not ending as called off", async (t) => {
		const o = await fleet(t);
		// The first read of whose the mark is fails as jq does on a half-written one.
		wrapJq(
			o,
			(jq) => `[[ "$*" == *'.since // 0'* ]] && rm "$FAKE/torn" 2>/dev/null || exec ${jq} "$@"
echo 'jq: parse error: Unfinished JSON term at EOF' >&2
exit 5
`,
		);
		o.touch("torn");
		const r = await o.run(["--drain", NAME]);
		assert.ok(!fs.existsSync(path.join(o.T, "torn")), "no read failed");
		assert.equal(r.code, 0, r.err);
		assert.notEqual(o.world().pid, o.first);
	});

	test("a drain called off while the command refreshes its mark ends as called off, and the mark stays gone", async (t) => {
		const o = await fleet(t);
		// $FAKE/call-off is "<before|after> <waiting|marked>": the mark is removed before the refresh reads it, or between
		// its read and its write, in the wait or after the session is marked as restarting. The refresh's last argument is it.
		wrapJq(
			o,
			(jq) => `read -r when caller <"$FAKE/call-off"
at=waiting; [ ! -f "$XDG_STATE_HOME/pibbi/restarting/${NAME}.json" ] || at=marked
[[ "$*" == *'.expires = $expires'* && $caller == "$at" ]] || exec ${jq} "$@"
[ "$when" != before ] || rm "\${@: -1}"
${jq} "$@"; status=$?
[ "$when" != after ] || rm "\${@: -1}"
exit $status
`,
		);
		for (const point of ["before waiting", "after waiting", "before marked", "after marked"]) {
			fs.writeFileSync(path.join(o.T, "call-off"), `${point}\n`);
			const r = await o.run(["--drain", NAME]);
			assert.equal(r.code, 1, `${point}: ${r.out}${r.err}`);
			assert.match(r.err, /the drain of spec7-owner was called off/, point);
			assert.deepEqual([o.files("drain"), o.files("restarting"), o.files("quit"), o.files("failed")], [[], [], [], []], point);
			assert.ok(o.alive(o.first), point);
		}
	});

	test("a drain whose mark cannot be refreshed, though it is still there, ends with cannot write and leaves it whole", async (t) => {
		const o = await fleet(t);
		// The refresh's jq does as $FAKE/refresh says: fails, or prints nothing and succeeds. Each read of whose the mark is
		// keeps a copy, so the last one is the mark as the command left it.
		wrapJq(
			o,
			(jq) => `[[ "$*" != *'.since // 0'* ]] || cp "\${@: -1}" "$FAKE/seen"
[[ "$*" == *'.expires = $expires'* ]] || exec ${jq} "$@"
[ "$(cat "$FAKE/refresh")" = empty ]
`,
		);
		for (const how of ["fails", "empty"]) {
			fs.writeFileSync(path.join(o.T, "refresh"), `${how}\n`);
			const r = await o.run(["--drain", NAME]);
			assert.equal(r.code, 1, `${how}: ${r.out}${r.err}`);
			assert.match(r.err, /cannot write .*drain\/spec7-owner\.json/, how);
			assert.doesNotMatch(r.out + r.err, /called off/, how);
			assert.equal(JSON.parse(o.read("seen")).name, NAME, how);
			assert.deepEqual(o.files("drain"), [], how);
			assert.ok(o.alive(o.first), how);
		}
	});

	test("the command asks the session right before the quit: a plain restart refuses with every reason, a drain waits on", async (t) => {
		const o = await fleet(t);
		o.touch("subagent");
		o.touch("editor");
		await until(() => o.published()?.reasons.length === 2);
		const refused = await o.run();
		assert.equal(refused.code, 1);
		assert.match(refused.err, /refused: spec7-owner: unsent text in the editor; subagents are running/);
		assert.ok(o.alive(o.first));

		const late = await fleet(t);
		late.touch("late");
		const d = late.start(["--drain", "--turn", path.join(late.T, "turn"), NAME]);
		assert.equal(await d.done, 0, d.got.err);
		assert.match(d.got.out, /waiting for spec7-owner: queued messages/);
	});

	test("--drain refuses a session that publishes no state, and takes no other option", async (t) => {
		const o = await fleet(t, { oldCode: true });
		const r = await o.run(["--drain", NAME]);
		assert.equal(r.code, 1);
		assert.match(r.err, /publishes no state .*cannot be drained/);
		assert.deepEqual(o.files("drain"), []);
		assert.equal((await o.run(["--drain", "--old-code", NAME])).code, 2);
		assert.equal((await o.run(["--drain", "--wait", "soon", NAME])).code, 2);
	});

	test("the restarted session has to run the installed version; one too old to say so is only mentioned", async (t) => {
		const stale = await fleet(t);
		stale.touch("stale-version");
		// The first process already runs stale code, as after an update; so does this one after the restart.
		const r = await stale.run();
		assert.equal(r.code, 4);
		assert.match(r.err, /Missing: the installed version \(loaded 0{40}, installed [0-9a-f]{40}\)/);

		const silent = await fleet(t);
		silent.touch("no-state");
		const s = await silent.run();
		assert.equal(s.code, 0, s.err);
		assert.match(s.err, /publishes no state .*version was not checked/);
	});
});
