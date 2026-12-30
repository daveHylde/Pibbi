#!/usr/bin/env -S node --experimental-strip-types
/**
 * The setup report: where the time goes and what each check catches, for the last seven days beside the seven
 * before, counted from Pi's session logs with no model. README "Setup report" says how each number is found.
 *
 *   setup-report.ts [--json] [--sort cost|use] [--repo <name|owner/name>]...
 */
import { execFile, execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { agentDirPath } from "../extensions/settings-file.ts";
import { statsFilePath } from "../extensions/usage-stats.ts";
import { hostnames, isGitHub, onGitea, parseUrl } from "./lib/forge-address.ts";
import { giteaRepo } from "./lib/forge-gitea.ts";
import { createParts, type Entry, type Part, type Tokens, type Weeks } from "./setup-parts.ts";
import { retroPart } from "./setup-retro.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
/** Clocks and log writes differ by this much at most, when a heavy job or a verdict is matched to its call. */
const SLACK = 3000;
const WEEKS = ["current", "previous"] as const;
const CATEGORIES = ["model", "checks", "gate", "ci", "mergeTrain", "heavyQueue", "other", "questions"] as const;
type Category = (typeof CATEGORIES)[number];
/** The commands a session asks its forge with, as its log has them. */
const ASKS_FORGE = ["gh", "forge"];
/** Reads a GitHub repository through `gh` and a Gitea one through `tea`. */
const FORGE = fileURLToPath(new URL("forge.mjs", import.meta.url));

type Span = [from: number, to: number];
type Source = "sessions" | "stats" | "heavy" | "github";
type Repo = { name: string; slug?: string; root?: string };
type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
type StatsLine = { ts?: string; session?: string; kind?: string; name?: string; findings?: Array<{ reviewer?: string }> };
type HeavyLine = { start?: string; run_s?: number; waited_s?: number; exit?: number; repo?: string | null; cwd?: string; cmd?: string[] };
type Pull = { updated_at: string; created_at: string; merged_at?: string | null };
type CiRun = { name?: string; head_branch?: string; conclusion?: string | null; created_at: string; run_started_at?: string; updated_at: string };
type Job = { queued: number; start: number; end: number; exit: number; cwd: string; command: Command };
type Check = { name: string; key: string };
type Command = { category: Category; checks: Check[] };
type Call = Command & { from: number; to: number; failed: boolean; text: string; cwd: string };
type Run = { check: string; key: string; at: number; hours: number; passed: boolean; failed: boolean };
type Tally = { runs: number; hours: number; failures: number; repeats: number; caught: number };

/**
 * A command line as the words of each simple command in it. Quoted text stays inside its word and here-document
 * bodies and comments are left out, so a command that only names a test runner does not count as running it.
 */
function simpleCommands(command: string): string[][] {
	const out: string[][] = [];
	let words: string[] = [];
	let word: string | undefined;
	let quote = "";
	const heredocs: string[] = [];
	const endWord = () => {
		if (word !== undefined) words.push(word);
		word = undefined;
	};
	const end = () => {
		endWord();
		if (words.length) out.push(words);
		words = [];
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote) {
			if (c === quote) quote = "";
			else if (quote === '"' && c === "$" && command[i + 1] === "(") {
				// A substitution in quoted text runs its commands.
				let open = 0;
				let to = i + 1;
				for (; to < command.length; to++) {
					if (command[to] === "(") open++;
					else if (command[to] === ")" && !--open) break;
				}
				out.push(...simpleCommands(command.slice(i + 2, to)));
				i = to;
			} else if (c === "\\" && quote === '"') word += command[++i] ?? "";
			else word += c;
		} else if (c === "'" || c === '"') {
			quote = c;
			word ??= "";
		} else if (c === "\\") {
			if (command[++i] !== "\n") word = (word ?? "") + (command[i] ?? "");
		} else if (c === "#" && word === undefined) {
			while (i + 1 < command.length && command[i + 1] !== "\n") i++;
		} else if (c === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
			const tag = /^<<-?\s*(["']?)([\w.-]+)\1/.exec(command.slice(i));
			if (tag) {
				heredocs.push(tag[2]);
				i += tag[0].length - 1;
			} else word = (word ?? "") + c;
		} else if (c === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) {
			word = (word ?? "") + c;
		} else if (";&|()\n".includes(c)) {
			end();
			while (c === "\n" && heredocs.length) {
				const tag = heredocs.shift() as string;
				const close = new RegExp(`^\\t*${tag.replaceAll(".", "\\.")}$`, "m").exec(command.slice(i + 1));
				i = close ? i + close.index + close[0].length : command.length;
			}
		} else if (c === " " || c === "\t") endWord();
		else word = (word ?? "") + c;
	}
	end();
	return out;
}

const KEYWORDS = new Set(["!", "then", "do", "else", "elif", "if", "while", "until", "time", "env", "nohup", "exec", "command", "nice", "{"]);

/** A simple command's words without redirects and what only wraps the program: assignments, `heavy`, `timeout`. */
function program(words: string[]): string[] {
	const rest = words.filter((word, i) => !/^\d*&?[<>]/.test(word) && !/^\d*&?[<>]+&?$/.test(words[i - 1] ?? ""));
	while (rest.length) {
		const [first] = rest;
		if (KEYWORDS.has(first) || /^[A-Za-z_]\w*=/.test(first)) rest.shift();
		else if (basename(first) === "heavy" || first === "timeout") {
			rest.shift();
			while (rest[0]?.startsWith("-")) if (["--size", "-k", "-s"].includes(rest.shift() as string)) rest.shift();
			if (first === "timeout") rest.shift();
		} else break;
	}
	return rest;
}

const SCRIPT_CHECKS = /^(test|check|lint|typecheck|type-check|build|smoke|format|e2e|verify)/;

/** The name of the check a program is, or "" when it is none. */
function checkName(words: string[]): string {
	const [first = "", second = "", third = ""] = words;
	const tool = basename(first);
	if (["bun", "npm", "pnpm", "yarn"].includes(tool)) {
		const script = second === "run" ? third : second;
		if (SCRIPT_CHECKS.test(script)) return `${tool} ${second === "run" ? "run " : ""}${script}`;
	}
	if (tool === "node") {
		if (words.includes("--test")) return "node --test";
		const file = words.slice(1).find((word) => !word.startsWith("-")) ?? "";
		return /(check|smoke|coverage|verified)[\w-]*\.[cm]?[jt]s$/.test(file) ? basename(file) : "";
	}
	if (tool === "go" && ["test", "vet", "build"].includes(second)) return `go ${second}`;
	if (tool === "dotnet" && ["test", "build"].includes(second)) return `dotnet ${second}`;
	if (tool === "cargo" && ["test", "build", "clippy", "check"].includes(second)) return `cargo ${second}`;
	if (tool === "make" && SCRIPT_CHECKS.test(second)) return `make ${second}`;
	if (["python", "python3"].includes(tool) && second === "-m" && third === "pytest") return "pytest";
	const direct = ["npx", "bunx"].includes(tool) ? words.slice(1).filter((word) => !word.startsWith("-")) : words;
	const name = basename(direct[0] ?? "");
	if (["vitest", "jest", "pytest", "eslint", "tsc", "svelte-check", "biome", "ruff", "mypy", "shellcheck"].includes(name)) return name;
	if (name === "playwright" && direct[1] === "test") return "playwright test";
	if (name === "prettier" && direct.includes("--check")) return "prettier --check";
	return "";
}

/** What a command line run in `cwd` is: its category of time, and the checks it runs. */
function readCommand(text: string, cwd: string): Command {
	let dir = cwd;
	let train = false;
	let ciWait = false;
	let asksCi = false;
	let asksMerged = false;
	let waits = false;
	const checks: Check[] = [];
	const visit = (line: string) => {
		for (const words of simpleCommands(line)) {
			if (["while", "until", "for"].includes(words[0])) waits = true;
			let rest = program(words);
			const shell = /^(ba|z)?sh$/.test(basename(rest[0] ?? ""));
			if (shell && /^-\w*c$/.test(rest[1] ?? "")) {
				visit(rest[2] ?? "");
				continue;
			}
			if (shell) rest = rest.slice(rest.findIndex((word, i) => i > 0 && !word.startsWith("-")) >>> 0);
			const [first = "", second = "", third = ""] = rest;
			const tool = basename(first);
			if (tool === "cd") dir = resolve(dir, second.replace(/^~(?=\/|$)/, homedir()));
			else if (tool === "sleep") waits = true;
			else if (tool === "merge-train.sh") train = true;
			else if (tool === "ci-green.sh" || tool === "land.sh" || (tool === "ci-watch.sh" && rest.includes("--wait")) || (ASKS_FORGE.includes(tool) && ((second === "run" && third === "watch") || (second === "pr" && third === "checks" && rest.includes("--watch"))))) ciWait = true;
			else if (ASKS_FORGE.includes(tool) && rest.some((word) => /\bmerged(_at|At)?\b/.test(word))) asksMerged = true;
			else if (ASKS_FORGE.includes(tool) && rest.some((word) => /check-runs|check-suites|actions\/runs|^checks$|statusCheckRollup/.test(word))) asksCi = true;
			else {
				const name = checkName(rest);
				if (name) checks.push({ name, key: `${dir}\0${rest.join(" ")}` });
			}
		}
	};
	visit(text);
	const category = train || (asksMerged && waits) ? "mergeTrain" : ciWait || (asksCi && waits) ? "ci" : checks.length ? "checks" : "other";
	return { category, checks };
}

/** The values of a JSON Lines file; a torn or unknown line is left out. */
function parsed<T>(line: string): T | undefined {
	try {
		const value = JSON.parse(line);
		return value && typeof value === "object" ? (value as T) : undefined;
	} catch {
		return undefined;
	}
}

/** The parts of `span` outside `cut`. */
const without = ([from, to]: Span, [a, b]: Span): Span[] => (b <= from || a >= to ? [[from, to]] : ([[from, a], [b, to]] as Span[]).filter(([x, y]) => y > x));

/** Every line of a file, read in chunks: a session log can be large. */
function eachLine(file: string, visit: (line: string) => void): void {
	const fd = openSync(file, "r");
	try {
		const chunk = Buffer.allocUnsafe(1 << 20);
		const decoder = new StringDecoder("utf8");
		let rest = "";
		for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) {
			const lines = (rest + decoder.write(chunk.subarray(0, n))).split("\n");
			rest = lines.pop() as string;
			lines.forEach(visit);
		}
		visit(rest + decoder.end());
	} finally {
		closeSync(fd);
	}
}

/** A forge answers a full page of CI runs in about 2 seconds, so the calls run beside each other. */
const GH_AT_ONCE = 8;
const execAsync = promisify(execFile);
let ghRunning = 0;
const ghWaiting: Array<() => void> = [];
/** One `forge api` call on `slug`, a repo as the stores name it; at most `GH_AT_ONCE` at a time. */
async function ghApi<T>(slug: string, path: string): Promise<T> {
	while (ghRunning >= GH_AT_ONCE) await new Promise<void>((free) => ghWaiting.push(free));
	ghRunning++;
	try {
		return JSON.parse((await execAsync(process.execPath, ["--no-warnings", FORGE, "api", `repos/${onGitea(slug) ? "{owner}/{repo}" : slug}/${path}`], {
			env: { ...process.env, GH_REPO: onGitea(slug) ? slug : `github.com/${slug}` },
			maxBuffer: 256 * 1024 * 1024,
			// On a Gitea one call reads many pages.
			timeout: onGitea(slug) ? 120_000 : 30_000,
		})).stdout) as T;
	} finally {
		ghRunning--;
		ghWaiting.shift()?.();
	}
}

const giteaSlugs = new Map<string, string | undefined>();
/** The name in the stores of a repo on a Gitea this machine has a login for. */
function giteaSlug(url: string): string | undefined {
	if (!giteaSlugs.has(url)) {
		let slug: string | undefined;
		try {
			const address = parseUrl(url);
			const names = address ? hostnames(address) : [];
			if (address && !names.some(isGitHub)) slug = giteaRepo(address, names);
		} catch {
			// no tea, or no login for its host
		}
		giteaSlugs.set(url, slug);
	}
	return giteaSlugs.get(url);
}

const repos = new Map<string, Repo>();
/** The repo a directory belongs to, as the verify gate names it. A removed worktree is named by its folder, `<repo>.<branch>`. */
function repoOf(cwd: string): Repo {
	let repo = repos.get(cwd);
	if (repo) return repo;
	const git = (...args: string[]) => {
		try {
			return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		} catch {
			return "";
		}
	};
	const common = existsSync(cwd) ? git("rev-parse", "--path-format=absolute", "--git-common-dir") : "";
	const url = common ? git("remote", "get-url", "origin").replace(/\/$/, "").replace(/\.git$/, "") : "";
	const slug = /github\.com[:/](?:\d+\/)?([^/]+\/[^/]+)$/.exec(url)?.[1] ?? (url ? giteaSlug(url) : undefined);
	const folder = /\/repos\/([^/]+)/.exec(cwd)?.[1] ?? basename(cwd);
	const name = url ? basename(url) : common ? basename(dirname(common)) : folder.replace(/(?!^)\..*/, "");
	repos.set(cwd, (repo = { name, slug, root: common ? dirname(common) : undefined }));
	return repo;
}

/** The merged pull requests and finished CI runs of one repo since `since`, over REST. */
async function fromForge(slug: string, since: number, now: number): Promise<{ pulls: Pull[]; runs: CiRun[] }> {
	const api = <T>(path: string) => ghApi<T>(slug, path);
	const listPulls = async () => {
		const pulls: Pull[] = [];
		for (let page = 1; ; page++) {
			const found = await api<Pull[]>(`pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
			pulls.push(...found);
			if (found.length < 100 || Date.parse(found[found.length - 1].updated_at) < since) return pulls;
		}
	};
	const second = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
	type Page = { total_count: number; workflow_runs: CiRun[] };
	// GitHub lists at most 1000 runs for one query, so halve the time until the runs in it fit. It caps a page at 100; on
	// a Gitea each page reads them all again, so there one page holds the 1000.
	const size = onGitea(slug) ? 1000 : 100;
	const listRuns = async (from: number, to: number): Promise<CiRun[]> => {
		const path = `actions/runs?event=pull_request&created=${second(from)}..${second(to)}&per_page=${size}`;
		const first = await api<Page>(`${path}&page=1`);
		if (first.total_count > 1000 && to - from > HOUR) {
			const half = Math.floor((from + to) / 2000) * 1000;
			return (await Promise.all([listRuns(from, half), listRuns(half + 1000, to)])).flat();
		}
		const pages = Math.ceil(Math.min(first.total_count, 1000) / size);
		const rest = await Promise.all(Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => api<Page>(`${path}&page=${i + 2}`)));
		return [first, ...rest].flatMap((page) => page.workflow_runs);
	};
	const [pulls, runs] = await Promise.all([listPulls(), listRuns(since, now)]);
	return { pulls, runs };
}

/** `visit` for each line of `file`; false when there is no such file. */
function readLog(file: string, visit: (line: string) => void): boolean {
	if (!existsSync(file)) return false;
	eachLine(file, visit);
	return true;
}

async function main(argv: string[]): Promise<void> {
	const now = process.env.PIBBI_NOW ? Number(process.env.PIBBI_NOW) * 1000 : Date.now();
	const sort = argv.includes("--sort") ? argv[argv.indexOf("--sort") + 1] : "cost";
	if (sort !== "cost" && sort !== "use") {
		console.error("usage: setup-report.ts [--json] [--sort cost|use] [--days <n>] [--no-forge] [--repo <name|owner/name>]...");
		process.exit(2);
	}
	const named = argv.flatMap((arg, i) => (argv[i - 1] === "--repo" ? [arg] : []));
	const limit = new Set(named.map((repo) => basename(repo).toLowerCase()));
	const inScope = (name: string) => !limit.size || limit.has(name.toLowerCase());
	const slugs = new Set(named.map((repo) => repo.replace(/^github\.com\//, "")).filter((repo) => repo.includes("/")));
	const gateRuns = new Map<string, Run[]>();
	const width = argv.includes("--days") ? Number(argv[argv.indexOf("--days") + 1]) * 24 * HOUR : WEEK;
	const periods: Weeks<Span> = { current: [now - width, now], previous: [now - 2 * width, now - width] };
	const since = periods.previous[0];
	const spans = new Map<Category, Weeks<Span[]>>(CATEGORIES.map((category) => [category, { current: [], previous: [] }]));
	const add = (category: Category, from: number, to: number) => {
		for (const week of WEEKS) {
			const clipped: Span = [Math.max(from, periods[week][0]), Math.min(to, periods[week][1])];
			if (clipped[1] > clipped[0]) spans.get(category)?.[week].push(clipped);
		}
	};

	const verdicts = new Map<string, number[]>();
	const runs: Run[] = [];
	const reviewers = new Map<string, Weeks<number>>();
	/** When each source that has anything in it begins. */
	const starts: Partial<Record<Source, number>> = {};
	const startsAt = (source: Source, at: number) => {
		if (at < (starts[source] ?? Infinity)) starts[source] = at;
	};
	const weekOf = (at: number) => WEEKS.find((week) => at >= periods[week][0] && at <= periods[week][1]);
	const parts = createParts(weekOf);
	/** The main checkouts of the sessions counted: their MD files and own parts are listed. */
	const roots = new Set<string>();
	/** Sessions of repos the report is not limited to. */
	const skipped = new Set<string>();
	readLog(statsFilePath(process.env.PI_CODING_AGENT_DIR), (line) => {
		const event = parsed<StatsLine>(line);
		const at = Date.parse(event?.ts ?? "");
		startsAt("stats", at);
		if (event) parts.stats(event, at);
		if (!(at >= since) || !event) return;
		if (event.kind === "findings") {
			const week = weekOf(at);
			for (const { reviewer } of week && inScope(String(event.name)) && Array.isArray(event.findings) ? event.findings : []) {
				const count = reviewers.get(String(reviewer)) ?? { current: 0, previous: 0 };
				count[week as "current" | "previous"]++;
				reviewers.set(String(reviewer), count);
			}
			return;
		}
		if (event.kind !== "verdict") return;
		const session = String(event.session);
		// Hours come from the gate's time in the session, below; a gate run is one verdict.
		gateRuns.set(session, [...(gateRuns.get(session) ?? []), { check: "gate", key: `gate ${session}`, at, hours: 0, passed: event.name === "passed", failed: event.name === "problems found" }]);
		verdicts.set(session, [...(verdicts.get(session) ?? []), at]);
	});

	const jobs: Job[] = [];
	const heavyDir = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "heavy");
	/** When each job of the structured log ended, by directory, in seconds: the plain log has them too. */
	const ended = new Set<string>();
	const addJob = (queued: number, start: number, end: number, exit: number, cwd: string, repo: string | null | undefined, text: string) => {
		startsAt("heavy", start);
		if (!(end >= since)) return;
		if (limit.size && !inScope(repo ? basename(repo) : repoOf(cwd).name)) return;
		jobs.push({ queued, start, end, exit, cwd, command: readCommand(text, cwd) });
	};
	readLog(join(heavyDir, "runs.jsonl"), (line) => {
		const job = parsed<HeavyLine>(line);
		const start = Date.parse(job?.start ?? "");
		if (!job || !Array.isArray(job.cmd) || Number.isNaN(start)) return;
		const cwd = String(job.cwd ?? "");
		const end = start + (job.run_s ?? 0) * 1000;
		ended.add(`${Math.round(end / 1000)} ${cwd}`);
		// The logged words are the arguments as given, so quote them again for the reader of command lines.
		const text = job.cmd.map((word) => `'${String(word).replaceAll("'", `'\\''`)}'`).join(" ");
		addJob(start - (job.waited_s ?? 0) * 1000, start, end, job.exit ?? 0, cwd, job.repo, text);
	});
	// `heavy` wrote one plain line per job, at its end, before it had the structured log.
	readLog(join(heavyDir, "jobs.log"), (line) => {
		const found = /^(\S+ \S+) slot=\S+ others=\d+ waited=(\d+)s ran=(\d+)s exit=(\d+) cwd=(.*?) cmd=(.*)$/.exec(line);
		if (!found) return;
		const [, date, waited, ran, exit, cwd, text] = found;
		const end = Date.parse(date.replace(" ", "T"));
		const second = Math.round(end / 1000);
		if (Number.isNaN(end) || [-2, -1, 0, 1, 2].some((off) => ended.has(`${second + off} ${cwd}`))) return;
		const start = end - Number(ran) * 1000;
		addJob(start - Number(waited) * 1000, start, end, Number(exit), cwd, null, text);
	});

	const calls: Call[] = [];
	const gates: Span[] = [];
	const seen = new Set<string>();
	const root = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions");
	for (const dir of existsSync(root) ? readdirSync(root) : [])
		for (const name of readdirSync(join(root, dir))) {
			const file = join(root, dir, name);
			// A session log's name starts with when it began.
			startsAt("sessions", Date.parse(name.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z).*/, "$1:$2:$3.$4")));
			if (!name.endsWith(".jsonl")) continue;
			// Older than both weeks: only when a part was last used is read from it.
			if (statSync(file).mtimeMs < since) {
				eachLine(file, parts.scan);
				continue;
			}
			const counter = parts.session(() => cwd);
			let session = "";
			let cwd = "";
			let skip = false;
			const asked = new Map<string, Block>();
			const toolGates: Span[] = [];
			/** For each of the session's verdicts, the last thing logged before it: where a gate at a turn's end began. */
			let turnEnds: Array<{ at: number; from: number }> = [];
			eachLine(file, (line) => {
				if (skip) return parts.scan(line);
				const entry = parsed<Entry>(line);
				if (!entry) return;
				if (entry.type === "session") {
					session = String(entry.id);
					cwd = String(entry.cwd ?? "");
					const repo = repoOf(cwd);
					skip = !inScope(repo.name);
					if (skip) {
						skipped.add(session);
						return;
					}
					if (repo.slug) slugs.add(repo.slug);
					if (repo.root) roots.add(repo.root);
					if (limit.size) runs.push(...(gateRuns.get(session) ?? []));
					turnEnds = (verdicts.get(session) ?? []).map((at) => ({ at, from: 0 }));
					return;
				}
				const message = entry.message;
				const logged = Date.parse(entry.timestamp ?? "");
				if (!message) return counter.entry(entry, true);
				for (const turn of turnEnds) if (logged <= turn.at && logged > turn.from) turn.from = logged;
				// A forked or handed-off session starts with a copy of entries already counted.
				const once = message.toolCallId ?? `${entry.id} ${entry.timestamp}`;
				if (message.role === "assistant") {
					for (const block of Array.isArray(message.content) ? (message.content as Block[]) : []) if (block.type === "toolCall" && block.id) asked.set(block.id, block);
				}
				counter.entry(entry, !seen.has(once));
				if (seen.has(once)) return;
				seen.add(once);
				if (message.role === "assistant") add("model", Number(message.timestamp), logged);
				if (message.role !== "toolResult") return;
				const call = asked.get(message.toolCallId ?? "");
				const tool = (call?.name ?? "").replace(/^mcp__custom-tools__/, "");
				const to = Number(message.timestamp);
				const from = to - Number(message.durationMs);
				if (!(to > from)) return;
				if (tool === "ask_user_question" || tool === "wizard_run") add("questions", from, to);
				else if (tool === "verify_gate") toolGates.push([from, to]);
				else if (tool === "bash") {
					const text = String(call?.arguments?.command ?? "");
					calls.push({ ...readCommand(text, cwd), from, to, failed: message.isError === true, text, cwd });
				}
			});
			for (const { at, from } of turnEnds) {
				if (from && !toolGates.some(([a, b]) => at >= a - SLACK && at <= b + SLACK)) gates.push([from, at]);
			}
			gates.push(...toolGates);
		}
	for (const [from, to] of gates) add("gate", from, to);
	if (!limit.size) runs.push(...[...gateRuns.values()].flat());

	const jobRun = ({ start, end, exit }: Job, { name, key }: Check): Run => ({ check: name, key, at: start, hours: (end - start) / HOUR, passed: exit === 0, failed: exit !== 0 });
	// Each heavy job ran inside the call that started it, unless that call went on without it (in the background).
	// Calls by the hours they ran in, so a job looks only at the calls running when it was queued.
	const running = new Map<number, Call[]>();
	for (const call of calls) {
		for (let hour = Math.floor((call.from - SLACK) / HOUR); hour <= Math.floor((call.to + SLACK) / HOUR); hour++) {
			const list = running.get(hour);
			if (list) list.push(call);
			else running.set(hour, [call]);
		}
	}
	const inCall = new Map<Call, Job[]>();
	for (const job of jobs) {
		add("heavyQueue", job.queued, job.start);
		let best: Call | undefined;
		let score = -1;
		for (const call of running.get(Math.floor(job.queued / HOUR)) ?? []) {
			if (call.from > job.queued + SLACK || call.to < job.end - SLACK) continue;
			const sameCheck = call.checks.some((check) => job.command.checks.some((other) => other.name === check.name));
			const sameDir = call.cwd === job.cwd || call.text.includes(job.cwd);
			const points = (sameCheck ? 2 : 0) + (sameDir ? 1 : 0);
			if (points > 0 && (points > score || (points === score && best && call.to - call.from < best.to - best.from))) [best, score] = [call, points];
		}
		if (best) inCall.set(best, [...(inCall.get(best) ?? []), job]);
		else {
			runs.push(...job.command.checks.map((check) => jobRun(job, check)));
			if (job.command.category === "checks" && !gates.some(([a, b]) => job.start >= a && job.end <= b + SLACK)) add("checks", job.start, job.end);
		}
	}
	for (const call of calls) {
		let parts: Span[] = [[call.from, call.to]];
		const inside = inCall.get(call) ?? [];
		for (const job of inside) parts = parts.flatMap((part) => without(part, [job.queued, job.start]));
		for (const [from, to] of parts) add(call.category, from, to);
		// A script that itself queues its checks names none: the jobs it ran are its checks.
		if (!call.checks.length) runs.push(...inside.flatMap((job) => job.command.checks.map((check) => jobRun(job, check))));
		const hours = parts.reduce((sum, [from, to]) => sum + to - from, 0) / HOUR / call.checks.length;
		call.checks.forEach((check, i) => {
			// The job's own exit code, which a pipe cannot hide. Else the call's, which names the last command's.
			const job = inside.find((other) => other.command.checks.some((c) => c.name === check.name));
			const failed = job ? job.exit !== 0 : call.failed && i === call.checks.length - 1;
			runs.push({ check: check.name, key: check.key, at: call.from, hours, passed: !failed, failed });
		});
	}

	const merged: Weeks<number[]> = { current: [], previous: [] };
	const githubChecks = new Set<string>();
	const unread: string[] = [];
	let read = 0;
	const answers = await Promise.all(
		(argv.includes("--no-forge") ? [] : [...slugs].sort()).map((slug) =>
			fromForge(slug, since, now).then(
				(found) => ({ slug, found, error: undefined }),
				(error: { stderr?: string; message: string }) => ({ slug, found: undefined, error: (error.stderr || error.message).trim().split("\n")[0].slice(0, 200) }),
			),
		),
	);
	for (const { slug, found, error } of answers) {
		if (!found) unread.push(`${slug} (${error})`);
		else {
			read++;
			for (const pull of found.pulls) {
				const at = Date.parse(pull.merged_at ?? "");
				const week = weekOf(at);
				if (week) merged[week].push((at - Date.parse(pull.created_at)) / HOUR);
			}
			for (const ci of found.runs) {
				if (!["success", "failure", "timed_out"].includes(ci.conclusion ?? "")) continue;
				const check = `CI ${ci.name}`;
				githubChecks.add(check);
				const at = Date.parse(ci.run_started_at ?? ci.created_at);
				const failed = ci.conclusion !== "success";
				runs.push({ check, key: `${slug} ${check} ${ci.head_branch}`, at, hours: (Date.parse(ci.updated_at) - at) / HOUR, passed: !failed, failed });
			}
		}
	}
	if (read) starts.github = since;

	const checks = new Map<string, Weeks<Tally>>();
	const tally = (check: string) => {
		let both = checks.get(check);
		const none = () => ({ runs: 0, hours: 0, failures: 0, repeats: 0, caught: 0 });
		if (!both) checks.set(check, (both = { current: none(), previous: none() }));
		return both;
	};
	const passedBefore = new Set<string>();
	for (const run of runs.sort((a, b) => a.at - b.at)) {
		const week = weekOf(run.at);
		if (!week) continue;
		const count = tally(run.check)[week];
		count.runs++;
		count.hours += run.hours;
		if (run.failed) count.failures++;
		if (passedBefore.has(`${week} ${run.key}`)) {
			count.repeats++;
			if (run.failed) count.caught++;
		}
		if (run.passed) passedBefore.add(`${week} ${run.key}`);
	}
	for (const [from, to] of gates) {
		for (const week of WEEKS) {
			const clipped = Math.min(to, periods[week][1]) - Math.max(from, periods[week][0]);
			if (clipped > 0) tally("gate")[week].hours += clipped / HOUR;
		}
	}
	const round = (n: number) => Math.round(n * 100) / 100;
	const union = (list: Span[]) => {
		const out: Span[] = [];
		for (const [from, to] of [...list].sort((a, b) => a[0] - b[0])) {
			const last = out.at(-1);
			if (last && from <= last[1]) last[1] = Math.max(last[1], to);
			else out.push([from, to]);
		}
		return out;
	};
	/** Whether `source` has anything from before the end of `week`: without that a number is not known, not 0. */
	const covers = (source: Source, week: "current" | "previous") => (starts[source] ?? Infinity) < periods[week][1];
	/** Both weeks' number beside each other; null where `source` has nothing for the week. */
	const sideBySide = <T>(source: Source, both: Weeks<T>, read: (week: T) => number) => ({
		current: covers(source, "current") ? round(read(both.current)) : null,
		previous: covers(source, "previous") ? round(read(both.previous)) : null,
	});
	const measure = (source: Source, both: Weeks<Span[]>) => ({
		sum: sideBySide(source, both, (list) => list.reduce((sum, [from, to]) => sum + to - from, 0) / HOUR),
		union: sideBySide(source, both, (list) => union(list).reduce((sum, [from, to]) => sum + to - from, 0) / HOUR),
	});
	const all: Weeks<Span[]> = { current: [], previous: [] };
	for (const both of spans.values()) {
		for (const week of WEEKS) for (const span of both[week]) all[week].push(span);
	}
	const time = Object.fromEntries([...spans].map(([category, both]) => [category, measure(category === "heavyQueue" ? "heavy" : "sessions", both)]));
	time.total = measure("sessions", all);

	const perCheck = Object.fromEntries(
		[...checks]
			.sort(([, a], [, b]) => b.current.hours - a.current.hours || b.current.runs - a.current.runs)
			.map(([check, both]) => [
				check,
				Object.fromEntries(
					(["runs", "hours", "failures", "repeats", "caught"] as const).map((field) => [field, sideBySide(githubChecks.has(check) ? "github" : check === "gate" && field !== "hours" ? "stats" : "sessions", both, (count) => count[field])]),
				),
			]),
	);
	const perReviewer =
		starts.stats === undefined ? null : Object.fromEntries([...reviewers].map(([reviewer, both]) => [reviewer, sideBySide("stats", both, (count) => count)]));

	const median = (list: number[]) => {
		const sorted = [...list].sort((a, b) => a - b);
		return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2 : null;
	};
	const hoursToMerge = (week: "current" | "previous") => {
		const middle = median(merged[week]);
		return middle === null ? null : round(middle);
	};
	const pullRequests = read
		? { merged: sideBySide("github", merged, (list) => list.length), hoursToMerge: { current: hoursToMerge("current"), previous: hoursToMerge("previous") } }
		: null;

	const notes: string[] = [];
	const logs = { sessions: "session logs", stats: "usage statistics", heavy: "heavy job log" };
	for (const source of Object.keys(logs) as Array<keyof typeof logs>) {
		const start = starts[source];
		if (start === undefined) notes.push(`No ${logs[source]}: the numbers from it are not available.`);
		else if (start > periods.previous[0]) {
			const before = covers(source, "previous") ? "has only part of its data" : "has no data from it";
			const now = start > periods.current[0] ? " and this week only part of it" : "";
			notes.push(`The ${logs[source]} begins ${new Date(start).toISOString().slice(0, 10)}: the week before ${before}${now}.`);
		}
	}
	if (!slugs.size) notes.push("No repo on GitHub, or on a Gitea with a tea login: no pull request or CI numbers.");
	else if (!read) notes.push(`GitHub or Gitea could not be read, so pull request and CI numbers are left out: ${unread.join("; ")}`);
	else if (unread.length) notes.push(`Pull requests and CI could not be read for ${unread.join("; ")}: their numbers leave it out.`);

	const retro = retroPart(periods, (both) => sideBySide("sessions", both, (count) => count));
	const report = {
		periods,
		repos: named.length ? named : null,
		time,
		checks: perCheck,
		reviewers: perReviewer,
		pullRequests,
		tokens: parts.tokens(sideBySide),
		parts: parts
			.finish({ skipped, repos: [...roots], pair: sideBySide })
			.concat(retro ?? [])
			.sort((a, b) => (sort === "use" ? (b.uses?.current ?? -1) - (a.uses?.current ?? -1) : 0) || cost(b) - cost(a) || a.id.localeCompare(b.id)),
		sort,
		notes,
	};
	console.log(argv.includes("--json") ? JSON.stringify(report, null, 2) : render(report));
}

type Pair = { current: number | null; previous: number | null };
export type Report = {
	periods: Weeks<Span>;
	repos: string[] | null;
	time: Record<string, { sum: Pair; union: Pair }>;
	checks: Record<string, Record<string, Pair>>;
	reviewers: Record<string, Pair> | null;
	pullRequests: { merged: Pair; hoursToMerge: Pair } | null;
	tokens: Tokens;
	parts: Part[];
	sort: string;
	notes: string[];
};

const LABELS: Record<Category | "total", string> = {
	model: "model",
	checks: "tests and checks",
	gate: "gate",
	ci: "waiting for CI",
	mergeTrain: "merge train",
	heavyQueue: "heavy queue",
	other: "other commands",
	questions: "questions to the user",
	total: "all of these",
};
/** The checks the text names; `--json` has all. */
const TEXT_CHECKS = 30;

/** What a part cost this week: a cached token costs about a tenth of a new one. */
const cost = ({ tokens }: Part) => (tokens.new.current ?? 0) + (tokens.cached.current ?? 0) / 10;
/** The unused parts and the parts the text names; `--json` has all. */
const TEXT_UNUSED = 15;
const TEXT_PARTS = 40;

const amount = (n: number | null) => (n === null ? "n/a" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${n}`);

function partTable(parts: Part[]): string[] {
	return table([
		["Part", "size", "sessions", "new tokens", "cached tokens", "uses", "last used"],
		...parts.map((part) => [
			part.id,
			amount(part.size),
			amount(part.sessions.current),
			amount(part.tokens.new.current),
			amount(part.tokens.cached.current),
			part.uses ? beside(part.uses) : "not measured",
			part.lastUsed?.slice(0, 10) ?? "-",
		]),
	]);
}

/** Rows as columns, each as wide as its longest cell. */
function table(rows: string[][]): string[] {
	const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
	return rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd());
}

/** This week's number with the week before's in brackets. */
function beside({ current, previous }: Pair, unit = ""): string {
	const shown = (n: number | null) => (n === null ? "n/a" : `${n}${unit}`);
	return `${shown(current)} (${shown(previous)})`;
}

export function render({ periods, repos: limit, time, checks, reviewers, pullRequests, tokens, parts, sort, notes }: Report): string {
	const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	const rows = Object.entries(checks);
	// An extension's tokens are its tools', which are listed themselves. Used in another repo this week is used.
	const unused = parts
		.filter((part) => part.kind !== "extension" && part.uses?.current === 0 && cost(part) > 0 && !(part.lastUsed && Date.parse(part.lastUsed) >= periods.current[0]))
		.sort((a, b) => cost(b) - cost(a));
	const lines = [
		`Setup report, ${day(periods.current[0])} to ${day(periods.current[1])}, ${limit ? limit.join(", ") : "every repo"}. In brackets: the week before.`,
		"",
		"Most expensive unused parts this week (estimated tokens):",
		...(unused.length ? partTable(unused.slice(0, TEXT_UNUSED)) : ["none"]),
		"",
		...table([
			["Time", "summed", "overlaps once"],
			...[...CATEGORIES, "total" as const].map((category) => [LABELS[category], beside(time[category].sum, " h"), beside(time[category].union, " h")]),
		]),
		"",
		...table([
			["Check", "runs", "hours", "failures", "repeats after a pass", "caught by repeats"],
			...rows
				.slice(0, TEXT_CHECKS)
				.map(([check, count]) => [check, beside(count.runs), beside(count.hours, " h"), beside(count.failures), beside(count.repeats), beside(count.caught)]),
		]),
	];
	if (!rows.length) lines.push("none");
	if (rows.length > TEXT_CHECKS) lines.push(`… ${rows.length - TEXT_CHECKS} more checks in --json`);
	const findings = reviewers && Object.entries(reviewers).sort(([, a], [, b]) => (b.current ?? 0) - (a.current ?? 0));
	lines.push("", `Reviewer findings: ${!findings ? "n/a" : findings.map(([reviewer, count]) => `${reviewer} ${beside(count)}`).join(", ") || "none"}`);
	lines.push(
		pullRequests
			? `Pull requests merged: ${beside(pullRequests.merged)}; median time to merge ${beside(pullRequests.hoursToMerge, " h")}`
			: "Pull requests: n/a",
	);
	const gap = tokens.gapPercent.current === null ? "n/a" : `${tokens.gapPercent.current} %`;
	lines.push("", `Input tokens: estimated ${amount(tokens.estimated.current)} (${amount(tokens.estimated.previous)}), reported ${amount(tokens.reported.current)} (${amount(tokens.reported.previous)}), of which cached ${amount(tokens.cached.current)} and new ${amount(tokens.new.current)}; estimate off by ${gap}`);
	const retro = parts.find((part) => part.kind === "retro");
	if (retro) lines.push("", `Automatic retro: model runs ${beside(retro.uses!)}, ${beside(retro.hours!, " h")}, new tokens ${amount(retro.tokens.new.current)} (${amount(retro.tokens.new.previous)}), cached ${amount(retro.tokens.cached.current)} (${amount(retro.tokens.cached.previous)}), last used ${retro.lastUsed?.slice(0, 10) ?? "-"}`);
	lines.push("", `Parts, sorted by ${sort}:`, ...partTable(parts.slice(0, TEXT_PARTS)));
	if (parts.length > TEXT_PARTS) lines.push(`… ${parts.length - TEXT_PARTS} more parts in --json`);
	if (notes.length) lines.push("", ...notes);
	return lines.join("\n");
}

if (import.meta.main) await main(process.argv.slice(2));
