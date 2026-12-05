import assert from "node:assert/strict";
import { test } from "node:test";
import { compactionPoint, nudgeLevel, piCompactionPoint, reportedTokens } from "../extensions/context-nudge-lib.ts";

test("nudgeLevel is 0 below 150k, soft to 175k, then steps every 25k", () => {
	assert.equal(nudgeLevel(0), 0);
	assert.equal(nudgeLevel(149_999), 0);
	assert.equal(nudgeLevel(150_000), 1);
	assert.equal(nudgeLevel(174_999), 1);
	assert.equal(nudgeLevel(175_000), 2);
	assert.equal(nudgeLevel(200_000), 3);
	assert.equal(nudgeLevel(249_000), 4);
});

test("piCompactionPoint is window minus the model's reserve, then the default reserve, then pi's 16384", () => {
	const settings = {
		compaction: { reserveTokens: 150_000, modelOverrides: { "anthropic/claude-opus-5-5": { reserveTokens: 600_000 } } },
	};
	assert.equal(piCompactionPoint(settings, "anthropic/claude-opus-5-5", 1_000_000), 400_000);
	assert.equal(piCompactionPoint(settings, "openai/gpt-x", 400_000), 250_000);
	assert.equal(piCompactionPoint({}, "openai/gpt-x", 200_000), 183_616);
	assert.equal(piCompactionPoint({ compaction: { modelOverrides: { "a/b": {} } } }, "a/b", 200_000), 183_616);
});

test("compactionPoint is 250k, or pi's point when lower", () => {
	assert.equal(compactionPoint({}, "a/b", 1_000_000), 250_000);
	assert.equal(compactionPoint({}, "a/b", 200_000), 183_616);
	assert.equal(compactionPoint({ compaction: { reserveTokens: 900_000 } }, "a/b", 1_000_000), 100_000);
});

test("reportedTokens takes the newest valid provider usage, stopping at compaction", () => {
	const msg = (usage: object, stopReason = "toolUse") => ({ type: "message", message: { role: "assistant", stopReason, usage } });
	const user = { type: "message", message: { role: "user" } };
	assert.equal(reportedTokens([]), undefined);
	assert.equal(reportedTokens([msg({ input: 2, cacheRead: 76_451, cacheWrite: 706, output: 419 }), user]), 77_578);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), msg({ totalTokens: 99 }, "aborted")]), 10);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), { type: "compaction" }, user]), undefined);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), { type: "context_edit" }]), undefined);
});
