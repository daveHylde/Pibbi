/**
 * Name the session after its task, and show that name everywhere you look for it.
 *
 * Each prompt typed in the interactive session asks the session's model, in the background, whether it starts a new
 * task; when it does, the session name (the one /resume and /name show) becomes a task name of at most three words. A /name you set
 * yourself wins: auto-naming stops for that session, also after a restart.
 *
 * Whenever the session name changes, by either route:
 * - inside herdr (HERDR_ENV=1), this pane and its tab get its first three words as their label;
 * - with remote-pi loaded, the mesh agent is renamed to a slug of it (`/remote-pi rename`), so an orchestrator
 *   addresses the session by the name you see. The rename waits until the agent is idle, since remote-pi cycles its
 *   relay to re-register.
 *
 * Headless sessions (subagents, workflows, `pi -p`) are left alone: they share the pane of the session that started them.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const ENTRY = "pibbi-task-name";
const MAX_PROMPT = 2000;
/** Task names and herdr labels stay this short; an issue number (#123) counts as a word. */
const MAX_WORDS = 3;

/** The first {@link MAX_WORDS} words of a name. */
export function shortName(name: string): string {
	return name.trim().split(/\s+/).slice(0, MAX_WORDS).join(" ");
}

/** The mesh name for a task name: lowercase words joined by `-`, at most 32 characters. */
export function meshSlug(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, 32)
		.replace(/^-+|-+$/g, "");
}

/** The model's answer as a task name, or undefined when it says the task is unchanged or gives nothing usable. */
export function parseAnswer(answer: string): string | undefined {
	const name = answer
		.trim()
		.split("\n")[0]
		.replace(/^["'`*]+|["'`*.]+$/g, "")
		.trim();
	if (!name || /^same$/i.test(name)) return undefined;
	const short = shortName(name);
	return short.length > 40 ? undefined : short;
}

export function namingPrompt(current: string | undefined, prompt: string): string {
	return [
		"You name a coding agent's session after its current task.",
		current ? `Current task name: ${current}` : "The session has no task name yet.",
		"The user's new message:",
		"<message>",
		prompt.slice(0, MAX_PROMPT),
		"</message>",
		current
			? "If the message continues the current task (a follow-up, a correction, an answer, a yes), reply exactly SAME."
			: "",
		"Otherwise reply only a task name of 1 to 3 words, at most 30 characters, no quotes. Start it with the issue or PR number (#123) when the message names one; the number counts as one of the 3 words.",
	]
		.filter(Boolean)
		.join("\n");
}

export default function (pi: ExtensionAPI) {
	let manual = false; // the user named this session with /name
	let autoName: string | undefined; // the last name this extension set
	let pendingMesh: string | undefined;

	const herdrIds = () =>
		process.env.HERDR_ENV === "1" ? { pane: process.env.HERDR_PANE_ID, tab: process.env.HERDR_TAB_ID } : undefined;
	const interactive = (ctx: ExtensionContext) => ctx.hasUI && ctx.mode === "tui";

	async function labelHerdr(name: string) {
		const ids = herdrIds();
		if (!ids) return;
		const label = shortName(name);
		const runs = [];
		if (ids.pane) runs.push(pi.exec("herdr", ["pane", "rename", ids.pane, label], { timeout: 5000 }));
		if (ids.tab) runs.push(pi.exec("herdr", ["tab", "rename", ids.tab, label], { timeout: 5000 }));
		await Promise.allSettled(runs);
	}

	function renameMesh(ctx: ExtensionContext) {
		if (!pendingMesh || !ctx.isIdle()) return;
		const slug = pendingMesh;
		pendingMesh = undefined;
		if (!pi.getCommands().some((c) => c.name === "remote-pi")) return;
		pi.sendUserMessage(`/remote-pi rename ${slug}`, { expandPromptTemplates: true });
	}

	async function nameTask(prompt: string, ctx: ExtensionContext) {
		const model = ctx.model;
		if (!model) return;
		const current = pi.getSessionName();
		try {
			const reply = await ctx.modelRegistry
				.streamSimple(
					model,
					{
						messages: [
							{ role: "user", content: [{ type: "text", text: namingPrompt(current, prompt) }], timestamp: Date.now() },
						],
					},
					{ reasoning: "minimal" },
				)
				.result();
			if (reply.stopReason === "error" || manual) return;
			const text = reply.content.map((part) => (part.type === "text" ? part.text : "")).join("");
			const name = parseAnswer(text);
			if (!name || name === current) return;
			autoName = name;
			pi.setSessionName(name);
			pi.appendEntry(ENTRY, { manual: false });
		} catch {
			// Naming is cosmetic: a failed call leaves the name as it was.
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		if (!interactive(ctx)) return;
		const last = ctx.sessionManager
			.getEntries()
			.filter((e) => e.type === "custom" && e.customType === ENTRY)
			.at(-1) as { data?: { manual?: boolean } } | undefined;
		manual = last?.data?.manual === true;
		const name = pi.getSessionName();
		if (!manual) autoName = name;
		if (name) await labelHerdr(name);
	});

	pi.on("input", async (event, ctx) => {
		if (!interactive(ctx) || manual || event.source === "extension") return;
		const text = event.text.trim();
		if (!text || text.startsWith("\x00")) return;
		void nameTask(text, ctx);
	});

	pi.on("session_info_changed", async (event, ctx) => {
		if (!interactive(ctx) || !event.name) return;
		if (event.name !== autoName && !manual) {
			manual = true;
			pi.appendEntry(ENTRY, { manual: true });
		}
		await labelHerdr(event.name);
		const slug = meshSlug(event.name);
		if (slug) {
			pendingMesh = slug;
			renameMesh(ctx);
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		renameMesh(ctx);
	});
}
