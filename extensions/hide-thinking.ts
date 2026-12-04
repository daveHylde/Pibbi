/**
 * Drop the "Thinking..." placeholder that hideThinkingBlock leaves between tool
 * calls; the working spinner already shows the model is thinking. Pi skips a
 * hidden thinking block entirely when its label is blank.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => ctx.ui.setHiddenThinkingLabel(" "));
}
