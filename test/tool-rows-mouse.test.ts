/**
 * tool-rows replaces Container.render for the transcript, so pi-tui's mouse dispatch reads the layout tool-rows
 * stores (#622). CI runs this against the pinned pi-tui (which reads `parts`) and the latest (`entries`).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("mouse events over a patched transcript reach the right child and row", () => {
	const run = spawnSync(process.execPath, [fileURLToPath(new URL("tool-rows-mouse.mjs", import.meta.url))], {
		encoding: "utf8",
		// jiti compiles the extension itself: its offsets would spoil the suite's coverage.
		env: { ...process.env, NODE_V8_COVERAGE: undefined, JITI_FS_CACHE: "false" },
		timeout: 90_000,
	});
	assert.equal(run.status, 0, run.stderr);
	const expected = ["a0", "a1", "b0", "b1", "c0", "c1"];
	assert.deepEqual(JSON.parse(run.stdout), { move: expected, press: expected, click: expected, wheel: expected });
});
