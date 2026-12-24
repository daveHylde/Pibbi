/**
 * A withdrawal closes the open card with its id (#504): the inbox extension and the real card on Pi's own event bus,
 * mail sent with mail.sh, the card answered with keys and the session faked.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import inbox from "../extensions/nilsson-inbox.ts";
import { tmpDir } from "./sandbox.ts";
import { stripJuicesharp } from "./strip-juicesharp.ts";

stripJuicesharp();
const { registerAskUserQuestionTool } = await import("../vendor/rpiv-ask-user-question/ask-user-question.ts");

initTheme("dark");

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");
const ENTER = "\r";
const DOWN = "\x1b[B";
const ESC = "\x1b";

const tick = () => new Promise((r) => setTimeout(r, 60));

type Result = { content: { text: string }[]; details: { answers: unknown[]; cancelled: boolean; globalNote?: string } };
type Card = { render(width: number): string[]; handleInput(key: string): void };
type Tool = {
	execute(id: string, params: object, signal: undefined, update: undefined, ctx: never): Promise<Result>;
	renderResult(result: Result, opts: { expanded: boolean }, theme: never, context: object): { render(width: number): string[] };
};

// every theme function takes the text last
const theme = new Proxy({}, { get: () => (...args: string[]) => args.at(-1) }) as never;

const question = (header: string, q = "Merge?") => ({ question: q, header, options: ["Yes", "No"].map((label) => ({ label, description: label })) });

/** A session in pane w1:p1 reading mailbox spec1-owner, with the inbox and the card; busy until `idle()`. */
function session() {
	const state = tmpDir("withdraw-card-");
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const mail = (args: string[], pane = "", more: Record<string, string> = {}) => execFileSync("bash", [MAIL, ...args], { env: { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: pane, ...more }, encoding: "utf8" });
	mail(["claim", "spec1-owner"], "w1:p1");
	// The tests withdraw q17 without sending it: record it as asked, with no asker.
	fs.mkdirSync(path.join(state, "herr-nilsson/mail-ids"), { recursive: true });
	fs.appendFileSync(path.join(state, "herr-nilsson/mail-ids/issued"), "q17\t\tspec1-owner\task the user\nq20\t\tspec1-owner\task the user\n");
	const events = createEventBus();
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const sent: string[] = [];
	let tool!: Tool;
	const pi = {
		events,
		on: (name: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(name, h),
		sendUserMessage: (text: string) => sent.push(text),
		registerTool: (t: Tool) => (tool = t),
		getAllTools: () => [],
	} as never;
	registerAskUserQuestionTool(pi);
	inbox(pi, { intervalMs: 10, env });
	let busy = true;
	const ctx = { hasUI: true, isIdle: () => !busy, hasPendingMessages: () => false, sessionManager: { getBranch: () => [] } };
	const emit = (name: string, e: object = {}) => handlers.get(name)!(e, ctx);
	emit("session_start");

	let card: Card | undefined;
	const tui = { terminal: { rows: 60, columns: 100 }, requestRender: () => {}, hasOverlay: () => false, overlayStack: [] };
	const custom = (factory: (...args: unknown[]) => Card) =>
		new Promise((done) => {
			card = factory(tui, theme, getKeybindings(), done);
		});
	/** Opens the card and returns once it is on screen. */
	const open = async (params: object, { mode = "tui", ui = {}, call = "call-1" } = {}) => {
		card = undefined;
		let result: Result | undefined;
		const done = tool.execute(call, params, undefined, undefined, { hasUI: true, mode, ui: { custom, ...ui }, cwd: state } as never);
		void done.then((r) => (result = r));
		for (let i = 0; mode === "tui" && !card && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
		return { done, result: () => result, press: (...keys: string[]) => keys.forEach((k) => card!.handleInput(k)), shown: () => card!.render(100).join("\n") };
	};
	return {
		events,
		tool: () => tool,
		open,
		emit,
		sent,
		send: (text: string, more?: Record<string, string>) => mail(["send", "spec1-owner", text], "", more),
		unread: () => fs.readdirSync(path.join(state, "herr-nilsson/mail/spec1-owner/new")),
		/** The session's run ends: whatever mail still waits reaches it now. */
		idle: async () => {
			busy = false;
			await tick();
		},
		stop: () => emit("session_shutdown"),
	};
}

const WITHDRAWN =
	"The card's question q17 was withdrawn by herr-nilsson: the plan changed\nThe user did not answer it: this is neither a yes nor a no. Record no decision, and do nothing that needed the answer; ask again only what is still relevant.";

test("given an open card with an id, when its withdrawal arrives, then the card closes and the session gets who and why", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send("from herr-nilsson: withdraw q17: the plan changed");
	await tick();
	const result = card.result();
	assert.ok(result, "closed at once, though the session is busy");
	assert.equal(result.content[0].text, WITHDRAWN);
	assert.equal(result.details.cancelled, true);
	const line = s.tool().renderResult(result, { expanded: false }, theme, {}).render(100).join("\n");
	assert.equal(line, "✗ withdrawn by herr-nilsson: the plan changed");

	// exactly once: as the card's result, not again as a mail
	assert.equal(s.emit("tool_result", { toolCallId: "call-1", content: result.content }), undefined);
	s.emit("message_end", { message: { role: "toolResult", toolCallId: "call-1" } });
	assert.deepEqual(s.unread(), []);
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, []);
});

test("a withdrawal's reason ends at the next item, one still without an id too", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send("from herr-nilsson: withdraw q17: the plan changed\nstuck: no access");
	await tick();
	assert.match(card.result()!.content[0].text, /withdrawn by herr-nilsson: the plan changed\n/);
	s.stop();
});

/** Two cards open at once, q17 as call-1 and q20 as call-2, and one mail withdrawing both with other news. */
async function twoCards() {
	const s = session();
	const first = await s.open({ id: "q17", questions: [question("Q1")] });
	const second = await s.open({ id: "q20", questions: [question("Q2", "Deploy?")] }, { call: "call-2" });
	return { s, first, second };
}

const BOTH = "from herr-nilsson: withdraw q17: the plan changed\nwithdraw q20: done already\nprogress: tests pass";
const SECOND = WITHDRAWN.replace("q17", "q20").replace("the plan changed", "done already");
const received = (s: ReturnType<typeof session>, call: string) => s.emit("message_end", { message: { role: "toolResult", toolCallId: call } });

test("a mail withdrawing two open cards' questions closes both, each with its own, and hands over the rest once", async () => {
	const { s, first, second } = await twoCards();
	s.send(BOTH);
	await tick();
	assert.equal(first.result()!.content[0].text, `${WITHDRAWN}\n\nThe mail that withdrew it, to read like any other:\n${BOTH}`);
	assert.equal(second.result()?.content[0].text, SECOND);
	// the mail is gone only once the session has the result that holds it
	received(s, "call-2");
	assert.equal(s.unread().length, 1);
	received(s, "call-1");
	assert.deepEqual(s.unread(), []);
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, []);
});

test("when one of two withdrawn cards is answered at that moment, the other closes and carries the whole mail", async () => {
	const s = session();
	const second = await s.open({ id: "q20", questions: [question("Q2", "Deploy?")] }, { call: "call-2" });
	const first = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send(BOTH);
	first.press(DOWN, ENTER); // before the inbox has seen the mail
	await tick();
	assert.match((await first.done).content[0].text, /"Merge\?"="Yes"/);
	assert.equal(second.result()!.content[0].text, `${SECOND}\n\nThe mail that withdrew it, to read like any other:\n${BOTH}`);
	received(s, "call-2");
	await s.idle();
	s.stop();
	assert.deepEqual(s.unread(), []);
	assert.deepEqual(s.sent, []);
});

test("what a listener says of a withdrawal no card takes comes with the card that carries the mail", async () => {
	const s = session();
	s.events.on("rpiv:ask-user:answer", (v) => {
		const event = v as { id: string; note?: string };
		if (event.id === "q20") event.note = "The wizard carries q20.";
	});
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send(BOTH);
	await tick();
	const added = s.emit("tool_result", { toolCallId: "call-1", content: card.result()!.content }) as Result | undefined;
	assert.equal(added?.content[1].text, "The wizard carries q20.");
	s.stop();
});

test("an urgent withdrawal closes the card too, and is not added to its result a second time", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send("from herr-nilsson: urgent: withdraw q17: the plan changed");
	await tick();
	const result = card.result()!;
	assert.equal(result.content[0].text, WITHDRAWN);
	s.send("from herr-nilsson: urgent: instruction i2: stop, because the plan changed");
	// other urgent mail rides the same result, and both are gone once the session has it
	const added = s.emit("tool_result", { toolCallId: "call-1", content: result.content }) as Result;
	assert.equal(added.content.length, 2);
	assert.doesNotMatch(added.content[1].text, /withdraw/);
	s.emit("message_end", { message: { role: "toolResult", toolCallId: "call-1" } });
	s.stop();
	assert.deepEqual(s.unread(), []);
});

test("a card's result the run never records leaves the withdrawal to be read as mail", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send("from herr-nilsson: withdraw q17: the plan changed");
	await tick();
	assert.ok(card.result());
	s.emit("agent_settled", { aborted: true });
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, ["from herr-nilsson: withdraw q17: the plan changed"]);
});

test("given an open card with another id or none, when a withdrawal arrives, then the card stays and the withdrawal is read afterwards", async () => {
	for (const id of ["q18", undefined]) {
		const s = session();
		const card = await s.open({ id, questions: [question("Q1", "Is q17 done?")] });
		s.send("from herr-nilsson: withdraw q17: the plan changed");
		await tick();
		assert.equal(card.result(), undefined, `${id} stays open`);
		card.press(ESC);
		await card.done;
		await s.idle();
		s.stop();
		assert.deepEqual(s.sent, ["from herr-nilsson: withdraw q17: the plan changed"]);
	}
});

test("given a card David has started on, when it is withdrawn, then nothing he chose counts as an answer", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1"), question("Q2", "Deploy?")] });
	card.press(DOWN, ENTER, ..."only after lunch");
	s.send("from herr-nilsson: withdraw q17: the plan changed");
	await tick();
	const result = card.result()!;
	assert.equal(result.content[0].text, WITHDRAWN);
	assert.deepEqual(result.details.answers, []);
	assert.equal(result.details.globalNote, undefined);
	s.stop();
});

test("a withdrawal mailed with other news hands the whole mail to the session with the card's result", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	const batch = "from herr-nilsson: decided q3: yes, because it is safe\nwithdraw q17: the plan changed";
	s.send(batch);
	await tick();
	assert.equal(card.result()!.content[0].text, `${WITHDRAWN}\n\nThe mail that withdrew it, to read like any other:\n${batch}`);
	s.stop();
});

test("a withdrawal that comes as the user answers is not lost: it arrives as ordinary mail", async () => {
	const s = session();
	const card = await s.open({ id: "q17", questions: [question("Q1")] });
	s.send("from herr-nilsson: withdraw q17: the plan changed");
	card.press(DOWN, ENTER); // before the inbox has seen the mail
	const { content } = await card.done;
	assert.match(content[0].text, /"Merge\?"="Yes"/);
	await tick();
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, ["from herr-nilsson: withdraw q17: the plan changed"]);
});

test("a card a client shows in its own dialogs cannot be closed: the withdrawal is read afterwards", async () => {
	const s = session();
	let answer!: () => void;
	const select = () => new Promise<undefined>((r) => (answer = () => r(undefined)));
	const card = await s.open({ id: "q17", questions: [question("Q1")] }, { mode: "rpc", ui: { select, input: async () => undefined } });
	s.send("from herr-nilsson: withdraw q17: the plan changed");
	await tick();
	assert.equal(card.result(), undefined);
	answer();
	await card.done;
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, ["from herr-nilsson: withdraw q17: the plan changed"]);
});

test("a withdrawal event without a question id, a sender or a reason is refused", () => {
	const s = session();
	const codes: unknown[] = [];
	s.events.on("rpiv:ask-user:answer-result", (v) => void codes.push((v as { code?: string }).code));
	const withdrawn = { by: "x", reason: "y" };
	for (const payload of [{ withdrawn }, { id: "q17", withdrawn: null }, { id: "q17", withdrawn: { by: "x" } }, { id: "q17", withdrawn }]) s.events.emit("rpiv:ask-user:answer", payload);
	s.stop();
	assert.deepEqual(codes, ["invalid_payload", "invalid_payload", "invalid_payload", "not_found"]);
});

const ALL = "from dispatcher: urgent: withdraw all: #565 was closed as not planned\ninstruction: stop all work on #565, because it was closed as not planned";
const CODE = { MAIL_FROM_CODE: "1" };
const all = (id?: string) =>
	`The card's question ${id ? `${id} ` : ""}was withdrawn by dispatcher: #565 was closed as not planned\nThe user did not answer it: this is neither a yes nor a no. Record no decision, and do nothing that needed the answer; ask again only what is still relevant.`;
/** The mail as delivered: its instruction has got its id. */
const delivered = /^from dispatcher: urgent: withdraw all: #565 was closed as not planned\ninstruction i\d+: stop all work/;

test("given open cards with and without an id, when a withdraw all arrives, then every one closes and the first hands over the mail", async () => {
	const s = session();
	const first = await s.open({ questions: [question("Q1")] });
	const second = await s.open({ id: "q20", questions: [question("Q2", "Deploy?")] }, { call: "call-2" });
	s.send(ALL, CODE);
	await tick();
	const [head, mail] = first.result()!.content[0].text.split("\n\nThe mail that withdrew it, to read like any other:\n");
	assert.equal(head, all());
	assert.match(mail, delivered);
	assert.equal(second.result()?.content[0].text, all("q20"));
	received(s, "call-1");
	assert.deepEqual(s.unread(), []);
	await s.idle();
	s.stop();
	assert.deepEqual(s.sent, []);
});

test("given no open card, a withdraw all reaches the session as ordinary mail", async () => {
	const s = session();
	s.send(ALL, CODE);
	await tick();
	await s.idle();
	s.stop();
	assert.equal(s.sent.length, 1);
	assert.match(s.sent[0], delivered);
});
