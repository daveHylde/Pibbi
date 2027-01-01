/**
 * Everything issue-mark reads from and writes to the forge, through `forge`: the issue, its `on:<machine>` label, and on
 * GitHub the board's Status. No field is ever created. Also which issue a text or a shell command names.
 */
import { commandWords } from "../scripts/heavy-rewrite.ts";
import { isGitHub } from "../scripts/lib/forge-address.ts";

/** Runs `forge`; rejects with its own first line when it fails. */
export type Forge = (args: string[]) => Promise<string>;

export interface Issue {
	/** As `--repo` takes it: `owner/name` on GitHub, `host[:port]/owner/name` on Gitea. */
	repo: string;
	title: string;
	open: boolean;
	labels: string[];
}
export interface Ref {
	issue: number;
	/** Set where a URL or `--repo` named it: it may be another repo's than the checkout's. */
	repo?: string;
}
export const MARK = "on:";
/** What the Status of an issue someone works on is called, by the board. */
const WORKING = ["in progress", "doing"];
const MISSING = /could not resolve to an (issue|pull)|HTTP 404/i;

/** The issue of this checkout's repo, or of `repo`; undefined when it has none of this number. */
export async function readIssue(forge: Forge, n: number, repo?: string): Promise<Issue | undefined> {
	let out: string;
	try {
		out = await forge(["issue", "view", String(n), ...(repo ? ["--repo", repo] : []), "--json", "title,state,labels,url"]);
	} catch (error) {
		if (MISSING.test((error as Error).message)) return undefined;
		throw error;
	}
	const found = JSON.parse(out);
	const url = new URL(found.url);
	const at = url.pathname.split("/").slice(1);
	if (at.at(-2) !== "issues") return undefined; // a pull request of this number
	return { repo: repoOf(url), title: found.title, open: found.state === "OPEN", labels: found.labels.map((l: { name: string }) => l.name) };
}

/** The repo of an issue's URL, as `--repo` takes it. */
export function repoOf(url: URL): string {
	const name = url.pathname.split("/").slice(1, -2).join("/");
	return isGitHub(url.hostname) ? name : `${url.host}/${name}`;
}

/** The issue `text` is, and nothing else: `123`, `#123` or an issue's URL. */
export function onlyIssue(text: string): Ref | undefined {
	const [, bare, url, ofUrl] = /^\s*(?:#?(\d+)|(https?:\/\/[^\s<>()]+?\/issues\/(\d+))(?:[/?#]\S*)?)\s*$/.exec(text) ?? [];
	if (url) return { issue: Number(ofUrl), repo: repoOf(new URL(url)) };
	return bare ? { issue: Number(bare) } : undefined;
}

/** The options of `gh issue edit` without a value; `forge` has none on Gitea. */
const FLAGS = ["--remove-milestone", "--remove-parent", "--remove-type", "--help"];

/** The issues that `forge issue edit` (or `gh`) in this shell command puts `label` on, where its words say so literally. */
export function labelledIn(command: string, label: string): Ref[] {
	const found = new Map<string, Ref>();
	for (const words of commandWords(command)) {
		const at = words.findIndex((w, i) => /(^|\/)(forge|gh)$/.test(w ?? "") && words[i + 1] === "issue" && words[i + 2] === "edit");
		if (at < 0) continue;
		const args = words.slice(at + 3);
		const values: Record<string, (string | undefined)[]> = {};
		const refs: Ref[] = [];
		for (let i = 0; i < args.length; i++) {
			const [, long, ofLong, short, ofShort] = /^(?:(--[^=]+)(?:=([\s\S]*))?|(-\w)=?([\s\S]*))$/.exec(args[i] ?? "") ?? [];
			if (FLAGS.includes(long)) continue;
			const ref = onlyIssue(args[i] ?? "");
			if (long ?? short) (values[long ?? short] ??= []).push(ofLong ?? (ofShort || args[++i]));
			else if (ref) refs.push(ref);
		}
		const repos = [...(values["--repo"] ?? []), ...(values["-R"] ?? [])];
		if (repos.includes(undefined)) continue;
		if (!values["--add-label"]?.some((v) => v?.split(",").some((l) => l.trim() === label))) continue;
		for (const { issue, repo = repos.at(-1) } of refs) found.set(`${repo} ${issue}`, { issue, repo });
	}
	return [...found.values()];
}

const edit = (forge: Forge, repo: string, n: number, how: "add" | "remove", label: string) =>
	forge(["issue", "edit", String(n), "--repo", repo, `--${how}-label`, label]);

/** Puts the label on the issue, creating it where the repo lacks it. */
export async function addMark(forge: Forge, repo: string, n: number, label: string): Promise<void> {
	try {
		await edit(forge, repo, n, "add", label);
	} catch (error) {
		if (!/not found/i.test((error as Error).message)) throw error;
		const description = `A session on ${label.slice(MARK.length)} is working on it`;
		await forge(["label", "create", label, "--repo", repo, "--color", "5319e7", "--description", description]);
		await edit(forge, repo, n, "add", label);
	}
}

export async function removeMark(forge: Forge, repo: string, n: number, label: string): Promise<void> {
	try {
		await edit(forge, repo, n, "remove", label);
	} catch (error) {
		if (!/not found/i.test((error as Error).message)) throw error; // the label or the issue is gone: nothing to remove
	}
}

const graphql = async (forge: Forge, query: string, vars: Record<string, string | number>) => {
	const fields = Object.entries(vars).flatMap(([key, value]) => [typeof value === "number" ? "-F" : "-f", `${key}=${value}`]);
	return JSON.parse(await forge(["api", "graphql", ...fields, "-f", `query=${query}`]));
};

/**
 * Sets the issue's Status on the repo's board (its first open project), adding the issue where it is not on it. A no-op
 * on Gitea, whose boards `forge` does not cover, and where the repo has no board or the board no such Status.
 */
export async function setWorking(forge: Forge, repo: string, n: number): Promise<void> {
	if (repo.split("/").length > 2) return;
	const [owner, name] = repo.split("/");
	const query =
		"query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){" +
		"projectsV2(first:50,orderBy:{field:NUMBER,direction:ASC}){nodes{id closed field(name:\"Status\"){... on ProjectV2SingleSelectField{id options{id name}}}}} " +
		"issue(number:$n){id projectItems(first:50){nodes{id project{id}}}}}}";
	const { repository } = (await graphql(forge, query, { owner, name, n })).data;
	const board = repository.projectsV2.nodes.find((p: any) => !p.closed);
	const option = board?.field?.options?.find((o: any) => WORKING.includes(o.name.toLowerCase()));
	if (!option) return;
	let item: string | undefined = repository.issue.projectItems.nodes.find((i: any) => i.project?.id === board.id)?.id;
	if (!item) {
		const add = "mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}";
		item = (await graphql(forge, add, { project: board.id, content: repository.issue.id })).data.addProjectV2ItemById.item.id as string;
	}
	const set =
		"mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){updateProjectV2ItemFieldValue(" +
		"input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){projectV2Item{id}}}";
	await graphql(forge, set, { project: board.id, item, field: board.field.id, option: option.id });
}
