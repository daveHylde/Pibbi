/**
 * The reads Pibbi repeats most, on GitHub over REST: `gh` asks GraphQL for them, whose hourly quota every session of a
 * user shares and used up (#688). A call is answered here only when REST has all it asks for, in `gh`'s words; any other
 * goes to `gh` as it is. One difference: `autoMergeRequest` has no `enabledAt`, which REST does not say.
 */
import { spawnSync } from "node:child_process";
import { json, parse } from "./forge-gitea.ts";
import { squashMessage } from "./squash-message.ts";

type Fields = Record<string, (item: any) => unknown>;
/** Calls `gh api`; throws GhFailed when that fails. */
type Rest = (path: string, ...more: string[]) => any;

/** `gh` failed and has said why on stderr. */
class GhFailed extends Error {
	readonly status: number;
	constructor(status: number, said: string) {
		super(said);
		this.status = status;
	}
}

const upper = (word: string | null | undefined): string => (word ?? "").toUpperCase();
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const labels = (item: any) => item.labels.map((l: any) => ({ id: l.node_id, name: l.name, description: l.description ?? "", color: l.color }));

const ISSUE: Fields = {
	number: (i) => i.number,
	title: (i) => i.title,
	body: (i) => i.body ?? "",
	url: (i) => i.html_url,
	state: (i) => (i.pull_request?.merged_at ? "MERGED" : upper(i.state)),
	labels,
	createdAt: (i) => i.created_at,
	updatedAt: (i) => i.updated_at,
	closedAt: (i) => i.closed_at,
};

/** What each pull request in a list has. */
const LISTED: Fields = {
	...ISSUE,
	state: (p) => (p.merged_at ? "MERGED" : upper(p.state)),
	isDraft: (p) => p.draft,
	headRefName: (p) => p.head.ref,
	headRefOid: (p) => p.head.sha,
	baseRefName: (p) => p.base.ref,
	isCrossRepository: (p) => p.head.repo?.full_name !== p.base.repo.full_name,
	mergedAt: (p) => p.merged_at,
	autoMergeRequest: (p) =>
		p.auto_merge && {
			enabledBy: { login: p.auto_merge.enabled_by?.login },
			mergeMethod: upper(p.auto_merge.merge_method),
			commitHeadline: p.auto_merge.commit_title ?? "",
			commitBody: p.auto_merge.commit_message ?? "",
		},
};

const PULL: Fields = {
	...LISTED,
	changedFiles: (p) => p.changed_files,
	additions: (p) => p.additions,
	deletions: (p) => p.deletions,
	mergeable: (p) => (p.mergeable === true ? "MERGEABLE" : p.mergeable === false ? "CONFLICTING" : "UNKNOWN"),
	mergeStateStatus: (p) => upper(p.mergeable_state) || "UNKNOWN",
};

const REPO: Fields = {
	nameWithOwner: (r) => r.full_name,
	name: (r) => r.name,
	url: (r) => r.html_url,
	defaultBranchRef: (r) => ({ name: r.default_branch }),
};

// Checks.

const CHECK_NAMES = ["name", "state", "bucket", "link", "description", "startedAt", "completedAt"];
const CHECK: Fields = Object.fromEntries(CHECK_NAMES.map((name) => [name, (c) => c[name]]));
const BUCKETS: Record<string, string> = {
	SUCCESS: "pass",
	SKIPPED: "skipping",
	NEUTRAL: "skipping",
	ERROR: "fail",
	FAILURE: "fail",
	TIMED_OUT: "fail",
	ACTION_REQUIRED: "fail",
	STARTUP_FAILURE: "fail",
	CANCELLED: "cancel",
};
const bucket = (state: string): string => BUCKETS[state] ?? "pending";

const checkRuns = (rest: Rest, sha: string): any[] =>
	rest(`repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, "--paginate", "--slurp").flatMap((page: any) => page.check_runs);
const stateOf = (run: any): string => (run.status === "completed" ? upper(run.conclusion) : upper(run.status));

/** The newest check of each name, workflow and event, as `gh` counts them, and the commit statuses. */
function checks(rest: Rest, sha: string, runs: any[]): any[] {
	const names = runs.map((r) => r.name);
	const from = new Map<number, string>();
	// Which workflow a check is of takes one more call, needed only to tell checks of one name apart.
	if (new Set(names).size < names.length)
		for (const page of rest(`repos/{owner}/{repo}/actions/runs?head_sha=${sha}&per_page=100`, "--paginate", "--slurp"))
			for (const w of page.workflow_runs) from.set(w.check_suite_id, `${w.workflow_id} ${w.event}`);
	const newest = new Map<string, any>();
	for (const run of runs) {
		const key = `${run.name}\n${from.get(run.check_suite?.id) ?? run.app?.slug}`;
		const other = newest.get(key);
		if (!other || run.id > other.id) newest.set(key, run);
	}
	const statuses: any[] = rest(`repos/{owner}/{repo}/commits/${sha}/status?per_page=100`, "--paginate", "--slurp").flatMap((page: any) => page.statuses);
	return [
		...[...newest.values()].map((r) => ({ name: r.name, state: stateOf(r), link: r.details_url, description: r.output?.title ?? "", startedAt: r.started_at, completedAt: r.completed_at })),
		...statuses.map((s) => ({ name: s.context, state: upper(s.state), link: s.target_url, description: s.description ?? "", startedAt: s.created_at, completedAt: s.updated_at })),
	].map((c) => ({ ...c, bucket: bucket(c.state) }));
}

function prChecks(rest: Rest, number: string, options: Record<string, any>): void {
	const pr = rest(`repos/{owner}/{repo}/pulls/${number}`);
	const interval = Number(options.interval ?? 10);
	if (!(interval > 0)) throw new Error(`--interval ${options.interval}: not a positive number`);
	const has = (list: any[], wanted: string) => list.some((c) => c.bucket === wanted);
	let found: any[];
	for (;;) {
		const runs = checkRuns(rest, pr.head.sha);
		const seen = runs.map((r) => ({ bucket: bucket(stateOf(r)) }));
		// One call a look while checks run; the rest is read once it can end the watch.
		const over = !options.watch || !has(seen, "pending") || (options["fail-fast"] && has(seen, "fail"));
		if (over) {
			found = checks(rest, pr.head.sha, runs);
			if (!options.watch || !has(found, "pending") || (options["fail-fast"] && has(found, "fail"))) break;
		}
		sleep(interval * 1000);
	}
	if (!found.length) throw new Error(`no checks reported on the '${pr.head.ref}' branch`);
	if (json(found, CHECK, options)) return;
	for (const c of found) console.log([c.name, c.bucket, 0, c.link].join("\t"));
	// As gh: a cancelled check alone is no failure.
	process.exitCode = has(found, "fail") ? 1 : has(found, "pending") ? 8 : 0;
}

// The commands.

interface RestCommand {
	options: Record<string, { short?: string; flag?: boolean }>;
	/** What `--json` can ask for; the call goes to `gh` for any other field, and without `--json`. */
	fields?: Fields;
	/** Whether REST can answer this call. */
	takes?(options: Record<string, any>): boolean;
	/** 1: names an issue or a pull request, by number or URL. */
	args: 0 | 1;
	run(rest: Rest, number: string, options: Record<string, any>): void;
}

const JSON_ONLY = { json: {}, jq: { short: "q" } };
const view = (at: string, fields: Fields): RestCommand => ({
	options: JSON_ONLY,
	fields,
	args: at.endsWith("/") ? 1 : 0,
	run: (rest, number, options) => void json(rest(`repos/{owner}/{repo}${at}${number}`), fields, options),
});

const COMMANDS: Record<string, RestCommand> = {
	"repo view": view("", REPO),
	"issue view": view("/issues/", ISSUE),
	"pr view": view("/pulls/", PULL),
	"pr list": {
		options: { ...JSON_ONLY, state: { short: "s" }, limit: { short: "L" } },
		fields: LISTED,
		takes: ({ state = "open", limit = "30" }) => state === "open" && /^\d+$/.test(limit) && +limit >= 1 && +limit <= 100,
		args: 0,
		run: (rest, _, options) => void json(rest(`repos/{owner}/{repo}/pulls?state=open&per_page=${options.limit ?? 30}`), LISTED, options),
	},
	"pr checks": {
		options: { ...JSON_ONLY, watch: { flag: true }, "fail-fast": { flag: true }, interval: { short: "i" } },
		takes: ({ json: wanted, watch, jq }) => (wanted === undefined ? jq === undefined : !watch && covers(CHECK, wanted)),
		args: 1,
		run: prChecks,
	},
	"pr update-branch": {
		options: {},
		args: 1,
		run(rest, number) {
			try {
				rest(`repos/{owner}/{repo}/pulls/${number}/update-branch`, "-X", "PUT");
			} catch (error) {
				if (!(error instanceof GhFailed && /no new commits on the base branch/i.test(error.message))) throw error;
				console.log("PR branch already up-to-date");
				return;
			}
			console.log("PR branch updated");
		},
	},
	// Not one of gh's: what the ready gate gives a squash merge.
	"pr squash-message": {
		options: {},
		args: 1,
		run(rest, number) {
			const commits = rest(`repos/{owner}/{repo}/pulls/${number}/commits?per_page=100`, "--paginate", "--slurp").flat();
			console.log(squashMessage(rest(`repos/{owner}/{repo}/pulls/${number}`), commits.map((c: any) => ({ message: c.commit.message, parents: c.parents }))));
		},
	},
};

const covers = (fields: Fields, wanted: string): boolean => wanted.split(",").every((name) => Object.hasOwn(fields, name));

/** Answers `args` over REST; false when they are for `gh`. */
export function runGitHubRest(args: string[]): boolean {
	const name = args.slice(0, 2).join(" ");
	if (!Object.hasOwn(COMMANDS, name)) return false;
	const command = COMMANDS[name];
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(name, command.options, args.slice(2));
	} catch {
		return false; // an option of gh's own, or a mistake gh explains
	}
	const { options } = parsed;
	const [, url, number = ""] = /^(?:#?|(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/(?:pull|issues)\/)(\d+)$/.exec(parsed.args[0] ?? "") ?? [];
	if (parsed.args.length !== command.args || (command.args && !number)) return false;
	if (command.fields && (options.json === undefined || !covers(command.fields, options.json))) return false;
	if (command.takes && !command.takes(options)) return false;

	const repo = options.repo ?? url;
	const rest: Rest = (path, ...more) => {
		const done = spawnSync("gh", ["api", path, ...more], {
			env: repo ? { ...process.env, GH_REPO: repo } : process.env,
			stdio: ["ignore", "pipe", "pipe"],
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		});
		if ((done.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw new Error("gh is not installed: https://cli.github.com");
		if (done.error) throw done.error;
		if (done.status !== 0) throw new GhFailed(done.status ?? 1, done.stderr.trim());
		return JSON.parse(done.stdout);
	};
	try {
		command.run(rest, number, options);
	} catch (error) {
		// gh's own words, without a prefix, and nothing where it said nothing: callers show the last line.
		if ((error as Error).message) console.error((error as Error).message);
		process.exitCode = error instanceof GhFailed ? error.status : 1;
	}
	return true;
}
