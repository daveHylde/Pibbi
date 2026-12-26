import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Stubs record what the script starts; `node scripts/own-tmp.ts CMD...` goes on to CMD, as the real one does, or with
// REAL_NODE to the real one.
const STUB = `#!/bin/sh
case "$2" in *own-tmp.ts) [ -n "$REAL_NODE" ] && exec "$REAL_NODE" "$@"; shift 2; exec "$@" ;; esac
echo "\${0##*/} $*" >>"$CALLS"
`;

// `npm run NAME -- ARGS...` runs the script of that name with ARGS, as npm does.
const NPM = `#!/bin/sh
script="$(dirname "$0")/script-$2"; shift 2; [ "$1" = -- ] && shift
exec sh "$script" "$@"
`;

/** What the script starts, one line per command, and its exit status. */
function started(script: string, env: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-test-limit-"));
	try {
		mkdirSync(join(dir, "tmp-clean"));
		for (const name of ["node", "go"]) {
			writeFileSync(join(dir, name), STUB);
			chmodSync(join(dir, name), 0o755);
		}
		writeFileSync(join(dir, "npm"), NPM);
		chmodSync(join(dir, "npm"), 0o755);
		for (const [name, text] of Object.entries(scripts)) writeFileSync(join(dir, `script-${name}`), `${text} "$@"\n`);
		writeFileSync(join(dir, "heavy"), "#!/bin/sh\n"); // never the machine's
		chmodSync(join(dir, "heavy"), 0o755);
		symlinkSync(fileURLToPath(new URL("../scripts", import.meta.url)), join(dir, "scripts"));
		const inherited = { ...process.env };
		delete inherited.TEST_CONCURRENCY;
		delete inherited.HEAVY_SLOT;
		delete inherited.HEAVY_CORES;
		const calls = join(dir, "calls");
		writeFileSync(calls, "");
		const { status } = spawnSync("sh", ["-c", scripts[script]], { cwd: dir, env: { ...inherited, ...env, PATH: `${dir}:${process.env.PATH}`, CALLS: calls } });
		return { status, calls: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const testRuns = (calls: string[]) => calls.filter((call) => / (--test|test) /.test(call));

/** The concurrency flags of each test command the script starts. */
function limits(script: string, env: Record<string, string>) {
	const { status, calls } = started(script, env);
	assert.equal(status, 0);
	return testRuns(calls).map((call) => [call.split(" ")[0], ...call.split(" ").filter((arg) => /^(--test-concurrency|-p|-parallel)\b/.test(arg))].join(" "));
}

for (const script of ["test", "test:shard", "test:go", "check:diff"]) {
	test(`npm run ${script} outside a heavy slot is refused before any test starts`, () => {
		const { status, calls } = started(script, { CI: "", REAL_NODE: process.execPath });
		assert.notEqual(status, 0);
		assert.deepEqual(testRuns(calls), []);
	});
}

// test:shard and test:go are what CI runs.
const expected = (node: string, go: string) => ({ test: [node], "test:shard": [node], "test:go": [go], "check:diff": [node, go] });
const unlimited = expected("node", "go");
const limited = (n: number) => expected(`node --test-concurrency=${n}`, `go -p=${n} -parallel=${n}`);

for (const [name, env, wanted] of [
	["no limit outside heavy", {}, unlimited],
	["4 inside a heavy slot", { HEAVY_SLOT: "1" }, limited(4)],
	["the job's cores under heavy", { HEAVY_SLOT: "1", HEAVY_CORES: "12" }, limited(12)],
	["TEST_CONCURRENCY sets the limit", { TEST_CONCURRENCY: "2" }, limited(2)],
	["TEST_CONCURRENCY wins over heavy", { TEST_CONCURRENCY: "6", HEAVY_SLOT: "1", HEAVY_CORES: "8" }, limited(6)],
] as const) {
	test(`npm test, check:diff and CI's test scripts: ${name}`, () => {
		assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((script) => [script, limits(script, env)])), wanted);
	});
}
