/**
 * Puts `heavy` in front of the tests and builds in a shell command (#781): `rewrite` takes the command and returns the
 * one to run. extensions/heavy-in-front.ts applies it to Pi's bash calls; other harnesses run `heavy --rewrite`,
 * which is `slots.ts rewrite -- <command>`. Only the text is read: no files, no processes.
 *
 * It errs towards leaving a command alone. A command it cannot read for certain comes back as it was, and inside
 * quotes, backticks, heredoc bodies, comments and `[[ ]]` nothing is ever changed.
 */
import { basename } from "node:path";
import { WRAPPERS } from "./heavy-size.ts";

interface Word {
	/** Where it starts in the command. */
	at: number;
	/** Without quotes; what it expands stays as written. */
	value: string;
	/** Holds an expansion, so its value is not known. */
	dynamic: boolean;
}

/** A command this cannot read for certain. */
class Unsure extends Error {}

const BLANK = /[ \t]/;
const ENDS_WORD = /[ \t\n;&|()<>]/;
const ASSIGNMENT = /^([A-Za-z_]\w*)(\[[^\]]*\])?\+?=/;
/** Words that leave the next word a command, and those that end a compound command. */
const LEADS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"]);
const CLOSES = new Set(["fi", "done", "}"]);

/** Every simple command in `text`, as the words that are not redirections, in the order they stand. */
function parse(text: string): Word[][] {
	const commands: Word[][] = [];
	const functions: string[] = [];
	let pos = 0;
	let heredocs: { tag: string; tabs: boolean }[] = [];

	const fail = (): never => {
		throw new Unsure();
	};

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

	/** At a `$` or a backtick. A `$( )` outside quotes holds commands that count; inside, none does. */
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
			list(")");
			if (inQuotes) commands.length = kept;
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
		for (const { tag, tabs } of heredocs) {
			for (;;) {
				if (pos >= text.length) fail();
				const end = text.indexOf("\n", pos);
				const line = text.slice(pos, end < 0 ? text.length : end);
				pos = end < 0 ? text.length : end + 1;
				if ((tabs ? line.replace(/^\t+/, "") : line) === tag) break;
			}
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

	/** At `<` or `>`: the operator and its target. */
	function redirect(): void {
		if (text.startsWith("<(", pos) || text.startsWith(">(", pos)) {
			pos += 2;
			list(")");
			return;
		}
		const operator = /^(<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)/.exec(text.slice(pos, pos + 3))![0];
		pos += operator.length;
		blanks();
		if (text.startsWith("<(", pos) || text.startsWith(">(", pos)) return redirect();
		const at = pos;
		const target = word();
		if (pos === at) fail();
		if (operator === "<<" || operator === "<<-") heredocs.push({ tag: target.value, tabs: operator === "<<-" });
	}

	/** Commands up to `end`: a `)`, or the end of the text. */
	function list(end: ")" | ""): void {
		let words: Word[] = [];
		const finish = () => {
			if (words.length) commands.push(words);
			words = [];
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
			} else if (c === ";" || c === "|") {
				pos++;
				finish();
			} else if (c === "&") {
				pos++;
				if (text[pos] === ">") redirect();
				else finish();
			} else if (c === "<" || c === ">") redirect();
			else if (c === ")") {
				if (end !== ")") fail();
				pos++;
				return finish();
			} else if (c === "(") {
				if (!words.length) {
					if (text[pos + 1] === "(") group("(", ")");
					else (pos++, list(")"));
				} else {
					// `name()`, a function; anything else with a parenthesis here is not read.
					const last = words.at(-1)!;
					const array = ASSIGNMENT.test(last.value) && text[pos - 1] === "=";
					if (array) group("(", ")");
					else {
						pos++;
						blanks();
						if (text[pos] !== ")" || words.length > 2 || (words.length === 2 && words[0]!.value !== "function")) fail();
						pos++;
						functions.push(last.value);
						words = [];
					}
				}
			} else {
				const at = pos;
				const next = word();
				// A file descriptor before a redirection is part of it.
				if (/^(\d+|\{\w+\})$/.test(text.slice(at, pos)) && /[<>]/.test(text[pos] ?? "")) continue;
				const bare = text.slice(at, pos);
				if (!words.length) {
					if (LEADS.has(bare) || CLOSES.has(bare)) continue;
					if (bare === "case" || bare === "coproc") fail();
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

const RUNNERS = new Set(
	"bash bun bunx cargo docker dotnet go heavy jest mise next ng node npm npx nx playwright pnpm pytest python python3 rtk sh tofu terraform timeout turbo vite vitest yarn".split(" "),
);

/** Stays in front of `heavy`: the shell's own words, and what detaches the whole job. */
const OUTSIDE = new Set(["time", "nohup", "setsid", "exec", "command"]);

/** A script of `run` that is a test or a build. `check:fast` is not: it takes its slot itself. */
const SCRIPT = /^((test|build|e2e)(:[\w.-]+)*|check:diff|check:fix|smoke)$/;
/** What keeps running: it would hold a slot for good. */
const LASTING = /(^|:)(watch|dev|serve|ui)(:|$)|^--(watch|watchAll|ui)(=true)?$/;
/** Jobbi's integration tests take their lock first and a slot only then: a slot held for them is refused. */
const INTEGRATION = /application[-.]integrationtests/i;

const script = (name: string | undefined) => name !== undefined && SCRIPT.test(name) && !LASTING.test(name);

/** The first word that is no option, `values` naming the options that take the next word. */
function operand(args: string[], values: string[] = []): number {
	let i = 0;
	while (args[i]?.startsWith("-")) i += values.includes(args[i]!) ? 2 : 1;
	return i;
}

/** The values of `-t a,b`, `--target=a` and the like. */
function option(args: string[], names: RegExp): string[] {
	return args.flatMap((arg, i) => {
		const [name, ...value] = arg.split("=");
		if (!names.test(name!)) return [];
		return (value.length ? value.join("=") : (args[i + 1] ?? "")).split(/[,\s]+/);
	});
}

const BUILDS = /^(test(-[\w-]+)?|build|e2e)$/;

function nx(args: string[]): boolean {
	const [first = "", second = ""] = args.filter((a) => !a.startsWith("-"));
	if (first === "affected" || first === "run-many") {
		const targets = option(args, /^(-t|--targets?)$/);
		if (!targets.some((t) => BUILDS.test(t))) return false;
		if (!targets.includes("test")) return true;
		// The integration tests are among the `test` targets unless left out, and refuse a held slot.
		const projects = option(args, /^(-p|--projects)$/);
		if (first === "run-many" && projects.length) return !projects.some((p) => p.includes("*") || INTEGRATION.test(p));
		return option(args, /^--exclude$/).some((p) => /integrationtest/i.test(p));
	}
	const [project = "", target = ""] = first === "run" ? second.split(":") : [second, first];
	return BUILDS.test(target) && !INTEGRATION.test(project);
}

/** A tool run by its name, by itself or through `npx`, `bun x` and the like. */
function tool([name = "", ...args]: string[]): boolean {
	const sub = args[operand(args)];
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
		case "next":
		case "vite":
			return sub === "build";
		case "turbo":
			return (sub === "run" ? args[operand(args) + 1] : sub)?.match(BUILDS) != null;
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
			return /^(test|build|nextest|bench|llvm-cov)$/.test(args[args[0]?.startsWith("+") ? 1 : 0] ?? "");
		case "tofu":
		case "terraform":
			return args[operand(args)] === "test";
		case "docker": {
			const [sub, ...after] = args;
			if (sub === "build") return true;
			if (sub === "buildx") return after[operand(after)] === "build" || after[operand(after)] === "bake";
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
				return script(after[operand(after)]) && !after.some((a) => INTEGRATION.test(a));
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
	// Past what only runs another command, to the program.
	for (;;) {
		const head = words[0];
		if (!head || head.dynamic) return;
		const name = basename(head.value);
		const values = words.map((w) => w.value);
		if (name === "heavy") return { at: start.at, words, heavy: true };
		if (ASSIGNMENT.test(head.value)) words = words.slice(1);
		else if (name === "rtk") {
			if (values[1] === "next") return { at: start.at, words }; // `rtk next` runs `next build`
			words = words.slice(/^(proxy|err|test)$/.test(values[1] ?? "") ? 2 : 1);
		} else if (name === "mise" && /^(x|exec)$/.test(values[1] ?? "") && values.includes("--")) words = words.slice(values.indexOf("--") + 1);
		else if (name === "stdbuf") words = words.slice(1 + operand(values.slice(1), ["-i", "-o", "-e"]));
		else if (Object.hasOwn(WRAPPERS, name) && !OUTSIDE.has(name)) {
			const { values: taking, operands } = WRAPPERS[name]!;
			words = words.slice(1 + operand(values.slice(1), taking) + operands);
		} else return { at: start.at, words };
	}
}

/** Where `heavy ` belongs in one simple command, or nothing. */
function place(command: Word[]): number | undefined {
	const job = unwrap(command);
	if (!job || job.heavy) return;
	const values = job.words.map((w) => w.value);
	return basename(values[0]!) === "rtk" || heavyJob(values) ? job.at : undefined;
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

/** The command to run: `command`, with `heavy` in front of each test and build in it. */
export function rewrite(command: string): string {
	let commands: Word[][];
	try {
		commands = parse(command);
	} catch (error) {
		if (error instanceof Unsure || error instanceof RangeError) return command; // RangeError: nested deeper than the stack
		throw error; // coverage-ignore: a bug in parse, not an unreadable command
	}
	if (commands.some(dropsPath)) return command; // `heavy` must still be found
	const at = commands.flatMap((words) => place(words) ?? []).sort((a, b) => b - a);
	return at.reduce((out, i) => `${out.slice(0, i)}heavy ${out.slice(i)}`, command);
}

/** Shell words and small tools: never what made a command busy. */
const ASIDE = new Set(". [ cat cd echo eval exit export false head local printf pwd read return set shift sleep source tail tee test trap true ulimit unset wait".split(" "));
/** Programs whose first argument is a subcommand. */
const SUBCOMMANDS = new Set("bun bunx cargo docker dotnet gh git go gradle kubectl make mix mvn npm npx nx pnpm rtk terraform tofu turbo yarn".split(" "));
const INTERPRETERS = new Set("bash node python python3 ruby sh tsx".split(" "));
const PLAIN = /^[A-Za-z][\w.:-]{0,39}$/;

function label([program = "", ...args]: string[]): string | undefined {
	const name = basename(program);
	if (ASIDE.has(name)) return;
	if (!/^[\w.+-]{1,60}$/.test(name)) return "?";
	if (INTERPRETERS.has(name)) {
		for (let i = 0; i < args.length; i++) {
			const arg = args[i]!;
			if (arg === "--test") return `${name} --test`;
			if (arg === "-m" && PLAIN.test(args[i + 1] ?? "")) return `${name} -m ${args[i + 1]}`;
			if (/^(-[a-z]*c|-e|-p|--eval|--print)$/.test(arg)) return name; // code, not a script
			const file = basename(arg);
			if (!arg.startsWith("-") && /^[\w.-]+\.([cm]?[jt]sx?|py|rb|sh)$/.test(file)) return `${name} ${file}`;
		}
		return name;
	}
	// Only the word right after the program: further on, an option's value could pass for it.
	const [sub = "", script = ""] = args;
	if (!SUBCOMMANDS.has(name) || !PLAIN.test(sub)) return name;
	if (sub === "nx" && name !== "nx") return label(args);
	return (sub === "run" || sub === "run-script") && PLAIN.test(script) ? `${name} ${sub} ${script}` : `${name} ${sub}`;
}

/**
 * The programs a command runs, each with its subcommand or script and never an argument, which can hold a secret.
 * `?` stands for a command that cannot be read.
 */
export function programs(command: string): string[] {
	let commands: Word[][];
	try {
		commands = parse(command);
	} catch (error) {
		if (error instanceof Unsure || error instanceof RangeError) return ["?"];
		throw error; // coverage-ignore: a bug in parse, not an unreadable command
	}
	const found = commands.flatMap((words) => {
		const job = unwrap(words);
		return (job && !job.heavy && label(job.words.map((w) => w.value))) || [];
	});
	return [...new Set(found)];
}
