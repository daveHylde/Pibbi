/**
 * What the automatic retro may look at and file: the repos it covers (`pibbi.retroRepos`), which sessions ran in one of
 * them, and the refusal to name a private repo in a public one.
 */
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { agentDirPath, pibbiSettings } from "../extensions/settings-file.ts";
import { parseUrl } from "./lib/forge-address.ts";
import { originRepo } from "./work-order.ts";

/** Covered while `pibbi.retroRepos` is unset. */
const DEFAULT_REPOS = ["daveHylde/Pibbi"];
/** Where the retro's own model runs keep their session logs, under the agent directory's `sessions`. */
export const RETRO_SESSIONS = "retro-runs";

const agentDir = () => agentDirPath(process.env.PI_CODING_AGENT_DIR);
const lower = (text: string) => text.toLowerCase();
const nameOf = (repo: string) => lower(basename(repo));

export function coveredRepos(): { repos: string[]; unset: boolean } {
	let settings: Record<string, unknown> | undefined;
	try {
		settings = JSON.parse(readFileSync(join(agentDir(), "settings.json"), "utf8"));
	} catch {
		settings = undefined;
	}
	const set = pibbiSettings(settings).retroRepos;
	return Array.isArray(set) ? { repos: set.filter((r): r is string => typeof r === "string"), unset: false } : { repos: DEFAULT_REPOS, unset: true };
}

export const covers = (repos: string[], repo: string) => repos.some((r) => lower(r) === lower(repo));

export interface Origin {
	repo: string;
	owner: string;
	host: string;
}

/** Each directory is asked once per process: a verb lists the checkouts and scopes the sessions many times over. */
const origins = new Map<string, Origin | undefined>();

/** A checkout's repository as the stores name it, and where it is; none without an origin on a forge this machine knows. */
export function originOf(dir: string): Origin | undefined {
	if (!origins.has(dir)) origins.set(dir, askOrigin(dir));
	return origins.get(dir);
}

function askOrigin(dir: string): Origin | undefined {
	try {
		const url = spawnSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8", timeout: 60_000 }).stdout.trim();
		// a local path is no forge's, though it too ends in two names
		if (!parseUrl(url)) return undefined;
		const repo = originRepo(dir);
		const path = repo.split("/");
		return { repo, owner: path.at(-2)!, host: path.slice(0, -2).join("/") };
	} catch {
		return undefined;
	}
}

/** The primary checkouts under ~/repos, and those of a covered repo kept in the home directory itself (~/dotfiles). */
export function primaryCheckouts(): (Origin & { dir: string })[] {
	const root = join(homedir(), "repos");
	const dirs = (existsSync(root) ? readdirSync(root).sort() : []).map((entry) => join(root, entry));
	dirs.push(...coveredRepos().repos.map((repo) => join(homedir(), basename(repo))));
	return dirs.flatMap((dir) => {
		// a linked worktree has a `.git` file, the primary checkout a directory
		const origin = statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isDirectory() && originOf(dir);
		return origin ? [{ ...origin, dir }] : [];
	});
}

function firstLine(file: string): string {
	const fd = openSync(file, "r");
	try {
		const chunk = Buffer.alloc(64 * 1024);
		return chunk.subarray(0, readSync(fd, chunk)).toString("utf8").split("\n")[0];
	} finally {
		closeSync(fd);
	}
}

/** Whether a working directory is a covered repo's. A directory that is gone is a removed worktree, named `<repo>.<branch>`. */
export function coveredCwd(): (cwd: string) => boolean {
	const { repos } = coveredRepos();
	const names = new Set(repos.map(nameOf));
	const known = new Map<string, boolean>();
	return (cwd) => {
		let is = known.get(cwd);
		if (is === undefined) {
			const origin = existsSync(cwd) ? originOf(cwd) : undefined;
			const folder = /\/repos\/([^/]+)/.exec(cwd)?.[1] ?? basename(cwd);
			is = origin ? covers(repos, origin.repo) : !existsSync(cwd) && names.has(lower(folder.replace(/(?!^)\..*/, "")));
			known.set(cwd, is);
		}
		return is;
	};
}

/** Which of these sessions ran in a covered repo. A session with no log is in none, and so are the retro's own. */
export function coveredSessions(ids: Set<string>): Set<string> {
	const inScope = coveredCwd();
	const found = new Set<string>();
	const root = join(agentDir(), "sessions");
	for (const dir of existsSync(root) ? readdirSync(root) : []) {
		if (dir === RETRO_SESSIONS) continue;
		for (const name of readdirSync(join(root, dir))) {
			const id = /_([^_]+)\.jsonl$/.exec(name)?.[1];
			if (!id || !ids.has(id)) continue;
			try {
				if (inScope(String(JSON.parse(firstLine(join(root, dir, name))).cwd ?? ""))) found.add(id);
			} catch {
				// a torn header
			}
		}
	}
	return found;
}

/** Every tracked path of a checkout, its directories, their tails of two segments and more, and the file names. */
function pathsOf(dir: string | undefined): Set<string> {
	const out = new Set<string>();
	if (!dir) return out;
	const listed = spawnSync("git", ["-C", dir, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }).stdout ?? "";
	for (const file of listed.split("\0").filter(Boolean)) {
		const parts = lower(file).split("/");
		out.add(parts.at(-1)!);
		for (let from = 0; from < parts.length; from++) for (let to = from + 2; to <= parts.length; to++) out.add(parts.slice(from, to).join("/"));
	}
	return out;
}

const PATHLIKE = /[\w.@-]*(?:\/[\w.@-]+)+|[\w-][\w.-]*\.[a-z]\w{0,8}\b/gi;

/**
 * Why `text` may not be filed in `target`: it names a private repo, or a path or issue of one. Undefined when it may.
 * `isPrivate` is asked only about a repo the text seems to name; it says `unknown` when it cannot tell, and that counts
 * against the filing: as private for the repo named, as public for the target.
 */
export function privateMention(text: string, target: string, known: { repo: string; dir?: string }[], isPrivate: (repo: string) => boolean | undefined): string | undefined {
	const said = lower(text);
	const word = (name: string) => new RegExp(`(?<![\\w-])${name.replace(/[.\\+*?^$()[\]{}|]/g, "\\$&")}(?![\\w-])`).test(said);
	const paths = [...new Set((said.match(PATHLIKE) ?? []).map((p) => p.replace(/^(\.{1,2}\/|\/)+/, "").replace(/\.+$/, "")))];
	let own: Set<string> | undefined;
	let targetPrivate: boolean | undefined;
	for (const { repo, dir } of known) {
		if (lower(repo) === lower(target)) continue;
		const slug = lower(repo.split("/").slice(-2).join("/"));
		let what = said.includes(slug) ? repo : nameOf(repo) !== nameOf(target) && word(nameOf(repo)) ? nameOf(repo) : undefined;
		if (!what && paths.length) {
			const theirs = pathsOf(dir);
			own ??= pathsOf(known.find((k) => lower(k.repo) === lower(target))?.dir);
			const path = paths.find((p) => theirs.has(p) && !own!.has(p));
			if (path) what = `${path} of ${repo}`;
		}
		if (!what) continue;
		targetPrivate ??= isPrivate(target) === true;
		if (targetPrivate) return undefined;
		if (isPrivate(repo) !== false) return what;
	}
	return undefined;
}
