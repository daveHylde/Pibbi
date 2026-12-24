/**
 * The vendored OpenCode Go rotation's stall watchdog, as Pibbi patches it
 * (vendor/pi-opencode-go-rotation/PATCHES.md): a stall rotates without benching
 * the stalled key, and a set home key that is free keeps the turn.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createOpencodeGoRotationExtension } from "../vendor/pi-opencode-go-rotation/dist/index.js";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Runs one opencode-go request that stalls, against keys k1..k3. */
async function stall(config: { activeKeyIndex: number; homeKeyIndex?: number }) {
	const path = join(tmpDir("oc-rot-"), "opencode-keys.json");
	const keys = ["k1", "k2", "k3"].map((name) => ({ name, key: `sk-${name}` }));
	writeFileSync(path, JSON.stringify({ keys, cooldowns: {}, quotaBlockedUntil: {}, ...config }));
	process.env.PI_OPENCODE_ROTATION_CONFIG = path;

	const handlers = new Map<string, Handler>();
	const guards = fired();
	const sent: unknown[] = [];
	const pi = {
		on: (name: string, h: Handler) => handlers.set(name, h),
		registerCommand() {},
		events: { emit: guards.emit },
		sendMessage: (message: unknown) => sent.push(message),
	};
	const pending: (() => void)[] = [];
	const timers = { setTimeout: (cb: () => void) => pending.push(cb), clearTimeout() {} };
	const notices: string[] = [];
	const ctx = {
		model: { provider: "opencode-go" },
		modelRegistry: { authStorage: { setRuntimeApiKey: async () => {} } },
		ui: { notify: (m: string) => notices.push(m) },
		abort() {},
	};
	createOpencodeGoRotationExtension({ timers, fetch: () => Promise.reject(new Error("offline")) })(pi as never);
	await handlers.get("session_start")!({ reason: "startup" }, ctx);
	handlers.get("before_provider_request")!({ payload: {} }, ctx);
	pending.at(-1)!();
	// the stalled turn ends and settles: now the retry is sent
	await handlers.get("agent_end")?.({ messages: [] }, ctx);
	await handlers.get("agent_settled")?.({}, ctx);
	return { sent, guards, notice: notices.at(-1) ?? "", saved: JSON.parse(readFileSync(path, "utf8")) };
}

test("a stall rotates to the next key without benching the stalled one", async () => {
	const { notice, saved } = await stall({ activeKeyIndex: 0 });
	assert.match(notice, /rotated to k2; continuing\./);
	assert.equal(saved.activeKeyIndex, 1);
	assert.deepEqual(saved.cooldowns, {});
});

test("a stall on a free home key stays on it and continues", async () => {
	const { notice, saved } = await stall({ activeKeyIndex: 0, homeKeyIndex: 0 });
	assert.match(notice, /using k1; continuing\./);
	assert.equal(saved.activeKeyIndex, 0);
	assert.deepEqual(saved.cooldowns, {});
});

test("the retry after a stall records the guard", async () => {
	const { sent, guards } = await stall({ activeKeyIndex: 0 });
	assert.equal(sent.length, 1);
	assert.deepEqual(guards.take(), ["opencode-stall-retry"]);
});
