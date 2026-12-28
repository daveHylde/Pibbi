// What .github/workflows/smoke.yml must keep true: the branch ruleset requires the checks `pi 1.7.0` and `pi latest`,
// and a required check that is skipped counts as passed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

type Step = { name?: string; if?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { name: string; needs?: string[]; if?: string; strategy?: { "fail-fast": boolean; matrix: { pi: string; shard: number[] } }; steps: Step[] };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const workflow = parse(readFileSync(join(ROOT, ".github/workflows/smoke.yml"), "utf8")) as { name: string; permissions: unknown; concurrency: { group: string; "cancel-in-progress": boolean }; jobs: Record<string, Job> };
const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

const job = (name: string) => {
	const found = Object.values(workflow.jobs).filter((j) => j.name === name);
	assert.equal(found.length, 1, `one job named ${name}`);
	return found[0];
};
const id = (j: Job) => Object.keys(workflow.jobs).find((key) => workflow.jobs[key] === j)!;
const runs = (j: Job) => j.steps.flatMap((s) => (s.run ? [s.run] : [])).join("\n");
const uses = (j: Job, action: string) => j.steps.filter((s) => s.uses?.startsWith(`actions/${action}@`));

/** A `${{ … }}` expression, for the operators the workflow uses. */
function evaluate(expression: string, github: object) {
	const body = /^\$\{\{(.*)\}\}$/.exec(expression)![1].replaceAll("==", "===");
	return new Function("github", "fromJSON", `return ${body}`)(github, JSON.parse);
}

test("a new push cancels its PR's older runs, and every other run has a group of its own", () => {
	assert.equal(workflow.concurrency["cancel-in-progress"], true);
	const group = (number: number | undefined, run_id: number) =>
		workflow.concurrency.group.replace(/\$\{\{.*\}\}/, (expression) => evaluate(expression, { run_id, event: { pull_request: { number } } }));
	assert.equal(group(7, 1), group(7, 2));
	assert.notEqual(group(7, 1), group(8, 2));
	assert.notEqual(group(undefined, 1), group(undefined, 2));
});

test("the workflow keeps its name, reads the repo only and retries nothing", () => {
	assert.equal(workflow.name, "smoke");
	assert.deepEqual(workflow.permissions, { contents: "read" });
	// comments aside
	assert.doesNotMatch(JSON.stringify(workflow), /continue-on-error|retry|retries/i);
	assert.equal(job("no docs/wip on main").if, "github.event_name == 'pull_request' && github.base_ref == 'main'");
});

const shards = () => job("tests (pi ${{ matrix.pi }}, shard ${{ matrix.shard }}/4)");

test("the node tests run on 1.7.0, and on latest too in the daily and hand-started runs", () => {
	const { "fail-fast": failFast, matrix } = shards().strategy!;
	assert.equal(failFast, false);
	for (const [event_name, pi] of [
		["pull_request", ["1.7.0"]],
		["push", ["1.7.0"]],
		["schedule", ["1.7.0", "latest"]],
		["workflow_dispatch", ["1.7.0", "latest"]],
	] as const)
		assert.deepEqual(evaluate(matrix.pi, { event_name }), pi, event_name);
	assert.match(runs(shards()), /@earendil-works\/pi-coding-agent@\$\{\{ matrix\.pi \}\}/);
});

test("the shards are exactly 1..N, with the same N in the command and in the files the final job judges", () => {
	const all = shards().strategy!.matrix.shard;
	const n = all.length;
	assert.ok(n > 1);
	assert.deepEqual(all, Array.from({ length: n }, (_, i) => i + 1));
	const step = shards().steps.find((s) => s.run === "npm run test:shard")!;
	assert.equal(step.env?.SHARD, `\${{ matrix.shard }}/${n}`);
	assert.match(scripts["test:shard"], /--test-shard=\$SHARD /);
	const judged = [...runs(job("pi 1.7.0")).matchAll(/coverage\/tests-pi-1\.7\.0-shard-(\d+)\/coverage\.lcov/g)].map((m) => Number(m[1]));
	assert.deepEqual(judged, all);
});

test("each shard records every test's time and its coverage, and uploads both also when tests fail", () => {
	assert.match(scripts["test:shard"], /^npm run test:coverage -- .*--test-reporter=junit --test-reporter-destination=junit\.xml .*"test\/\*\.test\.ts"$/);
	for (const part of [/scripts\/own-tmp\.ts /, /--experimental-test-coverage/, /--test-reporter=lcov --test-reporter-destination=coverage\.lcov/, /--test-reporter=dot --test-reporter-destination=stdout/])
		assert.match(scripts["test:coverage"], part);
	const [upload] = uses(shards(), "upload-artifact");
	assert.equal(upload.if, "always()");
	assert.equal(upload.with?.name, "tests-pi-${{ matrix.pi }}-shard-${{ matrix.shard }}");
	assert.deepEqual(String(upload.with?.path).trim().split("\n"), ["coverage.lcov", "junit.xml"]);
});

test("the shards expose Node's coverage-reporting error from junit.xml on failure", () => {
	const step = shards().steps.find((s) => s.name === "Expose Node coverage-reporting failure")!;
	assert.equal(step.if, "failure()");
	const dir = mkdtempSync(join(tmpdir(), "pibbi-coverage-report-"));
	try {
		writeFileSync(join(dir, "junit.xml"), "<testsuite>Warning: Could not report code coverage. SyntaxError: Unexpected end of JSON input</testsuite>\n");
		const r = spawnSync("bash", ["-c", step.run!], { cwd: dir, encoding: "utf8" });
		assert.equal(r.status, 0);
		assert.match(r.stdout, /Could not report code coverage/);
		assert.match(r.stdout, /SyntaxError: Unexpected end of JSON input/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the shards name tracked conflict markers before installing pi", () => {
	const steps = shards().steps;
	const marker = steps.find((s) => s.run === "node --experimental-strip-types scripts/conflict-markers.ts")!;
	assert.ok(steps.indexOf(marker) < steps.findIndex((s) => s.name?.startsWith("Install upstream pi")));
	const dir = mkdtempSync(join(tmpdir(), "pibbi-conflict-markers-"));
	try {
		mkdirSync(join(dir, "scripts"));
		writeFileSync(join(dir, "scripts", "conflict-markers.ts"), readFileSync(join(ROOT, "scripts", "conflict-markers.ts")));
		spawnSync("git", ["init", "-q"], { cwd: dir });
		writeFileSync(join(dir, "bad.ts"), "<<<<<<< HEAD\nours\n>>>>>>> branch\n");
		spawnSync("git", ["add", "--", "bad.ts"], { cwd: dir });
		const r = spawnSync("bash", ["-c", marker.run!], { cwd: dir, encoding: "utf8" });
		assert.equal(r.status, 1);
		assert.match(r.stderr, /bad\.ts:1:<<<<<<< HEAD/);
		assert.match(r.stderr, /bad\.ts:3:>>>>>>> branch/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the Go job uploads its cover profile", () => {
	const go = job("go tests");
	assert.match(runs(go), /^npm run test:go$/m);
	// -vet=all: all of `go vet`, where plain `go test` runs only a few of its checks.
	assert.match(scripts["test:go"], /own-tmp\.ts go test -vet=all .*-coverprofile=\.\.\/go\.cover/);
	const [upload] = uses(go, "upload-artifact");
	assert.deepEqual([upload.with?.name, upload.with?.path], ["go-cover", "go.cover"]);
});

test("the Go tests fail without Go", () => {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-ci-workflow-"));
	try {
		mkdirSync(join(dir, "tmp-clean"));
		mkdirSync(join(dir, "bin"));
		symlinkSync(process.execPath, join(dir, "bin/node"));
		symlinkSync(join(ROOT, "scripts"), join(dir, "scripts"));
		const r = spawnSync("/bin/sh", ["-c", scripts["test:go"]], { cwd: dir, env: { ...process.env, PATH: join(dir, "bin") }, encoding: "utf8" });
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /go ENOENT/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

for (const [name, pi] of [
	["load smoke (pi 1.7.0)", "1.7.0"],
	["pi latest", "latest"],
] as const) {
	test(`${name} type checks and load smokes against pi ${pi}`, () => {
		const commands = runs(job(name));
		assert.ok(commands.includes(`@earendil-works/pi-coding-agent@${pi}\n`), commands);
		assert.match(commands, /^npm run typecheck$/m);
		assert.match(commands, /^npm run smoke$/m);
		assert.equal(job(name).if, undefined);
		assert.equal(job(name).needs, undefined);
	});
}

test("pi 1.7.0 is the final job: it always runs, and needs the shards, Go and the 1.7.0 smoke", () => {
	const final = job("pi 1.7.0");
	assert.equal(final.if, "always()");
	assert.deepEqual(final.needs, [id(shards()), id(job("go tests")), id(job("load smoke (pi 1.7.0)"))]);
});

test("pi 1.7.0 fails first unless every needed job succeeded", () => {
	const [verdict, ...rest] = job("pi 1.7.0").steps;
	assert.equal(verdict.env?.RESULTS, "${{ join(needs.*.result, ' ') }}");
	// a later step that ran after the failure could still not turn the job green, but none should
	assert.deepEqual(rest.map((s) => s.if).filter(Boolean), []);
	const status = (results: string) => spawnSync("bash", ["-e", "-c", verdict.run!], { env: { ...process.env, RESULTS: results } }).status;
	assert.equal(status("success success success"), 0);
	for (const bad of ["failure", "cancelled", "skipped", ""])
		for (const results of [`${bad} success success`, `success ${bad} success`, `success success ${bad}`]) if (bad) assert.notEqual(status(results), 0, results);
	assert.notEqual(status(""), 0);
});

test("pi 1.7.0 judges the merged 1.7.0 coverage, requiring Go's, then the Verified by lines", () => {
	const final = job("pi 1.7.0");
	assert.equal(uses(final, "checkout")[0].with?.["fetch-depth"], 0);
	assert.deepEqual(
		uses(final, "download-artifact").map((s) => s.with),
		[{ pattern: "tests-pi-1.7.0-shard-*", path: "coverage" }, { name: "go-cover", path: "coverage" }],
	);
	assert.match(runs(final), /scripts\/diff-coverage\.ts --require-go coverage\/go\.cover /);
	assert.match(runs(final), /scripts\/changelog-verified\.ts/);
});

test("every CI check the verify gate takes as the full check is a job of the workflow", () => {
	const names: string[] = JSON.parse(readFileSync(join(ROOT, ".pi/settings.json"), "utf8")).pibbi.verifyGate.ciChecks;
	assert.ok(names.length > 0);
	const jobs = Object.values(workflow.jobs).map((j) => (j as { name?: string }).name);
	for (const name of names) assert.ok(jobs.includes(name), `no job named ${name}`);
});
