import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import contextNudge from "../extensions/context-nudge.ts";
import { compactionPoint, piCompactionPoint, reportedTokens, summaryTooLarge } from "../extensions/context-nudge-lib.ts";
import { tmpDir } from "./sandbox.ts";

/** Loads the extension against a stub pi; `settle` runs agent_settled at `tokens` and reports whether it compacted. */
async function harness() {
	// Settings come from the real agent dir at load; point it at an empty one so a host that pins
	// a compaction reserve (which makes the extension defer to pi) cannot leak into the test.
	const agentDir = tmpDir("pibbi-nudge-");
	await fs.writeFile(path.join(agentDir, "settings.json"), "{}");
	const handlers = new Map<string, (e: any, ctx: any) => unknown>();
	const commands = new Map<string, (args: string, ctx: any) => Promise<void>>();
	const steered: { message: any; options: any }[] = [];
	const prompts: string[] = [];
	const pi: any = {
		on: (name: string, fn: any) => handlers.set(name, fn),
		registerCommand: (name: string, command: any) => commands.set(name, command.handler),
		sendMessage: (message: any, options: any) => steered.push({ message, options }),
		sendUserMessage: (text: string) => prompts.push(text),
	};
	const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		contextNudge(pi);
	} finally {
		process.env.PI_CODING_AGENT_DIR = prevAgentDir;
	}
	let compacted = false;
	let idle = true;
	let pending = false;
	let failure: Error | undefined;
	const context = (tokens: number, hasUI = true, stopReason = "stop"): any => {
		return {
			hasUI,
			model: { provider: "anthropic", id: "model-x", contextWindow: 1_000_000 },
			getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
			sessionManager: {
				getBranch: () => [{ type: "message", message: { role: "assistant", stopReason, usage: { totalTokens: tokens } } }],
			},
			ui: { setStatus: () => {}, notify: () => {}, theme: { fg: (_c: string, t: string) => t } },
			isIdle: () => idle,
			hasPendingMessages: () => pending,
			compact: (options: any) => {
				compacted = true;
				if (failure) options.onError(failure);
				else options.onComplete();
			},
		};
	};
	const settle = async (tokens: number) => {
		compacted = false;
		handlers.get("agent_settled")!({ aborted: false }, context(tokens));
		await new Promise((r) => setTimeout(r, 0));
		return compacted;
	};
	const compact = (chars: number, reason = "manual", { willRetry = false, hasUI = true } = {}) =>
		handlers.get("session_compact")!({ reason, willRetry, compactionEntry: { summary: "x".repeat(chars) } }, context(0, hasUI));
	return {
		settle,
		compact,
		steered,
		prompts,
		busy: (isBusy: boolean, hasPending = false) => {
			idle = !isBusy;
			pending = hasPending;
		},
		turnEnd: (tokens: number, stopReason?: string) => handlers.get("turn_end")!({}, context(tokens, true, stopReason)),
		failWith: (error?: Error) => (failure = error),
		sessionStart: () => handlers.get("session_start")!({}, context(0)),
		marathon: () => commands.get("marathon")!("", context(0)),
	};
}

const until = async (done: () => boolean) => {
	for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
	assert.ok(done());
};

test("a summary is too large above 65,000 chars, not at it", () => {
	assert.equal(summaryTooLarge("x".repeat(65_000)), false);
	assert.equal(summaryTooLarge("x".repeat(65_001)), true);
});

test("a manual compaction with too large a summary prompts a handoff once the session is idle, after queued prompts", async () => {
	const h = await harness();
	h.busy(true); // session_compact fires while Pi still counts as compacting
	h.compact(65_000);
	h.compact(70_000);
	assert.deepEqual(h.prompts, []);
	h.busy(false, true);
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual(h.prompts, []);
	h.busy(false);
	await until(() => h.prompts.length > 0);
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(h.prompts.length, 1);
	assert.match(h.prompts[0], /70,000/);
	assert.match(h.prompts[0], /auto-handoff/);
	assert.deepEqual(h.steered, []);
});

test("an automatic compaction steers the handoff into the run, once per compaction", async () => {
	const h = await harness();
	h.busy(true);
	h.compact(65_000, "threshold");
	assert.equal(h.steered.length, 0);
	h.compact(70_000, "threshold");
	assert.equal(h.steered.length, 1);
	h.compact(80_000, "overflow", { willRetry: true });
	assert.equal(h.steered.length, 2);
	assert.deepEqual(h.steered[1].options, { triggerTurn: true, deliverAs: "steer" });
	assert.match(h.steered[1].message.content, /80,000/);
	assert.deepEqual(h.prompts, []);
});

test("no handoff on marathon or in a headless session", async () => {
	const h = await harness();
	h.compact(70_000, "threshold", { hasUI: false });
	h.compact(70_000, "manual", { hasUI: false });
	await h.marathon();
	h.compact(70_000, "overflow");
	h.compact(70_000);
	assert.deepEqual(h.steered, []);
	assert.deepEqual(h.prompts, []);
	await h.marathon();
	h.compact(70_000);
	assert.equal(h.prompts.length, 1);
});

test("turning marathon on drops a handoff prompt still waiting for the session to be idle", async () => {
	const h = await harness();
	h.busy(true);
	h.compact(70_000);
	await h.marathon();
	h.busy(false);
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual(h.prompts, []);
	await h.marathon();
	h.compact(80_000);
	await until(() => h.prompts.length > 0);
	assert.equal(h.prompts.length, 1);
	assert.match(h.prompts[0], /80,000/);
});

test("an agent that stays after a handoff prompt is not compacted again until the context grows 25k", async () => {
	const h = await harness();
	h.compact(220_000);
	h.turnEnd(0, "aborted"); // reports no size, so the next turn's counts
	h.turnEnd(162_000);
	h.turnEnd(165_000);
	assert.equal(await h.settle(165_000), false);
	assert.equal(await h.settle(186_999), false);
	assert.equal(await h.settle(187_000), true);
	h.compact(70_000);
	h.turnEnd(95_000);
	assert.equal(await h.settle(150_000), true);
});

test("a failed compaction is not retried until the context grows 25k, a cancelled one is; a new session starts afresh", async () => {
	const h = await harness();
	h.failWith(new Error("Compaction cancelled"));
	assert.equal(await h.settle(150_000), true);
	h.failWith(new Error("provider down"));
	assert.equal(await h.settle(150_000), true);
	h.failWith();
	assert.equal(await h.settle(174_999), false);
	h.sessionStart();
	assert.equal(await h.settle(150_000), true);
	h.failWith(new Error("provider down"));
	assert.equal(await h.settle(150_000), true);
	assert.equal(await h.settle(175_000), true);
});

test("a handoff prompt from the previous session does not hold back compaction in a new one", async () => {
	const h = await harness();
	h.compact(70_000);
	h.sessionStart();
	h.turnEnd(150_000);
	assert.equal(await h.settle(150_000), true);
});

test("compacts at 150k on a 1M window", async () => {
	const { settle } = await harness();
	assert.equal(await settle(149_999), false);
	assert.equal(await settle(150_000), true);
});

test("footer turns yellow at 100k and red at 125k; context size alone never tells the agent to hand off", () => {
	const handlers = new Map<string, (e: any, ctx: any) => unknown>();
	const sent: unknown[] = [];
	const notes: unknown[] = [];
	let status: string | undefined;
	contextNudge({
		on: (name: string, fn: any) => handlers.set(name, fn),
		registerCommand: () => {},
		sendMessage: (m: unknown) => sent.push(m),
	} as any);
	const footer = (tokens: number) => {
		handlers.get("turn_end")!({}, {
			hasUI: true,
			model: { provider: "anthropic", id: "model-x", contextWindow: 1_000_000 },
			getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
			sessionManager: { getBranch: () => [] },
			ui: {
				setStatus: (_k: string, v?: string) => (status = v),
				notify: (m: unknown) => notes.push(m),
				theme: { fg: (c: string, t: string) => `${c}:${t}` },
			},
		});
		return status;
	};
	assert.equal(footer(99_999), "dim:~100k/150k");
	assert.equal(footer(100_000), "warning:~100k/150k");
	assert.equal(footer(124_999), "warning:~125k/150k");
	assert.equal(footer(125_000), "error:~125k/150k");
	assert.equal(footer(400_000), "error:~400k/150k");
	assert.deepEqual(sent, []);
	assert.deepEqual(notes, []);
});

test("piCompactionPoint is window minus the model's reserve, then the default reserve, then pi's 16384", () => {
	const settings = {
		compaction: { reserveTokens: 150_000, modelOverrides: { "anthropic/big-model": { reserveTokens: 600_000 } } },
	};
	assert.equal(piCompactionPoint(settings, "anthropic/big-model", 1_000_000), 400_000);
	assert.equal(piCompactionPoint(settings, "openai/gpt-x", 400_000), 250_000);
	assert.equal(piCompactionPoint({}, "openai/gpt-x", 200_000), 183_616);
	assert.equal(piCompactionPoint({ compaction: { modelOverrides: { "a/b": {} } } }, "a/b", 200_000), 183_616);
});

test("compactionPoint is 150k, or pi's point when lower", () => {
	assert.equal(compactionPoint({}, "a/b", 1_000_000), 150_000);
	assert.equal(compactionPoint({}, "a/b", 160_000), 143_616);
	assert.equal(compactionPoint({ compaction: { reserveTokens: 900_000 } }, "a/b", 1_000_000), 100_000);
});

test("reportedTokens takes the newest valid provider usage, stopping at compaction", () => {
	const msg = (usage: object, stopReason = "toolUse") => ({ type: "message", message: { role: "assistant", stopReason, usage } });
	const user = { type: "message", message: { role: "user" } };
	assert.equal(reportedTokens([]), undefined);
	assert.equal(reportedTokens([msg({ input: 2, cacheRead: 76_451, cacheWrite: 706, output: 419 }), user]), 77_578);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), msg({ totalTokens: 99 }, "aborted")]), 10);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), { type: "compaction" }, user]), undefined);
	assert.equal(reportedTokens([msg({ totalTokens: 10 }), { type: "context_edit" }]), undefined);
});
