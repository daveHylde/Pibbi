/**
 * Name the session after its task, and show that name everywhere you look for it.
 *
 * Each prompt typed in the interactive session asks the session's model, in the background, whether it starts a new
 * task; when it does, the session name (the one /resume and /name show) becomes a task name of at most three words. A /name you set
 * yourself wins: auto-naming stops for that session, also after a restart.
 *
 * Pi runs /name before any extension event sees the prompt, so a /name is recognised by the editor text at the
 * submitting keypress: `/name <the new name>`. A name another extension sets (a project naming sessions after their
 * git branch, say) is neither: auto-naming carries on, and herdr keeps its labels.
 *
 * Whenever the session name changes to a task name or a /name, inside herdr (HERDR_ENV=1) this pane and its tab get its first
 * three words as their label.
 *
 * While the session is linked to an issue (issue-mark.ts), the label is `#<issue>` and at most two words of the name, so the
 * tab always carries the number; such a tab is labelled also in a pane that is a named herdr agent.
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

/** The name a `/name` command line sets, normalised as Pi stores it. */
export function nameArg(text: string): string {
	return text
		.replace(/^\s*\/name\s*/, "")
		.replace(/[\r\n]+/g, " ")
		.trim();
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
	let issue: number | undefined; // the issue the session is linked to (issue-mark.ts)
	let submitted = ""; // the editor text at the last keypress: what Enter submits
	let stopListening: (() => void) | undefined;

	const herdrIds = () =>
		process.env.HERDR_ENV === "1" ? { pane: process.env.HERDR_PANE_ID, tab: process.env.HERDR_TAB_ID } : undefined;
	const interactive = (ctx: ExtensionContext) => ctx.hasUI && ctx.mode === "tui";

	/** Where this pane sits now: after a move the env's ids are stale (another tab, or another workspace's pane id). */
	async function currentIds(ids: { pane?: string; tab?: string }): Promise<{ pane?: string; tab?: string }> {
		try {
			const { stdout } = await pi.exec("herdr", ["pane", "current"], { timeout: 5000 });
			const pane = JSON.parse(stdout).result?.pane;
			if (pane?.pane_id && pane?.tab_id) return { pane: pane.pane_id, tab: pane.tab_id };
		} catch {}
		return ids;
	}

	/** A named herdr agent's labels are set on purpose: by its launcher (`t<t>`'s ticket tab) or by itself. */
	async function namedAgent(pane: string | undefined): Promise<boolean> {
		if (!pane) return false;
		try {
			const { stdout } = await pi.exec("herdr", ["agent", "list"], { timeout: 5000 });
			const agents: { pane_id?: string; name?: string }[] = JSON.parse(stdout).result?.agents ?? [];
			return agents.some((a) => a.pane_id === pane && !!a.name);
		} catch {
			return true; // unsure: skip one label rather than relabel a named agent's tab
		}
	}

	async function labelHerdr(name: string) {
		const env = herdrIds();
		if (!env) return;
		const ids = await currentIds(env);
		if (!issue && (await namedAgent(ids.pane))) return;
		const label = issue ? shortName(`#${issue} ${name.replace(/#\d+\b/g, "")}`) : shortName(name);
		const runs = [];
		if (ids.pane) runs.push(pi.exec("herdr", ["pane", "rename", ids.pane, label], { timeout: 5000 }));
		if (ids.tab) runs.push(pi.exec("herdr", ["tab", "rename", ids.tab, label], { timeout: 5000 }));
		await Promise.allSettled(runs);
	}

	async function nameTask(prompt: string, ctx: ExtensionContext) {
		const model = ctx.model;
		if (!model) return;
		const current = autoName;
		try {
			const reply = await ctx.modelRegistry
				.streamSimple(
					model,
					{
						messages: [
							{ role: "user", content: [{ type: "text", text: namingPrompt(current, prompt) }], timestamp: Date.now() },
						],
					},
					{ reasoning: "low" }, // not every model has "minimal"; Mistral Flash starts at low
				)
				.result();
			if (reply.stopReason === "error" || manual) return;
			const text = reply.content.map((part) => (part.type === "text" ? part.text : "")).join("");
			const name = parseAnswer(text);
			if (!name || name === current) return;
			autoName = name;
			pi.appendEntry(ENTRY, { manual: false, name });
			pi.setSessionName(name);
		} catch {
			// Naming is cosmetic: a failed call leaves the name as it was.
		}
	}

	// A new link gives the issue's title, which becomes the session's name unless you /name'd it.
	pi.events.on("pibbi:issue-mark", (data) => {
		const link = data as { issue: number; title?: string };
		issue = link.issue;
		if (link.title !== undefined && !manual) {
			autoName = shortName(`#${issue} ${link.title}`);
			pi.appendEntry(ENTRY, { manual: false, name: autoName });
			pi.setSessionName(autoName);
		}
		void labelHerdr(pi.getSessionName() ?? "");
	});

	pi.on("session_start", async (_event, ctx) => {
		issue = undefined;
		if (!interactive(ctx)) return;
		const last = ctx.sessionManager
			.getEntries()
			.filter((e) => e.type === "custom" && e.customType === ENTRY)
			.at(-1) as { data?: { manual?: boolean; name?: string } } | undefined;
		manual = last?.data?.manual === true;
		const name = pi.getSessionName();
		// Entries before names were stored mean the name was ours.
		const ours = last !== undefined && (last.data?.name === undefined || last.data.name === name);
		autoName = ours && !manual ? name : undefined;
		stopListening?.();
		stopListening = ctx.ui.onTerminalInput(() => {
			submitted = ctx.ui.getEditorText();
			return undefined;
		});
		if (name && ours) await labelHerdr(name);
	});

	pi.on("input", async (event, ctx) => {
		if (!interactive(ctx) || manual || event.source === "extension") return;
		const text = event.text.trim();
		if (!text || text.startsWith("\x00")) return;
		void nameTask(text, ctx);
	});

	pi.on("session_info_changed", async (event, ctx) => {
		if (!interactive(ctx) || !event.name) return;
		const typed = /^\s*\/name\s/.test(submitted) && nameArg(submitted) === event.name;
		submitted = "";
		if (typed) {
			manual = true;
			autoName = undefined;
			pi.appendEntry(ENTRY, { manual: true, name: event.name });
		} else if (event.name !== autoName) return; // another extension's name: not ours to show
		await labelHerdr(event.name);
	});
}
