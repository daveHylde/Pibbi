/**
 * `forge run …` on Gitea: its Actions runs, whose words for status and result are GitHub's. A commit's list also has
 * every check that is only a commit status, with no run behind it, as a run with id 0: callers that judge a commit by
 * its runs would else not see it.
 */
import type { Api, Call, Command } from "./forge-gitea.ts";
import { json } from "./forge-gitea.ts";
import { JSON_OPTIONS, LIMIT, take } from "./forge-issues.ts";
import { latestStatuses } from "./forge-prs.ts";

/** A workflow's name by its file, as far as the default branch knows it; else the file. */
function workflowNames(api: Api, repo: string): (run: any) => string {
	let names: Map<string, string>;
	return (run) => {
		names ??= new Map(api.request("GET", `/repos/${repo}/actions/workflows`).workflows.map((w: any) => [w.id, w.name]));
		const file: string = run.path.replace(/@.*/, "");
		return names.get(file) || file;
	};
}

/** Every item of an Actions list, which comes under `key`, page by page. */
function* paged(api: Api, path: string, key: string): Generator<any> {
	for (let page = 1; ; page++) {
		const found: any[] = api.request("GET", `${path}limit=50&page=${page}`)[key] ?? [];
		if (!found.length) return;
		yield* found;
	}
}

/** The branch a run is for. One a pull request started says only the pull request's number. */
function headBranches(api: Api, repo: string): (run: any) => string {
	const pulls = new Map<string, string>();
	return (run) => {
		const number = /@refs\/pull\/(\d+)\//.exec(run.path)?.[1];
		if (run.head_branch || !number) return run.head_branch ?? "";
		let branch = pulls.get(number);
		if (branch === undefined) pulls.set(number, (branch = api.request("GET", `/repos/${repo}/pulls/${number}`).head.label.replace(/^[^:]*:/, "")));
		return branch!;
	};
}

function shape(api: Api, repo: string): (run: any) => any {
	const workflow = workflowNames(api, repo);
	const branch = headBranches(api, repo);
	return (run) => ({
		databaseId: run.id,
		workflowName: workflow(run),
		status: run.status,
		conclusion: run.conclusion ?? "",
		createdAt: run.created_at,
		title: run.display_title,
		branch: branch(run),
		event: run.event,
	});
}

const RESULTS: Record<string, string> = { success: "success", failure: "failure", error: "failure", warning: "neutral", skipped: "skipped" };

/** The checks on `sha` that no run stands behind: an Actions job's status links to its run. */
function statusOnly(api: Api, repo: string, sha: string): any[] {
	return latestStatuses(api, repo, sha)
		.filter((s) => !(s.target_url.startsWith("/") && s.target_url.includes(`/${repo}/actions/runs/`)))
		.map((s) => ({
			databaseId: 0,
			workflowName: s.context,
			status: s.status === "pending" ? "pending" : "completed",
			conclusion: RESULTS[s.status] ?? "",
			createdAt: s.created_at,
			title: s.description,
			branch: "",
			event: "status",
		}));
}

const FIELDS = ["databaseId", "workflowName", "status", "conclusion", "createdAt"];
const fields = (names: string[]) => Object.fromEntries(names.map((name) => [name, (run: any) => run[name]]));

function list({ api, repo, options }: Call): void {
	const { commit, branch } = options;
	const shaped = shape(api, repo);
	const branchOf = headBranches(api, repo);
	const query = commit === undefined ? "" : `head_sha=${encodeURIComponent(commit)}&`;
	// Gitea's own branch filter leaves out the runs a pull request started.
	const matches = (run: any) => branch === undefined || branchOf(run) === branch;
	const found = take(paged(api, `/repos/${repo}/actions/runs?${query}`, "workflow_runs"), { limit: options.limit ?? 20 }, matches).map(shaped);
	if (commit !== undefined) found.push(...statusOnly(api, repo, commit));
	if (json(found, fields(FIELDS), options)) return;
	for (const r of found) console.log([r.status, r.conclusion, r.title, r.workflowName, r.branch, r.event, r.databaseId].join("\t"));
}

/** The run a call names. */
function find({ api, repo, args: [id] }: Call, command: string): any {
	if (id === "0") throw new Error(`run ${command}: 0 is a commit status, not a run: whatever reported it has to run it again`);
	if (!/^\d+$/.test(id ?? "")) throw new Error(`run ${command} needs the run's id (forge run list)`);
	return api.request("GET", `/repos/${repo}/actions/runs/${id}`);
}

const jobs = (api: Api, repo: string, run: any): any[] => [...paged(api, `/repos/${repo}/actions/runs/${run.id}/jobs?`, "jobs")];

/** The whole log of each failed job: Gitea's is not cut into steps. */
function failedLog({ api, repo }: Call, run: any): void {
	const failed = jobs(api, repo, run).filter((job) => job.conclusion === "failure");
	if (!failed.length && run.status !== "completed") throw new Error(`run ${run.id} is still in progress, with no failed job yet`);
	if (!failed.length && run.conclusion === "failure") throw new Error(`run ${run.id} failed with no job: Gitea could not read its workflow file (${run.path})`);
	for (const job of failed)
		for (const line of api.text(`/repos/${repo}/actions/jobs/${job.id}/logs`).replace(/\n$/, "").split("\n")) console.log(`${job.name}\t${line}`);
}

function view(call: Call): void {
	const { api, repo, options } = call;
	const run = find(call, "view");
	if (options["log-failed"]) return failedLog(call, run);
	const found = shape(api, repo)(run);
	const job = (j: any) => ({ databaseId: j.id, name: j.name, status: j.status, conclusion: j.conclusion ?? "" });
	if (json(found, { ...fields(FIELDS), jobs: () => jobs(api, repo, run).map(job) }, options)) return;
	console.log([found.workflowName, found.title, found.status, found.conclusion].join("\t"));
	for (const j of jobs(api, repo, run).map(job)) console.log([j.conclusion || j.status, j.name, j.databaseId].join("\t"));
}

/** A request about one run; Gitea's own words say why it cannot. */
function act(call: Call, command: string, action: string, done: string): void {
	const run = find(call, command);
	call.api.request("POST", `/repos/${call.repo}/actions/runs/${run.id}/${action}`);
	console.error(`${done} run ${run.id}`);
}

export const runCommands: Record<string, Command> = {
	"run list": { args: 0, options: { ...JSON_OPTIONS, ...LIMIT, commit: { short: "c" }, branch: { short: "b" } }, run: list },
	"run view": { args: 1, options: { ...JSON_OPTIONS, "log-failed": { flag: true } }, run: view },
	"run rerun": {
		args: 1,
		options: { failed: { flag: true } },
		run: (call) => act(call, "rerun", call.options.failed ? "rerun-failed-jobs" : "rerun", "Requested rerun of"),
	},
	"run cancel": { args: 1, options: {}, run: (call) => act(call, "cancel", "cancel", "Requested cancel of") },
};
