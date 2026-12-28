/**
 * pi-subagents, loaded through Pibbi so a `SubagentWorkflow` script's `Implementer` gets the profile's standard tier too
 * (#460). Such a spawn passes no `tool_call` hook, but every spawn goes through `AgentManager.spawn`. The class is
 * patched here, in the entry that loads pi-subagents, because Pi gives each entry its own module copy: the same import
 * from another extension would patch a class nothing uses.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AgentManager } from "../node_modules/@tintinweb/pi-subagents/src/agent-manager.js";
import subagents from "../node_modules/@tintinweb/pi-subagents/src/index.js";
import { recordGuard } from "./usage-stats.ts";
import { dispatchTier } from "./profiles.ts";

// A workflow host fills in the session's model when the script names none, so the spawn alone cannot tell the two
// apart. The paths that start a workflow see a copy of the session's model: a spawn carrying a copy named no model.
const inherited = new WeakSet<object>();

const marking = (ctx: ExtensionContext): ExtensionContext =>
	new Proxy(ctx, {
		get(target, key) {
			const value = Reflect.get(target, key);
			if (key !== "model" || !value) return value;
			const copy = { ...(value as object) };
			inherited.add(copy);
			return copy;
		},
	});

const spawn = AgentManager.prototype.spawn;
AgentManager.prototype.spawn = function (pi, ctx, type, prompt, options) {
	const named = options.model && !inherited.has(options.model);
	// A named model is kept; a reopened session restores its own.
	if (type.toLowerCase() === "implementer" && !named && !options.resumeSessionFile) {
		// Throws when the tier's model is unavailable: the caller reports it and nothing starts.
		let tier: ReturnType<typeof dispatchTier<ReturnType<typeof ctx.modelRegistry.getAvailable>[number]>>;
		try {
			tier = dispatchTier(pi.getSettings() as unknown as Record<string, unknown>, ctx.modelRegistry, "standard", "Implementer");
		} catch (error) {
			recordGuard(pi, "implementer-tier");
			throw error;
		}
		if (tier) recordGuard(pi, "implementer-tier");
		if (tier) options = { ...options, model: tier.model, thinkingLevel: options.thinkingLevel ?? (tier.thinkingLevel as typeof options.thinkingLevel) };
	}
	// Every subagent that can run commands has its session made here: command-cap.ts gives an idle one no turn of its own.
	const created = options.onSessionCreated;
	options = { ...options, onSessionCreated: (session) => (Object.assign(session, { pibbiSubagent: true }), created?.(session)) };
	return spawn.call(this, pi, ctx, type, prompt, options);
};

export default function pibbiSubagents(pi: ExtensionAPI): unknown {
	// The `SubagentWorkflow` tool, and the workflow flag that `session_start` runs.
	const registerTool: ExtensionAPI["registerTool"] = (tool) => {
		if (tool.name !== "SubagentWorkflow") return pi.registerTool(tool);
		const execute = tool.execute;
		pi.registerTool({ ...tool, execute: (id, params, signal, update, ctx) => execute.call(tool, id, params, signal, update, marking(ctx) as typeof ctx) });
	};
	const on = (event: string, handler: (payload: unknown, ctx: ExtensionContext) => unknown) =>
		(pi.on as (event: string, handler: (payload: unknown, ctx: ExtensionContext) => unknown) => void)(
			event,
			event === "session_start" ? (payload, ctx) => handler(payload, marking(ctx)) : handler,
		);
	return subagents(
		new Proxy(pi, {
			get: (target, key) => (key === "registerTool" ? registerTool : key === "on" ? on : Reflect.get(target, key)),
		}),
	); // coverage-ignore: closing bracket of the return
} // coverage-ignore: closing brace after the return
