/**
 * pi-lsp shares its language servers across the sessions of one process: an in-process
 * subagent reuses the main session's warm server instead of cold-starting its own.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";

const FAKE_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-lsp.mjs");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lsp-pool-"));
const workspace = path.join(home, "ws");
const spawnLog = path.join(home, "spawns.log");
fs.mkdirSync(path.join(home, ".pi", "agent"), { recursive: true });
fs.mkdirSync(workspace);
fs.writeFileSync(path.join(workspace, "a.fake"), "x\n");
fs.writeFileSync(spawnLog, "");
fs.writeFileSync(
	path.join(home, ".pi", "agent", "pi-lsp.json"),
	JSON.stringify({ autoDiagnostics: false, servers: [{ id: "fake", languages: ["fake"], command: [process.execPath, FAKE_SERVER, spawnLog] }] }),
);
process.env.HOME = home;
const { default: lspExtension } = await import("../vendor/pi-lsp/index.ts");

type Tool = { execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> };

/** Load the extension as one session would and return its tools and shutdown hook. */
function session() {
	const tools = new Map<string, Tool>();
	const handlers = new Map<string, (...args: unknown[]) => Promise<void>>();
	lspExtension({
		on: (event: string, handler: (...args: unknown[]) => Promise<void>) => handlers.set(event, handler),
		registerTool: (tool: Tool & { name: string }) => tools.set(tool.name, tool),
		registerCommand: () => undefined,
	} as never);
	return {
		symbols: () => tools.get("lsp_symbols")!.execute("id", { path: "a.fake" }, undefined, undefined, { cwd: workspace }),
		shutdown: () => handlers.get("session_shutdown")!({}),
	};
}

const spawns = () => fs.readFileSync(spawnLog, "utf8").split("\n").filter((line) => line === "start").length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test("lspPool_SecondSessionSameRoot_ReusesRunningServer", async () => {
	const main = session();
	const sub = session();
	await Promise.all([main.symbols(), sub.symbols()]);
	expect(spawns()).toBe(1);
	await sub.shutdown();
	await main.shutdown();
});

test("lspPool_OneOfTwoSessionsShutsDown_ServerKeepsServingTheOther", async () => {
	fs.writeFileSync(spawnLog, "");
	const main = session();
	const sub = session();
	await main.symbols();
	await sub.symbols();
	await sub.shutdown();
	await settle();
	const result = await main.symbols();
	expect(result.content[0].text).toBe("No symbols found");
	expect(spawns()).toBe(1);
	await main.shutdown();
});

test("lspPool_LastSessionShutsDown_NextSessionStartsAFreshServer", async () => {
	fs.writeFileSync(spawnLog, "");
	const first = session();
	await first.symbols();
	await first.shutdown();
	const next = session();
	await next.symbols();
	expect(spawns()).toBe(2);
	await next.shutdown();
});
