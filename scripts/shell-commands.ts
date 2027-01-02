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
import { programsIn, type Shell } from "./heavy-rewrite.ts";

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
	/** What it reads from; `unknown` in a function that nothing read here calls. */
	input: "terminal" | "fed" | "unknown";
}

interface Place {
	dir: string;
	remote: boolean;
	/** Its input is a file or a pipe; false: the terminal; undefined: that of the calls of `fn`, and the terminal without one. */
	fed?: boolean;
	/** The function whose body it is in. */
	fn?: string;
	/** The script files read so far; undefined: none is read. */
	seen?: Set<string>;
	/** How many more characters are read: a text in a text is read once for each, which doubles at every level. */
	left: { chars: number };
}

/** A command as it is found: its input is known once every call is. */
type Found = Omit<Ran, "input"> & Pick<Place, "fed" | "fn">;

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/** `args` from the first that is no option on, `values` matching the options that take the next word. */
function operands(args: string[], values: RegExp): string[] {
	let i = 0;
	while (args[i]?.startsWith("-") && args[i] !== "--") i += values.test(args[i]!) ? 2 : 1;
	return args.slice(args[i] === "--" ? i + 1 : i);
}

const SUDO_VALUES = /^(-[a-zA-Z]*[ugpCDhRTUrt]|--(user|group|prompt|close-from|chdir|host|chroot|command-timeout|other-user|role|type))$/;
const SSH_VALUES = /^-[a-zA-Z0-9]*[BbcDEeFIiJLlmOopQRSWw]$/;

/** A call of Python or JavaScript that starts a program named in a string, up to that string. */
const STARTS = /(?:\b(?:run|call|Popen|popen|system|check_\w+|exec\w*|spawn\w*)\s*\(\s*(?:\[\s*)?|\$)(?=["'`])/g;
/** How much of such a call is read. */
const CALL_CHARS = 2000;
const STRING = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/gs;

/** Whether a script that is no shell reads a line from its input, as `read` does. */
const readsLine = (file: string, code: string) => (/\.py$/.test(file) || /^#!.*python/.test(code) ? /(?<![\w.])input\(/ : /\.question\(|(?<![\w.])(prompt|confirm)\(/).test(stripComments(code));

function follow(command: string, at: Place, out: Found[]): void {
	at.left.chars -= command.length + 100;
	if (at.left.chars < 0) return;
	const dirs = new Map<Shell, string>(); // where a `cd` in a subshell has led
	for (const { words, shell, fed, fn } of programsIn(command)) {
		let moved: Shell | undefined = shell;
		while (moved && !dirs.has(moved)) moved = moved.up;
		const own = fed !== undefined || fn !== undefined;
		const here: Place = { ...at, dir: moved ? dirs.get(moved)! : at.dir, fed: own ? fed : at.fed, fn: own ? fn : at.fn };
		const [program = "", ...args] = words;
		const name = basename(program);
		out.push({ words: [name, ...args], dir: here.dir, remote: here.remote, fed: here.fed, fn: here.fn });
		if (name === "cd" || name === "eval") {
			if (name === "cd") here.dir = resolve(here.dir, args[0] ?? homedir());
			else follow(args.join(" "), here, out);
			if (shell.up) dirs.set(shell, here.dir);
			else at.dir = here.dir;
		} else if (name === "sudo") follow(operands(args, SUDO_VALUES).map(quote).join(" "), here, out);
		else if (name === "ssh") follow(operands(args, SSH_VALUES).slice(1).join(" "), { ...here, remote: true }, out);
		else followFile(words, here, out);
	}
}

/** What `words` runs of its own: a shell's inline code, or a script file. */
function followFile(words: string[], at: Place, out: Found[]): void {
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
	const read = { words: ["read", "-p"], dir: at.dir, remote: false };
	if (readsLine(file, code)) out.push({ ...read, fed: at.fed, fn: at.fn });
	if (/\bgetpass\b/.test(stripComments(code))) out.push({ ...read, fed: false }); // from the terminal, whatever its input
	code = stripComments(code);
	for (const { index, 0: start } of code.matchAll(STARTS)) {
		const from = index + start.length;
		const strings = [...code.slice(from, from + CALL_CHARS).split(")", 1)[0]!.matchAll(STRING)].map((m) => m[2]!);
		if (strings.length) follow(/\s/.test(strings[0]!) ? strings[0]! : strings.map(quote).join(" "), { ...at }, out);
	}
}

/** Every command that `command`, run in `cwd`, runs as far as its text shows; with `scripts`, those of the script files it runs too. */
export function commandsRun(command: string, cwd: string, scripts: boolean, remote = false): Ran[] {
	const out: Found[] = [];
	follow(command, { dir: cwd, remote, seen: scripts ? new Set() : undefined, left: { chars: 1_000_000 } }, out);
	const called = new Set(out.map((ran) => ran.words[0]!));
	const bodies = new Map<string, Found[]>(); // of each function, the commands that read what it is given
	for (const ran of out) {
		if (ran.fn === undefined || ran.fed !== undefined) continue;
		const body = bodies.get(ran.fn);
		if (body) body.push(ran);
		else bodies.set(ran.fn, [ran]);
	}
	const inputs = new Map<string, Ran["input"]>(); // of each function
	/** Gives `input` to the functions that `from` calls, and those they call, where none has one yet. */
	const spread = (input: Ran["input"], from: Found[]) => {
		for (const { words } of from) {
			const body = bodies.get(words[0]!);
			if (!body || inputs.has(words[0]!)) continue;
			inputs.set(words[0]!, input);
			for (const ran of body) from.push(ran);
		}
	};
	// One call from the terminal is enough to ask there, so that goes first.
	spread("terminal", out.filter((ran) => ran.fed === false || (ran.fed === undefined && ran.fn === undefined)));
	spread("unknown", [...bodies].flatMap(([fn, body]) => (called.has(fn) ? [] : body)));
	spread("fed", out.filter((ran) => ran.fed));
	const inputOf = ({ fed, fn }: Found): Ran["input"] => {
		if (fed !== undefined || fn === undefined) return fed ? "fed" : "terminal";
		return inputs.get(fn) ?? "unknown";
	};
	return out.map((ran) => ({ words: ran.words, dir: ran.dir, remote: ran.remote, input: inputOf(ran) }));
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

/** Commands that ask the user, unless an argument matches. */
const ASKS_UNLESS = new Map([
	["age-plugin-yubikey", /^(-[liVh]|--(list|list-all|identity|version|help))$/],
	["gh auth login", /^--(help|with-token)$/], // its -h is the host,
	["gh auth refresh", /^--help$/],
	["passwd", /^(-[a-zA-Z]*S[a-zA-Z]*|--(status|help))$/],
	["ssh-add", /^-[qv]*[lLdD]$/],
	["su", /^(-[Vh]|--(version|help))$/],
]);

/** Whether this command can ask the user for a PIN, a touch, a password or a yes. */
export function asksUser({ words: [name = "", ...args], input }: Ran): boolean {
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
			if (readOption(args, "u") || input === "fed") return false;
			return input === "terminal" || readOption(args, "ps");
		case "select":
			return input !== "fed";
		default: {
			const unless = ASKS_UNLESS.get(name === "gh" ? ["gh", ...args.slice(0, 2)].join(" ") : name);
			return !!unless && !args.some((a) => unless.test(a));
		}
	}
}
