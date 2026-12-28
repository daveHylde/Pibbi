/**
 * Host setup — the defaults Pibbi owns, and the checks that say what a machine is still missing.
 *
 * Two jobs, both idempotent and both silent until there is something to say:
 *
 * 1. **Merge-write.** Settings Pibbi governs and the policy configs its absorbed extensions read
 *    are written only when a key is absent, so a machine with opinions keeps them; a later
 *    `pi update --extensions` never gives a user back a value they changed. Pibbi never writes
 *    auth, trust, sessions or caches.
 * 2. **Detect.** Doctor findings for a machine whose package pins have drifted, whose governed
 *    keys were edited away, or whose pi config directory holds extension/agent/prompt/theme files
 *    no package ships — the last is what stops the local tree from quietly re-growing.
 *
 * Everything machine-specific (LSP binary paths, provider keys, per-host provider entries) is the
 * setup wizard's business: this file only notices that the wizard has not run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, promises as fs, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hostConfigPath, type HostConfig, readHostConfig } from "./host-config.ts";
import { agentDirPath, isRecord, settingsFilePath } from "./settings-file.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = join(HERE, "..", "config");
const PACKAGE_JSON = join(HERE, "..", "package.json");

/**
 * Settings Pibbi sets when a machine has no opinion. Deliberately generic: no provider, model or
 * `defaultProjectTrust` (a distribution must not decide whom you trust), and no per-model token
 * budget — those belong to the host or to a profile.
 */
export const SETTINGS_DEFAULTS: Record<string, unknown> = {
	theme: "matte-black",
	steeringMode: "all",
	followUpMode: "all",
	doubleEscapeAction: "tree",
	hideThinkingBlock: true,
	collapseChangelog: true,
	quietStartup: false,
	tuiMode: "fullscreen",
	enableSkillCommands: true,
};

/** The policy configs absorbed extensions keep in the agent directory, and the file each ships. */
export const CONFIG_FILES: Array<{ name: string; file: string }> = [
	{ name: "subagents.json", file: "subagents.json" },
	{ name: "pi-vcc-config.json", file: "pi-vcc-config.json" },
	{ name: "hermes-memory-config.json", file: "hermes-memory-config.json" },
	{ name: "mcp-adapter.json", file: "mcp-adapter.json" },
];

/** A marker the wizard writes, so "has the host been set up" needs no probing on every start. */
export const SETUP_MARKER = ".pibbi-setup.json";

/** Where the shipped defaults live, so a caller (doctor, wizard, tests) can read them directly. */
export function configDir(): string {
	return CONFIG_DIR;
}

/** Settings keys Pibbi would add: absent only, never a differing value. */
export function missingSettings(settings: Record<string, unknown> | undefined, defaults = SETTINGS_DEFAULTS): Record<string, unknown> {
	const current = isRecord(settings) ? settings : {};
	return Object.fromEntries(Object.entries(defaults).filter(([key]) => !(key in current)));
}

/** Keys of `defaults` absent from `current`, one level deep: what a config merge would add. */
export function missingKeys(current: unknown, defaults: Record<string, unknown>): Record<string, unknown> {
	const existing = isRecord(current) ? current : {};
	return Object.fromEntries(Object.entries(defaults).filter(([key]) => !(key in existing)));
}

/** Merge a JSON patch into a file, creating it when absent; a file that is not a JSON object is left alone. */
export async function mergeJsonFile(file: string, patch: Record<string, unknown>): Promise<boolean> {
	let parsed: unknown = {};
	try {
		const text = (await fs.readFile(file, "utf8")).trim();
		parsed = text === "" ? {} : JSON.parse(text);
	} catch (error) {
		if ((error as { code?: string }).code !== "ENOENT") return false;
	}
	if (!isRecord(parsed)) return false;
	const merged = { ...parsed, ...missingKeys(parsed, patch) };
	if (Object.keys(merged).length === Object.keys(parsed).length) return false;
	await fs.mkdir(dirname(file), { recursive: true });
	await fs.writeFile(file, `${JSON.stringify(merged, null, 2)}\n`);
	return true;
}

/** Merge Pibbi's governed settings plus every policy config; returns the files it touched. */
export async function applyDefaults(agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR)): Promise<string[]> {
	const touched: string[] = [];
	const settings = settingsFilePath(agentDir);
	try {
		const text = (await fs.readFile(settings, "utf8")).trim();
		const parsed: unknown = text === "" ? {} : JSON.parse(text);
		if (isRecord(parsed)) {
			const patch = missingSettings(parsed);
			if (Object.keys(patch).length > 0) {
				const tmp = `${settings}.tmp`;
				await fs.writeFile(tmp, `${JSON.stringify({ ...parsed, ...patch }, null, 2)}\n`);
				await fs.rename(tmp, settings);
				touched.push(settings);
			}
		}
	} catch {
		// A missing or unreadable settings.json is Pi's to create; never invent one here.
	}
	for (const config of CONFIG_FILES) {
		const shipped = join(CONFIG_DIR, config.file);
		let defaults: unknown;
		try {
			defaults = JSON.parse(readFileSync(shipped, "utf8"));
		} catch {
			continue;
		}
		if (!isRecord(defaults)) continue;
		if (await mergeJsonFile(join(agentDir, config.name), defaults)) touched.push(join(agentDir, config.name));
	}
	return touched;
}

/** Drift between the versions Pibbi pins and the versions in its own node_modules (a stale install). */
export function pinDrift(packageJsonPath = PACKAGE_JSON, installedRoot = join(dirname(packageJsonPath), "node_modules")): string[] {
	let pins: Record<string, string>;
	try {
		const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { dependencies?: Record<string, string> };
		pins = manifest.dependencies ?? {};
	} catch {
		return [];
	}
	const notes: string[] = [];
	for (const [name, pinned] of Object.entries(pins)) {
		if (!/^\d/.test(pinned)) continue; // only exact pins are a promise Pibbi makes
		let installed: string | undefined;
		try {
			installed = (JSON.parse(readFileSync(join(installedRoot, name, "package.json"), "utf8")) as { version?: string }).version;
		} catch {
			continue; // not installed here: the doctor's dependency probe already says so
		}
		if (installed !== undefined && installed !== pinned) notes.push(`${name}: installed ${installed}, Pibbi pins ${pinned}`);
	}
	return notes;
}

/** The commit the Pibbi install at `root` is on, or undefined when it is not a git checkout. */
export function installHead(root = dirname(PACKAGE_JSON)): string | undefined {
	if (!existsSync(join(root, ".git"))) return undefined;
	try {
		return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return undefined;
	}
}

/** What a live session says when `pi update` moved the install past the commit it loaded (`loaded` is its commit at load). */
export function staleSessionNote(loaded: string | undefined, current: string | undefined): string | undefined {
	if (loaded === undefined || current === undefined || loaded === current) return undefined;
	return "Pibbi was updated since this session started — restart pi: this session still runs the old extensions, rules and agent types.";
}

/**
 * The commit this process loaded from `root` and the one installed there now; `notify` hears once when they differ.
 * The loaded one is kept for the process's life: `/new` and a handoff run the extensions again, but keep the old code.
 */
export function staleSessionWatch(
	notify: (note: string) => void,
	root = dirname(PACKAGE_JSON),
): () => { loaded: string | undefined; installed: string | undefined } {
	const atLoad = ((globalThis as Record<symbol, unknown>)[Symbol.for("pibbi:loaded-head")] ??= new Map()) as Map<string, string | undefined>;
	if (!atLoad.has(root)) atLoad.set(root, installHead(root));
	const loaded = atLoad.get(root);
	let said = false;
	return () => {
		const installed = installHead(root);
		const note = said ? undefined : staleSessionNote(loaded, installed);
		if (note !== undefined) {
			said = true;
			notify(note);
		}
		return { loaded, installed };
	};
}

/**
 * A git-installed Pibbi (`<agentDir>/git/…`) that is behind its upstream or carries local edits: the running
 * skills and rules are then not the merged ones. A dev checkout outside `<agentDir>/git` is never reported.
 */
export function installStaleness(root = dirname(PACKAGE_JSON), agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR)): string[] {
	if (!root.startsWith(join(agentDir, "git") + "/") || !existsSync(join(root, ".git"))) return [];
	const git = (...args: string[]): string | undefined => {
		try {
			return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			return undefined;
		}
	};
	git("fetch", "--quiet"); // offline: compare against the last fetch
	const notes: string[] = [];
	const behind = Number(git("rev-list", "--count", "HEAD..@{upstream}")?.trim() ?? 0);
	if (behind > 0) notes.push(`Pibbi install at ${root} is ${behind} commit(s) behind its upstream — run: pibbi-update (in this session: !pibbi-update)`);
	// Pi's `npm install` reformats the committed package-lock.json on every install, so it is never a finding.
	const changed = (git("status", "--porcelain") ?? "")
		.split("\n")
		.filter(Boolean)
		.map((line) => line.slice(3))
		.filter((file) => file !== "package-lock.json");
	if (changed.length > 0) notes.push(`Pibbi install at ${root} has local changes (${changed.join(", ")}) — see: git -C ${root} diff`);
	return notes;
}

/** Loose resources: files in the pi config directory that Pibbi neither ships nor the host vouched for. */
export function looseResources(
	agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR),
	host: HostConfig = readHostConfig().config,
): string[] {
	const allowed = new Set(host.allowLooseResources);
	const found: string[] = [];
	for (const kind of ["extensions", "agents", "prompts", "themes"]) {
		let entries: string[] = [];
		try {
			entries = readDirNames(join(agentDir, kind));
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (allowed.has(entry) || allowed.has(`${kind}/${entry}`)) continue;
			if (entry.startsWith(".")) continue;
			found.push(`${kind}/${entry}`);
		}
	}
	return found;
}

function readDirNames(dir: string): string[] {
	return readdirSync(dir);
}

/** Has the host been through the setup wizard (or declared it does not need it)? */
export function setupState(agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR)): { done: boolean; marker: string } {
	const marker = join(agentDir, SETUP_MARKER);
	return { done: existsSync(marker), marker };
}

export default function hostSetup(pi: {
	on(event: string, handler: (event: unknown, ctx: { ui: { notify(message: string, level?: "info" | "warning" | "error"): void } }) => void): void;
}) {
	let reported = false;
	pi.on("session_start", (_event, ctx) => {
		void (async () => {
			const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
			const touched = await applyDefaults(agentDir);
			if (touched.length > 0) ctx.ui.notify(`pibbi: filled in defaults in ${touched.map((f) => f.split("/").pop()).join(", ")} (change a value and Pibbi leaves it alone)`, "info");
			if (reported) return;
			reported = true;
			const { done, marker } = setupState(agentDir);
			if (!done)
				ctx.ui.notify(`pibbi: this host has not run the setup wizard (\`pibbi-setup\`), which writes machine paths and provider setup; run \`scripts/pibbi-setup\` from the Pibbi package`, "info");
			const loose = looseResources(agentDir);
			if (loose.length > 0)
				ctx.ui.notify(
					`pibbi: ${loose.length} local resource(s) no package ships (${loose.slice(0, 4).join(", ")}${loose.length > 4 ? ", …" : ""}) — they will not survive a fresh machine; list them in ${hostConfigPath()} "allowLooseResources" to silence this`,
					"warning",
				);
			void marker;
		})().catch((error: unknown) =>
			ctx.ui.notify(`pibbi: could not write config defaults (${error instanceof Error ? error.message : String(error)})`, "warning"),
		);
	});
}
