/**
 * Anthropic account indicator: shows the claude.ai account the claude-bridge
 * provider bills, so a bridge request never lands on the wrong account.
 *
 * The bridge runs Claude Code from `CLAUDE_CONFIG_DIR`, falling back to
 * `~/.claude`. The account email lives in that dir's `.claude.json` under
 * `oauthAccount.emailAddress`; Claude Code keeps the default dir's record at
 * `~/.claude.json`, so that is tried too when the variable is unset. The file
 * is re-read whenever its mtime changes. Hidden for every other provider, and
 * when no readable record carries an email.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STATUS_KEY = "anthropic-account";

type Env = Record<string, string | undefined>;

export function claudeConfigDir(env: Env = process.env, home: string = homedir()): string {
	return env.CLAUDE_CONFIG_DIR || join(home, ".claude");
}

/** Account record candidates, most specific first. */
export function accountFiles(env: Env = process.env, home: string = homedir()): string[] {
	const files = [join(claudeConfigDir(env, home), ".claude.json")];
	if (!env.CLAUDE_CONFIG_DIR) files.push(join(home, ".claude.json"));
	return files;
}

const cache = new Map<string, { mtime: number; email: string | null }>();

function readEmail(file: string): string | null {
	try {
		const mtime = statSync(file).mtimeMs;
		const hit = cache.get(file);
		if (hit?.mtime === mtime) return hit.email;
		let email: string | null = null;
		try {
			const value = JSON.parse(readFileSync(file, "utf8"))?.oauthAccount?.emailAddress;
			email = typeof value === "string" && value ? value : null;
		} catch {
			email = null;
		}
		cache.set(file, { mtime, email });
		return email;
	} catch {
		return null;
	}
}

export function accountEmail(env: Env = process.env, home: string = homedir()): string | null {
	for (const file of accountFiles(env, home)) {
		const email = readEmail(file);
		if (email) return email;
	}
	return null;
}

export default function (pi: ExtensionAPI) {
	const update = (ctx: any) => {
		const email = ctx.model?.provider === "claude-bridge" ? accountEmail() : null;
		if (!email) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		// Icon: nf-md-account_circle_outline. Some terminals draw it two cells wide
		// over a following plain space, so a no-break space keeps the gap.
		ctx.ui.setStatus(STATUS_KEY, `\u{f0b55} \u00a0${email}`);
	};

	pi.on("session_start", (_e, ctx) => update(ctx));
	pi.on("turn_start", (_e, ctx) => update(ctx));
	pi.on("turn_end", (_e, ctx) => update(ctx));
	pi.on("model_select", (_e, ctx) => update(ctx));
}
