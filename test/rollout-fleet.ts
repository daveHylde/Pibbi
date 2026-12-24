/**
 * The fake install the rollout tests (test/rollout*.test.ts) run in: a real git clone of a real origin, with the real
 * rollout.sh and restart.sh, against a fake herdr, gh and pi first on PATH. A fake pi session is a real process running
 * the real restart-quit, drain, session-state and rollout extensions on a fake host; `pi update` resets the clone to
 * origin's main.
 */

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tmpDir } from "./sandbox.ts";

// Never the sync calls for what takes long: the tests of a file run at once.
const run = promisify(execFile);
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = `${REPO}/extensions`;
export const SCRIPTS = "skills/pibbi/herr-nilsson";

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

export const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));
export async function until(check: () => boolean, what = "the condition", ms = 120_000) {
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
export async function fleet(t: TestContext, seats: Seat[], tingfinn?: "new" | "old" | "draft") {
	const T = tmpDir("rollout-");
	const looks: number[] = [];
	// After the test: what it left running would slow down the others.
	t.after(() => {
		fs.rmSync(`${T}/agent/settings.json`, { force: true });
		const pids = fs.existsSync(`${T}/pids`) ? fs.readFileSync(`${T}/pids`, "utf8").split("\n").filter(Boolean).map(Number) : [];
		for (const pid of [...pids, ...looks.map((look) => -look)]) try { process.kill(pid, "SIGKILL"); } catch {}
	});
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
		PIBBI_RESTART_WAIT: "20",
		PIBBI_BOARD_TAKE_WAIT: "2",
		PIBBI_BOARD_SETTLE: "0.5",
		PIBBI_ROLLOUT_STAMP_S: "0",
		PIBBI_ROLLOUT_POLL_S: "0.2",
		// No test waits these two out (it sets its own): they are long so that a slow CI runner does not end them.
		PIBBI_ROLLOUT_DRAIN_WAIT: "120",
		PIBBI_ROLLOUT_IDLE_WAIT: "120",
		PIBBI_ROLLOUT_OWN_EVERY_S: "1",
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
	for (const script of ["rollout.sh", "restart.sh", "agent-checks.sh", "published.sh", "mail.sh", "restart-board.sh", "peers.sh"]) fs.symlinkSync(`${REPO}/${SCRIPTS}/${script}`, `${install}/${SCRIPTS}/${script}`);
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
	const open = async (name: string) => {
		const pane = paneOf(name);
		const session = `${T}/${name}.jsonl`;
		fs.writeFileSync(session, "");
		if (!fs.existsSync(`${T}/world/${pane}.json`)) fs.writeFileSync(`${T}/world/${pane}.json`, JSON.stringify({ pane, name, cwd: T, pid: 0, session }));
		await run(`${dirs.bin}/herdr`, ["agent", "start", name, "--kind", "pi", "--pane", pane, "--", ...(seats.find((s) => s.name === name)?.key ? ["--api-key", "sk"] : []), "--session", session], { env });
	};
	for (const seat of seats) {
		const pane = paneOf(seat.name);
		if (seat.busy) touch(`busy-${pane}`);
		if (!seat.own) execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", seat.name], { env: { ...env, HERDR_PANE_ID: pane } });
		if (seat.old) touch(`old-${pane}`);
		if (seat.outside) touch(`outside-${pane}`);
		await open(seat.name);
		if (!seat.old) await until(() => state(seat.name) !== undefined, `${seat.name}'s state`);
	}
	if (tingfinn) await until(() => read("events.log").includes("started tingfinn"), "tingfinn");
	remove("events.log");

	/** One look, as the extension starts it (with the caller's pane in the environment). */
	const look = (extra: NodeJS.ProcessEnv = {}) => {
		const child = spawn("bash", [`${install}/${SCRIPTS}/rollout.sh`], { env: { ...env, HERDR_PANE_ID: paneOf(seats[0].name), ...extra }, stdio: "ignore", detached: true });
		looks.push(child.pid!);
		return new Promise<number | null>((resolve, reject) => {
			const late = setTimeout(() => reject(new Error(`the look did not end:\n${read("state/pibbi/rollout.log")}`)), 600_000);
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
	return { looks, boardPid, boardCommand, T, env, install, first, commit, touch, remove, read, lines, paneOf, world, state, open, look, status, statuses, events, mailed, drains, free };
}


export const own = { PIBBI_ROLLOUT_OWN_IDLE: "0" };
