/**
 * The rolling update: the real rollout.sh and restart.sh in a fake install (a real git clone of a real origin),
 * against a fake herdr, gh and pi first on PATH. A fake pi session is a real process running the real restart-quit,
 * drain, session-state and rollout extensions on a fake host; `pi update` resets the clone to origin's main.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import rollout from "../extensions/rollout.ts";
import { tmpDir } from "./sandbox.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = `${REPO}/extensions`;
const SCRIPTS = "skills/pibbi/herr-nilsson";

// $FAKE/<what>-<pane> steers one session: busy (a turn runs), question (one is open), old (code without the state
// files and restart extensions), start-fails, slow-start, outside (of herdr), focused, focus-late (the user comes to the
// pane when its restart has begun).
const FAKE_PI = `#!/usr/bin/env node
(async () => {
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const F = process.env.FAKE, args = process.argv.slice(2), pane = process.env.HERDR_PANE_ID;
const install = F + "/agent/git/github.com/daveHylde/Pibbi";
if (args[0] === "update") {
  fs.appendFileSync(F + "/pi.log", args.join(" ") + "\\n");
  if (fs.existsSync(F + "/update-fails")) process.exit(1);
  if (fs.existsSync(F + "/during-update")) execFileSync("bash", [F + "/during-update"]);
  execFileSync("git", ["-C", install, "fetch", "--quiet"]);
  execFileSync("git", ["-C", install, "reset", "--quiet", "--hard", "origin/main"]);
  return;
}
const has = (f) => fs.existsSync(F + "/" + f + "-" + pane);
const event = (what) => fs.appendFileSync(F + "/events.log", what + " " + pane + "\\n");
const session = args[args.indexOf("--session") + 1];
// The fake keeps the pane for itself; the extensions see none.
if (has("outside")) delete process.env.HERDR_PANE_ID;
const handlers = [], bus = [];
const pi = {
  on: (n, h) => handlers.push([n, h]),
  events: {
    on: (n, h) => { const b = [n, h]; bus.push(b); return () => bus.splice(bus.indexOf(b), 1); },
    emit: (n, d) => bus.filter((b) => b[0] === n).forEach((b) => b[1](d)),
  },
  sendUserMessage: () => fs.appendFileSync(F + "/prompts.log", pane + "\\n"),
};
const ctx = {
  hasUI: true,
  isIdle: () => !has("busy"),
  hasPendingMessages: () => false,
  sessionManager: { getSessionFile: () => session },
  ui: { notify: () => {}, getEditorText: () => "" },
  shutdown: () => { event("quit"); setTimeout(() => process.exit(0), 100); },
};
if (!has("old")) {
(await import("${EXT}/restart-quit.ts")).default(pi, { intervalMs: 20 });
(await import("${EXT}/drain.ts")).default(pi, { intervalMs: 20 });
(await import("${EXT}/session-state.ts")).default(pi, { pollMs: 50, root: install });
(await import("${EXT}/rollout.ts")).default(pi, { intervalMs: 100, root: install });
}
handlers.filter((h) => h[0] === "session_start").forEach((h) => h[1]({}, ctx));
let asked = false;
setInterval(() => { try { process.kill(Number(process.env.TEST_PID), 0); } catch { process.exit(0); } }, 1000); // a killed test run cleans nothing up
setInterval(() => {
  if (has("question") !== asked) { asked = !asked; pi.events.emit("herdr:blocked", { active: asked }); }
}, 20);
fs.writeFileSync(F + "/ready-" + process.pid, "");
})();
`;

const FAKE_HERDR = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const F = process.env.FAKE, has = (f) => fs.existsSync(F + "/" + f);
const argv = process.argv.slice(2), [group, verb] = argv;
const file = (pane) => F + "/world/" + pane + ".json";
const read = (pane) => JSON.parse(fs.readFileSync(file(pane), "utf8"));
const save = (a) => { fs.writeFileSync(file(a.pane) + ".tmp", JSON.stringify(a)); fs.renameSync(file(a.pane) + ".tmp", file(a.pane)); };
const alive = (pid) => { try { return fs.readFileSync("/proc/" + pid + "/stat", "utf8").split(") ").pop()[0] !== "Z"; } catch { return false; } };
const restarting = (a) => fs.existsSync(F + "/state/pibbi/restarting") && fs.readdirSync(F + "/state/pibbi/restarting").some((f) => f.endsWith(".json") && JSON.parse(fs.readFileSync(F + "/state/pibbi/restarting/" + f, "utf8")).pane === a.pane);
const shown = (a) => ({ focused: has("focused-" + a.pane) || (has("focus-late-" + a.pane) && restarting(a)), agent: "pi", pane_id: a.pane, name: a.name, cwd: a.cwd, agent_status: has("busy-" + a.pane) ? "working" : "idle",
  agent_session: { kind: "path", value: a.session } });
const agents = () => fs.readdirSync(F + "/world").filter((f) => f.endsWith(".json")).sort().map((f) => read(f.slice(0, -5))).filter((a) => alive(a.pid) && !has("outside-" + a.pane)).map(shown);
const out = (result) => console.log(JSON.stringify({ result }));
const paneArg = () => argv[argv.indexOf("--pane") + 1];
const boardPid = () => Number(fs.readFileSync(F + "/board.pid", "utf8"));
if (group === "pane" && verb === "list") out({ panes: has("board.pid") ? [{ pane_id: "w9:t", label: "tingfinn" }] : [] });
else if (group === "pane" && verb === "process-info" && paneArg() === "w9:t")
  out({ process_info: { foreground_processes: alive(boardPid()) ? [{ name: "tingfinn", pid: boardPid() }] : [] } });
else if (group === "pane" && verb === "run") {
  const [cd, command] = argv[3].split(" && ");
  const child = spawn("bash", ["-c", cd + " && exec " + command], { detached: true, stdio: "ignore" });
  child.unref();
  fs.appendFileSync(F + "/pids", child.pid + "\\n");
  fs.writeFileSync(F + "/board.pid", String(child.pid));
}
else if (group === "machine") console.log(JSON.stringify(has("machines") ? [{ label: "desktop", target: "desktop.internal", enabled: true }] : []));
else if (group === "--machine") out({ agents: [{ name: "herr-nilsson-y" }, { name: "other" }] });
else if (group === "agent" && verb === "list") out({ agents: agents() });
else if (group === "agent" && verb === "get") { const a = agents().find((x) => x.pane_id === argv[2]); if (!a) process.exit(1); out({ agent: a }); }
else if (group === "pane" && verb === "send-keys") fs.appendFileSync(F + "/keys.log", argv.slice(2).join(" ") + "\\n");
else if (group === "pane" && verb === "get") { read(argv[2]); out({ pane: { focused: has("focused-" + argv[2]) } }); }
else if (group === "pane" && verb === "process-info") { const a = read(paneArg()); out({ process_info: { foreground_processes: alive(a.pid) ? [{ name: "pi", pid: a.pid }] : [] } }); }
else if (group === "agent" && verb === "start") {
  const a = read(paneArg()), args = argv.slice(argv.indexOf("--") + 1);
  if (has("start-fails-" + a.pane)) { console.error("agent did not become ready"); process.exit(1); }
  if (has("slow-start-" + a.pane)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  const child = spawn(F + "/bin/pi", args, { cwd: a.cwd, detached: true, stdio: ["ignore", "ignore", fs.openSync(F + "/pi.err", "a")], env: { ...process.env, HERDR_PANE_ID: a.pane } });
  child.unref();
  fs.appendFileSync(F + "/pids", child.pid + "\\n");
  const wait = () => {
    if (!has("ready-" + child.pid)) return setTimeout(wait, 20);
    save({ ...a, pid: child.pid, name: argv[2], session: args[args.indexOf("--session") + 1] });
    fs.appendFileSync(F + "/events.log", "started " + a.pane + "\\n");
  };
  wait();
} else process.exit(2);
`;

// The "tingfinn" in pane w9:t: bash under tingfinn's name, answering restart-board.sh's quit request as $FAKE/board
// says: old (does not know it), draft (unsent text), else it quits.
const FAKE_TINGFINN = `
echo "started tingfinn" >>"$FAKE/events.log"
req=$XDG_STATE_HOME/pibbi/quit/$$.json
while kill -0 "$TEST_PID" 2>/dev/null; do
  mode=$(cat "$FAKE/board")
  if [ -f "$req" ] && [ "$mode" != old ]; then
    id=$(jq -r .id "$req")
    rm "$req"
    ok=true why=
    [ "$mode" != draft ] || ok=false why="unsent text in the board's input field"
    jq -nc --arg id "$id" --arg why "$why" --argjson ok "$ok" '{id: $id, ok: $ok, reason: $why}' >"$XDG_STATE_HOME/pibbi/quit/$$.answer.json"
    [ "$ok" != true ] || { echo "quit tingfinn" >>"$FAKE/events.log"; exit 0; }
  fi
  sleep 0.1
done
`;

// $FAKE/ci/<sha> holds what gh answers: success, failure, running or unreadable.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const F = process.env.FAKE, argv = process.argv.slice(2);
fs.appendFileSync(F + "/gh.log", argv.join(" ") + "\\n");
let ci;
try { ci = fs.readFileSync(F + "/ci/" + argv[argv.indexOf("--commit") + 1], "utf8"); } catch { console.log("[]"); process.exit(0); }
if (ci === "unreadable") process.exit(1);
console.log(JSON.stringify([ci === "running" ? { status: "in_progress", conclusion: "" } : { status: "completed", conclusion: ci }, { status: "completed", conclusion: "cancelled" }]));
`;

// The other machine is $FAKE/desktop: ssh runs the command there, on its own home and state.
const FAKE_SSH = `#!/bin/bash
echo "$*" >>"$FAKE/ssh.log"
[ -f "$FAKE/ssh-fails" ] && exit 255
while [ "$1" != -- ]; do shift; done
HOME="$FAKE/desktop" XDG_STATE_HOME="$FAKE/desktop/state" bash -c "$3"
`;

const FAKE_NOTIFY = `#!/bin/bash
echo "$*" >>"$FAKE/notify.log"
`;

const fleets: string[] = [];
const children: number[] = [];
// After each test: what it left running would slow down every later one.
afterEach(() => {
	for (const dir of fleets.splice(0)) {
		fs.rmSync(path.join(dir, "agent/settings.json"), { force: true });
		const pids = fs.existsSync(`${dir}/pids`) ? fs.readFileSync(`${dir}/pids`, "utf8").split("\n").filter(Boolean).map(Number) : [];
		for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch {}
	}
	for (const pid of children.splice(0)) try { process.kill(-pid, "SIGKILL"); } catch {}
});

const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, what = "the condition", ms = 30_000) {
	for (const from = Date.now(); !check(); ) {
		if (Date.now() - from > ms) assert.fail(`timed out waiting for ${what}`);
		await tick(30);
	}
}

interface Seat {
	name: string;
	/** No mailbox: one of David's own sessions. */
	own?: boolean;
	/** Publishes no state: code from before the state files. */
	old?: boolean;
	busy?: boolean;
	/** Outside herdr. */
	outside?: boolean;
	/** Started with --api-key. */
	key?: boolean;
}

/** Sessions `seats` in panes w1:p1…, all on the first commit, started in this order. */
async function fleet(seats: Seat[], tingfinn?: "new" | "old" | "draft") {
	const T = tmpDir("rollout-");
	fleets.push(T);
	const dirs = { bin: `${T}/bin`, state: `${T}/state`, ci: `${T}/ci`, world: `${T}/world`, work: `${T}/work` };
	for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
	for (const [name, text] of [["pi", FAKE_PI], ["herdr", FAKE_HERDR], ["gh", FAKE_GH], ["ssh", FAKE_SSH], ["notify-send", FAKE_NOTIFY]]) fs.writeFileSync(`${dirs.bin}/${name}`, text, { mode: 0o755 });
	const env: NodeJS.ProcessEnv = {
		...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HERDR_|PIBBI_|GIT_)/.test(key))),
		PATH: `${dirs.bin}:${process.env.PATH}`,
		HOME: T,
		FAKE: T,
		TEST_PID: String(process.pid),
		XDG_STATE_HOME: dirs.state,
		PI_CODING_AGENT_DIR: `${T}/agent`,
		PIBBI_WIZARD_STATE: `${T}/wizards`,
		PIBBI_RESTART_WAIT: "10",
		PIBBI_BOARD_TAKE_WAIT: "2",
		PIBBI_BOARD_SETTLE: "0.5",
		PIBBI_ROLLOUT_STAMP_S: "0",
		PIBBI_ROLLOUT_POLL_S: "0.2",
		PIBBI_ROLLOUT_DRAIN_WAIT: "30",
		PIBBI_ROLLOUT_IDLE_WAIT: "30",
	};
	const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env, encoding: "utf8" }).trim();
	execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", `${T}/origin.git`], { env });
	git(dirs.work, "init", "--quiet", "--initial-branch=main");
	git(dirs.work, "remote", "add", "origin", `${T}/origin.git`);
	const commit = (ci?: string) => {
		git(dirs.work, "commit", "--quiet", "--allow-empty", "-m", "next");
		git(dirs.work, "push", "--quiet", "origin", "main");
		const sha = git(dirs.work, "rev-parse", "HEAD");
		if (ci) fs.writeFileSync(`${dirs.ci}/${sha}`, ci);
		return sha;
	};
	const first = commit("success");
	const install = `${T}/agent/git/github.com/daveHylde/Pibbi`;
	execFileSync("git", ["clone", "--quiet", `${T}/origin.git`, install], { env });
	fs.mkdirSync(`${install}/${SCRIPTS}`, { recursive: true });
	for (const script of ["rollout.sh", "restart.sh", "agent-checks.sh", "mail.sh", "restart-board.sh", "peers.sh"]) fs.symlinkSync(`${REPO}/${SCRIPTS}/${script}`, `${install}/${SCRIPTS}/${script}`);
	// The build: the binary is bash under tingfinn's name; $FAKE/broken fails it.
	const binary = `${T}/tingfinn`;
	fs.mkdirSync(`${install}/tingfinn`);
	fs.writeFileSync(`${install}/tingfinn/build.sh`, `[ ! -f "${T}/broken" ] || exit 1\necho "${binary}"\n`);
	const boardArgs = [`${T}/tingfinn.sh`, "--decisions", "a b"];
	const boardPid = () => Number(fs.readFileSync(`${T}/board.pid`, "utf8"));
	if (tingfinn) {
		fs.copyFileSync(execFileSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).trim(), binary);
		fs.chmodSync(binary, 0o755);
		fs.writeFileSync(`${T}/tingfinn.sh`, FAKE_TINGFINN);
		fs.writeFileSync(`${T}/board`, tingfinn);
		const child = spawn(binary, boardArgs, { cwd: T, env, detached: true, stdio: "ignore" });
		child.unref();
		fs.writeFileSync(`${T}/board.pid`, String(child.pid));
		fs.appendFileSync(`${T}/pids`, `${child.pid}\n`);
	}

	const touch = (what: string) => fs.writeFileSync(`${T}/${what}`, "");
	const remove = (what: string) => fs.rmSync(`${T}/${what}`, { force: true });
	const read = (file: string) => (fs.existsSync(`${T}/${file}`) ? fs.readFileSync(`${T}/${file}`, "utf8") : "");
	const lines = (file: string) => read(file).split("\n").filter(Boolean);
	const paneOf = (name: string) => `w1:p${seats.findIndex((s) => s.name === name) + 1}`;
	const world = (name: string) => JSON.parse(read(`world/${paneOf(name)}.json`)) as { pid: number };
	const state = (name: string) => {
		try {
			return JSON.parse(read(`state/pibbi/sessions/${world(name).pid}.json`)) as { loaded: string; safe: boolean };
		} catch {
			return undefined;
		}
	};
	const open = (name: string) => {
		const pane = paneOf(name);
		const session = `${T}/${name}.jsonl`;
		fs.writeFileSync(session, "");
		if (!fs.existsSync(`${T}/world/${pane}.json`)) fs.writeFileSync(`${T}/world/${pane}.json`, JSON.stringify({ pane, name, cwd: T, pid: 0, session }));
		execFileSync(`${dirs.bin}/herdr`, ["agent", "start", name, "--kind", "pi", "--pane", pane, "--", ...(seats.find((s) => s.name === name)?.key ? ["--api-key", "sk"] : []), "--session", session], { env });
	};
	for (const seat of seats) {
		const pane = paneOf(seat.name);
		if (seat.busy) touch(`busy-${pane}`);
		if (!seat.own) execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", seat.name], { env: { ...env, HERDR_PANE_ID: pane } });
		if (seat.old) touch(`old-${pane}`);
		if (seat.outside) touch(`outside-${pane}`);
		open(seat.name);
		if (!seat.old) await until(() => state(seat.name) !== undefined, `${seat.name}'s state`);
	}
	if (tingfinn) await until(() => read("events.log").includes("started tingfinn"), "tingfinn");
	remove("events.log");

	/** One look, as the extension starts it (with the caller's pane in the environment). */
	const look = (extra: NodeJS.ProcessEnv = {}) => {
		const child = spawn("bash", [`${install}/${SCRIPTS}/rollout.sh`], { env: { ...env, HERDR_PANE_ID: paneOf(seats[0].name), ...extra }, stdio: "ignore", detached: true });
		children.push(child.pid!);
		return new Promise<number | null>((resolve, reject) => {
			const late = setTimeout(() => reject(new Error(`the look did not end:\n${read("state/pibbi/rollout.log")}`)), 180_000);
			child.on("close", (code) => (clearTimeout(late), resolve(code)));
		});
	};
	const status = () => JSON.parse(read("state/pibbi/rollout.json") || "null") as
		| { version: string; phase: string; error: string | null; notice: string | null; sessions: Record<string, { status: string; error: string | null }>; failed: { version: string; names: string[] } | null }
		| null;
	const statuses = () => Object.fromEntries(Object.entries(status()!.sessions).map(([name, s]) => [name, s.status]));
	const events = () => lines("events.log").map((line) => line.replace(/w1:p\d+/, (pane) => seats[Number(pane.slice(4)) - 1].name));
	const mailed = (box: string) => {
		const dir = `${dirs.state}/herr-nilsson/mail/${box}/new`;
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(`${dir}/${f}`, "utf8")) : [];
	};
	const drains = () => (fs.existsSync(`${dirs.state}/pibbi/drain`) ? fs.readdirSync(`${dirs.state}/pibbi/drain`).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : []);
	const free = (name: string) => remove(`busy-${paneOf(name)}`);
	const boardCommand = () => fs.readFileSync(`/proc/${boardPid()}/cmdline`, "utf8").split("\0").filter(Boolean);
	return { boardPid, boardCommand, T, env, install, first, commit, touch, remove, read, lines, paneOf, world, state, open, look, status, statuses, events, mailed, drains, free };
}

test("a green main is rolled out: Pibbi alone is updated, one idle session first, then the others drain at once, herr-nilsson and tingfinn last; others are left alone", async () => {
	const o = await fleet([
		{ name: "spec1-owner", busy: true },
		{ name: "spec2-owner" },
		{ name: "spec3-owner", busy: true },
		{ name: "herr-nilsson-x" },
		{ name: "davids", own: true },
		{ name: "ancient", old: true },
	], "new");
	const before = { pid: o.boardPid(), command: o.boardCommand() };
	const next = o.commit("success");
	const done = o.look();
	await until(() => o.drains().join() === "spec1-owner,spec3-owner", "both busy sessions to drain");
	assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
	// Merged during the rollout: not taken by this one.
	const later = o.commit("success");
	o.free("spec1-owner");
	await until(() => o.events().includes("started spec1-owner"), "spec1's restart");
	// One still waits: herr-nilsson and tingfinn do too.
	await tick(600);
	assert.ok(!o.events().some((e) => /herr-nilsson|tingfinn/.test(e)), o.events().join());
	o.free("spec3-owner");
	assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.lines("pi.log"), ["update --extension git:github.com/daveHylde/Pibbi --no-approve"]);
	for (const name of ["spec1-owner", "spec2-owner", "spec3-owner", "herr-nilsson-x"]) assert.equal(o.state(name)!.loaded, next, name);
	assert.equal(o.state("davids")!.loaded, o.first);
	assert.ok(!o.events().some((e) => /davids|ancient/.test(e)), o.events().join());
	assert.deepEqual(o.events().slice(-4), ["quit herr-nilsson-x", "started herr-nilsson-x", "quit tingfinn", "started tingfinn"]);
	assert.notEqual(o.boardPid(), before.pid);
	assert.ok(o.lines("keys.log").includes("w9:t ctrl+u"));
	assert.deepEqual(o.boardCommand(), before.command);
	assert.match(o.read("state/pibbi/rollout.log"), /publishes no state: ancient \(pane w1:p6\)/);
	assert.equal(o.status()!.phase, "done");
	assert.equal(o.status()!.version, next);
	assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "restarted", "spec3-owner": "restarted", ancient: "no-state", "herr-nilsson-x": "restarted", tingfinn: "restarted" });
	assert.equal(o.status()!.failed, null);

	// The next look takes the later merge.
	await o.look();
	assert.equal(o.lines("pi.log").length, 2);
	assert.equal(o.state("spec3-owner")!.loaded, later);
});

test("a rollout leaves a parked session alone and still finishes; dropped from parked, the next look takes it (#457)", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner" }, { name: "davids", own: true }]);
	const park = (names: string[]) => {
		fs.mkdirSync(`${o.T}/agent/herr-nilsson`, { recursive: true });
		fs.writeFileSync(`${o.T}/agent/herr-nilsson/o_x.decisions.json`, JSON.stringify({ version: 1, parked: names.map((name) => ({ name, reason: "later" })) }));
	};
	park(["spec1-owner", "davids"]);
	const next = o.commit("success");
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
	assert.deepEqual(o.drains(), []);
	assert.equal(o.status()!.phase, "done");

	park([]);
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.state("spec1-owner")!.loaded, next);
	assert.equal(o.state("davids")!.loaded, next);
});

test("a parked session an earlier rollout did not get back is neither retried nor a reason for a new rollout (#457)", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	fs.mkdirSync(`${o.T}/agent/herr-nilsson`, { recursive: true });
	fs.writeFileSync(`${o.T}/agent/herr-nilsson/o_x.decisions.json`, JSON.stringify({ version: 1, parked: [{ name: "spec9-owner", reason: "later" }] }));
	const lost = `${o.T}/state/pibbi/failed/spec9-owner.json`;
	fs.mkdirSync(`${o.T}/state/pibbi/failed`, { recursive: true });
	fs.writeFileSync(lost, JSON.stringify({ name: "spec9-owner", pane_id: "w1:p9", session: "/gone.jsonl", pid: 999999 }));

	// Nothing else is on old code: the parked one starts no rollout of the installed main.
	assert.equal(await o.look(), 0);
	assert.equal(o.status(), null);

	o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "done");
	assert.ok(!o.read("state/pibbi/rollout.log").includes("spec9-owner"), o.read("state/pibbi/rollout.log"));
	assert.ok(fs.existsSync(lost));
});

test("a red, running or unreadable CI changes nothing, and looks share one result through the stamp", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	for (const ci of ["failure", "running", "unreadable", undefined]) {
		o.commit(ci);
		assert.equal(await o.look(), 0);
	}
	assert.equal(o.lines("gh.log").length, 4);
	assert.match(o.lines("gh.log")[0], /^run list --commit [0-9a-f]{40} --branch main --workflow smoke\.yml /);
	assert.deepEqual(o.lines("pi.log"), []);
	assert.deepEqual(o.events(), []);
	o.commit("success");
	await o.look({ PIBBI_ROLLOUT_STAMP_S: "270" });
	assert.equal(o.lines("gh.log").length, 4);
	await o.look();
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
});

test("two looks at once make one rollout; main moving during the update holds every restart until that commit is green", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	fs.writeFileSync(`${o.T}/moved`, "");
	fs.writeFileSync(
		`${o.T}/during-update`,
		`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && git rev-parse HEAD > ${o.T}/moved && printf running > ${o.T}/ci/$(cat ${o.T}/moved)\n`,
	);
	const both = [o.look(), o.look()];
	await until(() => o.status()?.phase === "waiting-ci", "the wait for CI");
	await tick(600);
	assert.deepEqual(o.events(), []);
	const moved = o.read("moved").trim();
	assert.equal(o.status()!.version, moved);
	fs.writeFileSync(`${o.T}/ci/${moved}`, "success");
	assert.deepEqual(await Promise.all(both), [0, 0]);
	assert.equal(o.lines("pi.log").length, 1);
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	assert.equal(o.state("spec1-owner")!.loaded, moved);
});

test("a red commit that main moved to ends the rollout", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	fs.writeFileSync(
		`${o.T}/during-update`,
		`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && printf failure > ${o.T}/ci/$(git rev-parse HEAD)\n`,
	);
	assert.equal(await o.look(), 0);
	assert.equal(o.status()!.phase, "ci-red");
	await o.look();
	assert.deepEqual(o.events(), []);
	assert.equal(o.lines("pi.log").length, 1);
});

test("with no idle session the first to become safe goes first, alone", async () => {
	const o = await fleet([{ name: "spec1-owner", busy: true }, { name: "spec2-owner", busy: true }]);
	o.commit("success");
	const done = o.look();
	await until(() => o.status()?.phase === "first", "the wait for a first session");
	await tick(600);
	assert.deepEqual(o.drains(), []);
	o.free("spec2-owner");
	await until(() => o.drains().join() === "spec1-owner", "the other to drain");
	assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
	o.free("spec1-owner");
	assert.equal(await done, 0);
	assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "restarted" });
});

test("a safe session with mail waiting does not go first, and a session whose pane is closed meanwhile is no failure", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner" }, { name: "spec3-owner", busy: true }]);
	fs.writeFileSync(`${o.T}/state/herr-nilsson/mail/spec1-owner/new/1.msg`, "news");
	o.commit("success");
	const done = o.look();
	await until(() => o.drains().includes("spec3-owner"), "spec3 to drain");
	assert.deepEqual(o.events().slice(0, 2), ["quit spec2-owner", "started spec2-owner"]);
	const { pid } = o.world("spec3-owner");
	o.remove(`world/${o.paneOf("spec3-owner")}.json`);
	process.kill(pid, "SIGKILL");
	assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.statuses()["spec3-owner"], "refused");
	assert.equal(o.statuses()["spec1-owner"], "restarted");
	assert.deepEqual(o.mailed("herr-nilsson-x"), []);
});

test("a session that is never safe is refused, not failed: no mail, and the next look takes it without another update", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }]);
	o.touch(`question-${o.paneOf("spec1-owner")}`);
	await until(() => o.state("spec1-owner")?.safe === false, "the question");
	const next = o.commit("success");
	assert.equal(await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "unfinished");
	assert.match(o.status()!.sessions["spec1-owner"].error!, /not safe within 1s \(a question is open\)/);
	assert.equal(o.status()!.failed, null);
	assert.deepEqual(o.mailed("herr-nilsson-x"), []);
	assert.deepEqual(o.events(), []);
	o.remove(`question-${o.paneOf("spec1-owner")}`);
	await until(() => o.state("spec1-owner")?.safe === true, "the answer");
	await o.look();
	assert.equal(o.state("spec1-owner")!.loaded, next);
	assert.equal(o.lines("pi.log").length, 1);
	assert.equal(o.status()!.phase, "done");
});

test("the first failure stops the rollout, calls off drains, mails once, and the next green main starts with the session that failed", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner" }, { name: "spec3-owner", busy: true }, { name: "spec4-owner", busy: true }]);
	const bad = o.commit("success");
	o.touch(`start-fails-${o.paneOf("spec2-owner")}`);
	assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "failed");
	assert.deepEqual(o.status()!.failed, { version: bad, names: ["spec2-owner"] });
	assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "failed", "spec3-owner": "refused", "spec4-owner": "refused" });
	// No tingfinn runs here to tell the user.
	assert.match(o.read("notify.log"), /Pibbi rollout stopped.*spec2-owner is not back/s);
	assert.match(o.status()!.notice!, /spec2-owner is not back/);
	assert.match(o.status()!.sessions["spec3-owner"].error!, /called off/);
	assert.deepEqual(o.drains().filter((name) => name === "spec3-owner"), []);
	const mail = o.mailed("herr-nilsson-x");
	assert.equal(mail.length, 1);
	assert.match(mail[0], new RegExp(`rollout of ${bad.slice(0, 7)} stopped.*spec2-owner: spec2-owner is not back\\. Missing: a ready agent.*resume by hand: cd `, "s"));
	assert.ok(!o.events().some((e) => e.includes("herr-nilsson")), o.events().join());

	// The same commit is not tried again.
	o.remove("gh.log");
	o.free("spec3-owner");
	assert.equal(await o.look(), 0);
	assert.deepEqual(o.lines("gh.log"), []);
	assert.equal(o.events().filter((e) => e === "quit spec3-owner").length, 0);

	// Somebody brings the failed one back (on the broken version); the fix is merged.
	o.remove(`start-fails-${o.paneOf("spec2-owner")}`);
	o.free("spec4-owner");
	o.open("spec2-owner");
	await until(() => o.state("spec2-owner") !== undefined, "spec2's state");
	o.remove("events.log");
	const fix = o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.events()[0], "quit spec2-owner");
	assert.equal(o.events()[1], "started spec2-owner");
	for (const name of ["spec1-owner", "spec2-owner", "spec3-owner", "spec4-owner"]) assert.equal(o.state(name)!.loaded, fix, name);
	assert.equal(o.status()!.failed!.names.length, 0);
});

test("the drained sessions quit one at a time, each once the one before is back", async () => {
	const o = await fleet([1, 2, 3, 4].map((n) => ({ name: `spec${n}-owner` })));
	o.touch(`slow-start-${o.paneOf("spec3-owner")}`);
	o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	const events = o.events();
	assert.equal(events.length, 8, events.join());
	for (let i = 0; i < 8; i += 2) assert.equal(events[i + 1], events[i].replace("quit", "started"), events.join());
});

test("the next green main starts the session again that the last rollout did not get back", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
	o.commit("success");
	o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
	assert.equal(await o.look(), 1);
	o.remove(`start-fails-${o.paneOf("spec1-owner")}`);
	o.remove("events.log");
	// The user types in its pane, and the other one is not done.
	o.touch(`focused-${o.paneOf("spec1-owner")}`);
	o.commit("success");
	await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" });
	assert.deepEqual(o.events(), []);
	assert.match(o.status()!.sessions["spec1-owner"].error!, /is focused/);
	o.remove(`focused-${o.paneOf("spec1-owner")}`);
	o.free("spec2-owner");
	const fix = o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["started spec1-owner", "quit spec2-owner", "started spec2-owner"]);
	for (const name of ["spec1-owner", "spec2-owner"]) assert.equal(o.state(name)!.loaded, fix, name);
	assert.deepEqual(fs.readdirSync(`${o.T}/state/pibbi/failed`), []);
});

test("a lost session whose old pi still quits or whose pane is focused is started by a later look at the same commit", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	o.remove("events.log");
	// Its pi hangs in the quit: nothing published any more, but the process is there.
	const { pid, sessionFile } = JSON.parse(JSON.stringify(o.state("spec1-owner"))) as { pid: number; sessionFile: string };
	const lost = `${o.T}/state/pibbi/failed/spec1-owner.json`;
	const { cwd } = o.world("spec1-owner") as unknown as { cwd: string };
	process.kill(pid, "SIGSTOP");
	fs.rmSync(`${o.T}/state/pibbi/sessions/${pid}.json`);
	fs.mkdirSync(path.dirname(lost), { recursive: true });
	fs.writeFileSync(lost, JSON.stringify({ name: "spec1-owner", pane_id: o.paneOf("spec1-owner"), cwd, session: sessionFile, pid, carryOn: false, retries: 0, flags: [] }));
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.match(o.read("state/pibbi/rollout.log"), /still quitting: spec1-owner/);
	assert.deepEqual([o.events(), fs.existsSync(lost)], [[], true]);

	process.kill(pid, "SIGKILL");
	o.touch(`focused-${o.paneOf("spec1-owner")}`);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.match(o.status()!.sessions["spec1-owner"].error!, /is focused/);
	assert.deepEqual([o.events(), fs.existsSync(lost)], [[], true]);

	o.remove(`focused-${o.paneOf("spec1-owner")}`);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual([o.events(), fs.existsSync(lost)], [["started spec1-owner"], false]);
});

test("a session that came back by hand and was closed again is not reopened", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
	assert.equal(await o.look(), 1);
	o.remove(`start-fails-${o.paneOf("spec1-owner")}`);
	o.open("spec1-owner");
	await until(() => o.state("spec1-owner") !== undefined, "its state");
	process.kill(o.world("spec1-owner").pid, "SIGKILL");
	o.remove("events.log");
	o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), []);
});

test("a restart command killed before the quit is no failure, and the drains end with a killed rollout", async () => {
	const o = await fleet([{ name: "spec1-owner", busy: true }]);
	const next = o.commit("success");
	const drainer = () => execFileSync("bash", ["-c", `pgrep -f "^bash ${o.install}/.*restart.sh --drain" || true`], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
	const done = o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0" });
	await until(() => o.drains().length === 1, "the drain");
	process.kill(drainer()[0], "SIGKILL");
	assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.statuses()["spec1-owner"], "refused");

	fs.rmSync(`${o.T}/state/pibbi/drain/spec1-owner.json`); // expired
	const second = o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0" });
	await until(() => o.drains().length === 1, "the second drain");
	process.kill(children.at(-1)!, "SIGKILL");
	await second;
	// The lock is free at once, also while that drain is still ending.
	execFileSync("flock", ["-n", `${o.T}/state/pibbi/rollout.lock`, "true"]);
	await until(() => o.drains().length === 0 && drainer().length === 0, "the drain to end");
	o.free("spec1-owner");
	await until(() => o.state("spec1-owner")?.safe === true, "the end of the turn");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.state("spec1-owner")!.loaded, next);
});

test("a session that fails twice more, or whose name is taken, stops no later rollout; one started with a key is left alone", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "keyed", key: true }]);
	o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
	for (let i = 0; i < 3; i++) {
		assert.equal(fs.existsSync(`${o.T}/state/pibbi/failed/spec1-owner.json`), i > 0);
		o.commit("success");
		assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
	}
	assert.equal(fs.existsSync(`${o.T}/state/pibbi/failed/spec1-owner.json`), false);
	// Kept again, but another session took the name.
	fs.writeFileSync(`${o.T}/state/pibbi/failed/spec2-owner.json`, JSON.stringify({ name: "spec2-owner", pane_id: o.paneOf("spec1-owner"), session: "/gone.jsonl" }));
	o.free("spec2-owner");
	const last = o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.match(o.read("state/pibbi/rollout.log"), /nothing to retry: spec2-owner/);
	assert.equal(o.state("spec2-owner")!.loaded, last);
	assert.equal(o.state("keyed")!.loaded, o.first);
});

test("an install pi left incomplete is updated again before any restart, a fresh one is left to finish", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	const marker = `${path.dirname(o.install)}/.Pibbi.pi-update-incomplete`;
	fs.writeFileSync(marker, "");
	o.commit("success");
	assert.equal(await o.look(), 0);
	assert.deepEqual(o.lines("pi.log"), []);
	const old = Date.now() / 1000 - 3600;
	fs.utimesSync(marker, old, old);
	// This update does not complete it either.
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "update-failed");
	assert.deepEqual(o.events(), []);
	fs.writeFileSync(`${o.T}/during-update`, `rm "${marker}"\n`);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.lines("pi.log").length, 2);
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
});

test("a failed update or a CI that never ends restarts nobody, and the next look tries again", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	const next = o.commit("success");
	o.touch("update-fails");
	assert.equal(await o.look(), 0);
	assert.equal(o.status()!.phase, "update-failed");
	assert.match(o.status()!.error!, /pi update failed/);
	o.remove("update-fails");
	fs.writeFileSync(
		`${o.T}/during-update`,
		`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && printf running > ${o.T}/ci/$(git rev-parse HEAD)\n`,
	);
	assert.equal(await o.look({ PIBBI_ROLLOUT_CI_WAIT: "1" }), 0);
	assert.equal(o.status()!.phase, "ci-timeout");
	assert.deepEqual(o.events(), []);
	const moved = o.status()!.version;
	assert.notEqual(moved, next);
	fs.writeFileSync(`${o.T}/ci/${moved}`, "success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.state("spec1-owner")!.loaded, moved);
});

test("a session the user quits while it drains is no failure, and the others go on", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "spec3-owner", busy: true }]);
	const next = o.commit("success");
	const done = o.look();
	await until(() => o.drains().join() === "spec2-owner,spec3-owner", "both to drain");
	process.kill(o.world("spec2-owner").pid, "SIGKILL");
	await until(() => o.statuses()["spec2-owner"] === "refused", "spec2's refusal");
	assert.deepEqual(o.drains(), ["spec3-owner"]);
	o.free("spec3-owner");
	assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.state("spec3-owner")!.loaded, next);
	assert.equal(o.status()!.failed, null);
	assert.deepEqual(o.mailed("herr-nilsson-x"), []);
});

test("one of David's own is restarted while an agent session still drains", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "davids", own: true, busy: true }]);
	const next = o.commit("success");
	const done = o.look(own);
	await until(() => o.drains().includes("spec2-owner"), "spec2 to drain");
	o.free("davids");
	await until(() => o.events().includes("started davids"), "davids' restart");
	assert.ok(!o.events().includes("quit spec2-owner"));
	o.free("spec2-owner");
	assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.state("davids")!.loaded, next);
});

test("a first session that does not come back means no other is touched", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
	o.commit("success");
	o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
	assert.equal(await o.look(), 1);
	assert.deepEqual(o.events(), ["quit spec1-owner"]);
	assert.deepEqual(o.drains(), []);
	assert.deepEqual(o.statuses(), { "spec1-owner": "failed" });
});

test("herr-nilsson waits for the first session to be confirmed back", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner", busy: true }], "new");
	const next = o.commit("success");
	assert.equal(await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "unfinished");
	assert.deepEqual(o.events(), []);
	o.free("spec1-owner");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["spec1-owner", "herr-nilsson-x", "tingfinn"].flatMap((n) => [`quit ${n}`, `started ${n}`]));
	assert.equal(o.state("herr-nilsson-x")!.loaded, next);
});

test("a tingfinn with unsent text stays and alone is tried again at the next look", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "draft");
	o.commit("success");
	const pid = o.boardPid();
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "unfinished");
	assert.match(o.status()!.sessions.tingfinn.error!, /unsent text/);
	assert.equal(o.boardPid(), pid);
	assert.deepEqual(o.mailed("herr-nilsson-x"), []);
	o.remove("events.log");
	fs.writeFileSync(`${o.T}/board`, "new");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit tingfinn", "started tingfinn"]);
	assert.equal(o.status()!.phase, "done");
	assert.equal(o.status()!.sessions.tingfinn.status, "restarted");
});

test("a tingfinn too old to be asked is reported, not a failure, and not tried again", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "old");
	o.commit("success");
	const pid = o.boardPid();
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "done");
	assert.equal(o.status()!.sessions.tingfinn.status, "too-old");
	assert.match(o.status()!.sessions.tingfinn.error!, /too old to be asked to quit: restart it by hand/);
	assert.match(o.read("state/pibbi/rollout.log"), /tingfinn: too-old: .*restart it by hand/);
	assert.equal(o.status()!.failed, null);
	assert.deepEqual(o.mailed("herr-nilsson-x"), []);
	assert.equal(o.boardPid(), pid);
	o.remove("gh.log");
	assert.equal(await o.look(), 0);
	assert.deepEqual(o.lines("gh.log"), []);
});

test("a tingfinn that does not build stays, stops the rollout and is mailed once", async () => {
	const o = await fleet([{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "new");
	const bad = o.commit("success");
	o.touch("broken");
	const pid = o.boardPid();
	assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
	assert.equal(o.status()!.phase, "failed");
	assert.deepEqual(o.status()!.failed, { version: bad, names: ["tingfinn"] });
	assert.equal(o.boardPid(), pid);
	assert.equal(o.mailed("herr-nilsson-x").length, 1);
	assert.match(o.mailed("herr-nilsson-x")[0], /tingfinn: the build of tingfinn failed; the running one stays/);
	o.remove("broken");
	o.commit("success");
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.status()!.failed!.names, []);
	assert.notEqual(o.boardPid(), pid);
});

test("the rollout goes on when the session that started it is restarted", async () => {
	const o = await fleet([{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
	const next = o.commit("success");
	o.env.PIBBI_ROLLOUT_STAMP_S = "600";
	fs.writeFileSync(`${o.T}/agent/settings.json`, JSON.stringify({ pibbi: { rollout: true } }));
	await until(() => o.drains().join() === "spec2-owner", "spec1 restarted and spec2 draining");
	assert.equal(o.state("spec1-owner")!.loaded, next);
	o.free("spec2-owner");
	await until(() => o.status()!.phase === "done", "the end of the rollout");
	assert.equal(o.state("spec2-owner")!.loaded, next);
});

test("off by default: nothing is started until pibbi.rollout is true, and only from an installed Pibbi", async () => {
	const dir = tmpDir("rollout-ext-");
	const agent = `${dir}/agent`;
	const root = `${agent}/git/github.com/daveHylde/Pibbi`;
	fs.mkdirSync(`${root}/${SCRIPTS}`, { recursive: true });
	fs.writeFileSync(`${root}/${SCRIPTS}/rollout.sh`, `echo look >>"${dir}/looks"\n`);
	const session = (packageRoot: string) => {
		const handlers: Record<string, (e: unknown, ctx: unknown) => void> = {};
		rollout({ on: (name: string, h: (e: unknown, ctx: unknown) => void) => (handlers[name] = h) } as never, {
			env: { ...process.env, PI_CODING_AGENT_DIR: agent, HOME: dir },
			root: packageRoot,
			intervalMs: 30,
		});
		handlers.session_start({}, { hasUI: true });
		return () => handlers.session_shutdown({}, {});
	};
	const looks = () => (fs.existsSync(`${dir}/looks`) ? fs.readFileSync(`${dir}/looks`, "utf8").length : 0);
	const stop = session(root);
	await tick(200);
	for (const settings of ["{}", '{"pibbi":{"rollout":"yes"}}']) {
		fs.writeFileSync(`${agent}/settings.json`, settings);
		await tick(200);
	}
	assert.equal(looks(), 0);
	fs.writeFileSync(`${agent}/settings.json`, '{"pibbi":{"rollout":true}}');
	await until(() => looks() > 0, "a look");
	stop();
	await tick(200);
	const after = looks();
	await tick(200);
	assert.equal(looks(), after);

	fs.mkdirSync(`${dir}/checkout/${SCRIPTS}`, { recursive: true });
	fs.writeFileSync(`${dir}/checkout/${SCRIPTS}/rollout.sh`, `echo checkout >>"${dir}/looks"\n`);
	const other = session(`${dir}/checkout`);
	await tick(300);
	other();
	assert.equal(looks(), after);
});

const own = { PIBBI_ROLLOUT_OWN_IDLE: "0" };

test("own sessions follow the first agent session: idle long enough, safe, unfocused and in herdr, never drained or prompted", async () => {
	const o = await fleet([
		{ name: "davids", own: true },
		{ name: "writing", own: true },
		{ name: "asked", own: true },
		{ name: "working", own: true, busy: true },
		{ name: "elsewhere", own: true, outside: true },
		{ name: "spec1-owner" },
	]);
	o.touch(`focused-${o.paneOf("writing")}`);
	o.touch(`question-${o.paneOf("asked")}`);
	await until(() => o.state("asked")?.safe === false, "the question");
	const next = o.commit("success");
	// Idle for seconds, not for the ten minutes it takes.
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	o.remove("events.log");

	// No new update: what has become ready is taken at the next look, the rest is left without waiting.
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit davids", "started davids"]);
	assert.equal(o.state("davids")!.loaded, next);
	assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", davids: "restarted" });
	assert.equal(o.status()!.phase, "done");
	assert.equal(o.lines("pi.log").length, 1);
	assert.deepEqual(o.drains(), []);
	assert.equal(o.read("prompts.log"), "");

	o.remove(`focused-${o.paneOf("writing")}`);
	o.remove(`question-${o.paneOf("asked")}`);
	o.free("working");
	await until(() => o.state("asked")?.safe === true && o.state("working")?.safe === true, "both at rest");
	o.remove("events.log");
	await o.look(own);
	for (const name of ["writing", "asked", "working"]) assert.equal(o.state(name)!.loaded, next, name);
	assert.ok(!o.events().some((e) => e.endsWith("elsewhere")), o.events().join());
	assert.equal(o.state("elsewhere")!.loaded, o.first);

	// With nothing left to restart, a look asks GitHub nothing.
	o.remove("gh.log");
	await o.look(own);
	assert.deepEqual(o.lines("gh.log"), []);
});

test("an own session that is not ready holds back neither herr-nilsson nor tingfinn, and alone is taken by a later look", async () => {
	const o = await fleet([{ name: "davids", own: true }, { name: "herr-nilsson-x" }], "new");
	// Focus arrives just before the quit, so the one own session is refused.
	o.touch(`focus-late-${o.paneOf("davids")}`);
	const next = o.commit("success");
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit herr-nilsson-x", "started herr-nilsson-x", "quit tingfinn", "started tingfinn"]);
	assert.equal(o.statuses().davids, "refused");
	assert.equal(o.state("davids")!.loaded, o.first);

	o.remove(`focus-late-${o.paneOf("davids")}`);
	o.remove("events.log");
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit davids", "started davids"]);
	assert.equal(o.state("davids")!.loaded, next);
	assert.equal(o.status()!.phase, "done");
});

test("own sessions wait until an agent session is confirmed back", async () => {
	const o = await fleet([{ name: "davids", own: true }, { name: "spec1-owner" }]);
	o.touch(`question-${o.paneOf("spec1-owner")}`);
	await until(() => o.state("spec1-owner")?.safe === false, "the question");
	o.commit("success");
	assert.equal(await o.look({ ...own, PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0);
	assert.deepEqual(o.events(), []);
	assert.equal(o.status()!.phase, "unfinished");
});

test("with only own sessions one goes first, and focus that comes just before the quit keeps the session", async () => {
	const o = await fleet([{ name: "davids", own: true }]);
	const next = o.commit("success");
	o.touch(`focus-late-${o.paneOf("davids")}`);
	assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), []);
	assert.equal(o.statuses().davids, "refused");
	assert.match(o.status()!.sessions.davids.error!, /is focused/);
	o.remove(`focus-late-${o.paneOf("davids")}`);
	await o.look(own);
	assert.deepEqual(o.events(), ["quit davids", "started davids"]);
	assert.equal(o.state("davids")!.loaded, next);
	assert.equal(o.lines("pi.log").length, 1);
});

test("a first own session that does not come back stops the rollout, and the failure reaches herr-nilsson on another machine", async () => {
	const o = await fleet([{ name: "davids", own: true }, { name: "other", own: true }], "new");
	o.touch("machines");
	const theirs = `${o.T}/desktop`;
	const install = `${theirs}/.pi/agent/git/github.com/daveHylde/Pibbi`;
	fs.mkdirSync(install, { recursive: true });
	fs.symlinkSync(`${REPO}/skills`, `${install}/skills`);
	execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", "herr-nilsson-y"], { env: { ...o.env, XDG_STATE_HOME: `${theirs}/state`, HERDR_PANE_ID: "w9:p1" } });
	execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", "herr-nilsson-y"], { env: { ...o.env, HERDR_PANE_ID: "w0:p1" } });
	const bad = o.commit("success");
	o.touch(`start-fails-${o.paneOf("davids")}`);
	assert.equal(await o.look(own), 1, o.read("state/pibbi/rollout.log"));
	assert.deepEqual(o.events(), ["quit davids"]);
	assert.deepEqual(o.status()!.failed, { version: bad, names: ["davids"] });
	const box = `${theirs}/state/herr-nilsson/mail/herr-nilsson-y/new`;
	// One mail there all the same: the mailbox left here by the same name is mailed here only.
	const mail = fs.readdirSync(box).map((f) => fs.readFileSync(`${box}/${f}`, "utf8"));
	assert.equal(mail.length, 1);
	assert.match(mail[0], new RegExp(`rollout of ${bad.slice(0, 7)} stopped.*davids: davids is not back`, "s"));
	assert.match(o.read("ssh.log"), /desktop\.internal/);
	assert.equal(o.read("notify.log"), "");
	assert.equal(o.status()!.notice, null);
	// Not tried again.
	await o.look(own);
	assert.deepEqual(o.events(), ["quit davids"]);
});

test("a failure that reaches no herr-nilsson is a desktop notification and one notice in every live session", async () => {
	const o = await fleet([{ name: "davids", own: true }]);
	o.touch("machines");
	o.touch("ssh-fails");
	o.commit("success");
	o.touch(`start-fails-${o.paneOf("davids")}`);
	assert.equal(await o.look(own), 1, o.read("state/pibbi/rollout.log"));
	assert.match(o.read("notify.log"), /Pibbi rollout stopped.*davids is not back/s);
	assert.match(o.status()!.notice!, /davids is not back/);

	const notices: string[] = [];
	const stops = [1, 2].map(() => {
		const handlers: Record<string, (e: unknown, ctx: unknown) => void> = {};
		// The install has no rollout.sh here: only the notice is looked at.
		const root = `${o.T}/agent/git/none`;
		fs.writeFileSync(`${o.T}/agent/settings.json`, '{"pibbi":{"rollout":true}}');
		rollout({ on: (name: string, h: (e: unknown, ctx: unknown) => void) => (handlers[name] = h) } as never, { env: o.env, root, intervalMs: 30 });
		handlers.session_start({}, { hasUI: true, ui: { notify: (note: string) => notices.push(note) } });
		return () => handlers.session_shutdown({}, {});
	});
	await tick(300);
	for (const stop of stops) stop();
	assert.equal(notices.length, 2);
	assert.equal(notices[0], o.status()!.notice);
});

/** A session of David's on this machine with a wizard open, as it publishes it; this test process stands for it. */
const wizardState = (T: string) => {
	const file = `${T}/state/pibbi/sessions/wizard.json`;
	const started = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
	return { file, text: JSON.stringify({ pid: process.pid, started, pane: null, name: null, loaded: null, reasons: ["a wizard is open"] }) };
};

test("an open wizard holds the update, logged once, until it is closed", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	const wizard = wizardState(o.T);
	fs.writeFileSync(wizard.file, wizard.text);
	assert.equal(await o.look(), 0);
	assert.equal(await o.look(), 0);
	assert.deepEqual(o.lines("pi.log"), []);
	assert.deepEqual(o.events(), []);
	assert.equal(o.lines("state/pibbi/rollout.log").filter((line) => line.includes("a wizard is open")).length, 1, o.read("state/pibbi/rollout.log"));

	fs.rmSync(wizard.file);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.lines("pi.log").length, 1);
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
});

test("a wizard opened during the update holds the restarts, and the next looks too", async () => {
	const o = await fleet([{ name: "spec1-owner" }]);
	o.commit("success");
	const wizard = wizardState(o.T);
	fs.writeFileSync(`${o.T}/wizard.state`, wizard.text);
	fs.writeFileSync(`${o.T}/during-update`, `cp ${o.T}/wizard.state ${wizard.file}\n`);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.lines("pi.log").length, 1);
	assert.equal(o.status()!.phase, "unfinished");
	assert.equal(await o.look(), 0);
	assert.deepEqual(o.events(), []);

	fs.rmSync(wizard.file);
	assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
	assert.equal(o.lines("pi.log").length, 1);
	assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	assert.equal(o.status()!.phase, "done");
});
