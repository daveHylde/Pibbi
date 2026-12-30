import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { patchChrome } from "../extensions/chrome-defaults.ts";

const SEND = 'if (this.mode === "client") return this.sendViaOwner(action, params, timeoutMs, signal);';
const CLEANUP = 'if (event?.reason !== "reload") await cleanupAutomationTargetBestEffort();';

function assertPatched(patched: string) {
	assert.match(patched, /action !== "automation\.cleanup"\) \(globalThis as any\)\.__piChromeUsed = true;/);
	assert.match(patched, /"reload" && \(globalThis as any\)\.__piChromeUsed\) await cleanup/);
	assert.equal(patchChrome(patched), patched);
}

test("pi-chrome cleans up tabs at quit only after a Chrome command, and patching again changes nothing", () => {
	assertPatched(patchChrome(`${SEND}\n${CLEANUP}`));
});

// Pi patches the bundled copy in place, so here it may be patched already.
test("the bundled pi-chrome still has the lines the patch changes", () => {
	assertPatched(patchChrome(readFileSync(new URL("../node_modules/pi-chrome/extensions/chrome-profile-bridge/index.ts", import.meta.url), "utf8")));
});

test("a pi-chrome whose send or cleanup line changed keeps its cleanup at every quit", () => {
	assert.equal(patchChrome(SEND), SEND);
	assert.equal(patchChrome(CLEANUP), CLEANUP);
});
