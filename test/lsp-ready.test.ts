/**
 * A language server answers navigation queries only once it has finished loading the project:
 * an early answer comes from a partial view (one reference, the definition itself).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { LspClient } from "../vendor/pi-lsp/lsp-client.ts";

const FAKE_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-lsp.mjs");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lsp-ready-"));
const file = path.join(workspace, "a.fake");
fs.writeFileSync(file, "x\n");

async function referencesWith(load: string | undefined, readyTimeoutMs?: number) {
	const args = [FAKE_SERVER, path.join(workspace, "spawns.log"), ...(load ? [load] : [])];
	const client = new LspClient("fake", [process.execPath, ...args], workspace);
	if (readyTimeoutMs !== undefined) client.readyTimeoutMs = readyTimeoutMs;
	await client.start();
	const started = Date.now();
	const refs = await client.references(file, 1, 1);
	const elapsed = Date.now() - started;
	await client.stop();
	return { count: refs.length, elapsed };
}

test("lspClient_QueryWhileProjectLoads_WaitsForLoadAndReturnsAllReferences", async () => {
	const { count } = await referencesWith("load:1500");
	expect(count).toBe(3);
});

test("lspClient_ServerReportsNoProgress_AnswersWithoutWaitingForTimeout", async () => {
	const { count, elapsed } = await referencesWith(undefined);
	expect(count).toBe(3);
	expect(elapsed < 5_000).toBe(true);
});

test("lspClient_LoadNeverEnds_AnswersAfterReadyTimeout", async () => {
	const { count, elapsed } = await referencesWith("load:never", 2_000);
	expect(count).toBe(1);
	expect(elapsed >= 2_000).toBe(true);
});
