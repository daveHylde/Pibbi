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
async function session(env: NodeJS.ProcessEnv) {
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
	const settingsManager = SettingsManager.inMemory();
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
			},
		],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir), noTools: "all" });
	await session.bindExtensions({ uiContext: {} as never, mode: "tui" });
	await session.setModel(session.modelRuntime.getModel("stub", "stub")!);
	const userTexts = () =>
		session.messages.flatMap((m: any) => (m.role === "user" ? [typeof m.content === "string" ? m.content : m.content.map((c: any) => c.text).join("")] : []));
	return { session, replies, userTexts };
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

for (const [how, options] of [["an interrupt", { abort: true }], ["the dequeue key", undefined]] as const) {
	test(`mail arriving mid-run stays in its mailbox: ${how} puts none in the input field, and it arrives once`, async () => {
		const root = mailRoot({ XDG_STATE_HOME: tmpDir("inbox-state-") });
		const box = path.join(root, "spec12-owner");
		for (const d of ["tmp", "new", "cur"]) fs.mkdirSync(path.join(box, d), { recursive: true });
		fs.writeFileSync(path.join(box, "pane"), "w1:p1\n");
		const s = await session({ XDG_STATE_HOME: path.dirname(path.dirname(root)), HERDR_PANE_ID: "w1:p1" });
		const run = s.session.prompt("work");
		await tick();
		fs.writeFileSync(path.join(box, "new", "1.msg"), "from kid: one");
		fs.writeFileSync(path.join(box, "new", "2.msg"), "from kid: two");
		await tick();
		assert.equal(restore(s.session, options), "", "mail in the input field");
		assert.deepEqual(fs.readdirSync(path.join(box, "new")), ["1.msg", "2.msg"]);
		if (!options) s.replies.shift()!(); // the interrupt ends the run by itself
		await run;
		await tick();
		s.replies.shift()?.();
		await tick();
		s.session.dispose();
		assert.deepEqual(s.userTexts().filter((t) => t.includes("from kid")), ["from kid: one\n\nfrom kid: two"]);
	});
}
