/** A checkout and a fake `gh` with one issue, for the tests of a ticket's State section. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tmpDir } from "./sandbox.ts";

const NAMES = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: { ...process.env, ...NAMES }, encoding: "utf8", timeout: 60_000 }).trim();

/** A clone on `main` whose origin is a bare repository in a directory; `settings` is its `.pi/settings.json`. */
export function ticketRepo(settings?: object): string {
	const dir = tmpDir("ticket-");
	const cwd = path.join(dir, "work");
	git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
	git(dir, "init", "-q", "-b", "main", "work");
	git(cwd, "remote", "add", "origin", path.join(dir, "origin.git"));
	if (settings) {
		fs.mkdirSync(path.join(cwd, ".pi"));
		fs.writeFileSync(path.join(cwd, ".pi/settings.json"), JSON.stringify(settings));
		git(cwd, "add", "-A");
	}
	git(cwd, "commit", "-q", "--allow-empty", "-m", "init");
	git(cwd, "push", "-q", "origin", "main");
	return cwd;
}

/** An environment whose `gh` knows only issue `number`, with `body`. */
export function fakeIssue(number: number, body: string | null): NodeJS.ProcessEnv {
	const bin = tmpDir("ticket-gh-");
	fs.writeFileSync(path.join(bin, "issue.json"), JSON.stringify({ number, title: "T", body, state: "open", labels: [], html_url: `https://github.com/o/r/issues/${number}` }));
	fs.writeFileSync(
		path.join(bin, "gh"),
		`#!/bin/sh\ncase "$*" in *"issues/${number}"*|"issue view ${number} "*) cat "${bin}/issue.json" ;; *) echo "not found: $*" >&2; exit 1 ;; esac\n`,
		{ mode: 0o755 },
	);
	return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}
