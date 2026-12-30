import assert from "node:assert/strict";
import { test } from "node:test";
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import queuedMessages from "../extensions/queued-messages.ts";

const CTRL_ENTER = "\x1b[13;5u";
const UP = "\x1b[A";
const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

/** A running turn with `queued` waiting; `stop()` ends it, as an abort does once the tools have stopped. */
function session(queued: string[], typed = "", isStreaming = true) {
	let steering = queued;
	let text = typed;
	let stop = () => {};
	const idle = new Promise<void>((done) => (stop = done));
	const seen = { aborts: 0, dequeues: 0, sent: [] as string[], editor: () => text, type: (t: string) => (text = t), box: [] as any[], queue: (m: string) => steering.push(m) };
	const mode: any = {
		updatePendingMessagesDisplay: (InteractiveMode.prototype as any).updatePendingMessagesDisplay,
		pendingMessagesContainer: { clear: () => (seen.box = []), addChild: (c: any) => seen.box.push(c) },
		pendingBashComponents: [],
		getAllQueuedMessages: () => ({ steering, followUp: [] }),
		clearAllQueues: () => {
			const taken = steering;
			steering = [];
			return { steering: taken, followUp: [] };
		},
		handleDequeue: () => void seen.dequeues++,
		ui: { requestRender() {} },
		editor: { getText: () => text, setText: (t: string) => (text = t), onSubmit: (t: string) => seen.sent.push(t) },
		session: { isStreaming, abort: async () => void seen.aborts++, waitForIdle: () => idle },
	};
	let press = (_key: string): unknown => undefined;
	const ui = { theme: undefined, getEditorText: () => text, onTerminalInput: (h: typeof press) => (press = h) };
	queuedMessages({ on: (_name: string, start: any) => start({}, { ui }) } as any);
	mode.updatePendingMessagesDisplay();
	const shown = () => seen.box.flatMap((c) => c.render(120)).join("\n");
	return { seen, shown, press: (key: string) => press(key), stop: async () => (stop(), await tick()) };
}

test("ctrl+enter keeps the message in the box, not the editor, until the turn has stopped, then sends it", async () => {
	const s = session(["queued"], "typed");
	s.press(CTRL_ENTER);
	await tick();
	assert.equal(s.seen.aborts, 1);
	assert.equal(s.seen.editor(), "");
	assert.match(s.shown(), /queued[\s\S]*typed/);
	assert.deepEqual(s.seen.sent, []);
	await s.stop();
	assert.deepEqual(s.seen.sent, ["queued\n\ntyped"]);
	assert.equal(s.shown(), "");
});

test("a second press while the turn stops sends once", async () => {
	const s = session(["queued"]);
	s.press(CTRL_ENTER);
	s.press(CTRL_ENTER);
	await s.stop();
	assert.equal(s.seen.aborts, 1);
	assert.deepEqual(s.seen.sent, ["queued"]);
});

test("a press with new text while the turn stops adds it to the one message", async () => {
	const s = session(["queued"]);
	s.press(CTRL_ENTER);
	s.seen.type("more");
	s.press(CTRL_ENTER);
	await s.stop();
	assert.equal(s.seen.aborts, 1);
	assert.deepEqual(s.seen.sent, ["queued\n\nmore"]);
});

test("with no turn running ctrl+enter submits without an abort, and does nothing when empty", async () => {
	const s = session([], "typed", false);
	s.press(CTRL_ENTER);
	await s.stop();
	s.press(CTRL_ENTER);
	await tick();
	assert.equal(s.seen.aborts, 0);
	assert.deepEqual(s.seen.sent, ["typed"]);
});

test("a press with nothing to send leaves the turn running", async () => {
	const s = session([]);
	s.press(CTRL_ENTER);
	await tick(700);
	assert.equal(s.seen.aborts, 0);
});

test("a message Enter is still putting in the queue is sent", async () => {
	const s = session([]);
	s.press(CTRL_ENTER);
	s.seen.queue("late");
	await tick(100);
	assert.equal(s.seen.aborts, 1);
	await s.stop();
	assert.deepEqual(s.seen.sent, ["late"]);
});

test("up while the turn stops takes the message back for editing", async () => {
	const s = session(["queued"]);
	s.press(CTRL_ENTER);
	s.seen.queue("later");
	s.press(UP);
	assert.equal(s.seen.editor(), "queued\n\nlater");
	assert.equal(s.shown(), "");
	await s.stop();
	assert.deepEqual(s.seen.sent, []);
});

test("up with no send under way leaves the queue to Pi", () => {
	const s = session(["queued"]);
	s.press(UP);
	assert.equal(s.seen.dequeues, 1);
});
