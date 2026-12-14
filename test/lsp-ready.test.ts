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
const other = path.join(workspace, "b.fake");
const log = path.join(workspace, "spawns.log");
fs.writeFileSync(file, "x\n");
fs.writeFileSync(other, "y\n");

function fakeClient(load?: string, settings?: Record<string, unknown>) {
	const args = [FAKE_SERVER, log, ...(load ? [load] : [])];
	return new LspClient("fake", [process.execPath, ...args], workspace, undefined, settings);
}

async function referencesWith(load: string | undefined, readyTimeoutMs?: number) {
	const client = fakeClient(load);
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

test("lspClient_ServerDiesWhileLoading_QueryFailsWithoutWaitingForTimeout", async () => {
	const client = fakeClient("load:never");
	await client.start();
	const started = Date.now();
	const query = client.references(file, 1, 1).then(
		() => "answered",
		() => "failed",
	);
	setTimeout(() => void client.stop(), 1_500);
	expect(await query).toBe("failed");
	expect(Date.now() - started < 5_000).toBe(true);
});

test("lspClient_QueryAbortedWhileLoading_RejectsPromptly", async () => {
	const client = fakeClient("load:never");
	await client.start();
	const controller = new AbortController();
	const started = Date.now();
	const query = client.references(file, 1, 1, controller.signal).then(
		() => "answered",
		() => "aborted",
	);
	setTimeout(() => controller.abort(), 1_500);
	expect(await query).toBe("aborted");
	expect(Date.now() - started < 5_000).toBe(true);
	await client.stop();
});

test("lspClient_LoadedServerOpensAnotherFile_AnswersWithoutQuietWait", async () => {
	const client = fakeClient("load:200");
	await client.start();
	await client.references(file, 1, 1);
	const started = Date.now();
	await client.references(other, 1, 1);
	expect(Date.now() - started < 500).toBe(true);
	await client.stop();
});

test("lspClient_ServerAsksForSetting_AnswersFromProfileSettings", async () => {
	fs.writeFileSync(log, "");
	const client = fakeClient(undefined, { fake: { flag: "on" } });
	await client.start();
	await client.references(file, 1, 1);
	await client.stop();
	expect(fs.readFileSync(log, "utf8").includes('config ["on"]')).toBe(true);
});

test("lspClient_ServerAsksForUnsetSetting_AnswersNull", async () => {
	fs.writeFileSync(log, "");
	const client = fakeClient();
	await client.start();
	await client.references(file, 1, 1);
	await client.stop();
	expect(fs.readFileSync(log, "utf8").includes("config [null]")).toBe(true);
});

test("lspClient_ProfileHasSettings_PushesThemAfterInitialized", async () => {
	fs.writeFileSync(log, "");
	const client = fakeClient(undefined, { vtsls: { autoUseWorkspaceTsdk: true } });
	await client.start();
	await client.references(file, 1, 1);
	await client.stop();
	expect(fs.readFileSync(log, "utf8").includes('pushed {"vtsls":{"autoUseWorkspaceTsdk":true}}')).toBe(true);
});

test("lspClient_ProfileWithoutSettings_PushesNothing", async () => {
	fs.writeFileSync(log, "");
	const client = fakeClient();
	await client.start();
	await client.references(file, 1, 1);
	await client.stop();
	expect(fs.readFileSync(log, "utf8").includes("pushed")).toBe(false);
});
