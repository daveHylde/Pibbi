#!/usr/bin/env -S node --experimental-strip-types
/**
 * The order of all of a repo's work (spec #437, ticket #439): `orderWork` calculates it, `readWork` and `readOrders` get
 * it the facts, and run as a command it prints it. It only reads the repo's forge and starts nothing; an `order` that reads
 * it also removes the marks of started items.
 *
 *   work-order.ts [order] [--repo <owner/name>] [--json] [--cached]
 *                                                            --cached: from the stored work when it is under 6 minutes
 *                                                            old, without reading the forge for it (whether a held named
 *                                                            lock is released is still looked up there every time)
 *   work-order.ts next <issue> [--repo <owner/name>]        puts it first until it starts; refused once started
 *   work-order.ts unnext <issue> [--repo <owner/name>]
 *   work-order.ts pause [--repo <owner/name>]               "paused: <why>" under a pause line, else nothing; reads no forge
 *   work-order.ts holds [--repo <owner/name>]               the hold-spec lines as JSON; reads no forge
 *
 * The repo is the checkout's origin unless named: `owner/name` on GitHub, `host[:port]/owner/name` on Gitea (read by
 * lib/forge-work.ts), so that one owner and name on both are two repos. Marks are in ${XDG_STATE_HOME:-~/.local/state}/pibbi/next.json;
 * holds and the pause are the `- hold-spec:` and `- pause:` lines of herr-nilsson's standing orders. Work that needs a
 * named lock another spec holds waits (named-locks.ts). `slots.ts` hands its order, next and unnext here. At the limit on
 * unfinished specs (spec-slots.ts) new work waits, unless it is Urgent or unblocks a started spec. Each printed item
 * says whether David approved it (approvals.ts), read fresh also with --cached; under a record it cannot read nobody is
 * approved and `approvals` says why. The dispatcher starts only approved items.
 * With --json each waiting item also has `blocked`: an open issue blocks it.
 *
 * An issue's Priority is its issue field named Priority, else the Priority field of its item on the board: the repo's
 * lowest-numbered open linked project (a user-owned repo has no issue fields). A repo with neither needs none. On Gitea
 * it is a label `priority:…`.
 * Exit 1: the forge or
 * a file could not be read whole, and no order is printed (a caller falls back to first come, first served); 2: usage.
 *
 * A parent is a spec when it is open and either labelled ready-for-agent (/to-spec labels every spec so) or started
 * (it has a spec/<n>-… branch, as /spec-branch names them). A ticket under a spec is never listed: the spec is, and its
 * session builds it. Any other parent (an umbrella, a wayfinder map, a closed issue) only hands down its Priority.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { hostnames, isGitHub, onGitea, parseUrl, REPO_NAME } from "./lib/forge-address.ts";
import { giteaRepo } from "./lib/forge-gitea.ts";
import { runForge } from "./lib/forge-run.ts";
import { readGiteaStarted, readGiteaWork } from "./lib/forge-work.ts";
import { active, approvalsFile, readApprovals } from "./approvals.ts";
import { locked } from "./lock.ts";
import { blockingHolds, heldLocks, holdText, type Lock, lockNames } from "./named-locks.ts";
import { REFRESH, remember, storedWork } from "./slot-line.ts";
import { machine } from "./slots.ts";
import { unfinishedSpecs } from "./spec-slots.ts";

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
	/** Its sub-issues, open or closed. */
	subIssues?: number;
	/** It has a spec/<n>-… branch or PR that is neither merged nor closed. */
	started: boolean;
};
export type Mark = { repo: string; issue: number; at: string };
export type Hold = { issue: number; why: string };
export type WorkInput = { repo: string; priorityField: boolean; issues: Issue[]; marks: Mark[]; holds: Hold[]; pause: string | null; locks: Lock[]; now: Date; unfinished?: { used: number; limit: number } };
export type Item = {
	number: number;
	title: string;
	/** The counted Priority; null without one, or in a repo without the field. */
	priority: Priority | null;
	started: boolean;
	/** How many open tickets a spec has here; 0 for work of its own. */
	tickets: number;
	/** How many open issues it unblocks, directly or through others. */
	unblocks: number;
	/** When it was marked next. */
	next: string | null;
	createdAt: string;
	/** Waiting only: an open issue blocks it, here or in another repo. */
	blocked?: boolean;
	/** In line: why it stands there. Waiting: what it waits for. */
	reason: string;
	/** David approved its start; set on what is printed. */
	approved?: boolean;
};
/** `prioritized`: every open issue with a counted Priority, its own or an inherited one. */
export type WorkOrder = { order: Item[]; waiting: Item[]; circles: number[][]; prioritized: number[] };

export const limitText = ({ used, limit }: { used: number; limit: number }) => `limit on unfinished specs (${used} of ${limit})`;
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

/**
 * Which issues are tickets of a spec: `specParent` is a ticket's spec, `owner` the issue of the repo listed for `n`.
 * `hasTickets`: `n` has an open ticket here, the `tickets` the dispatcher claims a spec slot by. `isSpec`: that, or it
 * is started and its tickets are closed, its PR still to merge; anything else is a lone ticket.
 */
export function specs(repo: string, issues: Map<number, Issue>) {
	const specParent = ({ parent }: Issue) =>
		parent?.open && (parent.labels.includes(READY) || (same(parent.repo, repo) && issues.get(parent.number)?.started)) ? parent : null;
	/** The issue that is listed for `n`: its spec, else itself. */
	const owner = (n: number): number => {
		const spec = specParent(issues.get(n)!);
		return spec && same(spec.repo, repo) && issues.has(spec.number) ? owner(spec.number) : n;
	};
	const hasTickets = (n: number) => [...issues.keys()].some((m) => m !== n && owner(m) === n);
	const isSpec = (n: number) => hasTickets(n) || (!!issues.get(n)?.started && !!issues.get(n)!.subIssues);
	return { specParent, owner, hasTickets, isSpec };
}

export function orderWork(input: WorkInput): WorkOrder {
	const { repo, priorityField, marks, holds, pause, locks, now, unfinished } = input;
	const issues = new Map(input.issues.map((i) => [i.number, i]));
	const { specParent, owner, isSpec } = specs(repo, issues);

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
		const next = issue.started ? null : (marks.find((m) => m.issue === n && same(m.repo, repo))?.at ?? null);
		const priority = priorityField ? (PRIORITIES[rank] ?? null) : null;
		const item = { number: n, title: issue.title, priority, started: issue.started, tickets: group.filter((m) => m !== n).length, unblocks, next, createdAt: issue.createdAt };

		const why: string[] = [];
		if (pause !== null) why.push(`paused: ${pause}`);
		const hold = holds.find((h) => h.issue === n);
		if (hold) why.push(`held by the standing orders: ${hold.why}`);
		if (issue.labels.includes("on-hold")) why.push("labelled on-hold");
		if (issue.blockedBy.length) why.push(`blocked by ${issue.blockedBy.map((b) => `${same(b.repo, repo) ? "" : b.repo}#${b.number}`).join(", ")}`);
		const circle = circleOf.get(n);
		if (circle) why.push(`in a dependency circle: ${circle.map((m) => `#${m}`).join(", ")}`);
		if (priorityField && rank === NONE) why.push("no Priority");
		// The spec itself, else every ticket it could start: a lock on only some of them lets it build the others.
		const own = lockNames(issue.labels);
		const tickets = group.filter((m) => m !== n).map((m) => issues.get(m)!);
		const all = [...own, ...tickets.flatMap((t) => lockNames(t.labels))];
		const held = (ticket: string[]) => blockingHolds({ repo, number: n }, ticket, all, locks);
		let taken = held(own);
		const each = tickets.filter((t) => !t.blockedBy.length).map((t) => held([...own, ...lockNames(t.labels)]));
		if (!taken.length && each.length && each.every((holds) => holds.length)) taken = [...new Set(each.flat())];
		why.push(...taken.map(holdText).sort());
		// At the limit new work waits, unless it is Urgent or unblocks a started spec or one of its tickets.
		if (unfinished && unfinished.used >= unfinished.limit && !issue.started && rank !== 0) {
			const helps = [...reach(blocks, group)].some((m) => !group.includes(m) && issues.get(owner(m))!.started && isSpec(owner(m)));
			if (!helps) why.push(limitText(unfinished));
		}
		if (why.length) {
			waiting.push({ ...item, blocked: issue.blockedBy.length > 0, reason: why.join("; ") });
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

	const prioritized = [...counted].filter(([, c]) => c.rank < NONE).map(([n]) => n);
	return { order: order.sort(inOrder), waiting: waiting.sort(inOrder), circles, prioritized };
}

export type Rank = Pick<Item, "number" | "priority" | "started" | "unblocks" | "next" | "createdAt">;
/** Next (latest mark first), Priority, started, what unblocks most, oldest. */
export const inOrder = (a: Rank, b: Rank) =>
	Number(!!b.next) - Number(!!a.next) ||
	(a.next && b.next ? Date.parse(b.next) - Date.parse(a.next) : 0) ||
	rankOf(a.priority) - rankOf(b.priority) ||
	Number(b.started) - Number(a.started) ||
	b.unblocks - a.unblocks ||
	Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
	a.number - b.number;

/** The file's text; undefined when there is none. Any other failure throws: a mark or a pause must not go unseen. */
export function readIfThere(file: string): string | undefined {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export const marksFile = (env = process.env) => join(env.XDG_STATE_HOME || join(homedir(), ".local/state"), "pibbi", "next.json");

export function readMarks(file: string): Mark[] {
	const text = readIfThere(file);
	if (text === undefined) return [];
	const { marks } = JSON.parse(text) as { marks?: Mark[] };
	if (!Array.isArray(marks)) throw new Error(`${file} holds no marks`);
	return marks;
}

/** Changes the marks with no other writer in between, written whole through a rename so a reader never sees half. */
function changeMarks(file: string, edit: (marks: Mark[]) => Mark[] | undefined) {
	mkdirSync(dirname(file), { recursive: true });
	return locked(`${file}.lock`, () => {
		const marks = edit(readMarks(file));
		if (!marks) return false;
		writeFileSync(`${file}.new`, `${JSON.stringify({ version: 1, marks }, null, "\t")}\n`);
		renameSync(`${file}.new`, file);
		return true;
	});
}

const marked = (mark: Mark, repo: string, issue: number) => mark.issue === issue && same(mark.repo, repo);

export function addMark(file: string, repo: string, issue: number, at: Date) {
	changeMarks(file, (marks) => [...marks.filter((m) => !marked(m, repo, issue)), { repo, issue, at: at.toISOString() }]);
}

/** False when there was no such mark. */
export function dropMark(file: string, repo: string, ...issues: number[]): boolean {
	return changeMarks(file, (marks) => {
		const kept = marks.filter((m) => !issues.some((issue) => marked(m, repo, issue)));
		return kept.length < marks.length ? kept : undefined;
	});
}

/** herr-nilsson's standing orders for the repo, as dispatch.sh reads them. */
export function readOrders(repo: string): { holds: Hold[]; pause: string | null } {
	const agent = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent");
	const text = readIfThere(join(agent, "herr-nilsson", `${repo.replaceAll("/", "_")}.orders.md`)) ?? "";
	const holds = [...text.matchAll(/^[-*] *hold-spec: *#?(\d+)(?!\d)(.*)$/gm)].map((m) => ({ issue: Number(m[1]), why: m[2].trim() }));
	const pause = /^[-*] *pause:(.*)$/m.exec(text);
	return { holds, pause: pause ? pause[1].trim() : null };
}

type List<T> = { totalCount: number; nodes: T[] };
type Values = List<{ name?: string; field?: { name?: string } }>;
type Labels = List<{ name: string }>;
type Named = { nameWithOwner: string };
type ProjectItems = List<{ project: { id: string } | null; fieldValueByName: { name?: string } | null } | null>;
type Project = { id: string; closed: boolean; fields: List<{ name?: string }> };
type IssueNode = {
	number: number;
	title: string;
	createdAt: string;
	subIssuesSummary: { total: number };
	labels: Labels;
	issueFieldValues: Values;
	projectItems: ProjectItems;
	parent: { number: number; state: string; repository: Named; labels: Labels; issueFieldValues: Values; projectItems: ProjectItems } | null;
	blockedBy: List<{ number: number; state: string; repository: Named }>;
};
type BranchNode = { name: string; all: { totalCount: number }; open: { totalCount: number } };
type Page<T> = { pageInfo: { hasNextPage: boolean }; nodes: T[] };

const VALUES = "issueFieldValues(first:20){totalCount nodes{... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name}}}}}";
const LABELS = "labels(first:30){totalCount nodes{name}}";
// A project's fields are listed: asking for one by name is an error where it is not there.
const ITEMS =
	'projectItems(first:10){totalCount nodes{project{id} fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}';
const PROJECTS = 'projectsV2(first:50,orderBy:{field:NUMBER,direction:ASC}){totalCount nodes{id closed fields(first:50){totalCount nodes{... on ProjectV2SingleSelectField{name}}}}}';
const HEAD = "query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){";
const ISSUES =
	`${HEAD}nameWithOwner issueFields(first:50){nodes{... on IssueFieldSingleSelect{name}}} ${PROJECTS} ` +
	"issues(first:100,after:$endCursor,states:OPEN){pageInfo{hasNextPage endCursor} nodes{number title createdAt subIssuesSummary{total} " +
	`${LABELS} ${VALUES} ${ITEMS} parent{number state repository{nameWithOwner} ${LABELS} ${VALUES} ${ITEMS}} ` +
	"blockedBy(first:50){totalCount nodes{number state repository{nameWithOwner}}}}}}}";
// refPrefix "refs/heads/spec/" would answer no associated pull requests at all.
const BRANCHES =
	`${HEAD}refs(refPrefix:"refs/heads/",query:"spec/",first:100,after:$endCursor){pageInfo{hasNextPage endCursor} ` +
	"nodes{name all:associatedPullRequests{totalCount} open:associatedPullRequests(states:OPEN){totalCount}}}}}";

const partial = (what: string) => new Error(`partial answer from GitHub: ${what}`);
function whole<T>(list: List<T>): T[] {
	if (list.totalCount > list.nodes.length) throw partial(`${list.nodes.length} of ${list.totalCount} in a list`);
	return list.nodes;
}

/** Every page's repository object, or a throw. */
function pages<R>(repo: string, query: string, connection: (r: R) => Page<unknown>): R[] {
	const [owner, name] = repo.split("/");
	const gh = runForge(["api", "graphql", "--paginate", "--slurp", "-F", `owner=${owner}`, "-F", `name=${name}`, "-f", `query=${query}`], { timeout: 120_000 });
	const failed = (why: string) => new Error(`could not read ${repo} from GitHub: ${why}`);
	if (gh.status !== 0) throw failed(gh.error?.message ?? gh.stderr.trim());
	try {
		const answers = JSON.parse(gh.stdout) as { data?: { repository: R }; errors?: { message: string }[] }[];
		const errors = answers.flatMap((a) => a.errors ?? []);
		if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
		const repos = answers.map((a) => a.data!.repository);
		if (connection(repos.at(-1)!).pageInfo.hasNextPage) throw new Error("partial: a page is missing");
		return repos;
	} catch (error) {
		throw failed((error as Error).message);
	}
}

/** A list of projects or project items: GitHub leaves out or nulls what the token may not see, which is no answer. */
function visible<T>(list: List<T | null> | null): T[] {
	const unread = () => new Error("could not read a project (does the token have the read:project scope?)");
	if (!list) throw unread();
	return whole(list).map((entry) => {
		if (!entry) throw unread();
		return entry;
	});
}

/** The issue field named Priority, else the Priority of the issue's item on the board. */
function priorityOf({ issueFieldValues, projectItems }: { issueFieldValues: Values; projectItems: ProjectItems }, board: string | undefined): Priority | null {
	const own = whole(issueFieldValues).find((v) => v.field?.name === "Priority")?.name;
	let name = own;
	if (!own && board) {
		const item = projectItems.nodes.find((i) => i?.project?.id === board);
		// Without the board's item, every other one must have been seen.
		if (!item && visible(projectItems).some((i) => !i.project)) throw new Error("could not read the project of an item");
		name = item?.fieldValueByName?.name;
	}
	return PRIORITIES.find((p) => p === name) ?? null;
}
const names = (labels: Labels) => whole(labels).map((l) => l.name);

/** The issues a spec/<n>-… branch shows as started. */
function readStarted(repo: string): Set<number> {
	if (onGitea(repo)) return readGiteaStarted(repo);
	const branches = pages<{ refs: Page<BranchNode> }>(repo, BRANCHES, (r) => r.refs).flatMap((r) => r.refs.nodes);
	return new Set(
		branches.filter((b) => b.all.totalCount === 0 || b.open.totalCount > 0).map((b) => Number(/^spec\/(\d+)-/.exec(b.name)?.[1])),
	);
}

/** The repo's open issues; on GitHub in two paginated queries: the issues, and the spec branches with their pull requests. */
export function readWork(repo: string): { repo: string; priorityField: boolean; issues: Issue[] } {
	if (onGitea(repo)) return readGiteaWork(repo);
	type Repo = { nameWithOwner: string; issueFields: { nodes: { name?: string }[] }; projectsV2: List<Project | null>; issues: Page<IssueNode> };
	const read = pages<Repo>(repo, ISSUES, (r) => r.issues);
	const started = readStarted(repo);
	// The board tingfinn shows: the lowest-numbered open linked project.
	const board = visible(read[0].projectsV2).find((p) => !p.closed);
	const issues = read.flatMap((r) => r.issues.nodes).map((n): Issue => {
		const parent = n.parent;
		return {
			number: n.number,
			title: n.title,
			createdAt: n.createdAt,
			labels: names(n.labels),
			priority: priorityOf(n, board?.id),
			parent: parent && {
				repo: parent.repository.nameWithOwner,
				number: parent.number,
				open: parent.state === "OPEN",
				labels: names(parent.labels),
				priority: priorityOf(parent, board?.id),
			},
			blockedBy: whole(n.blockedBy)
				.filter((b) => b.state === "OPEN")
				.map((b) => ({ repo: b.repository.nameWithOwner, number: b.number })),
			subIssues: n.subIssuesSummary.total,
			started: started.has(n.number),
		};
	});
	const priorityField = read[0].issueFields.nodes.some((f) => f.name === "Priority") || (!!board && whole(board.fields).some((f) => f.name === "Priority"));
	return { repo: read[0].nameWithOwner, priorityField, issues };
}

export function originRepo(cwd?: string, env = process.env): string {
	const git = spawnSync("git", ["remote", "get-url", "origin"], { cwd, env, encoding: "utf8", timeout: 2000 });
	const url = git.stdout?.trim() ?? "";
	const address = parseUrl(url);
	if (address && !isGitHub(address.hostname)) {
		const names = hostnames(address); // an SSH host may be an alias of github.com
		if (!names.some(isGitHub)) return giteaRepo(address, names);
	}
	const repo = /[:/]([^/:]+\/[^/]+?)(\.git)?$/.exec(url)?.[1];
	if (!repo) throw new Error("no origin remote here: name the repo with --repo <owner/name>");
	return repo;
}

function print(repo: string, { order, waiting, circles }: WorkOrder) {
	const line = (i: Item) => `#${i.number} ${i.title} — ${i.reason}${i.approved ? " · approved" : ""}`;
	const out = [`Order of ${repo}`, ...order.map((i, at) => `${String(at + 1).padStart(2)}. ${line(i)}`)];
	if (waiting.length) out.push("Waiting", ...waiting.map((i) => `  ${line(i)}`));
	if (circles.length) out.push("Dependency circles", ...circles.map((c) => `  ${c.map((n) => `#${n}`).join(", ")}`));
	console.log(out.join("\n"));
}

/** Reads the repo's work from its forge, keeps it, and drops the marks of what has started. */
function readFresh(repo: string) {
	const work = readWork(repo);
	try {
		remember(work, process.env, repo); // under the name asked for: after a rename GitHub answers another
	} catch (error) {
		console.error(`work-order: the work is not cached: ${(error as Error).message}`);
	}
	const started = work.issues.filter((i) => i.started).map((i) => i.number);
	try {
		if (started.length) dropMark(marksFile(), work.repo, ...started);
	} catch (error) {
		console.error(`work-order: started marks not removed: ${(error as Error).message}`);
	}
	return work;
}

/** The command; its exit code. */
export function main(args: string[]): number {
	const rest = [...args];
	const at = rest.indexOf("--repo");
	const named = at < 0 ? undefined : rest.splice(at, 2)[1];
	const json = rest.includes("--json");
	const cached = rest.includes("--cached");
	const [command = "order", target, ...extra] = rest.filter((a) => a !== "--json" && a !== "--cached");
	const issue = Number(/^#?([1-9]\d*)$/.exec(target ?? "")?.[1]);
	const usable = command === "order" ? target === undefined : command === "pause" || command === "holds" ? target === undefined && !json : (command === "next" || command === "unnext") && issue > 0 && !json;
	if (!usable || (cached && command !== "order") || extra.length || (at >= 0 && !REPO_NAME.test(named ?? ""))) {
		console.error("usage: work-order.ts [order] [--json] [--cached] | next <issue> | unnext <issue> | pause | holds, each with [--repo <owner/name>]");
		return 2;
	}
	try {
		const repo = named ?? originRepo();
		if (command === "pause") {
			const { pause } = readOrders(repo);
			if (pause !== null) console.log(`paused: ${pause}`);
		} else if (command === "holds") {
			console.log(JSON.stringify(readOrders(repo).holds));
		} else if (command === "next") {
			if (readStarted(repo).has(issue)) throw new Error(`#${issue} of ${repo} has started: a next mark ends when work starts`);
			addMark(marksFile(), repo, issue, new Date());
			console.log(`#${issue} of ${repo} is next`);
		} else if (command === "unnext") {
			console.log(dropMark(marksFile(), repo, issue) ? `#${issue} of ${repo} is no longer next` : `#${issue} of ${repo} was not marked next`);
		} else {
			// What is stored keeps its marks: it may show as started what no longer is, and `next` asks the forge itself.
			const stored = cached ? storedWork(repo) : undefined;
			const work = stored && Date.now() >= stored.at && Date.now() - stored.at < REFRESH ? stored.work : readFresh(repo);
			const used = unfinishedSpecs();
			const unfinished = used === undefined ? undefined : { used, limit: machine().unfinishedSpecs };
			const result = orderWork({ ...work, ...readOrders(work.repo), marks: readMarks(marksFile()), locks: heldLocks(), now: new Date(), unfinished });
			let approved = new Set<number>();
			let approvals: string | undefined;
			try {
				approved = active(readApprovals(approvalsFile(repo)) ?? []);
			} catch (error) {
				approvals = (error as Error).message;
			}
			for (const item of [...result.order, ...result.waiting]) item.approved = approved.has(item.number);
			if (json) console.log(JSON.stringify({ repo: work.repo, ...result, approvals }));
			else {
				print(work.repo, result);
				if (approvals) console.log(`Nothing is approved: ${approvals}`);
			}
		}
		return 0;
	} catch (error) {
		console.error(`work-order: ${(error as Error).message}`);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
