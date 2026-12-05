/**
 * Pibbi core rules.
 *
 * Appends curated rule sections to the system prompt on every run, through
 * `before_agent_start` section mutation: Pi diffs the sections against what the
 * model already has and patches only what changed, so the prompt prefix stays
 * cache-friendly and a toggle costs one section, not the whole prompt.
 *
 * Every section is independent. A section is skipped when
 *   - `pibbi.coreRules.enabled` is false,
 *   - its id or tag is listed in `pibbi.coreRules.disabled`, or
 *   - `pibbi.coreRules.dedup` is on (the default) and a loaded context file
 *     (AGENTS.md, CLAUDE.md, …) already carries one of its marker phrases, so a
 *     user's own copy of a rule is not injected twice.
 *
 * Config lives in Pi's settings, merged from the agent directory and project
 * settings:
 *
 *   { "pibbi": { "coreRules": { "disabled": ["output-style"], "dedup": true } } }
 *
 * The active Pibbi role narrows this further: a section whose id or tag the
 * role does not select is skipped, exactly like a `disabled` entry, so a role's
 * rule subset lands in the same per-section diff (`roles.ts`).
 *
 * A subagent (pi-subagents marks its prompt with `<active_agent name="…"/>`)
 * carries only SUBAGENT_RULES: the rules about doing the work, not the ones
 * about orchestrating it, which only the main session acts on.
 *
 * The interfaces below mirror the host extension API this file uses
 * (`pi.on("before_agent_start")`, `event.systemPromptOptions`, `pi.getSettings()`)
 * so the file typechecks without the host package installed.
 */

import { activeRole, ruleAllowed, type RoleSelection } from "./role-config.ts";

interface ContextFile {
	path: string;
	content?: string;
}

interface SystemPromptOptions {
	sections: Record<string, string>;
	contextFiles?: ContextFile[];
	customPrompt?: string;
}

interface BeforeAgentStartEvent {
	systemPromptOptions: SystemPromptOptions;
}

interface PiLike {
	getSettings(): Record<string, unknown>;
	on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent) => void): void;
}

export interface CoreRule {
	/** Stable id used in `pibbi.coreRules.disabled`. */
	id: string;
	/** System-prompt section tag the body is wrapped in. */
	tag: string;
	/** One-line summary, for docs and diagnostics. */
	title: string;
	/** Rule text injected into the system prompt. */
	body: string;
	/** Phrases whose presence in a loaded context file means the user already ships this rule. */
	markers: string[];
}

export const CORE_RULES: CoreRule[] = [
	{
		id: "worktree-changes",
		tag: "pibbi_worktree_changes",
		title: "Change repos only in a worktree on its own branch",
		markers: ["change repos only in a worktree on its own branch", "never edit, commit or push the primary checkout"],
		body: [
			"Change repos only in a worktree on its own branch: never edit, commit or push the primary checkout, and leave its branch and state alone.",
			"Create the worktree with the project's worktree tool (e.g. `wt`) when it has one, never raw `git worktree` around it; only a repo with no such tool uses `git worktree add`.",
			"Work at the path the tool reports — your session directory does not follow.",
			"If the directory is not a git repo, or the worktree tool is missing, stop and ask instead of editing in place.",
			"Every change to a repo — edit, create, delete, commit, push — happens that way, even a one-line fix; read-only work (reading, searching, running tests, reviewing) may happen anywhere.",
			"A repo a loaded context file exempts (live config such as dotfiles) is changed in place as that file says.",
		].join("\n"),
	},
	{
		id: "process-waits",
		tag: "pibbi_process_waits",
		title: "Wait only on processes you started",
		markers: ["wait only on processes you started", "never pgrep -f or pkill -f a pattern"],
		body: [
			"Wait only on processes you started: capture the PID at launch (`cmd > /tmp/<name>.log 2>&1 & pid=$!`), then `wait $pid`, or `kill -0 $pid` from a later call.",
			"Never `pgrep -f` or `pkill -f` a pattern to find or stop your work — other sessions share the machine and the pattern matches their processes too.",
			"Give every wait a timeout near the job's expected runtime; when it fires, check what you are waiting on before waiting again, and treat a job that runs past three times its expected time as a bug to investigate.",
		].join("\n"),
	},
	{
		id: "user-input",
		tag: "pibbi_user_input",
		title: "Route all user input through the ask-user tool",
		markers: ["put anything that needs the user's input", "in the ask-user tool, batched into one call"],
		body: [
			"Put anything that needs the user's input — questions, decisions, confirmations, approvals, review requests, and closing offers — in the ask-user tool, batched into one call, never in prose.",
			"Anything the user must do, decide or answer goes in the ask-user tool, never in prose; the one exception is the ➜ line that ends a final reply.",
			"Make each question self-contained: repeat the content being approved (the plan, the diff, the wording), never just a pointer to it.",
			"When the task is unclear enough that guessing would change the result, offer `/skill:grill-me` in that call, or `/skill:grill-with-docs` when the repo keeps a glossary or ADRs; a clear task gets no such offer.",
			"With no user present — scheduled runs, subagents, workflows — take the recommended answer and report it in the final output instead of asking.",
		].join("\n"),
	},
	{
		id: "output-style",
		tag: "pibbi_output_style",
		title: "Report in sitrep style",
		markers: ["answer first, then telegraphic facts"],
		body: [
			"Answer first, then telegraphic facts: fragments over sentences, articles, hedges and transitions cut.",
			"Every message to the user, progress notes included, carries at most four mark lines of at most fifteen words, each led by a status mark — ✔ done, ℹ warning, ✘ not done or error, ➜ next action, saying who does what.",
			"Report only status, surprises, risks, decisions taken for the user, and the next action; skip steps taken, routine passes, file lists, commit hashes and recaps.",
			"A mark line is one sentence with no colon: what would follow a colon is detail, on an indented line below.",
		].join("\n"),
	},
	{
		id: "subagent-dispatch",
		tag: "pibbi_subagent_dispatch",
		title: "Dispatch subagents with no model override",
		markers: ["dispatch subagents without a model override", "never pin provider-tier fuzzy names"],
		body: [
			"Dispatch subagents without a model override: they inherit the session's provider, model and thinking level, so a session on a non-Anthropic provider spawns subagents on that same provider/profile and touches no Anthropic quota.",
			"Never pin provider-tier fuzzy names (haiku, sonnet, opus) or any literal model in a dispatch; leave `model:` and `thinking:` unset in a copied agent definition too, since that frontmatter beats the dispatch.",
			"Pin a model only when the task genuinely demands that exact model, and say why.",
			"Hand each subagent one small, fully specified job with only the context it needs; it reads, or writes only a small mechanical change, and never two writers on one change.",
		].join("\n"),
	},
	{
		id: "main-thread-writes",
		tag: "pibbi_main_thread_writes",
		title: "Main thread writes; subagents read and review",
		markers: ["main thread writes; subagents read and review", "orientation before an edit (finding references and consumers"],
		body: [
			"The main thread owns the task's context and writes its code; delegate the reading and waiting that would flood that context.",
			"Delegate work that needs more than about three tool calls, reads large output or waits on something slow; do a single quick check inline.",
			"Search the codebase → Explore; external docs and APIs → Researcher; anything in a browser → Browser; a hard bug → Diagnoser.",
			"Orientation before an edit (finding references and consumers, related patterns, rules and docs) → one Explore call with a combined brief, returning conclusions and file:line. Main reads only the files it will edit, plus the handoff/skill that drive the plan. Default to Explore when unsure: keep main's context for decisions and edits.",
			"After code changes → Verifier; on non-trivial diffs also CorrectnessReviewer and SpecReviewer, in parallel. Run independent read-only agents in one message.",
			"Keep subagent reports short and verify a claim with one targeted check.",
		].join("\n"),
	},
	{
		id: "one-slice",
		tag: "pibbi_one_slice",
		title: "One slice per session",
		markers: ["one slice per session", "never plan and implement in the same session"],
		body: [
			"Scope a session to one ticket or vertical slice; implementing it is main-thread work, never fanned out to implementer subagents.",
			"Never plan and implement in the same session: save the spec and tickets to the issue tracker or markdown, then implement each ticket in a fresh session.",
			"After three failed attempts at the same bug, stop and hand off (auto-handoff skill) with what was tried and the exact next step.",
		].join("\n"),
	},
	{
		id: "smallest-change",
		tag: "pibbi_smallest_change",
		title: "Smallest complete change",
		markers: ["finish every caller, test and fixture the change breaks"],
		body: [
			'No abstraction, option or "for later" code the task does not need.',
			"Finish every caller, test and fixture the change breaks; fix root causes once, in shared code; match the surrounding idiom.",
		].join("\n"),
	},
];

/** Rule ids a subagent keeps; the rest steer the main session's delegation and reporting. */
export const SUBAGENT_RULES: ReadonlySet<string> = new Set(["worktree-changes", "process-waits", "user-input", "smallest-change"]);

/** pi-subagents puts this marker in every subagent's prompt, in both replace and append mode. */
const SUBAGENT_MARKER = "<active_agent name=";

interface ResolvedSettings {
	enabled: boolean;
	dedup: boolean;
	disabled: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read `pibbi.coreRules` from Pi's effective settings. Anything malformed is
 * ignored with its default: a bad config must never break a run or the other
 * sections.
 */
export function resolveSettings(settings: Record<string, unknown> | undefined): ResolvedSettings {
	const pibbi = isRecord(settings) ? settings.pibbi : undefined;
	const coreRules = isRecord(pibbi) ? pibbi.coreRules : undefined;
	const config = isRecord(coreRules) ? coreRules : {};

	const disabled = new Set<string>();
	if (Array.isArray(config.disabled)) {
		for (const entry of config.disabled) {
			if (typeof entry === "string") disabled.add(entry.trim().toLowerCase());
		}
	}

	return {
		enabled: typeof config.enabled === "boolean" ? config.enabled : true,
		dedup: typeof config.dedup === "boolean" ? config.dedup : true,
		disabled,
	};
}

function normalize(text: string): string {
	return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Concatenated, normalized text of every context file Pi loaded for this run. */
function contextText(files: ContextFile[] | undefined): string {
	if (!files || files.length === 0) return "";
	return normalize(
		files
			.map((file) => (typeof file?.content === "string" ? file.content : ""))
			.filter((content) => content !== "")
			.join("\n"),
	);
}

export function alreadyShipped(rule: CoreRule, context: string): boolean {
	if (context === "") return false;
	return rule.markers.some((marker) => context.includes(normalize(marker)));
}

/** Sections this run should carry: tag → body. */
export function activeSections(
	rule: CoreRule,
	settings: ResolvedSettings,
	context: string,
	role?: RoleSelection,
): boolean {
	if (!settings.enabled) return false;
	if (role && !ruleAllowed(role, rule.id, rule.tag)) return false;
	if (settings.disabled.has(rule.id) || settings.disabled.has(rule.tag)) return false;
	if (settings.dedup && alreadyShipped(rule, context)) return false;
	return true;
}

export default function coreRulesExtension(pi: PiLike): void {
	pi.on("before_agent_start", (event) => {
		const options = event?.systemPromptOptions;
		if (!options || !isRecord(options.sections)) return;

		const settings = resolveSettings(pi.getSettings());
		const role = activeRole(pi.getSettings()).role;
		const context = settings.dedup ? contextText(options.contextFiles) : "";
		const subagent = typeof options.customPrompt === "string" && options.customPrompt.includes(SUBAGENT_MARKER);

		for (const rule of CORE_RULES) {
			if ((!subagent || SUBAGENT_RULES.has(rule.id)) && activeSections(rule, settings, context, role)) {
				if (options.sections[rule.tag] !== rule.body) options.sections[rule.tag] = rule.body;
			} else if (rule.tag in options.sections) {
				// Turning a section off must remove it, not leave a stale copy
				// from an earlier turn or another handler in the chain.
				delete options.sections[rule.tag];
			}
		}
	});
}
