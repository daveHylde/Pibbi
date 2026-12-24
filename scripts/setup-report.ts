#!/usr/bin/env -S node --experimental-strip-types
/**
 * The setup report: where the time goes and what each check catches, for the last seven days beside the seven
 * before, counted from Pi's session logs with no model. README "Setup report" says how each number is found.
 *
 *   setup-report.ts [--json]
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { agentDirPath } from "../extensions/settings-file.ts";
import { statsFilePath } from "../extensions/usage-stats.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
/** Clocks and log writes differ by this much at most, when a heavy job or a verdict is matched to its call. */
const SLACK = 3000;
const WEEKS = ["current", "previous"] as const;
const CATEGORIES = ["model", "checks", "gate", "ci", "mergeTrain", "heavyQueue", "other", "questions"] as const;
type Category = (typeof CATEGORIES)[number];

type Span = [from: number, to: number];
type Weeks<T> = { current: T; previous: T };
type Source = "sessions" | "stats" | "heavy";
type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
type Entry = {
	type?: string;
	id?: string;
	timestamp?: string;
	cwd?: string;
	message?: { role?: string; content?: unknown; timestamp?: number; toolCallId?: string; durationMs?: number; isError?: boolean };
};
type StatsLine = { ts?: string; session?: string; kind?: string; name?: string; findings?: Array<{ reviewer?: string }> };
type HeavyLine = { start?: string; run_s?: number; waited_s?: number; exit?: number; cwd?: string; cmd?: string[] };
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
			else if (c === "\\" && quote === '"') word += command[++i] ?? "";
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
			if (shell) rest = rest.slice(1).filter((word) => !word.startsWith("-"));
			const [first = "", second = "", third = ""] = rest;
			const tool = basename(first);
			if (tool === "cd") dir = resolve(dir, second.replace(/^~(?=\/|$)/, homedir()));
			else if (tool === "sleep") waits = true;
			else if (tool === "merge-train.sh") train = true;
			else if (tool === "ci-green.sh" || (tool === "gh" && ((second === "run" && third === "watch") || (second === "pr" && third === "checks" && rest.includes("--watch"))))) ciWait = true;
			else if (tool === "gh" && rest.some((word) => /check-runs|check-suites|actions\/runs|^checks$|statusCheckRollup/.test(word))) asksCi = true;
			else {
				const name = checkName(rest);
				if (name) checks.push({ name, key: `${dir}\0${rest.join(" ")}` });
			}
		}
	};
	visit(text);
	const category = train ? "mergeTrain" : ciWait || (asksCi && waits) ? "ci" : checks.length ? "checks" : "other";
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

/** `visit` for each line of `file`; false when there is no such file. */
function readLog(file: string, visit: (line: string) => void): boolean {
	if (!existsSync(file)) return false;
	eachLine(file, visit);
	return true;
}

function main(argv: string[]): void {
	const now = Date.now();
	const periods: Weeks<Span> = { current: [now - WEEK, now], previous: [now - 2 * WEEK, now - WEEK] };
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
	readLog(statsFilePath(process.env.PI_CODING_AGENT_DIR), (line) => {
		const event = parsed<StatsLine>(line);
		const at = Date.parse(event?.ts ?? "");
		startsAt("stats", at);
		if (!(at >= since) || !event) return;
		if (event.kind === "findings") {
			const week = weekOf(at);
			for (const { reviewer } of week && Array.isArray(event.findings) ? event.findings : []) {
				const count = reviewers.get(String(reviewer)) ?? { current: 0, previous: 0 };
				count[week as "current" | "previous"]++;
				reviewers.set(String(reviewer), count);
			}
			return;
		}
		if (event.kind !== "verdict") return;
		const session = String(event.session);
		// Hours come from the gate's time in the session, below; a gate run is one verdict.
		runs.push({ check: "gate", key: `gate ${session}`, at, hours: 0, passed: event.name === "passed", failed: event.name === "problems found" });
		verdicts.set(session, [...(verdicts.get(session) ?? []), at]);
	});

	const jobs: Job[] = [];
	const heavyLog = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "heavy", "runs.jsonl");
	readLog(heavyLog, (line) => {
		const job = parsed<HeavyLine>(line);
		const start = Date.parse(job?.start ?? "");
		startsAt("heavy", start);
		if (!job || !Array.isArray(job.cmd) || !(start + (job.run_s ?? 0) * 1000 >= since)) return;
		const cwd = String(job.cwd ?? "");
		// The logged words are the arguments as given, so quote them again for the reader of command lines.
		const text = job.cmd.map((word) => `'${String(word).replaceAll("'", `'\\''`)}'`).join(" ");
		jobs.push({ queued: start - (job.waited_s ?? 0) * 1000, start, end: start + (job.run_s ?? 0) * 1000, exit: job.exit ?? 0, cwd, command: readCommand(text, cwd) });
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
			if (!name.endsWith(".jsonl") || statSync(file).mtimeMs < since) continue;
			let session = "";
			let cwd = "";
			const asked = new Map<string, Block>();
			const toolGates: Span[] = [];
			/** For each of the session's verdicts, the last thing logged before it: where a gate at a turn's end began. */
			let turnEnds: Array<{ at: number; from: number }> = [];
			eachLine(file, (line) => {
				const entry = parsed<Entry>(line);
				if (!entry) return;
				if (entry.type === "session") {
					session = String(entry.id);
					cwd = String(entry.cwd ?? "");
					turnEnds = (verdicts.get(session) ?? []).map((at) => ({ at, from: 0 }));
					return;
				}
				const message = entry.message;
				const logged = Date.parse(entry.timestamp ?? "");
				if (!message) return;
				for (const turn of turnEnds) if (logged <= turn.at && logged > turn.from) turn.from = logged;
				// A forked or handed-off session starts with a copy of entries already counted.
				const once = message.toolCallId ?? `${entry.id} ${entry.timestamp}`;
				if (message.role === "assistant") {
					for (const block of Array.isArray(message.content) ? (message.content as Block[]) : []) if (block.type === "toolCall" && block.id) asked.set(block.id, block);
				}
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

	const jobRun = ({ start, end, exit }: Job, { name, key }: Check): Run => ({ check: name, key, at: start, hours: (end - start) / HOUR, passed: exit === 0, failed: exit !== 0 });
	// Each heavy job ran inside the call that started it, unless that call went on without it (in the background).
	const inCall = new Map<Call, Job[]>();
	for (const job of jobs) {
		add("heavyQueue", job.queued, job.start);
		let best: Call | undefined;
		let score = -1;
		for (const call of calls) {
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
	const merged = (list: Span[]) => {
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
		union: sideBySide(source, both, (list) => merged(list).reduce((sum, [from, to]) => sum + to - from, 0) / HOUR),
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
					(["runs", "hours", "failures", "repeats", "caught"] as const).map((field) => [field, sideBySide(check === "gate" && field !== "hours" ? "stats" : "sessions", both, (count) => count[field])]),
				),
			]),
	);
	const perReviewer =
		starts.stats === undefined ? null : Object.fromEntries([...reviewers].map(([reviewer, both]) => [reviewer, sideBySide("stats", both, (count) => count)]));

	const notes: string[] = [];
	const named: Record<Source, string> = { sessions: "session logs", stats: "usage statistics", heavy: "heavy job log" };
	for (const source of Object.keys(named) as Source[]) {
		const start = starts[source];
		if (start === undefined) notes.push(`No ${named[source]}: the numbers from them are not available.`);
		else if (start > periods.previous[0])
			notes.push(`The ${named[source]} start ${new Date(start).toISOString().slice(0, 10)}: the week before has ${covers(source, "previous") ? "only part of its" : "no"} data from them.`);
	}

	if (argv.includes("--json")) console.log(JSON.stringify({ periods, time, checks: perCheck, reviewers: perReviewer, notes }, null, 2));
}

if (import.meta.main) main(process.argv.slice(2));
