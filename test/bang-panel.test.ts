/**
 * Bang panel: the key routing decides which keys this extension takes from core, so it is the
 * seam pinned here. Enter takes `!!` submits only; Esc aborts a running command and closes a
 * finished panel only when no agent turn is streaming, otherwise core's interrupt chain gets it.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bangCommand, outputLines, route } from "../extensions/bang-panel.ts";

test("Enter with !! is consumed as a run of the command", () => {
	assert.deepEqual(route("enter", "!!ls -la", "none", false), { kind: "run", command: "ls -la" });
	assert.deepEqual(route("enter", "  !! git status ", "done", true), { kind: "run", command: "git status" });
});

test("Enter with single !, plain text or a bare !! passes through to core", () => {
	assert.equal(route("enter", "!ls", "none", false), undefined);
	assert.equal(route("enter", "hello !!", "none", false), undefined);
	assert.equal(route("enter", "!!  ", "none", false), undefined);
	assert.equal(bangCommand("! !ls"), undefined);
});

test("Esc closes the panel only when the command finished and nothing streams", () => {
	assert.deepEqual(route("escape", "", "done", false), { kind: "dismiss" });
	assert.equal(route("escape", "", "done", true), undefined);
	assert.equal(route("escape", "", "none", false), undefined);
});

test("Esc while the command runs aborts it, leaving the key to core when a turn streams", () => {
	assert.deepEqual(route("escape", "", "running", false), { kind: "abort", consume: true });
	assert.deepEqual(route("escape", "", "running", true), { kind: "abort", consume: false });
});

test("Other keys are never taken", () => {
	assert.equal(route("other", "!!ls", "done", false), undefined);
});

test("outputLines strips escapes, resolves carriage returns and drops the trailing newline", () => {
	assert.deepEqual(outputLines("\x1b[31mred\x1b[0m\r\n10%\r50%\r100%\na\tb\n"), ["red", "100%", "a  b"]);
});
