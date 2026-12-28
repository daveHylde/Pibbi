import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { waitForTurn } from "../scripts/slot-line.ts";
import { startTime } from "../scripts/slots.ts";
import { tmpDir } from "./sandbox.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));

async function stop(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	await exited;
}

function machine(t: TestContext, name: string, heavy = 1) {
	const dir = tmpDir(name);
	const heavyDir = join(dir, "heavy");
	mkdirSync(join(heavyDir, "sizes"), { recursive: true });
	for (let n = 1; n <= 8; n++) writeFileSync(join(heavyDir, `slot.${n}`), "");
	const file = join(dir, "machine.json");
	writeFileSync(file, JSON.stringify({ heavy }));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: join(dir, "home"),
		XDG_STATE_HOME: join(dir, "state"),
		XDG_CONFIG_HOME: join(dir, "config"),
		SLOTS_HEAVY_DIR: heavyDir,
		SLOTS_MACHINE_FILE: file,
		HERDR_PANE_ID: "",
	};
	mkdirSync(env.HOME!, { recursive: true });
	return { dir, env, heavyDir, file };
}

function sleeper(t: TestContext): ChildProcess {
	const child = spawn("sleep", ["60"], { stdio: "ignore" });
	t.after(() => stop(child));
	return child;
}

function run(env: NodeJS.ProcessEnv, args: string[], cwd: string) {
	return spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { env, cwd, encoding: "utf8", timeout: 10_000 });
}

test("the line is arrival order and does not call herdr or a forge", (t) => {
	const m = machine(t, "idle-arrival-");
	const bin = join(m.dir, "bin");
	mkdirSync(bin);
	const marker = join(m.dir, "outside-called");
	for (const name of ["herdr", "gh"]) {
		const file = join(bin, name);
		writeFileSync(file, `#!/bin/sh\necho ${name} >>"${marker}"\nexit 1\n`);
		chmodSync(file, 0o755);
	}
	const env = { ...m.env, PATH: `${bin}:${process.env.PATH}`, HERDR_PANE_ID: "pane" };
	const first = sleeper(t);
	const second = sleeper(t);
	const turn = (child: ChildProcess) => run(env, ["line", "turn", "heavy", "--pid", String(child.pid), "--id", "heavy", "--held", "0"], m.dir);
	assert.equal(turn(first).stdout, "next 1\n");
	assert.equal(turn(second).stdout, "wait 1 1\n");
	assert.equal(turn(first).stdout, "next 1\n");
	assert.equal(existsSync(marker), false, "the line called an outside service");
});

test("status reads waiting jobs of every user from the shared heavy directory", async (t) => {
	const first = machine(t, "idle-status-one-");
	const second = machine(t, "idle-status-two-");
	const env2 = { ...second.env, SLOTS_HEAVY_DIR: first.heavyDir, SLOTS_MACHINE_FILE: first.file };
	const one = sleeper(t);
	const two = sleeper(t);
	for (const [env, child, command] of [[first.env, one, "one"], [env2, two, "ci build"]] as const) {
		const childWait = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "line", "wait", "heavy", "--pid", String(child.pid), "--id", "heavy", "--size", "M", "--command", command, "--ci", "1"], { env, cwd: first.dir, stdio: "ignore" });
		t.after(() => stop(childWait));
	}
	let jobs: { pid: number; ci: boolean | null; command: string | null }[] = [];
	for (let i = 0; i < 100; i++) {
		const result = run(first.env, ["status", "--json"], first.dir);
		assert.equal(result.status, 0, result.stderr);
		jobs = JSON.parse(result.stdout).jobs;
		if (jobs.length === 2) break;
		await sleep(50);
	}
	const actual: [number, string | null, boolean | null][] = jobs.map((job) => [job.pid, job.command, job.ci]);
	const expected: [number, string | null, boolean | null][] = [[one.pid!, "one", true], [two.pid!, "ci build", true]];
	assert.deepEqual(actual.sort((a, b) => a[0] - b[0]), expected.sort((a, b) => a[0] - b[0]));
});

test("an idle line wait says its answer once, and again only after 30 seconds", async (t) => {
	const m = machine(t, "idle-output-");
	const job = sleeper(t);
	const said: string[] = [];
	const write = process.stdout.write.bind(process.stdout);
	t.mock.method(process.stdout, "write", (...args: Parameters<typeof write>) => {
		if (!/^(go|wait|save) /.test(String(args[0]))) return write(...args); // the test runner's own output
		said.push(String(args[0]));
		return true;
	});
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const waiting = waitForTurn({ pid: job.pid!, id: "heavy", size: "M" }, m.env);
	const pass = async (seconds: number) => {
		for (let i = 0; i < seconds; i++) {
			t.mock.timers.tick(1000);
			await setImmediate();
		}
	};
	await pass(29);
	assert.deepEqual(said, ["go 1\n"]);
	await pass(1);
	assert.deepEqual(said, ["go 1\n", "go 1\n"], "heavy gives up on a listener silent for 60 seconds");
	await stop(job);
	await pass(1);
	await waiting;
});

test("a pipe as the line, and entries that are none, count for nothing", (t) => {
	const m = machine(t, "idle-bad-line-");
	const file = join(m.heavyDir, "sizes", "line.json");
	const turn = (child: ChildProcess) => run(m.env, ["line", "turn", "heavy", "--pid", String(child.pid), "--id", "heavy", "--held", "0"], m.dir).stdout;
	assert.equal(spawnSync("mkfifo", [file]).status, 0);
	assert.equal(turn(sleeper(t)), "next 1\n");

	const other = sleeper(t);
	const now = Date.now();
	const good = { kind: "heavy", pid: other.pid!, id: "heavy", start: startTime(other.pid!), since: now - 1000, seen: now };
	const bad = [{ pid: String(good.pid) }, { since: String(good.since) }, { seen: String(good.seen) }, { size: "HUGE" }];
	rmSync(file);
	writeFileSync(file, JSON.stringify([null, ...bad.map((field, i) => ({ ...good, id: String(i), ...field }))]));
	assert.equal(turn(sleeper(t)), "next 1\n");

	writeFileSync(file, JSON.stringify([null, good]));
	assert.equal(turn(sleeper(t)), "wait 1 1\n", "the sound entry beside a null one still counts");
});

test("of a waiter's two entries the one in the private file counts when it is newer", (t) => {
	const m = machine(t, "idle-newer-");
	const other = sleeper(t);
	const now = Date.now();
	const entry = { kind: "heavy", pid: other.pid!, id: "heavy", start: startTime(other.pid!), since: now - 120_000 };
	mkdirSync(join(m.env.XDG_STATE_HOME!, "slots"), { recursive: true });
	writeFileSync(join(m.heavyDir, "sizes", "line.json"), JSON.stringify([{ ...entry, seen: now - 60_000 }]));
	writeFileSync(join(m.env.XDG_STATE_HOME!, "slots", "line.json"), JSON.stringify([{ ...entry, seen: now }]));
	const me = sleeper(t);
	assert.equal(run(m.env, ["line", "turn", "heavy", "--pid", String(me.pid), "--id", "heavy", "--held", "0"], m.dir).stdout, "wait 1 1\n");
});
