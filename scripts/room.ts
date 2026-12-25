/**
 * The machine's room for heavy jobs (spec #640, ticket #643): what running jobs take of it, and whether a waiting one
 * may start. Nothing here holds room: who runs is the flocks `heavy` takes, one per 4 cores of the job on `slot.<n>`,
 * and only `heavy` takes them, after checking the room again under its gate. So room comes back however a job ends.
 *
 * Beside them `heavy` writes `slot.<n>`, what holds that slot: `<pid> <start> <size|pad> <cores> <memoryGb>`, then for
 * the job's first slot a line of JSON {command, repo, ci}. It is in `sizes/` of the lock folder, or where that cannot
 * be written, in the user's store (`heavy/`). A held slot without the record of a living process,
 * or with anything but whole numbers of at most 12 digits where one belongs, counts as M.
 *
 * A waiting job that must save room holds one slot with `<pid> <start> save <since, epoch seconds> 0`: it is no job, and
 * a line that does not hold that waiter (another user's) lets only S jobs within the part for S start, unless its own
 * waiter began to wait first.
 */
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { type Size, SIZES } from "./heavy-size.ts";
import { startTime, storeDir } from "./slots.ts";

type Env = NodeJS.ProcessEnv;

/** The lock files tmpfiles.d makes (dotfiles' system/heavy). */
const SLOTS = 8;
export const LONG_WAIT = 600_000;

export interface Cost {
	cores: number;
	memoryGb: number;
}

/** The machine file's `room`: what all jobs may take, and the part of it for S only. */
export interface Room extends Cost {
	small: Cost;
}

export interface Job extends Cost {
	size: Size;
	command: string | null;
	repo: string | null;
	pid: number | null;
	ci: boolean | null;
}

export const isRoom = (room: unknown): room is Room => {
	const whole = (c: Partial<Cost> | undefined) => Number.isInteger(c?.cores) && Number.isInteger(c?.memoryGb) && c!.cores! >= 0 && c!.memoryGb! >= 0;
	const read = room as Room | undefined;
	return whole(read) && whole(read?.small);
};

export const isSize = (size: unknown): size is Size => typeof size === "string" && Object.hasOwn(SIZES, size);

/** What a job of the size takes: M and larger never more than the room outside the part for S. */
export function cost(size: Size, room?: Room): Cost {
	const { cores, memoryGb } = SIZES[size];
	if (!room || size === "S") return { cores, memoryGb };
	return { cores: Math.min(cores, room.cores - room.small.cores), memoryGb: Math.min(memoryGb, room.memoryGb - room.small.memoryGb) };
}

export function heavyDir(env: Env): string {
	const runtime = join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}`, "heavy");
	return env.SLOTS_HEAVY_DIR || (existsSync("/run/heavy") ? "/run/heavy" : runtime);
}

const hex = (n: number) => n.toString(16).padStart(2, "0");

/** The device of `dir` as /proc/locks writes it, from its mount: on btrfs stat gives another (#778). */
function lockDevice(dir: string): string {
	const real = `${realpathSync(dir)}/`;
	let at = "";
	let device = "";
	for (const line of readFileSync("/proc/self/mountinfo", "utf8").split("\n")) {
		const [, , dev, , point] = line.split(" ");
		if (!point) continue;
		const mount = point.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))).replace(/\/?$/, "/");
		// The longest mount point is the one it is on; of two on the same point the later one covers the other.
		if (real.startsWith(mount) && mount.length >= at.length) [at, device] = [mount, dev];
	}
	return device.split(":").map((n) => hex(Number(n))).join(":");
}

/** The slots a job holds, read from /proc/locks: a shared lock is a count probing, and takes nothing. */
function lockedSlots(dir: string): number[] {
	const held = new Set<string>();
	for (const line of readFileSync("/proc/locks", "utf8").split("\n")) {
		const [, type, , mode, , file] = line.trim().split(/\s+/);
		if (type === "FLOCK" && mode === "WRITE") held.add(file);
	}
	if (!existsSync(dir)) return [];
	const device = lockDevice(dir);
	return Array.from({ length: SLOTS }, (_, i) => i + 1).filter((n) => {
		let file;
		try {
			const path = join(dir, `slot.${n}`);
			file = statSync(path);
			accessSync(path, constants.R_OK); // a folder that is not ours to read is an error, not a free room
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
			throw error;
		}
		return held.has(`${device}:${file.ino}`);
	});
}

export interface Save {
	pid: number;
	since: number;
}

/** The record of who holds the slot now; "pad" for one that only counts beside the job's first. */
function recordOf(dirs: string[], n: number): Job | Save | "pad" | undefined {
	for (const dir of dirs) {
		let text: string;
		try {
			const file = join(dir, `slot.${n}`);
			if (!statSync(file).isFile()) continue; // reading a pipe put there would block
			text = readFileSync(file, "utf8");
		} catch {
			continue; // no record there, or another user's store
		}
		const [first, second] = text.split("\n");
		const [pid, start, size, cores, memoryGb] = first.split(" ");
		if (!start || startTime(Number(pid)) !== start) continue;
		// Others write these: one `heavy` rejects counts for nothing here either, and NaN would stop every job.
		if (![pid, cores, memoryGb].every((n) => /^(0|[1-9][0-9]{0,11})$/.test(n ?? ""))) continue; // as `heavy` reads them
		if (size === "pad") return "pad";
		if (size === "save") return { pid: Number(pid), since: Number(cores) * 1000 };
		if (!isSize(size)) continue;
		let extra: Partial<Record<keyof Job, unknown>> | null = null;
		try {
			extra = JSON.parse(second);
		} catch {}
		const words = (value: unknown) => (typeof value === "string" ? value : null);
		return { size, cores: Number(cores), memoryGb: Number(memoryGb), command: words(extra?.command), repo: words(extra?.repo), pid: Number(pid), ci: typeof extra?.ci === "boolean" ? extra.ci : null };
	}
	return undefined;
}

function heldRecords(env: Env) {
	const dir = heavyDir(env);
	const records = [join(dir, "sizes"), join(storeDir(env), "heavy")];
	return lockedSlots(dir).map((slot) => ({ slot, record: recordOf(records, slot) }));
}

/** The waiters that save room now, of every user. */
export const saves = (env: Env): Save[] => heldRecords(env).flatMap(({ record }) => (typeof record === "object" && "since" in record ? [record] : []));

/** The running jobs, of every user. */
export function runningJobs(env: Env): (Job & { slot: number })[] {
	return heldRecords(env).flatMap(({ slot: n, record }) => {
		if (record === "pad" || (record && "since" in record)) return [];
		return [{ ...(record ?? { size: "M" as const, ...SIZES.M, command: null, repo: null, pid: null, ci: null }), slot: n }];
	});
}

export interface Used extends Cost {
	/** Of it by M and larger. */
	big: Cost;
}

export function used(jobs: Job[]): Used {
	const sum = (list: Job[]) => list.reduce((s, j) => ({ cores: s.cores + j.cores, memoryGb: s.memoryGb + j.memoryGb }), { cores: 0, memoryGb: 0 });
	return { ...sum(jobs), big: sum(jobs.filter((j) => j.size !== "S")) };
}

export interface Asker {
	size?: Size;
	/** When it began to wait. */
	since: number;
}

/**
 * Whether `me` of `open`, the waiters that may start, first in line first, starts now: every one that fits beside those
 * before it does. Once one has waited 10 minutes and does not fit, only S jobs within the part for S pass it; `save`
 * says `me` is that one, so that `heavy` keeps other users' jobs from its room too. `saved`: a waiter outside this line
 * saves already.
 */
export function walk<W extends Asker>(open: W[], me: W, taken: Used, room: Room, now: number, saved = false): "go" | "save" | "wait" {
	const sum = { cores: taken.cores, memoryGb: taken.memoryGb, big: { ...taken.big } };
	const keys = ["cores", "memoryGb"] as const;
	for (const waiter of open) {
		const size = waiter.size ?? "M"; // an earlier `heavy` states none
		const takes = cost(size, room);
		const small = size === "S";
		const fits = keys.every((k) => sum[k] + takes[k] <= room[k] && (small || sum.big[k] + takes[k] <= room[k] - room.small[k]))
			&& (!saved || (small && keys.every((k) => sum[k] - sum.big[k] + takes[k] <= room.small[k])));
		const long = now - waiter.since >= LONG_WAIT;
		if (waiter === me) return fits ? "go" : !saved && long ? "save" : "wait";
		if (fits) {
			for (const k of keys) {
				sum[k] += takes[k];
				if (!small) sum.big[k] += takes[k];
			}
		} else if (long) saved = true;
	}
	return "wait";
}
