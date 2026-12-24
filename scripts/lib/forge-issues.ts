/**
 * `forge issue …` and `forge label …` on Gitea. Gitea ignores a label it does not know and knows names by their case, so
 * labels are looked up here first; its own label filter means "any of", so a list is filtered here to mean "all of". An
 * issue has at most one Priority: a label `priority:…`, which Gitea does not keep exclusive (only names with a slash are).
 */
import { readFileSync } from "node:fs";
import { type Api, type Call, type Command, HttpError, json, type Option } from "./forge-gitea.ts";
import { editLinks, linkFields, newLinks } from "./forge-links.ts";

const lower = (s: string) => s.toLowerCase();
/** A list option's values, each of which may be a comma list. */
export const values = (option: string[] | undefined) => (option ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);

export const me = (api: Api, logins: string[]) => logins.map((login) => (login === "@me" ? (api.request("GET", "/user").login as string) : login));

export function body({ options }: Call): string | undefined {
	const file = options["body-file"];
	return file === undefined ? options.body : readFileSync(file === "-" ? 0 : file, "utf8");
}

/** The repository's labels and its organisation's. */
function labels(api: Api, repo: string): any[] {
	const found = [...api.all(`/repos/${repo}/labels`)];
	try {
		found.push(...api.all(`/orgs/${repo.split("/")[0]}/labels`));
	} catch (error) {
		if (!(error instanceof HttpError && error.status === 404)) throw error; // 404: a user's repository
	}
	return found;
}

const named = (known: any[], name: string) => known.find((l) => l.name === name) ?? known.find((l) => lower(l.name) === lower(name));

/** The ids of these labels; one that does not exist is an error, before anything is changed. */
export function labelIds(api: Api, repo: string, names: string[]): number[] {
	if (!names.length) return [];
	const known = labels(api, repo);
	return names.map((name) => {
		const label = named(known, name);
		if (!label) throw new Error(`label "${name}" not found in ${repo}`);
		return label.id;
	});
}

const isPriority = (name: string) => /^priority:(urgent|high|medium|low)$/i.test(name);

/** The Priority among these label names, at most one. */
function priority(names: string[]): string | undefined {
	const found = [...new Set(names.filter(isPriority).map(lower))];
	if (found.length > 1) throw new Error(`an issue has one Priority, not ${found.join(" and ")}`);
	return found[0];
}

/** The issue a call names, by number or URL, as its API path. */
function issuePath({ repo, args }: Call): string {
	const [ref] = args;
	if (ref === undefined) throw new Error("say which issue number or URL");
	const number = /^(?:#?|https?:\/\/.*\/(?:issues|pulls)\/)(\d+)$/.exec(ref)?.[1];
	if (!number) throw new Error(`not an issue number or URL: ${ref}`);
	return `/repos/${repo}/issues/${number}`;
}

export const label = (l: any) => ({ name: l.name, description: l.description, color: l.color });
export const user = (u: any) => ({ login: u.login });

export function issueFields(api: Api, repo: string): Record<string, (issue: any) => unknown> {
	return {
		...linkFields(api, repo),
		number: (i) => i.number,
		title: (i) => i.title,
		body: (i) => i.body,
		state: (i) => i.state.toUpperCase(),
		url: (i) => i.html_url,
		author: (i) => user(i.user),
		labels: (i) => i.labels.map(label),
		assignees: (i) => (i.assignees ?? []).map(user),
		createdAt: (i) => i.created_at,
		updatedAt: (i) => i.updated_at,
		closedAt: (i) => i.closed_at,
		comments: (i) =>
			comments(api, `/repos/${repo}/issues/${i.number}`).map((c) => ({ id: String(c.id), author: user(c.user), body: c.body, createdAt: c.created_at, url: c.html_url })),
	};
}

/** Gitea gives all comments at once: the endpoint takes no page. */
const comments = (api: Api, path: string): any[] => api.request("GET", `${path}/comments`);

export const BODY: Record<string, Option> = { body: { short: "b" }, "body-file": { short: "F" } };
export const JSON_OPTIONS: Record<string, Option> = { json: {}, jq: { short: "q" } };
export const LIMIT: Record<string, Option> = { limit: { short: "L" } };

const comment = (call: Call, path: string, text: string) => call.api.request("POST", `${path}/comments`, { body: text });

/** `--comment` of a close or reopen, posted once the state has changed: one Gitea refuses then leaves none behind. */
export function commentAfter({ api, options }: Call, path: string, changed: string): void {
	if (options.comment === undefined) return;
	try {
		api.request("POST", `${path}/comments`, { body: options.comment });
	} catch (error) {
		throw new Error(`${changed}, but the comment was not posted: ${(error as Error).message}`);
	}
}

function setState(call: Call, state: "open" | "closed"): void {
	const path = issuePath(call);
	const issue = call.api.request("PATCH", path, { state });
	commentAfter(call, path, `#${issue.number} is ${state}`);
	console.error(`${state === "open" ? "Reopened" : "Closed"} issue #${issue.number} (${issue.title})`);
}

export const issueCommands: Record<string, Command> = {
	"issue create": {
		args: 0,
		options: { title: { short: "t" }, ...BODY, label: { short: "l", many: true }, assignee: { short: "a", many: true }, parent: {}, "blocked-by": { many: true } },
		run(call) {
			const { api, repo, options } = call;
			if (!options.title) throw new Error("issue create needs --title");
			const names = values(options.label);
			priority(names);
			const ids = labelIds(api, repo, names);
			const links = newLinks(api, repo, body(call) ?? "", options.parent, values(options["blocked-by"]));
			const issue = api.request("POST", `/repos/${repo}/issues`, {
				title: options.title,
				body: links.body,
				labels: ids,
				assignees: me(api, values(options.assignee)),
			});
			// The issue exists from here on: its URL is said whatever becomes of its links.
			console.log(issue.html_url);
			try {
				links.link(issue);
			} catch (error) {
				throw new Error(`#${issue.number} was created, but not linked: ${(error as Error).message}`);
			}
		},
	},
	"issue view": {
		args: 1,
		options: { ...JSON_OPTIONS, comments: { short: "c", flag: true } },
		run(call) {
			const { api, repo, options } = call;
			const path = issuePath(call);
			const issue = api.request("GET", path);
			if (json(issue, issueFields(api, repo), options)) return;
			if (options.comments) {
				for (const c of comments(api, path)) console.log(`author:\t${c.user.login}\n--\n${c.body}\n--`);
				return;
			}
			const head = {
				title: issue.title,
				state: issue.state.toUpperCase(),
				author: issue.user.login,
				labels: issue.labels.map((l: any) => l.name).join(", "),
				comments: issue.comments,
				assignees: (issue.assignees ?? []).map((u: any) => u.login).join(", "),
				number: issue.number,
			};
			console.log(`${Object.entries(head).map(([k, v]) => `${k}:\t${v}`).join("\n")}\n--\n${issue.body}`);
		},
	},
	"issue list": {
		args: 0,
		options: { ...JSON_OPTIONS, ...LIMIT, state: { short: "s" }, label: { short: "l", many: true }, search: { short: "S" } },
		run({ api, repo, options }) {
			const state = options.state ?? "open";
			if (!["open", "closed", "all"].includes(state)) throw new Error(`--state ${state}: not covered on Gitea`);
			const wanted = values(options.label).map(lower);
			// Of GitHub's search language: words, all of which must be there, and `in:title`.
			const terms: string[] = (options.search ?? "").split(/\s+/).filter(Boolean);
			const qualifier = terms.find((t) => /^-?[a-z-]+:\S/i.test(t) && t !== "in:title");
			if (qualifier) throw new Error(`--search: ${qualifier} is not covered on Gitea`);
			const words = terms.filter((t) => t !== "in:title").map(lower);
			const matches = (issue: any) => {
				const has = issue.labels.map((l: any) => lower(l.name));
				const text = lower(terms.includes("in:title") ? issue.title : `${issue.title}\n${issue.body}`);
				return wanted.every((name) => has.includes(name)) && words.every((word) => text.includes(word));
			};
			const found = take(api.all(`/repos/${repo}/issues?type=issues&state=${state}`), options, matches);
			if (json(found, issueFields(api, repo), options)) return;
			for (const i of found) console.log([i.number, i.state.toUpperCase(), i.title, i.labels.map((l: any) => l.name).join(", "), i.updated_at].join("\t"));
		},
	},
	"issue edit": {
		args: 1,
		options: {
			title: { short: "t" },
			...BODY,
			"add-label": { many: true },
			"remove-label": { many: true },
			"add-assignee": { many: true },
			"remove-assignee": { many: true },
			"add-blocked-by": { many: true },
			"remove-blocked-by": { many: true },
			"add-sub-issue": { many: true },
			"remove-sub-issue": { many: true },
		},
		run(call) {
			const { api, repo, options } = call;
			const path = issuePath(call);
			const added = values(options["add-label"]);
			const ranked = priority(added);
			const add = labelIds(api, repo, added);
			const remove = labelIds(api, repo, values(options["remove-label"]));
			const change: Record<string, unknown> = {};
			if (options.title !== undefined) change.title = options.title;
			const assign = me(api, values(options["add-assignee"]));
			const unassign = me(api, values(options["remove-assignee"]));
			let issue = api.request("GET", path);
			const listed = (name: string) => (options[name] ? values(options[name]) : undefined);
			const wanted = {
				addBlockedBy: listed("add-blocked-by"),
				removeBlockedBy: listed("remove-blocked-by"),
				addSubIssue: listed("add-sub-issue"),
				removeSubIssue: listed("remove-sub-issue"),
			};
			const linked = Object.values(wanted).some(Boolean);
			const links = editLinks(api, repo, issue, wanted, body(call));
			if (links.body !== undefined) change.body = links.body;
			// The Priority it had goes when another is set.
			const stale: number[] = ranked ? issue.labels.filter((l: any) => isPriority(l.name) && lower(l.name) !== ranked).map((l: any) => l.id) : [];
			if (assign.length || unassign.length) {
				const now: string[] = (issue.assignees ?? []).map((u: any) => u.login);
				change.assignees = [...new Set([...now, ...assign])].filter((login) => !unassign.includes(login));
			}
			if (Object.keys(change).length) issue = api.request("PATCH", path, change);
			else if (!add.length && !remove.length && !linked) throw new Error("issue edit: nothing to change");
			links.link();
			if (add.length) api.request("POST", `${path}/labels`, { labels: add });
			for (const id of [...remove, ...stale]) api.request("DELETE", `${path}/labels/${id}`);
			console.log(issue.html_url);
		},
	},
	"issue comment": {
		args: 1,
		options: BODY,
		run(call) {
			const path = issuePath(call);
			const text = body(call);
			if (!text) throw new Error("issue comment needs --body or --body-file");
			console.log(comment(call, path, text).html_url);
		},
	},
	"issue close": {
		args: 1,
		options: { comment: { short: "c" }, reason: { short: "r" } },
		run(call) {
			// Gitea keeps no reason: only the one that closing means anyway is accepted.
			const { reason } = call.options;
			if (reason !== undefined && reason !== "completed") throw new Error(`--reason ${reason}: not covered on Gitea`);
			setState(call, "closed");
		},
	},
	"issue reopen": { args: 1, options: { comment: { short: "c" } }, run: (call) => setState(call, "open") },
	"label create": {
		args: 1,
		options: { color: { short: "c" }, description: { short: "d" }, force: { short: "f", flag: true } },
		run({ api, repo, args: [name], options }) {
			if (!name) throw new Error("label create needs a name");
			const existing = named([...api.all(`/repos/${repo}/labels`)], name);
			if (existing && !options.force) throw new Error(`label "${existing.name}" already exists; use --force to update its color and description`);
			const color = options.color === undefined ? undefined : `#${options.color.replace(/^#/, "")}`;
			const change = { color, description: options.description };
			if (existing) api.request("PATCH", `/repos/${repo}/labels/${existing.id}`, change);
			else api.request("POST", `/repos/${repo}/labels`, { ...change, name, color: color ?? "#ededed" });
			console.error(`Label "${name}" ${existing ? "updated" : "created"} in ${repo}`);
		},
	},
	"label list": {
		args: 0,
		options: { ...JSON_OPTIONS, ...LIMIT, search: { short: "S" } },
		run({ api, repo, options }) {
			const search = lower(options.search ?? "");
			const found = take(labels(api, repo)[Symbol.iterator](), options, (l) => lower(`${l.name}\n${l.description}`).includes(search));
			if (json(found, { name: (l) => l.name, description: (l) => l.description, color: (l) => l.color }, options)) return;
			for (const l of found) console.log(`${l.name}\t${l.description}\t#${l.color}`);
		},
	},
};

/** The first `--limit` (30, as gh) that match. */
export function take(items: Iterable<any>, options: Record<string, any>, matches: (item: any) => boolean): any[] {
	const limit = Number(options.limit ?? 30);
	if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit ${options.limit}: not a positive number`);
	const found: any[] = [];
	for (const item of items) {
		if (matches(item) && found.push(item) === limit) break;
	}
	return found;
}
