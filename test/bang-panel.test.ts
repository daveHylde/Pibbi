/**
 * Bang panel: the key routing decides which keys this extension takes from core, so it is the
 * seam pinned here. Enter takes `!!` submits only; while the panel is open the first Esc is the
 * panel's (abort a running command, close a finished one), consumed even with an agent turn
 * streaming. Nothing is taken unless the editor has focus with no autocomplete list open. The
 * output tail stays bounded however much a command prints.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bangCommand, MAX_LINES, route, Tail } from "../extensions/bang-panel.ts";

test("Enter with !! is consumed as a run of the command", () => {
	assert.deepEqual(route("enter", "!!ls -la", "none", true), { kind: "run", command: "ls -la" });
	assert.deepEqual(route("enter", "  !! git status ", "done", true), { kind: "run", command: "git status" });
});

test("Enter with single !, plain text or a bare !! passes through to core", () => {
	assert.equal(route("enter", "!ls", "none", true), undefined);
	assert.equal(route("enter", "hello !!", "none", true), undefined);
	assert.equal(route("enter", "!!  ", "none", true), undefined);
	assert.equal(bangCommand("! !ls"), undefined);
});

test("Esc closes a finished panel, and with no panel goes to core", () => {
	assert.deepEqual(route("escape", "", "done", true), { kind: "dismiss" });
	assert.equal(route("escape", "", "none", true), undefined);
});

test("Esc while the command runs aborts it", () => {
	assert.deepEqual(route("escape", "", "running", true), { kind: "abort" });
});

test("Nothing is taken while autocomplete, a picker or a dialog has the keys", () => {
	assert.equal(route("enter", "!!ls ext", "none", false), undefined);
	assert.equal(route("escape", "", "done", false), undefined);
	assert.equal(route("escape", "", "running", false), undefined);
});

test("Other keys are never taken", () => {
	assert.equal(route("other", "!!ls", "done", true), undefined);
});

test("Tail strips escapes, resolves carriage returns and joins chunks", () => {
	const tail = new Tail();
	tail.push("\x1b[31mred\x1b[0m\r\n10%\r50");
	tail.push("%\r100%\na\tb");
	assert.deepEqual(tail.view(), { lines: ["red", "100%", "a  b"], hidden: 0 });
});

test("Tail keeps only the last lines and counts the rest", () => {
	const tail = new Tail();
	for (let i = 0; i < 1000; i++) tail.push(`line ${i}\n`);
	tail.push(Array.from({ length: 50 }, (_, i) => `big ${i}`).join("\n") + "\n");
	const { lines, hidden } = tail.view();
	assert.equal(lines.length, MAX_LINES);
	assert.equal(lines.at(-1), "big 49");
	assert.equal(hidden, 1050 - MAX_LINES);
	assert.equal(tail.lines.length, MAX_LINES);
});
