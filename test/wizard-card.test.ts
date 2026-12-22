/**
 * The wizard's questions on the real `ask_user_question` card: the fork registered on Pi's own event bus, mounted,
 * read as text and answered with keys. test/wizard.test.ts covers what the wizard makes of the answers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import { ask, askRun, type Ask } from "../extensions/wizard/ask.ts";
import type { Step } from "../extensions/wizard/plan.ts";
import { compileAskCard } from "./compile-ask-card.ts";
import { stripJuicesharp } from "./strip-juicesharp.ts";

stripJuicesharp();
compileAskCard();
const { registerAskUserQuestionTool } = await import("../vendor/rpiv-ask-user-question/ask-user-question.ts");

initTheme("dark");

const ENTER = "\r";
const DOWN = "\x1b[B";

/** A session with the real card, which `keys` answers: one list of keys for each card that opens. */
function cards(keys: string[][], { signal, ui, mode = "tui" }: { signal?: AbortSignal; ui?: object; mode?: string } = {}) {
	const events = createEventBus();
	let tool: { execute(id: string, params: object, signal: undefined, update: undefined, ctx: never): Promise<{ details: { answers: { answer: string }[] } }> };
	const pi = { events, registerTool: (t: typeof tool) => (tool = t), on: () => {}, getAllTools: () => [] } as never;
	registerAskUserQuestionTool(pi);
	const shown: string[] = [];
	// every theme function takes the text last
	const theme = new Proxy({}, { get: () => (...args: string[]) => args.at(-1) });
	const tui = { terminal: { rows: 60, columns: 100 }, requestRender: () => {}, hasOverlay: () => false, overlayStack: [] };
	const custom = (factory: (...args: unknown[]) => { render(width: number): string[]; handleInput(key: string): void }) =>
		new Promise((done) => {
			const card = factory(tui, theme, getKeybindings(), done);
			shown.push(card.render(100).join("\n").replace(/\x1b\[[0-9;]*m/g, ""));
			for (const key of keys.shift() ?? []) card.handleInput(key);
		});
	const ctx = { hasUI: true, mode, cwd: "/tmp", ui: { custom, notify: () => {}, onTerminalInput: () => () => {}, ...ui } } as never;
	const call = (questions: object[]) => tool.execute("call-2", { questions }, undefined, undefined, ctx);
	return { shown, call, ask: ((question, options) => ask(pi, ctx, "call-1", question, options, signal)) as Ask };
}

const step: Step = { id: "2", title: "Delete the old DNS zone", actor: "agent", why: "w", verify: "v", risk: "Lookups of old.example stop", target: "DNS account 42", undo: "no", risky: true, status: "running" };
const run = { code: Array.from({ length: 12 }, (_, i) => `echo part ${i}`).join("\n"), pane: true, files: [] };

test("a run is asked on the real card, short; Show the script shows all of it above the yes", async () => {
	const s = cards([[DOWN, DOWN, DOWN, ENTER], [DOWN, ENTER]]);
	assert.deepEqual(await askRun(s.ask, step, run), { choice: "Yes" });
	assert.equal(s.shown.length, 2);
	for (const part of ["Run step 2: Delete the old DNS zone?", "Target: DNS account 42", "Changes: Lookups of old.example stop", "Can be undone: no", "Show the script"]) assert.ok(s.shown[0].includes(part), part);
	assert.doesNotMatch(s.shown[0], /echo part/);
	assert.match(s.shown[1], /echo part 0[\s\S]*echo part 11/);
});

test("words typed on the real card come back as said, and Esc as no answer", async () => {
	const s = cards([[..."not today", ENTER], ["\x1b"]]);
	assert.deepEqual(await askRun(s.ask, step, run), { said: "not today" });
	assert.deepEqual(await askRun(s.ask, step, run), {});
});

test("the agent's own ask_user_question opens the same card, and a question the card refuses is an error, not an answer", async () => {
	const s = cards([[DOWN, ENTER]]);
	const options = ["Red", "Blue"].map((label) => ({ label, description: label }));
	const { details } = await s.call([{ question: "Which?", header: "Q1", options }]);
	assert.deepEqual(details.answers.map((a) => a.answer), ["Red"]);
	await assert.rejects(() => s.ask("Which?", options.slice(1)), /option/i);
	assert.equal(s.shown.length, 1, "the refused one never opened");
});

test("Show the script loses no part of a line, wherever it wraps", async () => {
	for (let pad = 60; pad < 110; pad++) {
		const s = cards([[DOWN, DOWN, DOWN, ENTER], [DOWN, ENTER]]);
		await askRun(s.ask, step, { ...run, code: `echo first\ntrue ${"a".repeat(pad)} \`\`\`touch HIDDEN\`\`\` end` });
		assert.match(s.shown[1], /```touch/, `pad ${pad}`);
		assert.equal(s.shown[1].match(/```/g)!.length, 2, `pad ${pad}: the box's own fences are not shown`);
	}
});

test("a stopped call closes the card, and is no answer", async () => {
	const stop = new AbortController();
	const s = cards([[]], { signal: stop.signal });
	const asked = askRun(s.ask, step, run);
	const refused = assert.rejects(asked, /stopped before the user answered/);
	while (!s.shown.length) await new Promise((r) => setImmediate(r));
	stop.abort();
	await refused;
	await assert.rejects(() => askRun(s.ask, step, run), /stopped before the user answered/);
	assert.equal(s.shown.length, 1, "none opens after the stop");
});

test("a client that would cut the script is not asked to approve it; a short one it shows whole", async () => {
	const titles: string[] = [];
	const select = async (title: string, options: string[]) => (titles.push(title), options.find((o) => o.includes(titles.length % 2 ? "Show the script" : "Yes")));
	const client = { mode: "rpc", ui: { select, input: async () => undefined } };
	assert.deepEqual(await askRun(cards([], client).ask, step, run), { choice: "Yes" });
	assert.match(titles[1], /echo part 0[\s\S]*echo part 11/);
	await assert.rejects(() => askRun(cards([], client).ask, step, { ...run, code: `${"echo a\n".repeat(100)}rm -rf /important` }), /cannot read all of this one here and nothing ran/);
	assert.equal(titles.length, 3);
});

test("a code block in a list or a quote shows without its fence, and an emoji is no hidden character", async () => {
	const s = cards([["\x1b"], [DOWN, "\x1b"]]);
	const no = { label: "No", description: "n" };
	await s.ask("Remove it ⚠️ now\ufe0f?", [{ label: "Yes", description: "y" }, no]);
	assert.match(s.shown[0], /⚠️ now<U\+FE0F>\?/);
	await s.ask("Which?", [{ label: "Yes", description: "y", preview: "- one\n\n  ```\n  in list\n  ```\n\n> ```\n> in quote\n> ```" }, no]);
	assert.match(s.shown[1], /in list[\s\S]*in quote/);
	assert.ok(!/\0|```/.test(s.shown[1]));
});
