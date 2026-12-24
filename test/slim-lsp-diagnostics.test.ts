/**
 * With lsp lazy (a host's `lazyGroups` can make it so), pi-lsp still appends a language server's diagnostics to an
 * edit's result: its tool_result hook does not need any lsp_* tool declared.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

const home = tmpDir("slim-lsp-diag-");
process.env.HOME = home;
process.env.PI_CODING_AGENT_DIR = path.join(home, ".pi", "agent");
process.env.SLIM_BASELINE = path.join(home, "slim-baseline.json");
process.env.PI_PIBBI_HOST = path.join(home, "pibbi-host.json");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
fs.writeFileSync(process.env.PI_PIBBI_HOST, JSON.stringify({ lazyGroups: ["lsp"] }));
const server = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-lsp.mjs");
const log = path.join(home, "server.log");
fs.writeFileSync(
	path.join(process.env.PI_CODING_AGENT_DIR, "pi-lsp.json"),
	JSON.stringify({ servers: [{ id: "fake", languages: ["fake"], command: [process.execPath, server, log] }] }),
);
const { default: lsp } = await import("../vendor/pi-lsp/index.ts");
const { default: slim } = await import("../extensions/slim.ts");

test("an edit gets the language server's diagnostics while the lsp tools stay hidden", async () => {
	const handlers: Record<string, Function[]> = {};
	const tools: { name: string }[] = [];
	let active: string[] = [];
	const guards = fired();
	const pi = {
		on: (event: string, fn: Function) => (handlers[event] ??= []).push(fn),
		registerTool: (tool: { name: string }) => (tools.push(tool), active.push(tool.name)),
		registerCommand: () => {},
		getAllTools: () => tools.map((t) => ({ name: t.name, description: t.name })),
		getActiveTools: () => active,
		setActiveTools: (next: string[]) => (active = next),
		appendEntry: () => {},
		events: { emit: guards.emit },
	};
	active = ["read", "edit"];
	lsp(pi as any);
	slim(pi as any);
	const ctx = { cwd: home, ui: { notify: () => {} }, sessionManager: { getBranch: () => [] } };
	const o = { toolGuidelines: {}, selectedTools: [...active], skills: [] };
	for (const fn of handlers.before_agent_start) await fn({ messageType: "user", prompt: "go", systemPromptOptions: o }, ctx);
	expect(o.selectedTools.some((n: string) => n.startsWith("lsp_"))).toBe(false);

	const file = path.join(home, "a.fake");
	fs.writeFileSync(file, "x\n");
	let event = { toolName: "edit", input: { path: file }, content: [{ type: "text", text: "Edited." }] };
	for (const fn of handlers.tool_result) event = { ...event, ...((await fn(event, ctx)) ?? {}) };
	for (const fn of handlers.session_shutdown ?? []) await fn({}, ctx);
	expect(event.content.map((c) => c.text).join("")).toMatch(/<pi-lsp 1 error\(s\), 0 warning\(s\)>\nerror \S*a\.fake:1:1 fake broke/);
	expect(guards.take()).toEqual(["lsp-diagnostics"]);
});
