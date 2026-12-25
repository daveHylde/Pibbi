/**
 * herr-nilsson only orchestrates and never blocks: in a pane that claimed a herr-nilsson-<repo> mailbox, the main
 * session is refused question cards, waiting on a subagent, and edit/write outside the herr-nilsson folder in the agent
 * dir, and its bash commands are stopped after 30 seconds. Headless sessions (his subagents, which share the pane)
 * keep their tools. After an edit or write of the ledger or the standing orders, what `pages.sh check` finds wrong with
 * them (over a limit, a rule past its end date) is added to the result. A bash command that writes files elsewhere cannot be told apart reliably, so none is tried.
 *
 * One refusal reaches further: in any session inside a herdr pane (with a mailbox or not), subagents too, a bash
 * command that moves the user's focus is refused. Its words are read as far as they tell: text that only mentions it passes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ledgerDir, pageProblems, readsNilssonMail } from "./nilsson-inbox.ts";
import { blockCall, recordGuard } from "./usage-stats.ts";

/** Seconds a herr-nilsson bash command may run. */
const BASH_LIMIT = 30;

const STOPPED = `herr-nilsson's bash commands are stopped after ${BASH_LIMIT} seconds, so he is never blocked. Run a long step in the background (\`setsid nohup … >log 2>&1 </dev/null &\`), and give other work to a background subagent or a new session.`;

const NO_FOCUS = "Never move the user's focus: name the tab instead (`herdr tab get <id>` gives its label), or pass --no-focus.";

/** A heredoc: the rest of its first line, then its body up to the tag. */
const HEREDOC = /(?<!<)<<(?!<)-?[ \t]*\\?(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?![^\n])/g;
/** A comment, a word with its quotes, or what ends a command or redirects it. */
const TOKEN = /(?<![^\s;|&()<>])#[^\n]*|(?:\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s'"\\`;|&()<>])+|[;|&()`\n<>]/g;
/** What may stand before the command itself. */
const PREFIX = /^(\w+=.*|-.*|\d+[smhd]?|!|\{|if|then|elif|else|while|until|do|sudo|env|exec|command|time|timeout|nice|nohup|setsid|xargs|heavy)$/s;
const SHELL = /^(ba|z|da|fi)?sh$/;

/** Whether `command` runs herdr so that the user's focus moves; a quoted string counts only where it is run. */
function movesFocus(command: string): boolean {
	// a heredoc's body is data, unless a shell or ssh reads it
	const code = command.replace(/\\\n/g, "").replace(HEREDOC, (all, _quote, _tag, rest: string, at: number, text: string) =>
		/(^|[\s;|&(/])((ba|z|da|fi)?sh|ssh)(\s|$)/.test(text.slice(text.lastIndexOf("\n", at) + 1, at) + rest) ? all : `${rest}\n`,
	);
	let words: string[] = [];
	const commands = [words];
	let redirect = false; // the next word is a redirect's file
	for (const [token] of code.matchAll(TOKEN)) {
		if (token.startsWith("#")) continue;
		if (/^[;|&()`\n<>]$/.test(token)) {
			redirect = /[<>]/.test(token);
			if (!redirect) commands.push((words = []));
			continue;
		}
		// double quotes still run what they substitute
		for (const [, quoted] of token.matchAll(/"((?:\\.|[^"\\])*)"/gs))
			for (const [, dollar, tick] of quoted.matchAll(/(?<!\\)(?:\$\(([\s\S]*)\)|`([^`]*)`)/g)) if (movesFocus(dollar ?? tick)) return true;
		if (!redirect) words.push(token.replace(/\\(.)|'([^']*)'|"((?:\\.|[^"\\])*)"/gs, (_, escaped, single, double) => escaped ?? single ?? double.replace(/\\(.)/gs, "$1")));
		redirect = false;
	}
	return commands.some(runsFocus);
}

/** Whether one simple command, its words unquoted, moves the focus. */
function runsFocus(words: string[]): boolean {
	const at = words.findIndex((word) => !PREFIX.test(word));
	if (at < 0) return false;
	const name = path.basename(words[at]);
	const args = words.slice(at + 1);
	if (name === "eval") return movesFocus(args.join(" "));
	if (SHELL.test(name)) return args.some((a) => /^-\w*c$/.test(a)) && args.some(movesFocus);
	if (name === "ssh") {
		const remote = args.findIndex((a) => path.basename(a) === "herdr");
		return remote < 0 ? args.some((a) => /\s/.test(a) && movesFocus(a)) : runsFocus(args.slice(remote));
	}
	if (name !== "herdr" || args.includes("--help") || args.includes("-h")) return false;
	if (args.includes("--focus")) return true;
	let i = 0;
	while (args[i]?.startsWith("-")) i += /^--(machine|session|remote)$/.test(args[i]) ? 2 : 1;
	const [group, verb, third] = args.slice(i);
	if (group === "pane" && verb === "run") return movesFocus(args.slice(i + 3).join(" "));
	return (/^(tab|pane|workspace|agent)$/.test(group) && verb === "focus") || (group === "plugin" && verb === "pane" && third === "focus");
}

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
		const input = event.input as Record<string, unknown>;
		const refuse = (name: string, reason: string) => blockCall(pi, name, reason);
		if (event.toolName === "bash" && env.HERDR_PANE_ID && movesFocus(String(input.command ?? ""))) return refuse("no-focus-move", NO_FOCUS);
		if (!ctx.hasUI || !isHerrNilsson()) return;
		switch (event.toolName) {
			case "ask_user_question":
				return refuse(
					"herr-nilsson-no-card",
					"herr-nilsson opens no question card. Get it asked as a card in the owning session's tab: mail that session `ask the user: …` (`ask the user q<n>:` for a question it mailed), or start an `ask <slug>` session.",
				);
			case "Agent":
				if (input.run_in_background !== false) return;
				return refuse("herr-nilsson-no-wait", "herr-nilsson never waits on a subagent. Call it again without run_in_background: false; you are told when it finishes.");
			case "get_subagent_result":
				if (input.wait !== true) return;
				return refuse("herr-nilsson-no-wait", "herr-nilsson never waits on a subagent. Call it without wait, or end your turn: you are told when it finishes.");
			case "edit":
			case "write": {
				const own = follow(ledgerDir(env));
				const rel = path.relative(own, realTarget(String(input.path ?? ""), ctx.cwd, env.HOME || os.homedir()));
				if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
					const page = /^([^/]+?)(\.orders)?\.md$/.exec(rel);
					if (page && !/\.(archive|pre-takeover)$/.test(page[1])) pages.set(event.toolCallId, path.join(own, page[1]));
					return;
				}
				return refuse("herr-nilsson-own-folder", `herr-nilsson writes only inside ${own} (a temp file goes in its tmp/). Give other work to a background subagent or a new session.`);
			}
			case "bash": {
				const asked = input.timeout;
				if (typeof asked === "number" && asked > 0 && asked < BASH_LIMIT) return;
				input.timeout = BASH_LIMIT;
				recordGuard(pi, "herr-nilsson-bash-limit");
				capped.add(event.toolCallId);
			}
		}
	});

	pi.on("tool_result", async (event) => {
		const base = pages.get(event.toolCallId);
		if (base) {
			pages.delete(event.toolCallId);
			const problems = event.isError ? undefined : pageProblems(base);
			if (!problems) return undefined;
			recordGuard(pi, "herr-nilsson-page-limits");
			return { content: [...event.content, { type: "text" as const, text: problems }] };
		}
		if (!capped.delete(event.toolCallId) || !event.isError) return;
		if (!event.content.some((c) => c.type === "text" && c.text.includes(`Command timed out after ${BASH_LIMIT} seconds`))) return;
		recordGuard(pi, "herr-nilsson-bash-stopped");
		return { content: [...event.content, { type: "text" as const, text: STOPPED }] };
	});
}
