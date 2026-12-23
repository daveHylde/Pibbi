/**
 * A ticket's implementer and its fix rounds are dispatched as `Implementer`, and code (not a rule in text) puts them
 * on the active profile's standard tier (#460).
 */
import { tmpDir } from "./sandbox.ts";
import { expect } from "./expect.ts";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, test } from "node:test";
import { CORE_RULES } from "../extensions/core-rules.ts";
import { setSwitchedProfile } from "../extensions/profile-config.ts";
import profilesExtension from "../extensions/profiles.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

beforeEach(() => setSwitchedProfile(undefined));

const PROFILES = {
	tiered: { provider: "relay", model: "big", thinkingLevel: "high", tiers: { standard: { model: "mid", thinkingLevel: "medium" } } },
	other: { provider: "openrouter", model: "vendor/big", tiers: { standard: { model: "vendor/mid" } } },
	plain: { provider: "relay", model: "big", tiers: { cheap: { model: "small" } } },
};

const AVAILABLE = [
	{ provider: "relay", id: "mid" },
	{ provider: "openrouter", id: "vendor/mid" },
	// Near misses a fuzzy lookup would take for a missing tier model.
	{ provider: "openrouter", id: "mid" },
	{ provider: "relay", id: "mid-2" },
];

/** The extension's `tool_call` answer for one call, and the call as it then runs. */
function toolCall(profile: string | undefined, input: Record<string, unknown>, toolName = "Agent", available = AVAILABLE) {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	profilesExtension({
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler),
		getSettings: () => ({ pibbi: { profile, profiles: PROFILES } }),
	} as never);
	const call = { ...input };
	const result = handlers.get("tool_call")?.({ toolName, input: call }, { modelRegistry: { getAvailable: () => available } });
	return { call, result: result as { block?: boolean; reason?: string } | undefined };
}

const dispatch = (profile: string | undefined, input: Record<string, unknown>, toolName?: string) => toolCall(profile, input, toolName).call;

const ticket = { subagent_type: "Implementer", prompt: "ticket", description: "ticket" };

test("an Implementer dispatch without a model gets the profile's standard tier, model and thinking", () => {
	expect(dispatch("tiered", ticket)).toEqual({ ...ticket, model: "relay/mid", thinking: "medium" });
	// pi-subagents resolves type names case-insensitively.
	expect(dispatch("tiered", { ...ticket, subagent_type: "implementer" }).model).toBe("relay/mid");
	// A tier without a thinking level of its own, under a profile without one, pins none.
	expect(dispatch("other", ticket)).toEqual({ ...ticket, model: "openrouter/vendor/mid" });
	expect(dispatch("tiered", { ...ticket, thinking: "low" })).toEqual({ ...ticket, model: "relay/mid", thinking: "low" });
});

test("a profile switch during a session moves the next dispatch, fix rounds included", () => {
	expect(dispatch("tiered", ticket).model).toBe("relay/mid");
	setSwitchedProfile("other");
	expect(dispatch("tiered", ticket).model).toBe("openrouter/vendor/mid");
	setSwitchedProfile("plain");
	expect(dispatch("tiered", ticket)).toEqual(ticket);
});

test("without a standard tier the dispatch is left alone, so the implementer follows the session", () => {
	for (const profile of ["plain", "openai", "opencode-go", "unknown", undefined])
		expect(dispatch(profile, ticket)).toEqual(ticket);
});

test("an explicit model is deliberate and stays; a resumed agent keeps the model it ran with", () => {
	const explicit = { ...ticket, model: "relay/big" };
	expect(dispatch("tiered", explicit)).toEqual(explicit);
	const resumed = { ...ticket, resume: "agent-1" };
	expect(dispatch("tiered", resumed)).toEqual(resumed);
});

test("reviewers, Diagnoser and general-purpose work (hard bugs) do not move to the standard tier", () => {
	for (const type of ["CombinedReviewer", "StandardsReviewer", "SpecReviewer", "Diagnoser", "general-purpose", "Explore", "Plan"]) {
		const call = { ...ticket, subagent_type: type };
		expect(dispatch("tiered", call)).toEqual(call);
	}
	expect(dispatch("tiered", ticket, "SubagentWorkflow")).toEqual(ticket);
});

test("a standard tier whose exact model is not available stops the dispatch, it never takes another one", () => {
	const near = AVAILABLE.filter((model) => !(model.provider === "relay" && model.id === "mid"));
	const { call, result } = toolCall("tiered", ticket, "Agent", near);
	expect(call).toEqual(ticket);
	expect(result?.block).toBe(true);
	for (const part of ["tiered", "standard tier", "relay/mid"]) expect(result?.reason ?? "").toContain(part);
	// Nothing to check when the profile picks no model.
	expect(toolCall("plain", ticket, "Agent", []).result).toBe(undefined);
	expect(toolCall("tiered", { ...ticket, model: "relay/big" }, "Agent", []).result).toBe(undefined);
});

test("Implementer is a full agent that pins no model or thinking of its own", () => {
	const front = readFileSync(join(ROOT, "agents/Implementer.md"), "utf8").split("---")[1];
	expect(front).toMatch(/^name: Implementer$/m);
	expect(front).toMatch(/^prompt_mode: append$/m);
	expect(front).not.toMatch(/^(model|thinking|tools):/m);
});

test("the core rules send a ticket and its fixes to Implementer, without a model", () => {
	const body = (id: string) => CORE_RULES.find((rule) => rule.id === id)!.body as string;
	expect(body("subagent-dispatch")).toContain("standard for tickets and fixes (`Implementer`, no `model`)");
	expect(body("main-thread-writes")).toContain("tickets go to `Implementer`");
});

/** Sentences that mention an implementer and dispatch nothing, or are covered by the type named in the same file. */
const UNNAMED: Record<string, RegExp[]> = {
	"prompts/implement-spec.md": [/^- \*\*Red check, committed\.\*\* Every implementer prompt/, /^Ticket subagents bring their questions back/, /^You are one session in one tab/, /^Mail a ticket subagent only/],
	"skills/pibbi/herr-nilsson/SKILL.md": [/^David → herr-nilsson → implementation session/],
	"prompts/spec-n-ticket.md": [/the implementer picks the lowest layer/],
	"skills/engineering/code-review/SKILL.md": [/a subclass or implementer that ignores/],
	// His text, unpatched: its one added sentence names the type for all of these.
	"skills/engineering/implement-spec/SKILL.md": [
		/^\*\*Implementer subagents\*\* should be run in the background/,
		/^This lets \*\*implementer subagents\*\* focus/,
		/^Use a fresh \*\*implementer subagent\*\* for each ticket/,
		/^Each implementer subagent:/,
		/^Once an \*\*implementer subagent\*\* completes/,
		/kick off more \*\*implementer subagents\*\*/,
		/in a single fresh \*\*implementer subagent\*\*/,
		/^Clean up all \*\*implementer subagent\*\* worktrees/,
	],
	// Drafts about other harnesses' runners; no Pi subagent is dispatched.
	"skills/in-progress/loop-me/SKILL.md": [/an implementer agent could build it/],
	"skills/in-progress/software-factory/EXAMPLE-TASKS.md": [/implementer/i],
	"skills/in-progress/software-factory/RUNNERS.md": [/a microVM for implementer runs/],
};

test("every prompt and skill that dispatches a ticket's implementer names the type, at each dispatch", () => {
	const dirs = ["prompts", ...["engineering", "pibbi", "productivity", "misc", "in-progress"].map((suite) => `skills/${suite}`)];
	const files = dirs.flatMap((dir) =>
		(readdirSync(join(ROOT, dir), { recursive: true }) as string[])
			// READMEs and ask-matt describe the skills; they dispatch nothing.
			.filter((file) => file.endsWith(".md") && !file.endsWith("README.md") && !file.startsWith("ask-matt/"))
			.map((file) => join(dir, file)),
	);
	const mentions = files.flatMap((file) =>
		readFileSync(join(ROOT, file), "utf8")
			.split(/\n|(?<=[.!?:]) (?=[A-Z*])/)
			.filter((sentence) => /implementer|ticket sub-?agent/i.test(sentence))
			.map((sentence) => ({ file, sentence })),
	);
	for (const known of ["prompts/implement.md", "prompts/implement-spec.md", "skills/engineering/implement-spec/SKILL.md"])
		expect(mentions.some((mention) => mention.file === known && mention.sentence.includes("`Implementer`"))).toBe(true);
	const unnamed = mentions.filter(({ file, sentence }) => !sentence.includes("`Implementer`") && !UNNAMED[file]?.some((covered) => covered.test(sentence)));
	expect(unnamed).toEqual([]);
});

// --- a real pi, a fake provider ------------------------------------------

const AGENT_CALL = [["Agent", { ...ticket, run_in_background: false }]] as const;
const workflowCall = (options = "") =>
	[
		["enable_tools", { group: "workflow" }],
		[
			"SubagentWorkflow",
			{ script: `export const meta = { name: "t", description: "t" };\nconst out = await agent("ticket", { agentType: "Implementer", label: "t"${options} });\nreturn { out, error: agentError("t") };` },
		],
	] as const;
const WORKFLOW_CALL = workflowCall();

// One for every run: jiti caches what it compiles here, and a cold run compiles Pibbi for some 10 s.
const SHARED_TMP = tmpDir("tmp-");

/**
 * Run one `pi -p` whose main model makes `calls`, a ticket dispatch without `model`; return the models each side asked
 * for and everything the main session was told.
 */
async function realDispatch(tiers: Record<string, unknown>, calls: readonly (readonly [string, unknown])[] = AGENT_CALL, extraEnv: NodeJS.ProcessEnv = {}) {
	const seen = { main: "", child: "", told: "" };
	const server = createServer((req, res) => {
		let raw = "";
		req.on("data", (chunk) => (raw += chunk));
		req.on("end", () => {
			const body = JSON.parse(raw);
			const child = raw.includes('<active_agent name=\\"Implementer\\"');
			seen[child ? "child" : "main"] ||= body.model;
			if (!child) seen.told = JSON.stringify(body.messages);
			const done = body.messages.filter((message: { role: string }) => message.role === "tool").length;
			const call = child ? undefined : calls[done];
			const delta = call
				? {
						tool_calls: [
							{
								index: 0,
								id: `call_${done + 1}`,
								type: "function",
								function: { name: call[0], arguments: JSON.stringify(call[1]) },
							},
						],
					}
				: { content: "done" };
			res.writeHead(200, { "content-type": "text/event-stream" });
			for (const choice of [
				{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null },
				{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" },
			])
				res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", model: body.model, choices: [choice] })}\n\n`);
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const agentDir = tmpDir("agent-");
	const model = (id: string) => ({ id, reasoning: true, contextWindow: 128_000, maxTokens: 1024 });
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
					api: "openai-completions",
					apiKey: "none",
					models: [model("main"), model("mid")],
				},
			},
		}),
	);
	// pi-chrome would join the machine's Chrome bridge, and each pi waits 2 s for a Chrome to answer as it exits.
	const packages = [{ source: ROOT, extensions: ["!**/pi-chrome/**"] }];
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ packages, pibbi: { profile: "t", profiles: { t: { provider: "fake", model: "main", tiers } } } }),
	);
	// Else Pibbi's MCP server is fetched from npm into each run's empty HOME, and pi waits for it before it exits.
	writeFileSync(join(agentDir, "mcp-adapter.json"), JSON.stringify({ mcpServers: { context7: { disabled: true } } }));
	let output = "";
	const pi = spawn(join(ROOT, "node_modules/.bin/pi"), ["-p", "--no-session", "--approve", "go"], {
		cwd: tmpDir("cwd-"),
		stdio: ["ignore", "pipe", "pipe"],
		// SLIM_SYNC_RUN: no slim drift run may start from a test.
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: agentDir,
			// jiti's cache and pi-subagents' run folder go here.
			TMPDIR: SHARED_TMP,
			PI_SKIP_VERSION_CHECK: "1",
			SLIM_SYNC_RUN: "1",
			SLIM_BASELINE: join(agentDir, "baseline.json"),
			...extraEnv,
			// pi compiles the extensions itself: its offsets, merged into the suite's coverage, mark tested lines unreached.
			NODE_V8_COVERAGE: undefined,
		},
		timeout: 90_000,
		killSignal: "SIGKILL",
	});
	pi.stdout.on("data", (data) => (output += data));
	pi.stderr.on("data", (data) => (output += data));
	await new Promise((resolve) => pi.on("close", resolve));
	server.closeAllConnections();
	server.close();
	if (!seen.main) throw new Error(`no request:\n${output}`);
	return seen;
}

const models = ({ main, child }: { main: string; child: string }) => ({ main, child });

for (const [route, calls] of [["the Agent tool", AGENT_CALL], ["a SubagentWorkflow script", WORKFLOW_CALL]] as const) {
	test(`in a real pi, an Implementer from ${route} runs on the standard tier`, async () => {
		expect(models(await realDispatch({ standard: { model: "mid" } }, calls))).toEqual({ main: "main", child: "mid" });
	});

	test(`in a real pi, without a standard tier an Implementer from ${route} runs on the session's model`, async () => {
		expect(models(await realDispatch({}, calls))).toEqual({ main: "main", child: "main" });
	});

	test(`in a real pi, ${route} starts no Implementer on a model the tier does not name`, async () => {
		const seen = await realDispatch({ standard: { model: "mi" } }, calls);
		expect(seen.child).toBe("");
		expect(seen.told).toContain("standard tier");
		expect(seen.told).toContain("fake/mi");
	});
}

test("in a real pi, a script's explicit model is kept, also when it is the session's own", async () => {
	const seen = await realDispatch({ standard: { model: "mid" } }, workflowCall(', model: "fake/main"'));
	expect(models(seen)).toEqual({ main: "main", child: "main" });
});

test("in a real pi, on a machine with one agent slot a workflow's child gets it and the session is told the result", async () => {
	const dir = tmpDir("one-slot-");
	const machine = join(dir, "machine.json");
	writeFileSync(machine, JSON.stringify({ spec: 1, agent: 1, heavy: 1, unfinishedSpecs: 1 }));
	const env = { SLOTS_MACHINE_FILE: machine, SLOTS_HEAVY_DIR: dir, XDG_STATE_HOME: join(dir, "state") };
	const seen = await realDispatch({ standard: { model: "mid" } }, WORKFLOW_CALL, env);
	expect(seen.child).toBe("mid");
	expect(seen.told).toContain('Workflow \\"t\\" completed');
});
