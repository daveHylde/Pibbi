/**
 * The size of a heavy job (GLOSSARY.md), from the records dotfiles' `heavy` keeps of earlier runs, one JSON line each
 * in `${XDG_STATE_HOME:-~/.local/state}/heavy/runs.jsonl`:
 *
 *   slots.ts line size --repo <owner/name> [--min <size>] [--runs <file>] -- <cmd> <args…>
 *
 * prints `<size> <command|kind|stated|none>`: the last runs of the same command in the same folder decide, else those
 * anywhere in the repo, else those of the same kind of command (runner plus subcommand or script), else the job is L.
 * `--min` is the size the command states.
 * A largest size the command states (`heavy --max`) is not asked about here: `heavy` caps the answer itself.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** The sizes of heavy jobs, smallest first: what a job of each may use. */
export const SIZES = {
	S: { cores: 2, memoryGb: 2 },
	M: { cores: 4, memoryGb: 4 },
	L: { cores: 8, memoryGb: 8 },
	XL: { cores: 12, memoryGb: 16 },
	XXL: { cores: 16, memoryGb: 32 },
} as const;

export type Size = keyof typeof SIZES;
export type SizeFrom = "command" | "kind" | "stated" | "none";

const NAMES = Object.keys(SIZES) as Size[];
const at = (size: Size) => NAMES.indexOf(size);
const LAST = 10; // successful runs that count
// In the job's own folder (its worktree) fewer do: `nx affected` needs what that branch changed, not what others did.
const LAST_HERE = 2;
const HELD_BACK = 0.25; // share of a run held back by the core limit above which it goes one size up
const TOO_SHORT_S = 1; // a shorter run's cores are noise: a 4 ms job was recorded with 3.5, the startup included
const TAIL = 4 * 1024 * 1024; // bytes read from the end of the records, some thousand runs: this runs before every job

interface Run {
	cmd: string[];
	cwd: string;
	repo: string | null;
	exit: number;
	run_s: number;
	cores: number | null;
	mem_bytes: number | null;
	size: Size | null;
	held_back: number | null;
}

function readRuns(file: string): Run[] {
	let fd: number;
	try {
		fd = openSync(file, "r");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	try {
		const length = fstatSync(fd).size;
		const tail = Buffer.alloc(Math.min(length, TAIL));
		const read = readSync(fd, tail, 0, tail.length, length - tail.length);
		const lines = tail.toString("utf8", 0, read).split("\n");
		if (length > TAIL) lines.shift(); // cut in the middle
		return lines.flatMap((line) => {
			try {
				const run = JSON.parse(line) as Run;
				// A job lost on the other machine (heavy-away.ts) has no exit code: nobody knows how it ran.
				return Array.isArray(run?.cmd) && run.exit !== null ? [run] : [];
			} catch {
				return []; // a line being written
			}
		});
	} finally {
		closeSync(fd);
	}
}

/** Without what differs between two runs of one command: where the checkout is, temp folders and commit ids. */
function portable(word: string, cwd: string, repo: string): string {
	let out = cwd ? word.replaceAll(`${cwd}/`, "") : word;
	const name = repo.split("/").pop()?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	// The checkout or one of its worktrees, `<name>.<branch>`: what is below its root stays.
	if (name) out = out.replace(new RegExp(`(?<![^\\s='"])/[^\\s='"]*/${name}(\\.[^/\\s'"]*)?(/|(?![^\\s'"]))`, "gi"), "");
	return out
		.replace(/(?<![\w.])(\/var)?\/tmp\/[^\s'"]+/g, (path) => `<tmp>/${basename(path).replace(/\.(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{4,10}$/, "")}`)
		.replace(/\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/g, "<sha>");
}

// Commands that run another command: the options of theirs that take a value, and the operands before the command.
export const WRAPPERS: Record<string, { values: string[]; operands: number }> = {
	timeout: { values: ["-k", "-s", "--kill-after", "--signal"], operands: 1 },
	nice: { values: ["-n"], operands: 0 },
	taskset: { values: ["-c", "--cpu-list"], operands: 0 },
	env: { values: ["-u", "-C"], operands: 0 },
	heavy: { values: ["--size", "--max"], operands: 0 },
	nohup: { values: [], operands: 0 },
	time: { values: [], operands: 0 },
	rtk: { values: [], operands: 0 }, // pi-rtk-optimizer's prefix: `rtk npm test` is sized as `npm test`
};
// What the verify gate has `heavy` run (extensions/verify-gate): its arguments are those of the `bash -c` it execs.
const GATE = 'echo >&3; exec bash -c "$@" 3>&-';

type Command = { words: string[] } | { script: string; args: string[] };

/** The command behind `timeout`, `env`, `bash -c`, the gate's wrapping and the like. */
function unwrap(argv: string[]): Command {
	let words = argv;
	for (;;) {
		const program = basename(words[0] ?? "");
		const wrapper = Object.hasOwn(WRAPPERS, program) ? WRAPPERS[program] : undefined;
		const ownTmp = program === "node" ? words.findIndex((w) => w.endsWith("own-tmp.ts")) : -1;
		if (/^\w+=/.test(words[0] ?? "")) words = words.slice(1);
		else if (wrapper) {
			let i = 1;
			while (words[i]?.startsWith("-")) i += wrapper.values.includes(words[i]!) ? 2 : 1;
			words = words.slice(i + wrapper.operands);
		} else if (program.endsWith("-lock.sh")) words = words.slice(1);
		else if (ownTmp > 0) words = words.slice(ownTmp + 1);
		else if (program === "bash" || program === "sh") {
			let i = 1;
			let inline = false;
			for (; words[i]?.startsWith("-"); i++) {
				if (/^-[a-z]*c[a-z]*$/.test(words[i]!)) inline = true;
				if (/^-[a-z]*o[a-z]*$/.test(words[i]!)) i++; // its value: `-o pipefail`, `-euo pipefail`
			}
			const script = words[i];
			if (!inline || script === undefined) return { words };
			const args = words.slice(i + 2); // without $0
			if (script === GATE) words = ["bash", "-c", ...args];
			else if (args.length === 0 && !/[;|&<>()\n]/.test(script)) words = script.replace(/["']/g, "").trim().split(/\s+/);
			else return { script, args };
		} else return { words };
	}
}

// Parts of a script that are not the job.
const ASIDE = new Set(["", ".", "cat", "cd", "echo", "exit", "export", "grep", "head", "mkdir", "printf", "rm", "set", "source", "tail", "tee", "true", "ulimit", "wait"]);
const INTERPRETERS = new Set(["bash", "node", "python", "python3", "ruby", "sh", "tsx"]);

function nx(args: string[]): string {
	const [first = "", second = ""] = args.filter((a) => !a.startsWith("-"));
	if (first === "run") return `nx ${second.split(":")[1] ?? ""}`;
	if (first !== "affected" && first !== "run-many") return `nx ${first}`;
	const flag = args.findIndex((a) => /^(-t|--targets?)(=|$)/.test(a));
	const targets = args[flag]?.split("=")[1] ?? (flag < 0 ? "" : args[flag + 1]);
	return `nx ${first} ${targets}`;
}

/** Runner plus subcommand or script, without files, filters and numbers. */
function kindOfWords(words: string[]): string {
	const program = (words[0] ?? "").replace(/^(\.\.?\/)+/, "");
	const name = basename(program);
	if (ASIDE.has(name)) return "";
	const rest = words.slice(1);
	if (INTERPRETERS.has(name)) {
		const script = rest.includes("--test") ? "--test" : rest.find((w) => !w.startsWith("-"));
		return script ? `${name} ${script.replace(/^(\.\.?\/)+/, "")}` : name;
	}
	if (["bun", "bunx", "npm", "npx", "pnpm", "yarn"].includes(name)) {
		const [sub = "", ...after] = rest.slice(rest.findIndex((w) => !w.startsWith("-")));
		if (sub === "nx") return nx(after);
		if (sub !== "run" && sub !== "x") return `${name} ${sub}`;
		return after[0] === "nx" ? nx(after.slice(1)) : `${name} run ${after[0] ?? ""}`;
	}
	if (name === "nx") return nx(rest);
	const [sub = ""] = name === "go" && rest[0] === "-C" ? rest.slice(2) : rest;
	return /^[a-z][\w:-]*$/i.test(sub) ? `${program} ${sub}` : program;
}

function kindOf(command: Command): string {
	if ("words" in command) return kindOfWords(command.words);
	const parts = command.script.replace(/\d*>&\d|(&>|\d*>>?|<)\s*[^\s;|&()]+/g, " ").split(/&&|\|\||[;|&()\n]/);
	const kinds = parts.map((part) => {
		const words = part.replace(/["']/g, "").trim().split(/\s+/);
		return kindOf(unwrap(words));
	});
	return [...new Set(kinds.filter(Boolean))].join(" && ");
}

/** What two runs are compared by: the exact command, and its kind (empty when there is none). */
export function keys(argv: string[], cwd: string, repo: string): { command: string; kind: string } {
	const command = unwrap(argv.map((word) => portable(word, cwd, repo)));
	const exact = "words" in command ? command.words : [command.script, ...command.args];
	return { command: exact.join(" ").replace(/\s+/g, " ").trim(), kind: kindOf(command) };
}

/** The smallest size that holds what the run used, or nothing when it measured nothing. */
function need(run: Run): number | undefined {
	const cores = run.run_s >= TOO_SHORT_S ? run.cores : null; // the average, not the peak: the held-back rule corrects a size too small
	const bytes = run.mem_bytes;
	if (cores === null && bytes === null) return undefined;
	const fits = NAMES.findIndex((size) => {
		const { cores: c, memoryGb } = SIZES[size];
		// A cores figure never makes XXL.
		return (cores === null || Math.min(cores, SIZES.XL.cores) <= c) && (bytes === null || bytes <= memoryGb * 1024 ** 3);
	});
	const used = fits < 0 ? at("XXL") : fits;
	const up = (run.held_back ?? 0) > HELD_BACK && run.size && at(run.size) >= 0 ? Math.min(at(run.size) + 1, at("XL")) : 0;
	return Math.max(used, up);
}

/** The size that holds the typical one of `runs`: the middle of what they needed, the higher of two. */
function typical(runs: Run[]): number {
	const needs = runs.map((r) => need(r) ?? -1).sort((a, b) => a - b);
	return needs[needs.length >> 1] ?? -1;
}

const highest = (runs: Run[]) => Math.max(-1, ...runs.map((r) => need(r) ?? -1));

/**
 * The size the records give and which runs gave it; `good` when successful runs are among them, and -1 when they say
 * nothing. `runs`: oldest first, of this repo.
 */
function fromRecords(runs: (Run & { key: ReturnType<typeof keys> })[], job: ReturnType<typeof keys>, cwd: string): { size: number; from: SizeFrom; good: boolean } {
	const exact = { from: "command" as const, runs: runs.filter((r) => r.key.command === job.command), last: LAST };
	const here = { ...exact, runs: exact.runs.filter((r) => r.cwd === cwd), last: LAST_HERE };
	const kind = { from: "kind" as const, runs: runs.filter((r) => job.kind !== "" && r.key.kind === job.kind), last: LAST };
	for (const level of [here, exact, kind]) {
		const good = level.runs.filter((r) => r.exit === 0 && need(r) !== undefined).slice(-level.last);
		if (good.length === 0) continue;
		// Other commands of the kind, a full suite among them, only say what is usual: the highest made every small test
		// wait as XL. The job's own runs, here all failed, still raise it. Too small a guess holds the job to fewer cores
		// and books too little memory for that run (`heavy` checks what is really free at each start).
		if (level === kind) return { size: Math.max(typical(good), highest(exact.runs)), from: level.from, good: true };
		// A failed run may raise the size, never lower it; one older than the runs that count no longer does.
		const since = good.length < level.last ? 0 : level.runs.indexOf(good[0]!);
		const failed = level.runs.slice(since).filter((r) => r.exit !== 0);
		return { size: Math.max(highest(good), highest(failed)), from: level.from, good: true };
	}
	const level = highest(exact.runs) >= highest(kind.runs) ? exact : kind;
	return { size: highest(level.runs), from: level.from, good: false };
}

/** The size of the job `argv`, run from `cwd` in `repo` ("" outside one). `min` is the size it states. */
export function chooseSize(argv: string[], { repo, cwd, file, min }: { repo: string; cwd: string; file: string; min?: Size }): { size: Size; from: SizeFrom } {
	const runs = readRuns(file)
		.filter((r) => (r.repo ?? "") === repo)
		.map((r) => ({ ...r, key: keys(r.cmd, r.cwd, repo) }));
	const found = fromRecords(runs, keys(argv, cwd, repo), cwd);
	// What the records must pass to decide: the stated size, and without a successful run L.
	const floor = min ? at(min) : found.good ? -1 : at("L");
	if (found.size > floor) return { size: NAMES[found.size]!, from: found.from };
	return { size: NAMES[floor]!, from: min ? "stated" : "none" };
}

/** The median run time of the last 10 successful runs of the same command in the repo; nothing without one. */
export function usualRunS(argv: string[], { repo, cwd, file }: { repo: string; cwd: string; file: string }): number | undefined {
	const { command } = keys(argv, cwd, repo);
	const times = readRuns(file)
		.filter((r) => (r.repo ?? "") === repo && r.exit === 0 && keys(r.cmd, r.cwd, repo).command === command)
		.slice(-LAST)
		.map((r) => r.run_s)
		.sort((a, b) => a - b);
	if (!times.length) return undefined;
	const middle = times.length >> 1;
	return times.length % 2 ? times[middle] : (times[middle - 1]! + times[middle]!) / 2;
}

const USAGE = "usage: slots.ts line size --repo <owner/name> [--min <S|M|L|XL|XXL>] [--runs <file>] -- <cmd> <args…>";

/** `slots.ts line size …`; its exit code. */
export function sizeCommand(args: string[], env: Record<string, string | undefined> = process.env): number {
	const end = args.indexOf("--");
	const given = new Map<string, string>();
	for (let i = 0; i < end; i += 2) given.set(args[i]!, args[i + 1]!);
	const { "--repo": repo, "--min": min, "--runs": runs, ...unknown } = Object.fromEntries(given);
	const argv = args.slice(end + 1);
	if (end < 0 || repo === undefined || argv.length === 0 || Object.keys(unknown).length || (min !== undefined && !Object.hasOwn(SIZES, min))) {
		console.error(USAGE);
		return 2;
	}
	const file = runs ?? join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "heavy", "runs.jsonl");
	const { size, from } = chooseSize(argv, { repo, cwd: process.cwd(), file, min: min as Size | undefined });
	console.log(`${size} ${from}`);
	return 0;
}
