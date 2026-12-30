/**
 * `forge api …` and `forge auth status` on Gitea. `api` answers the paths listed here and no other, in GitHub's shape;
 * `{owner}/{repo}` stands for the repository, as in `gh`; the repository's own name does too. `user` and `user/orgs` are
 * the login's.
 */
import { type Api, type Call, type Command, HttpError, printJson } from "./forge-gitea.ts";
import { label } from "./forge-issues.ts";
import { linkFields } from "./forge-links.ts";
import { checkRuns, pulls, timeline, tip, updatedPulls } from "./forge-prs.ts";
import { newestRuns, paged, runsWithin } from "./forge-runs.ts";
import { files } from "./forge-train.ts";

interface Route {
	/** What follows `repos/{owner}/{repo}/`, without the query; empty for the repository itself. */
	path: RegExp;
	/** The query parameters and the options it takes, besides `--jq` unless `plain`. */
	query?: string[];
	options?: string[];
	answer(call: Call, part: string, query: URLSearchParams): unknown;
}

const run = (api: Api, repo: string, path: string) => api.request("GET", `/repos/${repo}/actions/runs/${path}`);

/** Every job of a run or of one of its attempts. */
function jobs({ api, repo }: Call, ref: string): unknown {
	const found = [...paged(api, `/repos/${repo}/actions/runs/${ref}/jobs?`, "jobs")];
	return { total_count: found.length, jobs: found };
}

/** A commit's statuses, the newest first, with Gitea's `status` also under GitHub's name. */
function statuses({ api, repo, options }: Call, sha: string, query: URLSearchParams): unknown {
	if (options.slurp && !options.paginate) throw new Error("--slurp needs --paginate");
	if (options.slurp && options.jq !== undefined) throw new Error("--slurp does not go with --jq");
	const all = [...api.all(`/repos/${repo}/commits/${encodeURIComponent(sha)}/statuses`)].map((s) => ({ ...s, state: s.status }));
	// As in gh: one page of them, without --paginate.
	if (!options.paginate) return all.slice(0, Number(query.get("per_page") ?? 30));
	return options.slurp ? [all] : all;
}

/** A commit's check runs, as the verify gate asks for them: `check_name=<name>`, all of that name when `per_page` holds them. */
function commitCheckRuns({ api, repo }: Call, sha: string, query: URLSearchParams): unknown {
	const name = query.get("check_name");
	const found = checkRuns(api, repo, sha).filter((r) => name === null || r.name === name);
	return { total_count: found.length, check_runs: found.slice(0, Number(query.get("per_page") ?? 30)) };
}

/** The branches under a prefix, as the work order asks for them. GitHub answers none as [], Gitea as 404. */
function branches({ api, repo }: Call, prefix: string): unknown {
	try {
		const refs: any[] = api.request("GET", `/repos/${repo}/git/refs/heads/${prefix.split("/").map(encodeURIComponent).join("/")}`);
		return refs.map((r) => ({ ref: r.ref, object: { sha: r.object.sha } }));
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return [];
		throw error;
	}
}

/** A pull request's files, as the ready gate and the train order ask for them. */
function pullFiles({ api, repo, options }: Call, number: string, query: URLSearchParams): unknown {
	const all = files(api, repo, number);
	return options.paginate ? all : all.slice(0, Number(query.get("per_page") ?? 30));
}

/** The part of a list that `per_page` and `page` name. */
function pageOf(all: Iterable<any>, query: URLSearchParams): any[] {
	const size = Number(query.get("per_page") ?? 30);
	const end = size * Number(query.get("page") ?? 1);
	const found: any[] = [];
	if (end > 0) for (const item of all) if (found.push(item) === end) break;
	return found.slice(end - size);
}

/** The runs of a repository: the newest, or those created in a span of time, as the setup report asks for them. */
function runs({ api, repo }: Call, _: string, query: URLSearchParams): unknown {
	if (query.has("created")) return runsWithin(api, repo, query, (all) => pageOf(all, query));
	if (query.has("event") || query.has("page")) throw new Error("`forge api …/actions/runs` on Gitea takes `event` and `page` only with `created=<from>..<to>`");
	return newestRuns(api, repo, Number(query.get("per_page") ?? 30));
}

/**
 * The pull requests of one of the repository's own branches, as the verify gate asks for them: `head=<owner>:<branch>`; or
 * a page of all, the last updated first, as the setup report does.
 */
function pullList({ api, repo }: Call, _: string, query: URLSearchParams): unknown {
	if (query.get("sort") === "updated" && query.get("direction") === "desc" && !query.has("head")) return pageOf(updatedPulls(api, repo, query.get("state") ?? "open"), query);
	const extra = ["sort", "direction", "per_page", "page"].find((name) => query.has(name));
	if (extra) throw new Error(`\`forge api …/pulls\` on Gitea takes \`${extra}\` only for \`sort=updated&direction=desc\`, without \`head\``);
	const [owner, ...branch] = (query.get("head") ?? "").split(":");
	if (!branch.length) throw new Error("`forge api …/pulls` on Gitea needs `head=<owner>:<branch>`");
	if (owner !== "{owner}" && owner.toLowerCase() !== repo.split("/")[0].toLowerCase()) return [];
	const found = [...pulls(api, repo, `state=${encodeURIComponent(query.get("state") ?? "open")}`)];
	return found.filter((pr) => pr.head.ref === branch.join(":") && pr.head.repo?.full_name === pr.base.repo.full_name);
}

/** An issue, as work-order.ts reads it: its state, labels, parent and how many blockers are open. */
function issue({ api, repo }: Call, number: string): unknown {
	const found = api.request("GET", `/repos/${repo}/issues/${number}`);
	const links = linkFields(api, repo);
	const parent = links.parent(found) as { url: string } | undefined;
	const blockers = (links.blockedBy(found) as { nodes: { state: string }[] }).nodes;
	return {
		number: found.number,
		state: found.state,
		labels: found.labels.map(label),
		...(found.pull_request && { pull_request: { merged_at: found.pull_request.merged_at } }),
		parent_issue_url: parent?.url,
		issue_dependencies_summary: { blocked_by: blockers.filter((b) => b.state === "OPEN").length },
	};
}

const ROUTES: Route[] = [
	// Every Gitea repository can merge once the checks succeed; the ready gate asks no more about it.
	{ path: /^$/, answer: () => ({ allow_auto_merge: true }) },
	{ path: /^pulls\/(\d+)\/files$/, query: ["per_page"], options: ["paginate"], answer: pullFiles },
	{ path: /^pulls$/, query: ["state", "head", "sort", "direction", "per_page", "page"], answer: pullList },
	{ path: /^issues\/(\d+)$/, answer: issue },
	{ path: /^issues\/(\d+)\/timeline$/, options: ["paginate"], answer: ({ api, repo }, number) => timeline(api, repo, number) },
	{ path: /^actions\/runs$/, query: ["event", "created", "per_page", "page"], answer: runs },
	// A branch's tip, as ci-watch.sh asks for it.
	{ path: /^git\/ref\/heads\/(.+)$/, answer: ({ api, repo }, name) => ({ ref: `refs/heads/${name}`, object: { sha: tip(api, repo, name) } }) },
	{ path: /^git\/matching-refs\/heads\/(.+)$/, answer: branches },
	{ path: /^actions\/runs\/(\d+)$/, answer: ({ api, repo }, id) => run(api, repo, id) },
	{ path: /^actions\/runs\/(\d+(?:\/attempts\/\d+)?)\/jobs$/, answer: jobs },
	{ path: /^commits\/([^?]+)\/statuses$/, query: ["per_page"], options: ["paginate", "slurp"], answer: statuses },
	{ path: /^commits\/([^?/]+)\/check-runs$/, query: ["check_name", "per_page"], answer: commitCheckRuns },
];

function api(call: Call): void {
	const [path, search = ""] = (call.args[0] ?? "").split(/\?(.*)/s);
	// `--repo` has already picked the repository, for `api` as for every command.
	const given = Object.keys(call.options).filter((name) => name !== "repo");
	const only = (allowed: string[]) => {
		const extra = given.find((name) => !allowed.includes(name));
		if (extra) throw new Error(`--${extra} is not covered on Gitea (forge api ${path})`);
	};
	// The reachability check of the instruction texts.
	if (path === "zen" && !search) {
		only([]);
		console.log(`Gitea ${call.api.request("GET", "/version").version} answers`);
		return;
	}
	// Who the login is, and its organisations: whose repositories are the user's own.
	if ((path === "user" || path === "user/orgs") && !search) {
		only(["jq"]);
		const found = path === "user" ? call.api.request("GET", "/user") : [...call.api.all("/user/orgs")].map((o) => ({ ...o, login: o.name }));
		printJson(found, call.options.jq);
		return;
	}
	const [, named, part = ""] = /^\/?repos\/(\{owner\}\/\{repo\}|[^/]+\/[^/]+)(?:\/(.*))?$/.exec(path) ?? [];
	const here = named === "{owner}/{repo}" || named?.toLowerCase() === call.repo.toLowerCase();
	const rest = here ? part : undefined;
	const query = new URLSearchParams(search);
	const route = rest === undefined ? undefined : ROUTES.find((r) => r.path.test(rest));
	if (!route || [...query.keys()].some((key) => !route.query?.includes(key))) throw new Error(`\`forge api ${call.args[0] ?? ""}\` is not covered on Gitea`);
	only(["jq", ...(route.options ?? [])]);
	printJson(route.answer(call, route.path.exec(rest!)![1], query), call.options.jq);
}

/** Whether the login for this repository's Gitea works; another host's is not looked at. */
function authStatus({ api }: Call): void {
	const user = api.request("GET", "/user");
	const { host } = new URL(user.html_url);
	console.log(`${host}\n  ✓ Logged in to ${host} account ${user.login} (tea login ${api.login})`);
}

export const apiCommands: Record<string, Command> = {
	api: { args: 1, options: { jq: { short: "q" }, paginate: { flag: true }, slurp: { flag: true } }, run: api },
	"auth status": { args: 0, options: { hostname: { short: "h" } }, run: authStatus },
};
