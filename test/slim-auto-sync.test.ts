/**
 * slim's auto-sync, with the spawn of scripts/slim-sync redirected to a fake that only notes that it was
 * started (and exits as told): a subagent starts none and leaves the drift report alone, every drift set
 * keeps its own cooldown, and a run that met the held lock (exit 2) does not count.
 */
import { test } from "node:test";
import cp from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";

const dir = tmpDir("slim-auto-sync-");
const agent = join(dir, "agent");
const started = join(dir, "started");
const drift = join(agent, "slim-drift.json");
const attempts = join(agent, "slim-sync-attempt.json");
mkdirSync(agent);
/** What the fake runs before it exits: nothing, so exit 0, unless a test writes it. */
const then = join(dir, "then");
const fake = join(dir, "slim-sync");
writeFileSync(fake, `#!/bin/sh\necho start >> "${started}"\n[ ! -f "${then}" ] || . "${then}"\n`, { mode: 0o755 });
writeFileSync(join(dir, "slim-baseline.json"), "{}\n");
process.env.PI_CODING_AGENT_DIR = agent;
process.env.XDG_STATE_HOME = join(dir, "state");
process.env.SLIM_BASELINE = join(dir, "slim-baseline.json");
process.env.PI_PIBBI_HOST = join(dir, "pibbi-host.json");
delete process.env.SLIM_SYNC_RUN;
delete process.env.SLIM_ACCEPT;

// Before slim.ts is imported: its spawn of scripts/slim-sync starts the fake, and nothing else starts.
const real = fileURLToPath(new URL("../scripts/slim-sync", import.meta.url));
const { spawn } = cp;
let spawned: ReturnType<typeof spawn>;
cp.spawn = ((command: string, args: string[], options: object) => {
	if (command !== real) throw new Error(`unexpected spawn: ${command}`);
	return (spawned = spawn(fake, args, options));
}) as typeof cp.spawn;
syncBuiltinESMExports();
const { default: slim } = await import("../extensions/slim.ts");

const SUBAGENT_PROMPT = 'Be concise.\n\n<active_agent name="general-purpose"/>';

/** One session whose only tool is `tool`: the drift set is that tool's. */
function session(tool: string, customPrompt?: string) {
	const handlers: Record<string, (event: any, ctx: any) => any> = {};
	const notes: string[] = [];
	const tools = [{ name: tool, description: `${tool}, upstream` }];
	const commands: Record<string, (args: string, ctx: any) => any> = {};
	slim({
		on: (event: string, handler: (event: any, ctx: any) => any) => void (handlers[event] = handler),
		registerTool() {},
		registerCommand: (name: string, command: { handler: (args: string, ctx: any) => any }) => void (commands[name] = command.handler),
		appendEntry() {},
		getAllTools: () => tools,
		getActiveTools: () => [],
		setActiveTools() {},
	} as any);
	const ctx = { cwd: dir, hasUI: false, ui: { notify: (message: string) => notes.push(message) } };
	handlers.before_agent_start({ messageType: "user", prompt: "hi", systemPromptOptions: { customPrompt, toolGuidelines: {}, selectedTools: [], skills: [] } }, ctx);
	return { notes, command: (name: string) => commands[name]("", ctx), request: (system: string) => handlers.before_provider_request({ payload: { system, messages: [] } }, ctx) };
}

const starts = () => (existsSync(started) ? readFileSync(started, "utf8").split("\n").filter(Boolean).length : 0);
/** The fake runs detached: wait for its line. */
async function untilStarts(count: number) {
	for (let i = 0; i < 200 && starts() < count; i++) await new Promise((r) => setTimeout(r, 25));
	expect(starts()).toBe(count);
}
/** A start that should not happen gets this long to show. */
async function noStarts() {
	await new Promise((r) => setTimeout(r, 300));
	expect(starts()).toBe(0);
}
const reset = () => {
	for (const file of [drift, attempts, started, then]) rmSync(file, { force: true });
	writeFileSync(join(dir, "slim-baseline.json"), "{}\n");
};

test("a subagent starts no slim-sync and leaves the drift report and the attempt file as they were", async () => {
	reset();
	writeFileSync(drift, "main's report");
	writeFileSync(attempts, "main's attempts");
	const child = session("Agent", SUBAGENT_PROMPT);
	// A block gone stale mid-session rewrites the report in a main session.
	child.request("<memory-policy>\nrewritten upstream");
	expect(readFileSync(drift, "utf8")).toBe("main's report");
	expect(readFileSync(attempts, "utf8")).toBe("main's attempts");
	await noStarts();
});

test("a subagent with no drift of its own does not delete the report, nor does one accepting a baseline", async () => {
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
	await noStarts();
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

/** Waits, at most 5 seconds, until `done` holds. */
async function until(done: () => boolean) {
	for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25));
}
const entries = () => JSON.parse(readFileSync(attempts, "utf8"));

test("a set whose run met the held lock starts again in a later session; other sets' entries stay", async () => {
	reset();
	const other = Date.now();
	writeFileSync(attempts, JSON.stringify({ "desc:ask_user_question": other }));
	writeFileSync(then, "exit 2\n");
	session("Agent");
	await untilStarts(1);
	await until(() => Object.keys(entries()).length === 1);
	expect(entries()).toEqual({ "desc:ask_user_question": other });
	session("Agent");
	await untilStarts(2);
	await until(() => Object.keys(entries()).length === 1);
});

test("an exit 2 leaves the entry another session has since made its own", async () => {
	reset();
	const newer = JSON.stringify({ "desc:Agent,rules:Agent": 1 });
	writeFileSync(then, `printf %s '${newer}' > "${attempts}"\nexit 2\n`);
	session("Agent");
	await untilStarts(1);
	await new Promise((r) => setTimeout(r, 300));
	expect(readFileSync(attempts, "utf8")).toBe(newer);
});

test("an exit 2 with the attempt file deleted or garbled throws nothing and leaves it so", async () => {
	for (const [damage, left] of [[`rm "${attempts}"`, undefined], [`printf garbled > "${attempts}"`, "garbled"]]) {
		reset();
		writeFileSync(then, `${damage}\nexit 2\n`);
		session("Agent");
		// The exit code is set in the tick that runs the exit listeners, so they have run once it shows here.
		await until(() => spawned.exitCode !== null);
		expect(spawned.exitCode).toBe(2);
		expect(existsSync(attempts) ? readFileSync(attempts, "utf8") : undefined).toBe(left);
	}
});

test("slimAutoSync false disables automatic start but not /slim-sync", async () => {
	reset();
	const host = process.env.PI_PIBBI_HOST!;
	writeFileSync(host, JSON.stringify({ slimAutoSync: false }));
	try {
		session("Agent");
		await noStarts();
		expect(existsSync(attempts)).toBe(false);
		writeFileSync(then, "exit 2\n");
		const main = session("Agent");
		await main.command("slim-sync");
		await untilStarts(1);
	} finally {
		rmSync(host, { force: true });
	}
});

test("/slim-sync says another run is active when its run met the held lock", async () => {
	reset();
	writeFileSync(then, "exit 2\n");
	const main = session("own_tool");
	await main.command("slim-sync");
	await until(() => main.notes.length > 1);
	expect(main.notes.at(-1)).toBe("slim: another slim-sync run is active");
});
