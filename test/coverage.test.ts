/**
 * #771: a killed process's possibly truncated coverage file (coverage-<pid>-*.json) is removed
 * only once the process can no longer write it — by test/coverage.ts's cleanCoverage, and by the
 * away fake's cleanup, which waits for the killed child's close before calling removeCoverage.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { machines } from "./away-fake.ts";
import { alive } from "./coverage.ts";
import { tmpDir } from "./sandbox.ts";

const COVERAGE = new URL("./coverage.ts", import.meta.url).href;

/** Runs fn with NODE_V8_COVERAGE set to a fresh temp dir, restored afterwards. */
async function withCoverageDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = tmpDir("coverage-");
	const saved = process.env.NODE_V8_COVERAGE;
	process.env.NODE_V8_COVERAGE = dir;
	try {
		await fn(dir);
	} finally {
		if (saved === undefined) delete process.env.NODE_V8_COVERAGE;
		else process.env.NODE_V8_COVERAGE = saved;
	}
}

test("cleanCoverage removes a killed process's truncated coverage file only once it cannot write again", async () => {
	await withCoverageDir(async (dir) => {
		const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
		const pid = victim.pid!;
		const file = join(dir, `coverage-${pid}-truncated.json`);
		writeFileSync(file, '{"truncated":');
		// A second process calls cleanCoverage(pid); it must wait while the victim can still write.
		const helper = spawn(
			process.execPath,
			[
				"--no-warnings",
				"--experimental-strip-types",
				"--input-type=module",
				"-e",
				`const c = await import(${JSON.stringify(COVERAGE)}); (await import("node:fs")).writeSync(1, "waiting"); c.cleanCoverage(${pid});`,
			],
			{ env: { ...process.env, NODE_V8_COVERAGE: dir }, stdio: ["ignore", "pipe", "inherit"] },
		);
		try {
			let helperExited = false;
			helper.once("exit", () => (helperExited = true));
			await Promise.race([once(helper.stdout!, "data"), once(helper, "exit")]);
			assert.equal(helperExited, false, "the helper exited before it could wait");
			await new Promise((resolve) => setTimeout(resolve, 300));
			assert.equal(alive(pid), true);
			assert.equal(existsSync(file), true, "removed while the process could still write");
			victim.kill("SIGKILL");
			await once(victim, "exit");
			const [code] = await once(helper, "exit");
			assert.equal(code, 0);
			assert.equal(alive(pid), false);
			assert.equal(existsSync(file), false, "not removed once the process could no longer write");
		} finally {
			// A failed assertion must not leave the victim and the helper waiting on it running.
			victim.kill("SIGKILL");
			helper.kill("SIGKILL");
		}
	});
});

test("the away fake removes a killed child's coverage file only after the child can no longer write", async (t) => {
	await withCoverageDir(async (dir) => {
		let file = "";
		let pid = 0;
		let presentAtClose = false;
		await t.test("a job still running", async (t2) => {
			const m = machines(t2);
			m.job("setInterval(() => {}, 1000)");
			const sent = m.send();
			await sent.until("started");
			pid = sent.child.pid!;
			assert.equal(alive(pid), true);
			file = join(dir, `coverage-${pid}-truncated.json`);
			writeFileSync(file, '{"truncated":');
			assert.equal(existsSync(file), true, "present while the child can still write");
			// Registered before the after hook's own close listener: removal before close fails here.
			sent.child.once("close", () => {
				presentAtClose = existsSync(file);
			});
		});
		assert.ok(pid, "the subtest started a child");
		// The subtest's after hook killed the child, waited for its close, then removed its coverage.
		assert.equal(presentAtClose, true, "removed before the child closed");
		assert.equal(alive(pid), false);
		assert.equal(existsSync(file), false, "not removed after the child could no longer write");
	});
});
