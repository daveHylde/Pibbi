/**
 * Auto-handoff — continue in a clean session in the current window.
 *
 * `/handoff-to <doc> [focus]` starts a new session (parent recorded) and kicks it off
 * with "read <doc> and continue". The `handoff_session` tool lets the handoff skill
 * trigger it: tools cannot call ctx.newSession(), so the tool ends the run and
 * agent_settled dispatches the command (pattern from examples/reload-runtime.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readdirSync, statSync } from "node:fs";
import { Type } from "typebox";

/** Handoff docs in /tmp, newest first (the handoff skill writes /tmp/handoff-<topic>.md). */
function handoffDocs(): { path: string; mtime: number }[] {
	try {
		return readdirSync("/tmp")
			.filter((f) => /^handoff.*\.md$/.test(f))
			.map((f) => ({ path: `/tmp/${f}`, mtime: statSync(`/tmp/${f}`).mtimeMs }))
			.sort((a, b) => b.mtime - a.mtime);
	} catch {
		return [];
	}
}

const kickoff = (doc: string, focus: string) =>
	`Read the handoff document at ${doc} and continue the work it describes.${focus ? ` Focus: ${focus}` : ""}`;

export default function (pi: ExtensionAPI) {
	pi.registerCommand("handoff-to", {
		description: "Continue in a clean session from a handoff doc: /handoff-to <doc> [focus]",
		getArgumentCompletions: (prefix) => {
			if (/\s/.test(prefix.trim())) return null; // past the doc: free-text focus
			const items = handoffDocs()
				.filter((d) => d.path.startsWith(prefix.trim()) || d.path.slice(5).startsWith(prefix.trim()))
				.map((d) => ({
					value: `${d.path} `,
					label: d.path,
					description: new Date(d.mtime).toLocaleString("sv-SE").slice(0, 16),
				}));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			const [doc, ...rest] = args.trim().split(/\s+/);
			if (!doc) return ctx.ui.notify("Usage: /handoff-to <doc> [focus]", "error");
			const text = kickoff(doc, rest.join(" "));
			await ctx.waitForIdle();
			await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				withSession: async (next) => {
					await next.sendUserMessage(text);
				},
			});
		},
	});

	let pending: string | undefined;

	pi.registerTool({
		name: "handoff_session",
		label: "Handoff Session",
		description:
			"Replace this session with a clean one in the same window, kicked off with the handoff document (auto-handoff, kickoff). Where a repo skill names its own handoff tool, use that instead. Call only after the user agreed.",
		parameters: Type.Object({
			path: Type.String({ description: "Absolute path of the handoff document" }),
			focus: Type.Optional(Type.String({ description: "What the next session should focus on" })),
		}),
		async execute(_id, params) {
			pending = `/handoff-to ${params.path}${params.focus ? ` ${params.focus}` : ""}`;
			return {
				content: [{ type: "text", text: "Handoff queued. A clean session starts after this response." }],
				details: {},
				terminate: true,
			};
		},
	});

	pi.on("agent_settled", () => {
		if (!pending) return;
		const cmd = pending;
		pending = undefined;
		pi.sendUserMessage(cmd, { expandPromptTemplates: true });
	});
}
