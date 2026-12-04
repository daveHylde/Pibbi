// Pibbi patch (not upstream): pi's contract says a custom streamSimple must call
// options.onPayload before sending and use any replacement it returns
// (pi-coding-agent ExtensionAPI types). The SDK builds the real request itself, so
// the hook gets an Anthropic-shaped stand-in ({ model, system, tools[].input_schema })
// and its edits flow back into the prompt and MCP tool defs. Without this,
// before_provider_request handlers (Pibbi's slim) never run under the bridge.
import type { Model, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";

type Payload = { model?: string; system?: unknown; messages?: unknown[]; tools?: Array<{ name?: unknown; description?: unknown; input_schema?: unknown }> };

const systemText = (system: unknown, fallback: string | undefined): string | undefined => {
	if (typeof system === "string") return system;
	if (Array.isArray(system)) return system.map((block) => (typeof block?.text === "string" ? block.text : "")).filter(Boolean).join("\n\n");
	return fallback;
};

/** Run the payload hook over the prompt and tools; returns them unchanged when there is no hook. */
export async function applyPayloadHook(
	systemPrompt: string | undefined,
	tools: Tool[],
	model: Model<any>,
	onPayload: SimpleStreamOptions["onPayload"],
): Promise<{ systemPrompt: string | undefined; tools: Tool[] }> {
	if (!onPayload) return { systemPrompt, tools };
	const sent: Payload = {
		model: model.id,
		system: systemPrompt,
		// Conversation stays with the SDK; empty so hooks that walk messages find none.
		messages: [],
		// Cloned: hooks edit in place, and pi's tool objects outlive this request.
		tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: structuredClone(tool.parameters) })),
	};
	const payload = ((await onPayload(sent, model)) ?? sent) as Payload;
	const byName = new Map(tools.map((tool) => [tool.name, tool]));
	const nextTools = Array.isArray(payload.tools)
		? payload.tools.flatMap((def) => {
				const tool = typeof def?.name === "string" ? byName.get(def.name) : undefined;
				if (!tool) return [];
				return [{
					...tool,
					description: typeof def.description === "string" ? def.description : tool.description,
					parameters: (def.input_schema ?? tool.parameters) as Tool["parameters"],
				}];
			})
		: tools;
	return { systemPrompt: systemText(payload.system, systemPrompt), tools: nextTools };
}
