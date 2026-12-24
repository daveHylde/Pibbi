import { test } from "node:test";
import { expect } from "./expect.ts";
import autoContinue from "../extensions/auto-continue/index.ts";
import { ACCOUNT_SWITCHED, isLimitError, resetAt } from "../extensions/auto-continue/lib.ts";
import { fired } from "./fired.ts";

const now = Date.parse("2026-08-12T12:00:00Z");

test("isLimitError waits on limits, not billing", () => {
	for (const m of ["429 rate_limit_error", "Usage limit reached for 5 hour", "Overloaded", "Too Many Requests"]) expect(isLimitError(m)).toBe(true);
	for (const m of ["Insufficient Balance", "insufficient_quota", "billing issue", "Connection error", ""]) expect(isLimitError(m)).toBe(false);
});

test("resetAt prefers headers, then text", () => {
	expect(resetAt({ "anthropic-ratelimit-unified-reset": "1786540000" }, "", now)).toBe(1786540000_000);
	expect(resetAt({ "retry-after": "30" }, "", now)).toBe(now + 30_000);
	expect(resetAt({ "retry-after": "Wed, 12 Aug 2026 13:00:00 GMT" }, "", now)).toBe(now + 3_600_000);
	expect(resetAt(undefined, "Your limit will reset at 2026-08-12T17:11:22Z", now)).toBe(Date.parse("2026-08-12T17:11:22Z"));
	expect(resetAt(undefined, "rate_limit_error (reset after 8s)", now)).toBe(now + 8000);
	expect(resetAt(undefined, "try again in 5 minutes", now)).toBe(now + 300_000);
	expect(resetAt(undefined, "rate limited", now)).toBeUndefined();
});

test("a switched account resumes a session waiting for the reset at once, and only a waiting one", () => {
	const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
	const bus: Record<string, () => void> = {};
	const sent: string[] = [];
	const guards = fired();
	autoContinue({
		on: (name: string, handler: never) => (handlers[name] = handler),
		events: { on: (name: string, handler: never) => (bus[name] = handler), emit: guards.emit },
		sendUserMessage: (text: string) => sent.push(text),
	} as never);
	const ctx = { isIdle: () => true, ui: { setStatus: () => {}, notify: () => {} } };
	bus[ACCOUNT_SWITCHED]();
	expect(sent.length).toBe(0);
	handlers.agent_end({ messages: [{ role: "assistant", stopReason: "error", errorMessage: "Usage limit reached, try again in 50 minutes" }] }, ctx);
	handlers.agent_settled({ aborted: false }, ctx);
	bus[ACCOUNT_SWITCHED]();
	bus[ACCOUNT_SWITCHED]();
	expect(sent.join()).toBe("continue");
	expect(guards.take()).toEqual(["auto-continue"]);
});
