/**
 * The protected parts (GLOSSARY.md): never suggested for removal because they are little used. This is the one list of
 * them. Ids are the setup report's, `<kind>:<name>`; `*` stands for any text.
 *
 * Every part was reviewed: it is protected here, with its reason, or named in REMOVABLE. Doubt means protected, so a
 * skill, prompt, agent type, extension, tool, rule, guard or setting in neither is protected too: a new part, and a part
 * of a repo this public list may not name. An MD file is protected by the patterns alone.
 */
export const PROTECTED: Array<{ reason: string; parts: string[] }> = [
	{
		reason: "a safety rule: the always-on rules and prompt sections, which accepted decisions require",
		parts: ["rule:*", "md:*AGENTS.md", "md:*CLAUDE.md"],
	},
	{ reason: "a guard: it blocks or corrects a call that does harm", parts: ["guard:*"] },
	{
		reason: "a safety guard",
		parts: ["extension:verify-gate", "extension:review-push-guard", "extension:herr-nilsson-guard", "extension:drain", "extension:agent-slots", "skill:git-guardrails-claude-code", "skill:omarchy"],
	},
	{
		reason: "incident and recovery: it finds what went wrong or brings work back",
		parts: [
			"tool:dbg_*", "tool:vcc_recall", "tool:session_search", "tool:memory_*", "tool:mcp", "tool:mcp__*", "tool:handoff_session",
			"extension:pi-dap", "extension:pi-mcp-adapter", "extension:pi-vcc", "extension:pi-hermes-memory", "extension:session-state", "extension:auto-continue",
			"extension:restart-quit", "extension:rewind", "extension:resume-picker", "extension:handoff", "extension:queued-messages", "extension:session-tmp",
			"skill:diagnosing-bugs", "skill:handoff", "skill:auto-handoff", "skill:stop-local", "skill:omarchy-diagnose-crash",
			"agent:Diagnoser",
			"md:*runbook*", "md:*incident*", "md:*recover*", "md:*restore*", "md:*backup*", "md:*secur*", "md:*deploy*", "md:*FAILURES*", "md:*CLEANUP*",
		],
	},
	{
		reason: "the check before work lands, which accepted decisions require",
		parts: [
			"tool:verify_gate", "tool:task_done", "tool:lsp_diagnostics", "extension:pi-lsp",
			"skill:code-review", "skill:shippediduda", "skill:spec-branch", "skill:merge-train", "skill:tdd", "skill:pr", "skill:setup-pre-commit",
			"agent:StandardsReviewer", "agent:SpecReviewer", "agent:CombinedReviewer", "agent:CorrectnessReviewer", "agent:LightReviewer", "agent:Verifier",
		],
	},
	{
		reason: "no session or subagent works without it",
		parts: [
			"tool:bash", "tool:read", "tool:edit", "tool:write", "tool:grep", "tool:find", "tool:ls", "tool:enable_tools", "tool:StructuredOutput",
			"tool:Agent", "tool:get_subagent_result", "tool:steer_subagent", "tool:role_session",
			"extension:pibbi", "extension:core-rules", "extension:slim", "extension:subagents", "extension:roles", "extension:profiles", "extension:host-setup", "extension:skill-commands", "extension:forge-path",
		],
	},
	{
		reason: "an accepted decision requires it: how the user is asked, work is coordinated and code is delegated",
		parts: [
			"tool:ask_user_question", "tool:wizard_*", "extension:rpiv-ask-user-question", "extension:wizard", "extension:nilsson-inbox", "extension:herr-nilsson-board", "extension:context-nudge", "extension:rollout",
			"skill:herr-nilsson", "skill:wizard", "skill:domain-modeling", "skill:issue-tracker",
			"agent:Explore", "agent:Implementer",
			"md:*docs/adr/*", "md:*specs/*", "md:*GLOSSARY*.md", "md:*docs/agents/*", "md:*skills/pibbi/*", "md:*docs/RELEASE.md", "md:*THIRD-PARTY.md",
		],
	},
	{
		reason: "accounts, providers, access or what runs on the user's behalf",
		parts: [
			"extension:claude-account", "extension:pi-opencode-go-rotation", "extension:last-model",
			"setting:*pibbi.*", "setting:default*", "setting:enabledModels", "setting:extensions", "setting:packages", "setting:selfUpdateCommand", "setting:compaction.*",
		],
	},
	{
		reason: "the retro itself and the evidence it judges from: changing it needs a yes",
		parts: ["extension:usage-stats", "skill:retro", "prompt:retro"],
	},
];

/** Reviewed and not protected: these may be suggested for removal, under retro-removals.ts's rules. */
export const REMOVABLE: string[] = [
	...["jev", "todo", "skill_manage", "SubagentWorkflow", "web_search", "web_fetch", "web_enable", "get_search_content", "fetch_content", "generate_image", "lsp_rename", "lsp_references", "lsp_definition", "lsp_hover", "lsp_symbols", "chrome_*"].map((name) => `tool:${name}`),
	...["jev", "pi-chrome", "chrome-defaults", "pi-btw", "rpiv-todo", "web-access", "status-icons", "copy-last", "tool-rows", "bang-panel", "warning-box", "wrap-75", "slash-arg-hint", "hide-thinking", "task-name", "pi-starship"].map((name) => `extension:${name}`),
	...[
		"ask-matt", "codebase-design", "grill-with-docs", "implement", "implement-spec", "improve-codebase-architecture", "prototype", "research", "to-spec", "to-tickets",
		"triage", "wayfinder", "setup-matt-pocock-skills", "chief-of-staff", "claude-handoff", "loop-me", "setup-ts-deep-modules", "software-factory", "writing-beats",
		"writing-fragments", "writing-shape", "writing-for-agents", "perfect-docs", "migrate-to-shoehorn", "scaffold-exercises", "grill-me", "grilling", "teach",
		"to-questionnaire", "wait-what", "catch", "spin-up-local", "btw", "omarchy-browser", "omarchy-computer", "omarchy-contribute", "omarchy-make-app",
		"omarchy-make-game", "omarchy-make-plugin", "omarchy-make-theme", "omarchy-phone",
	].map((name) => `skill:${name}`),
	...["implement-spec", "implement", "spec-n-ticket", "to-spec", "triage"].map((name) => `prompt:${name}`),
	...["Researcher", "Browser"].map((name) => `agent:${name}`),
	...["theme", "hideThinkingBlock", "quietStartup", "collapseChangelog", "doubleEscapeAction", "enableSkillCommands", "followUpMode", "steeringMode", "tuiMode", "radiusIntroShown", "lastChangelogVersion", "extensionChangelogVersions"].map((name) => `setting:${name}`),
];

export const NOT_REVIEWED = "not reviewed, and doubt means protected";

const matches = (id: string) => (pattern: string) => new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^$()[\]{}|\\]/g, "\\$&")).join(".*")}$`, "i").test(id);

/** Why the part `id` is protected; undefined when it is not. */
export function protectedReason(id: string): string | undefined {
	const listed = PROTECTED.find((group) => group.parts.some(matches(id)));
	if (listed) return listed.reason;
	return id.startsWith("md:") || REMOVABLE.some(matches(id)) ? undefined : NOT_REVIEWED;
}
