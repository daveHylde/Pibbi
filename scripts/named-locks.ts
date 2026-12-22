/**
 * Named locks (spec #437, ticket #443): the label `lock:<name>` on a spec or ticket keeps work that needs something
 * alone, such as a live system, apart. `slots.ts` is the command and hands its lock subcommands here.
 *
 * A lock has room for one spec, and its name is shared by every repo on the machine. A lone ticket counts as its own
 * spec. A spec takes all the locks it still needs, over its own labels and its open tickets', at once or none.
 *
 * Who holds what is in `${XDG_STATE_HOME:-~/.local/state}/slots/locks.json`, changed only under its flock. A hold does
 * not follow a process.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { locked } from "./lock.ts";
import { readIfThere, readWork, specs } from "./work-order.ts";

export type Spec = { repo: string; number: number };
export type Lock = { lock: string; repo: string; spec: number; since: string };
export type Take = { taken: boolean; spec: Spec; locks: string[]; waits: string[] };

type Store = { holds: Lock[] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const ofSpec = (lock: Lock, spec: Spec) => lock.spec === spec.number && same(lock.repo, spec.repo);

export const lockNames = (labels: string[]) => [...new Set(labels.flatMap((l) => /^lock:\s*(.+?)\s*$/i.exec(l)?.[1].toLowerCase() ?? []))];

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "slots");

function read(): Store {
	const text = readIfThere(join(stateDir(), "locks.json"));
	return text === undefined ? { holds: [] } : (JSON.parse(text) as Store);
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

export function heldLocks(): Lock[] {
	return read().holds;
}

/** What the repo's open issue `ticket` needs: its own locks, and all its spec's. */
function needs(repo: string, ticket: number) {
	const work = readWork(repo);
	const issues = new Map(work.issues.map((i) => [i.number, i]));
	const { specParent, owner } = specs(work.repo, issues);
	const specOf = (n: number) => {
		const top = owner(n);
		const parent = specParent(issues.get(top)!);
		return parent ? { repo: parent.repo, number: parent.number, labels: parent.labels } : { repo: work.repo, number: top, labels: issues.get(top)!.labels };
	};
	if (!issues.has(ticket)) throw new Error(`#${ticket} is no open issue of ${work.repo}`);
	const { repo: specRepo, number, labels } = specOf(ticket);
	const tickets = work.issues.filter((i) => {
		const s = specOf(i.number);
		return s.number === number && same(s.repo, specRepo);
	});
	const own = lockNames(labels);
	return {
		spec: { repo: specRepo, number },
		ticket: [...new Set([...own, ...lockNames(issues.get(ticket)!.labels)])],
		all: [...new Set([...own, ...tickets.flatMap((t) => lockNames(t.labels))])].sort(),
	};
}

/** Takes for the ticket's spec all the locks it still needs, or none. A ticket that needs none is never held back. */
export function takeLocks(repo: string, ticket: number, now = new Date()): Take {
	const need = needs(repo, ticket);
	const { spec } = need;
	return change<Take>((store) => {
		const mine = new Set(store.holds.filter((h) => ofSpec(h, spec)).map((h) => h.lock));
		if (need.ticket.every((lock) => mine.has(lock))) {
			return { store, result: { taken: true, spec, locks: need.ticket, waits: [] } };
		}
		const missing = need.all.filter((lock) => !mine.has(lock));
		const waits = store.holds.filter((h) => missing.includes(h.lock)).map((h) => `lock ${h.lock} is held by ${h.repo}#${h.spec}`);
		if (waits.length) return { store, result: { taken: false, spec, locks: need.all, waits: waits.sort() } };
		const taken = missing.map((lock) => ({ lock, repo: spec.repo, spec: spec.number, since: now.toISOString() }));
		return { store: { ...store, holds: [...store.holds, ...taken] }, result: { taken: true, spec, locks: need.all, waits: [] } };
	});
}

const USAGE = "usage: slots.ts take <ticket> [--repo <owner/name>]";

/** The command; its exit code. */
export function main(args: string[], repoHere: () => string): number {
	const rest = [...args];
	const at = rest.indexOf("--repo");
	const named = at < 0 ? undefined : rest.splice(at, 2)[1];
	const [command, target, ...extra] = rest;
	const issue = Number(/^#?([1-9]\d*)$/.exec(target ?? "")?.[1]);
	if (command !== "take" || !(issue > 0) || extra.length || (at >= 0 && !/^[\w.-]+\/[\w.-]+$/.test(named ?? ""))) {
		console.error(USAGE);
		return 2;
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
