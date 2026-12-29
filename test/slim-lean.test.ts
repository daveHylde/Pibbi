/**
 * slim's lean default loadout: only the always-on tools start declared, every other group waits for
 * enable_tools or for one of the auto-enable triggers (a loaded skill naming a lazy tool, a background
 * Agent, compaction), and the enabled set survives /resume and /reload.
 */
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

const dir = tmpDir("slim-lean-");
process.env.PI_CODING_AGENT_DIR = dir;
process.env.SLIM_SYNC_RUN = "1"; // its fake baseline looks like drift: never start a real slim-sync from here
process.env.SLIM_BASELINE = join(dir, "slim-baseline.json");
process.env.PI_PIBBI_HOST = join(dir, "pibbi-host.json");
const host = (config: object) => writeFileSync(process.env.PI_PIBBI_HOST!, JSON.stringify(config));
host({});
const { default: slim, SHIPPED_GROUPS } = await import("../extensions/slim.ts");
const { DEFAULT_LAZY_GROUPS } = await import("../extensions/slim-lib/lib.ts");
const { setActiveRole } = await import("../extensions/role-config.ts");

const ALWAYS_ON = [
	"read", "bash", "edit", "write", "grep", "find", "ls",
	"Agent", "ask_user_question", "task_done", "verify_gate", "enable_tools", "memory_add", "memory_search",
	// The language server: C#/TS navigation and renames lean on it, so it is not left to enable_tools.
	"lsp_diagnostics", "lsp_definition", "lsp_references", "lsp_hover", "lsp_symbols", "lsp_rename",
];
const DBG = ["dbg_start", "dbg_break", "dbg_clear", "dbg_continue", "dbg_step", "dbg_stack", "dbg_vars", "dbg_eval", "dbg_output", "dbg_stop"];
/** Every tool a full Pibbi session registers (the 2026-12-19 jobbi baseline, plus the groups that were already lazy). */
const ALL = [
	...ALWAYS_ON, ...DBG,
	"mcp", "todo", "context_lookup", "context_expand", "get_subagent_result", "steer_subagent", "role_session", "handoff_session",
	"web_fetch", "web_search", "get_search_content",
	"memory_replace", "memory_remove", "session_search", "skill_manage", "SubagentWorkflow", "chrome_tab",
];

type Entry = { type: string; customType?: string; data?: unknown };

/** slim on a fake pi whose active tools follow the prompt's selected tools, as pi's own do; `start` is the active set a role left. */
function load(branch: Entry[] = [], start: string[] = ALL) {
	const handlers: Record<string, Function[]> = {};
	const tools: any[] = [];
	const guards = fired();
	const entries: Entry[] = [];
	let active = [...start];
	const pi = {
		on: (event: string, fn: Function) => (handlers[event] ??= []).push(fn),
		registerTool: (tool: any) => tools.push(tool),
		registerCommand: () => {},
		getAllTools: () => ALL.map((name) => ({ name, description: name })),
		getActiveTools: () => active,
		setActiveTools: (next: string[]) => (active = next),
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
		sendUserMessage: (text: string) => sent.push(text),
		events: { emit: guards.emit },
	};
	const sent: string[] = [];
	slim(pi as any);
	const ctx = { cwd: "/w", ui: { notify: () => {} }, sessionManager: { getBranch: () => branch }, isIdle: () => true, hasPendingMessages: () => false };
	const fire = (event: string, payload: unknown = {}) => handlers[event]?.map((fn) => fn(payload, ctx));
	/** One run's declared tools: before_agent_start with every active tool selected. */
	const loadout = (prompt = "go") => {
		const o = { toolGuidelines: {}, selectedTools: [...active], skills: [] };
		fire("before_agent_start", { messageType: "user", prompt, systemPromptOptions: o });
		active = [...o.selectedTools];
		return o.selectedTools as string[];
	};
	/** An `enable_tools` call, from a session with a UI unless said otherwise. */
	const enable = (group: string, hasUI = true) => tools.find((t) => t.name === "enable_tools").execute("id", { group }, undefined, undefined, { hasUI });
	const settle = (aborted = false) => fire("agent_settled", { aborted });
	return { guards, fire, tools, entries, loadout, sent, enable, settle };
}

const skillRead = (path: string, text: string) => ({ toolName: "read", input: { path }, content: [{ type: "text", text }] });

test("the default loadout declares exactly the always-on tools", () => {
	expect(load().loadout().sort()).toEqual([...ALWAYS_ON].sort());
});

test("the curl rule stays in the default prompt though web is lazy", () => {
	const { fire } = load();
	const o = { toolGuidelines: { bash: ["upstream"], web_fetch: ["upstream"] }, selectedTools: [...ALL], skills: [] };
	fire("before_agent_start", { messageType: "user", prompt: "go", systemPromptOptions: o });
	const bash = (o.toolGuidelines.bash as string[]).join("\n");
	expect(bash).toContain("web_fetch (`enable_tools web`), not curl/wget; gh for GitHub");
	expect(o.toolGuidelines.web_fetch).toEqual([]);
});

test("every shipped group but lsp starts lazy, and enable_tools describes and accepts each lazy one", () => {
	expect([...DEFAULT_LAZY_GROUPS].sort()).toEqual(Object.keys(SHIPPED_GROUPS).filter((g) => g !== "lsp").sort());
	const enable = load().tools.find((t) => t.name === "enable_tools");
	const accepted = enable.parameters.properties.group.anyOf.map((g: { const: string }) => g.const);
	for (const group of DEFAULT_LAZY_GROUPS) {
		expect(enable.description).toContain(`${group} — `);
		expect(accepted).toContain(group);
	}
});

test("a skill the model reads that names a lazy tool enables that tool's group", () => {
	const { fire, loadout } = load();
	loadout();
	fire("tool_result", skillRead("/p/skills/auto-handoff/SKILL.md", "Call `handoff_session` with the doc's path."));
	expect(loadout()).toContain("handoff_session");
	expect(loadout()).toContain("role_session");
	expect(loadout()).not.toContain("todo");
});

test("a file that is not a skill, or a bare word outside backticks, enables nothing", () => {
	const { fire, loadout } = load();
	loadout();
	fire("tool_result", skillRead("/p/src/notes.md", "Call handoff_session."));
	fire("tool_result", skillRead("/p/skills/plan/SKILL.md", "Ask an mcp question."));
	expect(loadout().sort()).toEqual([...ALWAYS_ON].sort());
	fire("tool_result", skillRead("/p/skills/plan/SKILL.md", "Look it up with `mcp`."));
	expect(loadout()).toContain("mcp");
});

test("a /skill:name the user runs enables the groups its body names", () => {
	const { loadout } = load();
	const prompt = '<skill name="debug" location="/p/skills/debug/SKILL.md">\nStart with dbg_start.\n</skill>\n\ncontext_lookup the rest';
	const declared = loadout(prompt);
	expect(declared).toContain("dbg_vars");
	// Only the skill block counts, not the user's own words after it.
	expect(declared).not.toContain("context_lookup");
	expect(declared).not.toContain("context_expand");
});

test("an Agent started in the background enables the agents group", () => {
	const { fire, loadout } = load();
	loadout();
	fire("tool_result", { toolName: "Agent", input: { prompt: "x" }, content: [], details: { status: "completed" } });
	expect(loadout()).not.toContain("get_subagent_result");
	fire("tool_result", { toolName: "Agent", input: { prompt: "x" }, content: [], details: { status: "background", agentId: "a1" } });
	expect(loadout()).toContain("get_subagent_result");
	expect(loadout()).toContain("steer_subagent");
});

test("compaction enables recall", () => {
	const { fire, loadout } = load();
	loadout();
	fire("session_compact", { reason: "threshold" });
	expect(loadout()).toContain("context_lookup");
	expect(loadout()).toContain("context_expand");
});

test("compaction recovery tools have slim loadout descriptions", () => {
	const { tools } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	const { descriptions } = enable.prepareLoadout({ declared: [{ name: "context_lookup" }, { name: "context_expand" }] });
	expect(Object.keys(descriptions).sort()).toEqual(["context_expand", "context_lookup"]);
});

test("/resume and /reload restore auto-enabled and enable_tools groups", async () => {
	const first = load();
	first.loadout();
	first.fire("session_compact", { reason: "threshold" });
	first.fire("tool_result", skillRead("/p/skills/x/SKILL.md", "Use dbg_start."));
	const enableResult = await first.enable("mcp");
	const branch: Entry[] = [
		...first.entries,
		{ type: "message", message: { role: "toolResult", toolName: "enable_tools", content: enableResult.content, details: enableResult.details } } as Entry,
	];
	for (const event of ["session_start", "session_tree"]) {
		const next = load(branch);
		next.fire(event, { reason: event === "session_start" ? "reload" : undefined });
		const declared = next.loadout();
		for (const name of ["context_lookup", "context_expand", "dbg_start", "mcp"]) expect(declared).toContain(name);
		expect(declared).not.toContain("todo");
	}
});

test("enabling a group never brings back tools the active role turns off", async () => {
	// The designer role: only icons, so LSP and DAP (dbg_*) are off.
	setActiveRole({ name: "designer", description: "", removeTools: [], dropSections: [], context: "full", extensions: ["icons"], isDefault: false, body: "", path: "", problems: [] });
	try {
		// roles.ts already took the role's tools off the active set.
		const { enable, loadout } = load([], ALL.filter((n) => !/^(dbg_|lsp_)/.test(n)));
		const declared = loadout('<skill name="debug" location="/p/skills/debug/SKILL.md">\nStart with dbg_start.\n</skill>');
		expect(declared).not.toContain("dbg_start");
		const result = await enable("dbg");
		expect(result.details.names).toEqual([]);
		expect(result.content[0].text).toContain("turned off by role designer");
		expect(loadout()).not.toContain("dbg_vars");
	} finally {
		setActiveRole(undefined);
	}
});

test("the model never gets the todo tool: not from a skill, an old session that had it on, or a host list", () => {
	const old = load([{ type: "custom", customType: "slim-auto-enabled", data: { group: "todo" } }]);
	old.fire("session_start", { reason: "resume" });
	old.fire("tool_result", skillRead("/p/skills/plan/SKILL.md", "Track it with `todo`."));
	expect(old.loadout()).not.toContain("todo");
	expect(Object.keys(SHIPPED_GROUPS)).not.toContain("todo");
	host({ lazyGroups: ["todo", "chrome"] });
	try {
		expect(load().loadout()).not.toContain("todo");
	} finally {
		host({});
	}
});

test("a host lazyGroups list still wins over the lean default", () => {
	host({ lazyGroups: ["chrome"] });
	try {
		const { fire, entries, loadout } = load();
		const declared = loadout();
		for (const name of ["lsp_hover", "dbg_start", "mcp", "context_lookup", "context_expand", "handoff_session", "web_fetch"]) expect(declared).toContain(name);
		expect(declared).not.toContain("chrome_tab");
		// An eager group needs no enabling, so nothing is recorded for it.
		fire("session_compact", { reason: "threshold" });
		expect(entries).toEqual([]);
	} finally {
		host({});
	}
});

// #451: on a bridged provider a tool enabled mid-run is callable only after the next prompt.
test("enable_tools says, in its description and its result, what to do when the tool is missing", async () => {
	const { tools, enable } = load();
	const { description } = tools.find((t) => t.name === "enable_tools");
	expect(description).toContain("call again for the same group, then end your turn");
	expect(description).not.toContain("next request");
	const first = await enable("mcp");
	expect(first.content[0].text).toContain("call enable_tools for mcp again, then end your turn");
	expect(first.terminate).toBeUndefined();
});

// Not `terminate`: a bridged provider's query then waits for the result, and the prompt joins it with the same tool list.
test("a second enable_tools for an unused group asks the agent to end its turn, and one prompt follows", async () => {
	const { enable, settle, sent, guards } = load();
	await enable("mcp");
	await enable("web");
	for (const result of [await enable("mcp"), await enable("web")]) {
		expect(result.content[0].text).toContain("End your turn now");
		expect(result.terminate).toBeUndefined();
	}
	expect(sent).toEqual([]);
	settle();
	expect(sent).toEqual(["The tools you enabled are ready: mcp, web_fetch, web_search, get_search_content. Continue."]);
	settle();
	expect(sent.length).toBe(1);
	expect(guards.take()).toEqual(["tools-ready"]);
});

test("a group enabled once, or one whose tool was called since, sends nothing", async () => {
	const { fire, enable, settle, sent } = load();
	await enable("mcp");
	settle();
	// A new run starts the count again.
	await enable("mcp");
	fire("tool_call", { toolName: "mcp", input: {} });
	await enable("mcp");
	settle();
	expect(sent).toEqual([]);
});

test("a tool that turns out to work after the second call cancels the prompt, and so does Esc", async () => {
	const { fire, enable, settle, sent } = load();
	await enable("mcp");
	await enable("mcp");
	fire("tool_call", { toolName: "mcp", input: {} });
	settle();
	await enable("mcp");
	await enable("mcp");
	settle(true);
	settle();
	expect(sent).toEqual([]);
});

test("without a UI no prompt follows, and the result says to go on without the tool", async () => {
	const { enable, settle, sent } = load();
	for (const result of [await enable("mcp", false), await enable("mcp", false)]) {
		expect(result.content[0].text).toContain("do without it and say so");
		expect(result.content[0].text).not.toContain("again");
	}
	settle();
	expect(sent).toEqual([]);
});

test("a group with no tool to wait for is never waited for", async () => {
	host({ toolGroups: { extra: { tools: ["none_*"], about: "x" } } });
	try {
		const { enable, settle, sent } = load();
		await enable("extra");
		await enable("extra");
		settle();
		expect(sent).toEqual([]);
	} finally {
		host({});
	}
});

test("filling a read's limit and cutting a bash result each record the guard; an untouched call records nothing", () => {
	const { fire, guards } = load();
	fire("tool_call", { toolName: "read", input: { path: "a", limit: 5 } });
	fire("tool_result", { toolName: "bash", toolCallId: "g1", input: {}, content: [{ type: "text", text: "hi" }] });
	expect(guards.take()).toEqual([]);
	fire("tool_call", { toolName: "read", input: { path: "a" } });
	expect(guards.take()).toEqual(["read-limit"]);
	fire("tool_result", { toolName: "bash", toolCallId: "g2", input: {}, content: [{ type: "text", text: "\x1b[1mhi\x1b[0m" }] });
	expect(guards.take()).toEqual(["bash-output-cut"]);
});
