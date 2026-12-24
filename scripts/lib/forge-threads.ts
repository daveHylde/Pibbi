/**
 * The named thread commands on GitHub, which only its GraphQL offers: `gh api graphql` with today's queries, answering as
 * on Gitea (forge-prs.ts).
 */
import { readFileSync } from "node:fs";
import { parse, printJson } from "./forge-gitea.ts";
import { spawnGh } from "./forge-spawn.ts";

const LIST = `query($owner:String!,$name:String!,$pr:Int!,$endCursor:String){
  repository(owner:$owner,name:$name){ pullRequest(number:$pr){ reviewThreads(first:100,after:$endCursor){
    pageInfo{ hasNextPage endCursor }
    nodes{ id isResolved isOutdated path line comments(first:100){ nodes{ databaseId author{login} body } } } } } } }`;
const REPLY = "mutation($id:ID!,$body:String!){ addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){ comment{ url } } }";
const RESOLVE = "mutation($id:ID!){ resolveReviewThread(input:{threadId:$id}){ thread{ isResolved } } }";

const OPTIONS = {
	"pr threads": { all: { flag: true }, jq: { short: "q" } },
	"pr reply": { body: { short: "b" }, "body-file": { short: "F" } },
	"pr resolve": {},
};

export const isThreadCommand = (args: string[]): boolean => Object.hasOwn(OPTIONS, args.slice(0, 2).join(" "));

export async function runGitHubThreads(args: string[]): Promise<void> {
	const name = args.slice(0, 2).join(" ") as keyof typeof OPTIONS;
	const { args: [ref], options } = parse(name, OPTIONS[name], args.slice(2));
	if (!ref) throw new Error(`forge ${name} needs ${name === "pr threads" ? "the pull request's number or URL" : "a thread id"}`);
	const url = /^(https?:\/\/.+)\/pull\/(\d+)/.exec(ref);
	const repo = options.repo ?? url?.[1];
	const gh = (...more: string[]) =>
		new Promise<string>((resolve) => {
			let out = "";
			const env = repo ? { ...process.env, GH_REPO: repo } : process.env;
			const child = spawnGh(["api", "graphql", ...more], { env, stdio: ["ignore", "pipe", "inherit"] }, (code) => (code === 0 ? resolve(out) : process.exit(code)));
			child.stdout!.setEncoding("utf8").on("data", (data) => (out += data));
		});
	if (name === "pr threads") {
		const lines = await gh("--paginate", "-F", "owner={owner}", "-F", "name={repo}", "-F", `pr=${url?.[2] ?? ref}`, "-f", `query=${LIST}`, "--jq", ".data.repository.pullRequest.reviewThreads.nodes[]");
		const all = lines.split("\n").filter(Boolean).map((line) => JSON.parse(line)).map((t) => ({ ...t, comments: t.comments.nodes }));
		printJson(options.all ? all : all.filter((t) => !t.isResolved), options.jq);
		return;
	}
	// -f for the id and the body: -F would read a value starting with @ from a file.
	const more = [];
	if (name === "pr reply") {
		const body = options["body-file"] === undefined ? options.body : readFileSync(options["body-file"] === "-" ? 0 : options["body-file"], "utf8");
		if (!body) throw new Error("forge pr reply needs --body or --body-file");
		more.push("-f", `body=${body}`);
	}
	process.stdout.write(await gh("-f", `query=${name === "pr reply" ? REPLY : RESOLVE}`, "-f", `id=${ref}`, ...more));
}
