/**
 * slim's auto-sync, loaded from a throwaway copy of the extensions whose scripts/slim-sync only notes
 * that it was started: a subagent starts none and leaves the drift report alone, and every drift set
 * keeps its own cooldown.
 */
import { mock, test } from "node:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";

const dir = tmpDir("slim-auto-sync-");
const root = join(dir, "pibbi");
const agent = join(dir, "agent");
const started = join(dir, "started");
const drift = join(agent, "slim-drift.json");
const attempts = join(agent, "slim-sync-attempt.json");
mkdirSync(join(root, ".git"), { recursive: true }); // a dev checkout
mkdirSync(join(root, "scripts"));
mkdirSync(agent);
cpSync(fileURLToPath(new URL("../extensions", import.meta.url)), join(root, "extensions"), { recursive: true });
symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"));
writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
writeFileSync(join(root, "scripts", "slim-sync"), `#!/bin/sh\necho start >> "${started}"\n`, { mode: 0o755 });
writeFileSync(join(dir, "slim-baseline.json"), "{}\n");
process.env.PI_CODING_AGENT_DIR = agent;
process.env.XDG_STATE_HOME = join(dir, "state");
process.env.SLIM_BASELINE = join(dir, "slim-baseline.json");
process.env.PI_PIBBI_HOST = join(dir, "pibbi-host.json");
delete process.env.SLIM_SYNC_RUN;
delete process.env.SLIM_ACCEPT;

const { default: slim } = await import(join(root, "extensions", "slim.ts"));

const SUBAGENT_PROMPT = 'Be concise.\n\n<active_agent name="general-purpose"/>';

/** One session whose only tool is `tool`: the drift set is that tool's. */
function session(tool: string, customPrompt?: string) {
	const handlers: Record<string, (event: any, ctx: any) => any> = {};
	const notes: string[] = [];
	const tools = [{ name: tool, description: `${tool}, upstream` }];
	slim({
		on: (event: string, handler: (event: any, ctx: any) => any) => void (handlers[event] = handler),
		registerTool() {},
		registerCommand() {},
		appendEntry() {},
		getAllTools: () => tools,
		getActiveTools: () => [],
		setActiveTools() {},
	} as any);
	const ctx = { cwd: dir, hasUI: false, ui: { notify: (message: string) => notes.push(message) } };
	handlers.before_agent_start({ messageType: "user", prompt: "hi", systemPromptOptions: { customPrompt, toolGuidelines: {}, selectedTools: [], skills: [] } }, ctx);
	return { notes, request: (system: string) => handlers.before_provider_request({ payload: { system, messages: [] } }, ctx) };
}

const starts = () => (existsSync(started) ? readFileSync(started, "utf8").split("\n").filter(Boolean).length : 0);
/** The fake runs detached: wait for its line. */
async function untilStarts(count: number) {
	for (let i = 0; i < 200 && starts() < count; i++) await new Promise((r) => setTimeout(r, 25));
	expect(starts()).toBe(count);
}
const reset = () => {
	for (const file of [drift, attempts, started]) rmSync(file, { force: true });
	writeFileSync(join(dir, "slim-baseline.json"), "{}\n");
};

test("a subagent starts no slim-sync and leaves the drift report and the attempt file as they were", () => {
	reset();
	writeFileSync(drift, "main's report");
	writeFileSync(attempts, "main's attempts");
	const child = session("Agent", SUBAGENT_PROMPT);
	// A block gone stale mid-session rewrites the report in a main session.
	child.request("<memory-policy>\nrewritten upstream");
	expect(readFileSync(drift, "utf8")).toBe("main's report");
	expect(readFileSync(attempts, "utf8")).toBe("main's attempts");
});

test("a subagent with no drift of its own does not delete the report, nor does one accepting a baseline", () => {
	reset();
	writeFileSync(drift, "main's report");
	session("own_tool", SUBAGENT_PROMPT);
	expect(readFileSync(drift, "utf8")).toBe("main's report");
	process.env.SLIM_ACCEPT = "1";
	try {
		session("Agent", SUBAGENT_PROMPT);
	} finally {
		delete process.env.SLIM_ACCEPT;
	}
	expect(readFileSync(drift, "utf8")).toBe("main's report");
	expect(existsSync(attempts)).toBe(false);
});

test("after attempts for drift sets A then B, A waits out its 6 hours, then starts again", async (t) => {
	reset();
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000_000 });
	const hour = 60 * 60_000;
	session("Agent"); // A
	t.mock.timers.tick(hour);
	session("ask_user_question"); // B
	await untilStarts(2);
	t.mock.timers.tick(hour);
	expect(session("Agent").notes.join()).toMatch(/last auto-sync did not clear it/);
	t.mock.timers.tick(5 * hour);
	session("Agent");
	await untilStarts(3);
	// Attempts past their cooldown are dropped, so the file does not grow.
	t.mock.timers.tick(7 * hour);
	session("ask_user_question");
	await untilStarts(4);
	expect(Object.keys(JSON.parse(readFileSync(attempts, "utf8")))).toHaveLength(1);
});

test("an attempt file of the old {key, at} shape still holds its drift set back", () => {
	reset();
	writeFileSync(attempts, JSON.stringify({ key: "desc:Agent,rules:Agent", at: Date.now() }));
	expect(session("Agent").notes.join()).toMatch(/last auto-sync did not clear it/);
});
