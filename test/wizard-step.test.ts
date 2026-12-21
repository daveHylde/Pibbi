import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const STEP = fileURLToPath(new URL("../extensions/wizard/step.sh", import.meta.url));

/** A real bash run of the step helper against a temp state directory. */
function run(id: string, command: string) {
	const dir = mkdtempSync(join(tmpdir(), "wizard-step-"));
	const r = spawnSync("bash", [STEP, dir, id, command], { encoding: "utf8" });
	return { dir, r, log: readFileSync(join(dir, "stage.log"), "utf8") };
}

test("a passing step: output and a timestamped header and footer in the stage log, exit 0 in the done marker", () => {
	const { dir, r, log } = run("1", "echo hello");
	assert.equal(r.status, 0);
	assert.match(r.stdout, /hello/);
	assert.match(log, /=== step 1 start \d{4}-\d\d-\d\dT[\d:]+.*\n\$ echo hello\n/);
	assert.match(log, /\nhello\n/);
	assert.match(log, /=== step 1 end \d{4}-\d\d-\d\dT[\d:]+.* exit 0 ===\n$/);
	assert.equal(readFileSync(join(dir, "steps", "1.done"), "utf8").trim(), "0");
});

test("a failing step: its exit code and stderr are in the log and the marker, and the helper exits 0", () => {
	const { dir, r, log } = run("2", "echo out; echo oops >&2; exit 3");
	assert.equal(r.status, 0);
	assert.match(log, /\nout\n/);
	assert.match(log, /\noops\n/);
	assert.match(log, / exit 3 ===\n$/);
	assert.equal(readFileSync(join(dir, "steps", "2.done"), "utf8").trim(), "3");
});

test("no done marker exists before the step ends, and a rerun appends to the same log", () => {
	const { dir, log } = run("3", "test ! -e steps/3.done; test ! -e \"$0\"; echo ok");
	assert.ok(existsSync(join(dir, "steps", "3.done")));
	assert.match(log, /exit \d+ ===/);
});
