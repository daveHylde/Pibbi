/**
 * Persist the last user-selected model as the startup default.
 *
 * Pi only saves startup defaults on explicit Ctrl+S, so this extension writes
 * defaultProvider/defaultModel to the agent directory's settings.json whenever
 * the model is changed by the user (/model, Ctrl+P cycling, etc.). Session
 * restores are ignored so that resuming an old session does not rewrite the
 * default. Only the interactive TUI counts as the user: an RPC `set_model` or a
 * `pi -p --model` run is a script, which must not move the startup default. The
 * agent directory honors `PI_CODING_AGENT_DIR`, so a pi run against
 * a temp agent directory (the smoke test) never touches the user's settings.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { settingsFilePath } from "./settings-file.ts";

function saveDefault(provider: string, modelId: string): void {
	const settingsPath = settingsFilePath(process.env.PI_CODING_AGENT_DIR);
	if (!existsSync(settingsPath)) return;
	const raw = readFileSync(settingsPath, "utf8");
	const settings = JSON.parse(raw);
	if (settings.defaultProvider === provider && settings.defaultModel === modelId) return;
	settings.defaultProvider = provider;
	settings.defaultModel = modelId;
	// Write atomically so a crash cannot leave a truncated settings file.
	const tmp = `${settingsPath}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
	renameSync(tmp, settingsPath);
}

export default function (pi: ExtensionAPI) {
	pi.on("model_select", async (event, ctx) => {
		if (event.source === "restore" || ctx.mode !== "tui") return;
		try {
			saveDefault(event.model.provider, event.model.id);
		} catch (error) {
			console.error("[last-model] failed to save default model:", error);
		}
	});
}
