/**
 * Pibbi roles: `/role` rotates to the next role, `/role <name>` picks one,
 * `/role list` shows them all. Role files and the selection model live in
 * `role-config.ts`.
 *
 * The active role shapes the session:
 *
 *   - **Tools** — its `tools:` patterns and the tool families of the Pibbi
 *     extensions it turns off (`lsp_*`, `dbg_*`, `jev`) are removed with
 *     `setActiveTools`. Tools present at session start, or added later (pi-chrome
 *     after `/chrome authorize`), come back on a switch to a role that keeps them.
 *   - **Thinking** — an optional `thinkingLevel` overrides the profile's level;
 *     switching to a role without one puts the level from before it back.
 *     The manifest loads this extension after `profiles.ts`, so at session
 *     start the role and a `/role-session` carry act on the profile, not under it.
 *   - **Prompt** — each run appends the role body, drops its `sections:` (again
 *     at request time, since package sections are added after this hook) and
 *     drops the Pibbi skills it does not select. `context: minimal` also drops
 *     the repo's own context files (agent-dir ones stay) and every unlisted
 *     non-Pibbi skill.
 *   - **Commands** — a `/skill:` or Pibbi prompt template outside the role is
 *     answered with a note instead of expanding.
 *   - Core-rule sections and the status icons read the same role
 *     (`core-rules.ts`, `status-icons.ts`); the footer shows it (`pibbi-role`, dim).
 *
 * The chosen role is sticky per person (`<agent-dir>/role-state.json`). A
 * `/role-session` (tool `role_session`) starts a clean session from a file with
 * a role pinned to it instead: the sticky file stays as it was, and a
 * `pibbi-session-role` entry keeps the pin on resume. Its model and thinking
 * floor are applied first; when they fail, no role is pinned and the new session
 * gets no kickoff. Context handoffs are not this: they go through
 * `handoff_session`.
 *
 * Run directly (`node --experimental-strip-types extensions/roles.ts [repo]`)
 * it checks a repo's role files and exits non-zero on a problem, for CI.
 */

import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
	activeRole,
	applyFloor,
	carryFailure,
	defaultRole,
	extensionEnabled,
	higherLevel,
	LEVELS,
	loadRoles,
	matchesPattern,
	migrateRoleSetting,
	parseRoleSessionArgs,
	promptAllowed,
	readStickyRole,
	roleProblems,
	roleSessionCarry,
	roleSessionCommand,
	sessionRole,
	SESSION_ROLE,
	setActiveRole,
	setRoleSessionCarry,
	setRoleSwitcher,
	skillAllowed,
	writeStickyRole,
	type Role,
	type RoleSessionCarry,
	type ThinkingLevel,
} from "./role-config.ts";
import { pibbiSettings, isRecord } from "./settings-file.ts";

/** This package's root: the extension lives in `extensions/` beside `skills/`. */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_ROOT = path.join(PACKAGE_ROOT, "skills");
const PROMPTS_ROOT = path.join(PACKAGE_ROOT, "prompts");

/** Tool patterns owned by the bundled extensions a role can turn off. */
const TOOL_GROUPS: Array<{ extension: string; pattern: string }> = [
	{ extension: "lsp", pattern: "lsp_*" },
	{ extension: "dap", pattern: "dbg_*" },
	{ extension: "jev", pattern: "jev" },
];

interface PiCommand {
	name: string;
	source: string;
	sourceInfo?: { path?: string };
}

interface Model {
	provider: string;
	id: string;
}

interface Ui {
	notify(message: string, level?: "info" | "warning" | "error"): void;
	setStatus?(key: string, value: string | undefined): void;
	theme?: { fg(color: string, text: string): string };
}

interface SessionContext {
	cwd: string;
	hasUI?: boolean;
	ui: Ui;
	model?: Model;
	modelRegistry: { find(provider: string, id: string): Model | undefined; getAvailable(): Model[] };
	sessionManager: {
		getEntries(): { type: string; customType?: string; data?: unknown }[];
		getSessionFile?(): string | undefined;
	};
}

interface CommandContext extends SessionContext {
	waitForIdle(): Promise<void>;
	newSession(options: { parentSession?: string; withSession: (next: { ui: Ui; sendUserMessage(text: string): Promise<void> }) => Promise<void> }): Promise<unknown>;
}

interface PromptOptions {
	appendSystemPrompt?: string;
	sections?: Record<string, string>;
	contextFiles?: { path: string }[];
	skills?: { name?: string; filePath?: string }[];
}

/** The host surface this extension uses. */
export interface RolePi {
	on(event: string, handler: (...args: any[]) => unknown): void;
	registerCommand(name: string, command: { description: string; handler: (args: string, ctx: CommandContext) => Promise<void> }): void;
	registerTool(tool: Record<string, unknown>): void;
	getActiveTools(): string[];
	setActiveTools(names: string[]): void;
	appendEntry(customType: string, data: unknown): void;
	setModel(model: never): Promise<boolean>;
	getThinkingLevel(): string;
	setThinkingLevel(level: never): void;
	sendUserMessage(text: string, options?: Record<string, unknown>): void;
	getSettings(): Record<string, unknown>;
	getCommands?(): PiCommand[];
}

/**
 * The path `filePath` relative to `root`, as segments, when it lives inside it.
 * Resolved first: a symlinked install reports either form.
 */
function insideRoot(root: string, filePath: unknown): string[] | undefined {
	if (typeof filePath !== "string" || filePath === "") return undefined;
	const relative = path.relative(root, path.resolve(filePath));
	if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
	return relative.split(path.sep);
}

/** A skill this package ships: `skills/<suite>/<name>/SKILL.md`. */
function ownedSkill(filePath: unknown): { suite: string; name: string } | undefined {
	const segments = insideRoot(SKILLS_ROOT, filePath);
	if (!segments || segments.length < 2) return undefined;
	return { suite: segments[0], name: segments[1] };
}

/** A prompt template this package ships, by file path. */
function ownedPrompt(filePath: unknown): { name: string } | undefined {
	const segments = insideRoot(PROMPTS_ROOT, filePath);
	if (!segments || segments.length < 1) return undefined;
	return { name: path.parse(segments[segments.length - 1]).name };
}

/** True when `filePath` lives inside the project (worktree) rooted at `cwd`. */
function isProjectFile(cwd: string, filePath: string): boolean {
	return path.resolve(filePath).startsWith(path.resolve(cwd) + path.sep);
}

/** Every tool pattern the role removes: its own, plus the families of extensions it turns off. */
function removedTools(role: Role): string[] {
	return [...role.removeTools, ...TOOL_GROUPS.filter((group) => !extensionEnabled(role, group.extension)).map((group) => group.pattern)];
}

function describe(role: Role, active?: Role, fallback?: Role): string {
	const marks = [role.name === active?.name ? "active" : undefined, role.name === fallback?.name ? "default" : undefined].filter(Boolean);
	const bits = [`${role.context} context`, role.thinkingLevel ? `thinking ${role.thinkingLevel}` : undefined];
	const tools = removedTools(role).length;
	if (tools > 0) bits.push(`${tools} tool rules`);
	return `${role.name}${marks.length > 0 ? ` (${marks.join(", ")})` : ""} — ${bits.filter(Boolean).join(", ")}${role.description ? ` · ${role.description}` : ""}`;
}

/**
 * Publish the footer status: the active role, dim. Silent where there is
 * nothing to publish on: a headless session, a stub without `setStatus`, or a
 * stale context whose session was replaced.
 */
function showRoleStatus(ctx: { hasUI?: boolean; ui: Ui } | undefined, role: Role): void {
	if (ctx === undefined || ctx.hasUI === false || ctx.ui.setStatus === undefined) return;
	try {
		ctx.ui.setStatus("pibbi-role", ctx.ui.theme?.fg?.("dim", role.name) ?? role.name);
	} catch {} // a stale context whose session was replaced
}

/** The warning for the retired `pibbi.roles` settings, or undefined. */
function settingsRolesWarning(settings: Record<string, unknown>): string | undefined {
	const configured = pibbiSettings(settings).roles;
	if (!isRecord(configured) || Object.keys(configured).length === 0) return undefined;
	const files = Object.keys(configured)
		.map((name) => `roles/${name}.md`)
		.join(", ");
	return `pibbi.roles is no longer read: roles are files now. Move each into ~/.pi/agent/${files} (see the Pibbi README, Roles).`;
}

export default function rolesExtension(pi: RolePi): void {
	let roles: Role[] = [];
	let toolsAtStart: string[] = [];
	let baseAppend: string | undefined;
	/** True when a handoff pinned the role to this session. */
	let pinned = false;
	let sessionCtx: SessionContext | undefined;
	/** The level before a role's `thinkingLevel` replaced it; restored when a role without one follows. */
	let baseThinking: string | undefined;
	let roleThinking = false;

	const byName = (name: string | undefined): Role | undefined => roles.find((role) => role.name === name?.toLowerCase());

	function apply(role: Role, ctx: SessionContext | undefined, sticky: boolean): void {
		setActiveRole(role);
		if (role.thinkingLevel) {
			if (!roleThinking) baseThinking = pi.getThinkingLevel();
			pi.setThinkingLevel(role.thinkingLevel as never);
			roleThinking = true;
		} else if (roleThinking) {
			if (baseThinking) pi.setThinkingLevel(baseThinking as never);
			roleThinking = false;
		}
		const current = pi.getActiveTools();
		// Union with current: tools added after start (pi-chrome) survive a switch.
		const removed = removedTools(role);
		const next = [...new Set([...toolsAtStart, ...current])].filter((tool) => !matchesPattern(tool, removed));
		if (next.join() !== current.join()) pi.setActiveTools(next);
		if (sticky && !writeStickyRole(role.name)) ctx?.ui.notify(`Role ${role.name} applies now, but could not be saved for the next start.`, "warning");
		showRoleStatus(ctx, role);
	}

	/** `/role <name>`: switch, persist, and move a handoff pin so resuming keeps it. */
	function switchTo(role: Role, ctx: SessionContext | undefined): void {
		apply(role, ctx, true);
		if (pinned) pi.appendEntry(SESSION_ROLE, { role: role.name });
	}

	setRoleSwitcher((name) => {
		const role = byName(name);
		if (!role) return false;
		switchTo(role, sessionCtx);
		return true;
	});

	pi.registerCommand("role", {
		description: "Switch role: /role rotates, /role <name> picks, /role list shows all",
		handler: async (args, ctx) => {
			const active = activeRole();
			const wanted = (args ?? "").trim().toLowerCase();
			if (wanted === "list") {
				const problems = roleProblems(roles);
				const lines = roles.map((role) => describe(role, active, defaultRole(roles)));
				if (problems.length > 0) lines.push("", "Problems:", ...problems.map((problem) => `  ${problem}`));
				ctx.ui.notify(lines.join("\n"), "info");
				return;
			}
			const current = active ? roles.findIndex((role) => role.name === active.name) : -1;
			const role = wanted ? byName(wanted) : roles[(current + 1) % roles.length];
			if (!role) {
				ctx.ui.notify(`Unknown role "${wanted}". Available: ${roles.map((candidate) => candidate.name).join(", ")}`, "error");
				return;
			}
			switchTo(role, ctx);
			ctx.ui.notify(`Role: ${describe(role)}`, "info");
		},
	});

	pi.registerCommand("role-session", {
		description: "Start a clean session from a file with a pinned role: /role-session [--role r] [--model m] [--thinking t] <file> [focus]",
		handler: async (args, ctx) => {
			const { doc, focus, error, ...carry } = parseRoleSessionArgs(args);
			if (!doc || error) {
				ctx.ui.notify(`${error ? `${error}. ` : ""}Usage: /role-session [--role r] [--model m] [--thinking t] <file> [focus]`, "error");
				return;
			}
			const text = `Read ${doc} and continue the work it describes.${focus ? ` Focus: ${focus}` : ""}`;
			await ctx.waitForIdle();
			setRoleSessionCarry(carry);
			try {
				await ctx.newSession({
					parentSession: ctx.sessionManager.getSessionFile?.(),
					withSession: async (next) => {
						const failed = carryFailure(roleSessionCarry());
						setRoleSessionCarry(undefined);
						if (failed) return next.ui.notify(failed, "error");
						await next.sendUserMessage(text);
					},
				});
			} finally {
				setRoleSessionCarry(undefined);
			}
		},
	});

	// Tools cannot start a session, so the tool ends the run and agent_settled runs the command.
	let pendingSession: string | undefined;
	pi.registerTool({
		name: "role_session",
		label: "Role Session",
		description:
			"Replace this session with a clean one in the same window, pinned to a role, model and thinking floor, that reads a file and continues. Not for context handoffs.",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "Absolute path of the file to continue from" },
				focus: { type: "string", description: "What the next session does first" },
				role: { type: "string", description: "Role pinned to the new session only" },
				model: { type: "string", description: "Model for the new session (provider/id or id); no kickoff if unavailable" },
				minThinking: { type: "string", enum: [...LEVELS], description: "Lowest thinking level for the new session; a higher one stays" },
			},
			required: ["path"],
		},
		async execute(_id: string, params: RoleSessionCarry & { path: string; focus?: string }) {
			if ([params.path, params.role, params.model].some((value) => value !== undefined && /\s/.test(value)))
				throw new Error("path, role and model must not contain whitespace");
			pendingSession = roleSessionCommand(params);
			return {
				content: [{ type: "text", text: "Session queued. A clean session starts after this response." }],
				details: {},
				terminate: true,
			};
		},
	});

	pi.on("agent_settled", () => {
		if (!pendingSession) return;
		const command = pendingSession;
		pendingSession = undefined;
		pi.sendUserMessage(command, { expandPromptTemplates: true });
	});

	pi.on("session_start", async (event: { reason?: string }, ctx: SessionContext) => {
		sessionCtx = ctx;
		await migrateRoleSetting().catch(() => undefined);
		roles = loadRoles(ctx.cwd);
		baseAppend = undefined;
		roleThinking = false;
		for (const warning of [settingsRolesWarning(pi.getSettings()), ...roleProblems(roles)]) {
			if (warning) ctx.ui.notify(warning, "warning");
		}

		// A handoff's settings: the floor first, so a failed one never leaves the pinned role.
		const carry = event.reason === "new" ? roleSessionCarry() : undefined;
		if (carry && !carry.error) {
			if (carry.role && !byName(carry.role)) carry.error = `I could not find the role "${carry.role}", so I did not start the work.`;
			else await applyFloor(pi, carry, ctx);
		}
		const carrying = carry && !carry.error ? carry : undefined;
		try {
			toolsAtStart = pi.getActiveTools();
			const carried = carrying ? byName(carrying.role) : undefined;
			const pin = carried?.name ?? sessionRole(ctx.sessionManager.getEntries());
			pinned = byName(pin) !== undefined;
			// The level the profile and the floor left; a role's lower level must not undo it.
			const before = pi.getThinkingLevel() as ThinkingLevel;
			const role = byName(pin) ?? byName(readStickyRole()) ?? defaultRole(roles);
			if (role) apply(role, ctx, false);
			if (carrying) {
				const again: RoleSessionCarry = { minThinking: carrying.minThinking ? higherLevel(before, carrying.minThinking) : before };
				await applyFloor(pi, again, ctx);
				if (again.error) carrying.error = again.error;
			}
			// Pinned last, so a failed handoff never leaves the role on resume.
			if (carried && !carrying?.error) pi.appendEntry(SESSION_ROLE, { role: carried.name });
			// The kickoff waits for this: set only once every carried setting is in place.
			if (carrying && !carrying.error) carrying.applied = true;
		} catch (error) {
			if (!carrying) throw error;
			carrying.error ??= "Something went wrong while setting up the session, so I did not start the work. Try again.";
		}
	});

	pi.on("before_agent_start", (event: { systemPromptOptions?: PromptOptions } | undefined, ctx: SessionContext | undefined) => {
		const active = activeRole();
		const options = event?.systemPromptOptions;
		if (!active || !options) return;
		setActiveRole(active);
		showRoleStatus(ctx, active);
		// Captured before the first override so later turns cannot append twice.
		if (baseAppend === undefined) baseAppend = options.appendSystemPrompt ?? "";
		if (active.body) options.appendSystemPrompt = baseAppend ? `${baseAppend}\n\n${active.body}` : active.body;
		if (options.sections) {
			for (const key of Object.keys(options.sections)) {
				if (matchesPattern(key, active.dropSections)) delete options.sections[key];
			}
		}
		if (Array.isArray(options.skills)) {
			options.skills = options.skills.filter((skill) => skillAllowed(active, ownedSkill(skill.filePath) ?? { name: skill.name ?? "" }));
		}
		if (active.context === "minimal" && Array.isArray(options.contextFiles) && ctx) {
			options.contextFiles = options.contextFiles.filter((file) => !isProjectFile(ctx.cwd, file.path));
		}
	});

	// Request-time strip for dropped sections: the leading system message carries
	// them, and this runs after every before_agent_start handler, so sections a
	// package adds after this extension go too. Request-local, so the transcript's
	// section bookkeeping is intact.
	pi.on("context_with_system", async (event: { messages: { role: string; sections?: Record<string, string> }[] }) => {
		const active = activeRole();
		if (!active || active.dropSections.length === 0) return;
		for (const message of event.messages) {
			if (message.role !== "system" || !message.sections) continue;
			for (const key of Object.keys(message.sections)) {
				if (matchesPattern(key, active.dropSections)) delete message.sections[key];
			}
		}
		return { messages: event.messages };
	});

	pi.on("input", (event: { text: string }, ctx: { ui: Ui }) => {
		const active = activeRole();
		const match = /^\/(\S+)/.exec(event.text.trimStart());
		if (!active || !match || typeof pi.getCommands !== "function") return undefined;
		const command = pi.getCommands().find((candidate) => candidate.name === match[1]);
		if (command?.source === "skill") {
			const skill = ownedSkill(command.sourceInfo?.path);
			if (!skill || skillAllowed(active, skill)) return undefined;
			ctx.ui.notify(
				`/skill:${skill.name} is a Pibbi ${skill.suite} skill, outside role "${active.name}". Switch with /role <name>, or add ${skill.name} to the role's skills: line${active.path ? ` (${active.path})` : ""}.`,
				"warning",
			);
			return { action: "handled" };
		}
		if (command?.source === "prompt") {
			const prompt = ownedPrompt(command.sourceInfo?.path);
			if (!prompt || promptAllowed(active, prompt.name)) return undefined;
			ctx.ui.notify(
				`/${command.name} is a Pibbi prompt template, outside role "${active.name}". Switch with /role <name>, or add ${prompt.name} to the role's prompts: line${active.path ? ` (${active.path})` : ""}.`,
				"warning",
			);
			return { action: "handled" };
		}
		return undefined;
	});
}

// CI check: `node --experimental-strip-types extensions/roles.ts [repo]`.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const cwd = path.resolve(process.argv[2] ?? process.cwd());
	const roles = loadRoles(cwd);
	const problems = roleProblems(roles);
	for (const problem of problems) console.error(`roles: ${problem}`);
	if (problems.length > 0) process.exit(1);
	console.log(`roles: ok (${roles.map((role) => role.name).join(", ")}; default ${defaultRole(roles)?.name})`);
}
