import { test } from "node:test";
import { expect } from "./expect.ts";
import { compactionPoint, nudgeLevel, reportedTokens } from "../extensions/context-nudge/lib.ts";

test("nudgeLevel is 0 below the 150k hand-off line, then steps every 25k", () => {
	expect(nudgeLevel(0)).toBe(0);
	expect(nudgeLevel(149_999)).toBe(0);
	expect(nudgeLevel(150_000)).toBe(1);
	expect(nudgeLevel(174_999)).toBe(1);
	expect(nudgeLevel(175_000)).toBe(2);
	expect(nudgeLevel(225_000)).toBe(4);
	expect(nudgeLevel(249_000)).toBe(4);
});

test("compactionPoint is window minus the model's reserve, then the default reserve, then pi's 16384", () => {
	const settings = {
		compaction: { reserveTokens: 150_000, modelOverrides: { "anthropic/claude-opus-5-5": { reserveTokens: 600_000 } } },
	};
	expect(compactionPoint(settings, "anthropic/claude-opus-5-5", 1_000_000)).toBe(400_000);
	expect(compactionPoint(settings, "openai/gpt-x", 400_000)).toBe(250_000);
	expect(compactionPoint({}, "openai/gpt-x", 200_000)).toBe(183_616);
	expect(compactionPoint({ compaction: { modelOverrides: { "a/b": {} } } }, "a/b", 200_000)).toBe(183_616);
});

test("reportedTokens takes the newest valid provider usage, stopping at compaction", () => {
	const msg = (usage: object, stopReason = "toolUse") => ({ type: "message", message: { role: "assistant", stopReason, usage } });
	const user = { type: "message", message: { role: "user" } };
	expect(reportedTokens([])).toBeUndefined();
	expect(reportedTokens([msg({ input: 2, cacheRead: 76_451, cacheWrite: 706, output: 419 }), user])).toBe(77_578);
	expect(reportedTokens([msg({ totalTokens: 10 }), msg({ totalTokens: 99 }, "aborted")])).toBe(10);
	expect(reportedTokens([msg({ totalTokens: 10 }), { type: "compaction" }, user])).toBeUndefined();
	expect(reportedTokens([msg({ totalTokens: 10 }), { type: "context_edit" }])).toBeUndefined();
});
