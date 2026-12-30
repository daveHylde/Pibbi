/**
 * `forge pr …` and `forge repo view` on Gitea. A draft is a `WIP:` title; auto-merge is "merge when
 * checks succeed", which only the timeline shows; Gitea has no thread object, so a thread is one review's comments on a
 * line, resolved on its first.
 *
 * Gitea compares `head_commit_id` only as it merges: a merge it schedules drops it, and takes whatever head there is once
 * the checks succeed. So `pr merge` always tries to merge first, and compares the branch around the scheduling itself.
 */
import { spawnSync } from "node:child_process";
import { type Api, type Call, type Command, HttpError, json, printJson } from "./forge-gitea.ts";
import { BODY, body, commentAfter, issueFields, JSON_OPTIONS, label, labelIds, LIMIT, me, take, user, values } from "./forge-issues.ts";
import { squashMessage } from "./squash-message.ts";

const lower = (s: string) => s.toLowerCase();
const WIP = /^\s*(?:\[WIP\]|WIP:)\s*/i;
const title = (pr: any): string => pr.title.replace(WIP, "");
const branch = (pr: any): string => pr.head.label.replace(/^[^:]*:/, "");
const state = (pr: any): string => (pr.merged ? "MERGED" : pr.state.toUpperCase());
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const branchOf = (api: Api, repo: string, name: string): any => api.request("GET", `/repos/${repo}/branches/${name.split("/").map(encodeURIComponent).join("/")}`);
export const tip = (api: Api, repo: string, name: string): string => branchOf(api, repo, name).commit.id;
export const pulls = (api: Api, repo: string, query = "state=all"): Iterable<any> => api.all(`/repos/${repo}/pulls?${query}`);
/** The last updated first. */
export const updatedPulls = (api: Api, repo: string, state: string): Iterable<any> => pulls(api, repo, `state=${encodeURIComponent(state)}&sort=recentupdate`);

function currentBranch(): string {
	const name = spawnSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], { encoding: "utf8" }).stdout.trim();
	if (!name) throw new Error("not on a branch: say which pull request");
	return name;
}

/** The pull request a call names, by number, URL or branch; the current branch's without one. */
function find({ api, repo, args: [ref] }: Call): any {
	const number = /^(?:#?|https?:\/\/.*\/pulls?\/)(\d+)$/.exec(ref ?? "")?.[1];
	if (number) return api.request("GET", `/repos/${repo}/pulls/${number}`);
	const name = ref ?? currentBranch();
	// This repository's own branch, as a fork's may have the same name; a fork's is `owner:branch`, as gh takes it.
	const [, owner, head = name] = /^([^:]+):(.+)$/.exec(name) ?? [];
	const own = (pr: any) =>
		branch(pr) === head && (owner === undefined ? pr.head.repo?.full_name === pr.base.repo.full_name : lower(pr.head.repo?.owner.login ?? "") === lower(owner));
	// The open ones first, so that all of them are read only when none is open.
	for (const query of ["state=open", "state=all"]) for (const pr of pulls(api, repo, query)) if (own(pr)) return pr;
	throw new Error(`no pull request found for branch "${name}"`);
}

const path = (repo: string, pr: any) => `/repos/${repo}/pulls/${pr.number}`;
const issue = (repo: string, pr: any) => `/repos/${repo}/issues/${pr.number}`;

// Checks: the latest commit status of each context, in `gh pr checks`' words.

/** Whether a commit status is an Actions job's, which links to its run; any other is only a status. */
export const isJobStatus = (repo: string, status: any): boolean => status.target_url.startsWith("/") && status.target_url.includes(`/${repo}/actions/runs/`);

// Actions reports a cancelled job as failed; only its description tells.
const CANCELLED = /^Cancell?ed/;

export function latestStatuses(api: Api, repo: string, sha: string, key = (status: any): string => status.context): any[] {
	const latest = new Map<string, any>();
	for (const status of api.all(`/repos/${repo}/commits/${encodeURIComponent(sha)}/statuses`))
		if (!(latest.get(key(status))?.id > status.id)) latest.set(key(status), status);
	return [...latest.values()];
}

/**
 * A commit's Actions jobs as GitHub's check runs, the latest attempt of each in every run: two workflows may give a job
 * the same name, and a green one must not hide a red one. The name is the status' own, as `pr checks`
 * shows it: `<workflow> / <job> (<event>)`. Other commit statuses are no check runs, as on GitHub.
 */
export function checkRuns(api: Api, repo: string, sha: string): { name: string; status: string; conclusion: string | null; head_sha: string }[] {
	const jobInRun = (s: any) => `${/\/actions\/runs\/\d+/.exec(s.target_url)?.[0]} ${s.context}`;
	return latestStatuses(api, repo, sha, jobInRun)
		.filter((s) => isJobStatus(repo, s))
		.map((s) => {
			const conclusion = CANCELLED.test(s.description) ? "cancelled" : s.status;
			const done = s.status !== "pending";
			return { name: s.context, status: done ? "completed" : "in_progress", conclusion: done ? conclusion : null, head_sha: sha };
		});
}

function checks(api: Api, repo: string, pr: any): any[] {
	const words: Record<string, [string, string]> = {
		success: ["pass", "SUCCESS"],
		failure: ["fail", "FAILURE"],
		error: ["fail", "ERROR"],
		pending: ["pending", "PENDING"],
		skipped: ["skipping", "SKIPPED"],
		warning: ["skipping", "NEUTRAL"],
	};
	return latestStatuses(api, repo, pr.head.sha).map((s) => {
		const [bucket, word] = CANCELLED.test(s.description) ? ["cancel", "CANCELLED"] : words[s.status];
		const link = s.target_url.startsWith("/") ? new URL(s.target_url, pr.html_url).href : s.target_url;
		return { name: s.context, bucket, state: word, link, description: s.description, startedAt: s.created_at, completedAt: s.updated_at, job: isJobStatus(repo, s) };
	});
}

/** `gh`'s statusCheckRollup: an Actions job as a check run, any other commit status as a status context. */
function rollup(api: Api, repo: string, pr: any): any[] {
	return checks(api, repo, pr).map((c) => {
		if (!c.job) return { __typename: "StatusContext", context: c.name, state: c.state, targetUrl: c.link, startedAt: c.startedAt };
		const pending = c.bucket === "pending";
		return {
			__typename: "CheckRun",
			name: c.name,
			// Gitea names a job's status `<workflow> / <job> (<event>)`.
			workflowName: c.name.split(" / ")[0],
			status: !pending ? "COMPLETED" : /^(Waiting|Blocked)/.test(c.description) ? "QUEUED" : "IN_PROGRESS",
			conclusion: pending ? "" : c.state,
			startedAt: c.startedAt,
			completedAt: pending ? "0001-01-01T00:00:00Z" : c.completedAt,
			detailsUrl: c.link,
		};
	});
}

// What a pull request says about itself.

/** `pr` once Gitea has worked out whether it can merge: until then it says no, as for a conflict. */
function checked(api: Api, repo: string, pr: any): any {
	for (let i = 0; i < 6 && pr.state === "open" && !pr.draft && !pr.mergeable; i++) {
		sleep(500);
		pr = api.request("GET", path(repo, pr));
	}
	return pr;
}

/** Gitea cannot say whether a draft conflicts. */
function mergeable(api: Api, repo: string, pr: any): string {
	if (pr.state !== "open" || pr.draft) return "UNKNOWN";
	const now = checked(api, repo, pr);
	return now.mergeable || !now.changed_files ? "MERGEABLE" : "CONFLICTING";
}

function mergeStateStatus(api: Api, repo: string, pr: any): string {
	if (pr.state !== "open") return "UNKNOWN";
	if (pr.draft) return "DRAFT";
	if (mergeable(api, repo, pr) === "CONFLICTING") return "DIRTY";
	const base = branchOf(api, repo, pr.base.ref);
	if (api.request("GET", path(repo, pr)).merge_base !== base.commit.id) return "BEHIND";
	const found = checks(api, repo, pr);
	if (blocked(api, repo, pr, base, found)) return "BLOCKED";
	return found.some((c) => c.bucket !== "pass" && c.bucket !== "skipping") ? "UNSTABLE" : "CLEAN";
}

/**
 * Whether the base branch's protection wants a check or an approval that `pr` does not have, or blocks on a rejection or
 * an official review request that stands on it. An outdated branch is BEHIND before this is asked.
 */
function blocked(api: Api, repo: string, pr: any, base: any, found: any[]): boolean {
	const passed = found.filter((c) => c.bucket === "pass" || c.bucket === "skipping").map((c) => c.name);
	const matches = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
	if (base.enable_status_check && base.status_check_contexts.some((glob: string) => !passed.some((name) => matches(glob).test(name)))) return true;
	const standing = [...api.all(`${path(repo, pr)}/reviews`)].filter((r) => r.official && !r.dismissed).map((r) => r.state);
	if (standing.filter((s) => s === "APPROVED").length < base.required_approvals) return true;
	const rejected = standing.includes("REQUEST_CHANGES");
	const asked = standing.includes("REQUEST_REVIEW");
	if (!base.protected || !(rejected || asked)) return false;
	// Only an admin of the repository is told the rule, its name included: for others, what may block counts as blocking.
	const name: string = base.effective_branch_protection_name;
	if (!name) return true;
	const rule = api.request("GET", `/repos/${repo}/branch_protections/${encodeURIComponent(name)}`);
	return (rejected && rule.block_on_rejected_reviews) || (asked && rule.block_on_official_review_requests);
}

/** A PR's or an issue's timeline, of GitHub's events the ones that move a PR: a label added, a draft made or ready. */
export function timeline(api: Api, repo: string, number: string): unknown[] {
	const found: unknown[] = [];
	for (const event of api.all(`/repos/${repo}/issues/${number}/timeline`)) {
		if (event.type === "label" && event.body === "1" && event.label) found.push({ event: "labeled", created_at: event.created_at, label: { name: event.label.name } });
		if (event.type !== "change_title" || WIP.test(event.old_title) === WIP.test(event.new_title)) continue;
		found.push({ event: WIP.test(event.new_title) ? "convert_to_draft" : "ready_for_review", created_at: event.created_at });
	}
	return found;
}

/** When and by whom auto-merge was turned on, if it still is. */
function autoMerge(api: Api, repo: string, pr: any): unknown {
	if (pr.state !== "open") return null;
	let on: any = null;
	for (const event of api.all(`${issue(repo, pr)}/timeline`)) {
		if (event.type === "pull_scheduled_merge") on = { enabledAt: event.created_at, enabledBy: user(event.user) };
		if (event.type === "pull_cancel_scheduled_merge") on = null;
	}
	return on;
}

function reviews(api: Api, repo: string, pr: any): any[] {
	return [...api.all(`${path(repo, pr)}/reviews`)].filter((r) => r.state !== "PENDING" && r.state !== "REQUEST_REVIEW");
}

const reviewState = (r: any): string => (r.dismissed ? "DISMISSED" : ({ REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" } as Record<string, string>)[r.state] ?? r.state);

function reviewDecision(api: Api, repo: string, pr: any): string {
	const verdicts = new Map<string, string>();
	for (const r of reviews(api, repo, pr)) if (reviewState(r) !== "COMMENTED") verdicts.set(r.user.login, reviewState(r));
	const all = [...verdicts.values()];
	return all.includes("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : all.includes("APPROVED") ? "APPROVED" : "";
}

/** The issues merging `pr` closes: Gitea's closing keywords in its title and body, into the default branch only. */
export function closing(api: Api, repo: string, pr: any): any[] {
	if (pr.base.ref !== api.request("GET", `/repos/${repo}`).default_branch) return [];
	const web: string = pr.html_url.slice(0, pr.html_url.lastIndexOf(`/pulls/`));
	const root = web.slice(0, web.lastIndexOf("/", web.lastIndexOf("/") - 1));
	const text = `${pr.title}\n${pr.body}`.replace(/```[\s\S]*?```|`[^`\n]*`/g, " ");
	const found = new Map<string, any>();
	const keyword = /(?<=^|[\s([])(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?\s+(?:([\w.-]+\/[\w.-]+)?#(\d+)|(https?:\/\/\S+?)\/issues\/(\d+))(?![\w-])/gim;
	for (const [, other, number, url, urlNumber] of text.matchAll(keyword)) {
		if (url && !url.startsWith(`${root}/`)) continue;
		const at: string = url ? url.slice(root.length + 1) : other ?? repo;
		const [owner, name] = at.split("/");
		const n = Number(number ?? urlNumber);
		found.set(`${lower(at)}#${n}`, { number: n, url: `${root}/${at}/issues/${n}`, repository: { name, owner: { login: owner } } });
	}
	return [...found.values()].sort((a, b) => a.number - b.number);
}

function prFields(api: Api, repo: string): Record<string, (pr: any) => unknown> {
	const shared = issueFields(api, repo);
	return {
		number: (p) => p.number,
		title,
		body: (p) => p.body,
		url: (p) => p.html_url,
		state,
		isDraft: (p) => p.draft,
		headRefName: branch,
		headRefOid: (p) => p.head.sha,
		baseRefName: (p) => p.base.ref,
		baseRefOid: (p) => tip(api, repo, p.base.ref),
		isCrossRepository: (p) => p.head.repo?.full_name !== p.base.repo.full_name,
		author: shared.author,
		labels: (p) => p.labels.map(label),
		assignees: shared.assignees,
		comments: shared.comments,
		createdAt: shared.createdAt,
		updatedAt: shared.updatedAt,
		// Oldest first, as in gh; Gitea's list is newest first.
		commits: (p) => [...api.all(`${path(repo, p)}/commits`)].reverse().map((c) => ({ oid: c.sha, committedDate: c.commit.committer.date })),
		closedAt: shared.closedAt,
		mergedAt: (p) => p.merged_at,
		mergedBy: (p) => (p.merged_by ? user(p.merged_by) : null),
		mergeCommit: (p) => (p.merged ? { oid: p.merge_commit_sha } : null),
		additions: (p) => p.additions,
		deletions: (p) => p.deletions,
		changedFiles: (p) => p.changed_files,
		files: (p) => [...api.all(`${path(repo, p)}/files`)].map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions })),
		closingIssuesReferences: (p) => closing(api, repo, p),
		mergeable: (p) => mergeable(api, repo, p),
		mergeStateStatus: (p) => mergeStateStatus(api, repo, p),
		statusCheckRollup: (p) => rollup(api, repo, p),
		autoMergeRequest: (p) => autoMerge(api, repo, p),
		reviewRequests: (p) => (p.requested_reviewers ?? []).map(user),
		reviewDecision: (p) => reviewDecision(api, repo, p),
		reviews: (p) =>
			reviews(api, repo, p).map((r) => ({ id: String(r.id), author: user(r.user), state: reviewState(r), body: r.body, submittedAt: r.submitted_at, commit: { oid: r.commit_id } })),
	};
}

// Threads.

function threads(api: Api, repo: string, pr: any): any[] {
	const found = new Map<string, any[]>();
	const all = reviews(api, repo, pr).flatMap((r) => api.request("GET", `${path(repo, pr)}/reviews/${r.id}/comments`) as any[]);
	for (const c of all.sort((a, b) => a.id - b.id)) {
		const key = `${c.pull_request_review_id} ${c.path} ${c.position} ${c.original_position}`;
		found.set(key, [...(found.get(key) ?? []), c]);
	}
	return [...found.values()].map(([first, ...rest]) => ({
		id: `${pr.number}-${first.id}`,
		isResolved: !!first.resolver,
		isOutdated: null, // Gitea does not say
		path: first.path,
		line: first.position || first.original_position,
		comments: [first, ...rest].map((c) => ({ databaseId: c.id, author: user(c.user), body: c.body })),
	}));
}

function thread(id: string | undefined): { pr: string; comment: string } {
	const found = /^(\d+)-(\d+)$/.exec(id ?? "");
	if (!found) throw new Error(`not a thread id: ${id ?? "say which"} (forge pr threads <number> lists them)`);
	return { pr: found[1], comment: found[2] };
}

// Merging.

/** Closes what the merge closes. Gitea refuses an issue with open dependencies, so those it depends on go first. */
function closeIssues(api: Api, refs: any[]): void {
	let left = refs;
	let why = "";
	for (let before = Infinity; left.length && left.length < before; ) {
		before = left.length;
		left = left.filter((ref) => {
			try {
				api.request("PATCH", `/repos/${ref.repository.owner.login}/${ref.repository.name}/issues/${ref.number}`, { state: "closed" });
				return false;
			} catch (error) {
				why = (error as Error).message;
				return true;
			}
		});
	}
	if (left.length) console.error(`forge: merged, but still open: ${left.map((r) => r.url).join(" ")} (${why})`);
}

/**
 * `refs` as `owner/repo#n`, each after those of them it depends on. `linked` records whether any such dependency
 * exists, for the rebase guard. An unreadable or cyclic order throws: an unordered auto-merge can leave issues open.
 */
function closingOrder(api: Api, refs: any[]): { order: string[]; linked: boolean } {
	const among = new Set(refs.map((r) => lower(`${r.repository.owner.login}/${r.repository.name}#${r.number}`)));
	const seen = new Set<string>();
	const visiting = new Set<string>();
	const order: string[] = [];
	let linked = false;
	const place = (at: string): void => {
		if (seen.has(at)) return;
		if (visiting.has(at)) throw new Error(`cannot order closing issues: dependency cycle at ${at}`);
		visiting.add(at);
		const [repo, number] = at.split("#");
		try {
			for (const d of api.all(`/repos/${repo}/issues/${number}/dependencies`)) {
				const on = lower(`${d.repository.full_name}#${d.number}`);
				if (!among.has(on)) continue;
				linked = true;
				place(on);
			}
		} catch (error) {
			if (!(error instanceof HttpError && error.status === 404)) throw error; // no such issue, or no dependencies there
		}
		visiting.delete(at);
		seen.add(at);
		order.push(at);
	};
	among.forEach(place);
	return { order, linked };
}

/** Gitea's 405 while it is still working out whether it can merge. */
const later = (error: unknown): boolean => error instanceof HttpError && error.status === 405 && /try again later/i.test(error.message);

/** Posts a merge, or the scheduling of one, anew while Gitea says to try later; `check` may end that by throwing. */
function whenReady(post: () => void, check?: () => void): void {
	for (let tries = 0; ; tries++) {
		try {
			post();
			return;
		} catch (error) {
			if (!later(error) || tries >= 20) throw error;
			sleep(500);
			check?.();
		}
	}
}

/** Says that a merge deleted its branch: Gitea merges also when it cannot, and does not say so. */
function deleted(api: Api, repo: string, name: string): void {
	try {
		tip(api, repo, name);
	} catch (error) {
		if (!(error instanceof HttpError && error.status === 404)) throw error;
		console.error(`Deleted branch ${name} on Gitea; a local one stays`);
		return;
	}
	throw new Error(`the pull request is merged, but Gitea kept its branch ${name}`);
}

function merge(call: Call): void {
	const { api, repo, options } = call;
	const methods = ["squash", "merge", "rebase"].filter((m) => options[m]);
	if (!options["disable-auto"] && methods.length !== 1) throw new Error("pr merge needs one of --squash, --merge, --rebase");
	const pr = find(call);
	const at = `${path(repo, pr)}/merge`;
	if (options["disable-auto"]) {
		api.request("DELETE", at);
		console.error(`Auto-merge is off for pull request #${pr.number}`);
		return;
	}
	const head: string | undefined = options["match-head-commit"];
	const name = branch(pr);
	// As in gh, a fork's branch is left alone.
	const deletes = options["delete-branch"] && pr.head.repo?.full_name === pr.base.repo.full_name;
	// Not given, the repository's own setting decides.
	const delete_branch_after_merge = options["delete-branch"] === undefined ? undefined : deletes;
	const payload = { Do: methods[0], head_commit_id: head, merge_title_field: options.subject, merge_message_field: body(call), delete_branch_after_merge };
	try {
		let refs: any[] = [];
		whenReady(() => {
			refs = closing(api, repo, pr);
			api.request("POST", at, payload);
		});
		closeIssues(api, refs);
		console.error(`Merged pull request #${pr.number}`);
		if (deletes) deleted(api, repo, name);
		return;
	} catch (error) {
		if (!(error instanceof HttpError && error.status === 405)) throw error;
		if (!options.auto || later(error) || /work in progress|already merged/i.test(error.message)) throw error;
	}
	const moved = () => head !== undefined && tip(api, pr.head.repo.full_name, branch(pr)) !== head;
	const unmoved = () => {
		if (moved()) throw new Error(`the head of #${pr.number} moved: it is no longer ${head}; nothing was turned on`);
	};
	unmoved();
	// Gitea closes what a scheduled merge closes in the order it is named, and an issue with open dependencies not at all.
	// So the merge message names them again, in an order that works; a rebase has no merge message.
	const { order, linked } = closingOrder(api, closing(api, repo, pr));
	if (linked && methods[0] === "rebase")
		throw new Error(`pr merge --auto --rebase: Gitea could leave ${order.join(" ")} open after it, as some depend on others: use --squash or --merge, or merge once the checks have passed`);
	const message = order.length ? [order.map((ref) => `closes ${ref}`).join(", "), payload.merge_message_field].filter(Boolean).join("\n\n") : payload.merge_message_field;
	const schedule = () => whenReady(() => api.request("POST", at, { ...payload, merge_message_field: message, merge_when_checks_succeed: true }), unmoved);
	try {
		schedule();
	} catch (error) {
		if (!(error instanceof HttpError && error.status === 409 && /already/i.test(error.message))) throw error;
		// Gitea keeps the message the first call gave: turned on anew, it takes this one's.
		api.request("DELETE", at);
		try {
			schedule();
		} catch (error) {
			throw new Error(`auto-merge is now off: it was on, and turning it on anew failed: ${(error as Error).message}`);
		}
	}
	let why: string;
	try {
		why = moved() ? `the head of #${pr.number} moved while auto-merge was being turned on` : "";
	} catch (error) {
		why = `the head of #${pr.number} could not be compared after auto-merge was turned on: ${(error as Error).message}`;
	}
	if (why) {
		try {
			api.request("DELETE", at);
		} catch (error) {
			throw new Error(`${why}; it is still on, as turning it off failed: ${(error as Error).message}`);
		}
		throw new Error(`${why}; it is off again`);
	}
	console.error(`Pull request #${pr.number} merges when its checks succeed${deletes ? `; branch ${name} is deleted then` : ""}`);
}

// The commands.

const repoLabels = (call: Call, option: string) => labelIds(call.api, call.repo, values(call.options[option]));

function setState(call: Call, to: "open" | "closed"): void {
	const pr = find(call);
	const { api, repo } = call;
	api.request("PATCH", path(repo, pr), { state: to });
	commentAfter(call, issue(repo, pr), `#${pr.number} is ${to}`);
	console.error(`${to === "open" ? "Reopened" : "Closed"} pull request #${pr.number} (${title(pr)})`);
}

function search(query: string): (pr: any) => boolean {
	const terms = query.split(/\s+/).filter(Boolean);
	const tests = terms.flatMap((term): ((pr: any) => boolean)[] => {
		const [, key, value] = /^([a-z-]+):(.+)$/i.exec(term) ?? [];
		if (term === "in:title") return [];
		if (key === "head") return [(pr) => branch(pr).startsWith(value)];
		if (key === "merged" && value.startsWith(">=")) return [(pr) => pr.merged && Date.parse(pr.merged_at) >= Date.parse(value.slice(2))];
		if (key || term.startsWith("-")) throw new Error(`--search: ${term} is not covered on Gitea`);
		return [(pr) => lower(terms.includes("in:title") ? title(pr) : `${title(pr)}\n${pr.body}`).includes(lower(term))];
	});
	return (pr) => tests.every((test) => test(pr));
}

export const prCommands: Record<string, Command> = {
	"pr create": {
		args: 0,
		options: {
			title: { short: "t" },
			...BODY,
			base: { short: "B" },
			head: { short: "H" },
			draft: { short: "d", flag: true },
			label: { short: "l", many: true },
			assignee: { short: "a", many: true },
			reviewer: { short: "r", many: true },
		},
		run(call) {
			const { api, repo, options } = call;
			if (!options.title) throw new Error("pr create needs --title");
			const pr = api.request("POST", `/repos/${repo}/pulls`, {
				title: options.draft ? `WIP: ${options.title}` : options.title,
				body: body(call) ?? "",
				head: options.head ?? currentBranch(),
				base: options.base ?? api.request("GET", `/repos/${repo}`).default_branch,
				labels: repoLabels(call, "label"),
				assignees: me(api, values(options.assignee)),
				reviewers: values(options.reviewer),
			});
			console.log(pr.html_url);
		},
	},
	"pr view": {
		args: 1,
		options: JSON_OPTIONS,
		run(call) {
			const { api, repo, options } = call;
			const pr = find(call);
			if (json(pr, prFields(api, repo), options)) return;
			const head = { title: title(pr), state: state(pr), draft: pr.draft, author: pr.user.login, head: branch(pr), base: pr.base.ref, number: pr.number, url: pr.html_url };
			console.log(`${Object.entries(head).map(([k, v]) => `${k}:\t${v}`).join("\n")}\n--\n${pr.body}`);
		},
	},
	"pr list": {
		args: 0,
		options: { ...JSON_OPTIONS, ...LIMIT, state: { short: "s" }, head: { short: "H" }, base: { short: "B" }, label: { short: "l", many: true }, search: { short: "S" } },
		run({ api, repo, options }) {
			const wanted: string = options.state ?? "open";
			if (!["open", "closed", "merged", "all"].includes(wanted)) throw new Error(`--state ${wanted}: not covered on Gitea`);
			const labels = values(options.label).map(lower);
			const found = search(options.search ?? "");
			const matches = (pr: any) =>
				(wanted !== "merged" || pr.merged) &&
				(options.head === undefined || branch(pr) === options.head) &&
				(options.base === undefined || pr.base.ref === options.base) &&
				labels.every((name) => pr.labels.some((l: any) => lower(l.name) === name)) &&
				found(pr);
			const list = take(pulls(api, repo, `state=${wanted === "merged" ? "closed" : wanted}`), options, matches);
			if (json(list, prFields(api, repo), options)) return;
			for (const pr of list) console.log([pr.number, title(pr), branch(pr), state(pr), pr.updated_at].join("\t"));
		},
	},
	"pr edit": {
		args: 1,
		options: {
			title: { short: "t" },
			...BODY,
			base: { short: "B" },
			"add-label": { many: true },
			"remove-label": { many: true },
			"add-assignee": { many: true },
			"remove-assignee": { many: true },
			"add-reviewer": { many: true },
			"remove-reviewer": { many: true },
		},
		run(call) {
			const { api, repo, options } = call;
			const pr = find(call);
			const add = repoLabels(call, "add-label");
			const remove = repoLabels(call, "remove-label");
			const change: Record<string, unknown> = {};
			if (options.title !== undefined) change.title = pr.draft ? `WIP: ${options.title}` : options.title;
			const text = body(call);
			if (text !== undefined) change.body = text;
			if (options.base !== undefined) change.base = options.base;
			const assign = me(api, values(options["add-assignee"]));
			const unassign = me(api, values(options["remove-assignee"]));
			if (assign.length || unassign.length) {
				const now: string[] = (pr.assignees ?? []).map((u: any) => u.login);
				change.assignees = [...new Set([...now, ...assign])].filter((login) => !unassign.includes(login));
			}
			const reviewers = values(options["add-reviewer"]);
			const unrequested = values(options["remove-reviewer"]);
			if (![Object.keys(change), add, remove, reviewers, unrequested].some((list) => list.length)) throw new Error("pr edit: nothing to change");
			if (Object.keys(change).length) api.request("PATCH", path(repo, pr), change);
			if (add.length) api.request("POST", `${issue(repo, pr)}/labels`, { labels: add });
			for (const id of remove) api.request("DELETE", `${issue(repo, pr)}/labels/${id}`);
			if (reviewers.length) api.request("POST", `${path(repo, pr)}/requested_reviewers`, { reviewers });
			if (unrequested.length) api.request("DELETE", `${path(repo, pr)}/requested_reviewers`, { reviewers: unrequested });
			console.log(pr.html_url);
		},
	},
	"pr ready": {
		args: 1,
		options: { undo: { flag: true } },
		run(call) {
			const pr = find(call);
			if (pr.draft !== !!call.options.undo) call.api.request("PATCH", path(call.repo, pr), { title: call.options.undo ? `WIP: ${pr.title}` : title(pr) });
			console.error(`Pull request #${pr.number} is ${call.options.undo ? "a draft" : "ready for review"}`);
		},
	},
	"pr close": { args: 1, options: { comment: { short: "c" } }, run: (call) => setState(call, "closed") },
	"pr reopen": { args: 1, options: { comment: { short: "c" } }, run: (call) => setState(call, "open") },
	"pr comment": {
		args: 1,
		options: BODY,
		run(call) {
			const pr = find(call);
			const text = body(call);
			if (!text) throw new Error("pr comment needs --body or --body-file");
			console.log(call.api.request("POST", `${issue(call.repo, pr)}/comments`, { body: text }).html_url);
		},
	},
	"pr diff": {
		args: 1,
		options: {},
		run: (call) => void process.stdout.write(call.api.text(`${path(call.repo, find(call))}.diff`)),
	},
	"pr checks": {
		args: 1,
		options: { ...JSON_OPTIONS, watch: { flag: true }, "fail-fast": { flag: true }, interval: { short: "i" } },
		run(call) {
			const { api, repo, options } = call;
			const interval = Number(options.interval ?? 10);
			if (!options.watch && (options["fail-fast"] || options.interval !== undefined)) throw new Error("pr checks: --fail-fast and --interval need --watch");
			if (options.watch && options.json !== undefined) throw new Error("pr checks: --json does not go with --watch");
			if (!(interval > 0)) throw new Error(`--interval ${options.interval}: not a positive number`);
			const pr = find(call);
			let found = checks(api, repo, pr);
			const red = () => found.some((c) => c.bucket === "fail" || c.bucket === "cancel");
			const pending = () => found.some((c) => c.bucket === "pending");
			// The head stays the one the watch started on, as in gh.
			while (options.watch && pending() && !(options["fail-fast"] && red())) {
				sleep(interval * 1000);
				found = checks(api, repo, pr);
			}
			if (!found.length) throw new Error(`no checks reported on the '${branch(pr)}' branch`);
			const names = ["name", "state", "bucket", "link", "description", "startedAt", "completedAt"];
			// As gh: with --json the answer is in the JSON, not in the exit code.
			const exit = red() ? 1 : pending() ? 8 : 0;
			if (json(found, Object.fromEntries(names.map((n) => [n, (c: any) => c[n]])), options)) return;
			for (const c of found) console.log([c.name, c.bucket, 0, c.link].join("\t"));
			process.exitCode = exit;
		},
	},
	"pr merge": {
		args: 1,
		options: {
			squash: { short: "s", flag: true },
			merge: { short: "m", flag: true },
			rebase: { short: "r", flag: true },
			auto: { flag: true },
			"disable-auto": { flag: true },
			"match-head-commit": {},
			"delete-branch": { short: "d", flag: true },
			subject: { short: "t" },
			...BODY,
		},
		run: merge,
	},
	"pr update-branch": {
		args: 1,
		options: {},
		run(call) {
			const pr = find(call);
			try {
				call.api.request("POST", `${path(call.repo, pr)}/update?style=merge`);
			} catch (error) {
				// Gitea answers HTTP 500 for nothing to do.
				if (!/is up to date/.test((error as Error).message)) throw error;
				console.log("PR branch already up-to-date");
				return;
			}
			console.log("PR branch updated");
		},
	},
	"pr squash-message": {
		args: 1,
		options: {},
		run(call) {
			const pr = find(call);
			const commits = [...call.api.all(`${path(call.repo, pr)}/commits`)].reverse(); // newest first here
			console.log(squashMessage({ number: pr.number, title: title(pr) }, commits.map((c) => ({ message: c.commit.message, parents: c.parents ?? [] }))));
		},
	},
	"pr threads": {
		args: 1,
		options: { all: { flag: true }, jq: { short: "q" } },
		run(call) {
			if (!call.args[0]) throw new Error("pr threads needs the pull request's number or URL");
			const found = threads(call.api, call.repo, find(call));
			printJson(call.options.all ? found : found.filter((t) => !t.isResolved), call.options.jq);
		},
	},
	"pr reply": {
		args: 1,
		options: BODY,
		run(call) {
			const { pr, comment } = thread(call.args[0]);
			const text = body(call);
			if (!text) throw new Error("pr reply needs --body or --body-file");
			console.log(call.api.request("POST", `/repos/${call.repo}/pulls/${pr}/comments/${comment}/replies`, { body: text }).html_url);
		},
	},
	"pr resolve": {
		args: 1,
		options: {},
		run(call) {
			const { comment } = thread(call.args[0]);
			call.api.request("POST", `/repos/${call.repo}/pulls/comments/${comment}/resolve`);
			console.error("Resolved the thread");
		},
	},
	"repo view": {
		// A repository named as an argument: forge.ts has already picked it.
		args: 1,
		options: JSON_OPTIONS,
		run({ api, repo, options }) {
			const found = api.request("GET", `/repos/${repo}`);
			const fields = {
				nameWithOwner: (r: any) => r.full_name,
				name: (r: any) => r.name,
				owner: (r: any) => user(r.owner),
				url: (r: any) => r.html_url,
				defaultBranchRef: (r: any) => ({ name: r.default_branch }),
				squashMergeAllowed: (r: any) => r.allow_squash_merge,
				mergeCommitAllowed: (r: any) => r.allow_merge_commits,
				rebaseMergeAllowed: (r: any) => r.allow_rebase,
				isPrivate: (r: any) => r.private,
				hasIssuesEnabled: (r: any) => r.has_issues,
				viewerPermission: (r: any) => (r.permissions.admin ? "ADMIN" : r.permissions.push ? "WRITE" : "READ"),
			};
			if (!json(found, fields, options)) console.log(`name:\t${found.full_name}\ndescription:\t${found.description}`);
		},
	},
};
