#!/usr/bin/env -S node --experimental-strip-types
/**
 * The slot command: what this machine may run at once (GLOSSARY.md). Only free slots decide; CPU, memory and AI usage
 * are never read (docs/adr/0001-slots-decide-not-machine-load.md). Extensions import the exported functions.
 *
 *   slots.ts status [--json]                      used and total spec and agent slots, the taken and total cores and
 *                                                 memory of heavy jobs and the part for S (without a room, the heavy
 *                                                 slots), and the limit on unfinished specs, with its count when known
 *   slots.ts claim agent --pid <n> --id <s>       take a slot for the holder; exits 3 at once when none is free
 *   slots.ts release agent --pid <n> --id <s>     give it back
 *   slots.ts claim|release spec --spec <n> …      a spec's spec slot: spec-slots.ts
 *   slots.ts agent take --pid <n> --id <s> [--typed] [--main] [--lent]   one try for a working agent's slot, in line:
 *                                                 prints `taken`, `reserved` or `wait <ahead>`; with --lent the agent
 *                                                 slot is lent to it and only its spec's spec slot is taken
 *                                                 (extensions/agent-slots.ts)
 *   slots.ts agent done --pid <n> --id <s>        the agent no longer works or waits: its slot and place in line go
 *   slots.ts line …                               who is next for a free slot: slot-line.ts
 *   slots.ts line fits heavy --size <s>           whether a job last in line would start now: yes or no
 *   slots.ts line size …                          the size of a heavy job, from its earlier runs: heavy-size.ts
 *   slots.ts rewrite -- <command>                 the command with `heavy` in front of its tests and builds: heavy-rewrite.ts
 *   slots.ts order|next|unnext|pause …            the order of a repo's work, its next marks and its pause: work-order.ts
 *   slots.ts take <ticket>                        take the named locks its spec needs: all or none, exit 3 to wait
 *   slots.ts tickets <spec> [--json]              per open ticket: can start, or what it waits for
 *   slots.ts locks [--json] | unlock <lock>       the named locks held, and release one by hand: named-locks.ts
 *
 * An agent slot's holder is a living process and an id, so one process can hold a slot for each of its agents. The slot
 * is free when the holder releases it or its process ends, however it ends. Claiming a slot the holder has takes no second one.
 *
 * Two agents never wait: one whose turn the user typed (`--typed`) takes a slot even when none is free, counted as used,
 * so the others wait; and the main session (`--main`) of a herdr agent named herr-nilsson or herr-nilsson-<repo> has a
 * reserved slot of its own, outside the machine's number.
 * The store, shared by every repo, is `${XDG_STATE_HOME:-~/.local/state}/slots/`; every change happens under its flock.
 *
 * Heavy jobs are not started here: they hold the flocks dotfiles' `heavy` script takes, on `slot.<n>` in /run/heavy, or
 * `${XDG_RUNTIME_DIR:-/run/user/<uid>}/heavy` without it (SLOTS_HEAVY_DIR names another folder). `status` gives the
 * room they take (room.ts), or without a room counts them, and with `--json` each running or waiting job too.
 *
 * The numbers come from the machine file, `${XDG_CONFIG_HOME:-~/.config}/slots/<hostname>.json`, or the file
 * SLOTS_MACHINE_FILE names: {"spec": 10, "agent": 16, "heavy": 4, "unfinishedSpecs": 20,
 * "room": {"cores": 16, "memoryGb": 32, "small": {"cores": 4, "memoryGb": 4}}, "away": "laptop"}. No file: DEFAULTS.
 * Without `room`, and for an earlier `heavy`, `heavy` is the number of heavy jobs at once. `away` is the ssh host listed
 * heavy jobs may run on (heavy-away.ts); without it none moves.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { locked } from "./lock.ts";
import { main as namedLocks } from "./named-locks.ts";
import type { Size } from "./heavy-size.ts";
import { cost, isRoom, type Job, type Room, runningJobs, used } from "./room.ts";
import { ask, herdrName, leave, lineCommand, readLine, SILENT, type Who, whoFor } from "./slot-line.ts";
import { specCommand, specSlotsUsed, unfinishedSpecs } from "./spec-slots.ts";
import { originRepo, main as workOrder } from "./work-order.ts";
import { rewrite } from "./heavy-rewrite.ts";

export { heldLocks, takeLocks, ticketStates, unlock } from "./named-locks.ts";

export * from "./slot-line.ts";
export { claimSpec, releaseSpec, specSlotsUsed, unfinishedSpecs } from "./spec-slots.ts";

export interface Machine {
	spec: number;
	agent: number;
	heavy: number;
	unfinishedSpecs: number;
	/** What heavy jobs may take; without it they are counted by `heavy`. */
	room?: Room;
	/** The ssh host listed heavy jobs may run on when this machine has no room (heavy-away.ts). */
	away?: string;
}

export interface Status {
	spec: { used: number; total: number };
	agent: { used: number; total: number };
	heavy: { used: number; total: number };
	unfinishedSpecs: { used?: number; limit: number };
	room: Record<"cores" | "memoryGb", { used: number; total: number | null; small: number | null }>;
	jobs: ({ state: "running" | "waiting" } & Omit<Job, "size"> & { size: Size })[];
}

/** The slots a process holds; a spec slot belongs to its spec (spec-slots.ts). */
export type Kind = "agent";

export interface Holder {
	pid: number;
	id: string;
}

/** A taken slot. `start` is the process's start time, so another process that later gets the PID holds nothing. */
type Slot = Holder & { kind: Kind; start: string; who?: Who; subagent?: boolean };

type Env = NodeJS.ProcessEnv;

/** The laptop's numbers. */
const DEFAULTS: Machine = { spec: 5, agent: 12, heavy: 2, unfinishedSpecs: 10 };
const FULL = 3;
const RESERVED = /^herr-nilsson(-[\w.-]+)?$/;
const USAGE =
	"usage: slots.ts status [--json] | claim|release agent --pid <n> --id <s> | agent take|done --pid <n> --id <s> [--typed] [--main] [--lent] | claim|release spec --spec <n> | order [--json] [--cached] | next|unnext <issue> | pause | take <ticket> | tickets <spec> [--json] | locks [--json] | unlock <lock>, order to take with [--repo <owner/name>] | rewrite -- <command>";

export function machine(env: Env = process.env): Machine {
	const file = env.SLOTS_MACHINE_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "slots", `${hostname()}.json`);
	try {
		const read = JSON.parse(readFileSync(file, "utf8"));
		for (const key of Object.keys(DEFAULTS))
			if (!Number.isInteger(read?.[key]) || read[key] < 0) throw new Error(`"${key}" must be a whole number of 0 or more`);
		if (read.room !== undefined && !isRoom(read.room)) {
			console.error(`slots: ${file}: "room" needs whole cores and memoryGb, also in "small"; counting heavy jobs instead`);
			delete read.room;
		}
		if (read.away !== undefined && !(typeof read.away === "string" && /^[^-\s]\S*$/.test(read.away))) {
			console.error(`slots: ${file}: "away" needs an ssh host; no job moves`);
			delete read.away;
		}
		return read;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			const { spec, agent, heavy, unfinishedSpecs } = DEFAULTS;
			console.error(`slots: ${file}: ${(error as Error).message}; using ${spec} spec, ${agent} agent, ${heavy} heavy, ${unfinishedSpecs} unfinished specs`);
		}
		return DEFAULTS;
	}
}

/** The start time of a running process (/proc/<pid>/stat, field 22); undefined once it has ended, collected or not. */
export function startTime(pid: number): string | undefined {
	let stat: string;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	} catch {
		return undefined;
	}
	const [state, ...fields] = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // the name before ")" may hold spaces
	return state === "Z" || state === "X" ? undefined : fields[18];
}

export const storeDir = (env: Env) => join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "slots");

/** The running heavy jobs, then this user's waiting ones. */
function heavyJobs(running: Job[], env: Env, at: Date, room?: Room): Status["jobs"] {
	const pids = new Set(running.map((job) => job.pid));
	const waiting = readLine(env).filter((w) => w.kind === "heavy" && !w.running && at.getTime() - w.seen < SILENT && !pids.has(w.pid) && startTime(w.pid) === w.start).sort((a, b) => a.since - b.since);
	return [
		...running.map((job) => ({ state: "running" as const, size: job.size, cores: job.cores, memoryGb: job.memoryGb, command: job.command, repo: job.repo, pid: job.pid, ci: job.ci })),
		...waiting.map((w) => {
			const size = w.size ?? "M";
			return { state: "waiting" as const, size, ...cost(size, room), command: w.command ?? null, repo: w.repo ?? null, pid: w.pid, ci: w.ci ?? null };
		}),
	];
}

/** The slots whose holder still runs. */
export function taken(env: Env): Slot[] {
	let text: string;
	try {
		text = readFileSync(join(storeDir(env), "slots.json"), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	return (JSON.parse(text) as Slot[]).filter((slot) => startTime(slot.pid) === slot.start);
}

/** Changes the store with no other process in between. */
function change<T>(env: Env, edit: (slots: Slot[]) => { slots: Slot[]; result: T }): T {
	const dir = storeDir(env);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return locked(join(dir, "lock"), () => {
		const { slots, result } = edit(taken(env));
		const file = join(dir, "slots.json");
		writeFileSync(`${file}.new`, JSON.stringify(slots));
		renameSync(`${file}.new`, file); // a reader never sees half a file
		return result;
	});
}

const same = (slot: Slot, kind: Kind, holder: Holder) => slot.kind === kind && slot.pid === holder.pid && slot.id === holder.id;

/**
 * Takes an agent slot for the holder; false when none is free. With `over` it takes one all the same. It records whom the
 * agent works for.
 */
export function claim(kind: Kind, holder: Holder, env: Env = process.env, { over = false, subagent = false } = {}): boolean {
	const start = startTime(holder.pid);
	if (!start) throw new Error(`no running process ${holder.pid}`);
	const total = machine(env)[kind];
	// Asked outside the lock: it runs herdr or git.
	const record = { who: whoFor(process.cwd(), env), subagent };
	return change(env, (slots) => {
		if (slots.some((slot) => same(slot, kind, holder))) return { slots, result: true };
		if (!over && slots.filter((slot) => slot.kind === kind).length >= total) return { slots, result: false };
		return { slots: [...slots, { kind, pid: holder.pid, id: holder.id, start, ...record }], result: true };
	});
}

export function release(kind: Kind, holder: Holder, env: Env = process.env, at = new Date()): void {
	try {
		specSlotsUsed(env, at); // while the slot still says whom it worked for: its spec's 2 minutes count from now
	} catch (error) {
		console.error(`slots: spec slots not renewed: ${(error as Error).message}`);
	}
	change(env, (slots) => ({ slots: slots.filter((slot) => !same(slot, kind, holder)), result: undefined }));
}

export type Turn = { state: "taken" | "reserved" } | { state: "wait"; ahead: number };

export interface TurnOptions {
	/** The user typed this turn: it never waits. */
	typed?: boolean;
	/** A session with a user interface, so not a subagent. */
	main?: boolean;
	/** A subagent taking over its parent's agent slot: it takes none, but needs its spec's spec slot as any subagent. */
	lent?: boolean;
}

/** Whether this pane's herdr agent has a reserved slot; false when herdr cannot tell. */
function reserved(env: Env): boolean {
	if (!env.HERDR_PANE_ID) return false;
	try {
		return RESERVED.test(herdrName(env));
	} catch {
		return false;
	}
}

/**
 * One try for a working agent's slot. "wait" leaves the holder in line: it tries again every few seconds until it gets
 * one, or gives up its place with `agentDone`.
 */
export function agentTurn(holder: Holder, { typed, main, lent }: TurnOptions = {}, env: Env = process.env, at = new Date()): Turn {
	if (main && reserved(env)) {
		leave("agent", holder, env);
		return { state: "reserved" };
	}
	if (lent) {
		const held = taken(env).filter((slot) => slot.kind === "agent").length;
		const { next, ahead } = ask({ kind: "agent", ...holder, held, subagent: true, lent }, env, at);
		if (!next) return { state: "wait", ahead };
	} else if (!typed) {
		const slots = taken(env).filter((slot) => slot.kind === "agent");
		if (!slots.some((slot) => same(slot, "agent", holder))) {
			const { next, ahead } = ask({ kind: "agent", ...holder, held: slots.length, subagent: !main }, env, at);
			if (!next || !claim("agent", holder, env, { subagent: !main })) return { state: "wait", ahead };
		}
	} else claim("agent", holder, env, { over: true, subagent: !main });
	leave("agent", holder, env);
	return { state: "taken" };
}

export function agentDone(holder: Holder, env: Env = process.env): void {
	release("agent", holder, env);
	leave("agent", holder, env);
}

function agentCommand([command, ...flags]: string[]): number {
	const holder = { pid: 0, id: "" };
	const options: TurnOptions = {};
	while (flags.length) {
		const flag = flags.shift();
		if (flag === "--pid") holder.pid = Number(flags.shift());
		else if (flag === "--id") holder.id = flags.shift() ?? "";
		else if (flag === "--typed") options.typed = true;
		else if (flag === "--main") options.main = true;
		else if (flag === "--lent") options.lent = true;
		else holder.id = command = "";
	}
	if ((command === "take" || command === "done") && holder.pid > 0 && holder.id) {
		if (command === "done") agentDone(holder);
		else {
			const turn = agentTurn(holder, options);
			console.log(turn.state === "wait" ? `wait ${turn.ahead}` : turn.state);
		}
		return 0;
	}
	console.error(USAGE);
	return 2;
}

export function status(env: Env = process.env, at = new Date()): Status {
	const total = machine(env);
	const slots = taken(env);
	const spec = specSlotsUsed(env, at);
	const unfinished = unfinishedSpecs(env, at);
	const running = runningJobs(env);
	const jobs = heavyJobs(running, env, at, total.room);
	const taking = used(running);
	// Without a room, a job beyond the machine's number is not counted (it may just have been lowered).
	const counted = running.filter((job) => total.room || job.slot <= total.heavy).length;
	const part = (key: "cores" | "memoryGb") => ({ used: taking[key], total: total.room?.[key] ?? null, small: total.room?.small[key] ?? null });
	return {
		spec: { used: spec, total: total.spec },
		agent: { used: slots.filter((slot) => slot.kind === "agent").length, total: total.agent },
		heavy: { used: counted, total: total.heavy },
		unfinishedSpecs: { ...(unfinished !== undefined && { used: unfinished }), limit: total.unfinishedSpecs },
		room: { cores: part("cores"), memoryGb: part("memoryGb") },
		jobs,
	};
}

function main(args: string[]): number {
	const [command, ...rest] = args;
	if (command === "line") return lineCommand(rest);
	if (command === "rewrite" && rest.length === 2 && rest[0] === "--") {
		process.stdout.write(rewrite(rest[1]!));
		return 0;
	}
	if (command === "agent") return agentCommand(rest);
	if (command === "order" || command === "next" || command === "unnext" || command === "pause") return workOrder(args);
	if (command === "take" || command === "tickets" || command === "locks" || command === "unlock") return namedLocks(args, originRepo);
	if (command === "status" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--json"))) {
		const s = status();
		if (rest.length) console.log(JSON.stringify(s));
		else {
			for (const kind of ["spec", "agent"] as const) console.log(`${kind} ${s[kind].used}/${s[kind].total}`);
			const { cores, memoryGb } = s.room;
			if (cores.total === null) console.log(`heavy ${s.heavy.used}/${s.heavy.total}`);
			else console.log(`cores ${cores.used}/${cores.total}, ${cores.small} for S\nmemory ${memoryGb.used}/${memoryGb.total} GB, ${memoryGb.small} GB for S`);
			const { used, limit } = s.unfinishedSpecs;
			console.log(`unfinished specs: ${used === undefined ? `limit ${limit}` : `${used}/${limit}`}`);
		}
		return 0;
	}
	const [kind, ...flags] = rest;
	if ((command === "claim" || command === "release") && kind === "spec") return specCommand(command, flags);
	const given = new Map([
		[flags[0], flags[1]],
		[flags[2], flags[3]],
	]);
	const holder = { pid: Number(given.get("--pid")), id: given.get("--id") ?? "" };
	if ((command === "claim" || command === "release") && kind === "agent" && flags.length === 4 && holder.pid > 0 && holder.id) {
		if (command === "release") release(kind, holder);
		else if (!claim(kind, holder)) {
			console.error(`slots: no free ${kind} slot`);
			return FULL;
		}
		return 0;
	}
	console.error(USAGE);
	return 2;
}

if (import.meta.main) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(`slots: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}
