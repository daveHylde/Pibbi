/**
 * The waiting line for slots (spec #437, ticket #440): who may try for a free one. It never gives a heavy or agent
 * slot: the caller takes it (dotfiles' `heavy` its flocks, `claim` an agent slot), so nothing here can let more run than
 * there are slots, or than the room takes.
 *
 * In order: a job that has waited 10 minutes, the longest first; herr-nilsson's and David's own; then by their spec's
 * place in the order (work-order.ts), a spec not found in it last; then first come, first served. When the order or
 * whom a waiter works for cannot be read, the whole line is first come, first served.
 *
 * Where the machine file has a room, a heavy job is next while its size fits beside the running ones and those before it
 * that start: several at once, and one behind a job that does not fit yet passes it (room.ts). `line wait` is one
 * process per waiting job, which says so five times a second until the job holds its slot; `line turn heavy` answers an
 * earlier `heavy`, whose job states no size and counts as M.
 *
 * A subagent or a heavy job of a spec is next only if its spec holds a spec slot or can take one (spec-slots.ts). A heavy
 * job that got its slot stays in the file as running until its process ends, so its spec keeps its slot. No waiter takes
 * a spec slot before a slot of its own line is free for it.
 *
 * The line is `${XDG_STATE_HOME:-~/.local/state}/slots/line.json`. Each repo's order is read from its forge into
 * `slots/order/`; the line reads one by a process of its own, at most every 6 minutes, so asking never waits for it.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { type Size, sizeCommand } from "./heavy-size.ts";
import { REPO_NAME } from "./lib/forge-address.ts";
import { locked } from "./lock.ts";
import { machine, startTime, storeDir } from "./slots.ts";
import { admit } from "./spec-slots.ts";
import { cost, isSize, LONG_WAIT, runningJobs, saves, used, walk } from "./room.ts";
import { inOrder, type Item, marksFile, orderWork, originRepo, readMarks, readWork } from "./work-order.ts";

export type LineKind = "heavy" | "agent";

export interface Ask {
	kind: LineKind;
	/** The waiting process, and an id when one process waits for several slots. */
	pid: number;
	id: string;
	/** Slots of this kind in use now. */
	held: number;
	/** Its own number of slots (HEAVY_SLOTS); the machine file's without one. */
	slots?: number;
	/** Seconds it had waited before it first asked. */
	waited?: number;
	/** Its working directory. */
	cwd?: string;
	/** A heavy job's size, its command and whether CI runs it: what `line wait` states. An earlier `heavy` states none. */
	size?: Size;
	command?: string;
	ci?: boolean;
	/** An agent asking is a subagent. Only kept on the waiter. */
	subagent?: boolean;
	/** A subagent with an agent slot lent to it: only its spec's spec slot is left to get. */
	lent?: boolean;
}

export interface Answer {
	/** It may take a free slot now. */
	next: boolean;
	/** The number of slots that counts for it. */
	slots: number;
	/** It has waited 10 minutes and its size does not fit: no other may take the room it needs. */
	save?: boolean;
	/** The waiters before it that can use a slot. */
	ahead: number;
}

/** David's own (herr-nilsson too), or a spec, or a ticket whose parent is; null: nobody could tell. */
export type Who = "own" | { repo: string | null; spec?: number; ticket?: number } | null;
export type Waiter = { kind: LineKind; pid: number; id: string; start: string; since: number; seen: number; slots?: number; who: Who; subagent?: boolean; running?: boolean; size?: Size; command?: string; repo?: string | null; ci?: boolean };
type Work = ReturnType<typeof readWork>;
type Env = NodeJS.ProcessEnv;

/** A waiter that asks asks every few seconds; a silent one (stopped, or gone on to run) is passed over. */
export const SILENT = 30_000;
/** A stored read younger than this is not read again: by the line, nor by `order --cached`. */
export const REFRESH = 360_000;
/**
 * An order older than this counts as unreadable. A read is retried only every REFRESH, so one that fails leaves the order
 * unreadable from minute 10 until a retry succeeds, and the line is first come, first served meanwhile.
 */
const TOO_OLD = 600_000;
const SPEC_OWNER = /^spec(\d+)(?:-[\w.-]+)?-owner$/;
const SLOTS = fileURLToPath(new URL("./slots.ts", import.meta.url));

const run = (command: string, args: string[], env: Env, cwd?: string) => spawnSync(command, args, { env, cwd, encoding: "utf8", timeout: 1000 });

function repoOf(cwd: string, env: Env): string | null {
	try {
		return originRepo(cwd, env);
	} catch {
		return null;
	}
}

/** The herdr agent name of this pane: "" when it has none; throws when herdr cannot tell. */
export function herdrName(env: Env): string {
	const herdr = run("herdr", ["agent", "list"], env);
	const agents = JSON.parse(herdr.stdout).result.agents as { pane_id: string; name?: string }[];
	return agents.find((a) => a.pane_id === env.HERDR_PANE_ID)?.name ?? "";
}

/** The agent in the herdr pane, else the branch of the working directory. */
export function whoFor(cwd: string, env: Env): Who {
	if (env.HERDR_PANE_ID) {
		try {
			const spec = SPEC_OWNER.exec(herdrName(env))?.[1];
			return spec ? { repo: repoOf(cwd, env), spec: Number(spec) } : "own";
		} catch {
			return null;
		}
	}
	const branch = run("git", ["symbolic-ref", "--short", "-q", "HEAD"], env, cwd).stdout?.trim() ?? "";
	const spec = /^spec\/(\d+)-/.exec(branch)?.[1];
	if (spec) return { repo: repoOf(cwd, env), spec: Number(spec) };
	const ticket = /^(\d+)-/.exec(branch)?.[1];
	return ticket ? { repo: repoOf(cwd, env), ticket: Number(ticket) } : "own";
}

const orderFile = (repo: string, env: Env) => join(storeDir(env), "order", `${repo.toLowerCase().replaceAll("/", "_")}.json`);

export function readJson<T>(file: string): T | undefined {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return undefined;
	}
}

/** True when nobody has begun a read of the repo within `age`. */
function due(file: string, age = REFRESH): boolean {
	try {
		return Date.now() - statSync(`${file}.try`).mtimeMs >= age;
	} catch {
		return true;
	}
}

/** Keeps the work just read of a repo, for the line, the count of unfinished specs and `order --cached`. */
export function remember(work: Work, env: Env = process.env, repo = work.repo): void {
	const file = orderFile(repo, env);
	mkdirSync(join(storeDir(env), "order"), { recursive: true, mode: 0o700 });
	writeFileSync(`${file}.${process.pid}.new`, JSON.stringify({ at: Date.now(), work }));
	renameSync(`${file}.${process.pid}.new`, file);
}

/** Reads the repo's work from its forge into the cache; does nothing while another does, or just did. */
export function refresh(repo: string, env: Env = process.env): void {
	const file = orderFile(repo, env);
	mkdirSync(join(storeDir(env), "order"), { recursive: true, mode: 0o700 });
	locked(
		`${file}.lock`,
		() => {
			if (!due(file)) return;
			writeFileSync(`${file}.try`, "");
			remember(readWork(repo), env, repo);
		},
		{ skip: true },
	);
}

/** The cached work of a repo, read again in the background when it is getting old; undefined when unreadable. */
export function workOf(repo: string, env: Env, now: number): Work | undefined {
	const cached = lastWork(repo, env, now);
	return cached && now - cached.at < TOO_OLD ? cached.work : undefined;
}

/** When this process last started a read, per cache file: the child's `.try` comes only once it runs. */
const started = new Map<string, number>();

/** The repo's work as last read, of any age; undefined when none is stored or it cannot be read. */
export const storedWork = (repo: string, env: Env = process.env) => readJson<{ at: number; work: Work }>(orderFile(repo, env));

/** The repo's work as last read, of any age; one missing or `age` old is read again in the background. */
export function lastWork(repo: string, env: Env, now: number, age = REFRESH): { at: number; work: Work } | undefined {
	const file = orderFile(repo, env);
	const cached = storedWork(repo, env);
	if ((!cached || now - cached.at >= age) && Date.now() - (started.get(file) ?? 0) >= age && due(file, age)) {
		started.set(file, Date.now());
		spawn(process.execPath, ["--experimental-strip-types", SLOTS, "line", "refresh", "--repo", repo], { env, detached: true, stdio: "ignore" }).unref();
	}
	return cached;
}

/** What ranks a waiter beside its wait: David's own, its spec's place, or "none" when the order has no such spec. */
type Standing = "own" | "none" | Item;

/** The repo's work in order. Holds and the pause stop starting, not the jobs of what runs: what waits keeps its place. */
export function itemsOf(read: Work, env: Env, now: number): Item[] {
	const { order, waiting } = orderWork({ ...read, marks: readMarks(marksFile(env)), holds: [], pause: null, locks: [], now: new Date(now) });
	return [...order, ...waiting];
}

/** Each waiter's standing; undefined when one cannot be told, and the line is first come, first served. */
function standings(line: Waiter[], env: Env, now: number): Standing[] | undefined {
	const works = new Map<string, Work | undefined>();
	const work = (repo: string) => {
		if (!works.has(repo)) works.set(repo, workOf(repo, env, now));
		return works.get(repo);
	};
	const items = new Map<string, Item[]>();
	const itemsIn = (repo: string, read: Work) => {
		if (!items.has(repo)) items.set(repo, itemsOf(read, env, now));
		return items.get(repo)!;
	};
	const standing = (who: Who): Standing | undefined => {
		if (who === null || who === "own") return who ?? undefined;
		if (!who.repo) return undefined;
		let { repo, spec } = who;
		if (who.ticket !== undefined) {
			const read = work(repo);
			if (!read) return undefined;
			const parent = read.issues.find((i) => i.number === who.ticket)?.parent;
			if (!parent) return "own";
			({ repo, number: spec } = parent);
		}
		const read = work(repo);
		return read && (itemsIn(repo, read).find((i) => i.number === spec) ?? "none");
	};
	// Every waiter is asked about, so that every order that is missing or old gets read.
	const all = line.map((w) => standing(w.who));
	return all.includes(undefined) ? undefined : (all as Standing[]);
}

/** The line in the order it gets slots. */
function rank(line: Waiter[], env: Env, now: number): Waiter[] {
	let known: Standing[] | undefined;
	try {
		known = standings(line, env, now);
	} catch {
		known = undefined; // a marks file that cannot be read
	}
	const place = line.map((waiter, at) => {
		const standing = known?.[at];
		const long = known && now - waiter.since >= LONG_WAIT;
		const tier = !known || long ? 0 : standing === "own" ? 1 : standing === "none" ? 3 : 2;
		return { waiter, tier, item: tier === 2 ? (standing as Item) : null };
	});
	place.sort((a, b) => a.tier - b.tier || (a.item && b.item ? inOrder(a.item, b.item) : 0) || a.waiter.since - b.waiter.since || a.waiter.pid - b.waiter.pid);
	return place.map((p) => p.waiter);
}

const lineFile = (env: Env) => join(storeDir(env), "line.json");

/** The line as it is stored, the dead perhaps still in it. */
export const readLine = (env: Env) => readJson<Waiter[]>(lineFile(env)) ?? [];

/** Changes the line with no other process in between, without the dead. */
function change(env: Env, edit: (line: Waiter[]) => Waiter[]): Waiter[] {
	mkdirSync(storeDir(env), { recursive: true, mode: 0o700 });
	return locked(join(storeDir(env), "line.lock"), () => {
		const line = edit((readJson<Waiter[]>(lineFile(env)) ?? []).filter((w) => startTime(w.pid) === w.start));
		writeFileSync(`${lineFile(env)}.new`, JSON.stringify(line));
		renameSync(`${lineFile(env)}.new`, lineFile(env));
		return line;
	});
}

const is = (waiter: Waiter, kind: LineKind, pid: number, id: string) => waiter.kind === kind && waiter.pid === pid && waiter.id === id;

/** Puts the asker in line, or keeps it there, and says whether it is next. It stays in line until `leave` or it ends. */
export function ask(question: Ask, env: Env = process.env, at: Date = new Date()): Answer {
	const { kind, pid, id, held } = question;
	const now = at.getTime();
	const start = startTime(pid);
	if (!start) throw new Error(`no running process ${pid}`);
	const before = readJson<Waiter[]>(lineFile(env))?.find((w) => is(w, kind, pid, id) && w.start === start);
	const who = before?.who ?? whoFor(question.cwd ?? process.cwd(), env);
	const { size, command, ci } = question;
	const repo = size ? (before ? before.repo : repoOf(question.cwd ?? process.cwd(), env)) : undefined;
	const me: Waiter = { kind, pid, id, start, since: before?.since ?? now - (question.waited ?? 0) * 1000, seen: now, slots: question.slots, who, subagent: question.subagent, size, command, repo, ci };
	const line = change(env, (all) => [...all.filter((w) => !is(w, kind, pid, id)), me]);

	const config = machine(env);
	const total = config[kind];
	const slots = question.slots ?? total;
	const room = kind === "heavy" ? config.room : undefined;
	const jobs = room ? runningJobs(env) : [];
	const holding = new Set(jobs.map((job) => job.pid)); // took its slot, and its line entry not yet marked
	const ranked = rank(line.filter((w) => w.kind === kind && !w.running && now - w.seen < SILENT && (w.pid === pid || !holding.has(w.pid))), env, now);
	// On a full machine the agent line is counted as with one slot less, so that a waiter still hears its place.
	const counted = kind === "agent" ? Math.min(held, total - 1) : held;
	const usable = (w: Waiter) => !!room || (w.slots ?? total) > counted;
	const free = question.lent ? Number.POSITIVE_INFINITY : slots - held;
	// An earlier `heavy` states no size, and takes a slot only while fewer are held than the number.
	const earlier = !!room && !question.size;
	let save = false as boolean;
	// Another user's waiter that saves (one of this line is walk's own to see). Of two, the one that began to wait first
	// keeps its save: by their records, as `heavy` compares them.
	const saving = room ? saves(env) : [];
	const mine = saving.find((s) => s.pid === pid)?.since ?? Math.floor(me.since / 1000) * 1000;
	const elsewhere = saving.some((s) => !line.some((w) => w.pid === s.pid) && (s.since - mine || s.pid - pid) < 0);
	const pick = (open: Waiter[], ahead: number) => {
		if (!room) return ahead < free;
		const turn = walk(open, me, used(jobs), room, now, elsewhere);
		save = turn === "save";
		return turn === "go" && !(earlier && held >= slots);
	};
	let answer: { next: boolean; ahead: number };
	try {
		answer = admit(ranked, me, usable, pick, env, now, question.lent);
	} catch (error) {
		console.error(`slots: spec slots not checked: ${(error as Error).message}`); // what cannot be read stops no work
		const open = ranked.filter(usable);
		const ahead = ranked.slice(0, ranked.indexOf(me)).filter(usable).length;
		answer = { next: pick(open, ahead), ahead };
	}
	// Never "0 ahead" to an earlier `heavy` that waits: as head of the line it would keep the gate the others need.
	return { slots, ...answer, ...(earlier && !answer.next && { ahead: Math.max(1, answer.ahead) }), ...(save && { save }) };
}

/**
 * `line wait`: says `go <slots>`, `wait <slots> <ahead>` or `save <slots> <ahead>` five times a second, each with a room
 * followed by `<cores> <memoryGb>` of the job, of the room and of its part for S (`heavy` checks them again under its
 * gate), until the job of `pid` holds a slot, when it marks it running, or the process ends. The line is asked when a job ended, came or started,
 * and once a second.
 */
export async function waitForTurn(question: Omit<Ask, "kind" | "held">, env: Env = process.env): Promise<void> {
	const { pid, id } = question;
	const start = startTime(pid);
	let answer: Answer | undefined;
	let before = "";
	let asked = 0;
	process.stdout.on("error", () => {}); // `heavy` closes the pipe once it has its slot
	while (start && startTime(pid) === start) {
		const jobs = runningJobs(env);
		if (jobs.some((job) => job.pid === pid)) return leave("heavy", { pid, id }, env);
		const state = JSON.stringify([jobs.map((job) => [job.slot, job.pid]), readLine(env).filter((w) => w.kind === "heavy" && !w.running && startTime(w.pid) === w.start).map((w) => w.pid)]);
		if (!answer || state !== before || Date.now() - asked >= 1000) {
			answer = ask({ kind: "heavy", ...question, held: jobs.length }, env);
			[before, asked] = [state, Date.now()];
		}
		const { room } = machine(env);
		const takes = room && cost(question.size!, room);
		const limits = room && takes ? ` ${takes.cores} ${takes.memoryGb} ${room.cores} ${room.memoryGb} ${room.small.cores} ${room.small.memoryGb}` : "";
		process.stdout.write(`${answer.next ? `go ${answer.slots}` : `${answer.save ? "save" : "wait"} ${answer.slots} ${answer.ahead}`}${limits}\n`);
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
}

/**
 * `line fits`: whether a heavy job of the size, last in line, would start now. It asks without joining the line.
 * Without a room: while fewer jobs run than the machine's number and nobody waits. Spec slots are not asked.
 */
export function fits(size: Size, env: Env = process.env, at: Date = new Date()): boolean {
	const now = at.getTime();
	const { heavy, room } = machine(env);
	const jobs = runningJobs(env);
	const holding = new Set(jobs.map((job) => job.pid));
	const waiting = readLine(env).filter((w) => w.kind === "heavy" && !w.running && now - w.seen < SILENT && !holding.has(w.pid) && startTime(w.pid) === w.start);
	if (!room) return jobs.length < heavy && waiting.length === 0;
	const me: Waiter = { kind: "heavy", pid: process.pid, id: "fits", start: "", since: now, seen: now, who: null, size };
	// Another user's waiter that saves; one of this line is walk's own to see.
	const elsewhere = saves(env).some((s) => !waiting.some((w) => w.pid === s.pid));
	return walk([...rank(waiting, env, now), me], me, used(jobs), room, now, elsewhere) === "go";
}

/** Out of line. `heavy` leaves with its slot in hand, so its job is kept, as running, until its process ends. */
export function leave(kind: LineKind, holder: { pid: number; id: string }, env: Env = process.env): void {
	change(env, (line) => line.flatMap((w) => (!is(w, kind, holder.pid, holder.id) ? [w] : kind === "heavy" ? [{ ...w, running: true }] : [])));
}

const USAGE = "usage: slots.ts line turn <heavy|agent> --pid <n> --id <s> --held <n> [--slots <n>] [--waited <seconds>] | line wait heavy --pid <n> --id <s> --size <S|M|L|XL|XXL> [--waited <seconds>] [--command <text>] [--ci 1] | line leave <heavy|agent> --pid <n> --id <s> | line fits heavy --size <S|M|L|XL|XXL> | line refresh --repo <owner/name> | line size … (heavy-size.ts)";

/** `slots.ts line …`; its exit code. */
export function lineCommand(args: string[]): number {
	const [command, ...rest] = args;
	if (command === "size") return sizeCommand(rest);
	const kind = command === "refresh" ? undefined : rest.shift();
	const given = new Map<string, string>();
	while (rest.length) given.set(rest.shift()!, rest.shift() ?? "");
	const number = (flag: string) => (given.has(flag) ? Number(given.get(flag) || Number.NaN) : undefined);
	const [pid, held, slots, waited] = ["--pid", "--held", "--slots", "--waited"].map(number);
	const id = given.get("--id");
	const repo = given.get("--repo") ?? "";
	const whole = [held, slots, waited].every((n) => n === undefined || (Number.isInteger(n) && n >= 0));
	const size = given.get("--size");
	if (command === "refresh" && REPO_NAME.test(repo)) refresh(repo);
	else if (kind === "heavy" && command === "fits" && isSize(size)) console.log(fits(size) ? "yes" : "no");
	else if (kind === "heavy" && pid! > 0 && id && whole && command === "wait" && isSize(size)) {
		void waitForTurn({ pid: pid!, id, size, waited, command: given.get("--command"), ci: given.has("--ci") });
	}
	else if ((kind === "heavy" || kind === "agent") && pid! > 0 && id && whole && command === "leave") leave(kind, { pid: pid!, id });
	else if ((kind === "heavy" || kind === "agent") && pid! > 0 && id && whole && command === "turn" && held !== undefined) {
		const answer = ask({ kind, pid: pid!, id, held, slots, waited });
		console.log(answer.next ? `next ${answer.slots}` : `wait ${answer.slots} ${answer.ahead}`);
	} else {
		console.error(USAGE);
		return 2;
	}
	return 0;
}
