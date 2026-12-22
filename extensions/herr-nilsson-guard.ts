/**
 * herr-nilsson only orchestrates and never blocks: in a pane that claimed a herr-nilsson-<repo> mailbox, the main
 * session is refused question cards, waiting on a subagent, and edit/write outside the herr-nilsson folder in the agent
 * dir, and its bash commands are stopped after 30 seconds. Headless sessions (his subagents, which share the pane)
 * keep their tools. After an edit or write of the ledger or the standing orders, what `pages.sh check` finds wrong with
 * them (over a limit, a rule past its end date) is added to the result. A bash command that writes files elsewhere cannot be told apart reliably, so none is tried.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ledgerDir, pageProblems, readsNilssonMail } from "./nilsson-inbox.ts";

/** Seconds a herr-nilsson bash command may run. */
const BASH_LIMIT = 30;

const STOPPED = `herr-nilsson's bash commands are stopped after ${BASH_LIMIT} seconds, so he is never blocked. Run a long step in the background (\`setsid nohup … >log 2>&1 </dev/null &\`), and give other work to a background subagent or a new session.`;

/** The path edit/write really write for `input`: read as Pi reads it, then with every symlink followed. */
function realTarget(input: string, cwd: string, home: string): string {
	let p = input.replace(/[  -   　]/g, " ").replace(/^@/, "");
	if (p === "~" || p.startsWith("~/")) p = home + p.slice(1);
	else if (p.startsWith("file://")) p = fileURLToPath(p);
	return follow(path.resolve(cwd, p));
}

/** `file` with its symlinks followed, the parts that do not exist yet kept. */
function follow(file: string, hops = 0): string {
	try {
		return fs.realpathSync(file);
	} catch {}
	const parent = path.dirname(file);
	if (parent === file || hops > 40) return file;
	const dir = follow(parent, hops + 1);
	try {
		return follow(path.resolve(dir, fs.readlinkSync(file)), hops + 1); // a link to a file not there yet
	} catch {
		return path.join(dir, path.basename(file));
	}
}

export default function herrNilssonGuard(pi: ExtensionAPI, opts: { env?: NodeJS.ProcessEnv } = {}): void {
	const env = opts.env ?? process.env;
	const capped = new Set<string>();
	/** Edits and writes of a ledger or standing orders under way: tool call → the path of the pair, without `.md`. */
	const pages = new Map<string, string>();

	// Read on every call: the claim can come after the session started, and be given up.
	const isHerrNilsson = () => readsNilssonMail(env);

	pi.on("tool_call", async (event, ctx) => {
		if (!ctx.hasUI || !isHerrNilsson()) return;
		const input = event.input as Record<string, unknown>;
		const refuse = (reason: string) => ({ block: true, reason });
		switch (event.toolName) {
			case "ask_user_question":
				return refuse(
					"herr-nilsson opens no question card. Get it asked as a card in the owning session's tab: mail that session `ask the user: …` (`ask the user q<n>:` for a question it mailed), or start an `ask <slug>` session.",
				);
			case "Agent":
				if (input.run_in_background !== false) return;
				return refuse("herr-nilsson never waits on a subagent. Call it again without run_in_background: false; you are told when it finishes.");
			case "get_subagent_result":
				if (input.wait !== true) return;
				return refuse("herr-nilsson never waits on a subagent. Call it without wait, or end your turn: you are told when it finishes.");
			case "edit":
			case "write": {
				const own = follow(ledgerDir(env));
				const rel = path.relative(own, realTarget(String(input.path ?? ""), ctx.cwd, env.HOME || os.homedir()));
				if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
					const page = /^([^/]+?)(\.orders)?\.md$/.exec(rel);
					if (page && !/\.(archive|pre-takeover)$/.test(page[1])) pages.set(event.toolCallId, path.join(own, page[1]));
					return;
				}
				return refuse(`herr-nilsson writes only inside ${own} (a temp file goes in its tmp/). Give other work to a background subagent or a new session.`);
			}
			case "bash": {
				const asked = input.timeout;
				if (typeof asked === "number" && asked > 0 && asked < BASH_LIMIT) return;
				input.timeout = BASH_LIMIT;
				capped.add(event.toolCallId);
			}
		}
	});

	pi.on("tool_result", async (event) => {
		const base = pages.get(event.toolCallId);
		if (base) {
			pages.delete(event.toolCallId);
			const problems = event.isError ? undefined : pageProblems(base);
			return problems ? { content: [...event.content, { type: "text" as const, text: problems }] } : undefined;
		}
		if (!capped.delete(event.toolCallId) || !event.isError) return;
		if (!event.content.some((c) => c.type === "text" && c.text.includes(`Command timed out after ${BASH_LIMIT} seconds`))) return;
		return { content: [...event.content, { type: "text" as const, text: STOPPED }] };
	});
}
