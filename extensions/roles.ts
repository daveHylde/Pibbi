/**
 * Pibbi roles: apply the active role to a run, and switch it.
 *
 * Pi loads the package's resources first — narrowed by its own native filters
 * (`packages`, `skills`, `prompts`, `extensions` in settings) — and this
 * extension then applies the role on top:
 *
 *   - Skills the role does not select are dropped from
 *     `systemPromptOptions.skills`, so the model is never offered them, and a
 *     `/skill:<name>` for one is answered with a note instead of expanding. Only
 *     skills under this package's `skills/` are touched; a user's own skills
 *     always load.
 *   - Tools of a bundled extension the role turns off are removed from
 *     `systemPromptOptions.selectedTools` (Pi keeps them out of the request and
 *     out of the prompt): a role without `lsp`/`dap` offers no `lsp_*`/`dbg_*`
 *     tools.
 *   - Core-rule sections and the status-icon transformer read the same role, so
 *     the rule subset and the display follow the selection (see
 *     `core-rules.ts` and `status-icons.ts`).
 *   - The active role is also a footer status (`pibbi-role`, dim), set at
 *     session start, on every run and on a switch, so the bar always says whose
 *     selection this session runs under.
 *
 * `/pibbi role` prints the active role and its selection; `/pibbi role <name>`
 * switches it for this session and persists `pibbi.role` in the agent
 * directory's settings file. Nothing else is written, so native resource
 * filters and the user's own role definitions survive a switch.
 *
 * The role model itself (presets, merging, pattern matching) is pure and lives
 * in `role-config.ts`.
 */

import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
	activeRole,
	DEFAULT_ROLE,
	extensionEnabled,
	promptAllowed,
	roleDefinitions,
	setIconsEnabled,
	settingsFilePath,
	setSwitchedRole,
	skillAllowed,
	writeRoleSetting,
	type ResolvedRole,
	type RoleDefinition,
} from "./role-config.ts";

/** This package's root: the extension lives in `extensions/` beside `skills/`. */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_ROOT = path.join(PACKAGE_ROOT, "skills");
const PROMPTS_ROOT = path.join(PACKAGE_ROOT, "prompts");

/** Tool prefixes owned by the bundled extensions a role can turn off. */
const TOOL_GROUPS: Array<{ extension: "lsp" | "dap" | "jev"; prefix: RegExp }> = [
	{ extension: "lsp", prefix: /^lsp_/ },
	{ extension: "dap", prefix: /^dbg_/ },
	{ extension: "jev", prefix: /^jev$/ },
];

interface PiCommand {
	name: string;
	source: string;
	sourceInfo?: { path?: string };
}

interface Skill {
	name?: string;
	filePath?: string;
}

interface SystemPromptOptions {
	sections?: Record<string, string>;
	skills?: Skill[];
	selectedTools?: string[];
}

interface BeforeAgentStartEvent {
	systemPromptOptions?: SystemPromptOptions;
}

/**
 * What the run, session and switch paths get as their context: pi's real one has
 * more, the tests' stubs less. Pi's real contexts all carry `hasUI` — true in the
 * TUI and RPC, false in print/json (headless); the tests' stubs may omit it.
 */
interface StatusContext {
	hasUI?: boolean;
	ui: {
		notify(message: string, level?: "info" | "warning" | "error"): void;
		setStatus?(key: string, value: string): void;
		theme?: { fg(color: string, text: string): string };
	};
}

interface InputEvent {
	text: string;
}

type CommandContext = StatusContext;

/** The host surface `/pibbi role` needs. */
export interface RoleCommandApi {
	getSettings(): Record<string, unknown>;
	sendMessage(message: { customType: string; content: string; display: boolean }): void;
}

/** The host surface this extension and the `/pibbi` command both use. */
export interface RolePi {
	getSettings(): Record<string, unknown>;
	getCommands?(): PiCommand[];
	on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent | undefined, ctx?: StatusContext) => void): void;
	on(event: "input", handler: (event: InputEvent, ctx: CommandContext) => { action: "handled" } | undefined): void;
	on(event: "session_start", handler: (event: unknown, ctx?: StatusContext) => void): void;
	sendMessage(message: { customType: string; content: string; display: boolean }): void;
}

function remember(role: ResolvedRole): void {
	setIconsEnabled(extensionEnabled(role.role, "icons"));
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

/** Drop the role's unselected Pibbi skills and extension tools from this run's prompt. */
export function applyRole(role: ResolvedRole, options: SystemPromptOptions | undefined): void {
	if (!options) return;
	if (Array.isArray(options.skills)) {
		for (let index = options.skills.length - 1; index >= 0; index--) {
			const skill = ownedSkill(options.skills[index]?.filePath);
			if (skill && !skillAllowed(role.role, skill.suite, skill.name)) options.skills.splice(index, 1);
		}
	}
	if (Array.isArray(options.selectedTools)) {
		const removed = TOOL_GROUPS.filter((group) => !extensionEnabled(role.role, group.extension)).map(
			(group) => group.prefix,
		);
		if (removed.length > 0) {
			for (let index = options.selectedTools.length - 1; index >= 0; index--) {
				if (removed.some((prefix) => prefix.test(options.selectedTools?.[index] ?? ""))) {
					options.selectedTools.splice(index, 1);
				}
			}
		}
	}
}

/** The command the raw input would expand to, if any. */
function invokedCommand(pi: RolePi, text: string): PiCommand | undefined {
	const match = /^\/(\S+)/.exec(text.trimStart());
	if (!match || typeof pi.getCommands !== "function") return undefined;
	return pi.getCommands().find((command) => command.name === match[1]);
}

/** `/skill:` and prompt templates the role does not select are answered, not expanded. */
function refuse(role: ResolvedRole, command: PiCommand, ctx: CommandContext): { action: "handled" } | undefined {
	if (command.source === "skill") {
		const skill = ownedSkill(command.sourceInfo?.path);
		if (!skill || skillAllowed(role.role, skill.suite, skill.name)) return undefined;
		ctx.ui.notify(
			`/skill:${skill.name} is a Pibbi ${skill.suite} skill, outside role "${role.name}". Switch with /pibbi role <name>, or add it: {"pibbi": {"roles": {"${role.name}": {"skills": ["${skill.name}"]}}}}.`,
			"warning",
		);
		return { action: "handled" };
	}
	if (command.source === "prompt") {
		const prompt = ownedPrompt(command.sourceInfo?.path);
		if (!prompt || promptAllowed(role.role, prompt.name)) return undefined;
		ctx.ui.notify(
			`/${command.name} is a Pibbi prompt template, outside role "${role.name}". Add it: {"pibbi": {"roles": {"${role.name}": {"prompts": ["${prompt.name}"]}}}}.`,
			"warning",
		);
		return { action: "handled" };
	}
	return undefined;
}

function describeSelection(patterns: string[]): string {
	return patterns.includes("*") ? "all" : patterns.join(", ");
}

/** The report `/pibbi role` prints: the active role, its selection and every known role. */
export function roleReport(settings: Record<string, unknown> | undefined, active: ResolvedRole = activeRole(settings)): string {
	const note = active.missing === undefined ? "" : ` (settings name "${active.missing}", which is not a role)`;
	const lines = [
		`Role: ${active.name}${note} — ${active.role.description}`,
		`Skills: ${describeSelection(active.role.skills)}`,
		`Rules: ${describeSelection(active.role.rules)}`,
		`Extensions: ${describeSelection(active.role.extensions)}`,
		`Prompts: ${describeSelection(active.role.prompts)}`,
		"",
		"Roles (switch with /pibbi role <name>):",
	];
	for (const role of roleDefinitions(settings)) {
		const marks = [
			role.name === active.name ? "active" : undefined,
			role.name === DEFAULT_ROLE ? "default" : undefined,
			role.edited ? "edited" : undefined,
		].filter((mark): mark is string => mark !== undefined);
		lines.push(`  ${role.name}${marks.length === 0 ? "" : ` (${marks.join(", ")})`} — ${role.description}`);
	}
	return lines.join("\n");
}

/**
 * Publish the footer status: the active role, dim. Always shown — the role is
 * what this session runs under, whatever it selected — and silent where there
 * is nothing to publish on: no context, a headless session, a stub without
 * `setStatus`, or a stale context whose session was replaced.
 */
function showRoleStatus(ctx: StatusContext | undefined, role: ResolvedRole): void {
	if (ctx === undefined || ctx.hasUI === false || ctx.ui.setStatus === undefined) return;
	try {
		ctx.ui.setStatus("pibbi-role", ctx.ui.theme?.fg?.("dim", role.name) ?? role.name);
	} catch {} // a stale context whose session was replaced
}

/** An unknown role name falls back to the default; say so in a role listing. */
function unknownRole(ctx: CommandContext, name: string, roles: RoleDefinition[]): void {
	ctx.ui.notify(`Unknown role "${name}". Available: ${roles.map((role) => role.name).join(", ")}.`, "error");
}

/** `/pibbi role` message or `/pibbi role <name>` switch. */
export async function runRoleCommand(args: string, ctx: CommandContext, pi: RoleCommandApi): Promise<void> {
	const settings = pi.getSettings();
	const [name] = args.trim().split(/\s+/).filter((word) => word !== "");
	const send = (content: string): void => pi.sendMessage({ customType: "pibbi-role", content, display: true });

	if (name === undefined) {
		send(roleReport(settings));
		return;
	}

	const roles = roleDefinitions(settings);
	if (!roles.some((role) => role.name === name)) {
		unknownRole(ctx, name, roles);
		return;
	}

	setSwitchedRole(name);
	const switched = activeRole(settings);
	remember(switched);
	showRoleStatus(ctx, switched);

	const file = settingsFilePath(process.env.PI_CODING_AGENT_DIR);
	let persisted = `saved to ${file}`;
	try {
		await writeRoleSetting(file, name);
	} catch (error) {
		persisted = `this session only — could not save ${file}: ${(error as Error).message}`;
		ctx.ui.notify(`Role: ${name} applies now, but ${persisted}.`, "warning");
	}
	send(`${roleReport(settings, switched)}\n\nRole: ${name} — ${persisted}.`);
}

export default function rolesExtension(pi: RolePi): void {
	pi.on("before_agent_start", (event, ctx) => {
		const role = activeRole(pi.getSettings());
		remember(role);
		applyRole(role, event?.systemPromptOptions);
		showRoleStatus(ctx, role);
	});

	pi.on("input", (event, ctx) => {
		const role = activeRole(pi.getSettings());
		const command = invokedCommand(pi, event.text);
		return command === undefined ? undefined : refuse(role, command, ctx);
	});

	pi.on("session_start", (_event, ctx) => {
		const role = activeRole(pi.getSettings());
		remember(role);
		showRoleStatus(ctx, role);
	});
}
