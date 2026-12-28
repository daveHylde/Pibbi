import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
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

test("an idle line wait keeps its answer without writing five times a second", async (t) => {
	const m = machine(t, "idle-output-");
	const job = sleeper(t);
	const child = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "line", "wait", "heavy", "--pid", String(job.pid), "--id", "heavy", "--size", "M"], { env: m.env, cwd: m.dir, stdio: ["ignore", "pipe", "inherit"] });
	t.after(() => stop(child));
	let output = "";
	child.stdout!.on("data", (data) => (output += data));
	await sleep(1600);
	const lines = output.trim().split("\n").filter(Boolean);
	assert.ok(lines.length >= 1, "no initial answer");
	assert.ok(lines.length <= 3, `idle waiter wrote ${lines.length} answers in 1.6 seconds`);
});
