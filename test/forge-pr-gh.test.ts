import { ROOT, tmpDir } from "./sandbox.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The named commands for what GitHub only offers through GraphQL: what they ask `gh`, and the answer. The Gitea side is
// in forge-pr.test.ts.
const FORGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bin/forge");

/** A `gh` that records its arguments and GH_REPO and prints the thread nodes, one a line, as `--jq '…nodes[]'` does. */
const fake = tmpDir("fake-gh-");
const node = (id: string, isResolved: boolean) => ({ id, isResolved, isOutdated: false, path: "a", line: 1, comments: { nodes: [{ databaseId: 7, author: { login: "bot" }, body: "Why?" }] } });
fs.writeFileSync(path.join(fake, "nodes"), `${JSON.stringify(node("PRRT_1", false))}\n${JSON.stringify(node("PRRT_2", true))}\n`);
fs.writeFileSync(
	path.join(fake, "gh"),
	`#!/bin/sh
printf '%s\\0' "$@" >"$HOME/args"
printf %s "$GH_REPO" >"$HOME/gh-repo"
[ -z "$FAIL" ] || { echo "gh: boom" >&2; exit 4; }
case "$*" in *reviewThreads*) cat "${fake}/nodes" ;; *) echo '{"data":{}}' ;; esac
`,
	{ mode: 0o755 },
);
const dir = tmpDir("repo-");
execFileSync("git", ["init", "-q", dir], { timeout: 60_000 });
execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/o/r.git"], { timeout: 60_000 });

function forge(args: string[], more: Record<string, string> = {}) {
	const done = spawnSync(FORGE, args, { cwd: dir, env: { ...process.env, PATH: `${fake}:${process.env.PATH}`, ...more }, encoding: "utf8", timeout: 60_000 });
	const read = (name: string) => fs.readFileSync(path.join(ROOT, name), "utf8");
	return { ...done, gh: () => read("args").split("\0").slice(0, -1), ghRepo: () => read("gh-repo") };
}

const shape = (id: string, isResolved: boolean) => ({ id, isResolved, isOutdated: false, path: "a", line: 1, comments: [{ databaseId: 7, author: { login: "bot" }, body: "Why?" }] });

test("pr threads answers with the unresolved threads, or all of them, from today's query", () => {
	const done = forge(["pr", "threads", "12"]);
	assert.equal(done.status, 0, done.stderr);
	assert.deepEqual(JSON.parse(done.stdout), [shape("PRRT_1", false)]);
	const args = done.gh();
	assert.deepEqual(args.slice(0, 3), ["api", "graphql", "--paginate"]);
	assert.ok(args.includes("owner={owner}") && args.includes("name={repo}") && args.includes("pr=12"), args.join(" "));
	assert.match(args.join(" "), /reviewThreads\(first:100,after:\$endCursor\)/);
	assert.deepEqual(JSON.parse(forge(["pr", "threads", "https://github.com/o/r/pull/12", "--all"]).stdout), [shape("PRRT_1", false), shape("PRRT_2", true)]);
	assert.equal(forge(["pr", "threads", "12", "--jq", ".[].id"]).stdout, "PRRT_1\n");
});

test("pr reply and pr resolve send today's mutations, to the repository -R names", () => {
	const reply = forge(["pr", "reply", "PRRT_1", "--body", "@not-a-file", "-R", "x/y"]);
	assert.equal(reply.status, 0, reply.stderr);
	assert.equal(reply.ghRepo(), "x/y");
	assert.match(reply.gh().join(" "), /addPullRequestReviewThreadReply/);
	// -f, so that gh takes a body starting with @ as text.
	assert.equal(reply.gh()[reply.gh().indexOf("body=@not-a-file") - 1], "-f");
	const resolve = forge(["pr", "resolve", "PRRT_1"]);
	assert.equal(resolve.status, 0, resolve.stderr);
	assert.match(resolve.gh().join(" "), /resolveReviewThread.* id=PRRT_1/s);
});

test("a named command that gh fails, or that lacks an argument, fails", () => {
	const failed = forge(["pr", "resolve", "PRRT_1"], { FAIL: "1" });
	assert.equal(failed.status, 4);
	assert.match(failed.stderr, /boom/);
	assert.equal(forge(["pr", "threads", "12"], { FAIL: "1" }).status, 4);
	for (const args of [["pr", "threads"], ["pr", "resolve"], ["pr", "reply", "PRRT_1"], ["pr", "resolve", "PRRT_1", "--nope"]]) {
		const done = forge(args);
		assert.equal(done.status, 1, args.join(" "));
		assert.match(done.stderr, /^forge: /);
	}
});
