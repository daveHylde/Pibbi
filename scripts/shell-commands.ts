/**
 * What a shell command runs, and what that needs of the user.
 *
 * Two readings. `scriptsIn` finds every script a command names anywhere, quoted text included, for a check that may
 * not miss one (the wizard's master-password refusal and its card). `commandsRun` follows only what stands where a command
 * stands, into `bash -c`, `ssh` and the scripts it runs, for a check that must not take an argument for a command: the
 * pane guard (extensions/pane-prompt-guard.ts) and the wizard's YubiKey check. What it cannot read, it leaves out.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { programWords } from "./heavy-rewrite.ts";

const SCRIPT = /\.(ba|z|fi)?sh$|\.(py|rb|pl|[cm]?[jt]s)$/;

/** A command that runs the file it is given, whatever that file looks like. */
const RUNNER = /^(.*\/)?((ba|z|fi|da|k)?sh|source|\.|python[\d.]*|node|bun|ruby|perl)$/;

/** Of those, the ones that read it as shell. */
const SHELL = /^(.*\/)?((ba|z|fi|da|k)?sh|source|\.)$/;

/** Words that may stand before the command itself: assignments, options, shell keywords and commands that run another. */
const PREFIX = /^(\w+=.*|-.*|\d+[smhd]?|!|\{|if|then|elif|else|while|until|do|sudo|env|exec|command|time|timeout|nice|nohup|xargs)$/s;

/** The option with which `runner` runs inline code or a module (`bash -c`, `python3 -m`, `node -e`), not a file. */
const inlineOption = (runner: string) => (SHELL.test(runner) ? /^-\w*c$/ : /^-(\w*[cemp]|-eval|-print)$/);

const isFile = (file: string) => {
	try {
		return statSync(file).isFile();
	} catch {
		return false; // no such file, or a word no path can be, e.g. a long string
	}
};

/** Whether the regular file `file` is a script: by its name, or by a `#!` line, read alone so a large data file stays unread. */
function isScript(file: string): boolean {
	if (SCRIPT.test(file)) return true;
	const fd = openSync(file, "r");
	try {
		const head = Buffer.alloc(2);
		readSync(fd, head);
		return head.toString() === "#!";
	} finally {
		closeSync(fd);
	}
}

/** Where in `words` the file stands that the runner at `runner` runs: the first one after it, as its options, their values and a subcommand are no files; -1 without one. */
function scriptAfter(words: string[], runner: number, isFileAt: (i: number) => boolean): number {
	const script = words.findIndex((_, i) => i > runner && isFileAt(i));
	return words.slice(runner + 1, Math.max(script, 0)).some((word) => inlineOption(words[runner]!).test(word)) ? -1 : script;
}

const stripComments = (code: string) => code.replace(/^[ \t]*(#|\/\/).*$/gm, "");

/** The words of each simple command in `command`, quotes resolved; a quoted string is read as commands too (`bash -c "…"`). */
function commandsIn(command: string): string[][] {
	let words: string[] = [];
	let redirect = false; // the next word is a redirect's file, not the command's
	const commands = [words];
	for (const [token] of command.matchAll(/(\\.|'[^']*'|"(\\.|[^"\\])*"|[^\s'"\\`;|&()<>])+|[;|&()`\n<>]/gs)) {
		if (/^[;|&()`\n<>]$/.test(token)) {
			redirect = /[<>]/.test(token);
			if (!redirect) commands.push((words = []));
			continue;
		}
		const word = token.replace(/\\(.)|'([^']*)'|"((\\.|[^"\\])*)"/gs, (_, escaped, single, double) => escaped ?? single ?? double.replace(/\\(.)/gs, "$1"));
		if (!redirect) words.push(word);
		redirect = false;
		if (/[\s;|&()`]/.test(word)) commands.push(...commandsIn(word));
	}
	return commands;
}

/** The scripts a command names, as far as its words show, a `cd` before them followed: each one's path and its lines that do not start with `#` or `//`. */
export function scriptsIn(command: string, cwd: string): { file: string; code: string }[] {
	const run = new Set<string>(); // files an interpreter is given
	const named = new Set<string>();
	// The second reading splits at every quote, for a path inside other code (`python3 -c "run(['./x.sh'])"`).
	const flat = command.split(/[\s'"`;|&()<>=]+/).filter(Boolean);
	for (const commands of [commandsIn(command), [flat]]) {
		const dirs = [cwd];
		for (const raw of commands) {
			const words = raw.map((word) => word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()));
			words.forEach((word, i) => words[i - 1] === "cd" && dirs.push(resolve(dirs.at(-1)!, word)));
			const paths = words.map((word) => dirs.map((dir) => resolve(dir, word)));
			for (const path of paths.flat()) named.add(path);
			const runner = words.findIndex((word) => !PREFIX.test(word));
			if (raw === flat || !RUNNER.test(words[runner] ?? "")) continue;
			const script = scriptAfter(words, runner, (i) => paths[i]!.some(isFile));
			if (script < 0) continue;
			for (const path of paths[script]!) run.add(path);
		}
	}
	return [...named].flatMap((file) => {
		try {
			return isFile(file) && (run.has(file) || isScript(file)) ? [{ file, code: stripComments(readFileSync(file, "utf8")) }] : [];
		} catch {
			return []; // not one this session can read
		}
	});
}

/** One command that runs: its program by name, then its arguments. */
export interface Ran {
	words: string[];
	/** The directory it runs in, as far as the `cd`s before it show. */
	dir: string;
	/** On another machine, whose files cannot be read here. */
	remote: boolean;
}

interface Place {
	dir: string;
	remote: boolean;
	/** The script files read so far; undefined: none is read. */
	seen?: Set<string>;
}

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/** `args` from the first that is no option on, `values` matching the options that take the next word. */
function operands(args: string[], values: RegExp): string[] {
	let i = 0;
	while (args[i]?.startsWith("-") && args[i] !== "--") i += values.test(args[i]!) ? 2 : 1;
	return args.slice(args[i] === "--" ? i + 1 : i);
}

const SUDO_VALUES = /^(-[a-zA-Z]*[ugpCDhRTUrt]|--(user|group|prompt|close-from|chdir|host|chroot|command-timeout|other-user|role|type))$/;
const SSH_VALUES = /^-[a-zA-Z0-9]*[BbcDEeFIiJLlmOopQRSWw]$/;

/** `case` without its patterns, which the shell reader cannot take: what its branches run stays. */
const openCases = (code: string) =>
	code
		.replace(/\bcase[ \t]+("[^"\n]*"|[^\s"]+)[ \t]+in\b/g, ";;")
		.replace(/(;;&?\s*(?:#.*\s*)*)\(?(?:"[^"\n]*"|'[^'\n]*'|\\.|[ \t]*\|[ \t]*|[^\s;()"'#|\\])+[ \t]*\)/g, "$1");

/** A call of Python or JavaScript that starts a program named in a string, up to that string. */
const STARTS = /(?:\b(?:run|call|Popen|popen|system|check_\w+|exec\w*|spawn\w*)\s*\(\s*\[?\s*|\$)(?=["'`])/g;
const STRING = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/gs;

/** Reads from the user, in a script that is no shell: `read` stands for it among the commands. */
const readsUser = (file: string, code: string) => (/\.py$/.test(file) || /^#!.*python/.test(code) ? /\bgetpass\b|(?<![\w.])input\(/ : /\.question\(|(?<![\w.])(prompt|confirm)\(/).test(stripComments(code));

function follow(command: string, at: Place, out: Ran[]): void {
	for (const words of programWords(openCases(command))) {
		const [program = "", ...args] = words;
		const name = basename(program);
		out.push({ words: [name, ...args], dir: at.dir, remote: at.remote });
		if (name === "cd") at.dir = resolve(at.dir, args[0] ?? homedir());
		else if (name === "eval") follow(args.join(" "), at, out);
		else if (name === "sudo") follow(operands(args, SUDO_VALUES).map(quote).join(" "), { ...at }, out);
		else if (name === "ssh") follow(operands(args, SSH_VALUES).slice(1).join(" "), { ...at, remote: true }, out);
		else followFile(words, at, out);
	}
}

/** What `words` runs of its own: a shell's inline code, or a script file. */
function followFile(words: string[], at: Place, out: Ran[]): void {
	const runner = RUNNER.test(words[0]!);
	const path = (i: number) => resolve(at.dir, words[i]!);
	const script = runner ? scriptAfter(words, 0, (i) => !at.remote && isFile(path(i))) : words[0]!.includes("/") ? 0 : -1;
	if (script < 0) {
		const inline = SHELL.test(words[0]!) ? words.findIndex((word) => inlineOption(words[0]!).test(word)) : -1;
		const code = inline > 0 && words.slice(inline + 1).find((word) => !/^[-+]/.test(word));
		if (code) follow(code, { ...at }, out);
		return;
	}
	const file = path(script);
	if (!at.seen || at.remote || at.seen.has(file) || !isFile(file)) return;
	at.seen.add(file);
	let code: string;
	try {
		if (!runner && !isScript(file)) return;
		code = readFileSync(file, "utf8");
	} catch {
		return; // not one this session can read
	}
	const shell = runner ? SHELL.test(words[0]!) : /\.\w*sh$/.test(file) || /^#!.*sh\b/.test(code);
	if (shell) return follow(code, { ...at }, out);
	if (readsUser(file, code)) out.push({ words: ["read", "-p"], dir: at.dir, remote: false });
	code = stripComments(code);
	for (const { index, 0: start } of code.matchAll(STARTS)) {
		const from = index + start.length;
		const strings = [...code.slice(from).split(")", 1)[0]!.matchAll(STRING)].map((m) => m[2]!);
		if (strings.length) follow(/\s/.test(strings[0]!) ? strings[0]! : strings.map(quote).join(" "), { ...at }, out);
	}
}

/** Every command that `command`, run in `cwd`, runs as far as its text shows; with `scripts`, those of the script files it runs too. */
export function commandsRun(command: string, cwd: string, scripts: boolean, remote = false): Ran[] {
	const out: Ran[] = [];
	follow(command, { dir: cwd, remote, seen: scripts ? new Set() : undefined }, out);
	return out;
}

const HELP = new Set(["-h", "--help", "-V", "-v", "--version"]);

/** Whether `sops` with `args` decrypts: all it does but encrypting and telling about itself, editing a file it is given included. */
function sopsDecrypts(args: string[]): boolean {
	if (args.some((a) => a === "-d" || a === "--decrypt")) return true;
	return args.length > 0 && !args.some((a) => HELP.has(a) || /^(-e|--encrypt|encrypt|help|filestatus|keyservice|completion)$/.test(a));
}

/** `ykman`'s arguments past its global options. */
export const operandsOfYkman = (args: string[]) => operands(args, /^(-d|--device|-r|--reader|-l|--log-level|--log-file|--scp-\w+)$/);

/** Whether `ykman` with `args` only reads, without a PIN, password or touch. */
const ykmanReads = (args: string[]) => {
	const [first, second] = operandsOfYkman(args);
	return first === undefined || first === "list" || first === "info" || second === "info" || args.some((a) => HELP.has(a));
};

/** The options of a shell's `read`, none of which takes the next word before the letter looked for. */
const readOption = (args: string[], letters: string) => args.some((a) => new RegExp(`^-[ers]*[${letters}]`).test(a));

/** Whether this command can ask the user for a PIN, a touch, a password or a yes. */
export function asksUser({ words: [name, ...args] }: Ran): boolean {
	switch (name) {
		case "sudo": {
			const command = operands(args, SUDO_VALUES);
			const options = args.slice(0, args.length - command.length);
			if (options.some((o) => /^(-[A-Za-z]*n[A-Za-z]*|--non-interactive)$/.test(o))) return false;
			return command.length > 0 || !options.some((o) => /^(-[kKVh]|--(reset-timestamp|remove-timestamp|version|help))$/.test(o));
		}
		case "ykman":
			return !ykmanReads(args);
		case "sops":
			return sopsDecrypts(args);
		case "read":
			return readOption(args, "ps");
		case "select":
			return true;
		default:
			return false;
	}
}
