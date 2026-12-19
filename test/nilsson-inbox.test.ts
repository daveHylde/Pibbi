import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import inbox, { collect, mailRoot, mailboxesFor, take } from "../extensions/nilsson-inbox.ts";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");

function tmpState() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "nilsson-inbox-"));
}

/** Run mail.sh with XDG_STATE_HOME=state and the given pane. */
function mail(state: string, args: string[], opts: { pane?: string; input?: string } = {}) {
	return execFileSync("bash", [MAIL, ...args], {
		env: { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: opts.pane ?? "" },
		input: opts.input ?? "",
		encoding: "utf8",
	});
}

test("mailRoot follows XDG_STATE_HOME, else ~/.local/state", () => {
	assert.equal(mailRoot({ XDG_STATE_HOME: "/s" }), "/s/herr-nilsson/mail");
	assert.equal(mailRoot({ HOME: "/h" }), "/h/.local/state/herr-nilsson/mail");
});

test("mail.sh send lands in the claimed mailbox and the extension takes it once, oldest first", () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p3" });
	mail(state, ["send", "herr-nilsson-x", "from kid: one"]);
	mail(state, ["send", "herr-nilsson-x", "from", "kid:", "two"]);
	const root = mailRoot({ XDG_STATE_HOME: state });
	assert.deepEqual(mailboxesFor(root, "w1:p3"), [path.join(root, "herr-nilsson-x")]);
	assert.deepEqual(mailboxesFor(root, "w1:p4"), []);
	assert.equal(collect(root, "w1:p3"), "from kid: one\n\nfrom kid: two");
	assert.equal(collect(root, "w1:p3"), undefined);
	assert.deepEqual(fs.readdirSync(path.join(root, "herr-nilsson-x", "cur")), []);
});

test("no mail root, no mailbox, no new/ folder: nothing to take", () => {
	assert.deepEqual(mailboxesFor("/nonexistent/mail", "w1:p1"), []);
	assert.deepEqual(take("/nonexistent/mail/x"), []);
	const state = tmpState();
	const root = mailRoot({ XDG_STATE_HOME: state });
	fs.mkdirSync(path.join(root, "nopane"), { recursive: true });
	assert.equal(collect(root, "w1:p1"), undefined);
});

test("a message another reader took first is skipped", () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	const dir = path.join(mailRoot({ XDG_STATE_HOME: state }), "n");
	fs.writeFileSync(path.join(dir, "new", "1.msg"), "a");
	fs.writeFileSync(path.join(dir, "new", "2.msg"), "b");
	fs.rmSync(path.join(dir, "cur"), { recursive: true }); // the rename into cur/ fails, as when another reader won
	assert.deepEqual(take(dir), []);
});

test("mail.sh take and stop-hook hand the mail over once; claim needs a herdr pane", () => {
	const state = tmpState();
	assert.throws(() => mail(state, ["claim", "n"]), /HERDR_PANE_ID is not set/);
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	mail(state, ["send", "n", 'say "hi"']);
	assert.equal(mail(state, ["stop-hook"], { pane: "w1:p2", input: "{}" }), "");
	assert.deepEqual(JSON.parse(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" })), { decision: "block", reason: 'say "hi"' });
	assert.equal(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" }), "");
	mail(state, ["send", "n", "x"]);
	mail(state, ["send", "n", "y"]);
	assert.equal(mail(state, ["take", "n"]), "x\n\ny\n");
	assert.equal(mail(state, ["take", "n"]), "");
	mail(state, ["send", "n", "z"]);
	assert.equal(mail(state, ["wait", "n"]), "z\n");
});

function harness(env: NodeJS.ProcessEnv, opts: { hasUI?: boolean; idle?: boolean } = {}) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
	};
	inbox(pi as never, { intervalMs: 10, env });
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: () => opts.idle ?? true };
	return { start: () => handlers.get("session_start")!({}, ctx), stop: () => handlers.get("session_shutdown")!({}, ctx), sent };
}

const tick = () => new Promise((r) => setTimeout(r, 60));

test("the extension delivers this pane's mail as a new turn when idle and a follow-up while working", async () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const idle = harness(env);
	idle.start();
	idle.start(); // a second session_start keeps one timer
	mail(state, ["send", "n", "hello"]);
	await tick();
	idle.stop();
	assert.deepEqual(idle.sent, [{ text: "hello", options: undefined }]);

	const busy = harness(env, { idle: false });
	busy.start();
	mail(state, ["send", "n", "later"]);
	await tick();
	busy.stop();
	assert.deepEqual(busy.sent, [{ text: "later", options: { deliverAs: "followUp" } }]);
});

test("outside herdr or headless, the extension reads no mail", async () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	mail(state, ["send", "n", "stay"]);
	const outside = harness({ XDG_STATE_HOME: state });
	outside.start();
	const headless = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { hasUI: false });
	headless.start();
	await tick();
	outside.stop();
	headless.stop();
	assert.deepEqual([...outside.sent, ...headless.sent], []);
	assert.equal(mail(state, ["take", "n"]), "stay\n");
});
