/**
 * Puts `heavy` in front of the tests and builds in a shell command (#781): `rewrite` takes the command and returns the
 * one to run. extensions/heavy-in-front.ts applies it to Pi's bash calls; other harnesses run `heavy --rewrite`,
 * which is `slots.ts rewrite -- <command>`. The rewrite reads only the text: no files, no processes.
 *
 * It errs towards leaving a command alone. A command it cannot read for certain comes back as it was, and inside
 * quotes, backticks, `$( )`, heredoc bodies, comments and `[[ ]]` nothing is ever changed.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, resolve } from "node:path";
import { WRAPPERS } from "./heavy-size.ts";

interface Word {
	/** Where it starts in the command. */
	at: number;
	/** Without quotes; what it expands stays as written. */
	value: string;
	/** Holds an expansion, so its value is not known. */
	dynamic: boolean;
}

/** The commands of a `$( )`: heavy's lines on stderr would be in what it captures under `2>&1`, so none gets `heavy`. */
const captured = new WeakSet<Word[]>();

/** A shell a command runs in. Each `( )`, `$( )` and part of a pipe after the first has its own, and a `cd` in it ends with it. */
export interface Shell {
	up?: Shell;
	/** An `exec <file` has given what comes after it another input. */
	fed?: boolean;
}

/** Where a command stands. */
interface Standing {
	shell: Shell;
	/** Its input is a file or a pipe, by itself or by what encloses it; false: the terminal, by name; undefined: what the whole text gets. */
	fed?: boolean;
	/** The same, from an `exec <file` before it: what encloses it goes first. */
	after?: boolean;
	/** The function whose body it is in. */
	fn?: string;
}
const standing = new WeakMap<Word[], Standing>();

/** A command this cannot read for certain. */
class Unsure extends Error {}

const BLANK = /[ \t]/;
const ENDS_WORD = /[ \t\n;&|()<>]/;
const ASSIGNMENT = /^([A-Za-z_]\w*)(\[[^\]]*\])?\+?=/;
/** Words that leave the next word a command, and those that end a compound command. */
const LEADS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"]);
const CLOSES = new Set(["fi", "done", "}", "esac"]);
/** Words that open a compound command, which ends at one of {@link CLOSES}. */
const OPENS = new Set(["if", "while", "until", "for", "select", "{"]);

/** A heredoc's text, its closing line included, as places in the command. */
interface Heredoc {
	tag: string;
	tabs: boolean;
	from: number;
	to: number;
}

/**
 * Every simple command in `text`, as the words that are not redirections, in the order they stand. Given `closed`, it
 * gets each heredoc that ended, those before a part this cannot read included. With `all`, the commands of a `$( )`
 * inside double quotes and those in a `case`, which is not read otherwise, are among them.
 */
function parse(text: string, closed?: Heredoc[], all = false): Word[][] {
	const commands: Word[][] = [];
	const functions: string[] = [];
	let pos = 0;
	let heredocs: { tag: string; tabs: boolean; expands: boolean }[] = [];
	let shell: Shell = {};
	let fn: string | undefined;

	const fail = (): never => {
		throw new Unsure();
	};

	/** The commands of a `( )` or the like, past its `)`. */
	function subshell(): void {
		const outer = shell;
		shell = { up: outer, fed: outer.fed };
		list(")");
		shell = outer;
	}

	/** Gives the commands from the `from`th on this input, but for those that have one of their own. */
	function feed(from: number, fed: boolean | undefined): void {
		if (fed !== undefined) for (const words of commands.slice(from)) standing.get(words)!.fed ??= fed;
	}

	/** Past the closing quote of a string whose backslashes escape. */
	function quoted(end: string): string {
		let out = "";
		for (;;) {
			if (pos >= text.length) fail();
			const c = text[pos++]!;
			if (c === end) return out;
			if (c === "\\") out += text[pos++] ?? "";
			else out += c;
		}
	}

	function single(): string {
		const end = text.indexOf("'", pos);
		if (end < 0) fail();
		const out = text.slice(pos, end);
		pos = end + 1;
		return out;
	}

	/** After a `"`: its value, and whether something in it expands. */
	function double(word: Word): void {
		for (;;) {
			if (pos >= text.length) fail();
			const c = text[pos]!;
			if (c === '"') {
				pos++;
				return;
			}
			if (c === "\\") {
				const next = text[pos + 1] ?? "";
				word.value += '"\\$`\n'.includes(next) ? (next === "\n" ? "" : next) : c + next;
				pos += 2;
			} else if (c === "$" || c === "`") expansion(word, true);
			else {
				word.value += c;
				pos++;
			}
		}
	}

	/** At a `$` or a backtick. A `$( )` outside quotes holds commands, which are logged but get no `heavy`. */
	function expansion(word: Word, inQuotes: boolean): void {
		const start = pos;
		if (text[pos] === "`") {
			pos++;
			quoted("`");
		} else if (text.startsWith("$((", pos)) {
			pos++;
			group("(", ")");
		} else if (text.startsWith("$(", pos)) {
			pos += 2;
			const kept = commands.length;
			subshell();
			if (inQuotes && !all) commands.length = kept;
			else for (const words of commands.slice(kept)) captured.add(words);
		} else if (text.startsWith("${", pos)) {
			pos++;
			group("{", "}");
		} else if (text.startsWith("$'", pos) && !inQuotes) {
			pos += 2;
			quoted("'");
		} else {
			pos++;
			if (!/[\w@*#?$!-]/.test(text[pos] ?? "")) {
				word.value += "$";
				return;
			}
		}
		word.value += text.slice(start, pos);
		word.dynamic = true;
	}

	/** At `open`: past its `close`, over quotes and nesting. Nothing in it is a command that counts. */
	function group(open: string, close: string): void {
		const kept = commands.length;
		const ignored: Word = { at: pos, value: "", dynamic: false };
		let depth = 0;
		do {
			if (pos >= text.length) fail();
			const c = text[pos]!;
			if (c === "\\") pos += 2;
			else if (c === "'") (pos++, single());
			else if (c === '"') (pos++, double(ignored));
			else if (c === "$" || c === "`") expansion(ignored, true);
			else {
				if (c === open) depth++;
				else if (c === close) depth--;
				pos++;
			}
		} while (depth > 0);
		commands.length = kept;
	}

	function word(): Word {
		const out: Word = { at: pos, value: "", dynamic: false };
		while (pos < text.length && !ENDS_WORD.test(text[pos]!)) {
			const c = text[pos]!;
			if (c === "\\") {
				const next = text[pos + 1];
				if (next === undefined) fail();
				if (next !== "\n") out.value += next;
				pos += 2;
			} else if (c === "'") {
				pos++;
				out.value += single();
			} else if (c === '"') {
				pos++;
				double(out);
			} else if (c === "$" || c === "`") expansion(out, false);
			else {
				out.value += c;
				pos++;
			}
		}
		return out;
	}

	/** After a newline: past the bodies of the heredocs its line opened. */
	function bodies(): void {
		for (const { tag, tabs, expands } of heredocs) {
			const from = pos;
			for (let joined = false; ; ) {
				if (pos >= text.length) fail();
				const end = text.indexOf("\n", pos);
				const line = text.slice(pos, end < 0 ? text.length : end);
				pos = end < 0 ? text.length : end + 1;
				// Bash joins such a line with the next one, which then does not end the heredoc.
				const joins = expands && line.endsWith("\\");
				if (joins && !closed) fail();
				if (!joined && (tabs ? line.replace(/^\t+/, "") : line) === tag) break;
				joined = joins;
			}
			closed?.push({ tag, tabs, from, to: pos });
		}
		heredocs = [];
	}

	function blanks(): void {
		for (;;) {
			if (BLANK.test(text[pos] ?? "")) pos++;
			else if (text.startsWith("\\\n", pos)) pos += 2;
			else return;
		}
	}

	/** At `<` or `>`: the operator and its target. Whether it feeds the command: false from the terminal, undefined when it is no input. */
	function redirect(): boolean | undefined {
		if (text.startsWith("<(", pos) || text.startsWith(">(", pos)) {
			const from = commands.length;
			const piped = text[pos] === ">" || undefined;
			pos += 2;
			subshell();
			feed(from, piped);
			return;
		}
		const operator = /^(<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)/.exec(text.slice(pos, pos + 3))![0];
		pos += operator.length;
		blanks();
		const input = operator.startsWith("<") || undefined;
		if (text.startsWith("<(", pos) || text.startsWith(">(", pos)) {
			redirect();
			return input;
		}
		const at = pos;
		const target = word();
		if (pos === at) fail();
		if (operator === "<<" || operator === "<<-") heredocs.push({ tag: target.value, tabs: operator === "<<-", expands: text.slice(at, pos) === target.value });
		return input && target.value !== "/dev/tty";
	}

	/** In a `case`, where a branch may start: past its pattern, or at the `esac`. */
	function pattern(): void {
		for (;;) {
			blanks();
			if (text[pos] === "#") pos = text.indexOf("\n", pos) < 0 ? text.length : text.indexOf("\n", pos);
			else if (text[pos] === "\n") (pos++, bodies());
			else break;
		}
		if (/^esac([ \t\n;&|()<>]|$)/.test(text.slice(pos, pos + 5))) return;
		if (text[pos] === "(") pos++;
		for (let depth = 0; ; ) {
			const c = text[pos];
			if (c === undefined || /[\n;&<>]/.test(c)) fail();
			else if (!ENDS_WORD.test(c)) word();
			else {
				pos++;
				if (c === "(") depth++;
				else if (c === ")" && depth-- === 0) return;
			}
		}
	}

	/** Commands up to `end`: a `)`, or the end of the text. */
	function list(end: ")" | ""): void {
		let words: Word[] = [];
		let own: boolean | undefined; // the input a redirection gives the command at hand
		let fd = ""; // the file descriptor before a redirection
		let piped = false; // a pipe leads to the command at hand
		let closed: number | undefined; // the first command of the compound command that has just closed
		let named: string | undefined; // the function whose body comes next
		const open: { from: number; cases: boolean; piped: boolean; shell: Shell; fn?: string }[] = [];
		const opens = (cases = false) => {
			open.push({ from: commands.length, cases, piped, shell, fn });
			if (piped) shell = { up: shell, fed: shell.fed };
			fn = named ?? fn;
			piped = false;
			named = undefined;
		};
		const closes = () => {
			const block = open.pop();
			if (!block) return;
			({ piped, shell, fn } = block);
			closed = block.from;
		};
		const finish = () => {
			const from = words.length ? commands.length : closed;
			if (words.length) {
				commands.push(words);
				standing.set(words, { shell: piped ? { up: shell, fed: shell.fed } : shell, after: shell.fed, fn });
				if (words.length === 1 && words[0]!.value === "exec") shell.fed = own ?? shell.fed;
			}
			if (from !== undefined) {
				feed(from, own ?? (piped || undefined));
				piped = false;
				named = undefined;
			}
			words = [];
			own = closed = undefined;
		};
		for (;;) {
			blanks();
			if (pos >= text.length) {
				if (end || heredocs.length) fail();
				return finish();
			}
			const c = text[pos]!;
			if (c === "#") {
				const newline = text.indexOf("\n", pos);
				pos = newline < 0 ? text.length : newline;
			} else if (c === "\n") {
				pos++;
				finish();
				bodies();
			} else if (c === ";") {
				const branch = open.at(-1)?.cases && /^;(;&?|&)/.exec(text.slice(pos, pos + 3))?.[0];
				pos += branch ? branch.length : 1;
				finish();
				piped = false;
				if (branch) pattern();
			} else if (c === "|") {
				finish();
				piped = text[++pos] !== "|";
				if (!piped || text[pos] === "&") pos++;
			} else if (c === "&") {
				pos++;
				if (text[pos] === ">") redirect();
				else {
					finish();
					piped = false;
				}
			} else if (c === "<" || c === ">") {
				const input = redirect();
				if (fd === "" || fd === "0") own = input ?? own;
				fd = "";
			}
			else if (c === ")") {
				if (end !== ")") fail();
				pos++;
				return finish();
			} else if (c === "(") {
				if (!words.length) {
					if (text[pos + 1] === "(") group("(", ")");
					else {
						pos++;
						opens();
						subshell();
						closes();
					}
				} else {
					// `name()`, a function; anything else with a parenthesis here is not read.
					const last = words.at(-1)!;
					const array = ASSIGNMENT.test(last.value) && text[pos - 1] === "=";
					if (array) group("(", ")");
					else {
						pos++;
						blanks();
						if (text[pos] !== ")" || words.length > 1) fail();
						pos++;
						functions.push((named = last.value));
						words = [];
					}
				}
			} else {
				const at = pos;
				const next = word();
				// A file descriptor before a redirection is part of it.
				if (/^(\d+|\{\w+\})$/.test(text.slice(at, pos)) && /[<>]/.test(text[pos] ?? "")) {
					fd = text.slice(at, pos);
					continue;
				}
				const bare = text.slice(at, pos);
				if (!words.length) {
					// `function name`, with or without `()`.
					if (bare === "function") {
						blanks();
						functions.push((named = word().value));
						blanks();
						pos += /^\([ \t]*\)/.exec(text.slice(pos))?.[0].length ?? 0;
						continue;
					}
					if (OPENS.has(bare)) opens();
					if (CLOSES.has(bare)) closes();
					if (LEADS.has(bare) || CLOSES.has(bare)) continue;
					if (bare === "coproc" || (bare === "case" && !all)) fail();
					if (bare === "case") {
						opens(true);
						blanks();
						word();
						while (/[ \t\n]/.test(text[pos] ?? "")) pos++;
						if (word().value !== "in") fail();
						pattern();
						continue;
					}
					if (bare === "[[") {
						test();
						continue;
					}
				}
				words.push(next);
			}
		}
	}

	/** After `[[`: past its `]]`. */
	function test(): void {
		for (;;) {
			while (/[ \t\n()<>&|;]/.test(text[pos] ?? "")) pos++;
			if (pos >= text.length) fail();
			const at = pos;
			const kept = commands.length;
			word();
			commands.length = kept;
			if (text.slice(at, pos) === "]]") return;
		}
	}

	list("");
	// A command of the same name as a function of the text's own would run the program instead of it.
	const own = new Set(functions);
	if (commands.some((words) => words.some((w) => own.has(w.value) && RUNNERS.has(w.value)))) fail();
	return commands;
}

/** The words of every simple command in `text`, undefined for one that holds an expansion; none when it cannot be read. */
export function commandWords(text: string): (string | undefined)[][] {
	try {
		return parse(text).map((words) => words.map((w) => (w.dynamic ? undefined : w.value)));
	} catch {
		return [];
	}
}

/** What one simple command runs, its words from the program on, and where it stands. */
export interface Program extends Omit<Standing, "after"> {
	words: string[];
}

/**
 * What each simple command in `text` runs: past assignments, `timeout`, `env`, `heavy`
 * and the like, those of a `$( )` in double quotes and of a `case` included. What expands stays as written, but for a leading `$HOME`
 * or `~`; a command whose program is not known is left out, and there is none when the text cannot be read.
 */
export function programsIn(text: string): Program[] {
	let commands: Word[][];
	try {
		commands = parse(text, undefined, true);
	} catch {
		return [];
	}
	return commands.flatMap((command) => {
		let job = unwrap(
			command.map((w) => {
				const value = w.value.replace(w.dynamic ? /^(\$HOME|\$\{HOME\})(?=\/|$)/ : /^~(?=\/|$)/, homedir());
				return { ...w, value, dynamic: w.dynamic && /[$`]/.test(value) };
			}),
		);
		while (job?.heavy) job = unwrap(job.words.slice(1 + operand(job.words.slice(1).map((w) => w.value), WRAPPERS.heavy!.values)));
		const { shell, fed, after, fn } = standing.get(command)!;
		return job ? [{ words: job.words.map((w) => w.value), shell, fed: fed ?? after, fn }] : [];
	});
}

/**
 * The marker of a heredoc that stands alone on a line again after the heredoc has closed, with no other heredoc for that
 * line to end: the text held its own marker, and bash runs the rest of it as commands. Undefined without one.
 */
export function strayMarker(text: string): string | undefined {
	const closed: Heredoc[] = [];
	try {
		parse(text, closed);
	} catch (error) {
		if (!(error instanceof Unsure)) throw error;
	}
	for (const { tag, tabs, to } of closed) {
		if (!tag) continue;
		const marker = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// One in quotes, or after a part the parser cannot read, is found by its text.
		const opens = new RegExp(`<<-?[ \\t]*["'\\\\]*${marker}(?!\\w)`);
		let last = to;
		for (const line of text.matchAll(new RegExp(`^${tabs ? "\\t*" : ""}${marker}$`, "gm"))) {
			const at = line.index;
			if (at < to || closed.some((h) => h.from <= at && at < h.to)) continue;
			if (!opens.test(text.slice(last, at))) return tag;
			last = at + line[0].length;
		}
	}
	return undefined;
}

const RUNNERS = new Set(
	"bash bun bunx cargo docker dotnet flock go heavy jest mise ng node npm npx nx playwright pnpm pytest python python3 rtk sh tofu timeout vite vitest yarn".split(" "),
);

/** Stays in front of `heavy`: the shell's own words, and what detaches the whole job. */
const OUTSIDE = new Set(["time", "nohup", "setsid", "exec", "command"]);

/** A script of `run` that is a test or a build. `check:fast` is not: it takes its slot itself. */
const SCRIPT = /^((test|build|e2e)(:[\w.-]+)*|check:diff|check:fix|smoke)$/;
/** What keeps running: it would hold a slot for good. */
const LASTING = /(^|:)(watch|dev|serve|server|start|ui)(:|$)|^--(watch|watchAll|ui)(=true)?$/;
/** Jobbi's integration tests take their lock first and a slot only then: a slot held for them is refused. */
const INTEGRATION = /application[-.]integrationtests/i;

const script = (name: string | undefined) => name !== undefined && SCRIPT.test(name) && !LASTING.test(name);

/** The first word that is no option, `values` naming the options that take the next word. */
function operand(args: string[], values: string[] = []): number {
	let i = 0;
	while (args[i]?.startsWith("-")) i += values.includes(args[i]!) ? 2 : 1;
	return i;
}

const BUILDS = /^(test(-[\w-]+)?|build|e2e)$/;

/** A project or a file named in full: no variable, wildcard, negation or tag. */
const NAMED = /^@?\w[\w./-]*$/;
const FILE = /^[\w@.\/()[\]+-]*\.\w+$/;
const known = (project: string) => NAMED.test(project) && !INTEGRATION.test(project);

/** A C# test file of a named test project. Any other C# file has its tests looked up by name, the integration tests too. */
const CS_TEST = /(^|\/)(libs\/dotnet\/[\w-]*tests|apps\/tools\/[\w-]+-tests)\/.*Tests\.cs$/;

/** `check:fix` runs the tests of the files it is given. */
const checksOnly = (files: string[]) =>
	files.length > 0 && files.every((f) => f === "--" || (!f.startsWith("-") && FILE.test(f) && !INTEGRATION.test(f) && (!f.endsWith(".cs") || CS_TEST.test(f))));

const NX_VALUE = /^(-t|--targets?|-p|--projects|-c|--configuration|--base|--head|--exclude|--parallel|--maxParallel|--output-?[sS]tyle|--filter)$/;
const NX_FLAG = /^--(skip-?[nN]x-?[cC]ache|verbose|coverage|nx-?[bB]ail|no-cloud|all)$/;

/** Whether `nx` runs a test or a build. A `test` target only where no project can be the integration tests. */
function nx(args: string[]): boolean {
	const words: string[] = [];
	const options: [string, string][] = [];
	let placed = true;
	for (let i = 0; i < args.length && args[i] !== "--"; i++) {
		const arg = args[i]!;
		if (!arg.startsWith("-")) {
			words.push(arg);
			continue;
		}
		const equals = arg.indexOf("=");
		const name = equals < 0 ? arg : arg.slice(0, equals);
		if (NX_VALUE.test(name)) options.push([name, equals >= 0 ? arg.slice(equals + 1) : args[i + 1]?.startsWith("-") ? "" : (args[++i] ?? "")]);
		// Another flag may hide a `-p`, or take the next word.
		else if (/[$`]/.test(name) || (equals < 0 && !NX_FLAG.test(arg) && args[i + 1]?.startsWith("-") === false)) placed = false;
	}
	const option = (names: RegExp) => options.flatMap(([name, value]) => (names.test(name) ? value.split(/[,\s]+/) : []));
	const [first = "", second = ""] = words;
	if (first === "affected" || first === "run-many") {
		const targets = option(/^(-t|--targets?)$/);
		if (!targets.some((t) => BUILDS.test(t)) || !targets.every((t) => /^[\w-]+$/.test(t))) return false;
		// Nx reads the words after `-t build` as targets too.
		if (words.length !== 1) return false;
		if (!targets.includes("test")) return true;
		if (!placed) return false;
		const projects = option(/^(-p|--projects)$/);
		if (first === "run-many" && projects.length) return projects.every(known);
		// The integration tests are among the `test` targets unless left out by name, and refuse a held slot.
		const excluded = option(/^--exclude$/);
		return excluded.includes("dotnet-application-integrationtests") && excluded.every((p) => /^(tag:)?[\w.-]+$/.test(p));
	}
	const [project = "", target = ""] = first === "run" ? second.split(":") : [second, first];
	if (!BUILDS.test(target)) return false;
	return target !== "test" || (placed && words.length === 2 && known(project));
}

/** A tool run by its name, by itself or through `npx`, `bun x` and the like. */
function tool([name = "", ...args]: string[]): boolean {
	const sub = args[operand(args)];
	// `-w` watches here; elsewhere it names a workspace or sets the workers.
	if (/^(ng|vite|vitest)$/.test(name) && args.includes("-w")) return false;
	switch (name) {
		case "vitest":
			return sub !== "list" && sub !== "watch";
		case "jest":
		case "pytest":
			return true;
		case "playwright":
			return sub === "test";
		case "ng":
			return sub === "build" || sub === "e2e";
		case "vite":
			return sub === "build";
		case "nx":
			return nx(args);
		default:
			return false;
	}
}

/** A shell script that is a test: `*.test.sh`, or a program under `tests/`. */
const testScript = (path: string) => /\.test\.sh$/.test(path) || /^(\.\/)?tests\/[\w.-]+\/[\w.-]+$/.test(path);

/** Whether the command `words`, without wrappers, is a test or a build. */
function heavyJob(words: string[]): boolean {
	const [program = "", ...args] = words;
	if (args.some((a) => a === "--help" || a === "--version" || LASTING.test(a) && a.startsWith("-"))) return false;
	if (testScript(program)) return true;
	const name = basename(program);
	// Past this, a script of the same name elsewhere is not the runner.
	if (name !== program && !/^(\/usr(\/local)?\/bin\/|(\.\/)?node_modules\/\.bin\/)/.test(program)) return false;
	switch (name) {
		case "node": {
			const at = operand(args, ["-r", "--require", "--import", "--loader", "--env-file", "-C", "--conditions"]);
			const flags = args.slice(0, at);
			if (flags.some((f) => /^(-e|-p|--eval|--print|-c|--check)$/.test(f))) return false;
			return flags.includes("--test") || /(^|\/)(own-tmp|targeted-check|smoke)\.ts$|\.test\.[cm]?[jt]s$/.test(args[at] ?? "");
		}
		case "go": {
			const sub = args[0] === "-C" ? args[2] : args[0];
			return sub === "test" || sub === "build";
		}
		case "dotnet":
			// Building the integration tests is a job like any other; only running them takes the lock.
			return /^(build|publish|pack|msbuild)$/.test(args[0] ?? "") || (args[0] === "test" && !args.some((a) => INTEGRATION.test(a)));
		case "cargo":
			return /^(test|build|nextest|bench)$/.test(args[args[0]?.startsWith("+") ? 1 : 0] ?? "");
		case "tofu":
			return args[operand(args)] === "test";
		case "docker": {
			const [sub, ...after] = args;
			if (sub === "build") return true;
			if (sub === "buildx") return after[operand(after)] === "build";
			return sub === "compose" && after[operand(after, ["-f", "--file", "-p", "--project-name", "--profile", "--env-file"])] === "build";
		}
		case "npm":
		case "pnpm":
		case "yarn":
		case "bun": {
			const rest = args.slice(operand(args, ["--prefix", "-C", "--dir", "--cwd", "--filter", "-w", "--workspace"]));
			const [sub = "", ...after] = rest;
			if (sub === "test" || (sub === "t" && name === "npm") || (sub === "build" && name === "bun")) return true;
			if (sub === "run" || sub === "run-script") {
				if (name === "bun" && after[0] === "nx") return nx(after.slice(1));
				const [run, ...passed] = after.slice(operand(after));
				if (run === "check:fix") return checksOnly(passed);
				return script(run) && !after.some((a) => INTEGRATION.test(a));
			}
			if (sub === "x" || sub === "exec" || sub === "dlx") return tool(after.slice(operand(after)));
			if (name === "npm") return false;
			// `yarn build`, `bun nx …`, `bun vitest`.
			return (name !== "bun" && script(sub)) || tool(rest) || (name === "bun" && /\.test\.[cm]?[jt]sx?$/.test(sub));
		}
		case "npx":
		case "bunx":
			return tool(args.slice(operand(args, ["-p", "--package"])));
		case "python":
		case "python3": {
			const module = args.indexOf("-m");
			const at = operand(args, ["-W", "-X"]);
			if (module >= 0 && module <= at) return args[module + 1] === "pytest" || args[module + 1] === "unittest";
			return !args.slice(0, at).includes("-c") && /(^|\/)test_[\w-]*\.py$/.test(args[at] ?? "");
		}
		case "bash":
		case "sh": {
			const at = operand(args, ["-o"]);
			if (args.slice(0, at).some((f) => /^-[a-z]*[cn]/.test(f))) return false;
			return testScript(args[at] ?? "");
		}
		default:
			return tool([name, ...args]);
	}
}

/** What one simple command runs: where `heavy ` would go, and its words from the program on. */
function unwrap(command: Word[]): { at: number; words: Word[]; heavy?: boolean } | undefined {
	let i = 0;
	while (command[i] && ASSIGNMENT.test(command[i]!.value)) i++;
	while (command[i] && OUTSIDE.has(command[i]!.value)) i++;
	const start = command[i];
	if (!start) return;
	let words = command.slice(i);
	let at = start.at;
	// Past what only runs another command, to the program.
	for (;;) {
		const head = words[0];
		if (!head || head.dynamic) return;
		const name = basename(head.value);
		const values = words.map((w) => w.value);
		if (name === "heavy") return { at, words, heavy: true };
		if (ASSIGNMENT.test(head.value)) words = words.slice(1);
		else if (name === "rtk") {
			words = words.slice(/^(proxy|err|test)$/.test(values[1] ?? "") ? 2 : 1);
		} else if (name === "mise" && /^(x|exec)$/.test(values[1] ?? "") && values.includes("--")) words = words.slice(values.indexOf("--") + 1);
		else if (name === "flock") {
			// `heavy` goes after the lock: a slot held while waiting for it would be wasted.
			words = words.slice(2 + operand(values.slice(1), ["-w", "--timeout", "--wait", "-E", "--conflict-exit-code"]));
			if (words[0]) at = words[0].at;
		} else if (name === "stdbuf") words = words.slice(1 + operand(values.slice(1), ["-i", "-o", "-e"]));
		else if (Object.hasOwn(WRAPPERS, name) && !OUTSIDE.has(name)) {
			const { values: taking, operands } = WRAPPERS[name]!;
			words = words.slice(1 + operand(values.slice(1), taking) + operands);
		} else return { at, words };
	}
}

/** Where `heavy ` belongs in one simple command, or nothing. */
function place(command: Word[]): number | undefined {
	const job = unwrap(command);
	if (!job || job.heavy) return;
	const values = job.words.map((w) => w.value);
	return heavyJob(values) ? job.at : undefined;
}

/** Whether these words set `PATH` for good or for their command, without keeping the old one. */
function dropsPath(words: Word[]): boolean {
	const [first] = words;
	if (first?.value === "unset") return words.some((w) => w.value === "PATH");
	const declares = /^(export|declare|typeset|readonly|local)$/.test(first?.value ?? "");
	for (const word of words.slice(declares ? 1 : 0)) {
		if (!declares && !ASSIGNMENT.test(word.value)) return false; // the program: what follows are its arguments
		if (/^PATH=/.test(word.value) && !/\$(PATH\b|\{PATH[}:])/.test(word.value)) return true;
	}
	return false;
}

/** A `cd` into the integration tests: what runs there may be them. */
const entersIntegration = (words: Word[]) => /^(cd|pushd)$/.test(words[0]?.value ?? "") && words.some((w) => INTEGRATION.test(w.value));

/** The command to run: `command`, with `heavy` in front of each test and build in it. */
export function rewrite(command: string): string {
	let commands: Word[][];
	try {
		commands = parse(command);
	} catch {
		return command;
	}
	// Where `PATH` is lost, `heavy` would not be found.
	if (commands.some(dropsPath) || commands.some(entersIntegration)) return command;
	const parts: string[] = [];
	let from = 0;
	for (const at of commands.flatMap((words) => (captured.has(words) ? [] : (place(words) ?? []))).sort((a, b) => a - b)) {
		parts.push(command.slice(from, at));
		from = at;
	}
	return [...parts, command.slice(from)].join("heavy ");
}

/** Shell words and small tools: never what made a command busy. */
const ASIDE = new Set(". [ cat cd echo eval exit export false head local printf pwd read return set shift sleep source tail tee test trap true ulimit unset wait".split(" "));
/** The only arguments that are ever logged. */
const SUBCOMMANDS = new Set("affected apply bench build buildx check ci clippy commit compose diff e2e exec fmt format init install lint log msbuild nextest nx pack plan publish pull push restore run run-many status test validate vet x".split(" "));
const INTERPRETERS = new Set("bash node python python3 ruby sh tsx".split(" "));

const isFile = (path: string) => {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
};

function label([program = "", ...args]: string[], cwd: string): string | undefined {
	const name = basename(program);
	if (ASIDE.has(name)) return;
	const found = program.includes("/") ? isFile(resolve(cwd, program)) : (process.env.PATH ?? "").split(delimiter).some((dir) => isFile(resolve(cwd, dir, program)));
	// A stray word, which can be a secret, stands where a program would.
	if (!found) return "other";
	const [first = "", second = ""] = args;
	if (INTERPRETERS.has(name)) return first && !first.startsWith("-") && isFile(resolve(cwd, first)) ? `${name} ${basename(first)}` : name;
	if (!SUBCOMMANDS.has(first)) return name;
	return SUBCOMMANDS.has(second) ? `${name} ${first} ${second}` : `${name} ${first}`;
}

/**
 * The programs a command run in `cwd` runs, each with a subcommand from a fixed list or the script an interpreter is
 * given, and never another argument, which can hold a secret. `?` stands for a command that cannot be read.
 */
export function programs(command: string, cwd: string): string[] {
	let commands: Word[][];
	try {
		commands = parse(command);
	} catch {
		return ["?"];
	}
	const found = commands.flatMap((words) => {
		const job = unwrap(words);
		return (job && !job.heavy && label(job.words.map((w) => w.value), cwd)) || [];
	});
	return [...new Set(found)];
}
