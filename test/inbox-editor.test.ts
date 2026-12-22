/** nilsson-inbox in a real pi session with a stubbed model: mail never lands in the input field (#461). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { AgentSession, DefaultResourceLoader, InteractiveMode, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { tmpDir } from "./sandbox.ts";
import inbox, { mailRoot } from "../extensions/nilsson-inbox.ts";
import { idleSender, trackedSend } from "../extensions/send-when-idle.ts";

const tick = () => new Promise((r) => setTimeout(r, 60));

/** A session whose model replies only when the test says so (or the run is aborted). */
async function session(env: NodeJS.ProcessEnv, extension?: (pi: any) => void) {
	const dir = tmpDir("inbox-session-");
	const replies: (() => void)[] = [];
	const streamSimple = (model: any, _context: unknown, options?: { signal?: AbortSignal }) => {
		const stream = createAssistantMessageEventStream();
		const end = (stopReason: "stop" | "aborted") => {
			const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
			const message = { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }], api: model.api, provider: model.provider, model: model.id, usage, stopReason, timestamp: Date.now() };
			stream.push(stopReason === "stop" ? { type: "done", reason: "stop", message } : { type: "error", reason: "aborted", error: message });
			stream.end();
		};
		replies.push(() => end("stop"));
		options?.signal?.addEventListener("abort", () => end("aborted"), { once: true });
		return stream;
	};
	const settingsManager = SettingsManager.inMemory({ compaction: { keepRecentTokens: 1 } });
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noContextFiles: true,
		extensionFactories: [
			(pi) => {
				pi.registerProvider("stub", {
					baseUrl: "http://localhost",
					apiKey: "stub",
					api: "stub",
					streamSimple: streamSimple as never,
					models: [{ id: "stub", name: "Stub", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 1024 }],
				});
				inbox(pi, { intervalMs: 10, env });
				extension?.(pi);
			},
		],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir), noTools: "all" });
	await session.bindExtensions({ uiContext: {} as never, mode: "tui" });
	await session.setModel(session.modelRuntime.getModel("stub", "stub")!);
	const userTexts = () =>
		session.messages.flatMap((m: any) => (m.role === "user" ? [typeof m.content === "string" ? m.content : m.content.map((c: any) => c.text).join("")] : []));
	/** As pi closes a session: extensions shut down first. */
	const close = async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	};
	return { session, replies, userTexts, close };
}

/** What pi's interrupt (`abort`) or dequeue key leaves in the input field. */
function restore(s: unknown, options?: { abort: boolean }): string {
	const proto = InteractiveMode.prototype as any;
	let editor = "";
	proto.restoreQueuedMessagesToEditor.call(
		{ session: s, compactionQueuedMessages: [], clearAllQueues: proto.clearAllQueues, updatePendingMessagesDisplay() {}, editor: { getText: () => editor, setText: (t: string) => (editor = t) } },
		options,
	);
	return editor;
}

/** A mailbox `name` read by pane w1:p1, and the env of that pane's session. */
function mailbox(name: string) {
	const state = tmpDir("inbox-state-");
	const box = path.join(mailRoot({ XDG_STATE_HOME: state }), name);
	for (const d of ["tmp", "new", "cur"]) fs.mkdirSync(path.join(box, d), { recursive: true });
	fs.writeFileSync(path.join(box, "pane"), "w1:p1\n");
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: state };
	const send = (file: string, text: string) => fs.writeFileSync(path.join(box, "new", file), text);
	// A message being handed over is renamed `<name>.held-<pid>`: it still waits.
	return { env, send, waiting: () => fs.readdirSync(path.join(box, "new")).map((f) => f.replace(/\.held-\d+$/, "")) };
}

for (const [how, options] of [["an interrupt", { abort: true }], ["the dequeue key", undefined]] as const) {
	test(`mail arriving mid-run stays in its mailbox: ${how} puts none in the input field, and it arrives once`, async () => {
		const box = mailbox("spec12-owner");
		const s = await session(box.env);
		const run = s.session.prompt("work");
		await tick();
		box.send("1.msg", "from kid: one");
		box.send("2.msg", "from kid: two");
		await tick();
		assert.equal(restore(s.session, options), "", "mail in the input field");
		assert.deepEqual(box.waiting(), ["1.msg", "2.msg"]);
		if (!options) s.replies.shift()!(); // the interrupt ends the run by itself
		await run;
		await tick();
		s.replies.splice(0).forEach((reply) => reply()); // the mail's run
		await tick();
		await s.close();
		assert.deepEqual(s.userTexts().filter((t) => t.includes("from kid")), ["from kid: one\n\nfrom kid: two"]);
	});
}

for (const outcome of ["ends", "fails"]) {
	test(`mail arriving during a compaction that ${outcome} is delivered after it, once`, async () => {
		const box = mailbox("herr-nilsson-x");
		let finish = () => {};
		const s = await session(box.env, (pi) =>
			pi.on("session_before_compact", (event: any) => {
				const { firstKeptEntryId, tokensBefore } = event.preparation;
				return new Promise((resolve) => {
					finish = () => resolve(outcome === "fails" ? { cancel: true } : { compaction: { summary: "sum", firstKeptEntryId, tokensBefore } });
				});
			}),
		);
		for (const text of ["work", "more"]) {
			const run = s.session.prompt(text);
			await tick();
			s.replies.shift()!();
			await run;
		}
		const compaction = s.session.compact().catch((e: Error) => e);
		await tick();
		box.send("1.msg", "from kid: one");
		await tick();
		assert.deepEqual(box.waiting(), ["1.msg"]);
		finish();
		await compaction;
		await tick();
		s.replies.splice(0).forEach((reply) => reply());
		await tick();
		await s.close();
		const got = s.userTexts().filter((t) => t.includes("from kid"));
		assert.equal(got.length, 1);
		assert.match(got[0], outcome === "fails" ? /^from kid: one$/ : /^Compacted: re-read [\s\S]*\n\nfrom kid: one$/);
	});
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lets every run the session starts finish, for `ms`. */
async function drain(s: { replies: (() => void)[] }, ms = 600) {
	for (let waited = 0; waited < ms; waited += 20) {
		s.replies.splice(0).forEach((reply) => reply());
		await sleep(20);
	}
}

const slowInput = (pi: any) => pi.on("input", () => sleep(150));
const mailTexts = (s: { userTexts(): string[] }) => s.userTexts().filter((t) => t.includes("from kid"));

test("held messages survive pi's input handlers: each arrives, once", async () => {
	const box = mailbox("spec12-owner");
	let send!: (text: string) => void;
	let ctx: any;
	const s = await session(box.env, (pi) => {
		slowInput(pi);
		const held = idleSender(pi, 10);
		send = (text) => held(ctx, text);
		pi.on("session_start", (_e: unknown, c: unknown) => (ctx = c));
	});
	const run = s.session.prompt("work");
	await sleep(250);
	send("held one");
	send("held two");
	s.replies.shift()!();
	await run;
	await sleep(300); // both sends are through the handlers before any reply
	await drain(s, 1000);
	await s.close();
	assert.deepEqual(s.userTexts(), ["work", "held one", "held two"]);
});

test("mail refused because another prompt started first is sent again, once", async () => {
	const box = mailbox("spec12-owner");
	let slow = true;
	const s = await session(box.env, (pi) => pi.on("input", (e: any) => (slow && e.source === "extension" ? sleep(150) : undefined)));
	box.send("1.msg", "from kid: one");
	await sleep(50);
	assert.deepEqual(box.waiting(), ["1.msg"], "taken before the session received it");
	const run = s.session.prompt("user's own");
	await sleep(200);
	slow = false;
	s.replies.shift()!();
	await run;
	await drain(s);
	await s.close();
	assert.deepEqual(mailTexts(s), ["from kid: one"]);
	assert.deepEqual(box.waiting(), []);
});

test("mail stays in its mailbox while agent_settled handlers run, and arrives after them as one message", async () => {
	const box = mailbox("spec12-owner");
	let finish: (() => void) | undefined;
	const s = await session(box.env, (pi) => pi.on("agent_settled", () => (finish ? undefined : new Promise<void>((r) => (finish = r)))));
	const run = s.session.prompt("work");
	await tick();
	s.replies.shift()!();
	await tick();
	box.send("1.msg", "from kid: one");
	await tick();
	box.send("2.msg", "from kid: two");
	await tick();
	assert.deepEqual(box.waiting(), ["1.msg", "2.msg"]);
	finish!();
	await run;
	await drain(s);
	await s.close();
	assert.deepEqual(mailTexts(s), ["from kid: one\n\nfrom kid: two"]);
	assert.deepEqual(box.waiting(), []);
});

test("a session closed before it received the mail leaves it for the next one", async () => {
	const box = mailbox("spec12-owner");
	// Another extension's slow shutdown: the send resolves before pi disposes the session.
	const s = await session(box.env, (pi) => (slowInput(pi), pi.on("session_shutdown", () => sleep(400))));
	box.send("1.msg", "from kid: one");
	await sleep(50);
	await s.close();
	await drain(s); // pi runs the prompt on in the closed session, which answers it
	assert.deepEqual(box.waiting(), ["1.msg"]);
});

test("mail in flight across a reload reaches the same session once", async () => {
	const box = mailbox("spec12-owner");
	const s = await session(box.env, slowInput);
	box.send("1.msg", "from kid: one");
	await sleep(50);
	await s.session.reload();
	await drain(s);
	await s.close();
	assert.deepEqual(mailTexts(s), ["from kid: one"]);
	assert.deepEqual(box.waiting(), []);
});

test("a session closed after a reload, with mail sent before it still in flight, leaves the mail", async () => {
	const box = mailbox("spec12-owner");
	const s = await session(box.env, slowInput);
	box.send("1.msg", "from kid: one");
	await sleep(50);
	await s.session.reload();
	await s.close();
	await drain(s);
	assert.deepEqual(box.waiting(), ["1.msg"]);
});

test("two senders at once while an input handler runs: the second waits, and pi refuses neither", async () => {
	const box = mailbox("spec12-owner");
	const inputs: string[] = [];
	const errors: string[] = [];
	let ctx: any;
	let send!: (text: string) => void;
	const s = await session(box.env, (pi) => {
		pi.on("input", (e: any) => (inputs.push(e.text), sleep(150)));
		const held = idleSender(pi, 10);
		send = (text) => held(ctx, text);
		pi.on("session_start", (_e: unknown, c: unknown) => (ctx = c));
	});
	s.session.extensionRunner.onError((e) => errors.push(e.error));
	box.send("1.msg", "from kid: one");
	await sleep(50);
	send("held");
	await sleep(300);
	await drain(s);
	await s.close();
	assert.deepEqual(errors, []);
	assert.deepEqual(inputs, ["from kid: one", "held"]);
	assert.deepEqual(s.userTexts(), ["from kid: one", "held"]);
});

test("a message another extension sends from inside our run is pi's to handle, not held back as ours", async () => {
	const box = mailbox("spec12-owner");
	let sent = false;
	const s = await session(box.env, (pi) =>
		pi.on("before_agent_start", () => {
			if (sent) return;
			sent = true;
			pi.sendUserMessage("nested", { deliverAs: "followUp" });
		}),
	);
	box.send("1.msg", "from kid: one");
	await drain(s);
	await s.close();
	assert.deepEqual(s.userTexts(), ["from kid: one", "nested"]);
	assert.deepEqual(box.waiting(), []);
});

test("after each refusal the next send waits twice as long, at most 60 s, until one is received", async (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	let refuse = true;
	let prompts = 0;
	const fake = { isIdle: true, pendingMessageCount: 0, prompt: async () => (prompts++, refuse ? Promise.reject(new Error("no API key")) : undefined) };
	const send = trackedSend({
		on() {},
		sendUserMessage: (text: string) => void (AgentSession.prototype as any).sendUserMessage.call(fake, text).catch(() => {}),
	});
	const outcomes: string[] = [];
	const attempt = async () => {
		send("x", undefined, (o) => outcomes.push(o));
		await new Promise((r) => setImmediate(r));
		return outcomes.at(-1);
	};
	assert.equal(await attempt(), "rejected");
	for (const wait of [100, 200, 400, 800, 1600, 3200, 6400, 12_800, 25_600, 51_200, 60_000, 60_000]) {
		t.mock.timers.tick(wait - 1);
		assert.equal(await attempt(), "busy", `before ${wait} ms`);
		t.mock.timers.tick(1);
		assert.equal(await attempt(), "rejected", `after ${wait} ms`);
	}
	assert.equal(prompts, 13);
	refuse = false;
	t.mock.timers.tick(60_000);
	assert.equal(await attempt(), "received");
	refuse = true;
	assert.equal(await attempt(), "rejected");
	t.mock.timers.tick(100);
	assert.equal(await attempt(), "rejected", "the delay starts over");
});

test("mail an input handler rewrites is delivered once", async () => {
	const box = mailbox("spec12-owner");
	const s = await session(box.env, (pi) => pi.on("input", () => ({ action: "transform", text: "rewritten" })));
	box.send("1.msg", "from kid: one");
	await drain(s);
	await s.close();
	assert.deepEqual(s.userTexts(), ["rewritten"]);
	assert.deepEqual(box.waiting(), []);
});

test("a compaction between send and receipt repeats no mail, and its reminder arrives once, after it", async () => {
	const box = mailbox("herr-nilsson-x");
	let compacted = false;
	let s!: Awaited<ReturnType<typeof session>>;
	s = await session(box.env, (pi) =>
		pi.on("before_agent_start", async () => {
			if (compacted) return;
			compacted = true;
			await s.session.extensionRunner.emit({ type: "session_compact" } as never);
			await sleep(100);
		}),
	);
	box.send("1.msg", "from kid: one");
	await drain(s);
	await s.close();
	assert.equal(s.userTexts().length, 2);
	assert.equal(s.userTexts()[0], "from kid: one");
	assert.match(s.userTexts()[1], /^Compacted: re-read /);
});

test("a refused compaction reminder is sent again", async () => {
	const box = mailbox("herr-nilsson-x");
	let slow = true;
	const s = await session(box.env, (pi) => pi.on("input", (e: any) => (slow && e.source === "extension" ? sleep(150) : undefined)));
	await s.session.extensionRunner.emit({ type: "session_compact" } as never);
	await sleep(50);
	const run = s.session.prompt("user's own");
	await sleep(200);
	slow = false;
	s.replies.shift()!();
	await run;
	await drain(s);
	await s.close();
	assert.equal(s.userTexts().filter((t) => t.startsWith("Compacted:")).length, 1);
});
