/**
 * Blocked-by and sub-issues on Gitea. Blocked-by is Gitea's issue dependency. Sub-issues do not exist there: a ticket
 * carries the line `Part of #<spec>` and its spec depends on it, so a spec's dependencies are its tickets and, apart
 * from those, its blockers.
 */
import { type Api, HttpError } from "./forge-gitea.ts";

const PART_OF = /^Part of #(\d+)[ \t]*\.?[ \t]*\r?$/im;

/** The number of the spec an issue's body names. */
const namedSpec = (body: string): number | undefined => {
	const found = PART_OF.exec(body)?.[1];
	return found === undefined ? undefined : Number(found);
};
const tieTo = (body: string, spec: number) => `Part of #${spec}\n\n${untie(body)}`;
const untie = (body: string) => body.replace(new RegExp(`${PART_OF.source}\\n*`, "im"), "");

/** What an issue depends on, by number: its tickets and its blockers. */
const dependencies = (api: Api, repo: string, number: number): any[] =>
	[...api.all(`/repos/${repo}/issues/${number}/dependencies`)].sort((a, b) => a.number - b.number);

const sameRepo = (issue: any, repo: string) => issue.repository.full_name.toLowerCase() === repo.toLowerCase();
const isTicketOf = (issue: any, repo: string, spec: number) => sameRepo(issue, repo) && namedSpec(issue.body) === spec;

/** The spec `issue` is a ticket of: the one it names, when that one depends on it. */
function specOf(api: Api, repo: string, issue: any): any {
	const number = namedSpec(issue.body);
	if (number === undefined) return null;
	try {
		if (!dependencies(api, repo, number).some((d) => d.id === issue.id)) return null;
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return null; // it names an issue that is not there
		throw error;
	}
	return api.request("GET", `/repos/${repo}/issues/${number}`);
}

const node = (i: any) => ({ id: String(i.id), number: i.number, title: i.title, state: i.state.toUpperCase(), url: i.html_url });
const connection = (issues: any[]) => ({ nodes: issues.map(node), totalCount: issues.length });

/** `gh`'s `--json` fields about an issue's links. */
export function linkFields(api: Api, repo: string): Record<string, (issue: any) => unknown> {
	const read = new Map<number, any[]>();
	const split = (issue: any, tickets: boolean) => {
		if (!read.has(issue.number)) read.set(issue.number, dependencies(api, repo, issue.number));
		return read.get(issue.number)!.filter((d) => isTicketOf(d, repo, issue.number) === tickets);
	};
	return {
		blockedBy: (i) => connection(split(i, false)),
		subIssues: (i) => connection(split(i, true)),
		subIssuesSummary: (i) => {
			const tickets = split(i, true);
			const completed = tickets.filter((t) => t.state === "closed").length;
			return { completed, percentCompleted: tickets.length ? Math.floor((100 * completed) / tickets.length) : 0, total: tickets.length };
		},
		parent: (i) => {
			const spec = specOf(api, repo, i);
			return spec && node(spec);
		},
	};
}

/** The issue a blocker or ticket option names, by number or by its URL on this Gitea; it has to exist. */
function referred(api: Api, repo: string, ref: string): any {
	const url = /^https?:\/\/.*\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)$/.exec(ref);
	const number = url?.[2] ?? /^#?(\d+)$/.exec(ref)?.[1];
	if (!number) throw new Error(`not an issue number or URL: ${ref}`);
	let issue: any;
	try {
		issue = api.request("GET", `/repos/${url?.[1] ?? repo}/issues/${number}`);
	} catch (error) {
		if (!(url && error instanceof HttpError && error.status === 404)) throw error;
	}
	if (url && issue?.html_url !== ref) throw new Error(`not an issue of this Gitea: ${ref}`);
	return issue;
}

/** Makes `issue` depend, or no longer, on `other`. */
function depend(api: Api, repo: string, method: "POST" | "DELETE", issue: number, other: any): void {
	const [owner, name] = other.repository.full_name.split("/");
	api.request(method, `/repos/${repo}/issues/${issue}/dependencies`, { owner, repo: name, index: other.number });
}

export interface LinkChange {
	blockedBy?: string[];
	addBlockedBy?: string[];
	removeBlockedBy?: string[];
	addSubIssue?: string[];
	removeSubIssue?: string[];
}

/**
 * The links of a new issue with `body`: everything is looked up before it is made. Returns the body to create it with
 * and what to do once it has a number.
 */
export function newLinks(api: Api, repo: string, body: string, parent: string | undefined, blockedBy: string[]): { body: string; link(issue: any): void } {
	const blockers = blockedBy.map((ref) => referred(api, repo, ref));
	const spec = parent === undefined ? undefined : referred(api, repo, parent);
	const said = namedSpec(body);
	if (spec && said !== undefined && said !== spec.number) throw new Error(`--parent ${parent}: the body already says Part of #${said}`);
	return {
		body: spec ? tieTo(body, spec.number) : body,
		link(issue) {
			for (const blocker of blockers) depend(api, repo, "POST", issue.number, blocker);
			if (spec) depend(api, repo, "POST", spec.number, { ...issue, repository: { full_name: repo } });
		},
	};
}

/**
 * The link changes of an edit of `issue`, looked up and checked first; the function returned makes them. A new `body`
 * of a ticket keeps it a ticket.
 */
export function editLinks(api: Api, repo: string, issue: any, change: LinkChange, body: string | undefined): { body: string | undefined; link(): void } {
	const refs = (list: string[] | undefined) => (list ?? []).map((ref) => referred(api, repo, ref));
	const add = refs(change.addBlockedBy);
	const remove = refs(change.removeBlockedBy);
	for (const blocker of remove)
		if (isTicketOf(blocker, repo, issue.number)) throw new Error(`#${blocker.number} is a ticket of #${issue.number}, not a blocker; use --remove-sub-issue`);
	const present = change.addSubIssue || change.removeSubIssue ? dependencies(api, repo, issue.number) : [];
	const adopt = refs(change.addSubIssue);
	for (const ticket of adopt) {
		if (!sameRepo(ticket, repo)) throw new Error(`${ticket.html_url}: a sub-issue in another repository is not covered on Gitea`);
		const spec = specOf(api, repo, ticket);
		if (spec && spec.number !== issue.number) throw new Error(`#${ticket.number} is already a sub-issue of #${spec.number}`);
	}
	const drop = refs(change.removeSubIssue);
	for (const ticket of drop)
		if (!present.some((d) => d.id === ticket.id && isTicketOf(d, repo, issue.number))) throw new Error(`#${ticket.number} is not a sub-issue of #${issue.number}`);

	const kept = body !== undefined && namedSpec(body) === undefined ? specOf(api, repo, issue) : null;
	return {
		body: kept ? tieTo(body!, kept.number) : body,
		link() {
			for (const blocker of add) depend(api, repo, "POST", issue.number, blocker);
			for (const blocker of remove) depend(api, repo, "DELETE", issue.number, blocker);
			for (const ticket of adopt) {
				if (namedSpec(ticket.body) !== issue.number) api.request("PATCH", `/repos/${repo}/issues/${ticket.number}`, { body: tieTo(ticket.body, issue.number) });
				if (!present.some((d) => d.id === ticket.id)) depend(api, repo, "POST", issue.number, ticket);
			}
			for (const ticket of drop) {
				depend(api, repo, "DELETE", issue.number, ticket);
				api.request("PATCH", `/repos/${repo}/issues/${ticket.number}`, { body: untie(ticket.body) });
			}
		},
	};
}
