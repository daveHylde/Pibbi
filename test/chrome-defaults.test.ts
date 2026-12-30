import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { patchChrome } from "../extensions/chrome-defaults.ts";

const source = readFileSync(new URL("../node_modules/pi-chrome/extensions/chrome-profile-bridge/index.ts", import.meta.url), "utf8");

test("the bundled pi-chrome cleans up tabs at quit only after a Chrome command, and patching again changes nothing", () => {
	const patched = patchChrome(source);
	assert.match(patched, /action !== "automation\.cleanup"\) \(globalThis as any\)\.__piChromeUsed = true;/);
	assert.match(patched, /"reload" && \(globalThis as any\)\.__piChromeUsed\) await cleanup/);
	assert.equal(patchChrome(patched), patched);
});

test("a pi-chrome whose send or cleanup line changed keeps its cleanup at every quit", () => {
	const send = 'if (this.mode === "client") return this.sendViaOwner(action, params, timeoutMs, signal);';
	assert.equal(patchChrome(send), send);
	const cleanup = 'if (event?.reason !== "reload") await cleanupAutomationTargetBestEffort();';
	assert.equal(patchChrome(cleanup), cleanup);
});
