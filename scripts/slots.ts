#!/usr/bin/env -S node --experimental-strip-types
/**
 * The slot command: what heavy jobs this machine may run at once (GLOSSARY.md). Only the room and free slots decide
 * here; CPU and AI usage are never read, and only `heavy` itself holds a start back for memory
 * (docs/adr/0001-slots-decide-not-machine-load.md).
 *
 *   slots.ts status [--json]                      the heavy slots, the taken and total cores and memory of heavy jobs and
 *                                                 the part for S, and with --json each running and waiting job
 *   slots.ts line …                               who is next for a free slot: slot-line.ts
 *   slots.ts line fits heavy --size <s>           whether a job last in line would start now: yes or no
 *   slots.ts line size …                          the size of a heavy job, from its earlier runs: heavy-size.ts
 *   slots.ts rewrite -- <command>                 the command with `heavy` in front of its tests and builds: heavy-rewrite.ts
 *   slots.ts order|next|unnext …                  the order of a repo's work and its next marks: work-order.ts
 *   slots.ts take <ticket>                        take the named locks its spec needs: all or none, exit 3 to wait
 *   slots.ts tickets <spec> [--json]              per open ticket: can start, or what it waits for
 *   slots.ts locks [--json] | unlock <lock>       the named locks held, and release one by hand: named-locks.ts
 *
 * Heavy jobs are not started here: they hold the flocks dotfiles' `heavy` script takes, on `slot.<n>` in /run/heavy, or
 * `${XDG_RUNTIME_DIR:-/run/user/<uid>}/heavy` without it (SLOTS_HEAVY_DIR names another folder). `status` gives the
 * room they take (room.ts), or without a room counts them, and with `--json` each running or waiting job too.
 *
 * The numbers come from the machine file, `${XDG_CONFIG_HOME:-~/.config}/slots/<hostname>.json`, or the file
 * SLOTS_MACHINE_FILE names: {"heavy": 4,
 * "room": {"cores": 16, "memoryGb": 32, "small": {"cores": 4, "memoryGb": 4}}, "away": "laptop"}. No file: DEFAULTS.
 * Without `room`, and for an earlier `heavy`, `heavy` is the number of heavy jobs at once. `away` is the ssh host listed
 * heavy jobs may run on (heavy-away.ts); without it none moves.
 */
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { main as namedLocks } from "./named-locks.ts";
import type { Size } from "./heavy-size.ts";
import { cost, isRoom, type Job, type Room, runningJobs, saves, used } from "./room.ts";
import { lineCommand, readLine, SILENT } from "./slot-line.ts";
import { originRepo, main as workOrder } from "./work-order.ts";
import { rewrite } from "./heavy-rewrite.ts";

export { heldLocks, takeLocks, ticketStates, unlock } from "./named-locks.ts";

export * from "./slot-line.ts";

export interface Machine {
	heavy: number;
	/** What heavy jobs may take; without it they are counted by `heavy`. */
	room?: Room;
	/** The ssh host listed heavy jobs may run on when this machine has no room (heavy-away.ts). */
	away?: string;
}

export interface Status {
	heavy: { used: number; total: number };
	room: Record<"cores" | "memoryGb", { used: number; total: number | null; small: number | null }>;
	jobs: ({ state: "running" | "waiting" } & Omit<Job, "size"> & { size: Size; saving?: boolean })[];
}

type Env = NodeJS.ProcessEnv;

/** The laptop's numbers. */
const DEFAULTS: Machine = { heavy: 2 };
const USAGE =
	"usage: slots.ts status [--json] | order [--json] [--cached] | next|unnext <issue> | take <ticket> | tickets <spec> [--json] | locks [--json] | unlock <lock>, order to take with [--repo <owner/name>] | rewrite -- <command>";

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
			console.error(`slots: ${file}: ${(error as Error).message}; using ${DEFAULTS.heavy} heavy`);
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

/** The running heavy jobs, then every user's waiting ones. */
function heavyJobs(running: Job[], env: Env, at: Date, room?: Room): Status["jobs"] {
	const pids = new Set(running.map((job) => job.pid));
	const saving = new Set(saves(env).map((save) => save.pid));
	const waiting = readLine(env).filter((w) => w.kind === "heavy" && !w.running && at.getTime() - w.seen < SILENT && !pids.has(w.pid) && startTime(w.pid) === w.start).sort((a, b) => a.since - b.since);
	return [
		...running.map((job) => ({ state: "running" as const, size: job.size, cores: job.cores, memoryGb: job.memoryGb, command: job.command, repo: job.repo, pid: job.pid, ci: job.ci })),
		...waiting.map((w) => {
			const size = w.size ?? "M";
			return { state: "waiting" as const, size, ...cost(size, room), command: w.command ?? null, repo: w.repo ?? null, pid: w.pid, ci: w.ci ?? null, saving: saving.has(w.pid) };
		}),
	];
}

export function status(env: Env = process.env, at = new Date()): Status {
	const total = machine(env);
	const running = runningJobs(env);
	const jobs = heavyJobs(running, env, at, total.room);
	const taking = used(running);
	// Without a room, a job beyond the machine's number is not counted (it may just have been lowered).
	const counted = running.filter((job) => total.room || job.slot <= total.heavy).length;
	const part = (key: "cores" | "memoryGb") => ({ used: taking[key], total: total.room?.[key] ?? null, small: total.room?.small[key] ?? null });
	return {
		heavy: { used: counted, total: total.heavy },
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
	if (command === "order" || command === "next" || command === "unnext") return workOrder(args);
	if (command === "take" || command === "tickets" || command === "locks" || command === "unlock") return namedLocks(args, originRepo);
	if (command === "status" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--json"))) {
		const s = status();
		if (rest.length) console.log(JSON.stringify(s));
		else {
			const { cores, memoryGb } = s.room;
			if (cores.total === null) console.log(`heavy ${s.heavy.used}/${s.heavy.total}`);
			else console.log(`cores ${cores.used}/${cores.total}, ${cores.small} for S\nmemory ${memoryGb.used}/${memoryGb.total} GB, ${memoryGb.small} GB for S`);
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
