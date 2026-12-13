import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// remote-pi writes ~/.pi/remote at load and `.pi/remote-pi/config.json` in process.cwd() on rename: keep both in a temp dir.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pibbi-remote-pi-"));
process.env.HOME = tmp;
delete process.env.REMOTE_PI_DAEMON;
process.chdir(tmp);
const remotePi = await import("../vendor/remote-pi/dist/index.js");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Handler = (event: unknown, ctx: unknown) => unknown;
type Message = { customType?: string };

/** A fake extension API: records handlers, commands, messages and pi.events subscriptions; every other method is a no-op. */
function fakePi(sendMessage: (message: Message) => void) {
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

const ctx = (hasUI: boolean) => ({ hasUI, cwd: tmp, ui: { notify: () => undefined }, abort: () => undefined });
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
		await main.commands.get("remote-pi rename")!("pibbi-174", ctx(true));
	} finally {
		remotePi._setMeshNodeForTest(null);
	}
	assert.deepEqual(sent.map((message) => message.customType), ["remote-pi:name-assigned"], "the rename notice reaches the main session's pi");

	remotePi._deliverMeshMessageToAgentForTest({ from: "peer", id: "m1", re: null, body: "hello" });
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(sent.length, 2, "mesh messages reach the main session's pi, not the disposed child's");
});
