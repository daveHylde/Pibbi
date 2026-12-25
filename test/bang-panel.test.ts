/**
 * Bang panel: the key routing decides which keys this extension takes from core, so it is the
 * seam pinned here. Enter takes `!!` submits only; while the panel is open the first Esc is the
 * panel's (abort a running command, close a finished one), consumed even with an agent turn
 * streaming. Nothing is taken unless the editor has focus with no autocomplete list open. The
 * output tail stays bounded however much a command prints.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";

import bangPanel, { bangCommand, MAX_LINES, route, Tail } from "../extensions/bang-panel.ts";
import { allDead, forty, scoped, smallCaps, STOPPED } from "./caps.ts";
import { tmpDir } from "./sandbox.ts";

test("Enter with !! is consumed as a run of the command", () => {
	assert.deepEqual(route("enter", "!!ls -la", "none", true), { kind: "run", command: "ls -la" });
	assert.deepEqual(route("enter", "  !! git status ", "done", true), { kind: "run", command: "git status" });
});

test("Enter with single !, plain text or a bare !! passes through to core", () => {
	assert.equal(route("enter", "!ls", "none", true), undefined);
	assert.equal(route("enter", "hello !!", "none", true), undefined);
	assert.equal(route("enter", "!!  ", "none", true), undefined);
	assert.equal(bangCommand("! !ls"), undefined);
});

test("Esc closes a finished panel, and with no panel goes to core", () => {
	assert.deepEqual(route("escape", "", "done", true), { kind: "dismiss" });
	assert.equal(route("escape", "", "none", true), undefined);
});

test("Esc while the command runs aborts it", () => {
	assert.deepEqual(route("escape", "", "running", true), { kind: "abort" });
});

test("Nothing is taken while autocomplete, a picker or a dialog has the keys", () => {
	assert.equal(route("enter", "!!ls ext", "none", false), undefined);
	assert.equal(route("escape", "", "done", false), undefined);
	assert.equal(route("escape", "", "running", false), undefined);
});

test("Other keys are never taken", () => {
	assert.equal(route("other", "!!ls", "done", true), undefined);
});

test("Tail strips escapes, resolves carriage returns and joins chunks", () => {
	const tail = new Tail();
	tail.push("\x1b[31mred\x1b[0m\r\n10%\r50");
	tail.push("%\r100%\na\tb");
	assert.deepEqual(tail.view(), { lines: ["red", "100%", "a  b"], hidden: 0 });
});

test("Tail keeps only the last lines and counts the rest", () => {
	const tail = new Tail();
	for (let i = 0; i < 1000; i++) tail.push(`line ${i}\n`);
	tail.push(Array.from({ length: 50 }, (_, i) => `big ${i}`).join("\n") + "\n");
	const { lines, hidden } = tail.view();
	assert.equal(lines.length, MAX_LINES);
	assert.equal(lines.at(-1), "big 49");
	assert.equal(hidden, 1050 - MAX_LINES);
	assert.equal(tail.lines.length, MAX_LINES);
});

/** The panel in a session in `cwd` whose editor holds `text`: what the terminal sends, and what it shows. */
function panelFor(cwd: string, text: string) {
	const events: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
	let input = (_data: string) => {};
	let panel = { render: (_width: number) => [] as string[] };
	const tui = { requestRender() {}, getFocusedComponent: () => ({ isShowingAutocomplete: () => false }) };
	const ctx = {
		mode: "tui",
		cwd,
		ui: {
			theme: { fg: (_color: string, value: string) => value },
			setWidget: (_key: string, make: (t: unknown) => typeof panel) => void (panel = make(tui)),
			onTerminalInput: (handler: (data: string) => unknown) => void (input = handler),
			getEditorText: () => text,
			setEditorText() {},
		},
	};
	bangPanel({ on: (name: string, handler: never) => void (events[name] = handler) } as never);
	events.session_start({}, ctx);
	return { type: (data: string) => input(data), shown: () => panel.render(200).join("\n") };
}

test("a !! command over the cap is stopped, and the panel says which limit", scoped, async () => {
	const dir = tmpDir("bang-cap");
	const pids = join(dir, "pids");
	await smallCaps(async () => {
		const { type, shown } = panelFor(dir, `!!echo before; ${forty(pids)}`);
		type("\r");
		for (let i = 0; i < 200 && !shown().includes("esc dismiss"); i++) await sleep(50);
		assert.match(shown(), /^before$/m);
		assert.match(shown(), STOPPED);
		assert.match(shown(), /exit 137/);
		await allDead(pids);
	});
});

test("esc ends a capped !! command with all its processes, those that left its process group too", scoped, async () => {
	const dir = tmpDir("bang-cap");
	const pids = join(dir, "pids");
	await smallCaps(async () => {
		const { type, shown } = panelFor(dir, `!!for i in 1 2 3; do setsid sleep 30 >/dev/null 2>&1 & echo $! >>${pids}; done; echo at work; sleep 30`);
		type("\r");
		for (let i = 0; i < 200 && !/^at work$/m.test(shown()); i++) await sleep(50);
		type("\x1b");
		for (let i = 0; i < 200 && !shown().includes("esc dismiss"); i++) await sleep(50);
		assert.match(shown(), /aborted · esc dismiss/);
		await allDead(pids);
	});
});

test("a ! command over the cap is stopped, and its card's result says which limit", scoped, async () => {
	const dir = tmpDir("bang-card-cap");
	const pids = join(dir, "pids");
	const settingsManager = SettingsManager.inMemory({ shellCommandPrefix: "PFX=kept" });
	const none = { noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true };
	const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, ...none });
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
	await smallCaps(async () => {
		const stopped = await session.executeBash(`echo "$PFX"; ${forty(pids)}`);
		assert.match(stopped.output, /^kept$/m);
		assert.match(stopped.output, STOPPED);
		assert.equal(stopped.exitCode, 137);
		await allDead(pids);

		const below = await session.executeBash("echo out; exit 3");
		assert.deepEqual([below.output, below.exitCode, below.cancelled], ["out\n", 3, false]);
		const running = session.executeBash("echo partial; sleep 30");
		await sleep(500);
		session.abortBash();
		const aborted = await running;
		assert.deepEqual([aborted.output, aborted.cancelled], ["partial\n", true]);
	});
});
