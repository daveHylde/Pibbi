/**
 * Named locks (spec #437, ticket #443): the label `lock:<name>` on a spec or ticket keeps work that needs something
 * alone, such as a live system, apart. `slots.ts` is the command and hands its lock subcommands here.
 *
 * A lock has room for one spec, and its name is shared by every repo on the machine. A lone ticket counts as its own
 * spec. A spec takes all the locks it still needs, over its own labels and its open tickets', at once or none.
 *
 * Who waits: a spec that was told to wait and has asked (`take` or `tickets`) in the last 60 minutes. A free lock goes
 * to the first of them in the calculated order (work-order.ts, by what it was at its last ask). One that cannot take its
 * locks because another holds one of them is passed over, and so is one that stopped asking or never asked, so no lock
 * stands idle for a spec that would not take it.
 *
 * Who holds what is in `${XDG_STATE_HOME:-~/.local/state}/slots/locks.json`, changed only under its flock. A hold does
 * not follow a process.
 *
 * A spec holds its locks until its pull request (head `spec/<n>-…`, of this repo) is merged or closed after they were
 * taken, or its issue is closed while no such pull request is open. That is looked up on the repo's forge whenever the locks
 * are read, and a read that fails releases nothing. `unlock` releases one by hand.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { onGitea, REPO_NAME } from "./lib/forge-address.ts";
import { runForge } from "./lib/forge-run.ts";
import { locked } from "./lock.ts";
import { inOrder, marksFile, orderWork, type Rank, readIfThere, readMarks, readWork, specs } from "./work-order.ts";

export type Spec = { repo: string; number: number };
export type Lock = { lock: string; repo: string; spec: number; since: string };
export type Take = { taken: boolean; spec: Spec; locks: string[]; waits: string[] };

export type TicketState = { number: number; title: string; waits: string[] };

/** A spec that was told to wait: the locks it lacks, when it last asked and its place in the order then. */
type Waiter = { repo: string; spec: number; locks: string[]; at: string; rank: Rank };
type Store = { holds: Lock[]; waiting: Waiter[] };
const PATIENCE = 60 * 60_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const ofSpec = (lock: Lock, spec: Spec) => lock.spec === spec.number && same(lock.repo, spec.repo);

export const lockNames = (labels: string[]) => [...new Set(labels.flatMap((l) => /^lock:\s*(.+?)\s*$/i.exec(l)?.[1].toLowerCase() ?? []))];

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "slots");

function read(): Store {
	const text = readIfThere(join(stateDir(), "locks.json"));
	return text === undefined ? { holds: [], waiting: [] } : (JSON.parse(text) as Store);
}

/** Changes the store with no other process in between. */
function change<T>(edit: (store: Store) => { store: Store; result: T }): T {
	const dir = stateDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return locked(join(dir, "locks.lock"), () => {
		const { store, result } = edit(read());
		const file = join(dir, "locks.json");
		writeFileSync(`${file}.new`, JSON.stringify(store));
		renameSync(`${file}.new`, file); // a reader never sees half a file
		return result;
	});
}

function ask<T>(args: string[]): T {
	const run = runForge(args, { timeout: 60_000 });
	if (run.status !== 0) throw new Error(run.error?.message ?? run.stderr.trim());
	return JSON.parse(run.stdout) as T;
}

type Pr = { headRefName: string; state: string; closedAt: string | null; isCrossRepository: boolean };

/** Whether the spec is over for a lock taken at `since`; throws when the forge does not say. */
function finished({ repo, number }: Spec, since: string): boolean {
	const head = `spec/${number}-`;
	const fields = "headRefName,state,closedAt,isCrossRepository";
	const all = ask<Pr[]>(["pr", "list", "--repo", repo, "--state", "all", "--search", `head:${head}`, "--limit", "100", "--json", fields]);
	if (all.length >= 100) throw new Error("partial: too many pull requests");
	const own = all.filter((pr) => !pr.isCrossRepository && pr.headRefName.startsWith(head));
	if (own.some((pr) => pr.state === "OPEN")) return false;
	// One closed before the lock was taken is an earlier round's.
	if (own.some((pr) => pr.closedAt && Date.parse(pr.closedAt) >= Date.parse(since))) return true;
	return ask<{ state: string }>(["issue", "view", String(number), "--repo", repo, "--json", "state"]).state === "CLOSED";
}

/** The locks held now, those of finished specs released first. */
export function heldLocks(): Lock[] {
	const holds = read().holds;
	const over = holds.filter((hold, at) => {
		const spec = { repo: hold.repo, number: hold.spec };
		if (holds.findIndex((h) => ofSpec(h, spec)) !== at) return false; // one look per spec
		const since = holds.filter((h) => ofSpec(h, spec)).map((h) => h.since).sort()[0];
		try {
			return finished(spec, since);
		} catch (error) {
			console.error(`locks: ${hold.repo}#${hold.spec} keeps its locks: ${(error as Error).message}`);
			return false;
		}
	});
	if (!over.length) return holds;
	// A hold taken again since the look has a later time, and stays.
	const gone = (h: Lock) =>
		over.some((o) => ofSpec(h, { repo: o.repo, number: o.spec })) && holds.some((seen) => seen.lock === h.lock && seen.since === h.since);
	return change((store) => {
		const kept = store.holds.filter((h) => !gone(h));
		return { store: { ...store, holds: kept }, result: kept };
	});
}

/** Releases one lock by hand, whoever holds it; the holds it dropped. */
export function unlock(name: string): Lock[] {
	const lock = name.replace(/^lock:/i, "").toLowerCase();
	return change((store) => ({
		store: { ...store, holds: store.holds.filter((h) => h.lock !== lock) },
		result: store.holds.filter((h) => h.lock === lock),
	}));
}

/** The repo's open issues, read once, and what the spec of the open issue `of` needs. */
function needs(repo: string, of: number, now: Date) {
	const work = readWork(repo);
	const issues = new Map(work.issues.map((i) => [i.number, i]));
	const { specParent, owner } = specs(work.repo, issues);
	const specOf = (n: number) => {
		const top = owner(n);
		const parent = specParent(issues.get(top)!);
		return parent ? { repo: parent.repo, number: parent.number, labels: parent.labels } : { repo: work.repo, number: top, labels: issues.get(top)!.labels };
	};
	if (!issues.has(of)) throw new Error(`#${of} is no open issue of ${work.repo}`);
	const { repo: specRepo, number, labels } = specOf(of);
	const spec: Spec = { repo: specRepo, number };
	const members = work.issues.filter((i) => {
		const s = specOf(i.number);
		return s.number === number && same(s.repo, spec.repo);
	});
	const own = lockNames(labels);
	const { order, waiting } = orderWork({ ...work, marks: readMarks(marksFile()), holds: [], pause: null, locks: [], now });
	// A spec of another repo, or one that is not listed, counts as started work without a Priority.
	const listed = same(spec.repo, work.repo) ? [...order, ...waiting].find((i) => i.number === number) : undefined;
	const rank: Rank = listed ?? { number, priority: null, started: true, unblocks: 0, next: null, createdAt: now.toISOString() };
	return {
		spec,
		rank,
		/** The open tickets; a lone ticket is its own. */
		tickets: members.length > 1 ? members.filter((i) => i.number !== number || !same(spec.repo, work.repo)) : members,
		of: (n: number) => [...new Set([...own, ...lockNames(issues.get(n)!.labels)])],
		all: [...new Set([...own, ...members.flatMap((t) => lockNames(t.labels))])].sort(),
	};
}

/** The holds of other specs that keep a ticket needing `ticket` from starting, its spec needing `all`. */
export function blockingHolds(spec: Spec, ticket: string[], all: string[], holds: Lock[]): Lock[] {
	const mine = new Set(holds.filter((h) => ofSpec(h, spec)).map((h) => h.lock));
	if (ticket.every((lock) => mine.has(lock))) return [];
	return holds.filter((h) => !ofSpec(h, spec) && !mine.has(h.lock) && all.includes(h.lock));
}

export const holdText = (h: Lock) => `lock ${h.lock} is held by ${h.repo}#${h.spec}`;

/** What keeps `ticket`'s locks from being taken now; none means they can be. */
function lockWaits(need: ReturnType<typeof needs>, ticket: string[], store: Store, now: Date) {
	const { spec, all, rank } = need;
	const mine = new Set(store.holds.filter((h) => ofSpec(h, spec)).map((h) => h.lock));
	const missing = ticket.every((lock) => mine.has(lock)) ? [] : all.filter((lock) => !mine.has(lock));
	const waits = blockingHolds(spec, ticket, all, store.holds).map(holdText);
	const taken = new Set(store.holds.map((h) => h.lock));
	for (const lock of missing.filter((l) => !taken.has(l))) {
		const first = store.waiting
			.filter((w) => live(w, now) && !(w.spec === spec.number && same(w.repo, spec.repo)) && inOrder(w.rank, rank) < 0)
			// Held back by another's lock itself, it could not take this one.
			.filter((w) => w.locks.includes(lock) && !store.holds.some((h) => w.locks.includes(h.lock) && !ofSpec(h, { repo: w.repo, number: w.spec })))
			.sort((a, b) => inOrder(a.rank, b.rank))[0];
		if (first) waits.push(`lock ${lock} goes first to ${first.repo}#${first.spec}`);
	}
	return { missing, waits: waits.sort() };
}

const live = (w: Waiter, now: Date) => now.getTime() - Date.parse(w.at) < PATIENCE;
/** The waiters without the spec's and the lapsed ones, and the spec's own. */
function split(store: Store, spec: Spec, now: Date) {
	const isMine = (w: Waiter) => w.spec === spec.number && same(w.repo, spec.repo);
	return { others: store.waiting.filter((w) => !isMine(w) && live(w, now)), mine: store.waiting.find((w) => isMine(w) && live(w, now)) };
}

/** Takes for the ticket's spec all the locks it still needs, or none. A ticket that needs none is never held back. */
export function takeLocks(repo: string, ticket: number, now = new Date()): Take {
	const need = needs(repo, ticket, now);
	const { spec, rank, all } = need;
	const locks = need.of(ticket);
	heldLocks();
	return change<Take>((store) => {
		const { missing, waits } = lockWaits(need, locks, store, now);
		const { others, mine } = split(store, spec, now);
		const waiter = { repo: spec.repo, spec: spec.number, at: now.toISOString(), rank };
		if (waits.length) {
			return { store: { ...store, waiting: [...others, { ...waiter, locks: missing }] }, result: { taken: false, spec, locks: all, waits } };
		}
		const taken = missing.map((lock) => ({ lock, repo: spec.repo, spec: spec.number, since: now.toISOString() }));
		// With nothing to take, an earlier wait still stands, renewed.
		const waiting = !missing.length && mine ? [...others, { ...mine, ...waiter }] : others;
		return { store: { holds: [...store.holds, ...taken], waiting }, result: { taken: true, spec, locks: locks.length ? all : [], waits } };
	});
}

/** Of each open ticket of the spec of `issue`: what it waits for, and nothing when it can start now. Renews a wait. */
export function ticketStates(repo: string, issue: number, now = new Date()): TicketState[] {
	const need = needs(repo, issue, now);
	heldLocks();
	const store = change((current) => {
		const { others, mine } = split(current, need.spec, now);
		const waiting = mine ? [...others, { ...mine, at: now.toISOString(), rank: need.rank }] : others;
		return { store: { ...current, waiting }, result: current };
	});
	return need.tickets
		.map((t) => {
			const blocked = t.blockedBy.map((b) => `${same(b.repo, repo) ? "" : b.repo}#${b.number}`).join(", ");
			const waits = [t.labels.includes("on-hold") && "labelled on-hold", blocked && `blocked by ${blocked}`].filter((w) => !!w) as string[];
			return { number: t.number, title: t.title, waits: [...waits, ...lockWaits(need, need.of(t.number), store, now).waits] };
		})
		.sort((a, b) => a.number - b.number);
}

const USAGE = "usage: slots.ts take <ticket> | tickets <spec> [--json], both with [--repo <owner/name>] | locks [--json] | unlock <lock>";

/** The command; its exit code. */
export function main(args: string[], repoHere: () => string): number {
	const rest = [...args];
	const at = rest.indexOf("--repo");
	const named = at < 0 ? undefined : rest.splice(at, 2)[1];
	const json = rest.includes("--json");
	const [command, target, ...extra] = rest.filter((a) => a !== "--json");
	const issue = Number(/^#?([1-9]\d*)$/.exec(target ?? "")?.[1]);
	const usable = {
		take: issue > 0 && !json,
		tickets: issue > 0,
		locks: target === undefined,
		unlock: target !== undefined && !json,
	}[command ?? ""];
	if (!usable || extra.length || (at >= 0 && !REPO_NAME.test(named ?? ""))) {
		console.error(USAGE);
		return 2;
	}
	if (command === "locks") {
		const held = heldLocks();
		if (json) console.log(JSON.stringify(held));
		else for (const h of held) console.log(`${h.lock} held by ${h.repo}#${h.spec} since ${h.since}`);
		return 0;
	}
	if (command === "unlock") {
		const dropped = unlock(target);
		console.log(dropped.length ? dropped.map((h) => `lock ${h.lock} released from ${h.repo}#${h.spec}`).join("\n") : `lock ${target} is not held`);
		return 0;
	}
	if (command === "tickets") {
		const tickets = ticketStates(named ?? repoHere(), issue);
		if (json) console.log(JSON.stringify(tickets));
		else for (const t of tickets) console.log(`#${t.number} ${t.waits.length ? `waits: ${t.waits.join(", ")}` : "can start"}`);
		return 0;
	}
	const result = takeLocks(named ?? repoHere(), issue);
	const spec = `${result.spec.repo}#${result.spec.number}`;
	if (!result.taken) {
		console.error(`${spec} waits: ${result.waits.join(", ")}`);
		return 3;
	}
	console.log(result.locks.length ? `${spec} holds lock ${result.locks.join(", ")}` : `#${issue} needs no lock`);
	return 0;
}
