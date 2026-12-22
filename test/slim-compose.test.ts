/**
 * slim loaded as Pi loads it, after tool-rows: it trims the composed tools (the rows tool-rows
 * re-registers with a required `reasoning` argument), not the built-in ones, and takes its personal
 * lists (description and guideline overrides, extra lazy groups, hidden skills) from the host config.
 */
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";

const dir = tmpDir("slim-compose-");
process.env.PI_CODING_AGENT_DIR = dir;
process.env.SLIM_SYNC_RUN = "1"; // its fake baseline looks like drift: never start a real slim-sync from here
process.env.SLIM_BASELINE = join(dir, "slim-baseline.json");
process.env.PI_PIBBI_HOST = join(dir, "pibbi-host.json");
writeFileSync(
	process.env.PI_PIBBI_HOST,
	JSON.stringify({
		descriptions: { own_tool: "Short own tool." },
		guidelines: { own_tool: ["One own rule."] },
		toolGroups: { extra: { tools: ["x_*"], about: "x things" } },
		hiddenSkillsOutside: [{ paths: ["/desk"], skills: ["desk*"] }],
	}),
);
const { default: slim } = await import("../extensions/slim.ts");

/** What tool-rows hands Pi for `bash`: the built-in schema plus the injected `reasoning` contract. */
const REASONING = `Short phrase stating the GOAL behind this call — the why-in-context, not the what. ${"Do NOT restate the file, path, or command. ".repeat(4)}`;
const LONG = `Bash command to execute. ${"It runs in the working directory with a shell and returns its output. ".repeat(4)}`;
const bashSchema = () => ({
	type: "object",
	properties: { reasoning: { type: "string", description: REASONING }, command: { type: "string", description: LONG } },
	required: ["reasoning", "command"],
});

function load() {
	const handlers: Record<string, Function[]> = {};
	const tools: any[] = [];
	let active = ["bash", "own_tool", "mcp"];
	const pi = {
		on: (event: string, fn: Function) => (handlers[event] ??= []).push(fn),
		registerTool: (tool: any) => tools.push(tool),
		registerCommand: () => {},
		getAllTools: () => [
			{ name: "bash", description: "tool-rows bash" },
			{ name: "own_tool", description: "A long upstream description." },
			{ name: "x_one", description: "x" },
			{ name: "mcp", description: "MCP gateway — install.\n\nServers: alpha, beta\n\nUsage:\n" },
		],
		getActiveTools: () => active,
		setActiveTools: (next: string[]) => (active = next),
	};
	slim(pi as any);
	const fire = (event: string, ...args: unknown[]) => handlers[event]?.map((fn) => fn(...args));
	return { fire, tools, active: () => active };
}

const ctx = (cwd: string) => ({ cwd, ui: { notify: () => {} }, sessionManager: { getBranch: () => [] } });

test("slim trims tool-rows' composed bash but keeps its reasoning contract whole", () => {
	const { fire } = load();
	const payload = { tools: [{ name: "bash", input_schema: bashSchema() }] };
	fire("before_provider_request", { payload }, ctx("/w"));
	const props = payload.tools[0].input_schema.properties;
	expect(props.reasoning.description).toBe(REASONING);
	expect(props.command.description.length).toBeLessThanOrEqual(161);
	expect(payload.tools[0].input_schema.required).toEqual(["reasoning", "command"]);
});

test("slim drops todo's rarely used parameters and Agent's routing text from the payload", () => {
	const { fire } = load();
	const field = (description: string) => ({ type: "string", description });
	const todo = {
		type: "object",
		properties: {
			action: field("Op."),
			owner: field("Owner."),
			metadata: { type: "object" },
			includeDeleted: { type: "boolean" },
			tasks: {
				type: "array",
				items: {
					type: "object",
					properties: { subject: field("Task subject line."), owner: field("Owner."), metadata: { type: "object" }, blockedBy: field("Cannot name an item in this batch.") },
					required: ["subject"],
				},
			},
		},
		required: ["action"],
	};
	const agent = { type: "object", properties: { subagent_type: field("Available types: a, b."), model: field("Optional model override."), schedule: field("Opt-in only.") } };
	const payload = { tools: [{ name: "todo", input_schema: todo }, { name: "Agent", input_schema: agent }] };
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(Object.keys(todo.properties)).toEqual(["action", "tasks"]);
	const item = todo.properties.tasks.items.properties as Record<string, { description?: string }>;
	expect(Object.keys(item)).toEqual(["subject", "blockedBy"]);
	expect(item.subject.description).toBeUndefined();
	expect(item.blockedBy.description).toBe("Cannot name an item in this batch.");
	expect((agent.properties.subagent_type as { description?: string }).description).toBeUndefined();
	// It agrees with the subagent-dispatch rule: the tier line's model, none for Implementer (#460).
	expect(agent.properties.model.description).toMatch(/tier line.*omit.*Implementer \(code picks it\)\.$/);
	expect(agent.properties.schedule.description).toContain("Dies with this session");
	expect(agent.properties.schedule.description).toContain("6-field cron");
});

test("slim adds no schedule parameter when scheduling is off", () => {
	const { fire } = load();
	const agent = { type: "object", properties: { model: { type: "string", description: "Optional model override." } } };
	fire("before_provider_request", { payload: { tools: [{ name: "Agent", input_schema: agent }] } }, ctx("/w"));
	expect(Object.keys(agent.properties)).toEqual(["model"]);
});

test("slim drops pi's tool list and concise line, and shrinks the docs block to one line", () => {
	const { fire } = load();
	const system = [
		"You are a coding assistant.",
		"",
		"<tools>\n- bash: Execute bash\n\nAdditional tools may be available.\n</tools>",
		"",
		"<rules>\n- Keep it.\n- Be concise in your responses\n- Show file paths clearly when working with files\n</rules>",
		"",
		"<docs>\nPi documentation (read only when...):\n- Main documentation: /opt/pi/README.md\n- Additional docs: /opt/pi/docs\n- Examples: /opt/pi/examples (extensions)\n- More.\n</docs>",
		"",
		"End.",
	].join("\n");
	const payload = { system };
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(payload.system).toBe(
		[
			"You are a coding assistant.",
			"",
			"<rules>\n- Keep it.\n- Show file paths clearly when working with files\n</rules>",
			"",
			"<docs>Pi docs: /opt/pi/{README.md,docs,examples}; read only for harness questions.</docs>",
			"",
			"End.",
		].join("\n"),
	);
});

test("a subagent's prompt loses pi's docs and every memory policy copy", () => {
	const { fire } = load();
	const memory = "<addendum>\n<memory-policy>\nPolicy.\n</memory-policy>\n\n<available-memory-tools>\n- memory_add\n</available-memory-tools>\n</addendum>";
	const system = [
		"Parent prompt.",
		"",
		"<docs>\nPi documentation (read only when...):\n- Main documentation: /opt/pi/README.md\n- More.\n</docs>",
		"",
		memory,
		"",
		'<sub_agent_context>\nBe concise.\n</sub_agent_context>\n\n<active_agent name="general-purpose"/>',
		"",
		memory,
		"",
		"End.",
	].join("\n");
	const payload = { system };
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(payload.system).toBe(
		['Parent prompt.', "", '<sub_agent_context>\nBe concise.\n</sub_agent_context>\n\n<active_agent name="general-purpose"/>', "", "End."].join("\n"),
	);
});

test("main keeps its memory policy when a user message or tool result quotes the subagent marker", () => {
	const { fire } = load();
	const system = "Main prompt.\n\n<addendum>\n<memory-policy>\nPolicy.\n</memory-policy>\n\n<available-memory-tools>\n- memory_add\n</available-memory-tools>\n</addendum>";
	const payload = { system, messages: [{ role: "user", content: 'grep for <active_agent name="general-purpose"/>' }] };
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(payload.system).toContain("<memory-policy>");
});

test("a mid-session system update is slimmed like the prompt, its added tools like the tool list", () => {
	const { fire } = load();
	const text = [
		'Updated system prompt section "tools":\n\n<tools>\n- bash: Execute bash\n</tools>',
		'Updated system prompt section "rules":\n\n<rules>\n- Keep it.\n- Be concise in your responses\n</rules>',
	].join("\n\n");
	const todo = { type: "object", properties: { action: { type: "string" }, owner: { type: "string" } } };
	const payload = {
		messages: [
			{
				role: "system",
				content: [
					{ type: "text", text },
					{ type: "tool_addition", tool: { type: "tool_definition", definition: { name: "todo", input_schema: todo } } },
				],
			},
		],
	};
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(payload.messages[0].content[0].text).toBe('Updated system prompt section "rules":\n\n<rules>\n- Keep it.\n</rules>');
	expect(Object.keys(todo.properties)).toEqual(["action"]);
});

test("duplicate rule bullets give way to the core rules and the memory policy", () => {
	const { fire } = load();
	const names = ["ask_user_question", "memory_add", "memory_search", "Agent"];
	const o = { toolGuidelines: Object.fromEntries(names.map((n) => [n, ["upstream rule"]])) as Record<string, string[]>, selectedTools: [], skills: [] };
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/w"));
	for (const name of names) expect(o.toolGuidelines[name]).toEqual([]);
});

test("slim's bash rules replace the composed ones; the `reasoning` contract lives in the schema only", () => {
	const { fire } = load();
	const o = {
		toolGuidelines: { bash: ["tool-rows: give every call a reasoning."], own_tool: ["long upstream rule"] } as Record<string, string[]>,
		selectedTools: ["bash", "own_tool", "x_one"],
		skills: [{ name: "desk-theme", description: "d" }, { name: "keep", description: "k" }],
	};
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/repos/acme"));
	expect(o.toolGuidelines.bash.join(" ")).not.toMatch(/reasoning/);
	expect(o.toolGuidelines.own_tool).toEqual(["One own rule."]);
	expect(o.selectedTools).toEqual(["bash", "own_tool"]);
	expect(o.skills.map((s) => s.name)).toEqual(["keep"]);

	const desk = { toolGuidelines: {}, selectedTools: [], skills: [{ name: "desk-theme", description: "d" }] };
	fire("before_agent_start", { systemPromptOptions: desk }, ctx("/desk/pi"));
	expect(desk.skills.map((s) => s.name)).toEqual(["desk-theme"]);
});

test("the skill index shows a long description whole", () => {
	const { fire } = load();
	const description =
		"Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or says 'grill me', 'poke holes in this' or 'devil's advocate'.";
	const o = { toolGuidelines: {}, selectedTools: [], skills: [{ name: "grilling", description }] };
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/w"));
	expect(o.skills[0].description).toBe(description);
});

test("host description overrides and the upstream MCP server list reach the loadout", () => {
	const { tools } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	const { descriptions } = enable.prepareLoadout({ declared: [{ name: "own_tool" }, { name: "mcp" }, { name: "bash" }] });
	expect(descriptions.own_tool).toBe("Short own tool.");
	expect(descriptions.mcp).toMatch(/^MCP gateway \(servers: alpha, beta\)\./);
	expect(descriptions.bash).toBeUndefined();
	expect(enable.description).toMatch(/extra — x things/);
});

test("with mcp lazy, enable_tools still names the host's MCP servers", () => {
	const { tools } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	const { descriptions } = enable.prepareLoadout({ declared: [{ name: "enable_tools" }] });
	expect(descriptions.enable_tools).toMatch(/mcp — mcp \(servers: alpha, beta\): /);
});

test("enable_tools describes the shipped lazy groups beside a host's extra group", () => {
	const { tools } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	expect(enable.description).toMatch(/chrome — /);
	expect(enable.description).toMatch(/dbg — /);
	expect(enable.description).not.toMatch(/lsp — /);
	expect(enable.description).toMatch(/extra — x things/);
	expect(enable.parameters.properties.group.anyOf.map((g: { const: string }) => g.const)).toContain("extra");
});

test("slash-only skills are named once after the skill index; hidden ones stay out", () => {
	const { fire } = load();
	const o = {
		toolGuidelines: {},
		selectedTools: [],
		skills: [
			{ name: "keep", description: "k" },
			{ name: "ship", description: "s", disableModelInvocation: true },
			{ name: "grill-me", description: "g", disableModelInvocation: true },
			{ name: "btw", description: "b", disableModelInvocation: true },
		],
	};
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/w"));
	const system = "<available_skills>\n  <skill>keep</skill>\n</available_skills>\nEnd.";
	const payload = { system };
	fire("before_provider_request", { payload }, ctx("/w"));
	const listed = "<available_skills>\n  <skill>keep</skill>\n</available_skills>\nSlash-only skills (the user runs `/name`): ship, grill-me.\nEnd.";
	expect(payload.system).toBe(listed);
	const again = { system: listed };
	fire("before_provider_request", { payload: again }, ctx("/w"));
	expect(again.system).toBe(listed);
});

test("a skill index slim cannot extend warns as drift instead of losing the slash-only line silently", () => {
	const { fire } = load();
	const o = { toolGuidelines: {}, selectedTools: [], skills: [{ name: "ship", description: "s", disableModelInvocation: true }] };
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/w"));
	const warnings: string[] = [];
	const payload = { system: "<available_skills>\n  <skill>keep</skill>\n</available_skills>End." };
	fire("before_provider_request", { payload }, { ...ctx("/w"), ui: { notify: (message: string) => warnings.push(message) } });
	expect(warnings.join("\n")).toMatch(/<available_skills> block/);
});

test("enable_tools declares a host tool group", async () => {
	const { tools, active } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	const result = await enable.execute("id", { group: "extra" }, undefined, undefined, { hasUI: true });
	expect(result.details.names).toEqual(["x_one"]);
	expect(active()).toContain("x_one");
});

test("each fact the rule/description dedupe moved lives once in the composed prompt", async () => {
	const { readFileSync } = await import("node:fs");
	const { CORE_RULES } = await import("../extensions/core-rules.ts");
	const { QuestionParamsSchema } = await import("../vendor/rpiv-ask-user-question/tool/types.ts");
	const { default: verifyGate } = await import("../extensions/verify-gate/index.ts");
	const { fire, tools } = load();
	// The upstream rule bullets slim replaces, as the tools register them.
	const upstreamRule = (file: string, name: string) => {
		const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
		const at = src.indexOf(`name: "${name}"`);
		return [JSON.parse(src.slice(at).match(/promptGuidelines: \[\s*("(?:[^"\\]|\\.)*")/)![1])];
	};
	const toolGuidelines: Record<string, string[]> = {
		lsp_rename: upstreamRule("vendor/pi-lsp/index.ts", "lsp_rename"),
		dbg_start: upstreamRule("vendor/pi-dap/index.ts", "dbg_start"),
		ask_user_question: ["upstream rule"],
		Agent: ["upstream rule"],
		memory_add: ["upstream rule"],
		memory_search: ["upstream rule"],
	};
	fire("before_agent_start", { systemPromptOptions: { toolGuidelines, selectedTools: [], skills: [] } }, ctx("/w"));
	const named = ["ask_user_question", "Agent", "lsp_rename", "dbg_start", "memory_add", "memory_search"];
	const { descriptions } = tools.find((t) => t.name === "enable_tools").prepareLoadout({ declared: named.map((name) => ({ name })) });
	// task_done's description comes from verify-gate itself.
	const registered: any[] = [];
	const host = new Proxy({} as Record<string, unknown>, {
		get: (_t, key) => (key === "registerTool" ? (t: any) => registered.push(t) : key === "events" ? { on: () => () => {}, emit: () => {} } : () => {}),
	});
	verifyGate(host as any);
	const taskDone = registered.find((t) => t.name === "task_done");
	// The payload slims the ask-user schema (clipped parameter descriptions) and the memory policy block.
	const askSchema = structuredClone(QuestionParamsSchema);
	const upstreamPolicy = "<memory-policy>\nUpstream policy.\n</memory-policy>\n\n<available-memory-tools>\n- memory_add\n</available-memory-tools>";
	const payload = { system: upstreamPolicy, tools: [{ name: "ask_user_question", input_schema: askSchema }] };
	fire("before_provider_request", { payload }, ctx("/w"));
	const agentParam = readFileSync(new URL("../node_modules/@tintinweb/pi-subagents/src/index.ts", import.meta.url), "utf8").match(/description: "(A short \(3-5 word\)[^"]*)"/)![1];
	const prompt = [
		payload.system,
		JSON.stringify(askSchema),
		agentParam,
		Object.values(descriptions).join("\n"),
		Object.values(toolGuidelines).flat().join("\n"),
		taskDone.description,
		(taskDone.promptGuidelines ?? []).join("\n"),
		CORE_RULES.map((rule) => rule.body).join("\n"),
	].join("\n");
	const count = (re: RegExp) => prompt.match(new RegExp(re.source, `g${re.flags}`))?.length ?? 0;
	for (const fact of [
		/\(Recommended\)/,
		/the approved content, not a reference to it/,
		/carries nothing required/,
		/Type something/,
		/read-only answers, partial progress/,
		/call it again/,
		/find\/replace/,
		/overloads/,
		/hard to reproduce by reading code/,
		/failure lessons only/,
		/task progress|task state/,
		/3-5 word/,
		/codebase/i,
		/quick, medium or very thorough/,
		/rebuild any local binary from the main checkout/,
		/question holds its full body/,
		/When done, stop subagents and background processes you started, delete your temp files, remove your worktrees whose branch merged or was dropped unless a skill keeps them/,
		/an unshipped branch's worktree stays/,
		/multi-select ones in the message above/,
		/may be empty/,
		/Past 12 questions/,
		/numbering on/,
	])
		expect([fact.source, count(fact)]).toEqual([fact.source, 1]);
	// Pinned in two places on purpose (core-rules test "every ask card is headed Q<n>"): the user-input rule and the header field.
	expect(count(/`Q<n>`/)).toBe(2);
	for (const name of ["ask_user_question", "Agent", "lsp_rename", "dbg_start", "memory_add", "memory_search"]) expect(toolGuidelines[name]).toEqual([]);
});

test("prototype loads slash-only and is named on the slash-only line; stop-local stays model-invocable", async () => {
	const { loadSkillsFromDir } = await import("@earendil-works/pi-coding-agent");
	const { fileURLToPath } = await import("node:url");
	const { skills } = loadSkillsFromDir({ dir: fileURLToPath(new URL("../skills", import.meta.url)), source: "pibbi" });
	const mine = skills.filter((s) => s.name === "prototype" || s.name === "stop-local");
	expect(mine.map((s) => [s.name, s.disableModelInvocation])).toEqual([
		["prototype", true],
		["stop-local", false],
	]);
	const { fire } = load();
	fire("before_agent_start", { systemPromptOptions: { toolGuidelines: {}, selectedTools: [], skills: mine } }, ctx("/w"));
	const payload = { system: "<available_skills>\n</available_skills>\nEnd." };
	fire("before_provider_request", { payload }, ctx("/w"));
	expect(payload.system).toContain("Slash-only skills (the user runs `/name`): prototype.\n");
});
