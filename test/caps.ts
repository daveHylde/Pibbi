// Small caps for the test of a caller of command-cap.ts: real scopes of the test's own, a fixed number of short sleeps,
// never a fork loop.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { capSettings } from "../extensions/command-cap.ts";

const RUNTIME = `/run/user/${process.getuid!()}`;
// The sandbox drops where the user's systemd listens.
const BUS = { XDG_RUNTIME_DIR: RUNTIME, DBUS_SESSION_BUS_ADDRESS: `unix:path=${RUNTIME}/bus` };
const SCOPES = spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"], { env: { ...process.env, ...BUS } }).status === 0;
export const scoped = { skip: SCOPES ? false : "no user systemd here: no scope can be made", timeout: 60_000 };
// The tests may run below a heavy job's slice, where commands make no scope.
export const SMALL = { tasks: 20, memory: 64 * 1024 * 1024, swap: 0, slice: "agents.slice", self: "/user.slice/pibbi-test.scope" };
export const STOPPED = /Stopped: the command reached its limit of 20 processes and threads\. All its processes were killed\./;

/** Runs `run` with a reachable systemd, the small caps and `env`. */
export async function smallCaps<T>(run: () => Promise<T>, env: Record<string, string> = {}): Promise<T> {
	// SMALL.self is no real unit: nothing to bind to, as there is outside herdr.
	const set = { ...BUS, HERDR_PANE_ID: "", ...env };
	const before = Object.keys(set).map((name) => [name, process.env[name]] as const);
	const settings = { ...capSettings };
	Object.assign(process.env, set);
	Object.assign(capSettings, SMALL);
	try {
		return await run();
	} finally {
		for (const [name, value] of before)
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		Object.assign(capSettings, settings, { self: settings.self });
	}
}

/** 40 detached sleeps, their pids in `file`: twice the small process cap. */
export const forty = (file: string) => `for i in $(seq 40); do setsid sleep 30 >/dev/null 2>&1 & echo $! >>${file}; done; sleep 30`;

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** Every process `file` lists is gone, and it lists some. */
export async function allDead(file: string) {
	const pids = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];
	assert.ok(pids.length > 0, "nothing was started");
	for (const end = Date.now() + 10_000; pids.some(alive) && Date.now() < end; ) await sleep(50);
	assert.ok(!pids.some(alive), "a process is left");
}
