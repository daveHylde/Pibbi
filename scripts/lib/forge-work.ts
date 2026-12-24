/**
 * A Gitea repo's work for the work order, read through `forge`: its open issues with their links (forge-links.ts), its
 * Priority labels, and its spec branches with their pull requests. Same shape and rules as work-order.ts reads from GitHub.
 */
import type { Issue, Priority } from "../work-order.ts";
import { runForge } from "./forge-run.ts";

type Label = { name: string };
type Link = { number: number; state: string; url: string };
type Listed = {
	number: number;
	title: string;
	createdAt: string;
	labels: Label[];
	blockedBy: { nodes: Link[] };
	parent: Link | null;
	subIssuesSummary: { total: number };
};

/** One `forge` call on the repo, its answer parsed; throws when there is none. */
function ask<T>(repo: string, args: string[]): T {
	const run = runForge([...args, "--repo", repo], { timeout: 120_000 });
	if (run.status !== 0) throw new Error(`could not read ${repo} from Gitea: ${run.error?.message ?? run.stderr.trim()}`);
	return JSON.parse(run.stdout) as T;
}
const ALL = ["--limit", "1000000"];

const PRIORITY_LABEL = /^priority:(urgent|high|medium|low)$/i;
const RANKED: readonly Priority[] = ["Urgent", "High", "Medium", "Low"];
const priorityOf = (labels: Label[]) => RANKED.find((p) => labels.some((l) => PRIORITY_LABEL.exec(l.name)?.[1].toLowerCase() === p.toLowerCase())) ?? null;
const names = (labels: Label[]) => labels.map((l) => l.name);

/** The issues a spec/<n>-… branch shows as started: one with no pull request of this repo, or with an open one. */
export function readGiteaStarted(repo: string): Set<number> {
	const refs = ask<{ ref: string }[]>(repo, ["api", "repos/{owner}/{repo}/git/matching-refs/heads/spec/"]);
	if (!refs.length) return new Set();
	type Pr = { headRefName: string; state: string; isCrossRepository: boolean };
	const prs = ask<Pr[]>(repo, ["pr", "list", "--state", "all", "--search", "head:spec/", ...ALL, "--json", "headRefName,state,isCrossRepository"]);
	const started = refs.flatMap(({ ref }) => {
		const branch = ref.replace("refs/heads/", "");
		const own = prs.filter((pr) => !pr.isCrossRepository && pr.headRefName === branch);
		return !own.length || own.some((pr) => pr.state === "OPEN") ? [Number(/^spec\/(\d+)-/.exec(branch)?.[1])] : [];
	});
	return new Set(started);
}

export function readGiteaWork(repo: string): { repo: string; priorityField: boolean; issues: Issue[] } {
	const fields = "number,title,createdAt,labels,blockedBy,parent,subIssuesSummary";
	const listed = ask<Listed[]>(repo, ["issue", "list", "--state", "open", ...ALL, "--json", fields]);
	const priorityField = ask<Label[]>(repo, ["label", "list", ...ALL, "--json", "name"]).some((l) => PRIORITY_LABEL.test(l.name));
	const started = readGiteaStarted(repo);
	const open = new Map(listed.map((i) => [i.number, i.labels]));
	const closed = new Map<number, Label[]>();
	/** A parent's labels: it is of this repo, listed unless it is closed. */
	const labelsOf = (n: number) => {
		const known = open.get(n) ?? closed.get(n);
		if (known) return known;
		const { labels } = ask<{ labels: Label[] }>(repo, ["issue", "view", String(n), "--json", "labels"]);
		closed.set(n, labels);
		return labels;
	};
	// A blocker may be another repository's: its URL says which, on the same Gitea.
	const host = repo.split("/").slice(0, -2);
	const repoOf = (url: string) => [...host, ...url.split("/").slice(-4, -2)].join("/");
	const issues = listed.map((i): Issue => ({
		number: i.number,
		title: i.title,
		createdAt: i.createdAt,
		labels: names(i.labels),
		priority: priorityOf(i.labels),
		parent: i.parent && {
			repo,
			number: i.parent.number,
			open: i.parent.state === "OPEN",
			labels: names(labelsOf(i.parent.number)),
			priority: priorityOf(labelsOf(i.parent.number)),
		},
		blockedBy: i.blockedBy.nodes.filter((b) => b.state === "OPEN").map((b) => ({ repo: repoOf(b.url), number: b.number })),
		subIssues: i.subIssuesSummary.total,
		started: started.has(i.number),
	}));
	return { repo, priorityField, issues };
}
