import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import contextNudge from "../extensions/context-nudge.ts";
import { compactionPoint, piCompactionPoint, reportedTokens } from "../extensions/context-nudge-lib.ts";

/** Loads the extension against a stub pi; `settle` runs agent_settled at `tokens` and reports whether it compacted. */
async function harness() {
	// Settings come from the real agent dir at load; point it at an empty one so a host that pins
	// a compaction reserve (which makes the extension defer to pi) cannot leak into the test.
	const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-nudge-"));
	await fs.writeFile(path.join(agentDir, "settings.json"), "{}");
	const handlers = new Map<string, (e: any, ctx: any) => unknown>();
	const pi: any = {
		on: (name: string, fn: any) => handlers.set(name, fn),
		registerCommand: () => {},
		sendMessage: () => {},
	};
	const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		contextNudge(pi);
	} finally {
		process.env.PI_CODING_AGENT_DIR = prevAgentDir;
	}
	const settle = async (tokens: number) => {
		let compacted = false;
		const ctx: any = {
			hasUI: true,
			model: { provider: "anthropic", id: "model-x", contextWindow: 1_000_000 },
			getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
			sessionManager: { getBranch: () => [] },
			ui: { setStatus: () => {}, notify: () => {}, theme: { fg: (_c: string, t: string) => t } },
			isIdle: () => true,
			hasPendingMessages: () => false,
			compact: () => {
				compacted = true;
			},
		};
		handlers.get("agent_settled")!({ aborted: false }, ctx);
		await new Promise((r) => setTimeout(r, 0));
		return compacted;
	};
	return { settle };
}

test("compacts at 150k on a 1M window", async () => {
	const { settle } = await harness();
	assert.equal(await settle(149_999), false);
	assert.equal(await settle(150_000), true);
});

test("footer turns yellow at 100k and red at 125k; the agent is never told to hand off", () => {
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
