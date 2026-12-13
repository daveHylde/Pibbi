/**
 * Bang panel: the key routing decides which keys this extension takes from core, so it is the
 * seam pinned here. Enter takes `!!` submits only; Esc closes a finished panel only when no agent
 * turn is streaming; while the command runs Esc aborts it but still reaches core's interrupt
 * chain. Nothing is taken unless the editor has focus with no autocomplete list open. The output
 * tail stays bounded however much a command prints.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bangCommand, MAX_LINES, route, Tail } from "../extensions/bang-panel.ts";

test("Enter with !! is consumed as a run of the command", () => {
	assert.deepEqual(route("enter", "!!ls -la", "none", false, true), { kind: "run", command: "ls -la" });
	assert.deepEqual(route("enter", "  !! git status ", "done", true, true), { kind: "run", command: "git status" });
});

test("Enter with single !, plain text or a bare !! passes through to core", () => {
	assert.equal(route("enter", "!ls", "none", false, true), undefined);
	assert.equal(route("enter", "hello !!", "none", false, true), undefined);
	assert.equal(route("enter", "!!  ", "none", false, true), undefined);
	assert.equal(bangCommand("! !ls"), undefined);
});

test("Esc closes the panel only when the command finished and nothing streams", () => {
	assert.deepEqual(route("escape", "", "done", false, true), { kind: "dismiss" });
	assert.equal(route("escape", "", "done", true, true), undefined);
	assert.equal(route("escape", "", "none", false, true), undefined);
});

test("Esc while the command runs aborts it without consuming the key", () => {
	assert.deepEqual(route("escape", "", "running", false, true), { kind: "abort" });
	assert.deepEqual(route("escape", "", "running", true, true), { kind: "abort" });
});

test("Nothing is taken while autocomplete, a picker or a dialog has the keys", () => {
	assert.equal(route("enter", "!!ls ext", "none", false, false), undefined);
	assert.equal(route("escape", "", "done", false, false), undefined);
	assert.equal(route("escape", "", "running", false, false), undefined);
});

test("Other keys are never taken", () => {
	assert.equal(route("other", "!!ls", "done", false, true), undefined);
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
