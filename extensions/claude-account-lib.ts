/**
 * Claude Code profiles for `/account`: each `~/.claude-pi-<name>` directory is one login, and
 * `~/.claude-pi` is a symlink to the one in use (same layout as `pi-claude-profile`). Pure
 * filesystem work plus the command's decision logic, with the home directory and the UI injected.
 */
import { readdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentDirPath, isRecord, pibbiSettings, settingsFilePath } from "./settings-file.ts";

export interface Profile {
	name: string;
	email: string | null;
	active: boolean;
}

export interface AccountContext {
	ui: {
		select(title: string, options: string[]): Promise<string | undefined>;
		notify(message: string, kind?: "info" | "warning" | "error"): void;
	};
	reload(): Promise<void>;
}

const PREFIX = ".claude-pi-";

function real(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

/** The account a profile is signed in as; the token file next to it is never read. */
function emailOf(dir: string): string | null {
	try {
		const email = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf8"))?.oauthAccount?.emailAddress;
		return typeof email === "string" && email ? email : null;
	} catch {
		return null;
	}
}

export function listProfiles(home: string = homedir()): Profile[] {
	const active = real(join(home, ".claude-pi"));
	return readdirSync(home)
		.filter((entry) => entry.startsWith(PREFIX) && real(join(home, entry)))
		.sort()
		.map((entry) => ({
			name: entry.slice(PREFIX.length),
			email: emailOf(join(home, entry)),
			active: real(join(home, entry)) === active,
		}));
}

/** The exact name, else the one profile the prefix selects; none when it selects zero or several. */
export function matchProfile(profiles: Profile[], query: string): Profile | undefined {
	const exact = profiles.find((profile) => profile.name === query);
	if (exact) return exact;
	const hits = profiles.filter((profile) => profile.name.startsWith(query));
	return hits.length === 1 ? hits[0] : undefined;
}

/** Repoints `~/.claude-pi` at the profile through a temp link, so it never dangles. */
export function switchProfile(name: string, home: string = homedir()): void {
	const link = join(home, ".claude-pi");
	const tmp = `${link}.tmp${process.pid}`;
	symlinkSync(join(home, PREFIX + name), tmp);
	renameSync(tmp, link);
}

/**
 * Points this process at the active profile's own directory instead of the link, so a later switch
 * cannot move a running turn's transcript or login to the other profile. A config directory that is
 * not one of these profiles stays as it is.
 */
export function pinProfile(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): void {
	const link = join(home, ".claude-pi");
	const dir = env.CLAUDE_CONFIG_DIR;
	const target = real(link);
	if (target && dir && (dir === link || dir.startsWith(join(home, PREFIX)))) env.CLAUDE_CONFIG_DIR = target;
}

const label = (profile: Profile) => `${profile.active ? "* " : "  "}${profile.name}  ${profile.email ?? "not signed in"}`;

export async function runAccount(args: string, ctx: AccountContext, home: string = homedir()): Promise<void> {
	const profiles = listProfiles(home);
	const query = args.trim();
	let target: Profile | undefined;
	if (query) {
		target = matchProfile(profiles, query);
		if (!target) {
			const names = profiles.map((profile) => profile.name).join(", ") || "none";
			ctx.ui.notify(`No profile matches '${query}'. Valid names: ${names}`, "error");
			return;
		}
	} else {
		const picked = await ctx.ui.select("Claude account", profiles.map(label));
		target = profiles.find((profile) => label(profile) === picked);
		if (!target) return;
	}
	const who = target.email ?? target.name;
	if (target.active) {
		ctx.ui.notify(`Already on ${who}`, "info");
		return;
	}
	switchProfile(target.name, home);
	ctx.ui.notify(`Switched to ${who}; reloading`, "info");
	await ctx.reload();
}

const DEFAULT_AT_PERCENT = 98;

function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return undefined;
		throw error;
	}
}

/**
 * Whether the profile's last known 5-hour or 7-day usage is at the limit. The claude-bridge footer
 * keeps that usage in a cache file per profile. Usage only grows until the window resets, so an old
 * reading at the limit still holds, and one from a window that has reset says nothing.
 */
function isFull(profile: Profile, atPercent: number, agentDir: string | undefined, now: number): boolean {
	const cache = readJson(join(agentDirPath(agentDir), "tmp", `usage-claude-bridge-claude-pi-${profile.name}.json`));
	const usage = isRecord(cache) && isRecord(cache.usage) ? cache.usage : {};
	return [usage.five_hour, usage.seven_day].some(
		(window) => isRecord(window) && Number(window.utilization) >= atPercent && Date.parse(String(window.resets_at)) > now,
	);
}

/**
 * Switches to the next account in `pibbi.accountSwap.accounts` with room left when the active one is
 * listed and at the limit; returns the profile switched to. Unlisted accounts are never left or picked.
 */
export function autoSwap(agentDir?: string, home: string = homedir(), now: number = Date.now()): Profile | undefined {
	const settings = readJson(settingsFilePath(agentDir));
	const config = pibbiSettings(isRecord(settings) ? settings : undefined).accountSwap;
	if (!isRecord(config) || !Array.isArray(config.accounts)) return undefined;
	const atPercent = typeof config.atPercent === "number" ? config.atPercent : DEFAULT_AT_PERCENT;
	const profiles = listProfiles(home);
	const listed = config.accounts.flatMap((email) => profiles.find((profile) => profile.email === email) ?? []);
	const active = listed.find((profile) => profile.active);
	if (!active || !isFull(active, atPercent, agentDir, now)) return undefined;
	const target = listed.find((profile) => !profile.active && !isFull(profile, atPercent, agentDir, now));
	if (target) switchProfile(target.name, home);
	return target;
}
