/**
 * The waiting line for heavy slots: who may try for a free one. It never gives a slot: the caller takes it (dotfiles'
 * `heavy` its flocks), so nothing here can let more run than there are slots, or than the room takes.
 *
 * Jobs are in arrival order, except that a job that has waited 10 minutes goes first, the longest first. Where the
 * machine file has a room, a job is next while its size fits beside the running ones and those before it that start:
 * several at once, and one behind a job that does not fit yet passes it (room.ts). A job that has waited 10 minutes and
 * does not fit saves room. `line turn heavy` answers an earlier `heavy`, whose job states no size and counts as M.
 *
 * `line wait` is one process per waiting job. It polls once a second, writes when its answer changes, and writes the
 * same answer every 30 seconds so `heavy` can still tell a live waiter from a silent or dead one.
 *
 * A heavy job that got its slot stays in the file as running until its process ends. The line is shared by all users of
 * the slot locks, in `sizes/line.json` beside them, so every `status` sees every waiter. A user who cannot write there
 * keeps the line in `${XDG_STATE_HOME:-~/.local/state}/slots/line.json`, where an earlier version of this file kept it:
 * both are read, and each process writes only its own entry and those already in the file it writes, so a waiter of
 * either version is neither passed over as silent nor counted twice.
 */
import { randomUUID } from "node:crypto";
import { accessSync, chmodSync, constants, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Size, sizeCommand } from "./heavy-size.ts";
import { locked } from "./lock.ts";
import { machine, startTime, storeDir } from "./slots.ts";
import { cost, heavyDir, isSize, LONG_WAIT, runningJobs, saves, used, walk } from "./room.ts";
import { originRepo } from "./work-order.ts";

export type LineKind = "heavy";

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

export type Waiter = { kind: LineKind; pid: number; id: string; start: string; since: number; seen: number; slots?: number; running?: boolean; size?: Size; command?: string; repo?: string | null; ci?: boolean };
type Env = NodeJS.ProcessEnv;

/** A waiter that asks asks every few seconds; a silent one (stopped, or gone on to run) is passed over. */
export const SILENT = 30_000;
function repoOf(cwd: string, env: Env): string | null {
	try {
		return originRepo(cwd, env);
	} catch {
		return null;
	}
}

/** The line in arrival order, with the longest wait of 10 minutes or more first. */
function rank(line: Waiter[], now: number): Waiter[] {
	return line
		.map((waiter) => ({ waiter, long: now - waiter.since >= LONG_WAIT }))
		.sort((a, b) => Number(b.long) - Number(a.long) || a.waiter.since - b.waiter.since || a.waiter.pid - b.waiter.pid)
		.map((place) => place.waiter);
}

const legacyLineFile = (env: Env) => join(storeDir(env), "line.json");
const sharedLineDir = (env: Env) => join(heavyDir(env), "sizes");
const lineFile = (env: Env) => join(sharedLineDir(env), "line.json");
const sameEntry = (a: Waiter, b: Waiter) => a.kind === b.kind && a.pid === b.pid && a.id === b.id && a.start === b.start;

/** A line file's entries. Other users write the shared one: what is no file or no entry counts for nothing. */
function entries(file: string): Waiter[] {
	try {
		if (!statSync(file).isFile()) return []; // reading a pipe put there would block
		const read: unknown = JSON.parse(readFileSync(file, "utf8"));
		return (Array.isArray(read) ? (read as Waiter[]) : []).filter(
			(w) => w && Number.isInteger(w.pid) && Number.isFinite(w.since) && Number.isFinite(w.seen) && (w.size === undefined || isSize(w.size)),
		);
	} catch {
		return [];
	}
}

/** The shared line and this user's own file, one entry per waiter: the one that asked last. */
export function readLine(env: Env): Waiter[] {
	const line = entries(lineFile(env));
	for (const waiter of entries(legacyLineFile(env))) {
		const at = line.findIndex((other) => sameEntry(waiter, other));
		if (at < 0) line.push(waiter);
		else if (waiter.seen > line[at]!.seen) line[at] = waiter;
	}
	return line;
}

function sharedWritable(env: Env): boolean {
	try {
		const dir = sharedLineDir(env);
		mkdirSync(dir, { recursive: true, mode: 0o2770 });
		accessSync(dir, constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** Replaces the file in one step, with a mode no umask narrows. */
function writeLine(file: string, line: Waiter[], mode: number): void {
	const temporary = `${file}.${randomUUID()}.new`;
	try {
		writeFileSync(temporary, JSON.stringify(line), { flag: "wx" }); // never through a link another has put there
		chmodSync(temporary, mode);
		renameSync(temporary, file);
	} finally {
		rmSync(temporary, { force: true });
	}
}

/** Changes the line with no other process in between, without the dead. `mine` is the asker's entry. */
function change(env: Env, mine: (waiter: Waiter) => boolean, edit: (line: Waiter[]) => Waiter[]): Waiter[] {
	const shared = sharedWritable(env);
	const dir = shared ? sharedLineDir(env) : storeDir(env);
	const file = shared ? lineFile(env) : legacyLineFile(env);
	if (!shared) mkdirSync(dir, { recursive: true, mode: 0o700 });
	const lock = join(dir, "line.lock");
	return locked(lock, () => {
		if (statSync(lock).uid === process.getuid!()) chmodSync(lock, shared ? 0o660 : 0o600); // others must open it
		const stored = entries(file);
		const line = edit(readLine(env).filter((w) => startTime(w.pid) === w.start));
		writeLine(file, line.filter((w) => mine(w) || stored.some((other) => sameEntry(w, other))), shared ? 0o640 : 0o600);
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
	const before = readLine(env).find((w) => is(w, kind, pid, id) && w.start === start);
	const { size, command, ci } = question;
	const repo = size ? (before ? before.repo : repoOf(question.cwd ?? process.cwd(), env)) : undefined;
	const me: Waiter = { kind, pid, id, start, since: before?.since ?? now - (question.waited ?? 0) * 1000, seen: now, slots: question.slots, size, command, repo, ci };
	const mine = (w: Waiter) => is(w, kind, pid, id);
	const line = change(env, mine, (all) => [...all.filter((w) => !mine(w)), me]);

	const config = machine(env);
	const total = config[kind];
	const slots = question.slots ?? total;
	const room = kind === "heavy" ? config.room : undefined;
	const jobs = room ? runningJobs(env) : [];
	const holding = new Set(jobs.map((job) => job.pid)); // took its slot, and its line entry not yet marked
	const ranked = rank(line.filter((w) => w.kind === kind && !w.running && now - w.seen < SILENT && (w.pid === pid || !holding.has(w.pid))), now);
	const usable = (w: Waiter) => !!room || (w.slots ?? total) > held;
	const free = slots - held;
	// An earlier `heavy` states no size, and takes a slot only while fewer are held than the number.
	const earlier = !!room && !question.size;
	let save = false as boolean;
	// Another user's waiter that saves (one of this line is walk's own to see). Of two, the one that began to wait first
	// keeps its save: by their records, as `heavy` compares them.
	const saving = room ? saves(env) : [];
	const since = saving.find((s) => s.pid === pid)?.since ?? Math.floor(me.since / 1000) * 1000;
	const elsewhere = saving.some((s) => !ranked.some((w) => w.pid === s.pid) && (s.since - since || s.pid - pid) < 0);
	const pick = (open: Waiter[], ahead: number) => {
		if (!room) return ahead < free;
		const turn = walk(open, me, used(jobs), room, now, elsewhere);
		save = turn === "save";
		return turn === "go" && !(earlier && held >= slots);
	};
	const open = ranked.filter(usable);
	const ahead = ranked.slice(0, ranked.indexOf(me)).filter(usable).length;
	const answer = { next: pick(open, ahead), ahead };
	// Never "0 ahead" to an earlier `heavy` that waits: as head of the line it would keep the gate the others need.
	return { slots, ...answer, ...(earlier && !answer.next && { ahead: Math.max(1, answer.ahead) }), ...(save && { save }) };
}

/**
 * `line wait`: says `go <slots>`, `wait <slots> <ahead>` or `save <slots> <ahead>`, each with a room
 * followed by `<cores> <memoryGb>` of the job, of the room and of its part for S (`heavy` checks them again under its
 * gate), until the job of `pid` holds a slot, when it marks it running, or the process ends. It asks once a second,
 * writes changed answers at once, and repeats an unchanged answer every 30 seconds as a keepalive.
 */
export async function waitForTurn(question: Omit<Ask, "kind" | "held">, env: Env = process.env): Promise<void> {
	const { pid, id } = question;
	const start = startTime(pid);
	let said = "";
	let lastSaid = 0;
	process.stdout.on("error", () => {}); // `heavy` closes the pipe once it has its slot
	while (start && startTime(pid) === start) {
		const jobs = runningJobs(env);
		if (jobs.some((job) => job.pid === pid)) return leave("heavy", { pid, id }, env);
		const answer = ask({ kind: "heavy", ...question, held: jobs.length }, env);
		const { room } = machine(env);
		const takes = room && cost(question.size!, room);
		const limits = room && takes ? ` ${takes.cores} ${takes.memoryGb} ${room.cores} ${room.memoryGb} ${room.small.cores} ${room.small.memoryGb}` : "";
		const text = `${answer.next ? `go ${answer.slots}` : `${answer.save ? "save" : "wait"} ${answer.slots} ${answer.ahead}`}${limits}`;
		const now = Date.now();
		if (text !== said || now - lastSaid >= 30_000) {
			process.stdout.write(`${text}\n`);
			said = text;
			lastSaid = now;
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
}

/**
 * `line fits`: whether a heavy job of the size, last in line, would start now. It asks without joining the line.
 * Without a room: while fewer jobs run than the machine's number and nobody waits.
 */
export function fits(size: Size, env: Env = process.env, at: Date = new Date()): boolean {
	const now = at.getTime();
	const { heavy, room } = machine(env);
	const jobs = runningJobs(env);
	const holding = new Set(jobs.map((job) => job.pid));
	const waiting = readLine(env).filter((w) => w.kind === "heavy" && !w.running && now - w.seen < SILENT && !holding.has(w.pid) && startTime(w.pid) === w.start);
	if (!room) return jobs.length < heavy && waiting.length === 0;
	const me: Waiter = { kind: "heavy", pid: process.pid, id: "fits", start: "", since: now, seen: now, size };
	// Another user's waiter that saves; one of this line is walk's own to see.
	const elsewhere = saves(env).some((s) => !waiting.some((w) => w.pid === s.pid));
	return walk([...rank(waiting, now), me], me, used(jobs), room, now, elsewhere) === "go";
}

/** Out of line. `heavy` leaves with its slot in hand, so its job is kept, as running, until its process ends. */
export function leave(kind: LineKind, holder: { pid: number; id: string }, env: Env = process.env): void {
	const mine = (w: Waiter) => is(w, kind, holder.pid, holder.id);
	change(env, mine, (line) => line.flatMap((w) => (!mine(w) ? [w] : kind === "heavy" ? [{ ...w, running: true }] : [])));
}

const USAGE = "usage: slots.ts line turn heavy --pid <n> --id <s> --held <n> [--slots <n>] [--waited <seconds>] | line wait heavy --pid <n> --id <s> --size <S|M|L|XL|XXL> [--waited <seconds>] [--command <text>] [--ci 1] | line leave heavy --pid <n> --id <s> | line fits heavy --size <S|M|L|XL|XXL> | line size … (heavy-size.ts)";

/** `slots.ts line …`; its exit code. */
export function lineCommand(args: string[]): number {
	const [command, ...rest] = args;
	if (command === "size") return sizeCommand(rest);
	const kind = rest.shift();
	const given = new Map<string, string>();
	while (rest.length) given.set(rest.shift()!, rest.shift() ?? "");
	const number = (flag: string) => (given.has(flag) ? Number(given.get(flag) || Number.NaN) : undefined);
	const [pid, held, slots, waited] = ["--pid", "--held", "--slots", "--waited"].map(number);
	const id = given.get("--id");
	const whole = [held, slots, waited].every((n) => n === undefined || (Number.isInteger(n) && n >= 0));
	const size = given.get("--size");
	if (kind === "heavy" && command === "fits" && isSize(size)) console.log(fits(size) ? "yes" : "no");
	else if (kind === "heavy" && pid! > 0 && id && whole && command === "wait" && isSize(size)) {
		void waitForTurn({ pid: pid!, id, size, waited, command: given.get("--command"), ci: given.has("--ci") });
	}
	else if (kind === "heavy" && pid! > 0 && id && whole && command === "leave") leave(kind, { pid: pid!, id });
	else if (kind === "heavy" && pid! > 0 && id && whole && command === "turn" && held !== undefined) {
		const answer = ask({ kind, pid: pid!, id, held, slots, waited });
		console.log(answer.next ? `next ${answer.slots}` : `wait ${answer.slots} ${answer.ahead}`);
	} else {
		console.error(USAGE);
		return 2;
	}
	return 0;
}
