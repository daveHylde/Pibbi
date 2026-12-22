#!/usr/bin/env -S node --experimental-strip-types
/**
 * The order of all of a repo's work (spec #437, ticket #439): `orderWork` calculates it.
 *
 * A parent is a spec when it is open and either labelled ready-for-agent (/to-spec labels every spec so) or started
 * (it has a spec/<n>-… branch, as /spec-branch names them). A ticket under a spec is never listed: the spec is, and its
 * session builds it. Any other parent (an umbrella, a wayfinder map, a closed issue) only hands down its Priority.
 */
export type Priority = "Urgent" | "High" | "Medium" | "Low";
const PRIORITIES: readonly Priority[] = ["Urgent", "High", "Medium", "Low"];
const NONE = PRIORITIES.length;
const DAY = 86_400_000;
const READY = "ready-for-agent";

export type Ref = { repo: string; number: number };
/** An open issue of the repo. */
export type Issue = {
	number: number;
	title: string;
	labels: string[];
	createdAt: string;
	priority: Priority | null;
	parent: (Ref & { open: boolean; labels: string[]; priority: Priority | null }) | null;
	/** The open issues that block it, of this repo or another. */
	blockedBy: Ref[];
	/** It has a spec/<n>-… branch or PR that is neither merged nor closed. */
	started: boolean;
};
export type Mark = { repo: string; issue: number; at: string };
export type Hold = { issue: number; why: string };
export type WorkInput = { repo: string; priorityField: boolean; issues: Issue[]; marks: Mark[]; holds: Hold[]; pause: string | null; now: Date };
export type Item = {
	number: number;
	title: string;
	/** The counted Priority; null without one, or in a repo without the field. */
	priority: Priority | null;
	started: boolean;
	/** How many open issues it unblocks, directly or through others. */
	unblocks: number;
	/** When it was marked next. */
	next: string | null;
	createdAt: string;
	/** In line: why it stands there. Waiting: what it waits for. */
	reason: string;
};
export type WorkOrder = { order: Item[]; waiting: Item[]; circles: number[][] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const rankOf = (priority: Priority | null) => (priority ? PRIORITIES.indexOf(priority) : NONE);

/** Everything `edges` leads to from `from`, `from` itself only through a circle. */
function reach(edges: Map<number, number[]>, from: number[]): Set<number> {
	const seen = new Set<number>();
	const queue = [...from];
	for (let i = 0; i < queue.length; i++) {
		for (const to of edges.get(queue[i]) ?? []) {
			if (seen.has(to)) continue;
			seen.add(to);
			queue.push(to);
		}
	}
	return seen;
}

const add = (map: Map<number, number[]>, key: number, value: number) => map.set(key, [...(map.get(key) ?? []), value]);

export function orderWork(input: WorkInput): WorkOrder {
	const { repo, priorityField, marks, holds, pause, now } = input;
	const issues = new Map(input.issues.map((i) => [i.number, i]));
	const specParent = ({ parent }: Issue) =>
		parent?.open && (parent.labels.includes(READY) || (same(parent.repo, repo) && issues.get(parent.number)?.started)) ? parent : null;
	/** The issue that is listed for `n`: its spec, else itself. */
	const owner = (n: number): number => {
		const spec = specParent(issues.get(n)!);
		return spec && same(spec.repo, repo) && issues.has(spec.number) ? owner(spec.number) : n;
	};

	const blocks = new Map<number, number[]>();
	for (const issue of issues.values()) {
		for (const b of issue.blockedBy) if (same(b.repo, repo) && issues.has(b.number)) add(blocks, b.number, issue.number);
	}
	const members = new Map<number, number[]>();
	for (const n of issues.keys()) add(members, owner(n), n);
	// A ticket also waits for its spec to start, so a circle can close through the two.
	const waitsFor = new Map(blocks);
	for (const n of issues.keys()) if (owner(n) !== n) add(waitsFor, owner(n), n);

	// The counted Priority, raised until nothing changes: it only ever rises, so circles end too.
	type Counted = { rank: number; from: number };
	const counted = new Map<number, Counted>([...issues.values()].map((i) => [i.number, { rank: rankOf(i.priority), from: i.number }]));
	for (let changed = true; changed; ) {
		changed = false;
		for (const issue of issues.values()) {
			const n = issue.number;
			const { parent } = issue;
			const inherited: Counted[] = [];
			if (parent) {
				const here = same(parent.repo, repo) ? counted.get(parent.number) : undefined;
				inherited.push(here ?? { rank: rankOf(parent.priority), from: parent.number });
			}
			// Its own blocked work, and for a spec what its tickets block outside it.
			for (const m of members.get(n) ?? [n]) {
				for (const y of blocks.get(m) ?? []) if (m === n || owner(y) !== n) inherited.push(counted.get(y)!);
			}
			for (const c of inherited) {
				if (c.rank < counted.get(n)!.rank) {
					counted.set(n, c);
					changed = true;
				}
			}
		}
	}

	const circles: number[][] = [];
	const circleOf = new Map<number, number[]>();
	const reached = new Map([...issues.keys()].map((n) => [n, reach(waitsFor, [n])]));
	for (const n of [...issues.keys()].sort((a, b) => a - b)) {
		if (circleOf.has(n) || !reached.get(n)!.has(n)) continue;
		const circle = [...reached.get(n)!].filter((m) => reached.get(m)!.has(n)).sort((a, b) => a - b);
		circles.push(circle);
		for (const m of circle) circleOf.set(m, circle);
	}

	const order: Item[] = [];
	const waiting: Item[] = [];
	for (const issue of issues.values()) {
		const n = issue.number;
		// A ticket of a spec, here or in another repo, is that spec's session's work.
		if (specParent(issue) || !issue.labels.includes(READY)) continue;
		const { rank, from } = counted.get(n)!;
		const group = members.get(n)!;
		const unblocks = [...reach(blocks, group)].filter((m) => !group.includes(m)).length;
		const next = marks.find((m) => m.issue === n && same(m.repo, repo))?.at ?? null;
		const priority = priorityField ? (PRIORITIES[rank] ?? null) : null;
		const item = { number: n, title: issue.title, priority, started: issue.started, unblocks, next, createdAt: issue.createdAt };

		const why: string[] = [];
		if (pause !== null) why.push(`paused: ${pause}`);
		const hold = holds.find((h) => h.issue === n);
		if (hold) why.push(`held by the standing orders: ${hold.why}`);
		if (issue.labels.includes("on-hold")) why.push("labelled on-hold");
		if (issue.blockedBy.length) why.push(`blocked by ${issue.blockedBy.map((b) => `${same(b.repo, repo) ? "" : b.repo}#${b.number}`).join(", ")}`);
		const circle = circleOf.get(n);
		if (circle) why.push(`in a dependency circle: ${circle.map((m) => `#${m}`).join(", ")}`);
		if (priorityField && rank === NONE) why.push("no Priority");
		// Locks (#443) add their reason here.
		if (why.length) {
			waiting.push({ ...item, reason: why.join("; ") });
			continue;
		}

		const days = Math.floor((now.getTime() - Date.parse(issue.createdAt)) / DAY);
		const place = [
			next && `next (marked ${next})`,
			priority && (from === n ? priority : `${priority} (from #${from})`),
			issue.started && "started",
			unblocks && `unblocks ${unblocks}`,
			`opened ${days} day${days === 1 ? "" : "s"} ago`,
		];
		order.push({ ...item, reason: place.filter(Boolean).join(" · ") });
	}

	// Next (latest mark first), Priority, started, what unblocks most, oldest.
	const compare = (a: Item, b: Item) =>
		Number(!!b.next) - Number(!!a.next) ||
		(a.next && b.next ? Date.parse(b.next) - Date.parse(a.next) : 0) ||
		rankOf(a.priority) - rankOf(b.priority) ||
		Number(b.started) - Number(a.started) ||
		b.unblocks - a.unblocks ||
		Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
		a.number - b.number;
	return { order: order.sort(compare), waiting: waiting.sort(compare), circles };
}
