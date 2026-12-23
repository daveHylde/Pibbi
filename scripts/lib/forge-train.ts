/**
 * What the merge train and the ready gate ask that no `forge` command covers. On Gitea, the two `gh api` paths they call:
 * the repository (whether auto-merge is on) and a pull request's files, in GitHub's shape. And `forge pr work-issues`,
 * which answers the same on both forges: pr-lib.sh's `work_issues` says what it lists.
 */
import { spawnSync } from "node:child_process";
import type { Api, Command } from "./forge-gitea.ts";
import { HttpError, printJson } from "./forge-gitea.ts";
import { linkFields } from "./forge-links.ts";
import { closing } from "./forge-prs.ts";

/**
 * A pull request's files with what GitHub's REST API says of each and Gitea's does not: the hunks, and the blob for a
 * file without any. Both come from the diff, which lists the files in the same order.
 */
function files(api: Api, repo: string, number: string): unknown[] {
	const listed = [...api.all(`/repos/${repo}/pulls/${number}/files`)];
	const sections = api.text(`/repos/${repo}/pulls/${number}.diff`).split(/^(?=diff --git )/m).filter(Boolean);
	// coverage-ignore: both come from one diff; a mismatch would give a file another's hunks
	if (sections.length !== listed.length) throw new Error(`#${number}: its diff has ${sections.length} files, its file list ${listed.length}`);
	return listed.map((f, i) => {
		const hunks = sections[i].search(/^@@/m);
		return {
			filename: f.filename,
			previous_filename: f.previous_filename || undefined,
			status: f.status,
			sha: /^index [0-9a-f]+\.\.([0-9a-f]+)/m.exec(sections[i])?.[1] ?? "",
			...(hunks >= 0 && { patch: sections[i].slice(hunks).replace(/\n$/, "") }),
		};
	});
}

export const trainCommands: Record<string, Command> = {
	api: {
		args: 1,
		options: { jq: { short: "q" }, paginate: { flag: true } },
		run({ api, repo, args: [at = ""], options }) {
			const [, name, number] = /^repos\/([^/]+\/[^/]+?)(?:\/pulls\/(\d+)\/files(?:\?per_page=\d+)?)?$/.exec(at) ?? [];
			if (name?.toLowerCase() !== repo.toLowerCase()) throw new Error(`\`forge api ${at}\` is not covered on Gitea`);
			// Every Gitea repository can merge once the checks succeed.
			printJson(number ? files(api, repo, number) : { allow_auto_merge: true }, options.jq);
		},
	},
	"pr work-issues": {
		args: Infinity,
		options: {},
		run({ api, repo, args }) {
			const parent = linkFields(api, repo).parent;
			const here = (url: string) => url.toLowerCase().includes(`/${repo.toLowerCase()}/issues/`);
			for (const { pr, n } of pairs(args)) {
				const found = new Set<number>();
				const add = (issue: any) => {
					found.add(issue.number);
					const spec = parent(issue) as any;
					if (spec) found.add(spec.number);
				};
				const read = (number: number) => api.request("GET", `/repos/${repo}/issues/${number}`);
				const pull = api.request("GET", `/repos/${repo}/pulls/${pr}`);
				if (n !== undefined) {
					try {
						const issue = read(n);
						if (!issue.pull_request) add(issue);
					} catch (error) {
						if (!(error instanceof HttpError && error.status === 404)) throw error; // no issue has the number
					}
				}
				for (const ref of closing(api, repo, pull)) if (here(ref.url)) add(read(ref.number));
				console.log(`${pr} ${[...found].join(" ")}`);
			}
		},
	},
};

/** `PR BRANCH`, as often as said: each PR with the issue number its branch starts with. */
function pairs(args: string[]): { pr: number; n: number | undefined }[] {
	if (args.length % 2 || !args.every((a, i) => i % 2 || /^\d+$/.test(a))) throw new Error("usage: forge pr work-issues <pr> <branch>...");
	return Array.from({ length: args.length / 2 }, (_, i) => {
		const n = /(?:^|\/)(\d{1,9})-/.exec(args[2 * i + 1])?.[1];
		return { pr: Number(args[2 * i]), n: n === undefined ? undefined : Number(n) };
	});
}

interface Nodes {
	number: number;
	repository: { nameWithOwner: string };
}

/** One query. A number that is no issue answers null, and gh exits 1 with the rest of the data, which counts. */
export function githubWorkIssues(args: string[]): void {
	const prs = pairs(args);
	const aliases = [
		...prs.map(({ pr }) => `p${pr}:pullRequest(number:${pr}){closingIssuesReferences(first:20){nodes{number repository{nameWithOwner} parent{number repository{nameWithOwner}}}}}`),
		...[...new Set(prs.flatMap(({ n }) => (n === undefined ? [] : [n])))].sort((a, b) => a - b).map((n) => `i${n}:issue(number:${n}){number parent{number repository{nameWithOwner}}}`),
	];
	const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner ${aliases.join(" ")}}}`;
	const done = spawnSync("gh", ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`], {
		stdio: ["ignore", "pipe", "inherit"],
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	const found = done.stdout?.trim() ? JSON.parse(done.stdout).data?.repository : undefined;
	if (!found) throw new Error("no data");
	const here = (i: Nodes | null | undefined) => (i?.repository.nameWithOwner.toLowerCase() === found.nameWithOwner.toLowerCase() ? i!.number : undefined);
	for (const { pr, n } of prs) {
		const issue = n === undefined ? undefined : found[`i${n}`];
		const list = [issue?.number, here(issue?.parent), ...(found[`p${pr}`]?.closingIssuesReferences.nodes ?? []).flatMap((c: any) => [here(c), here(c.parent)])];
		console.log(`${pr} ${[...new Set(list.filter((i) => i != null))].join(" ")}`);
	}
}
