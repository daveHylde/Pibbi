// scripts/own-tmp.ts gives a test run a temp directory of its own (#514, spec #354): every case here runs it
// with TMPDIR set to a directory of this test, so nothing outside is read or removed.

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";

import { expect } from "./expect.ts";

const OWN_TMP = fileURLToPath(new URL("../scripts/own-tmp.ts", import.meta.url));

let box: string; // what the run sees as the machine's temp directory
let out: string; // where a command under test notes what it saw
let env: NodeJS.ProcessEnv;
let started: number[];

beforeEach(() => {
	box = mkdtempSync(join(tmpdir(), "own-tmp-box-"));
	out = mkdtempSync(join(tmpdir(), "own-tmp-out-"));
	env = { ...process.env, TMPDIR: box, HEAVY_SLOT: "1" }; // as under `heavy`, so that a real one on PATH refuses no case
	delete env.NODE_TEST_CONTEXT; // a nested `node --test` would report to this one
	started = [];
});

afterEach(() => {
	for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
	rmSync(box, { recursive: true, force: true });
	rmSync(out, { recursive: true, force: true });
});

const script = (body: string) => [process.execPath, "-e", `const fs = require("node:fs"), tmp = process.env.TMPDIR; ${body}`];
const run = (command: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", OWN_TMP, ...command], { env, encoding: "utf8", timeout: 60_000 });

function alive(pid: number): boolean {
	try {
		// A zombie still answers signal 0.
		return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
}

async function until(done: () => boolean) {
	const end = Date.now() + 20_000;
	while (!done()) {
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 20));
	}
}

/** A run that stays going: its wrapper, the command's pid and the run's directory. */
async function going() {
	const note = join(out, `going-${started.length}`);
	const wrapper = spawn(process.execPath, ["--experimental-strip-types", OWN_TMP, ...script(`fs.writeFileSync(${JSON.stringify(note)}, process.pid + "\\n" + tmp + "\\n"); setInterval(() => {}, 1000)`)], { env, stdio: "ignore" });
	started.push(wrapper.pid!);
	await until(() => existsSync(note) && readFileSync(note, "utf8").split("\n").length === 3);
	const [pid, dir] = readFileSync(note, "utf8").split("\n");
	started.push(Number(pid));
	return { wrapper, pid: Number(pid), dir };
}

// A stand-in for `heavy` on a PATH of its own: the machine's is never asked.
for (const [name, heavy, extra, refused] of [
	["refused outside a slot where there is a heavy", true, {}, true],
	["runs in a heavy slot", true, { HEAVY_SLOT: "1" }, false],
	["runs in CI", true, { CI: "true" }, false],
	["runs where there is no heavy", false, {}, false],
] as const) {
	test(`a test run is ${name}`, () => {
		const bin = join(out, "bin");
		mkdirSync(bin);
		if (heavy) {
			writeFileSync(join(bin, "heavy"), "#!/bin/sh\n");
			chmodSync(join(bin, "heavy"), 0o755);
		}
		delete env.HEAVY_SLOT;
		delete env.CI;
		env = { ...env, PATH: bin, ...extra };
		const ran = join(out, "ran");
		const r = run(script(`fs.writeFileSync(${JSON.stringify(ran)}, "")`));
		expect(r.status === 0).toBe(!refused);
		expect(existsSync(ran)).toBe(!refused);
		expect(r.stderr.includes("heavy npm run check:diff")).toBe(refused);
		expect(readdirSync(box)).toEqual([]);
	});
}

test("the command gets a temp directory of its own, which is removed afterwards", () => {
	const r = run(script(`fs.writeFileSync(${JSON.stringify(join(out, "tmp"))}, tmp); fs.writeFileSync(tmp + "/x", ""); fs.rmSync(tmp + "/x")`));
	expect(r.status).toBe(0);
	const dir = readFileSync(join(out, "tmp"), "utf8");
	expect(dir.startsWith(join(box, "pibbi-test-run-"))).toBe(true);
	expect(readdirSync(box)).toEqual([]);
});

test("a test that leaves a file fails the run, which names it", () => {
	const file = join(out, "leaky.test.mjs");
	writeFileSync(file, `import { mkdirSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { test } from "node:test";
test("leaks", () => { writeFileSync(tmpdir() + "/left-behind.txt", ""); mkdirSync(tmpdir() + "/left-dir"); writeFileSync(tmpdir() + "/left-dir/inside", ""); });`);
	const r = run([process.execPath, "--test", file]);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("left-behind.txt");
	expect(r.stderr).toContain("left-dir/ (inside)");
	expect(readdirSync(box)).toEqual([]);
});

test("Node's compile cache and the gate's log folder are not leftovers", () => {
	const r = run(script(`for (const d of ["node-compile-cache", "pibbi-verify-gate"]) fs.mkdirSync(tmp + "/" + d)`));
	expect(r.status).toBe(0);
	expect(r.stderr).toBe("");
	expect(readdirSync(box)).toEqual([]);
});

test("a failed command keeps its own exit status, also when it left files", () => {
	const r = run(script(`fs.writeFileSync(tmp + "/half-done", ""); process.exit(7)`));
	expect(r.status).toBe(7);
	expect(r.stderr).toContain("half-done");
	expect(readdirSync(box)).toEqual([]);
});

test("a command that cannot start fails the run", () => {
	const r = run([join(out, "no-such-command")]);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("no-such-command");
	expect(readdirSync(box)).toEqual([]);
});

test("an interrupted run stops its command and removes its directory", async () => {
	const { wrapper, pid } = await going();
	const exit = once(wrapper, "exit");
	wrapper.kill("SIGTERM");
	const [code] = await exit;
	expect(code).toBe(143);
	await until(() => !alive(pid));
	expect(readdirSync(box)).toEqual([]);
});

test("the next run removes what a killed run left, never while any of it still runs", async () => {
	const killed = await going();
	const running = await going();
	const exit = once(killed.wrapper, "exit");
	killed.wrapper.kill("SIGKILL");
	await exit;

	// The killed run's command lives on, so its directory is still in use.
	expect(run(script("")).status).toBe(0);
	expect(existsSync(killed.dir)).toBe(true);
	expect(existsSync(running.dir)).toBe(true);

	process.kill(killed.pid, "SIGKILL");
	await until(() => !alive(killed.pid));
	expect(run(script("")).status).toBe(0);
	expect(existsSync(killed.dir)).toBe(false);
	expect(existsSync(running.dir)).toBe(true);
});

test("the sweep removes nothing but a run's own directory", () => {
	const gone = spawnSync(process.execPath, ["-e", ""]).pid;
	const others = ["tmp-other", `pibbi-test-run-${gone}`, `pibbi-test-run-${gone}-abc123-kept`, "pibbi-test-run-x-abc123"];
	for (const name of others) mkdirSync(join(box, name));
	writeFileSync(join(box, `pibbi-test-run-${gone}-file00`), "");
	mkdirSync(join(box, `pibbi-test-run-${gone}-abc123`));
	expect(run(script("")).status).toBe(0);
	expect(readdirSync(box).sort()).toEqual([...others, `pibbi-test-run-${gone}-file00`].sort());
});

test("what a test started in the background cannot bring its sandbox back", async () => {
	const file = join(out, "straggler.mjs");
	const note = join(out, "straggler-pid");
	const sandbox = JSON.stringify(new URL("./sandbox.ts", import.meta.url).href);
	// As slots.ts's background reads do: detached, and writing into the sandbox after the test has ended.
	writeFileSync(file, `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
const { tmpDir } = await import(${sandbox});
const late = "setTimeout(() => require('node:fs').mkdirSync(process.env.STATE + '/order', { recursive: true }), 500)";
const child = spawn(process.execPath, ["-e", late], { env: { ...process.env, STATE: tmpDir("state-") }, detached: true, stdio: "ignore" });
child.unref();
writeFileSync(${JSON.stringify(note)}, String(child.pid));`);
	const r = run([process.execPath, "--experimental-strip-types", file]);
	const pid = Number(readFileSync(note, "utf8"));
	started.push(pid);
	await until(() => !alive(pid));
	expect(r.status).toBe(0);
	expect(readdirSync(box)).toEqual([]);
});
