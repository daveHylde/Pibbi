import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// remote-pi writes ~/.pi/remote at load and `.pi/remote-pi/config.json` in process.cwd() on rename: keep both in a temp dir.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pibbi-remote-pi-"));
process.env.HOME = tmp;
process.env.REMOTE_PI_HOME = tmp;
// A test that starts remote-pi by accident must not reach a real relay: this one refuses connections.
process.env.REMOTE_PI_RELAY = "http://127.0.0.1:9";
delete process.env.REMOTE_PI_DAEMON;
process.chdir(tmp);
const remotePi = await import("../vendor/remote-pi/dist/index.js");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Handler = (event: unknown, ctx: unknown) => unknown;
type Message = { customType?: string; content?: string };
type SendOptions = { triggerTurn?: boolean; deliverAs?: string };

/** A fake extension API: records handlers, commands, messages and pi.events subscriptions; every other method is a no-op. */
function fakePi(sendMessage: (message: Message, options?: SendOptions) => void) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const subscriptions: string[] = [];
	const api: Record<string, unknown> = {
		on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
		registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options.handler),
		sendMessage,
		events: { on: (name: string) => (subscriptions.push(name), () => undefined), emit: () => undefined },
	};
	const pi = new Proxy(api, { get: (target, key: string) => (key in target ? target[key] : () => undefined) }) as never;
	const emit = async (name: string, ctx: unknown, event: unknown = { type: name }) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	return { pi, emit, commands, subscriptions };
}

// No cwd: a session_start whose cwd holds a remote-pi config (the rename test writes one) joins the mesh.
const ctx = (hasUI: boolean) => ({ hasUI, ui: { notify: () => undefined }, abort: () => undefined });
const stale = () => {
	throw new Error("This extension ctx is stale after session replacement or reload");
};

test("after a subagent's run of remote-pi, /remote-pi rename and mesh messages still reach the main session", async () => {
	const sent: Message[] = [];
	const main = fakePi((message) => sent.push(message));
	remotePi.default(main.pi);
	await main.emit("session_start", ctx(true), { type: "session_start", reason: "startup" });

	// pi-subagents: the child reuses this module instance, binds without a UI, runs a turn, then is shut down.
	const child = fakePi(stale);
	remotePi.default(child.pi);
	await child.emit("session_start", ctx(false), { type: "session_start", reason: "startup" });
	await child.emit("message_end", ctx(false), { type: "message_end", message: { role: "assistant", content: [] } });
	await child.emit("session_shutdown", ctx(false), { type: "session_shutdown", reason: "quit" });

	assert.deepEqual(child.subscriptions, [], "the UI bridge stays bound to the main session");
	assert.deepEqual(remotePi._getMessageBufferForTest(), [], "the subagent's messages stay out of the phone's session sync");
	assert.equal(remotePi._getDisposedForTest(), false, "the child's shutdown does not dispose the main session's remote-pi");

	remotePi._setMeshNodeForTest({ rename: async (name: string) => name });
	try {
		await main.commands.get("remote-pi rename")!("pibbi-174", { ...ctx(true), cwd: tmp });
	} finally {
		remotePi._setMeshNodeForTest(null);
	}
	assert.deepEqual(sent.map((message) => message.customType), ["remote-pi:name-assigned"], "the rename notice reaches the main session's pi");

	remotePi._deliverMeshMessageToAgentForTest({ from: "peer", id: "m1", re: null, body: "hello" });
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(sent.length, 2, "mesh messages reach the main session's pi, not the disposed child's");
});

test("a mesh message reaching a busy agent is steered into its run; one arriving as the run ends or starts waits for the boundary", async () => {
	const sent: { message: Message; options?: SendOptions }[] = [];
	const main = fakePi((message, options) => sent.push({ message, options }));
	remotePi.default(main.pi);
	await main.emit("session_start", ctx(true), { type: "session_start", reason: "startup" });
	const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
	const mesh = () => sent.filter((entry) => entry.message.customType === "remote-pi:mesh-message");

	await main.emit("agent_start", ctx(true));
	remotePi._deliverMeshMessageToAgentForTest({ from: "daddy", id: "m2", re: "q1", body: "answer" });
	await settle();
	assert.equal(mesh().length, 1, "the reply reaches the agent while its run is still going, not after it ends");
	assert.match(mesh()[0].message.content!, /re=q1/);
	assert.deepEqual(mesh()[0].options, { triggerTurn: true, deliverAs: "steer" }, "steered, so Pi hands it over after the next tool result");

	// agent_end listeners unwinding: an older Pi already reports idle here, so a steer could start a competing prompt.
	await main.emit("agent_end", ctx(true), { type: "agent_end", messages: [] });
	remotePi._deliverMeshMessageToAgentForTest({ from: "daddy", id: "m3", re: null, body: "new task" });
	await Promise.resolve();
	assert.equal(mesh().length, 1, "nothing is sent while agent_end listeners unwind");
	await settle();
	assert.deepEqual(mesh()[1].options, { triggerTurn: true, deliverAs: "followUp" }, "once the run is over, the message starts a fresh turn");

	// That turn is starting but agent_start has not fired: the message waits for it, then is steered in.
	remotePi._deliverMeshMessageToAgentForTest({ from: "daddy", id: "m4", re: null, body: "more" });
	await settle();
	assert.equal(mesh().length, 2, "held until the starting run can take steers");
	await main.emit("agent_start", ctx(true));
	await settle();
	assert.deepEqual(mesh()[2].options, { triggerTurn: true, deliverAs: "steer" }, "steered into the run it was waiting for");
	await main.emit("agent_end", ctx(true), { type: "agent_end", messages: [] });
	await settle();
});

test("a mesh message whose steer Pi rejects is kept and delivered once the run ends", async () => {
	const sent: SendOptions[] = [];
	let reject = true;
	const main = fakePi((message, options) => {
		if (message.customType !== "remote-pi:mesh-message") return;
		if (reject) throw new Error("rejected");
		sent.push(options!);
	});
	remotePi.default(main.pi);
	await main.emit("session_start", ctx(true), { type: "session_start", reason: "startup" });
	const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

	await main.emit("agent_start", ctx(true));
	remotePi._deliverMeshMessageToAgentForTest({ from: "daddy", id: "m5", re: null, body: "kept" });
	await settle();
	reject = false;
	assert.deepEqual(sent, [], "nothing was sent");
	await main.emit("agent_end", ctx(true), { type: "agent_end", messages: [] });
	await settle();
	assert.deepEqual(sent, [{ triggerTurn: true, deliverAs: "followUp" }], "the run stays busy, so the kept message starts the next turn");
	await main.emit("agent_start", ctx(true));
	await main.emit("agent_end", ctx(true), { type: "agent_end", messages: [] });
	await settle();
});
