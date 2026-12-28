// The real conflict-marker CLI in a small repository, including its exit paths.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/conflict-markers.ts", import.meta.url));

let root: string;
let repo: string;
before(() => {
	root = mkdtempSync(join(tmpdir(), "pibbi-conflict-markers-cli-"));
	repo = join(root, "repo");
	mkdirSync(repo);
	execFileSync("git", ["init", "-q"], { cwd: repo });
	writeFileSync(join(repo, "clean.ts"), "export {};\n");
	execFileSync("git", ["add", "--", "clean.ts"], { cwd: repo });
});
after(() => rmSync(root, { recursive: true, force: true }));

function run(cwd = repo) {
	return spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT], { cwd, encoding: "utf8" });
}

test("the CLI succeeds when tracked files have no conflict markers", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, "");
	assert.equal(r.stderr, "");
});

test("the CLI reports tracked conflict markers and exits 1", () => {
	const file = join(repo, "bad.ts");
	writeFileSync(file, "<<<<<<< HEAD\nours\n>>>>>>> branch\n");
	execFileSync("git", ["add", "--", "bad.ts"], { cwd: repo });
	try {
		const r = run();
		assert.equal(r.status, 1, r.stderr);
		assert.match(r.stderr, /bad\.ts:1:<<<<<<< HEAD/);
		assert.match(r.stderr, /bad\.ts:3:>>>>>>> branch/);
	} finally {
		execFileSync("git", ["rm", "--cached", "-q", "-f", "--", "bad.ts"], { cwd: repo });
		rmSync(file, { force: true });
	}
});

test("the CLI reports a repository read failure and exits 2", () => {
	const outside = join(root, "outside");
	mkdirSync(outside);
	const r = run(outside);
	assert.equal(r.status, 2, r.stderr);
	assert.match(r.stderr, /^conflict-markers: .+/);
	assert.equal(r.stdout, "");
});
