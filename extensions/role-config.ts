/**
 * Pibbi roles: role files, what a role selects, and the state that picks one.
 *
 * A role is a Markdown file `<name>.md` with a small `key: value` frontmatter
 * block and an instruction body appended to the system prompt each run. Roles
 * are read from three directories, later ones replacing a same-named role
 * wholesale (no field merge):
 *
 *   1. the package's `roles/` (the `developer` and `designer` presets),
 *   2. `<agent-dir>/roles/` (personal roles),
 *   3. `<repo>/.pi/roles/` (the repo's roles).
 *
 * Frontmatter keys: `description`, `thinkingLevel`, `context` (`minimal` drops
 * the repo's `AGENTS.md` files and every non-Pibbi skill the role does not
 * list), `tools` (tool names or `*` patterns removed), `sections` (system-prompt
 * sections dropped), `skills` (skill names or `suite:<suite>`), `rules`
 * (core-rule ids or tags), `extensions` (`icons`, `lsp`, `dap`, `jev`),
 * `prompts` (Pibbi prompt-template names) and `default: true` (the repo's
 * default role). The selection keys follow Pi's filter idiom: `!x` excludes, an
 * omitted key selects everything, an empty one selects nothing.
 *
 * The active role is, in order: the role a `/role-session` carried in, the
 * role pinned to this session, the person's sticky role in
 * `<agent-dir>/role-state.json`, the role marked `default: true`, `developer`.
 *
 * Everything here is pure or touches only the agent directory, so the extension
 * (`roles.ts`) and its tests share one model.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { agentDirPath, isRecord, settingsFilePath, writeSettings } from "./settings-file.ts";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Thinking levels, lowest first. */
export const LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The role in effect when no file marks a default. */
export const DEFAULT_ROLE = "developer";

/** The package's shipped presets. */
export const PACKAGE_ROLES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "roles");

/** One role file: frontmatter settings plus the instruction body. */
export interface Role {
	name: string;
	description: string;
	thinkingLevel?: ThinkingLevel;
	/** Tool names (or `*` patterns) removed from the session's tool set while active. */
	removeTools: string[];
	/** System-prompt section names (or patterns) dropped while the role is active. */
	dropSections: string[];
	/** `minimal` drops the repo's `AGENTS.md` files and every unlisted non-Pibbi skill. */
	context: "minimal" | "full";
	/** Skill names or `suite:<suite>` patterns; undefined selects every skill. */
	skills?: string[];
	/** Core-rule ids or section tags; undefined selects every rule. */
	rules?: string[];
	/** Pibbi extension ids; undefined enables every one. */
	extensions?: string[];
	/** Pibbi prompt-template names; undefined allows every one. */
	prompts?: string[];
	/** Marked `default: true`: the role in effect when nothing else picks one. */
	isDefault: boolean;
	/** Instruction text appended to the system prompt. */
	body: string;
	/** The file it was read from; empty for a role parsed from text. */
	path: string;
	/** What is wrong with the file, one line each; reported, never fatal. */
	problems: string[];
}

const KEYS = new Set(["description", "thinkingLevel", "tools", "sections", "context", "skills", "rules", "extensions", "prompts", "default"]);

/** Comma/space list; a leading `-` (Jobbi's "remove" marker) is dropped. */
function csv(value: string | undefined): string[] {
	return (value ?? "")
		.split(/[,\s]+/)
		.map((part) => part.trim().replace(/^-/, ""))
		.filter(Boolean);
}

/** A selection key: undefined when absent, so an omitted key narrows nothing. */
function selection(fields: Record<string, string>, key: string): string[] | undefined {
	return key in fields ? csv(fields[key]) : undefined;
}

/** Name or `*` pattern, matched against the whole name. */
export function matchesPattern(name: string, patterns: readonly string[]): boolean {
	return patterns.some((pattern) => {
		if (!pattern.includes("*")) return pattern === name;
		const regex = pattern
			.split("*")
			.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
			.join(".*");
		return new RegExp(`^${regex}$`).test(name);
	});
}

/** Parse one role file: an optional `key: value` frontmatter block, then the instructions. */
export function parseRole(name: string, text: string, file = ""): Role {
	const frontmatter = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
	const fields: Record<string, string> = {};
	let previous: string | undefined;
	let body = text;
	if (frontmatter) {
		body = text.slice(frontmatter[0].length);
		for (const line of (frontmatter[1] ?? "").split("\n")) {
			const at = line.indexOf(":");
			if (at > 0 && !/^\s/.test(line)) {
				previous = line.slice(0, at).trim();
				fields[previous] = line.slice(at + 1).trim();
			}
			// An indented continuation line extends the previous key, so a long list can wrap.
			else if (previous !== undefined && line.trim()) fields[previous] += ` ${line.trim()}`;
		}
	}
	const problems: string[] = [];
	const level = fields.thinkingLevel as ThinkingLevel | undefined;
	if (level !== undefined && !LEVELS.includes(level)) problems.push(`${name}: thinkingLevel "${level}" is not a thinking level`);
	const context = fields.context;
	if (context !== undefined && context !== "minimal" && context !== "full") problems.push(`${name}: context "${context}" is not minimal or full`);
	const isDefault = fields.default;
	if (isDefault !== undefined && isDefault !== "true" && isDefault !== "false") problems.push(`${name}: default "${isDefault}" is not true or false`);
	for (const key of Object.keys(fields)) if (!KEYS.has(key)) problems.push(`${name}: unknown key "${key}"`);
	return {
		name,
		description: fields.description ?? "",
		thinkingLevel: level && LEVELS.includes(level) ? level : undefined,
		removeTools: csv(fields.tools),
		dropSections: csv(fields.sections),
		context: context === "minimal" ? "minimal" : "full",
		skills: selection(fields, "skills"),
		rules: selection(fields, "rules"),
		extensions: selection(fields, "extensions"),
		prompts: selection(fields, "prompts"),
		isDefault: isDefault === "true",
		body: body.trim(),
		path: file,
		problems,
	};
}

/** The role directories, lowest precedence first. */
export function roleDirs(cwd: string, agentDir = process.env.PI_CODING_AGENT_DIR): string[] {
	return [PACKAGE_ROLES_DIR, path.join(agentDirPath(agentDir), "roles"), path.join(cwd, ".pi", "roles")];
}

/** Every role for this repo, merged by name (later directories win), sorted by name. */
export function loadRoles(cwd: string, agentDir = process.env.PI_CODING_AGENT_DIR): Role[] {
	const roles = new Map<string, Role>();
	for (const dir of roleDirs(cwd, agentDir)) {
		if (!existsSync(dir)) continue;
		for (const file of readdirSync(dir).filter((entry) => entry.endsWith(".md")).sort()) {
			const full = path.join(dir, file);
			const name = path.basename(file, ".md").toLowerCase();
			roles.set(name, parseRole(name, readFileSync(full, "utf8"), full));
		}
	}
	return [...roles.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The role marked `default: true`, else `developer`, else the first. */
export function defaultRole(roles: readonly Role[]): Role | undefined {
	return roles.find((role) => role.isDefault) ?? roles.find((role) => role.name === DEFAULT_ROLE) ?? roles[0];
}

/** Every file problem, then a second default. Empty when the roles are sound. */
export function roleProblems(roles: readonly Role[]): string[] {
	const problems = roles.flatMap((role) => role.problems);
	const defaults = roles.filter((role) => role.isDefault).map((role) => role.name);
	if (defaults.length > 1) problems.push(`more than one default role: ${defaults.join(", ")}`);
	return problems;
}

// --- selection --------------------------------------------------------------

/**
 * Does a selection list keep a resource with these candidate names?
 *
 * An exclusion wins; a list with only exclusions narrows nothing else; a list
 * that declares nothing (only blank entries) selects nothing; and a resource
 * matches when any positive pattern matches any of its names. Undefined (an
 * omitted key) selects everything.
 */
export function allows(selection: string[] | undefined, candidates: string[]): boolean {
	if (!Array.isArray(selection)) return true;
	const positive: string[] = [];
	let declared = 0;
	for (const pattern of selection) {
		const entry = typeof pattern === "string" ? pattern.trim() : "";
		if (entry === "") continue;
		declared += 1;
		if (entry.startsWith("!")) {
			const excluded = entry.slice(1).trim();
			if (excluded !== "" && candidates.some((candidate) => matchesPattern(candidate, [excluded]))) return false;
			continue;
		}
		positive.push(entry);
	}
	if (declared === 0) return false;
	if (positive.length === 0) return true;
	return candidates.some((candidate) => matchesPattern(candidate, positive));
}

/**
 * A skill, with its suite when Pibbi ships it. Pibbi skills always follow the
 * role's `skills`; any other skill only under `context: minimal`.
 */
export function skillAllowed(role: Role, skill: { name: string; suite?: string }): boolean {
	if (skill.suite === undefined) return role.context !== "minimal" || allows(role.skills, [skill.name]);
	return allows(role.skills, [skill.name, `suite:${skill.suite}`]);
}

/** A prompt template shipped in the package's `prompts/`. */
export function promptAllowed(role: Role, name: string): boolean {
	return allows(role.prompts, [name]);
}

/** A core-rule section, by id or by the tag it is injected under. */
export function ruleAllowed(role: Pick<Role, "rules">, id: string, tag: string): boolean {
	return allows(role.rules, [id, tag]);
}

/** A Pibbi extension id: `icons`, `lsp`, `dap`, `jev`. */
export function extensionEnabled(role: Pick<Role, "extensions">, id: string): boolean {
	return allows(role.extensions, [id]);
}

/** Tool patterns owned by the bundled extensions a role can turn off. */
const TOOL_GROUPS: Array<{ extension: string; pattern: string }> = [
	{ extension: "lsp", pattern: "lsp_*" },
	{ extension: "dap", pattern: "dbg_*" },
	{ extension: "jev", pattern: "jev" },
];

/** Tool patterns a role turns off: its removeTools plus the tools of each bundled extension it disables. */
export function removedTools(role: Role): string[] {
	return [...role.removeTools, ...TOOL_GROUPS.filter((group) => !extensionEnabled(role, group.extension)).map((group) => group.pattern)];
}

// --- sticky state -----------------------------------------------------------

/** The sticky role file, machine-local so a role switch never dirties a repo. */
export function statePath(agentDir = process.env.PI_CODING_AGENT_DIR): string {
	return path.join(agentDirPath(agentDir), "role-state.json");
}

export function readStickyRole(agentDir = process.env.PI_CODING_AGENT_DIR): string | undefined {
	try {
		const state = JSON.parse(readFileSync(statePath(agentDir), "utf8")) as { role?: unknown };
		return typeof state.role === "string" ? state.role : undefined;
	} catch {
		return undefined;
	}
}

/** Persist the person's role. Losing stickiness is survivable, so a failed write is swallowed. */
export function writeStickyRole(name: string, agentDir = process.env.PI_CODING_AGENT_DIR): boolean {
	try {
		mkdirSync(agentDirPath(agentDir), { recursive: true });
		writeFileSync(statePath(agentDir), `${JSON.stringify({ role: name }, null, 2)}\n`);
		return true;
	} catch {
		return false;
	}
}

/**
 * One-time move of the retired `pibbi.role` setting into `role-state.json`.
 * The key is removed from the agent settings either way, best-effort: Pi can
 * write its in-memory settings back over the file, which only brings the key
 * back until the next start, since an existing sticky role is kept and wins.
 * Returns the role moved, if any.
 */
export async function migrateRoleSetting(agentDir = process.env.PI_CODING_AGENT_DIR): Promise<string | undefined> {
	const file = settingsFilePath(agentDir);
	let settings: unknown;
	try {
		settings = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
	const pibbi = isRecord(settings) && isRecord(settings.pibbi) ? settings.pibbi : undefined;
	if (pibbi === undefined || !("role" in pibbi)) return undefined;
	const role = typeof pibbi.role === "string" && pibbi.role.trim() !== "" ? pibbi.role.trim() : undefined;
	const moved = role !== undefined && readStickyRole(agentDir) === undefined && writeStickyRole(role, agentDir) ? role : undefined;
	await writeSettings(file, { role: undefined });
	return moved;
}

// --- runtime state shared across Pibbi extensions ---------------------------

/**
 * Pi loads each extension file as its own entry point, so two entry points may
 * get two copies of this module; `globalThis` under one key is the
 * process-wide channel for the active role, the icons switch and the
 * switcher onboarding calls.
 */
const STATE_KEY = "pibbiRoleState";

interface RoleState {
	active?: Role;
	icons: boolean;
	switcher?: (name: string) => boolean;
}

function roleState(): RoleState {
	const holder = globalThis as { [STATE_KEY]?: RoleState };
	holder[STATE_KEY] ??= { icons: true };
	return holder[STATE_KEY];
}

/** The role this session runs, once the roles extension started it. */
export function activeRole(): Role | undefined {
	return roleState().active;
}

export function setActiveRole(role: Role | undefined): void {
	roleState().active = role;
	if (role) setIconsEnabled(extensionEnabled(role, "icons"));
}

export function setIconsEnabled(enabled: boolean): void {
	roleState().icons = enabled;
}

export function iconsEnabled(): boolean {
	return roleState().icons;
}

/** Registered by the roles extension: switch the live session, as `/role <name>` does. */
export function setRoleSwitcher(switcher: ((name: string) => boolean) | undefined): void {
	roleState().switcher = switcher;
}

/** Switch the live session's role; false when no roles extension runs or the name is unknown. */
export function switchRole(name: string): boolean {
	return roleState().switcher?.(name) ?? false;
}

// --- role-session: the handoff carry ------------------------------------------

/**
 * What a `/role-session` carries into the session it starts. Extensions reload
 * with the new session, so it travels on `globalThis`: the command sets it, the
 * new instances read it in `session_start` (reason `new`) and record a failure
 * in `error`, and the command clears it.
 */
export interface RoleSessionCarry {
	role?: string;
	/** `provider/id`, or a bare id matched on the current provider first. */
	model?: string;
	minThinking?: ThinkingLevel;
	/** Why the carried settings could not be applied; plain words, shown to the user. */
	error?: string;
	/** Set once every carried setting is in place; the kickoff waits for it. */
	applied?: boolean;
}

const rank = (level: ThinkingLevel): number => LEVELS.indexOf(level);

/** The higher of two thinking levels. */
export function higherLevel(a: ThinkingLevel, b: ThinkingLevel): ThinkingLevel {
	return rank(a) >= rank(b) ? a : b;
}

type FloorModel = { provider: string; id: string };

/**
 * Sets a carried model and raises thinking to the carried floor, never lowering
 * it. Records `carry.error` when either cannot be met, so no work runs on a
 * weaker model.
 */
export async function applyFloor(
	pi: {
		setModel(model: never): Promise<boolean>;
		getThinkingLevel(): string;
		setThinkingLevel(level: never): void;
	},
	carry: RoleSessionCarry,
	ctx: {
		model?: FloorModel;
		modelRegistry: {
			find(provider: string, id: string): FloorModel | undefined;
			getAvailable(): FloorModel[];
		};
	},
): Promise<void> {
	if (carry.model) {
		const at = carry.model.indexOf("/");
		const provider = at > 0 ? carry.model.slice(0, at) : undefined;
		const id = carry.model.slice(at + 1);
		const candidates = provider
			? [ctx.modelRegistry.find(provider, id)]
			: [ctx.model && ctx.modelRegistry.find(ctx.model.provider, id), ...ctx.modelRegistry.getAvailable().filter((m) => m.id === id)];
		let set = false;
		for (const model of candidates) {
			if (model && (await pi.setModel(model as never).catch(() => false))) {
				set = true;
				break;
			}
		}
		if (!set) {
			carry.error ??= `I could not get the model this work needs (${carry.model}), so I did not start it. Check that the model is available and signed in.`;
			return;
		}
	}
	const floor = carry.minThinking;
	if (!floor) return;
	const current = (): number => rank(pi.getThinkingLevel() as ThinkingLevel);
	if (current() < rank(floor)) pi.setThinkingLevel(floor as never);
	if (current() < rank(floor))
		carry.error ??= `The model cannot think deeply enough for this work (needs ${floor}), so I did not start it. Pick a model that thinks deeper and try again.`;
}

const CARRY_KEY = "__pibbiRoleSessionCarry";

export function roleSessionCarry(): RoleSessionCarry | undefined {
	return (globalThis as Record<string, unknown>)[CARRY_KEY] as RoleSessionCarry | undefined;
}

export function setRoleSessionCarry(carry: RoleSessionCarry | undefined): void {
	(globalThis as Record<string, unknown>)[CARRY_KEY] = carry;
}

/** Custom entry pinning a role to a session. */
export const SESSION_ROLE = "pibbi-session-role";
/** Jobbi's pin before the engine moved into Pibbi; still read so old sessions resume pinned. */
const LEGACY_SESSION_ROLE = "jobbi-session-role";

/** The role pinned to this session (the latest pin entry). */
export function sessionRole(entries: readonly { type: string; customType?: string; data?: unknown }[]): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom" || (entry.customType !== SESSION_ROLE && entry.customType !== LEGACY_SESSION_ROLE)) continue;
		const role = (entry.data as { role?: unknown } | undefined)?.role;
		if (typeof role === "string") return role;
	}
	return undefined;
}

export type RoleSessionArgs = RoleSessionCarry & { doc?: string; focus: string };

/** `[--role r] [--model m] [--thinking t] <file> [focus]`, as `/role-session` takes it. */
export function parseRoleSessionArgs(args: string): RoleSessionArgs {
	const words = args.trim().split(/\s+/).filter(Boolean);
	const out: RoleSessionArgs = { focus: "" };
	while (words[0]?.startsWith("--")) {
		const flag = words.shift();
		const value = words.shift();
		if (!value || value.startsWith("--")) out.error = `Unknown or invalid option ${flag}`;
		else if (flag === "--role") out.role = value;
		else if (flag === "--model") out.model = value;
		else if (flag === "--thinking" && LEVELS.includes(value as ThinkingLevel)) out.minThinking = value as ThinkingLevel;
		else out.error = `Unknown or invalid option ${flag} ${value ?? ""}`.trim();
	}
	out.doc = words.shift();
	out.focus = words.join(" ");
	return out;
}

/** The `/role-session` line for tool params; inverse of `parseRoleSessionArgs`. */
export function roleSessionCommand(p: RoleSessionCarry & { path: string; focus?: string }): string {
	const flags = [p.role && `--role ${p.role}`, p.model && `--model ${p.model}`, p.minThinking && `--thinking ${p.minThinking}`].filter(Boolean);
	return ["/role-session", ...flags, p.path, p.focus].filter(Boolean).join(" ");
}

/**
 * Why a carry blocks the kickoff, or undefined. Fail closed: settings that were
 * asked for but never confirmed applied (`session_start` did not run) block it too.
 */
export function carryFailure(carry: RoleSessionCarry | undefined): string | undefined {
	if (!carry) return undefined;
	if (carry.error) return carry.error;
	const asked = carry.role || carry.model || carry.minThinking;
	return asked && !carry.applied ? "The new session did not get its setup, so I did not start the work. Try again." : undefined;
}
