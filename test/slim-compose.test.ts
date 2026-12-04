/**
 * slim loaded as Pi loads it, after tool-rows: it trims the composed tools (the rows tool-rows
 * re-registers with a required `reasoning` argument), not the built-in ones, and takes its personal
 * lists (description and guideline overrides, extra lazy groups, hidden skills) from the host config.
 */
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";

const dir = mkdtempSync(join(tmpdir(), "slim-compose-"));
process.env.PI_CODING_AGENT_DIR = dir;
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

test("slim's payload edits reach claude-bridge's prompt and MCP tools", async () => {
	const { applyPayloadHook } = await import("../vendor/pi-claude-bridge/src/payload-hook.ts");
	const { fire } = load();
	const onPayload = (payload: unknown) => fire("before_provider_request", { payload }, ctx("/w"))?.[0];
	const prompt = "Rules.\n\n<chrome-profile-bridge>\nlong primer\n</chrome-profile-bridge>\n\nEnd.";
	const out = await applyPayloadHook(prompt, [{ name: "bash", description: "Run bash.", parameters: bashSchema() }] as any, { id: "m" } as any, onPayload);
	expect(out.systemPrompt).not.toMatch(/chrome-profile-bridge/);
	expect((out.tools[0].parameters as any).properties.command.description.length).toBeLessThanOrEqual(161);
});

test("slim's bash rules replace the composed ones and still ask for `reasoning`", () => {
	const { fire } = load();
	const o = {
		toolGuidelines: { bash: ["tool-rows: give every call a reasoning."], own_tool: ["long upstream rule"] } as Record<string, string[]>,
		selectedTools: ["bash", "own_tool", "x_one"],
		skills: [{ name: "desk-theme", description: "d" }, { name: "keep", description: "k" }],
	};
	fire("before_agent_start", { systemPromptOptions: o }, ctx("/repos/acme"));
	expect(o.toolGuidelines.bash.join(" ")).toMatch(/`reasoning`/);
	expect(o.toolGuidelines.own_tool).toEqual(["One own rule."]);
	expect(o.selectedTools).toEqual(["bash", "own_tool"]);
	expect(o.skills.map((s) => s.name)).toEqual(["keep"]);

	const desk = { toolGuidelines: {}, selectedTools: [], skills: [{ name: "desk-theme", description: "d" }] };
	fire("before_agent_start", { systemPromptOptions: desk }, ctx("/desk/pi"));
	expect(desk.skills.map((s) => s.name)).toEqual(["desk-theme"]);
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

test("enable_tools declares a host tool group", async () => {
	const { tools, active } = load();
	const enable = tools.find((t) => t.name === "enable_tools");
	const result = await enable.execute("id", { group: "extra" });
	expect(result.details.names).toEqual(["x_one"]);
	expect(active()).toContain("x_one");
});
