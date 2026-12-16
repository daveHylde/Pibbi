/**
 * The vendored OpenCode Go rotation's stall watchdog, as Pibbi patches it
 * (vendor/pi-opencode-go-rotation/PATCHES.md): a stall rotates without benching
 * the stalled key, and a set home key that is free keeps the turn.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOpencodeGoRotationExtension } from "../vendor/pi-opencode-go-rotation/dist/index.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Runs one opencode-go request that stalls, against keys k1..k3. */
async function stall(config: { activeKeyIndex: number; homeKeyIndex?: number }) {
	const path = join(mkdtempSync(join(tmpdir(), "oc-rot-")), "opencode-keys.json");
	const keys = ["k1", "k2", "k3"].map((name) => ({ name, key: `sk-${name}` }));
	writeFileSync(path, JSON.stringify({ keys, cooldowns: {}, quotaBlockedUntil: {}, ...config }));
	process.env.PI_OPENCODE_ROTATION_CONFIG = path;

	const handlers = new Map<string, Handler>();
	const pi = { on: (name: string, h: Handler) => handlers.set(name, h), registerCommand() {} };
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
	return { notice: notices.at(-1) ?? "", saved: JSON.parse(readFileSync(path, "utf8")) };
}

test("a stall rotates to the next key without benching the stalled one", async () => {
	const { notice, saved } = await stall({ activeKeyIndex: 0 });
	assert.match(notice, /rotated to k2; continuing\./);
	assert.equal(saved.activeKeyIndex, 1);
	assert.deepEqual(saved.cooldowns, {});
});

test("the re-sync recipe three-way merges the patches and checks new upstream features against them", () => {
	const patches = readFileSync(new URL("../vendor/pi-opencode-go-rotation/PATCHES.md", import.meta.url), "utf8");
	const recipe = patches.slice(patches.indexOf("## Re-syncing with upstream"));
	// git merge-file <current> <base> <other>: the vendored (patched) file, the old release, the new release,
	// on one command (backslash continuations allowed).
	const sameCommand = String.raw`(?:[^\n]|\\\n)*`;
	const mergeFile = ["git merge-file\\b", String.raw`vendor\/pi-opencode-go-rotation\/\$f`, String.raw`\/old\/package\/\$f`, String.raw`\/new\/package\/\$f`];
	assert.match(recipe, new RegExp(mergeFile.join(sameCommand)));
	assert.match(recipe, /npm pack "@lnilluv\/pi-opencode-go-rotation@\$old"/);
	assert.match(recipe, /conflict/i);
	assert.match(recipe, /new upstream feature/i);
	assert.match(recipe, /each patch/i);
	assert.doesNotMatch(recipe, /re-apply the patches/i);
});

test("a stall on a free home key stays on it and continues", async () => {
	const { notice, saved } = await stall({ activeKeyIndex: 0, homeKeyIndex: 0 });
	assert.match(notice, /using k1; continuing\./);
	assert.equal(saved.activeKeyIndex, 0);
	assert.deepEqual(saved.cooldowns, {});
});
