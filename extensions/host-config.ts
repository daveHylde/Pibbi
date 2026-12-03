/**
 * Host config — the machine-specific half of a Pibbi extension's behaviour.
 *
 * Pibbi ships no personal literals (repo names, employer checkouts, Chrome profiles): an
 * extension reads them from `pibbi-host.json` in the pi config directory, or from the file
 * `PI_PIBBI_HOST` names. A missing file is normal — every extension then behaves as published —
 * and a malformed one is reported once per session instead of throwing, so a typo never takes
 * a session down.
 *
 * Shape (all keys optional; unknown keys are ignored):
 *
 *   {
 *     "hiddenSkills": ["triage*"],                           // never indexed, `/skill:name` still works; `prefix*` matches
 *     "hiddenSkillsByPath": [                                // hidden only inside a checkout
 *       { "path": "~/repos/acme", "skills": ["thunderbird-cli", "wizard"] }
 *     ],
 *     "hiddenSkillsOutside": [                               // hidden everywhere except under these paths
 *       { "paths": ["~/.config"], "skills": ["desktop*"] }
 *     ],
 *     "lazyGroups": ["chrome", "remote"],                    // slim groups that start undeclared (replaces the default)
 *     "toolGroups": {                                        // extra slim groups for tools Pibbi does not ship
 *       "notes": { "tools": ["notes_*"], "about": "read and write notes" }
 *     },
 *     "descriptions": { "notes_add": "Add one note." },       // slim's short description for a tool
 *     "guidelines": { "notes_add": ["Save notes unprompted."] }, // slim's rule bullets for a tool ([] drops them)
 *     "allowLooseResources": ["my-own-extension.ts"]         // doctor stops warning about these
 *   }
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type HiddenSkillsByPath = { path: string; skills: string[] };
export type HiddenSkillsOutside = { paths: string[]; skills: string[] };
/** A slim tool group: tool names or `prefix*` patterns, and the line `enable_tools` shows for it. */
export type ToolGroup = { tools: string[]; about: string; note?: string };

export type HostConfig = {
	hiddenSkills: string[];
	hiddenSkillsByPath: HiddenSkillsByPath[];
	/** Names (``x.ts`` or ``agents/x.md``) the host keeps locally on purpose; doctor leaves them alone. */
	allowLooseResources: string[];
	/** Slim tool groups that start undeclared; absent means slim's default. Known group names only are used. */
	lazyGroups?: string[];
	hiddenSkillsOutside?: HiddenSkillsOutside[];
	/** Extra slim groups (or a shipped group's replacement), keyed by group name. */
	toolGroups?: Record<string, ToolGroup>;
	/** Slim description overrides; they win over Pibbi's own. */
	descriptions?: Record<string, string>;
	/** Slim guideline overrides; they win over Pibbi's own. */
	guidelines?: Record<string, string[]>;
	/** jev's Requesty route; absent fields take `jev.ts`'s documented defaults. Written by `pibbi-setup`. */
	jev?: { endpoint?: string; model?: string };
};

export const EMPTY_HOST_CONFIG: HostConfig = { hiddenSkills: [], hiddenSkillsByPath: [], allowLooseResources: [] };

export function hostConfigPath(): string {
	return process.env.PI_PIBBI_HOST ?? join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "pibbi-host.json");
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const record = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseOutside(value: unknown): HiddenSkillsOutside[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry) => {
		const { paths, skills } = record(entry);
		const list = strings(paths);
		return list.length ? [{ paths: list, skills: strings(skills) }] : [];
	});
}

function parseGroups(value: unknown): Record<string, ToolGroup> {
	const out: Record<string, ToolGroup> = {};
	for (const [name, entry] of Object.entries(record(value))) {
		const { tools, about, note } = record(entry);
		const list = strings(tools);
		if (!list.length) continue;
		out[name] = { tools: list, about: typeof about === "string" && about ? about : list.join(", "), ...(typeof note === "string" ? { note } : {}) };
	}
	return out;
}

/** Normalise a parsed file; exported for the tests, which is the only place a bad shape arrives. */
export function parseHostConfig(raw: unknown): HostConfig {
	if (!raw || typeof raw !== "object") return EMPTY_HOST_CONFIG;
	const value = raw as Record<string, unknown>;
	const byPath = Array.isArray(value.hiddenSkillsByPath)
		? value.hiddenSkillsByPath.flatMap((entry) => {
				if (!entry || typeof entry !== "object") return [];
				const { path, skills } = entry as Record<string, unknown>;
				return typeof path === "string" && path ? [{ path, skills: strings(skills) }] : [];
			})
		: [];
	return {
		hiddenSkills: strings(value.hiddenSkills),
		hiddenSkillsByPath: byPath,
		allowLooseResources: strings(value.allowLooseResources),
		...(Array.isArray(value.lazyGroups) ? { lazyGroups: strings(value.lazyGroups) } : {}),
		...("hiddenSkillsOutside" in value ? { hiddenSkillsOutside: parseOutside(value.hiddenSkillsOutside) } : {}),
		...("toolGroups" in value ? { toolGroups: parseGroups(value.toolGroups) } : {}),
		...("descriptions" in value
			? { descriptions: Object.fromEntries(Object.entries(record(value.descriptions)).filter(([, v]) => typeof v === "string")) as Record<string, string> }
			: {}),
		...("guidelines" in value
			? { guidelines: Object.fromEntries(Object.entries(record(value.guidelines)).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, strings(v)])) }
			: {}),
		...(value.jev && typeof value.jev === "object" ? { jev: jevEntry(value.jev as Record<string, unknown>) } : {}),
	};
}

function jevEntry(value: Record<string, unknown>): { endpoint?: string; model?: string } {
	const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
	const endpoint = text(value.endpoint);
	const model = text(value.model);
	return { ...(endpoint ? { endpoint } : {}), ...(model ? { model } : {}) };
}

/** True when `cwd` is inside the checkout `prefix` names; `~` is expanded, and a trailing `*` matches any path starting so (`~/repos/acme*` covers its worktrees). */
export function insideCheckout(cwd: string, prefix: string): boolean {
	const root = prefix.startsWith("~") ? join(homedir(), prefix.slice(1)) : prefix;
	if (root.endsWith("*")) return cwd.startsWith(root.slice(0, -1));
	const trimmed = root.replace(/\/+$/, "");
	return cwd === trimmed || cwd.startsWith(`${trimmed}/`);
}

/** Read the host config; a read or parse failure yields the empty config and the error, never a throw. */
export function readHostConfig(path = hostConfigPath()): { config: HostConfig; error?: string } {
	if (!existsSync(path)) return { config: EMPTY_HOST_CONFIG };
	try {
		return { config: parseHostConfig(JSON.parse(readFileSync(path, "utf8"))) };
	} catch (e) {
		return { config: EMPTY_HOST_CONFIG, error: `${path}: ${(e as Error).message}` };
	}
}
