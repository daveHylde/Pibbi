/**
 * claude-bridge runs pi's payload hook (`before_provider_request`) on the prompt and tools it
 * hands the Claude Agent SDK, so extensions that edit the request (slim) work under it too.
 */
import { test } from "node:test";
import { expect } from "./expect.ts";
import { applyPayloadHook } from "../vendor/pi-claude-bridge/src/payload-hook.ts";

const model = { id: "claude-test" } as any;
const schema = () => ({ type: "object", properties: { q: { type: "string", description: "long words" } } });
const tools = () => [
	{ name: "a", description: "Tool a.", parameters: schema() },
	{ name: "b", description: "Tool b.", parameters: schema() },
] as any[];

test("no hook leaves prompt and tools as they are", async () => {
	const t = tools();
	const out = await applyPayloadHook("prompt", t, model, undefined);
	expect(out.systemPrompt).toBe("prompt");
	expect(out.tools).toBe(t);
});

test("the hook sees an Anthropic-shaped payload and its in-place edits apply without touching pi's tools", async () => {
	const t = tools();
	let seen: any;
	const out = await applyPayloadHook("prompt", t, model, (payload: any, m) => {
		seen = { model: m, system: payload.system, names: payload.tools.map((x: any) => x.name) };
		payload.system = "slim prompt";
		payload.tools[0].input_schema.properties.q.description = "short";
		return undefined;
	});
	expect(seen).toEqual({ model, system: "prompt", names: ["a", "b"] });
	expect(out.systemPrompt).toBe("slim prompt");
	expect((out.tools[0].parameters as any).properties.q.description).toBe("short");
	expect(out.tools[0].description).toBe("Tool a.");
	expect(t[0].parameters.properties.q.description).toBe("long words");
});

test("a replacement payload sets the prompt, descriptions and tool list", async () => {
	const out = await applyPayloadHook("prompt", tools(), model, async () => ({
		system: [{ type: "text", text: "one" }, { type: "text", text: "two" }],
		tools: [{ name: "b", description: "Short b.", input_schema: { type: "object", properties: {} } }, { name: "unknown" }],
	}));
	expect(out.systemPrompt).toBe("one\n\ntwo");
	expect(out.tools.map((x) => [x.name, x.description])).toEqual([["b", "Short b."]]);
	expect(out.tools[0].parameters).toEqual({ type: "object", properties: {} });
});
