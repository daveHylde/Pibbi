/** nilsson-inbox in a real pi session with a stubbed model: mail never lands in the input field (#461). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, InteractiveMode, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { tmpDir } from "./sandbox.ts";
import inbox, { mailRoot } from "../extensions/nilsson-inbox.ts";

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
	return { env, send, waiting: () => fs.readdirSync(path.join(box, "new")) };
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
