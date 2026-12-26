import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));

/** One machine: its own config, state and heavy lock folders. */
function machine(file?: string) {
	const dir = tmpDir("slots-");
	const env = { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"), SLOTS_HEAVY_DIR: join(dir, "heavy") };
	mkdirSync(env.SLOTS_HEAVY_DIR);
	if (file !== undefined) {
		mkdirSync(join(env.XDG_CONFIG_HOME, "slots"), { recursive: true });
		writeFileSync(join(env.XDG_CONFIG_HOME, "slots", `${hostname()}.json`), file);
	}
	const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
		spawnSync("node", ["--experimental-strip-types", SCRIPT, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
	const status = (extra?: NodeJS.ProcessEnv) => JSON.parse(run(["status", "--json"], extra).stdout);
	return { dir, env, run, status };
}

const numbers = (heavy: number) => ({
	heavy: { used: 0, total: heavy },
	room: { cores: { used: 0, total: null, small: null }, memoryGb: { used: 0, total: null, small: null } },
	jobs: [],
});

const DESKTOP = '{"heavy": 4}';
const ONE = '{"heavy": 2}';

test("status shows the numbers of the machine file for this hostname, as text and as JSON", () => {
	const m = machine(DESKTOP);
	assert.deepEqual(m.status(), numbers(4));
	const text = m.run(["status"]);
	assert.equal(text.stdout, "heavy 0/4\n");
	assert.equal(text.stderr, "");
	assert.equal(text.status, 0);
});

test("a machine without a file has the laptop's numbers, silently", () => {
	const m = machine();
	assert.deepEqual(m.status(), numbers(2));
	assert.equal(m.run(["status"]).stderr, "");
});

test("SLOTS_MACHINE_FILE names another machine file", () => {
	const m = machine();
	const file = join(m.dir, "other.json");
	writeFileSync(file, DESKTOP);
	assert.deepEqual(m.status({ SLOTS_MACHINE_FILE: file }), numbers(4));
});

test("an invalid or unreadable machine file is named on stderr and the laptop's numbers are used", () => {
	for (const file of ["not json", "null", "{}", '{"heavy": "4"}', '{"heavy": -1}']) {
		const m = machine(file);
		const r = m.run(["status", "--json"]);
		assert.match(r.stderr, /slots: .*\.json.*using 2 heavy/, file);
		assert.deepEqual(JSON.parse(r.stdout), numbers(2), file);
	}
	const m = machine();
	const r = m.run(["status"], { SLOTS_MACHINE_FILE: m.dir }); // a folder cannot be read
	assert.match(r.stderr, /slots: .*using 2 heavy/);
	assert.equal(r.status, 0);
});

test("a wrong call says how to call it and exits 2", () => {
	const m = machine();
	for (const args of [[], ["nope"], ["status", "--yaml"], ["claim", "agent"]]) {
		const r = m.run(args);
		assert.match(r.stderr, /usage: slots\.ts/, args.join(" "));
		assert.equal(r.status, 2, args.join(" "));
	}
});

/** A heavy job in slot `n`: it holds the lock file as dotfiles' heavy does, or shared, as another counter would. */
async function job(t: { after(fn: () => void): void }, dir: string, n: number, mode = "-x") {
	const file = join(dir, `slot.${n}`);
	writeFileSync(file, "");
	const child = spawn("bash", ["-c", 'exec 9<"$1"; flock "$2" 9; echo up; exec sleep 60', "job", file, mode], { stdio: ["ignore", "pipe", "inherit"] });
	t.after(() => child.kill("SIGKILL"));
	await once(child.stdout, "data");
	return child;
}

test("status counts the busy heavy slots among the machine's number, from heavy's lock files", async (t) => {
	const m = machine(ONE);
	const dir = m.env.SLOTS_HEAVY_DIR;
	assert.deepEqual(m.status().heavy, { used: 0, total: 2 }, "no lock file yet");
	const first = await job(t, dir, 1);
	await job(t, dir, 3); // beyond the machine's 2
	assert.deepEqual(m.status().heavy, { used: 1, total: 2 });
	await job(t, dir, 2, "-s"); // only a count, so no job
	assert.deepEqual(m.status().heavy, { used: 1, total: 2 });
	first.kill("SIGKILL");
	await once(first, "exit");
	assert.deepEqual(m.status().heavy, { used: 0, total: 2 });
	assert.equal(spawnSync("flock", ["-n", join(dir, "slot.1"), "true"]).status, 0, "counting keeps no lock");
});

test("with a room the text status gives taken and total cores and memory and the part for S, not a count of heavy slots", async (t) => {
	const m = machine('{"heavy": 2, "room": {"cores": 16, "memoryGb": 32, "small": {"cores": 2, "memoryGb": 3}}}');
	await job(t, m.env.SLOTS_HEAVY_DIR, 1); // no size stated: an M
	assert.equal(m.run(["status"]).stdout, "cores 4/16, 2 for S\nmemory 4/32 GB, 3 GB for S\n");
});

test("a heavy lock file that cannot be read is an error, not a free slot", () => {
	const m = machine(ONE);
	const file = join(m.env.SLOTS_HEAVY_DIR, "slot.1");
	writeFileSync(file, "");
	chmodSync(file, 0);
	const r = m.run(["status"]);
	assert.match(r.stderr, /slots: .*slot\.1/);
	assert.equal(r.status, 1);
});

