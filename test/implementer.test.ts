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

/** The Agent call as it runs after the extension saw it. */
function dispatch(profile: string | undefined, input: Record<string, unknown>, toolName = "Agent"): Record<string, unknown> {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	profilesExtension({
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler),
		getSettings: () => ({ pibbi: { profile, profiles: PROFILES } }),
	} as never);
	const call = { ...input };
	handlers.get("tool_call")?.({ toolName, input: call }, {});
	return call;
}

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

test("Implementer is a full agent that pins no model or thinking of its own", () => {
	const front = readFileSync(join(ROOT, "agents/Implementer.md"), "utf8").split("---")[1];
	expect(front).toMatch(/^name: Implementer$/m);
	expect(front).toMatch(/^prompt_mode: append$/m);
	expect(front).not.toMatch(/^(model|thinking|tools):/m);
});

test("the core rules send a ticket and its fixes to Implementer, without a model", () => {
	const body = (id: string) => CORE_RULES.find((rule) => rule.id === id)!.body as string;
	expect(body("subagent-dispatch")).toContain("A ticket's implementation and its fixes → `Implementer`, no `model`");
	expect(body("main-thread-writes")).toContain("`/implement-spec` tickets go to `Implementer`");
});

test("every prompt and skill that dispatches a ticket's implementer names the type", () => {
	const dirs = ["prompts", ...["engineering", "pibbi", "productivity", "misc"].map((suite) => `skills/${suite}`)];
	const files = dirs.flatMap((dir) =>
		(readdirSync(join(ROOT, dir), { recursive: true }) as string[])
			// READMEs and ask-matt describe the skills; they dispatch nothing.
			.filter((file) => file.endsWith(".md") && !file.endsWith("README.md") && !file.startsWith("ask-matt/"))
			.map((file) => join(dir, file)),
	);
	const dispatching = files.filter((file) =>
		/implementer (sub-?agent|prompt)|ticket subagent|fresh implementer/i.test(readFileSync(join(ROOT, file), "utf8")),
	);
	for (const known of ["prompts/implement.md", "prompts/implement-spec.md", "skills/engineering/implement-spec/SKILL.md"])
		expect(dispatching).toContain(known);
	expect(dispatching.filter((file) => !readFileSync(join(ROOT, file), "utf8").includes("`Implementer`"))).toEqual([]);
});

// --- a real pi, a fake provider ------------------------------------------

/** Run one `pi -p` whose main model dispatches an Implementer without `model`; return the models each side asked for. */
async function realDispatch(tiers: Record<string, unknown>): Promise<{ main: string; child: string }> {
	const seen = { main: "", child: "" };
	const server = createServer((req, res) => {
		let raw = "";
		req.on("data", (chunk) => (raw += chunk));
		req.on("end", () => {
			const body = JSON.parse(raw);
			const child = raw.includes('<active_agent name=\\"Implementer\\"');
			seen[child ? "child" : "main"] ||= body.model;
			const call = !child && !body.messages.some((message: { role: string }) => message.role === "tool");
			const delta = call
				? {
						tool_calls: [
							{
								index: 0,
								id: "call_1",
								type: "function",
								function: { name: "Agent", arguments: JSON.stringify({ ...ticket, run_in_background: false }) },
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
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ packages: [ROOT], pibbi: { profile: "t", profiles: { t: { provider: "fake", model: "main", tiers } } } }),
	);
	let output = "";
	const pi = spawn(join(ROOT, "node_modules/.bin/pi"), ["-p", "--no-session", "--approve", "go"], {
		cwd: tmpDir("cwd-"),
		stdio: ["ignore", "pipe", "pipe"],
		// SLIM_SYNC_RUN: no slim drift run may start from a test.
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: agentDir,
			PI_SKIP_VERSION_CHECK: "1",
			SLIM_SYNC_RUN: "1",
			SLIM_BASELINE: join(agentDir, "baseline.json"),
		},
		timeout: 90_000,
		killSignal: "SIGKILL",
	});
	pi.stdout.on("data", (data) => (output += data));
	pi.stderr.on("data", (data) => (output += data));
	await new Promise((resolve) => pi.on("close", resolve));
	server.closeAllConnections();
	server.close();
	if (!seen.child) throw new Error(`no subagent request:\n${output}`);
	return seen;
}

test("in a real pi, an Implementer dispatched from the session's model runs on the standard tier", async () => {
	expect(await realDispatch({ standard: { model: "mid" } })).toEqual({ main: "main", child: "mid" });
});

test("in a real pi, without a standard tier the Implementer runs on the session's model", async () => {
	expect(await realDispatch({})).toEqual({ main: "main", child: "main" });
});
