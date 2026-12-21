/**
 * Claude Code profiles for `/account`: each `~/.claude-pi-<name>` directory is one login, and
 * `~/.claude-pi` is a symlink to the one in use (same layout as `pi-claude-profile`). Pure
 * filesystem work plus the command's decision logic, with the home directory and the UI injected.
 */
import { readdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
