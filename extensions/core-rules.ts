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
 *   - it is opt-in (`optIn`) and `pibbi.<optIn>` is neither `true` nor an object:
 *     `retro-notes` ships only with `"pibbi": { "retroNotes": true }` (an
 *     object, left from when notes had a `dir`, still counts),
 *   - its id or tag is listed in `pibbi.coreRules.disabled`, or
 *   - `pibbi.coreRules.dedup` is on (the default) and a loaded context file
 *     (AGENTS.md, …) already carries one of its marker phrases, so a
 *     user's own copy of a rule is not injected twice.
 *
 * Config lives in Pi's settings, merged from the agent directory and project
 * settings:
 *
 *   { "pibbi": { "coreRules": { "disabled": ["output-style"], "dedup": true } } }
 *
 * The active Pibbi role narrows this further: a section whose id or tag the
 * role does not select is skipped, exactly like a `disabled` entry, so a role's
 * rule subset lands in the same per-section diff (the role file's `rules:`, see
 * `role-config.ts`). Before the roles extension starts a role, nothing is narrowed.
 *
 * The `subagent-dispatch` section gains a tier line when the active profile
 * declares tiers (`dispatchTierLine`), so a dispatch can pass that model.
 *
 * A subagent (pi-subagents marks its prompt with `<active_agent name="…"/>`)
 * carries only SUBAGENT_RULES: the rules about doing the work, not the ones
 * about orchestrating it, which only the main session acts on.
 *
 * Sections are set once in `before_agent_start`, but a provider switch does not
 * rebuild the prompt, compaction does not re-fire it, and a provider that builds
 * its own system prompt can drop the sections and the skill list. A
 * `before_provider_request` handler therefore re-checks the text actually sent on
 * every request — first, after a switch, after compaction — puts back any enabled
 * rule whose section tag or body is missing and the skill list when it is absent,
 * and warns the user (naming the rule, never the prompt text). The skill list is
 * captured at `before_agent_start` from `event.systemPromptOptions.skills` (the
 * loaded skills the public API exposes) and refreshed from the payload text
 * whenever present. The payload walker covers system, messages/input,
 * context.messages and config.systemInstruction, creating a missing system
 * field on those recognized shapes. It cannot reach a transport that never
 * fires the hook or a payload with no recognized system-text field, and a
 * subagent intentionally carries no skill index, so none is re-added there.
 *
 * The interfaces below mirror the host extension API this file uses
 * (`pi.on("before_agent_start")`, `pi.on("before_provider_request")`,
 * `event.systemPromptOptions`, `event.payload`, `pi.getSettings()`)
 * so the file typechecks without the host package installed.
 */

import { activeProfile, declaredTierChoice, DISPATCH_TIERS, type ResolvedProfile } from "./profile-config.ts";
import { activeRole, ruleAllowed, type Role } from "./role-config.ts";

interface ContextFile {
	path: string;
	content?: string;
}

interface SkillLike {
	name: string;
	description: string;
	filePath: string;
	disableModelInvocation?: boolean;
}

interface SystemPromptOptions {
	sections: Record<string, string>;
	contextFiles?: ContextFile[];
	customPrompt?: string;
	skills?: SkillLike[];
}

interface BeforeAgentStartEvent {
	systemPromptOptions: SystemPromptOptions;
}

interface BeforeProviderRequestEvent {
	payload: unknown;
}

interface ProviderRequestContext {
	ui: { notify(message: string, type?: string): void };
	model?: { api: string };
}

interface PiLike {
	getSettings(): Record<string, unknown>;
	on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent) => void): void;
	on(event: "before_provider_request", handler: (event: BeforeProviderRequestEvent, ctx: ProviderRequestContext) => void): void;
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
	/** Key under `pibbi` that must be `true` or an object (its options) for this rule to ship; unset, the rule is on by default. */
	optIn?: string;
}

export const CORE_RULES: CoreRule[] = [
	{
		id: "worktree-changes",
		tag: "pibbi_worktree_changes",
		title: "Change repos only in a worktree on its own branch",
		markers: ["change repos only in a worktree on its own branch", "never edit, commit or push the primary checkout"],
		body: [
			"Change repos only in a worktree on its own branch, even a one-line fix, never the primary checkout. Read-only work: anywhere.",
			"PRs open as drafts; ready or merge only when asked to ship.",
			"Use the repo's worktree tool (e.g. `wt`), never raw `git worktree`, at the path it reports. No repo or tool: stop and ask.",
			"A repo a context file exempts (live config like dotfiles) changes as it says.",
			"No `git stash` in a worktree: all worktrees share one stash.",
			"After a merge to main, rebuild any local binary from the main checkout.",
			"When done, stop subagents and background processes you started, delete your temp files, remove your worktrees whose branch merged or was dropped unless a skill keeps them; an unshipped branch's worktree stays.",
		].join("\n"),
	},
	{
		id: "process-waits",
		tag: "pibbi_process_waits",
		title: "Wait only on processes you started",
		markers: ["wait only on processes you started", "never pgrep -f or pkill -f a pattern"],
		body: [
			"Wait only on processes you started: keep the PID (`cmd & pid=$!`), then `wait $pid`/`kill -0 $pid`; never `pgrep -f`/`pkill -f`: shared machine.",
			"Time out waits near expected runtime; past 3×, investigate.",
			"Tests and builds take `heavy` by themselves (may wait), except in quotes, `$(...)`, `bash -c`, `make`, `gradlew`: type it. `timeout` goes in the command. Never hold a slot with `sleep` or a placeholder.",
			"Usage-limit or rate-limit error: stop at once, report the reset time, never retry. Resume, stopped subagents too, when the user says so or once you run again on that provider; a subagent hits it again → wait for either.",
		].join("\n"),
	},
	{
		id: "user-input",
		tag: "pibbi_user_input",
		title: "Route all user input through the ask-user tool",
		markers: ["put anything that needs the user's input", "in the ask-user tool, batched into one call"],
		body: [
			"Put everything needing the user's input (questions, decisions, approvals, reviews, closing offers) in one batched ask-user call, never in prose; only a final reply's ➜ line is exempt.",
			"Head cards `Q<n>`, not titles; question holds its full body; recommended first as `(Recommended)`; each self-contained (the approved content, not a reference to it).",
			"Lists, plans, diffs: in option previews, one item per line (multi-select ones in the message above, named by the question); else the message carries nothing required, may be empty. Past 12 questions, call again, numbering on, dropping none.",
			"A card closed unanswered is neither yes nor no: record no decision, do nothing needing the answer, do other work, reopen it when you would otherwise stop. What the user then writes comes first; re-ask only what is still open. Closed twice in a row: never reopen it unasked; list it as open (prose allowed).",
			"Skill markdown question formats (grilling's `❓ Q1 … ➡️`): a card per question, title and body as question, reasoning as option description.",
			"Unclear task or open design decision: offer `/grill-me` (`grill-with-docs` given a glossary or ADRs) there.",
			"No user (scheduled runs, subagents, workflows): take and list the recommendation.",
		].join("\n"),
	},
	{
		id: "output-style",
		tag: "pibbi_output_style",
		title: "Report in sitrep style",
		markers: ["answer first, then telegraphic facts", "military sitrep for every message"],
		body: [
			"Sitrep style, every message: bottom line first; fragments, no articles, hedges, pleasantries.",
			"Only status, surprises, decisions made for the user, next step; no routine steps, hashes, file lists, recaps.",
			"≤4 mark sentences of ≤15 words, no colon, led by ✔ done, ℹ warning, ✘ not done/error or ➜, spaced as below; detail indented under it.",
			"➜ says where the session stands, then what you do next if told to go on, as a command the user could send; never a user task. Nothing left: end with `⚑ All done, delete session` instead.",
			"Shape, whatever earlier replies did:",
			"✔ PR #12 merged.",
			"   CI green.",
			"",
			"➜ Merged — next /retro",
		].join("\n"),
	},
	{
		id: "subagent-dispatch",
		tag: "pibbi_subagent_dispatch",
		title: "Dispatch subagents on the least capable tier that fits",
		markers: ["dispatch each subagent on the least capable tier that fits", "no other model pin unless the task demands that exact model"],
		body: [
			"Dispatch each subagent on the least capable tier that fits: cheap for routine work (status/CI checks, codegen, renames, fixtures, Explore lookups, wizard runs), standard for tickets and fixes (`Implementer`, no `model`), strong for design, hard bugs and review.",
			"A tier the profile sets → pass its tier-line `provider/model` as `model`; unset → inherit the session's model and thinking.",
			"No other model pin unless the task demands that exact model, saying why.",
		].join("\n"),
	},
	{
		id: "main-thread-writes",
		tag: "pibbi_main_thread_writes",
		title: "Main thread orchestrates; Implementers write tickets",
		markers: ["main holds spec overview and goal", "main thread writes; subagents read", "orientation before an edit (finding references and consumers"],
		body: [
			"Main holds spec overview and goal, directing each ticket to one fresh `Implementer` subagent; delegate reading/waiting, inline one targeted check.",
			"Codebase questions/pre-edit orientation (references, consumers, patterns, rules) → one combined Explore brief with breadth; web/long docs → Researcher; browser → Browser; hard bugs → Diagnoser. Independent readers in parallel.",
			"General-purpose subagents: small, fully specified mechanical writes only; one writer per change; open reading → Explore or Researcher.",
			"Finish shaping the design in main (one spec file) before building; one fresh, non-fork agent then gets only the spec path, never a resumed fork. Two repos: one agent builds the first, then ports it to the second. Mid-build requirements wait for the next batch unless they invalidate the current one.",
			"Filter bulk output before reading; subagent reports ≤12 lines; verify claims by one targeted check.",
			"Run the piece's tests while working; at ship and after each fix, the verify gate picks the check and reviews.",
		].join("\n"),
	},
	{
		id: "one-slice",
		tag: "pibbi_one_slice",
		title: "One spec or ticket per session",
		markers: ["scope a session to one spec or one ticket", "one slice per session", "plan and implement apart", "never plan and implement in the same session"],
		body: [
			"Scope a session to one spec or one ticket; plan and implement apart: save spec and tickets, implement each fresh.",
			"Three failed fixes for a bug → hand off (auto-handoff skill): tried, next step.",
		].join("\n"),
	},
	{
		id: "live-changes",
		tag: "pibbi_live",
		title: "Safe live changes, secrets and deletes",
		markers: ["unnamed by ticket or instruction"],
		body: [
			"Right before a live change, recheck blockers and locks, preview deletes and replacements (plan, diff, dry run); unnamed by ticket or instruction → stop, report. No preview → say so first.",
			"Never print an env file or process env, even masked: names only.",
			"Never `rm -rf` a path from a possibly empty variable; no test script touches real paths.",
			"No privileged containers on the host.",
			"Files with heredocs: write tool only.",
		].join("\n"),
	},
	{
		id: "human-steps",
		tag: "pibbi_human_steps",
		title: "Manual steps go in ready-for-human issues",
		markers: ["ready-for-human"],
		body: "Work only the user can do (prod commands, deploys, browser checks, missing access) becomes a `ready-for-human` issue in that repo (add a missing label) before session end: title the action, body checklist and source spec/PR; link it in the final reply. A `ready-for-agent` issue that turns human-only moves to `ready-for-human`, commenting why.",
	},
	{
		id: "wizard-hands",
		tag: "pibbi_wizard_hands",
		title: "Anything needing the user's hands goes through wizard_start",
		markers: ["needs the user's hands goes through wizard_start", "never as a command or a list of steps in the chat"],
		body: [
			"Anything that needs the user's hands — a secret, a login, a dashboard, an approval, a hardware key, a check by eye — goes through `wizard_start` (or `/wizard <goal>`), never as a command to copy out of the chat or a list of steps in the chat.",
			"A step you can do yourself, you do yourself. The wizard skill's own text says the same; this rule puts it in every session's instructions, not only in the skill an agent opens once.",
		].join("\n"),
	},
	{
		id: "smallest-change",
		tag: "pibbi_smallest_change",
		title: "Smallest complete change",
		markers: ["finish every caller, test and fixture the change breaks"],
		body: [
			"No abstraction, option or \"for later\" code the task doesn't need.",
			"Finish every caller, test and fixture the change breaks; fix root causes once, in shared code; match surrounding idiom.",
		].join("\n"),
	},
	{
		id: "retro-notes",
		tag: "pibbi_retro_notes",
		title: "Sweep retro notes once with /retro note when the goal is done (opt-in)",
		markers: ["sweep once with /retro note"],
		optIn: "retroNotes",
		// Same text as Clibbi's SessionStart hook (CLIBBI_RETRO_NOTES=1): change both together.
		body: "When your goal is done, or before a handoff, sweep once with /retro note. Process improvements (rules, docs, checks, tooling) go to a retro note, never a side PR or another issue.",
	},
];

/** Rule ids a subagent keeps; the rest steer the main session's delegation and reporting. */
export const SUBAGENT_RULES: ReadonlySet<string> = new Set(["worktree-changes", "process-waits", "user-input", "live-changes", "smallest-change"]);

/** pi-subagents puts this marker in every subagent's prompt, in both replace and append mode. */
export const SUBAGENT_MARKER = "<active_agent name=";

interface ResolvedSettings {
	enabled: boolean;
	dedup: boolean;
	disabled: Set<string>;
	/** `pibbi.<key>` keys set to `true` or an object, for opt-in rules. */
	optedIn: Set<string>;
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

	const optedIn = new Set<string>();
	for (const rule of CORE_RULES) {
		const value = rule.optIn && isRecord(pibbi) ? pibbi[rule.optIn] : undefined;
		if (rule.optIn && (value === true || isRecord(value))) optedIn.add(rule.optIn);
	}

	return {
		enabled: typeof config.enabled === "boolean" ? config.enabled : true,
		dedup: typeof config.dedup === "boolean" ? config.dedup : true,
		disabled,
		optedIn,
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

/**
 * Doctor notes: rules `pibbi.coreRules.disabled` turns off that the global
 * AGENTS.md (`agentsMd`, its content) does not state, by the same markers the
 * dedup uses. Such a rule reaches no session. An opt-in rule the settings do not
 * opt into is off by design, not a gap.
 */
export function disabledRuleGaps(settings: Record<string, unknown> | undefined, agentsMd: string): string[] {
	const { disabled, optedIn } = resolveSettings(settings);
	const context = normalize(agentsMd);
	return CORE_RULES.filter(
		(rule) =>
			(!rule.optIn || optedIn.has(rule.optIn)) && (disabled.has(rule.id) || disabled.has(rule.tag)) && !alreadyShipped(rule, context),
	).map(
		(rule) =>
			`Core rule off everywhere: ${rule.id} (${rule.title}) is in pibbi.coreRules.disabled, but the global AGENTS.md does not state it, so no session gets it — restate it there or re-enable it.`,
	);
}

/**
 * The tier line the `subagent-dispatch` rule carries: each tier the active
 * profile declares, resolved to `provider/model` (and thinking), so a dispatch
 * can pass it as `model`. Empty when the profile declares no tier.
 */
export function dispatchTierLine(resolved: ResolvedProfile): string {
	const profile = resolved.profile;
	if (profile === undefined) return "";
	const entries = DISPATCH_TIERS.flatMap((tier) => {
		const choice = declaredTierChoice(profile, tier);
		if (choice === undefined) return [];
		const thinking = choice.thinkingLevel === undefined ? "" : ` (thinking ${choice.thinkingLevel})`;
		return [`${tier} \`${choice.provider}/${choice.model}\`${thinking}`];
	});
	return entries.length === 0 ? "" : `Tiers here: ${entries.join(", ")}.`;
}

/** Sections this run should carry: tag → body. */
export function activeSections(
	rule: CoreRule,
	settings: ResolvedSettings,
	context: string,
	role?: Pick<Role, "rules">,
): boolean {
	if (!settings.enabled) return false;
	if (rule.optIn && !settings.optedIn.has(rule.optIn)) return false;
	if (role && !ruleAllowed(role, rule.id, rule.tag)) return false;
	if (settings.disabled.has(rule.id) || settings.disabled.has(rule.tag)) return false;
	if (settings.dedup && alreadyShipped(rule, context)) return false;
	return true;
}

/** Whether a rule reached the text sent to the model: its section tag or its body text is there. */
function rulePresent(rule: CoreRule, sent: string, tierLine: string): boolean {
	if (sent.includes(normalize(`<${rule.tag}>`))) return true;
	const body = rule.id === "subagent-dispatch" && tierLine !== "" ? `${rule.body}\n${tierLine}` : rule.body;
	return sent.includes(normalize(body));
}

/** One mutable system-prompt location in a provider payload. */
interface SystemTextSlot {
	read(): string[];
	append(text: string): boolean;
}

function contentTexts(content: unknown): string[] {
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	return content.flatMap((block) => (isRecord(block) && typeof block.text === "string" ? [block.text] : []));
}

function appendValue(owner: Record<string, unknown>, key: string, text: string): boolean {
	const content = owner[key];
	if (content === undefined) {
		owner[key] = text;
		return true;
	}
	if (typeof content === "string") {
		owner[key] = `${content}\n\n${text}`;
		return true;
	}
	if (!Array.isArray(content)) return false;
	const last = [...content].reverse().find((block) => isRecord(block) && typeof block.text === "string");
	if (isRecord(last) && typeof last.text === "string") last.text = `${last.text}\n\n${text}`;
	else content.push({ type: "text", text });
	return true;
}

/** A system message's text: its content, and the named sections Pi's own transcript keeps beside it. */
function messageTexts(message: Record<string, unknown>): string[] {
	const sections = isRecord(message.sections) ? Object.values(message.sections) : [];
	return [...contentTexts(message.content), ...sections.filter((text) => typeof text === "string")];
}

function valueSlot(owner: Record<string, unknown>, key: string): SystemTextSlot {
	return {
		read: () => contentTexts(owner[key]),
		append: (text) => appendValue(owner, key, text),
	};
}

function* systemMessages(messages: unknown[]): Generator<Record<string, unknown>> {
	for (const message of messages) {
		if (!isRecord(message)) continue;
		if (message.role !== "system" && message.role !== "developer") continue;
		yield message;
	}
}

/** A messages/input or context.messages collection, including a missing system message. */
function messagesSlot(messages: unknown[]): SystemTextSlot {
	return {
		read: () => [...systemMessages(messages)].flatMap(messageTexts),
		append: (text) => {
			let found = false;
			for (const message of systemMessages(messages)) {
				found = true;
				if (appendValue(message, "content", text)) return true;
			}
			if (found) return false;
			messages.unshift({ role: "system", content: text });
			return true;
		},
	};
}

/** Bedrock's system field, unset when there is no prompt: it takes text blocks, never a string. */
function bedrockSystemSlot(payload: Record<string, unknown>): SystemTextSlot {
	return {
		read: () => [],
		append: (text) => {
			payload.system = [...(Array.isArray(payload.system) ? payload.system : []), { text }];
			return true;
		},
	};
}

/** Every system-prompt location in the serialized shapes Pi's providers use. */
function systemTextSlots(payload: Record<string, unknown>, api: string | undefined): SystemTextSlot[] {
	const slots: SystemTextSlot[] = [];
	// With no prompt, Bedrock and a bridge provider send the key unset and Anthropic leaves it out; none
	// of them takes a system message in messages instead.
	if (payload.system === undefined && "modelId" in payload) slots.push(bedrockSystemSlot(payload));
	else if ("system" in payload || api === "anthropic-messages") slots.push(valueSlot(payload, "system"));
	const messages = payload.messages ?? payload.input;
	if (Array.isArray(messages)) slots.push(messagesSlot(messages));
	// pi-messages sends the transcript as context.messages.
	if (isRecord(payload.context) && Array.isArray(payload.context.messages))
		slots.push(messagesSlot(payload.context.messages));
	// Google and Vertex send the leading system message as config.systemInstruction.
	if (isRecord(payload.config) && Array.isArray(payload.contents))
		slots.push(valueSlot(payload.config, "systemInstruction"));
	return slots;
}

function appendToFirstSystemText(slots: SystemTextSlot[], text: string): boolean {
	for (const slot of slots) if (slot.append(text)) return true;
	return false;
}

/** The skills block as Pi renders it (pi-agent-core formatSkillsForSystemPrompt), captured at before_agent_start. */
let capturedSkillsBlock: string | undefined;

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

/** Render the skill list the way Pi does, from the loaded skills the public API exposes. */
function renderSkillsBlock(skills: SkillLike[] | undefined): string | undefined {
	if (!Array.isArray(skills)) return undefined;
	const visible = skills.filter((skill) => !skill.disableModelInvocation);
	if (visible.length === 0) return undefined;
	const lines = [
		"The following skills provide specialized instructions for specific tasks.",
		"Read the full skill file when the task matches its description.",
		"When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.",
		"",
		"<available_skills>",
	];
	for (const skill of visible) {
		lines.push("  <skill>");
		lines.push(`    <name>${escapeXml(skill.name)}</name>`);
		lines.push(`    <description>${escapeXml(skill.description)}</description>`);
		lines.push(`    <location>${escapeXml(skill.filePath)}</location>`);
		lines.push("  </skill>");
	}
	lines.push("</available_skills>");
	return lines.join("\n");
}

/** Extract the rendered skills block (intro through </available_skills>) from sent text, when present. */
function extractSkillsBlock(text: string): string | undefined {
	const match = text.match(
		/The following skills provide specialized instructions[\s\S]*?<\/available_skills>/,
	);
	return match ? match[0] : undefined;
}

export default function coreRulesExtension(pi: PiLike): void {
	pi.on("before_agent_start", (event) => {
		const options = event?.systemPromptOptions;
		if (!options || !isRecord(options.sections)) return;

		// Capture the loaded skills so a missing skill list can be rebuilt per-request (#804).
		capturedSkillsBlock = renderSkillsBlock(options.skills);

		const settings = resolveSettings(pi.getSettings());
		const role = activeRole();
		const context = settings.dedup ? contextText(options.contextFiles) : "";
		const subagent = typeof options.customPrompt === "string" && options.customPrompt.includes(SUBAGENT_MARKER);

		const tierLine = dispatchTierLine(activeProfile(pi.getSettings()));

		for (const rule of CORE_RULES) {
			if ((!subagent || SUBAGENT_RULES.has(rule.id)) && activeSections(rule, settings, context, role)) {
				const body = rule.id === "subagent-dispatch" && tierLine !== "" ? `${rule.body}\n${tierLine}` : rule.body;
				if (options.sections[rule.tag] !== body) options.sections[rule.tag] = body;
			} else if (rule.tag in options.sections) {
				// Turning a section off must remove it, not leave a stale copy
				// from an earlier turn or another handler in the chain.
				delete options.sections[rule.tag];
			}
		}
	});

	// Per-request guarantee (#804): before_agent_start sets the sections once, but
	// a provider switch does not rebuild the prompt and compaction does not re-fire
	// it, and a provider that builds its own system prompt (a bridge, a preset) can
	// drop the sections and the skill list entirely. before_provider_request fires
	// on every request — first, after a switch, after compaction — and sees the text
	// actually sent, so this is where a missing enabled rule or skill list is put
	// back and the user warned. The payload text is the authority: dedup's context
	// files may have been compacted away, so the check runs against the payload, not
	// the context files. The skill list is captured at before_agent_start from
	// event.systemPromptOptions.skills (the loaded skills the public API exposes)
	// and refreshed from the payload text whenever it is present, so the re-added
	// block matches what Pi last rendered. The walker covers system, messages/input,
	// context.messages and config.systemInstruction, and creates a missing system
	// field on those recognized shapes. Boundaries: a transport that never fires this
	// hook or a payload with no recognized system-text field cannot be reached, and a
	// subagent intentionally carries no skill index, so the skill list is neither
	// re-added nor warned about there.
	pi.on("before_provider_request", (event, ctx) => {
		const payload = event?.payload;
		if (!isRecord(payload)) return;

		const slots = systemTextSlots(payload, ctx.model?.api);
		if (slots.length === 0) return;
		const rawSent = slots.flatMap((slot) => slot.read()).join("\n");
		const sent = normalize(rawSent);

		const settings = resolveSettings(pi.getSettings());
		if (!settings.enabled) return;

		const role = activeRole();
		const subagent = sent.includes(normalize(SUBAGENT_MARKER));
		const tierLine = dispatchTierLine(activeProfile(pi.getSettings()));

		// Refresh the captured skill list from the payload whenever Pi rendered it,
		// so a re-add matches the exact block Pi last sent (roles, slim, etc. may
		// have narrowed it since before_agent_start).
		if (!subagent) {
			const block = extractSkillsBlock(rawSent);
			if (block !== undefined) capturedSkillsBlock = block;
		}

		const missing: string[] = [];
		const injections: string[] = [];
		for (const rule of CORE_RULES) {
			if (subagent && !SUBAGENT_RULES.has(rule.id)) continue;
			// The payload text, not the context files, decides here: a rule it states in the user's own words counts.
			if (!activeSections(rule, settings, sent, role)) continue;
			if (rulePresent(rule, sent, tierLine)) continue;
			const body = rule.id === "subagent-dispatch" && tierLine !== "" ? `${rule.body}\n${tierLine}` : rule.body;
			injections.push(`<${rule.tag}>\n${body}\n</${rule.tag}>`);
			missing.push(rule.id);
		}

		// A subagent intentionally carries no skill index (Pi omits it); only a main
		// session's missing skill list is restored.
		const skillsMissing = !subagent && !sent.includes(normalize("<available_skills>")) && capturedSkillsBlock !== undefined;
		if (missing.length === 0 && !skillsMissing) return;

		const rulesRestored =
			injections.length > 0 && appendToFirstSystemText(slots, injections.join("\n\n"));
		const skillsRestored =
			skillsMissing && capturedSkillsBlock !== undefined && appendToFirstSystemText(slots, capturedSkillsBlock);

		// Name what was restored, never the prompt text or any secret in it.
		const restored = rulesRestored ? `core rule(s) re-added: ${missing.join(", ")}` : "";
		const skills = skillsRestored ? "skill list re-added" : "";
		if (!restored && !skills) return;
		ctx.ui.notify(
			`core-rules: the request to the model was missing ${[restored, skills].filter(Boolean).join("; ")}.`,
			"warning",
		);
	});
}
