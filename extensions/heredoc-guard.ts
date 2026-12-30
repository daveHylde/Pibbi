/**
 * Refuses a bash call in which a heredoc's marker stands alone on a line again after the heredoc has closed (#836): the
 * text written through it held the marker, so the shell would run the rest of that text as commands. A script written so
 * once wiped runtime directories. What a command says is read by scripts/heavy-rewrite.ts; one it cannot read passes.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { strayMarker } from "../scripts/heavy-rewrite.ts";
import { blockCall } from "./usage-stats.ts";

export default function heredocGuard(pi: ExtensionAPI): void {
	pi.on("tool_call", (event) => {
		if (event.toolName !== "bash") return;
		const marker = strayMarker(String((event.input as { command?: unknown }).command ?? ""));
		if (marker === undefined) return;
		return blockCall(pi, "heredoc-guard", `Blocked, nothing ran: \`${marker}\` stands alone on a line again after its heredoc has closed, so the shell would run the text in between as commands. Write the file with the write tool.`);
	});
}
