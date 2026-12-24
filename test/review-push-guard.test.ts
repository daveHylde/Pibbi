/**
 * A bash call that replies to a review comment or resolves a review thread is blocked while its
 * branch has commits its pushed copy lacks, or was never pushed; a pushed branch, a detached HEAD, a non-repo and
 * every other command pass.
 */
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import reviewPushGuard, { reviewDir, reviewWriteAt, unpushedReason } from "../extensions/review-push-guard.ts";
import { cdDirs } from "../extensions/shell-cd.ts";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

const RESOLVE = `gh api graphql -f query='mutation($id:ID!){ resolveReviewThread(input:{threadId:$id}){ thread{ isResolved } } }' -F id=T1`;
const REPLY = "gh api repos/o/r/pulls/12/comments/345/replies -f body=done";

function sh(dir: string, ...args: string[]) {
	execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
}

/** A clone of a bare remote with one pushed commit on branch `work`. */
function pushedClone(): string {
	const root = tmpDir("review-push-guard-");
	const remote = join(root, "remote.git");
	const clone = join(root, "clone");
	execFileSync("git", ["init", "-q", "--bare", remote]);
	execFileSync("git", ["init", "-q", "-b", "work", clone]);
	sh(clone, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "one");
	sh(clone, "remote", "add", "origin", remote);
	sh(clone, "push", "-q", "-u", "origin", "work");
	return clone;
}

function commit(dir: string) {
	writeFileSync(join(dir, "f.txt"), String(Math.random()));
	sh(dir, "add", "f.txt");
	sh(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fix");
}

const guards = fired();
function load() {
	let handler: (event: any, ctx: any) => Promise<any>;
	reviewPushGuard({ on: (_: string, h: any) => (handler = h), events: { emit: guards.emit } } as any);
	return (command: string, cwd: string, toolName = "bash") => handler({ toolName, input: { command } }, { cwd });
}

test("reviewWriteAt finds GraphQL resolve and reply mutations and the REST reply endpoint", () => {
	expect(reviewWriteAt(RESOLVE)).not.toBe(-1);
	expect(reviewWriteAt(REPLY)).not.toBe(-1);
	expect(reviewWriteAt("gh api graphql -f query='mutation{ addPullRequestReviewThreadReply(input:{}){ comment{ id } } }'")).not.toBe(-1);
	expect(reviewWriteAt("gh api repos/o/r/pulls/12/comments --paginate")).toBe(-1);
	expect(reviewWriteAt("gh pr view 12 --json comments")).toBe(-1);
	expect(reviewWriteAt(`git add x && git commit -m "block resolveReviewThread and pulls/1/comments/2/replies"`)).toBe(-1);
	expect(reviewWriteAt("rg -n 'resolveReviewThread|addPullRequestReviewThreadReply' skills/")).toBe(-1);
	expect(reviewWriteAt(`git push\n${REPLY}`)).not.toBe(-1);
});

test("reviewWriteAt blocks the same moves through forge as through gh, and forge's named commands", () => {
	for (const command of [
		RESOLVE.replace("gh", "forge"),
		REPLY.replace("gh", "forge"),
		"forge pr resolve 12-345",
		"forge pr reply PRRT_1 --body done",
		'"$HOME/pibbi/scripts/bin/forge" pr resolve PRRT_1',
		"git push && ~/pibbi/scripts/bin/forge pr reply 12-345 -b ok",
	])
		expect(reviewWriteAt(command)).not.toBe(-1);
	for (const command of ["forge pr threads 12", "forge pr view 12 --json comments", "forge pr comment 12 --body hi", `git commit -m "say forge pr resolve"`, "forge pr ready 12"])
		expect(reviewWriteAt(command)).toBe(-1);
});

test("reviewDir follows the last cd before the review write", () => {
	const command = `cd /a && git push; cd b && ${REPLY}; cd /z`;
	expect(reviewDir(command, reviewWriteAt(command), "/s")).toBe("/a/b");
	const quoted = `cd "/x y" && ${REPLY}`;
	expect(reviewDir(quoted, reviewWriteAt(quoted), "/s")).toBe("/x y");
	expect(reviewDir(REPLY, 0, "/s")).toBe("/s");
});

test("cdDirs expands ~ and resolves each cd from the one before", () => {
	const home = process.env.HOME;
	expect(cdDirs("cd ~ && cd ~/repos/x && cd sub; cd ../y", "/s")).toEqual([home, `${home}/repos/x`, `${home}/repos/x/sub`, `${home}/repos/x/y`]);
	expect(cdDirs("ls", "/s")).toEqual([]);
});

test("an unpushed commit blocks a resolve and a reply, naming the branch and the count", async () => {
	const clone = pushedClone();
	commit(clone);
	const guard = load();
	guards.take();

	const blocked = await guard(RESOLVE, clone);
	expect(blocked.block).toBe(true);
	expect(blocked.reason).toContain("work");
	expect(blocked.reason).toContain("1 commit(s) ahead of origin/work");
	expect((await guard(`cd ${clone} && ${REPLY}`, tmpdir()))?.block).toBe(true);
	expect(guards.take()).toEqual(["review-push-guard", "review-push-guard"]);
	await guard("ls", clone);
	expect(guards.take()).toEqual([]);
});

test("a branch never pushed blocks, even when it tracks the default branch", async () => {
	const clone = pushedClone();
	sh(clone, "switch", "-q", "-c", "local-only");
	expect(await unpushedReason(clone)).toContain("was never pushed");
	sh(clone, "branch", "-q", "--set-upstream-to=origin/work");
	expect(await unpushedReason(clone)).toContain("was never pushed");
});

test("a branch tracking the default branch counts as pushed once origin/<branch> holds its head", async () => {
	const clone = pushedClone();
	sh(clone, "switch", "-q", "-c", "feature", "--track", "origin/work");
	commit(clone);
	sh(clone, "push", "-q", "origin", "HEAD:feature");
	expect(await unpushedReason(clone)).toBe(undefined);
	commit(clone);
	expect(await unpushedReason(clone)).toContain("1 commit(s) ahead of origin/feature");
});

test("a pushed branch, a detached HEAD, a non-repo, a non-review command and a non-bash tool pass", async () => {
	const clone = pushedClone();
	const guard = load();
	expect(await guard(RESOLVE, clone)).toBe(undefined);

	commit(clone);
	expect(await guard(`git push`, clone)).toBe(undefined);
	expect(await guard(RESOLVE, clone, "read")).toBe(undefined);

	sh(clone, "switch", "-q", "--detach");
	expect(await guard(RESOLVE, clone)).toBe(undefined);
	expect(await guard(RESOLVE, tmpDir("review-push-guard-norepo-"))).toBe(undefined);
});
