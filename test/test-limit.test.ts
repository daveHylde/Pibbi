import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Stubs record what the script starts; `node scripts/own-tmp.ts CMD...` goes on to CMD, as the real one does.
const STUB = `#!/bin/sh
case "$2" in *own-tmp.ts) shift 2; exec "$@" ;; esac
echo "\${0##*/} $*" >>"$CALLS"
`;

/** The concurrency flags of each test command the script starts. */
function limits(script: string, env: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-test-limit-"));
	try {
		mkdirSync(join(dir, "tingfinn"));
		for (const name of ["node", "go"]) {
			writeFileSync(join(dir, name), STUB);
			chmodSync(join(dir, name), 0o755);
		}
		const inherited = { ...process.env };
		delete inherited.TEST_CONCURRENCY;
		delete inherited.HEAVY_SLOT;
		delete inherited.HEAVY_CORES;
		const calls = join(dir, "calls");
		execFileSync("sh", ["-c", scripts[script]], { cwd: dir, env: { ...inherited, ...env, PATH: `${dir}:${process.env.PATH}`, CALLS: calls } });
		return readFileSync(calls, "utf8")
			.split("\n")
			.filter((call) => / (--test|test) /.test(call))
			.map((call) => [call.split(" ")[0], ...call.split(" ").filter((arg) => /^(--test-concurrency|-p|-parallel)\b/.test(arg))].join(" "));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const unlimited = { test: ["node"], "check:diff": ["node", "go"] };
const limited = (n: number) => ({ test: [`node --test-concurrency=${n}`], "check:diff": [`node --test-concurrency=${n}`, `go -p=${n} -parallel=${n}`] });

for (const [name, env, expected] of [
	["no limit outside heavy", {}, unlimited],
	["4 inside a heavy slot", { HEAVY_SLOT: "1" }, limited(4)],
	["the job's cores under heavy", { HEAVY_SLOT: "1", HEAVY_CORES: "12" }, limited(12)],
	["TEST_CONCURRENCY sets the limit", { TEST_CONCURRENCY: "2" }, limited(2)],
	["TEST_CONCURRENCY wins over heavy", { TEST_CONCURRENCY: "6", HEAVY_SLOT: "1", HEAVY_CORES: "8" }, limited(6)],
] as const) {
	test(`npm test and check:diff: ${name}`, () => {
		assert.deepEqual({ test: limits("test", env), "check:diff": limits("check:diff", env) }, expected);
	});
}
