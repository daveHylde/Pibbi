/**
 * `/account`: switch the Claude Code profile (`~/.claude-pi` symlink) and reload so it takes effect.
 * With `pibbi.accountSwap` set, a check every minute also switches when the active account nears its
 * usage limit. That switch does not reload, which would cut off a running turn: the bridge starts
 * Claude Code anew for each turn, so every session's next turn runs on the new account.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ACCOUNT_SWITCHED } from "./auto-continue/lib.ts";
import { autoSwap, listProfiles, runAccount } from "./claude-account-lib.ts";

const CHECK_MS = 60_000;

interface Options {
	home?: string;
	agentDir?: string;
	every?: (fn: () => void) => () => void;
}

function everyMinute(fn: () => void): () => void {
	const timer = setInterval(fn, CHECK_MS);
	timer.unref();
	return () => clearInterval(timer);
}

export default function (pi: ExtensionAPI, { home, agentDir = process.env.PI_CODING_AGENT_DIR, every = everyMinute }: Options = {}) {
	pi.registerCommand("account", {
		description: "Switch the Claude account: /account [name or prefix]",
		handler: (args, ctx) => runAccount(args, ctx),
	});

	let stop = () => {};
	pi.on("session_start", (_event, ctx) => {
		const activeName = () => listProfiles(home).find((profile) => profile.active)?.name;
		let seen: string | undefined;
		let warned: string | undefined;
		const check = () => {
			if (ctx.model?.provider !== "claude-bridge") return;
			try {
				const swapped = autoSwap(agentDir, home);
				if (swapped) ctx.ui.notify(`Claude usage limit near: switched to ${swapped.email}`, "info");
				const name = activeName();
				if (name !== seen) pi.events.emit(ACCOUNT_SWITCHED, undefined);
				seen = name;
			} catch (error) {
				const message = `Account auto-swap: ${(error as Error).message}`;
				if (message !== warned) ctx.ui.notify(message, "warning");
				warned = message;
			}
		};
		stop();
		seen = activeName();
		stop = every(check);
	});
	pi.on("session_shutdown", () => stop());
}
