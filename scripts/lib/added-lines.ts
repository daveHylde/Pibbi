/**
 * Lines a branch adds against its fork from origin/main: committed, uncommitted and untracked.
 * Shared by the added-line checks (diff-coverage.ts, changelog-verified.ts). Ported from Jobbi.
 */
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type AddedLine = { file: string; line: number; text: string };

const git = (root: string, ...args: string[]) =>
	execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 30 });

function tryGit(root: string, ...args: string[]): string | null {
	try {
		return git(root, ...args);
	} catch {
		return null;
	}
}

/** `{ root, base }` of the repo around `cwd`, or null outside git or without origin/main. */
export function forkPoint(cwd = process.cwd()): { root: string; base: string } | null {
	const root = tryGit(cwd, "rev-parse", "--show-toplevel")?.trim();
	if (!root || tryGit(root, "rev-parse", "--verify", "--quiet", "origin/main") === null) return null;
	const base = tryGit(root, "merge-base", "origin/main", "HEAD")?.trim();
	return base ? { root, base } : null;
}

/** Added lines in diff order for files `keep` accepts. Throws when the diff cannot be read, so a check fails closed. */
export function addedLines(root: string, base: string, keep: (file: string) => boolean): AddedLine[] {
	const added: AddedLine[] = [];
	let file: string | null = null;
	let line = 0;
	for (const raw of git(root, "diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base).split("\n")) {
		if (raw.startsWith("+++ ")) file = raw === "+++ /dev/null" ? null : raw.slice(6);
		else if (raw.startsWith("@@")) line = Number(/\+(\d+)/.exec(raw)![1]);
		else if (raw.startsWith("+") && file && keep(file)) added.push({ file, line: line++, text: raw.slice(1) });
		else if (raw.startsWith("+")) line++;
	}
	for (const path of git(root, "ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean)) {
		if (!keep(path) || !lstatSync(join(root, path)).isFile()) continue;
		readFileSync(join(root, path), "utf8")
			.split("\n")
			.forEach((text, i) => added.push({ file: path, line: i + 1, text }));
	}
	return added;
}

/** `path` as it was at `base`, or null when it was not there. */
export const fileAt = (root: string, base: string, path: string) => tryGit(root, "show", `${base}:${path}`);

/** The files directly in `dir` as it was at `base`. */
export const filesAt = (root: string, base: string, dir: string) => (tryGit(root, "ls-tree", "-z", "--name-only", base, `${dir}/`) ?? "").split("\0").filter(Boolean);

/** Every file the branch changes or adds, deleted ones left out. */
export function changedFiles(root: string, base: string): Set<string> {
	const listed = [...git(root, "diff", "--name-only", "-z", "--diff-filter=d", base).split("\0"), ...git(root, "ls-files", "-z", "--others", "--exclude-standard").split("\0")];
	return new Set(listed.filter(Boolean));
}
