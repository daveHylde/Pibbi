import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
	room: { cores: { used: 0, total: null, small: null }, memoryGb: { used: 0, total: null, small: null } },
	jobs: [],
});

const DESKTOP = '{"spec": 10, "agent": 24, "heavy": 4, "unfinishedSpecs": 20}';

test("status shows the numbers of the machine file for this hostname, as text and as JSON", () => {
	const m = machine(DESKTOP);
	assert.deepEqual(m.status(), numbers(10, 24, 4, 20));
	const text = m.run(["status"]);
	assert.equal(text.stdout, "spec 0/10\nagent 0/24\nheavy 0/4\nunfinished specs: limit 20\n");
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
	assert.deepEqual(m.status({ SLOTS_MACHINE_FILE: file }), numbers(10, 24, 4, 20));
});

test("an invalid or unreadable machine file is named on stderr and the laptop's numbers are used", () => {
	for (const file of ["not json", "null", '{"spec": 10}', '{"spec": "10", "agent": 24, "heavy": 4, "unfinishedSpecs": 20}', '{"spec": -1, "agent": 24, "heavy": 4, "unfinishedSpecs": 20}']) {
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
const ONE = '{"spec": 1, "agent": 1, "heavy": 2, "unfinishedSpecs": 10}';

test("a claim takes a slot until it is released; with none free it exits 3 at once", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	const b = holder(t);
	assert.equal(m.run(call("claim", "agent", a.pid)).status, 0);
	assert.deepEqual(m.status().agent, { used: 1, total: 1 });
	assert.deepEqual(m.status().spec, { used: 0, total: 1 });

	const full = m.run(call("claim", "agent", b.pid));
	assert.equal(full.status, 3);
	assert.match(full.stderr, /no free agent slot/);
	assert.equal(m.run(call("claim", "agent", a.pid)).status, 0, "the holder's own claim again");
	assert.deepEqual(m.status().agent, { used: 1, total: 1 });

	assert.equal(m.run(call("release", "agent", a.pid)).status, 0);
	assert.equal(m.run(call("release", "agent", a.pid)).status, 0, "releasing what is not held");
	assert.equal(m.run(call("claim", "agent", b.pid)).status, 0);
});

test("one process holds a slot for each holder id", (t) => {
	const m = machine('{"spec": 1, "agent": 2, "heavy": 2, "unfinishedSpecs": 10}');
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
	m.run(call("claim", "agent", a.pid));
	a.kill("SIGKILL"); // no event loop turn before the next calls, so `a` is still a zombie
	assert.deepEqual(m.status().agent, { used: 0, total: 1 });
	assert.equal(m.run(call("claim", "agent", b.pid)).status, 0);
});

test("a reused PID does not keep the slot of the process that had it", (t) => {
	const m = machine(ONE);
	const a = holder(t);
	m.run(call("claim", "agent", a.pid));
	const store = join(m.env.XDG_STATE_HOME, "slots", "slots.json");
	const records = JSON.parse(readFileSync(store, "utf8"));
	records[0].start = "1"; // as if an earlier process with this PID had claimed it
	writeFileSync(store, JSON.stringify(records));
	assert.deepEqual(m.status().agent, { used: 0, total: 1 });
	assert.equal(m.run(call("claim", "agent", holder(t).pid)).status, 0);
});

test("claims at the same time from different repos never share a slot", async (t) => {
	const m = machine('{"spec": 12, "agent": 30, "heavy": 2, "unfinishedSpecs": 10}');
	// Each claims 25 slots as fast as it can once all four are up, then holds them until its stdin closes.
	const code = `const { claim } = await import(${JSON.stringify(SCRIPT)});
		process.stdout.write("up\\n");
		process.stdin.once("data", () => {
			let got = 0;
			for (let i = 0; i < 25; i++) got += claim("agent", { pid: process.pid, id: String(i) }) ? 1 : 0;
			process.stdout.write(String(got) + "\\n");
		});`;
	const repos = Array.from({ length: 4 }, () =>
		spawn("node", ["--no-warnings", "--experimental-strip-types", "--input-type=module", "-e", code], { cwd: tmpDir("repo-"), env: m.env, stdio: ["pipe", "pipe", "inherit"] }),
	);
	t.after(() => repos.forEach((child) => child.kill("SIGKILL")));
	await Promise.all(repos.map((child) => once(child.stdout, "data")));
	const answer = (child: (typeof repos)[number]) => Promise.race([once(child.stdout, "data").then(String), once(child, "exit").then(() => "died")]);
	const got = repos.map(async (child) => Number(await answer(child)));
	repos.forEach((child) => child.stdin.write("go"));
	assert.equal((await Promise.all(got)).reduce((sum, n) => sum + n, 0), 30);
	assert.deepEqual(m.status().agent, { used: 30, total: 30 });
});

test("an extension claims and releases with the exported functions", () => {
	const m = machine(ONE);
	const me = { pid: process.pid, id: "main" };
	assert.equal(claim("agent", me, m.env), true);
	assert.equal(claim("agent", { ...me, id: "other" }, m.env), false);
	assert.equal(status(m.env).agent.used, 1);
	release("agent", me, m.env);
	assert.equal(status(m.env).agent.used, 0);
});

test("a claim for a process that does not run, a heavy slot or without its flags is refused", (t) => {
	const m = machine(ONE);
	const gone = spawnSync("true").pid;
	const dead = m.run(call("claim", "agent", gone));
	assert.equal(dead.status, 1);
	assert.match(dead.stderr, new RegExp(`slots: no running process ${gone}`));
	const { pid } = holder(t);
	for (const args of [
		call("claim", "heavy", pid), // heavy slots are the flocks the heavy script takes
		["claim", "agent", "--pid", String(pid)],
		["claim", "agent", "--id", "main"],
		["release", "agent", "--pid", "x", "--id", "main"],
		["claim", "agent", "--pid", String(pid), "--id", "main", "--wait"],
		["claim", "spec", "--pid", String(pid), "--id", "main"], // a spec slot is the spec's, not a process's
	]) {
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
	const m = machine('{"spec": 1, "agent": 1, "heavy": 2, "unfinishedSpecs": 10, "room": {"cores": 16, "memoryGb": 32, "small": {"cores": 2, "memoryGb": 3}}}');
	await job(t, m.env.SLOTS_HEAVY_DIR, 1); // no size stated: an M
	assert.equal(m.run(["status"]).stdout, "spec 0/1\nagent 0/1\ncores 4/16, 2 for S\nmemory 4/32 GB, 3 GB for S\nunfinished specs: limit 10\n");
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

test("a claimed agent slot records whom the agent works for, and whether it is a subagent", () => {
	const m = machine(DESKTOP);
	const stored = () => JSON.parse(readFileSync(join(m.env.XDG_STATE_HOME!, "slots", "slots.json"), "utf8"));
	const env = { ...m.env, HERDR_PANE_ID: "" };
	assert.ok(claim("agent", { pid: process.pid, id: "main" }, env));
	assert.ok(claim("agent", { pid: process.pid, id: "sub" }, env, { subagent: true }));
	const [main, sub] = stored();
	assert.equal(main.subagent, false);
	assert.equal(sub.subagent, true);
	assert.deepEqual(sub.who, main.who);
	assert.notEqual(main.who, undefined);
});
