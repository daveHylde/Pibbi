/**
 * Session index: the pure rules behind the resume picker. Metadata in, picker
 * rows out — every fixture is a literal, so no test reads a session file.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { fitTitle, formatAge, sessionRows, type SessionMeta } from "../extensions/resume-picker/session-index.ts";

const DIR = "/home/u/.pi/agent/sessions/--home-u-repo--";

/** A main session with no parent and a real name; override what the test is about. */
function meta(over: Partial<SessionMeta> & { path: string }): SessionMeta {
	return { name: "Some work", modified: 1_000, firstMessage: "hello", ...over };
}

test("sessionRows_SubagentSession_Excluded", () => {
	const rows = sessionRows([
		meta({ path: `${DIR}/a.jsonl`, name: "Explore#68aefe9a", parentSessionPath: `${DIR}/main.jsonl` }),
		meta({ path: `${DIR}/b.jsonl`, name: "general-purpose#763887da", parentSessionPath: `${DIR}/main.jsonl` }),
	]);
	assert.deepEqual(rows, []);
});

test("sessionRows_SubagentWithSpacedAgentName_Excluded", () => {
	const rows = sessionRows([meta({ path: `${DIR}/a.jsonl`, name: "Code Reviewer#a1b2c3d4", parentSessionPath: `${DIR}/main.jsonl` })]);
	assert.deepEqual(rows, []);
});

test("sessionRows_HandoffSessionWithParent_Kept", () => {
	const rows = sessionRows([meta({ path: `${DIR}/h.jsonl`, name: "Handoff work", parentSessionPath: `${DIR}/main.jsonl` })]);
	assert.deepEqual(
		rows.map((r) => r.path),
		[`${DIR}/h.jsonl`],
	);
});

/** The title of the single row built from one main session. */
function titleOf(over: Partial<SessionMeta>): string {
	const rows = sessionRows([meta({ path: `${DIR}/s.jsonl`, ...over })]);
	assert.equal(rows.length, 1);
	return rows[0]!.title;
}

test("sessionRows_RealName_WinsOverFirstMessage", () => {
	assert.equal(titleOf({ name: "Resume picker", firstMessage: "hi" }), "Resume picker");
});

test("sessionRows_NameMain_TreatedAsUnnamed", () => {
	assert.equal(titleOf({ name: "main", firstMessage: "fix the login bug" }), "fix the login bug");
});

test("sessionRows_SubagentStyleNameWithoutParent_TreatedAsUnnamed", () => {
	assert.equal(titleOf({ name: "Explore#68aefe9a", firstMessage: "fix the login bug" }), "fix the login bug");
});

test("sessionRows_EmptyName_TreatedAsUnnamed", () => {
	assert.equal(titleOf({ name: "  ", firstMessage: "fix the login bug" }), "fix the login bug");
});

test("sessionRows_NoName_UsesFirstMessage", () => {
	assert.equal(titleOf({ name: undefined, firstMessage: "fix the login bug" }), "fix the login bug");
});

test("sessionRows_FirstMessageWhitespace_Collapsed", () => {
	assert.equal(titleOf({ name: undefined, firstMessage: "  fix\n\nthe\tlogin   bug \n" }), "fix the login bug");
});

test("sessionRows_UseSkillPromptWithContext_StrippedToSkillAndContext", () => {
	const firstMessage = "Use the `grill-me` skill: read its `SKILL.md` and follow it. Context: Lets move ALL into Pibbi.";
	assert.equal(titleOf({ name: undefined, firstMessage }), "/grill-me Lets move ALL into Pibbi.");
});

test("sessionRows_UseSkillPromptWithPathAndExtraGuidance_StrippedToSkillAndGuidance", () => {
	const firstMessage = "Use the `shippediduda` skill: read `~/.agents/skills/shippediduda/SKILL.md` and follow it. Extra guidance: ship it";
	assert.equal(titleOf({ name: undefined, firstMessage }), "/shippediduda ship it");
});

test("sessionRows_UseSkillPromptWithEmptyContext_SkillOnly", () => {
	const firstMessage = "Use the `catch` skill: read its `SKILL.md` and follow it. Context: ";
	assert.equal(titleOf({ name: undefined, firstMessage }), "/catch");
});

test("sessionRows_ExpandedSkillBlock_StrippedToSkillAndArgs", () => {
	const firstMessage =
		'<skill name="implement-spec" location="/home/u/.agents/skills/implement-spec/SKILL.md">\nReferences are relative.\n# Body\n</skill>\n\nhttps://github.com/o/r/issues/2117';
	assert.equal(titleOf({ name: undefined, firstMessage }), "/implement-spec https://github.com/o/r/issues/2117");
});

test("sessionRows_HandoffDocumentWithFocus_StrippedToFocus", () => {
	const firstMessage =
		"Read the handoff document at /tmp/spec-resume.0jSg/HANDOFF.md and continue the work it describes. Focus: Implement Pibbi #66";
	assert.equal(titleOf({ name: undefined, firstMessage }), "Implement Pibbi #66");
});

test("sessionRows_ResumeFileWithFocus_StrippedToFocus", () => {
	const firstMessage =
		"Read /home/u/repos/app.spec-1/docs/wip/spec-1/RESUME.md and continue the work it describes. Focus: Fix the race";
	assert.equal(titleOf({ name: undefined, firstMessage }), "Fix the race");
});

test("sessionRows_UnnamedWithoutFirstMessage_EmptyTitle", () => {
	assert.equal(titleOf({ name: undefined, firstMessage: "" }), "");
});

test("sessionRows_SeveralSessions_SortedNewestFirst", () => {
	const rows = sessionRows([
		meta({ path: `${DIR}/old.jsonl`, modified: 1_000 }),
		meta({ path: `${DIR}/new.jsonl`, modified: 3_000 }),
		meta({ path: `${DIR}/mid.jsonl`, modified: 2_000 }),
	]);
	assert.deepEqual(
		rows.map((r) => r.path),
		[`${DIR}/new.jsonl`, `${DIR}/mid.jsonl`, `${DIR}/old.jsonl`],
	);
});

test("sessionRows_EmptyInput_NoRows", () => {
	assert.deepEqual(sessionRows([]), []);
});

test("fitTitle_ExactlyWidth_Unchanged", () => {
	assert.equal(fitTitle("abcdef", 6), "abcdef");
});

test("fitTitle_OneOverWidth_CutWithEllipsis", () => {
	assert.equal(fitTitle("abcdefg", 6), "abcde…");
});

test("fitTitle_WideCharacters_CutByTerminalColumns", () => {
	assert.equal(fitTitle("修复登录错误", 7), "修复登…");
});

test("sessionRows_ControlCharactersInName_Removed", () => {
	assert.equal(titleOf({ name: "Fix\tthe\nlogin \x1b[31mbug\x1b[0m" }), "Fix the login [31mbug[0m");
});

test("sessionRows_ControlCharactersInFirstMessage_Removed", () => {
	assert.equal(titleOf({ name: undefined, firstMessage: "fix \x1b]0;title\x07the bug\x7f" }), "fix ]0;titlethe bug");
});

test("fitTitle_ZeroWidth_Empty", () => {
	assert.equal(fitTitle("abc", 0), "");
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

for (const [elapsed, expected] of [
	[0, "now"],
	[MINUTE - 1, "now"],
	[MINUTE, "1m"],
	[HOUR - 1, "59m"],
	[HOUR, "1h"],
	[DAY - 1, "23h"],
	[DAY, "1d"],
	[7 * DAY - 1, "6d"],
	[7 * DAY, "1w"],
	[30 * DAY - 1, "4w"],
	[30 * DAY, "1mo"],
	[365 * DAY - 1, "12mo"],
	[365 * DAY, "1y"],
	[-5 * MINUTE, "now"],
] as const) {
	test(`formatAge_${elapsed}msAgo_${expected}`, () => {
		const now = 1_800_000_000_000;
		assert.equal(formatAge(now - elapsed, now), expected);
	});
}
