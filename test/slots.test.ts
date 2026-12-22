import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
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

const numbers = (spec: number, agent: number, heavy: number, unfinishedSpecs: number) => ({
	spec: { used: 0, total: spec },
	agent: { used: 0, total: agent },
	heavy: { used: 0, total: heavy },
	unfinishedSpecs: { limit: unfinishedSpecs },
});

const DESKTOP = '{"spec": 10, "agent": 24, "heavy": 3, "unfinishedSpecs": 20}';

test("status shows the numbers of the machine file for this hostname, as text and as JSON", () => {
	const m = machine(DESKTOP);
	assert.deepEqual(m.status(), numbers(10, 24, 3, 20));
	const text = m.run(["status"]);
	assert.equal(text.stdout, "spec 0/10\nagent 0/24\nheavy 0/3\nunfinished specs: limit 20\n");
	assert.equal(text.stderr, "");
	assert.equal(text.status, 0);
});

test("a machine without a file has the laptop's numbers, silently", () => {
	const m = machine();
	assert.deepEqual(m.status(), numbers(5, 12, 2, 10));
	assert.equal(m.run(["status"]).stderr, "");
});

test("SLOTS_MACHINE_FILE names another machine file", () => {
	const m = machine();
	const file = join(m.dir, "other.json");
	writeFileSync(file, DESKTOP);
	assert.deepEqual(m.status({ SLOTS_MACHINE_FILE: file }), numbers(10, 24, 3, 20));
});

test("an invalid or unreadable machine file is named on stderr and the laptop's numbers are used", () => {
	for (const file of ["not json", "null", '{"spec": 10}', '{"spec": "10", "agent": 24, "heavy": 3, "unfinishedSpecs": 20}', '{"spec": -1, "agent": 24, "heavy": 3, "unfinishedSpecs": 20}']) {
		const m = machine(file);
		const r = m.run(["status", "--json"]);
		assert.match(r.stderr, /slots: .*\.json.*using 5 spec, 12 agent, 2 heavy, 10 unfinished specs/, file);
		assert.deepEqual(JSON.parse(r.stdout), numbers(5, 12, 2, 10), file);
	}
	const m = machine();
	const r = m.run(["status"], { SLOTS_MACHINE_FILE: m.dir }); // a folder cannot be read
	assert.match(r.stderr, /slots: .*using 5 spec/);
	assert.equal(r.status, 0);
});

test("a wrong call says how to call it and exits 2", () => {
	const m = machine();
	for (const args of [[], ["nope"], ["status", "--yaml"]]) {
		const r = m.run(args);
		assert.match(r.stderr, /usage: slots\.ts/, args.join(" "));
		assert.equal(r.status, 2, args.join(" "));
	}
});
