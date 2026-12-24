/**
 * Spec slots (spec #437, ticket #442): a spec holds one only while something in it works, and unfinished specs have a
 * limit of their own. `slots.ts` is the command; its line asks `admit` who may be next.
 *
 *   slots.ts claim spec --spec <n> [--repo <owner/name>]     take one for a spec, as when starting it; exit 3 says why not
 *   slots.ts release spec --spec <n> [--repo <owner/name>]   give it back
 *
 * The holder is the spec, not a process. Its slot is in use while one of its agents holds an agent slot or one of its
 * heavy jobs waits or runs, and for 2 minutes after the last of them, or after the claim. That is worked out from the
 * records whenever they are read, so no daemon runs. A subagent or a heavy job needs the slot; a spec's main session,
 * work of David's own, a lone ticket and a waiter nobody can name need none. Among specs that want the same free slot the
 * order decides (work-order.ts).
 *
 * A spec is an issue with an open ticket, as for the dispatcher's claim, or a started one whose tickets are all closed
 * (`specs` in work-order.ts): the pane name `spec<n>-owner` and the branch `spec/<n>-…` alone do not make one. That
 * hardly ever changes, so it is read from the repo's cached work of any age; only for a repo never read is nothing told
 * to be a spec.
 *
 * The records are `${XDG_STATE_HOME:-~/.local/state}/slots/specs.json`, changed under the store's lock.
 */
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { locked } from "./lock.ts";
import { REPO_NAME } from "./lib/forge-address.ts";
import { itemsOf, readJson, readLine, SILENT, type Waiter, type Who, lastWork, workOf } from "./slot-line.ts";
import { machine, startTime, storeDir, taken } from "./slots.ts";
import { inOrder, limitText, marksFile, orderWork, originRepo, type Rank, readMarks, specs } from "./work-order.ts";

export type SpecRef = { repo: string; number: number };
type Held = { repo: string; spec: number; at: number };
type Env = NodeJS.ProcessEnv;

const IDLE = 120_000;
/** The count of unfinished specs reads a repo again only when its cached work is this old. */
const COUNT_REFRESH = 3_600_000;
/** A repo's cached work older than this says nothing about its unfinished specs. */
const STALE = 86_400_000;

const key = (spec: SpecRef) => `${spec.repo.toLowerCase()}#${spec.number}`;
const ref = (held: Held): SpecRef => ({ repo: held.repo, number: held.spec });
const needsSlot = (waiter: Waiter) => waiter.kind === "heavy" || waiter.subagent === true;

/** The spec the work is for; undefined for David's own, a lone ticket, and when it cannot be told. */
function specOf(who: Who | undefined, env: Env, now: number): SpecRef | undefined {
	if (!who || who === "own" || !who.repo) return undefined;
	const work = lastWork(who.repo, env, now)?.work;
	if (!work) return undefined;
	const issues = new Map(work.issues.map((i) => [i.number, i]));
	const { specParent, isSpec } = specs(work.repo, issues);
	if (who.spec !== undefined) return isSpec(who.spec) ? { repo: who.repo, number: who.spec } : undefined;
	const ticket = issues.get(who.ticket!);
	const parent = ticket && specParent(ticket);
	return parent ? { repo: parent.repo, number: parent.number } : undefined;
}

/** The specs something works for now: an agent with its slot, or a heavy job that waits or runs. */
function working(env: Env, now: number): Set<string> {
	const heavy = readLine(env).filter((w) => w.kind === "heavy" && (w.running || now - w.seen < SILENT) && startTime(w.pid) === w.start);
	const who = [...taken(env).filter((slot) => slot.kind === "agent").map((slot) => slot.who), ...heavy.map((w) => w.who)];
	return new Set(who.flatMap((w) => specOf(w, env, now) ?? []).map(key));
}

/** The spec slots held now, under the store's lock: `edit` sees them renewed and without the idle ones, and may change them. */
function withHeld<T>(env: Env, now: number, edit: (held: Held[]) => T): T {
	mkdirSync(storeDir(env), { recursive: true, mode: 0o700 });
	return locked(join(storeDir(env), "lock"), () => {
		const file = join(storeDir(env), "specs.json");
		const stored = readJson<Held[]>(file);
		const busy = working(env, now);
		const held = (Array.isArray(stored) ? stored : []).flatMap((h) => (busy.has(key(ref(h))) ? [{ ...h, at: now }] : now - h.at < IDLE ? [h] : []));
		const result = edit(held);
		writeFileSync(`${file}.new`, JSON.stringify(held));
		renameSync(`${file}.new`, file);
		return result;
	});
}

/** A spec's place in the order; one the order does not have counts as without a Priority, the oldest ask first. */
function rankOf(spec: SpecRef, env: Env, now: number, started: boolean, since: number): Rank {
	const work = workOf(spec.repo, env, now);
	const item = work && itemsOf(work, env, now).find((i) => i.number === spec.number);
	return item ?? { number: spec.number, priority: null, started, unblocks: 0, next: null, createdAt: new Date(since).toISOString() };
}

/** The specs without a slot that a waiter wants one for, first in the order first. */
function wanting(env: Env, now: number, held: Set<string>, counts: (waiter: Waiter) => boolean) {
	const wants = new Map<string, { spec: SpecRef; since: number }>();
	for (const w of readLine(env)) {
		if (w.running || now - w.seen >= SILENT || !needsSlot(w) || !counts(w) || startTime(w.pid) !== w.start) continue;
		const spec = specOf(w.who, env, now);
		if (!spec || held.has(key(spec))) continue;
		const since = Math.min(w.since, wants.get(key(spec))?.since ?? w.since);
		wants.set(key(spec), { spec, since });
	}
	return [...wants.values()].map((want) => ({ ...want, rank: rankOf(want.spec, env, now, true, want.since) })).sort((a, b) => inOrder(a.rank, b.rank));
}

/**
 * Whether `me` is next in `ranked`, its line in order, with `usable` saying who could take a slot and `pick`, given those
 * that may start and how many of them are before `me`, whether `me` does now. A waiter whose spec has no spec slot and cannot take one is passed over; a `me` that is next takes it.
 * A `lent` `me` has its agent slot already.
 */
export function admit(ranked: Waiter[], me: Waiter, usable: (waiter: Waiter) => boolean, pick: (open: Waiter[], ahead: number) => boolean, env: Env, now: number, lent = false): { next: boolean; ahead: number } {
	return withHeld(env, now, (held) => {
		const has = new Set(held.map((h) => key(ref(h))));
		const open = Math.max(0, machine(env).spec - held.length);
		// A waiter that cannot run takes no spec slot from another: one that cannot use a slot of this line, or, when no
		// agent slot is free, one that needs one (it would hold back the spec whose job keeps the last agent slot).
		const full = (lent || me.kind === "heavy") && taken(env).filter((slot) => slot.kind === "agent").length >= machine(env).agent;
		const own = (w: Waiter) => w.kind === me.kind && w.pid === me.pid && w.id === me.id;
		const couldRun = (w: Waiter) => (lent && own(w)) || (!(full && w.kind === "agent") && (w.kind !== me.kind || usable(w)));
		const first = wanting(env, now, has, couldRun).slice(0, open);
		const allowed = new Set([...has, ...first.map((want) => key(want.spec))]);
		const specFor = (w: Waiter) => (needsSlot(w) ? specOf(w.who, env, now) : undefined);
		const blocked = (w: Waiter) => {
			const spec = specFor(w);
			return !!spec && !allowed.has(key(spec));
		};
		const ahead = ranked.slice(0, ranked.indexOf(me)).filter((w) => usable(w) && !blocked(w)).length;
		const out = blocked(me);
		const next = !out && pick(ranked.filter((w) => usable(w) && !blocked(w)), ahead);
		const spec = specFor(me);
		if (next && spec && !has.has(key(spec))) held.push({ repo: spec.repo, spec: spec.number, at: now });
		// Never "0 ahead" for one passed over: `heavy` would keep its gate as the head of the line.
		return { next, ahead: out ? Math.max(1, ahead) : ahead };
	});
}

/** The number of spec slots in use. */
export const specSlotsUsed = (env: Env = process.env, at = new Date()) => withHeld(env, at.getTime(), (held) => held.length);

/**
 * The machine's unfinished specs: the started ones (a spec branch whose PR, if any, is open; no lone ticket) in the cached
 * work of the repos it works in, and those holding a spec slot. Undefined when that cannot be known. Counting reads a
 * repo again, in the background, at most once an hour.
 */
export function unfinishedSpecs(env: Env = process.env, at = new Date(), held?: Held[]): number | undefined {
	const now = at.getTime();
	try {
		const dir = join(storeDir(env), "order");
		const files = readdirSync(dir).filter((name) => name.endsWith(".json"));
		if (!files.length) return undefined;
		const stored = held ?? readJson<Held[]>(join(storeDir(env), "specs.json")) ?? [];
		const all = new Set(stored.filter((h) => now - h.at < IDLE).map((h) => key(ref(h))));
		let known = true;
		for (const name of files) {
			const cached = readJson<{ at: number; work: { repo: string } }>(join(dir, name));
			if (!cached) return undefined;
			lastWork(cached.work.repo, env, now, COUNT_REFRESH); // reads an old one again in the background
			if (now - cached.at >= STALE) known = false;
			const { repo, issues } = cached.work as NonNullable<ReturnType<typeof workOf>>;
			const { specParent, isSpec } = specs(repo, new Map(issues.map((i) => [i.number, i])));
			for (const i of issues) if (i.started && !specParent(i) && isSpec(i.number)) all.add(key({ repo, number: i.number }));
		}
		return known ? all.size : undefined;
	} catch {
		return undefined;
	}
}

/** Takes a spec slot for the spec, or renews its own; else why not. */
export function claimSpec(repo: string, number: number, env: Env = process.env, at = new Date()): string | undefined {
	const now = at.getTime();
	const spec = { repo, number };
	const mine = (h: Held) => key(ref(h)) === key(spec);
	return withHeld(env, now, (held) => {
		const own = held.find(mine);
		if (own) {
			own.at = now;
			return undefined;
		}
		// The order's limit again, here under the lock, so that one round cannot start past it.
		const work = workOf(repo, env, now);
		const used = work && unfinishedSpecs(env, at, held);
		if (work && used !== undefined) {
			const unfinished = { used, limit: machine(env).unfinishedSpecs };
			const { waiting } = orderWork({ ...work, marks: readMarks(marksFile(env)), holds: [], pause: null, locks: [], now: at, unfinished });
			if (waiting.find((i) => i.number === number)?.reason.includes(limitText(unfinished))) return limitText(unfinished);
		}
		const rank = rankOf(spec, env, now, false, now);
		const has = new Set(held.map((h) => key(ref(h))));
		const before = wanting(env, now, has, () => true).filter((want) => key(want.spec) !== key(spec) && inOrder(want.rank, rank) < 0);
		if (machine(env).spec - held.length <= before.length) {
			return before.length ? `no free spec slot: ${before.map((w) => key(w.spec)).join(", ")} goes first` : "no free spec slot";
		}
		held.push({ repo, spec: number, at: now });
		return undefined;
	});
}

export function releaseSpec(repo: string, number: number, env: Env = process.env, at = new Date()): void {
	withHeld(env, at.getTime(), (held) => {
		const i = held.findIndex((h) => key(ref(h)) === key({ repo, number }));
		if (i >= 0) held.splice(i, 1);
	});
}

const USAGE = "usage: slots.ts claim|release spec --spec <n> [--repo <owner/name>]";

/** `slots.ts claim|release spec …`; its exit code. */
export function specCommand(command: "claim" | "release", flags: string[]): number {
	const given = new Map<string, string>();
	const rest = [...flags];
	while (rest.length) given.set(rest.shift()!, rest.shift() ?? "");
	const number = Number(/^#?([1-9]\d*)$/.exec(given.get("--spec") ?? "")?.[1]);
	const named = given.get("--repo");
	const extra = [...given.keys()].some((flag) => flag !== "--spec" && flag !== "--repo");
	if (extra || !(number > 0) || (named !== undefined && !REPO_NAME.test(named))) {
		console.error(USAGE);
		return 2;
	}
	const repo = named ?? originRepo();
	if (command === "release") {
		releaseSpec(repo, number);
		return 0;
	}
	const why = claimSpec(repo, number);
	if (why) console.error(`slots: ${repo}#${number} waits: ${why}`);
	return why ? 3 : 0;
}
