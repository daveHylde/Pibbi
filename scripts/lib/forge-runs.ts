/**
 * `forge run …` and `forge workflow run` on Gitea: its Actions runs, whose words for status and result are GitHub's. A
 * commit's list also has every check that is only a commit status, with no run behind it, as a run with id 0: callers that
 * judge a commit by its runs would else not see it.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Api, Call, Command } from "./forge-gitea.ts";
import { json } from "./forge-gitea.ts";
import { JSON_OPTIONS, LIMIT, take } from "./forge-issues.ts";
import { isJobStatus, latestStatuses, updatedPulls } from "./forge-prs.ts";

const workflows = (api: Api, repo: string): any[] => api.request("GET", `/repos/${repo}/actions/workflows`).workflows;

/** The workflow a call names, by its file or its name, as `gh` takes it. */
function findWorkflow(api: Api, repo: string, ref: string): any {
	const all = workflows(api, repo);
	let found = all.filter((w) => w.id === ref);
	if (!found.length) found = all.filter((w) => w.name.toLowerCase() === ref.toLowerCase());
	if (!found.length) throw new Error(`could not find any workflows named ${ref}`);
	if (found.length > 1) throw new Error(`more than one workflow is named ${ref}: say the file (${found.map((w) => w.id).join(", ")})`);
	return found[0];
}

/** A workflow's name by its file, as far as the default branch knows it; else the file. */
function workflowNames(api: Api, repo: string): (run: any) => string {
	let names: Map<string, string>;
	return (run) => {
		names ??= new Map(workflows(api, repo).map((w) => [w.id, w.name]));
		const file: string = run.path.replace(/@.*/, "");
		return names.get(file) || file;
	};
}

/** Every item of an Actions list, which comes under `key`, page by page. */
export function* paged(api: Api, path: string, key: string): Generator<any> {
	for (let page = 1; ; page++) {
		const found: any[] = api.request("GET", `${path}limit=50&page=${page}`)[key] ?? [];
		if (!found.length) return;
		yield* found;
	}
}

const headOf = (pr: any): string => pr.head.label.replace(/^[^:]*:/, "");

/** The branch a run is for. One a pull request started says only the pull request's number, looked up in `pulls` first. */
function headBranches(api: Api, repo: string, pulls = new Map<string, string>()): (run: any) => string {
	return (run) => {
		const number = /@refs\/pull\/(\d+)\//.exec(run.path)?.[1];
		if (run.head_branch || !number) return run.head_branch ?? "";
		let branch = pulls.get(number);
		if (branch === undefined) pulls.set(number, (branch = headOf(api.request("GET", `/repos/${repo}/pulls/${number}`))));
		return branch!;
	};
}

const createdAt = (run: any): string => run.created_at ?? run.started_at;

/** Runs as GitHub's `actions/runs` has them. */
function gitHubRuns(api: Api, repo: string, runs: any[], branch = headBranches(api, repo)): unknown[] {
	const workflow = workflowNames(api, repo);
	return runs.map((run) => {
		const pull = /@refs\/pull\/(\d+)\//.exec(run.path)?.[1];
		return {
			id: run.id,
			name: workflow(run),
			head_branch: branch(run),
			status: run.status,
			conclusion: run.conclusion ?? "",
			html_url: run.html_url,
			created_at: createdAt(run),
			run_started_at: run.started_at,
			updated_at: run.completed_at ?? run.started_at,
			pull_requests: pull ? [{ number: Number(pull) }] : [],
		};
	});
}

/** The newest runs as GitHub's `actions/runs` lists them; one page. */
export function newestRuns(api: Api, repo: string, count: number): unknown {
	const { workflow_runs: found, total_count } = api.request("GET", `/repos/${repo}/actions/runs?limit=${count}&page=1`);
	return { total_count, workflow_runs: gitHubRuns(api, repo, found ?? []) };
}

/** A page of the runs created in a span of time, as GitHub lists them. Gitea has no such filter, but lists the newest first. */
export function runsWithin(api: Api, repo: string, query: URLSearchParams, page: (all: any[]) => any[]): unknown {
	const [from, to] = query.get("created")!.split("..").map((day) => Date.parse(day));
	if (Number.isNaN(from) || Number.isNaN(to ?? NaN)) throw new Error("`forge api …/actions/runs` on Gitea takes `created=<from>..<to>`");
	const event = query.get("event");
	const all: any[] = [];
	for (const run of paged(api, `/repos/${repo}/actions/runs?${event ? `event=${encodeURIComponent(event)}&` : ""}`, "workflow_runs")) {
		const at = Date.parse(createdAt(run));
		if (at < from) break;
		if (at <= to) all.push(run);
	}
	// The branches from the list, which takes far fewer requests than one per pull request.
	const pulls = new Map<string, string>();
	if (all.length)
		for (const pr of updatedPulls(api, repo, "all")) {
			if (Date.parse(pr.updated_at) < from) break;
			pulls.set(String(pr.number), headOf(pr));
		}
	return { total_count: all.length, workflow_runs: gitHubRuns(api, repo, page(all), headBranches(api, repo, pulls)) };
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
		headBranch: branch(run),
		headSha: run.head_sha,
		event: run.event,
	});
}

const RESULTS: Record<string, string> = { success: "success", failure: "failure", error: "failure", warning: "neutral", skipped: "skipped" };

/** The checks on `sha` that no run stands behind: an Actions job's status links to its run. */
function statusOnly(api: Api, repo: string, sha: string): any[] {
	return latestStatuses(api, repo, sha)
		.filter((s) => !isJobStatus(repo, s))
		.map((s) => ({
			databaseId: 0,
			workflowName: s.context,
			status: s.status === "pending" ? "pending" : "completed",
			conclusion: RESULTS[s.status] ?? "",
			createdAt: s.created_at,
			title: s.description,
			headBranch: "",
			headSha: sha,
			event: "status",
		}));
}

const FIELDS = ["databaseId", "workflowName", "status", "conclusion", "createdAt", "headBranch", "headSha"];
const fields = (names: string[]) => Object.fromEntries(names.map((name) => [name, (run: any) => run[name]]));

// What `gh run list --status` takes: a status or a result.
const STATUSES = ["queued", "completed", "in_progress", "requested", "waiting", "pending", "action_required", "cancelled", "failure", "neutral", "skipped", "stale", "startup_failure", "success", "timed_out"];

function list({ api, repo, options }: Call): void {
	const { commit, branch, workflow, event, status } = options;
	if (status !== undefined && !STATUSES.includes(status)) throw new Error(`invalid argument "${status}" for --status (one of ${STATUSES.join(", ")})`);
	const shaped = shape(api, repo);
	const branchOf = headBranches(api, repo);
	const of = workflow === undefined ? "" : `/workflows/${encodeURIComponent(findWorkflow(api, repo, workflow).id)}`;
	const query = new URLSearchParams({ ...(commit !== undefined && { head_sha: commit }), ...(event !== undefined && { event }) }).toString();
	const is = (run: any) => status === undefined || run.status === status || run.conclusion === status;
	// Gitea's own branch filter leaves out the runs a pull request started.
	const matches = (run: any) => (branch === undefined || branchOf(run) === branch) && is(run);
	const found = take(paged(api, `/repos/${repo}/actions${of}/runs?${query && `${query}&`}`, "workflow_runs"), { limit: options.limit ?? 20 }, matches).map(shaped);
	// A status is of no workflow and no event.
	if (commit !== undefined && workflow === undefined && event === undefined) found.push(...statusOnly(api, repo, commit).filter(is));
	if (json(found, fields(FIELDS), options)) return;
	for (const r of found) console.log([r.status, r.conclusion, r.title, r.workflowName, r.headBranch, r.event, r.databaseId].join("\t"));
}

/** The run a call names. */
function find({ api, repo, args: [id] }: Call, command: string): any {
	if (id === "0") throw new Error(`run ${command}: 0 is a commit status, not a run: whatever reported it has to run it again`);
	if (!/^\d+$/.test(id ?? "")) throw new Error(`run ${command} needs the run's id (forge run list)`);
	return api.request("GET", `/repos/${repo}/actions/runs/${id}`);
}

/** A run's jobs, or those of one of its attempts. */
const jobs = (api: Api, repo: string, run: any, attempt?: string): any[] => [...paged(api, `/repos/${repo}/actions/runs/${run.id}${attempt ? `/attempts/${attempt}` : ""}/jobs?`, "jobs")];

/** The whole log of each job, in `gh`'s columns: Gitea's is not cut into steps. All are read before any is printed. */
function printLogs({ api, repo }: Call, found: any[]): void {
	const lines = found.flatMap((job) =>
		api
			.text(`/repos/${repo}/actions/jobs/${job.id}/logs`)
			.replace(/\n$/, "")
			.split("\n")
			.map((line) => `${job.name}\tUNKNOWN STEP\t${line}`),
	);
	if (lines.length) console.log(lines.join("\n"));
}

/** The one job `--job` names, else a run's jobs. */
const jobsOf = ({ api, repo, options }: Call, run: any, job: any): any[] => (job ? [job] : jobs(api, repo, run, options.attempt));

function failedLog(call: Call, run: any, job: any): void {
	const failed = jobsOf(call, run, job).filter((job) => job.conclusion === "failure");
	if (job && job.status !== "completed") throw new Error(`job ${job.id} is still in progress`);
	if (job) return printLogs(call, failed);
	if (!failed.length && run.status !== "completed") throw new Error(`run ${run.id} is still in progress, with no failed job yet`);
	if (!failed.length && run.conclusion === "failure") throw new Error(`run ${run.id} failed with no job: Gitea could not read its workflow file (${run.path})`);
	printLogs(call, failed);
}

function fullLog(call: Call, run: any, job: any): void {
	const [what, { id, status }] = job ? ["job", job] : ["run", run];
	if (status !== "completed") throw new Error(`${what} ${id} is still in progress; its logs will be available when it is complete`);
	// A job that was skipped, or cancelled before it started, has none.
	printLogs(call, jobsOf(call, run, job).filter((j) => j.conclusion !== "skipped" && Date.parse(j.started_at) > 0));
}

function view(call: Call): void {
	const { api, repo, options } = call;
	const { attempt } = options;
	if (options.log && options["log-failed"]) throw new Error("run view: only one of --log and --log-failed");
	if ((options.log || options["log-failed"]) && options.json !== undefined) throw new Error("run view: --json does not go with a log");
	if (attempt !== undefined && !/^[1-9]\d*$/.test(attempt)) throw new Error(`--attempt ${attempt}: not a positive number`);
	if (options.job !== undefined && attempt !== undefined) throw new Error("run view: --job does not go with --attempt");
	if (options.job !== undefined && !/^\d+$/.test(options.job)) throw new Error("run view --job needs the job's id (forge run view <run>)");
	const only = options.job === undefined ? undefined : api.request("GET", `/repos/${repo}/actions/jobs/${options.job}`);
	// As in gh, a job names its run; one given beside it is not looked at.
	let run = find(only ? { ...call, args: [String(only.run_id)] } : call, "view");
	if (attempt !== undefined) run = api.request("GET", `/repos/${repo}/actions/runs/${run.id}/attempts/${attempt}`);
	if (options["log-failed"]) return failedLog(call, run, only);
	if (options.log) return fullLog(call, run, only);
	const found = shape(api, repo)(run);
	const job = (j: any) => ({ databaseId: j.id, name: j.name, status: j.status, conclusion: j.conclusion ?? "" });
	const all = () => jobs(api, repo, run, attempt).map(job);
	if (json(found, { ...fields(FIELDS), jobs: all }, options)) return;
	console.log([found.workflowName, found.title, found.status, found.conclusion].join("\t"));
	for (const j of only ? [job(only)] : all()) console.log([j.conclusion || j.status, j.name, j.databaseId].join("\t"));
}

function unzip(args: string[]): string {
	const done = spawnSync("unzip", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
	if (done.status !== 0) throw new Error(`unzip: ${done.stderr?.trim() || "not installed; run download needs it"}`);
	return done.stdout;
}

/** A run's artifacts, unpacked as `gh` does: into the directory for one name, else into one per artifact. */
function download(call: Call): void {
	const { api, repo, options } = call;
	const run = find(call, "download");
	const all = [...paged(api, `/repos/${repo}/actions/runs/${run.id}/artifacts?`, "artifacts")].filter((a) => !a.expired);
	if (!all.length) throw new Error("no valid artifacts found to download (Gitea lists only those uploaded as upload-artifact v4 does)");
	const names: string[] = options.name ?? [];
	// Of one name, the newest.
	const wanted = new Map<string, any>();
	for (const a of all.sort((a, b) => a.id - b.id)) if (!names.length || names.includes(a.name)) wanted.set(a.name, a);
	if (!wanted.size) throw new Error("no artifact matches any of the names or patterns provided");
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "forge-download-"));
	try {
		// All are fetched and checked before any is unpacked.
		const found = [...wanted.values()].map((a, i) => {
			if (names.length !== 1 && (path.basename(a.name) !== a.name || a.name === "..")) throw new Error(`artifact ${a.name}: not a directory name`);
			const zip = path.join(tmp, `${i}.zip`);
			fs.writeFileSync(zip, api.bytes(`/repos/${repo}/actions/artifacts/${a.id}/zip`));
			const dir = path.resolve(options.dir ?? ".", names.length === 1 ? "" : a.name);
			for (const entry of unzip(["-Z1", zip]).split("\n"))
				if (entry && !entry.endsWith("/") && fs.existsSync(path.join(dir, entry))) throw new Error(`${path.join(dir, entry)} already exists`);
			return { zip, dir };
		});
		for (const { zip, dir } of found) {
			fs.mkdirSync(dir, { recursive: true });
			unzip(["-q", zip, "-d", dir]);
		}
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

/**
 * Starts a workflow by hand. Gitea runs it whatever inputs it is given, so what GitHub refuses is refused here, against the
 * workflow's file on that ref.
 */
function dispatch({ api, repo, args: [ref], options }: Call): void {
	if (!ref) throw new Error("workflow run needs a workflow: its file or its name");
	const inputs: Record<string, string> = {};
	for (const field of (options["raw-field"] ?? []) as string[]) {
		const at = field.indexOf("=");
		if (at < 1) throw new Error(`--raw-field ${field}: not key=value`);
		inputs[field.slice(0, at)] = field.slice(at + 1);
	}
	const workflow = findWorkflow(api, repo, ref);
	const branch: string = options.ref ?? api.request("GET", `/repos/${repo}`).default_branch;
	const file = api.request("GET", `/repos/${repo}/contents/${workflow.path}?ref=${encodeURIComponent(branch)}`);
	// Loaded here: a call that is only passed on to gh needs no package.
	const { parse: parseYaml } = createRequire(import.meta.url)("yaml");
	const declared: Record<string, any> = parseYaml(Buffer.from(file.content, "base64").toString("utf8"))?.on?.workflow_dispatch?.inputs ?? {};
	const unexpected = Object.keys(inputs).filter((name) => !Object.hasOwn(declared, name));
	if (unexpected.length) throw new Error(`Unexpected inputs provided: ${JSON.stringify(unexpected)}`);
	for (const [name, input] of Object.entries(declared)) {
		if (!Object.hasOwn(inputs, name)) {
			if (input?.required && input.default === undefined) throw new Error(`Required input '${name}' not provided`);
		} else if (input?.type === "choice" && !(input.options ?? []).map(String).includes(inputs[name]))
			throw new Error(`'${inputs[name]}' is not one of ${name}'s options`);
	}
	const started = api.request("POST", `/repos/${repo}/actions/workflows/${encodeURIComponent(workflow.id)}/dispatches?return_run_details=true`, { ref: branch, inputs });
	console.error(`✓ Created workflow_dispatch event for ${workflow.id} at ${branch}`);
	console.log(started.html_url);
}

/** A request about one run; Gitea's own words say why it cannot. */
function act(call: Call, command: string, action: string, done: string): void {
	const run = find(call, command);
	call.api.request("POST", `/repos/${call.repo}/actions/runs/${run.id}/${action}`);
	console.error(`${done} run ${run.id}`);
}

export const runCommands: Record<string, Command> = {
	"run list": {
		args: 0,
		options: { ...JSON_OPTIONS, ...LIMIT, commit: { short: "c" }, branch: { short: "b" }, workflow: { short: "w" }, event: { short: "e" }, status: { short: "s" } },
		run: list,
	},
	"run view": { args: 1, options: { ...JSON_OPTIONS, log: { flag: true }, "log-failed": { flag: true }, attempt: { short: "a" }, job: { short: "j" } }, run: view },
	"run download": { args: 1, options: { name: { short: "n", many: true }, dir: { short: "D" } }, run: download },
	"workflow run": { args: 1, options: { "raw-field": { short: "f", many: true }, ref: { short: "r" } }, run: dispatch },
	"run rerun": {
		args: 1,
		options: { failed: { flag: true } },
		run: (call) => act(call, "rerun", call.options.failed ? "rerun-failed-jobs" : "rerun", "Requested rerun of"),
	},
	"run cancel": { args: 1, options: {}, run: (call) => act(call, "cancel", "cancel", "Requested cancel of") },
};
