/**
 * Mark-line styling (status-icons.ts):
 * the head bold, the detail under it dimmed and hung under the head text, fences
 * and plain prose untouched. Plus the wrap-75 interaction, so a wrapped detail
 * line keeps its dim and its hang.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DIM, DIM_OFF, MARK_HANG, NOTE_ICON, splitHead, transformStatusMarks } from "../extensions/status-icons.ts";
import { wrap } from "../extensions/wrap-75.ts";

const GREEN_CHECK = "\x1b[32m\u{f05e0}\x1b[39m";
const HEAD_OPEN = `${GREEN_CHECK}  `;

test("a mark line: icon, then the head in bold", () => {
	assert.equal(transformStatusMarks("✔ Tests green.\n"), `${HEAD_OPEN}**Tests green.**\n`);
});

test("the head is the first sentence; the rest of that line stays plain", () => {
	assert.equal(transformStatusMarks("✔ Tests green. 42 files.\n"), `${HEAD_OPEN}**Tests green.** 42 files.\n`);
	assert.deepEqual(splitHead("Tests green. 42 files."), ["Tests green.", " 42 files."]);
	assert.deepEqual(splitHead("3.5 seconds"), ["3.5 seconds", ""]);
});

test("a mark line with no sentence end bolds the whole line", () => {
	assert.equal(transformStatusMarks("➜ next\n"), `\x1b[34m\u{f0056}\x1b[39m  **next**\n`);
});

test("detail lines under a mark are dimmed and hang under the head", () => {
	const out = transformStatusMarks("ℹ Deploy waits.\n  on the CI run\n  before merge\n");
	assert.equal(
		out,
		[
			`\x1b[33m\u{f02fc}\x1b[39m  **Deploy waits.**`,
			`${MARK_HANG}${DIM}on the CI run${DIM_OFF}`,
			`${MARK_HANG}${DIM}before merge${DIM_OFF}`,
			"",
		].join("\n"),
	);
});

test("a blank line ends the detail; prose after it is untouched", () => {
	const out = transformStatusMarks("✔ Done.\n  detail\n\nPlain paragraph.\n");
	assert.equal(out.split("\n")[3], "Plain paragraph.");
	assert.ok(out.includes(`${MARK_HANG}${DIM}detail${DIM_OFF}`));
});

test("a reply with no mark gets the blue note icon on its first prose line only", () => {
	const prose = "Nothing to mark here.\nA ✔ inside a sentence.\n";
	assert.equal(transformStatusMarks(prose), `${NOTE_ICON}  ${prose}`);
	assert.equal(transformStatusMarks("# Title\n\nBody.\n"), `# Title\n\n${NOTE_ICON}  Body.\n`);
	assert.ok(!transformStatusMarks("✔ Done.\n\nPlain.\n").includes(NOTE_ICON));
});

test("a reply with marks renders its unmarked lead as a done line", () => {
	assert.equal(transformStatusMarks("Yes, done. All merged.\n\nℹ Note.\n"), transformStatusMarks("✔ Yes, done. All merged.\n\nℹ Note.\n"));
	assert.ok(!transformStatusMarks("Lead.\n\n✘ Blocked.\n").includes(NOTE_ICON));
});

test("the lead keeps the note icon until a mark streams in", () => {
	assert.equal(transformStatusMarks("Lead.\n"), `${NOTE_ICON} \u00a0Lead.\n`);
	assert.equal(transformStatusMarks("Lead.\n\n```\n✔ fenced\n```\n"), `${NOTE_ICON} \u00a0Lead.\n\n\`\`\`\n✔ fenced\n\`\`\`\n`);
});

test("the note icon skips indented code and rules", () => {
	assert.equal(transformStatusMarks("    code\n\nBody.\n"), `    code\n\n${NOTE_ICON}  Body.\n`);
	assert.equal(transformStatusMarks("---\nBody.\n"), `---\n${NOTE_ICON}  Body.\n`);
});

test("code fences pass through, marks and all", () => {
	const fenced = "```\n✔ not a mark\n  not detail\n```\n";
	assert.equal(transformStatusMarks(fenced), fenced);
});

test("a bulleted mark keeps its bullet", () => {
	assert.equal(transformStatusMarks("- ✘ Blocked.\n"), `- \x1b[31m\u{f0159}\x1b[39m  **Blocked.**\n`);
});

test("wrap-75 keeps the dim and the hang on every wrapped detail line", () => {
	const long = "word ".repeat(30).trim();
	const styled = transformStatusMarks(`✔ Short head.\n  ${long}\n`);
	const wrapped = wrap(styled, 40).split("\n");
	const detail = wrapped.filter((l) => l.startsWith(`${MARK_HANG}${DIM}`));
	assert.ok(detail.length > 1, "the long detail wraps");
	for (const line of detail) {
		assert.ok(line.endsWith(DIM_OFF), `dim closed: ${JSON.stringify(line)}`);
	}
});

test("a heading, list item or table row right under a mark line is not detail", () => {
	const out = transformStatusMarks("✔ Done.\n- item\n| a |\n# Head\n");
	assert.equal(out.split("\n").slice(1).join("\n"), "- item\n| a |\n# Head\n");
});
