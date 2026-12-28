import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { noDocker } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

// The Docker helper (gitea.ts), run in processes of its own (gitea-fixture.ts) that end in the ways a test run can:
// afterwards no container, volume or tea config of theirs is left. This file holds no Gitea itself: a fixture may wait for a
// heavy slot, which nothing that waits for the fixture may hold.
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "gitea-fixture.ts");

interface Started {
	container: string;
	volume: string;
	config: string;
	logins: string[];
}

function fixture(mode: string, env: Record<string, string> = {}) {
	// NODE_TEST_CONTEXT would make a nested `node --test` report to this run instead of exiting by itself.
	const { NODE_TEST_CONTEXT: _, ...inherited } = process.env;
	// The mode is an argument: the sandbox drops unknown variables.
	const args = mode === "fail" ? ["--test", FIXTURE] : [FIXTURE, mode];
	const child = spawn(process.execPath, ["--experimental-strip-types", ...args], {
		env: { ...inherited, ...env },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.stderr.on("data", (d) => (out += d));
	const exit = new Promise<number | string>((done) => child.on("close", (code, signal) => done(signal ?? code!)));
	const line = async (): Promise<Started> => {
		for (;;) {
			const found = /STARTED (\{.*\})/.exec(out);
			if (found) return JSON.parse(found[1]);
			if (child.exitCode !== null) throw new Error(`fixture ended before Gitea was up:\n${out}`);
			await new Promise((r) => setTimeout(r, 100));
		}
	};
	return { child, exit, line, output: () => out };
}

const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });

async function assertRemoved(s: Started) {
	const left = () => [
		...(docker("ps", "-aq", "--filter", `name=^${s.container}$`).stdout.trim() ? ["container"] : []),
		...(docker("volume", "inspect", s.volume).status === 0 ? ["volume"] : []),
		...(fs.existsSync(s.config) ? ["tea config"] : []),
	];
	const until = Date.now() + 60_000;
	while (left().length && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
	assert.deepEqual(left(), []);
}

test("a Gitea has its test accounts logged in to a temporary tea config, and goes when its test fails", { skip: noDocker }, async () => {
	const run = fixture("fail");
	const started = await run.line();
	assert.deepEqual(started.logins.sort(), ["reviewer", "tester"]);
	assert.ok(started.config.startsWith(os.tmpdir()), started.config);
	assert.equal(await run.exit, 1, run.output());
	await assertRemoved(started);
});

// The sandbox turns a signal into the shell's exit code for it.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
	test(`a Gitea goes when its run is stopped with ${signal}`, { skip: noDocker }, async () => {
		const run = fixture("hold");
		const started = await run.line();
		run.child.kill(signal);
		assert.equal(await run.exit, code);
		await assertRemoved(started);
	});
}

test("Gitea refuses to start outside a heavy slot when heavy is on PATH", async () => {
	const dir = tmpDir("fake-heavy-");
	fs.writeFileSync(path.join(dir, "heavy"), `#!/bin/sh\necho called >> "${dir}/called"\n`, { mode: 0o755 });
	const run = fixture("stop", { PATH: `${dir}:${process.env.PATH}`, HEAVY_SLOT: "", CI: "" });
	assert.equal(await run.exit, 1, run.output());
	assert.match(run.output(), /gitea: not run: tests take one heavy slot/);
	assert.match(run.output(), /heavy npm run check:diff/);
	assert.equal(fs.existsSync(path.join(dir, "called")), false);
});

test("Gitea starts under heavy where there is one, at most as an S", { skip: noDocker }, async () => {
	const dir = tmpDir("fake-heavy-");
	fs.writeFileSync(path.join(dir, "heavy"), `#!/bin/sh\necho "$@" >>"${dir}/calls"\nshift 2\nexec "$@"\n`, { mode: 0o755 });
	const run = fixture("stop", { PATH: `${dir}:${process.env.PATH}`, HEAVY_SLOT: "1", CI: "" });
	const started = await run.line();
	assert.equal(await run.exit, 0, run.output());
	assert.match(fs.readFileSync(path.join(dir, "calls"), "utf8"), new RegExp(`^--max S docker run .*${started.container}.* gitea/gitea:28\\.5\\.0`));
	await assertRemoved(started);
});

test("without Docker the Gitea tests say that they were skipped", async () => {
	const run = fixture("fail", { DOCKER_HOST: "tcp://127.0.0.1:1", CI: "", HEAVY_SLOT: "1" });
	assert.equal(await run.exit, 0, run.output());
	assert.match(run.output(), /skipped: no Docker/);
});
