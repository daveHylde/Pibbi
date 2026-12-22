/**
 * herr-nilsson's board comes back by itself: when a main session starts in a pane that claimed a herr-nilsson-<repo>
 * mailbox (herdr restores it after a reboot, the claim in place), board-up.sh starts tingfinn beside him if it is not
 * running, and with it the merge train and the dispatcher. It runs detached, so the start never waits; a failure comes
 * to his inbox in one line. Headless sessions (subagents, `pi -p`) are left alone.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mailboxesFor, mailRoot } from "./nilsson-inbox.ts";

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson");

/** $1 board-up.sh, $2 pane, $3 mail.sh, $4 mailbox. */
const RUN = `err=$(bash "$1" "$2" 2>&1 >/dev/null) || bash "$3" send "$4" "board-up failed, no tingfinn started: \${err##*$'\\n'}"`;

export default function (pi: ExtensionAPI, opts: { env?: NodeJS.ProcessEnv; script?: string } = {}) {
	const env = opts.env ?? process.env;
	pi.on("session_start", (_e, ctx) => {
		const pane = env.HERDR_PANE_ID;
		if (!pane || !ctx.hasUI) return;
		const box = mailboxesFor(mailRoot(env), pane)
			.map((dir) => path.basename(dir))
			.find((name) => name.startsWith("herr-nilsson-"));
		if (!box) return;
		const args = ["-c", RUN, "board-up", opts.script ?? path.join(SKILL, "board-up.sh"), pane, path.join(SKILL, "mail.sh"), box];
		spawn("bash", args, { cwd: ctx.cwd, env, detached: true, stdio: "ignore" })
			.on("error", () => {}) // no bash, no board: nothing to tell it with
			.unref();
	});
}
