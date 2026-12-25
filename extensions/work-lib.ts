/**
 * Everything `/work` reads from and writes to the forge, through `forge`: the issue, its `on:<machine>` label, on GitHub
 * the board's Status, and the open issues by Priority. No field is ever created, and Priority is only read.
 */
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
export interface Listed {
	number: number;
	title: string;
	priority: string | undefined;
}

export const MARK = "on:";
const PRIORITIES = ["Urgent", "High", "Medium", "Low"];
/** What the Status of an issue someone works on is called, by the board. */
const WORKING = ["in progress", "doing"];
const MISSING = /could not resolve to an (issue|pull)|HTTP 404/i;

/** The issue, or undefined when the repo has none of this number. */
export async function readIssue(forge: Forge, n: number): Promise<Issue | undefined> {
	let out: string;
	try {
		out = await forge(["issue", "view", String(n), "--json", "title,state,labels,url"]);
	} catch (error) {
		if (MISSING.test((error as Error).message)) return undefined;
		throw error;
	}
	const found = JSON.parse(out);
	const url = new URL(found.url);
	const at = url.pathname.split("/").slice(1);
	if (at.at(-2) !== "issues") return undefined; // a pull request of this number
	const name = at.slice(0, -2).join("/");
	const repo = isGitHub(url.hostname) ? name : `${url.host}/${name}`;
	return { repo, title: found.title, open: found.state === "OPEN", labels: found.labels.map((l: { name: string }) => l.name) };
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

// `gh` fills in {owner} and {repo} only in an -F field.
const graphql = async (forge: Forge, query: string, vars: Record<string, string | number>, more: string[] = []) => {
	const fields = Object.entries(vars).flatMap(([key, value]) => [typeof value === "number" || /^\{(owner|repo)\}$/.test(value) ? "-F" : "-f", `${key}=${value}`]);
	return JSON.parse(await forge(["api", "graphql", ...more, ...fields, "-f", `query=${query}`]));
};

const BOARDS = "projectsV2(first:50,orderBy:{field:NUMBER,direction:ASC})";

/**
 * Sets the issue's Status on the repo's board (its first open project), adding the issue where it is not on it. A no-op
 * on Gitea, whose boards `forge` does not cover, and where the repo has no board or the board no such Status.
 */
export async function setWorking(forge: Forge, repo: string, n: number): Promise<void> {
	if (repo.split("/").length > 2) return;
	const [owner, name] = repo.split("/");
	const query =
		"query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){" +
		`${BOARDS}{nodes{id closed field(name:"Status"){... on ProjectV2SingleSelectField{id options{id name}}}}} ` +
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

interface Open extends Listed {
	createdAt: string;
	labels: string[];
	blocked: boolean;
}

async function giteaOpen(forge: Forge): Promise<Open[]> {
	const out = await forge(["issue", "list", "--state", "open", "--limit", "1000", "--json", "number,title,createdAt,labels,blockedBy"]);
	return JSON.parse(out).map((i: any) => {
		const labels: string[] = i.labels.map((l: any) => l.name);
		const priority = PRIORITIES.find((p) => labels.some((l) => l.toLowerCase() === `priority:${p.toLowerCase()}`));
		return { number: i.number, title: i.title, createdAt: i.createdAt, labels, priority, blocked: i.blockedBy.nodes.some((b: any) => b.state === "OPEN") };
	});
}

async function githubOpen(forge: Forge): Promise<Open[]> {
	const query =
		"query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){" +
		`${BOARDS}{nodes{id closed}} issues(first:100,after:$endCursor,states:OPEN){pageInfo{hasNextPage endCursor} nodes{` +
		"number title createdAt labels(first:50){nodes{name}} blockedBy(first:50){nodes{state}} " +
		"issueFieldValues(first:50){nodes{... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name}}}}} " +
		'projectItems(first:50){nodes{project{id} fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}}';
	const pages: any[] = await graphql(forge, query, { owner: "{owner}", name: "{repo}" }, ["--paginate", "--slurp"]);
	return pages.flatMap(({ data: { repository } }) => {
		const board = repository.projectsV2.nodes.find((p: any) => !p.closed)?.id;
		return repository.issues.nodes.map((i: any) => {
			// An issue field's Priority wins over the project field's, as in the work order.
			const own = i.issueFieldValues.nodes.find((v: any) => v.field?.name === "Priority")?.name;
			const name = own ?? i.projectItems.nodes.find((p: any) => p.project?.id === board)?.fieldValueByName?.name;
			return {
				number: i.number,
				title: i.title,
				createdAt: i.createdAt,
				labels: i.labels.nodes.map((l: any) => l.name),
				priority: PRIORITIES.find((p) => p === name),
				blocked: i.blockedBy.nodes.some((b: any) => b.state === "OPEN"),
			};
		});
	});
}

/** The open issues nobody has and nothing blocks: by Priority, then oldest first. */
export async function openIssues(forge: Forge): Promise<Listed[]> {
	const gitea = (await forge(["repo", "gitea"])).trim();
	const rank = (p: string | undefined) => (p ? PRIORITIES.indexOf(p) : PRIORITIES.length);
	return (gitea ? await giteaOpen(forge) : await githubOpen(forge))
		.filter((i) => !i.blocked && !i.labels.some((l) => l.startsWith(MARK)))
		.sort((a, b) => rank(a.priority) - rank(b.priority) || a.createdAt.localeCompare(b.createdAt));
}
