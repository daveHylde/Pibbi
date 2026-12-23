import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";

import { startTime, status } from "../scripts/slots.ts";

const SCRIPT = new URL("../scripts/slots.ts", import.meta.url).pathname;
const ROOM = { cores: 16, memoryGb: 32, small: { cores: 4, memoryGb: 4 } };

const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A made-up machine: its file, store and heavy lock folder. */
function machine(room: object | null = ROOM) {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-room-"));
	made.push(dir);
	const file = join(dir, "machine.json");
	writeFileSync(file, JSON.stringify({ spec: 5, agent: 5, heavy: 4, unfinishedSpecs: 5, ...(room && { room }) }));
	const heavy = join(dir, "heavy");
	mkdirSync(join(heavy, "sizes"), { recursive: true });
	for (let n = 1; n <= 8; n++) writeFileSync(join(heavy, `slot.${n}`), "");
	const env: NodeJS.ProcessEnv = { ...process.env, SLOTS_MACHINE_FILE: file, XDG_STATE_HOME: join(dir, "state"), XDG_CONFIG_HOME: join(dir, "config"), SLOTS_HEAVY_DIR: heavy, HERDR_PANE_ID: "" };
	return { dir, heavy, env };
}

/** A process that lives until the test ends. */
function sleeper(t: TestContext) {
	const child = spawn("sleep", ["60"], { stdio: "ignore" });
	t.after(() => child.kill("SIGKILL"));
	return child.pid!;
}

/** Holds slot `n` as `heavy` does, until the returned function or the test ends. */
async function hold(t: TestContext, heavy: string, n: number) {
	const child = spawn("flock", [join(heavy, `slot.${n}`), "bash", "-c", "echo; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
	const free = () => {
		try {
			process.kill(-child.pid!, "SIGKILL");
		} catch {}
	};
	t.after(free);
	await new Promise((resolve) => child.stdout!.once("data", resolve));
	return free;
}

function record(dir: string, n: number, pid: number, size: string, cores: number, memoryGb: number, extra?: object) {
	writeFileSync(join(dir, `slot.${n}`), `${pid} ${startTime(pid)} ${size} ${cores} ${memoryGb}\n${extra ? JSON.stringify(extra) : ""}\n`);
}

test("status --json gives the room taken and each running job; a held slot without a size counts as M", async (t) => {
	const m = machine();
	const pid = sleeper(t);
	await hold(t, m.heavy, 1);
	await hold(t, m.heavy, 2);
	await hold(t, m.heavy, 3);
	record(join(m.heavy, "sizes"), 1, pid, "L", 8, 8, { command: "bun test", repo: "acme/one", ci: false });
	record(join(m.heavy, "sizes"), 2, pid, "pad", 0, 0);
	const s = status(m.env);
	assert.deepEqual(s.room, { cores: { used: 12, total: 16, small: 4 }, memoryGb: { used: 12, total: 32, small: 4 } });
	assert.deepEqual(s.jobs, [
		{ state: "running", size: "L", cores: 8, memoryGb: 8, command: "bun test", repo: "acme/one", pid, ci: false },
		{ state: "running", size: "M", cores: 4, memoryGb: 4, command: null, repo: null, pid: null, ci: null },
	]);
	assert.deepEqual(s.heavy, { used: 2, total: 4 });
});

test("a record whose process has ended counts for nothing but the M of a held slot; one of the user's own store counts", async (t) => {
	const m = machine();
	const pid = sleeper(t);
	const gone = sleeper(t);
	record(join(m.heavy, "sizes"), 1, gone, "XL", 12, 16);
	process.kill(gone, "SIGKILL");
	await hold(t, m.heavy, 1);
	await hold(t, m.heavy, 2);
	const store = join(m.env.XDG_STATE_HOME!, "slots", "heavy");
	mkdirSync(store, { recursive: true });
	record(store, 2, pid, "S", 2, 2, { command: "x", repo: null, ci: false });
	while (startTime(gone)) await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(status(m.env).jobs!.map((j) => j.size), ["M", "S"]);
});

test("without a room in the machine file its totals are unknown", () => {
	const m = machine(null);
	assert.deepEqual(status(m.env).room, { cores: { used: 0, total: null, small: null }, memoryGb: { used: 0, total: null, small: null } });
});

test("a room that is not whole numbers is named on stderr and left out", () => {
	const m = machine({ cores: 16, memoryGb: 32 });
	const r = spawnSync("node", ["--experimental-strip-types", SCRIPT, "status", "--json"], { env: m.env, encoding: "utf8" });
	assert.match(r.stderr, /"room" needs whole cores and memoryGb/);
	assert.equal(JSON.parse(r.stdout).room.cores.total, null);
});
