import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { claim, release, status } from "../scripts/slots.ts";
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

/** A process to hold slots, ended with the test. */
function holder(t: { after(fn: () => void): void }): ChildProcess & { pid: number } {
	const child = spawn("sleep", ["60"], { stdio: "ignore" });
	t.after(() => child.kill("SIGKILL"));
	return child as ChildProcess & { pid: number };
}

const call = (command: "claim" | "release", kind: string, pid: number, id = "main") => [command, kind, "--pid", String(pid), "--id", id];
const ONE = '{"spec": 1, "agent": 2, "heavy": 2, "unfinishedSpecs": 10}';

test("a claim takes a slot until it is released; with none free it exits 3 at once", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	const b = holder(t);
	assert.equal(m.run(call("claim", "spec", a.pid)).status, 0);
	assert.deepEqual(m.status().spec, { used: 1, total: 1 });
	assert.deepEqual(m.status().agent, { used: 0, total: 2 });

	const full = m.run(call("claim", "spec", b.pid));
	assert.equal(full.status, 3);
	assert.match(full.stderr, /no free spec slot/);
	assert.equal(m.run(call("claim", "spec", a.pid)).status, 0, "the holder's own claim again");
	assert.deepEqual(m.status().spec, { used: 1, total: 1 });

	assert.equal(m.run(call("release", "spec", a.pid)).status, 0);
	assert.equal(m.run(call("release", "spec", a.pid)).status, 0, "releasing what is not held");
	assert.equal(m.run(call("claim", "spec", b.pid)).status, 0);
});

test("one process holds a slot for each holder id", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	assert.equal(m.run(call("claim", "agent", a.pid, "main")).status, 0);
	assert.equal(m.run(call("claim", "agent", a.pid, "subagent-1")).status, 0);
	assert.equal(m.run(call("claim", "agent", a.pid, "subagent-2")).status, 3);
	m.run(call("release", "agent", a.pid, "subagent-1"));
	assert.deepEqual(m.status().agent, { used: 1, total: 2 });
});

test("a killed holder's slot is free, also before its parent has collected it", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	const b = holder(t);
	m.run(call("claim", "spec", a.pid));
	a.kill("SIGKILL"); // no event loop turn before the next calls, so `a` is still a zombie
	assert.deepEqual(m.status().spec, { used: 0, total: 1 });
	assert.equal(m.run(call("claim", "spec", b.pid)).status, 0);
});

test("a reused PID does not keep the slot of the process that had it", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	m.run(call("claim", "spec", a.pid));
	const store = join(m.env.XDG_STATE_HOME, "slots", "slots.json");
	const records = JSON.parse(readFileSync(store, "utf8"));
	records[0].start = "1"; // as if an earlier process with this PID had claimed it
	writeFileSync(store, JSON.stringify(records));
	assert.deepEqual(m.status().spec, { used: 0, total: 1 });
	assert.equal(m.run(call("claim", "spec", holder(t).pid)).status, 0);
});

test("claims at the same time from different repos never share a slot", async (t) => {
	const m = machine('{"spec": 5, "agent": 12, "heavy": 2, "unfinishedSpecs": 10}');
	const exits = await Promise.all(
		Array.from({ length: 20 }, async (_, i) => {
			const repo = tmpDir("repo-");
			const child = spawn("node", ["--experimental-strip-types", SCRIPT, ...call("claim", "spec", holder(t).pid, `s${i}`)], { cwd: repo, env: m.env, stdio: "ignore" });
			return (await once(child, "exit"))[0] as number;
		}),
	);
	assert.deepEqual(exits.sort(), [...Array(5).fill(0), ...Array(15).fill(3)]);
	assert.deepEqual(m.status().spec, { used: 5, total: 5 });
});

test("an extension claims and releases with the exported functions", () => {
	const m = machine(ONE);
	const me = { pid: process.pid, id: "main" };
	assert.equal(claim("spec", me, m.env), true);
	assert.equal(claim("spec", { ...me, id: "other" }, m.env), false);
	assert.equal(status(m.env).spec.used, 1);
	release("spec", me, m.env);
	assert.equal(status(m.env).spec.used, 0);
});

test("a claim for a process that does not run, a heavy slot or without its flags is refused", (t) => {
	const m = machine(ONE);
	const gone = spawnSync("true").pid;
	const dead = m.run(call("claim", "spec", gone));
	assert.equal(dead.status, 1);
	assert.match(dead.stderr, new RegExp(`slots: no running process ${gone}`));
	const { pid } = holder(t);
	for (const args of [
		call("claim", "heavy", pid), // heavy slots are the flocks the heavy script takes
		["claim", "spec", "--pid", String(pid)],
		["claim", "spec", "--id", "main"],
		["release", "spec", "--pid", "x", "--id", "main"],
		["claim", "spec", "--pid", String(pid), "--id", "main", "--wait"],
	]) {
		const r = m.run(args);
		assert.match(r.stderr, /usage: slots\.ts/, args.join(" "));
		assert.equal(r.status, 2, args.join(" "));
	}
});
