/**
 * Pibbi roles: what a role selects, and where the selection comes from.
 *
 * A role is a named selection over Pibbi's own resources — skills, prompt
 * templates, extensions and core-rule sections — layered *on top of* Pi's
 * native resource filters (`packages`, `extensions`, `skills`, `prompts` in
 * settings), never replacing them: Pi loads what its filters allow and the role
 * narrows that set further, so a resource Pi did not load is never revived by a
 * role. A switch writes only `pibbi.role`, so a user's own filters and role
 * definitions stay exactly as written.
 *
 * Config lives in Pi's settings, merged from the agent directory and project
 * settings:
 *
 *   {
 *     "pibbi": {
 *       "role": "designer",
 *       "roles": {
 *         "designer": { "skills": ["engineering", "productivity"], "extensions": ["icons"], "rules": ["output-style"] }
 *       }
 *     }
 *   }
 *
 * Selection fields follow Pi's filter idiom: a positive pattern selects,
 * `!pattern` excludes, an omitted field selects everything (no narrowing) and an
 * empty list selects nothing. Patterns match whole names, with `*` as the
 * wildcard. Skill
 * patterns match the shipped suite (`engineering`), the skill name
 * (`code-review`) or both (`engineering/*`); rule patterns match a core-rule id
 * or its section tag; extension patterns match a Pibbi extension id (`icons`,
 * `lsp`, `dap`).
 *
 * The shipped presets are editable starting points, not boundaries: a user
 * entry with the same name merges field by field over the preset, so
 * `{"roles": {"designer": {"skills": ["engineering", "productivity"]}}}` gives
 * the designer the engineering flow and leaves its rules and extensions as
 * shipped. A user entry with a new name is a new role, and its omitted fields
 * narrow nothing.
 *
 * Everything here is a pure function of the settings object (plus the one
 * settings-file write), so the selection rules are unit-tested without Pi.
 */

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** The role in effect when settings name none. */
export const DEFAULT_ROLE = "developer";

/** One role's selection. Omitted lists narrow nothing (`["*"]`). */
export interface RoleSelection {
	/** Shipped suite, skill name, or `suite/*` patterns. */
	skills: string[];
	/** Core-rule ids or section tags. */
	rules: string[];
	/** Pibbi extension ids: `icons`, `lsp`, `dap`. */
	extensions: string[];
	/** Prompt-template names shipped in the package's `prompts/`. */
	prompts: string[];
}

export interface RoleDefinition extends RoleSelection {
	name: string;
	description: string;
	/** Settings carry an entry for this name, so the preset is edited or the role is new. */
	edited: boolean;
}

export interface ResolvedRole {
	/** The role actually in effect. */
	name: string;
	role: RoleDefinition;
	/** Set when settings asked for a name that is not a known role. */
	missing?: string;
}

const ALL: string[] = ["*"];

/** The two presets Pibbi ships. Users edit them in settings; these stay the starting points. */
export const SHIPPED_ROLES: RoleDefinition[] = [
	{
		name: "developer",
		description: "The default: Matt Pocock's engineering flow, the full core rules, LSP and DAP.",
		edited: false,
		skills: ["engineering", "productivity", "misc", "in-progress"],
		rules: ["worktree-changes", "process-waits", "user-input", "output-style", "subagent-dispatch"],
		extensions: ["icons", "lsp", "dap"],
		prompts: ALL,
	},
	{
		name: "designer",
		description: "Icons and the light (writing and productivity) skills; engineering flow, LSP and DAP off.",
		edited: false,
		skills: ["productivity", "misc"],
		rules: ["user-input", "output-style"],
		extensions: ["icons"],
		prompts: ALL,
	},
];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pibbiConfig(settings: Record<string, unknown> | undefined): Record<string, unknown> {
	const pibbi = isRecord(settings) ? settings.pibbi : undefined;
	return isRecord(pibbi) ? pibbi : {};
}

/** A settings entry for one role: an object, or nothing. */
function configuredRole(entries: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
	const value = entries[name];
	return isRecord(value) ? value : undefined;
}

function trimmed(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text === "" ? undefined : text;
}

/** Patterns as settings wrote them: strings only, blanks dropped. */
function patterns(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter((entry) => entry !== "");
}

/** Whole-name match, `*` wildcard; anything else is literal. */
function matches(pattern: string, candidate: string): boolean {
	if (pattern === candidate) return true;
	if (!pattern.includes("*")) return false;
	const expression = pattern
		.split("*")
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${expression}$`).test(candidate);
}

/**
 * Does a selection list keep a resource with these candidate names?
 *
 * An exclusion wins; a list with only exclusions narrows nothing else; a list
 * that declares nothing at all (omitted, or only blank entries) selects nothing;
 * and a resource matches when any positive pattern matches any of its names.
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
			if (excluded !== "" && candidates.some((candidate) => matches(excluded, candidate))) return false;
			continue;
		}
		positive.push(entry);
	}
	if (declared === 0) return false;
	if (positive.length === 0) return true;
	return positive.some((pattern) => candidates.some((candidate) => matches(pattern, candidate)));
}

/** A Pibbi skill with its shipped suite. */
export function skillAllowed(role: RoleSelection, suite: string, name: string): boolean {
	return allows(role.skills, [suite, name, `${suite}/${name}`]);
}

/** A prompt template shipped in the package's `prompts/`. */
export function promptAllowed(role: RoleSelection, name: string): boolean {
	return allows(role.prompts, [name]);
}

/** A core-rule section, by id or by the tag it is injected under. */
export function ruleAllowed(role: RoleSelection, id: string, tag: string): boolean {
	return allows(role.rules, [id, tag]);
}

/** A Pibbi extension id: `icons`, `lsp`, `dap`. */
export function extensionEnabled(role: RoleSelection, id: string): boolean {
	return allows(role.extensions, [id]);
}

/** Every known role: shipped presets in shipped order, then names defined only in settings. */
export function roleDefinitions(settings: Record<string, unknown> | undefined): RoleDefinition[] {
	const configured = pibbiConfig(settings).roles;
	const entries: Record<string, unknown> = isRecord(configured) ? configured : {};

	const roles: RoleDefinition[] = SHIPPED_ROLES.map((preset) => {
		const entry = configuredRole(entries, preset.name);
		const field = (key: keyof RoleSelection): string[] => {
			const value = entry?.[key];
			return Array.isArray(value) ? patterns(value) : preset[key];
		};
		return {
			name: preset.name,
			description: trimmed(entry?.description) ?? preset.description,
			edited: entry !== undefined,
			skills: field("skills"),
			rules: field("rules"),
			extensions: field("extensions"),
			prompts: field("prompts"),
		};
	});

	const extra = Object.keys(entries)
		.filter((name) => trimmed(name) !== undefined && !SHIPPED_ROLES.some((preset) => preset.name === name))
		.sort();
	for (const name of extra) {
		const entry = configuredRole(entries, name) ?? {};
		roles.push({
			name,
			description: trimmed(entry.description) ?? "User-defined role.",
			edited: true,
			skills: "skills" in entry ? patterns(entry.skills) : ALL,
			rules: "rules" in entry ? patterns(entry.rules) : ALL,
			extensions: "extensions" in entry ? patterns(entry.extensions) : ALL,
			prompts: "prompts" in entry ? patterns(entry.prompts) : ALL,
		});
	}
	return roles;
}

/**
 * The role in effect: an explicit override (a switch made in this session), then
 * `pibbi.role`, then the default. An unknown name falls back to the default role
 * and reports the name it could not find rather than breaking the run.
 */
export function resolveRole(settings: Record<string, unknown> | undefined, override?: string): ResolvedRole {
	const requested = trimmed(override) ?? trimmed(pibbiConfig(settings).role) ?? DEFAULT_ROLE;
	const roles = roleDefinitions(settings);
	const found = roles.find((role) => role.name === requested) ?? roles.find((role) => role.name === DEFAULT_ROLE);
	const role = found ?? SHIPPED_ROLES[0];
	return role.name === requested ? { name: role.name, role } : { name: role.name, role, missing: requested };
}

/**
 * Runtime role state shared by every Pibbi extension.
 *
 * A switch made in this session must beat `pibbi.role` until Pi restarts, and
 * the status-icon transformer must see it without re-reading settings on every
 * render. Pi loads each extension file as its own entry point, so this state
 * cannot live in a module variable — two entry points may get two copies of this
 * module. `globalThis` under one key is the process-wide channel instead.
 */
const STATE_KEY = "pibbiRoleState";

interface RoleState {
	/** Role named by a switch in this session. */
	switched?: string;
	/** Whether the active role selected the status icons. */
	icons: boolean;
}

function roleState(): RoleState {
	const holder = globalThis as { [STATE_KEY]?: RoleState };
	holder[STATE_KEY] ??= { icons: true };
	return holder[STATE_KEY];
}

/** Set by `/pibbi role <name>`; cleared only by a restart or a reload. */
export function setSwitchedRole(name: string | undefined): void {
	roleState().switched = name;
}

export function switchedRole(): string | undefined {
	return roleState().switched;
}

export function setIconsEnabled(enabled: boolean): void {
	roleState().icons = enabled;
}

export function iconsEnabled(): boolean {
	return roleState().icons;
}

/** The role in effect for the next run: a session switch over settings, then the default. */
export function activeRole(settings: Record<string, unknown> | undefined): ResolvedRole {
	return resolveRole(settings, switchedRole());
}

/** Settings file a role switch persists to: the agent directory's `settings.json`. */
export function settingsFilePath(agentDir?: string): string {
	const dir = trimmed(agentDir) ?? path.join(os.homedir(), ".pi", "agent");
	return path.join(dir, "settings.json");
}

/**
 * The settings file with `pibbi.role` set and every other key left as it was.
 * Throws on a file that is not a JSON object, so a switch never eats a config.
 */
export function nextSettingsContent(content: string, role: string): string {
	const parsed: unknown = content.trim() === "" ? {} : JSON.parse(content);
	if (!isRecord(parsed)) throw new Error("settings.json does not hold a JSON object");
	const pibbi = { ...(isRecord(parsed.pibbi) ? parsed.pibbi : {}), role };
	return `${JSON.stringify({ ...parsed, pibbi }, null, 2)}\n`;
}

/** Persist the active role, creating the settings file when the agent dir has none. */
export async function writeRoleSetting(file: string, role: string): Promise<void> {
	let content = "";
	try {
		content = await fs.readFile(file, "utf8");
	} catch (error) {
		if ((error as { code?: string }).code !== "ENOENT") throw error;
	}
	const next = nextSettingsContent(content, role);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, next);
}
