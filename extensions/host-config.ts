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
 *     "hiddenSkills": ["prod-triage"],                       // never indexed, `/skill:name` still works
 *     "hiddenSkillsByPath": [                                // hidden only inside a checkout
 *       { "path": "~/repos/acme", "skills": ["thunderbird-cli", "wizard"] }
 *     ],
 *     "allowLooseResources": ["my-own-extension.ts"]         // doctor stops warning about these
 *   }
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type HiddenSkillsByPath = { path: string; skills: string[] };

export type HostConfig = {
	hiddenSkills: string[];
	hiddenSkillsByPath: HiddenSkillsByPath[];
	/** Names (``x.ts`` or ``agents/x.md``) the host keeps locally on purpose; doctor leaves them alone. */
	allowLooseResources: string[];
	/** Slim tool groups that start undeclared; absent means slim's default. Known group names only are used. */
	lazyGroups?: string[];
	/** jev's Requesty route; absent fields take `jev.ts`'s documented defaults. Written by `pibbi-setup`. */
	jev?: { endpoint?: string; model?: string };
};

export const EMPTY_HOST_CONFIG: HostConfig = { hiddenSkills: [], hiddenSkillsByPath: [], allowLooseResources: [] };

export function hostConfigPath(): string {
	return process.env.PI_PIBBI_HOST ?? join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "pibbi-host.json");
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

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
		...(value.jev && typeof value.jev === "object" ? { jev: jevEntry(value.jev as Record<string, unknown>) } : {}),
	};
}

function jevEntry(value: Record<string, unknown>): { endpoint?: string; model?: string } {
	const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
	const endpoint = text(value.endpoint);
	const model = text(value.model);
	return { ...(endpoint ? { endpoint } : {}), ...(model ? { model } : {}) };
}

/** True when `cwd` is inside the checkout `prefix` names; `~` is expanded. */
export function insideCheckout(cwd: string, prefix: string): boolean {
	const root = prefix.startsWith("~") ? join(homedir(), prefix.slice(1)) : prefix;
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
