/**
 * `slots.ts line fits heavy`: whether a job last in line would start now (spec #684), and the `away` setting.
 *   node --experimental-strip-types --test test/line-fits.test.ts
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";

import { ask, machine, startTime } from "../scripts/slots.ts";

const SLOTS = join(import.meta.dirname, "..", "scripts", "slots.ts");
const ROOM = { cores: 16, memoryGb: 32, small: { cores: 4, memoryGb: 4 } };
const dir = mkdtempSync(join(tmpdir(), "line-fits-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
// Waiters ask from `dir`: from a spec's checkout, the line would read its order from GitHub in the background.

function setup(extra: Record<string, unknown> = { room: ROOM }) {
	const home = join(dir, String(++n));
	const heavy = join(home, "heavy");
	mkdirSync(join(heavy, "sizes"), { recursive: true });
	for (let i = 1; i <= 8; i++) writeFileSync(join(heavy, `slot.${i}`), "");
	const file = join(home, "machine.json");
	writeFileSync(file, JSON.stringify({ spec: 9, agent: 9, heavy: 2, unfinishedSpecs: 9, ...extra }));
	const { HERDR_PANE_ID: _, ...rest } = process.env;
	const env: NodeJS.ProcessEnv = { ...rest, XDG_STATE_HOME: join(home, "state"), SLOTS_HEAVY_DIR: heavy, SLOTS_MACHINE_FILE: file };
	return { env, heavy, file };
}

function sleeper(t: TestContext) {
	const child = spawn("sleep", ["60"], { stdio: "ignore" });
	t.after(() => child.kill("SIGKILL"));
	return child.pid!;
}

async function hold(t: TestContext, heavy: string, slot: number, size: string, cores: number, memoryGb: number) {
	const child = spawn("flock", [join(heavy, `slot.${slot}`), "bash", "-c", "echo; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
	t.after(() => {
		try {
			process.kill(-child.pid!, "SIGKILL");
		} catch {}
	});
	await new Promise((resolve) => child.stdout!.once("data", resolve));
	writeFileSync(join(heavy, "sizes", `slot.${slot}`), `${child.pid} ${startTime(child.pid!)} ${size} ${cores} ${memoryGb}\n`);
}

function fits(env: NodeJS.ProcessEnv, size: string) {
	const run = spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, "line", "fits", "heavy", "--size", size], { env, encoding: "utf8" });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
}

test("a job fits an empty room and does not join the line", () => {
	const { env } = setup();
	assert.equal(fits(env, "L"), "yes");
	assert.equal(existsSync(join(env.XDG_STATE_HOME!, "slots", "line.json")), false);
});

test("beside running jobs a job fits while the room holds it", async (t) => {
	const { env, heavy } = setup();
	await hold(t, heavy, 1, "L", 8, 8);
	assert.equal(fits(env, "M"), "yes");
	assert.equal(fits(env, "L"), "no", "8 + 8 cores pass the 12 outside the room for S");
});

test("the waiters in line come first", (t) => {
	const { env } = setup();
	ask({ kind: "heavy", pid: sleeper(t), id: "heavy", held: 0, size: "L", command: "x", cwd: dir }, env);
	assert.equal(fits(env, "L"), "no", "the waiter's 8 and our 8 do not both fit");
	assert.equal(fits(env, "S"), "yes");
});

test("a waiter that saves room lets only S pass, also one of another user", async (t) => {
	const { env, heavy } = setup();
	await hold(t, heavy, 1, "save", 1, 0);
	assert.equal(fits(env, "M"), "no");
	assert.equal(fits(env, "S"), "yes");
});

test("without a room: fewer jobs than slots and nobody waiting", async (t) => {
	const { env, heavy } = setup({});
	assert.equal(fits(env, "L"), "yes");
	await hold(t, heavy, 1, "M", 4, 4);
	assert.equal(fits(env, "L"), "yes");
	const waiter = setup({});
	ask({ kind: "heavy", pid: sleeper(t), id: "heavy", held: 2, cwd: dir }, waiter.env);
	assert.equal(fits(waiter.env, "S"), "no");
	await hold(t, heavy, 2, "M", 4, 4);
	assert.equal(fits(env, "S"), "no");
});

test("a size that is none is refused", () => {
	const { env } = setup();
	const run = spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, "line", "fits", "heavy", "--size", "Z"], { env, encoding: "utf8" });
	assert.equal(run.status, 2);
});

test("the machine file's away names the other machine; one ssh would read as an option is ignored", (t) => {
	const said: string[] = [];
	t.mock.method(console, "error", (text: string) => said.push(text));
	assert.equal(machine(setup({ away: "laptop" }).env).away, "laptop");
	assert.equal(machine(setup({}).env).away, undefined);
	assert.deepEqual(said, []);
	for (const away of ["-oProxyCommand=x", "", 7]) assert.equal(machine(setup({ away }).env).away, undefined, String(away));
	assert.equal(said.length, 3);
	assert.match(said[0]!, /"away"/);
});
