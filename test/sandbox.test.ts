import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pty, shellQuote } from "./pty.ts";
import { ROOT, tmpDir } from "./sandbox.ts";

const STEP = fileURLToPath(new URL("../extensions/wizard/step.sh", import.meta.url));
const SANDBOX = new URL("./sandbox.ts", import.meta.url).href;
const CANARY = "FAKE-canary-not-real-0000";
const planted = () => ({ ...process.env, SOME_API_KEY: CANARY });

const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile());

/** A process that imports the sandbox with a secret-like variable in its environment, then runs `code`. */
const importer = (code: string) => ["--no-warnings", "--experimental-strip-types", "--input-type=module", "-e", `const s = await import(${JSON.stringify(SANDBOX)}); ${code}`];

test("a secret-like variable in the step helper's environment never reaches the disk, whatever the step", async () => {
	const dir = tmpDir("wizard-step-");
	const envFile = join(tmpDir("wizard-step-"), "new.env");
	assert.equal(spawnSync("bash", [STEP, dir, "c", "true"], { env: planted() }).status, 0);
	for (const [id, args, prompt, answer] of [
		["h", ["--interactive", "read -p 'code: ' c"], /code: /, "1"],
		["s", ["--secret", "T", "--to", "cat"], /no echo\): /, "FAKE-value"],
		["e", ["--secret", "T", "--to", `env:${envFile}`], /no echo\): /, "FAKE-value"],
	] as const) {
		const t = pty(["bash", STEP, dir, id, ...args].map(shellQuote).join(" "), planted());
		await t.waitFor(prompt);
		t.send(`${answer}\r`);
		await t.done;
		assert.equal(readFileSync(join(dir, "steps", `${id}.done`), "utf8").trim(), "0");
	}
	const written = files(ROOT);
	assert.ok(written.includes(envFile));
	// only the names: a failure must not print what leaked
	assert.deepEqual(written.filter((f) => readFileSync(f, "utf8").includes(CANARY)), []);
});

test("tests run with an allowlisted environment: a secret-like variable is gone for them and what they start", () => {
	const r = spawnSync(process.execPath, importer(`const { execFileSync } = await import("node:child_process"); console.log(execFileSync("env", { encoding: "utf8" }).includes(${JSON.stringify(CANARY)}), "SOME_API_KEY" in process.env)`), { env: planted(), encoding: "utf8" });
	assert.equal(r.stdout.trim(), "false false");
});

test("a child of a sandboxed test still has RUNNER_TRACKING_ID, by which the CI runner finds leftover processes", () => {
	const r = spawnSync(process.execPath, importer(`const { execFileSync } = await import("node:child_process"); process.stdout.write(execFileSync("printenv", ["RUNNER_TRACKING_ID"], { encoding: "utf8" }))`), { env: { ...process.env, RUNNER_TRACKING_ID: "github_fake" }, encoding: "utf8" });
	assert.equal(r.stdout.trim(), "github_fake");
});

test("the temp directories go when the test process ends, and when it is killed by a signal", async () => {
	const ended = spawnSync(process.execPath, importer(`console.log(s.tmpDir("x-"))`), { encoding: "utf8" }).stdout.trim();
	assert.match(ended, /x-/);
	assert.equal(existsSync(ended), false);
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
		const child = spawn(process.execPath, importer(`console.log(s.tmpDir("x-")); setInterval(() => {}, 1000)`), { stdio: ["ignore", "pipe", "inherit"] });
		const dir = String((await once(child.stdout, "data"))[0]).trim();
		assert.equal(existsSync(dir), true);
		child.kill(signal);
		await once(child, "exit");
		assert.equal(existsSync(dir), false, signal);
	}
});
