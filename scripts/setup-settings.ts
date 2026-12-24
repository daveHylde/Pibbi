/**
 * The settings in force, for the setup report: each one's value, its default and whether any code reads it.
 * A value is shown only when it cannot be a secret: a flag, a number, or text of a few known keys.
 */
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { agentDirPath, isRecord } from "../extensions/settings-file.ts";
import { maskSecrets } from "../extensions/usage-stats.ts";
import { read, ROOT } from "./setup-inventory.ts";

export type Setting = { id: string; name: string; value: boolean | number | string | null; default: unknown; read: boolean | null };

/** The objects whose keys are settings of their own; any other object is one setting, as its keys may be anything. */
const GROUPS = new Set(["compaction", "retry", "terminal", "images", "pibbi", "pibbi.accountSwap", "pibbi.coreRules", "pibbi.verifyGate"]);
/** The keys whose text is a choice from a list, never a secret. */
const SHOWN_TEXT = new Set(["theme", "defaultProvider", "defaultModel", "defaultThinkingLevel", "defaultProjectTrust", "steeringMode", "followUpMode", "doubleEscapeAction", "tuiMode", "lastChangelogVersion", "pibbi.profile", "pibbi.verifyGate.mode"]);
const SECRET_NAME = /(pin|token|key|secret|password)$/i;
/** Pibbi's own defaults that are fixed values; README says what each does. */
const PIBBI_DEFAULTS: Record<string, unknown> = {
	"pibbi.coreRules.enabled": true,
	"pibbi.coreRules.disabled": [],
	"pibbi.coreRules.dedup": true,
	"pibbi.retroNotes": false,
	"pibbi.verifyGate.mode": "on",
};

function shown(name: string, value: unknown): Setting["value"] {
	if (value === null || typeof value === "boolean") return value;
	if (typeof value === "number") return SECRET_NAME.test(name) ? "(number, not shown)" : value;
	if (typeof value === "string") return SHOWN_TEXT.has(name) && maskSecrets(value) === value && value.length <= 60 ? value : "(text, not shown)";
	return Array.isArray(value) ? `(list of ${value.length})` : "(object)";
}

/** Each setting of a settings object; a key that does not look like a setting's name is left out. */
function flatten(object: Record<string, unknown>, prefix = ""): Array<[string, unknown]> {
	return Object.entries(object).flatMap(([key, value]) => {
		if (!/^[A-Za-z][\w.-]{0,60}$/.test(key) || maskSecrets(key) !== key) return [];
		const name = prefix + key;
		return GROUPS.has(name) && isRecord(value) ? flatten(value, `${name}.`) : [[name, value] as [string, unknown]];
	});
}

/** Pi's own directory, or undefined when this copy cannot find it. */
function piDir(): string | undefined {
	try {
		return dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))));
	} catch {
		return undefined;
	}
}

function code(dirs: string[]): string {
	return dirs
		.flatMap((dir) => {
			try {
				return readdirSync(dir, { recursive: true, encoding: "utf8" })
					.filter((file) => /\.(ts|js|mjs|sh)$/.test(file) && !file.endsWith(".d.ts") && !file.includes("node_modules"))
					.map((file) => read(join(dir, file)));
			} catch {
				return [];
			}
		})
		.join("\n");
}

/** Pi's documented defaults, from the tables of its settings doc. */
function piDefaults(pi: string | undefined): Map<string, unknown> {
	const out = new Map<string, unknown>();
	for (const [, name, value] of (pi ? read(join(pi, "docs", "settings.md")) : "").matchAll(/^\| `([\w.]+)` \|.*?\| `([^`|]+)` \|[^|]*\|\s*$/gm)) {
		try {
			out.set(name, JSON.parse(value));
		} catch {
			// a default in words
		}
	}
	return out;
}

/** The global settings, and each repo's own as `<repo>:<name>`. */
export function settings(repos: string[]): Setting[] {
	const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
	// The installed copy of a repo has the same name as its checkout, and comes after it.
	const byName = new Map([...repos].sort((a, b) => Number(a.includes("/.pi/agent/git/")) - Number(b.includes("/.pi/agent/git/"))).reverse().map((repo) => [basename(repo), repo]));
	const files = [["", join(agentDir, "settings.json")], ...[...byName].map(([name, repo]) => [`${name}:`, join(repo, ".pi", "settings.json")])];
	const pi = piDir();
	const pibbiCode = code(["extensions", "scripts", "skills", "vendor"].map((dir) => join(ROOT, dir)));
	const otherCode = `${code([...(pi ? [join(pi, "dist")] : []), join(agentDir, "npm", "node_modules")])}\n${pibbiCode}`;
	const defaults = piDefaults(pi);
	const out: Setting[] = [];
	for (const [scope, file] of files) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(read(file));
		} catch {
			continue;
		}
		for (const [name, value] of isRecord(parsed) ? flatten(parsed) : []) {
			const ours = name.startsWith("pibbi.");
			const found = new RegExp(`\\b${name.split(".").at(-1)}\\b`).test(ours ? pibbiCode : otherCode);
			const preset = (ours ? PIBBI_DEFAULTS[name] : defaults.get(name)) ?? null;
			// Without Pi's code, a setting nothing here reads may still be Pi's.
			out.push({ id: `setting:${scope}${name}`, name: `${scope}${name}`, value: shown(name, value), default: preset, read: found || ours || pi ? found : null });
		}
	}
	return out;
}
