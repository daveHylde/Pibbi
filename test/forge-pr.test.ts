import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

// `forge pr …` on a real Gitea: shipping a change, from the draft to the merge and the issues it closes.
describe("forge pr on Gitea", { skip: noDocker }, () => {
	let gitea: Gitea;
	before(async () => {
		gitea = await startGitea();
	});
	after(() => gitea?.stop());

	const run = (cwd: string, args: string[], env = gitea.env) => spawnSync("forge", args, { cwd, env, input: "", encoding: "utf8", timeout: 60_000 });

	/** A repository with `forge` run in it, and what a test changes there behind forge's back. */
	async function project(name: string) {
		const dir = await gitea.repo(name);
		const at = `/repos/tester/${name}`;
		const forge = (...args: string[]) => {
			const done = run(dir, args);
			assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
			return done.stdout.replace(/\n$/, "");
		};
		const fails = (...args: string[]) => {
			const done = run(dir, args);
			assert.notEqual(done.status, 0, `forge ${args.join(" ")}: ${done.stdout}`);
			return done.stderr;
		};
		const json = (...args: string[]) => JSON.parse(forge(...args));
		const view = (number: number, fields: string) => json("pr", "view", String(number), "--json", fields);
		/** A commit on `branch`, which `from` creates; its SHA. */
		const commit = async (branch: string, file: string, from?: string, content = `${file} ${Math.random()}\n`) => {
			const done = await gitea.api("POST", `${at}/contents/${file}`, {
				content: Buffer.from(content).toString("base64"),
				message: `add ${file}`,
				...(from ? { branch: from, new_branch: branch } : { branch }),
			});
			return done.commit.sha as string;
		};
		const status = (sha: string, state: string, context = "ci", description = "") => gitea.api("POST", `${at}/statuses/${sha}`, { state, context, description });
		const protect = () => gitea.api("POST", `${at}/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: ["ci"], enable_push: true });
		/** A branch `feat` with one commit and a ready PR for it. */
		const feature = async (...more: string[]) => {
			const head = await commit("feat", "a", "main");
			forge("pr", "create", "--head", "feat", "--title", "feat: a", "--body", "A.", ...more);
			return head;
		};
		return { dir, at, forge, fails, json, view, commit, status, protect, feature };
	}

	async function until<T>(read: () => T, done: (value: T) => boolean): Promise<T> {
		for (let i = 0; ; i++) {
			const value = read();
			if (done(value) || i > 60) return value;
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	/** Long enough for Gitea's auto-merge queue to have acted. */
	const settle = () => new Promise((r) => setTimeout(r, 4000));

	test("given a draft PR, when it is marked ready and auto-merge is on, then it merges once its check succeeds", async () => {
		const p = await project("ship");
		await p.protect();
		const head = await p.commit("feat", "a", "main");
		spawnSync("git", ["symbolic-ref", "HEAD", "refs/heads/feat"], { cwd: p.dir, env: gitea.env, timeout: 60_000 });
		assert.equal(p.forge("pr", "create", "--draft", "--title", "feat: a", "--body", "Adds a."), `${gitea.url}/tester/ship/pulls/1`);

		const draft = p.view(1, "number,title,body,url,state,isDraft,headRefName,headRefOid,baseRefName,author,isCrossRepository,mergeStateStatus,mergeable,autoMergeRequest,mergedAt,mergeCommit,closedAt");
		assert.deepEqual(draft, {
			number: 1,
			title: "feat: a",
			body: "Adds a.",
			url: `${gitea.url}/tester/ship/pulls/1`,
			state: "OPEN",
			isDraft: true,
			headRefName: "feat",
			headRefOid: head,
			baseRefName: "main",
			author: { login: "tester" },
			isCrossRepository: false,
			mergeStateStatus: "DRAFT",
			mergeable: "UNKNOWN",
			autoMergeRequest: null,
			mergedAt: null,
			mergeCommit: null,
			closedAt: null,
		});
		assert.equal((await gitea.api("GET", `${p.at}/pulls/1`)).title, "WIP: feat: a");
		assert.match(p.fails("pr", "merge", "1", "--squash"), /Work in progress/);

		p.forge("pr", "edit", "1", "--title", "feat: add a");
		assert.equal(p.view(1, "isDraft").isDraft, true, "a new title keeps the draft");
		p.forge("pr", "ready", "1");
		assert.deepEqual(p.view(1, "title,isDraft"), { title: "feat: add a", isDraft: false });
		p.forge("pr", "ready", "1", "--undo");
		assert.equal(p.view(1, "isDraft").isDraft, true);
		p.forge("pr", "ready", "1");

		await p.status(head, "pending");
		p.forge("pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head);
		const on = p.view(1, "state,autoMergeRequest");
		assert.equal(on.state, "OPEN");
		assert.equal(on.autoMergeRequest.enabledBy.login, "tester");
		assert.ok(Date.parse(on.autoMergeRequest.enabledAt) > 0);
		p.forge("pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head);

		p.forge("pr", "merge", "1", "--disable-auto");
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
		await p.status(head, "success");
		await settle();
		assert.equal(p.view(1, "state").state, "OPEN", "turned off, a green check merges nothing");

		await p.status(head, "pending");
		p.forge("pr", "merge", "1", "--squash", "--auto");
		await p.status(head, "success");
		const merged = await until(() => p.view(1, "state,mergedAt,mergeCommit,mergedBy,autoMergeRequest"), (v) => v.state === "MERGED");
		assert.equal(merged.state, "MERGED");
		assert.equal(merged.autoMergeRequest, null);
		assert.equal(merged.mergedBy.login, "tester");
		assert.equal((await gitea.api("GET", `${p.at}/branches/main`)).commit.id, merged.mergeCommit.oid);
		// As `/pibbi prune` asks whether cited work is done.
		const asIssue = JSON.parse(p.forge("api", "repos/{owner}/{repo}/issues/1"));
		assert.equal(Date.parse(asIssue.pull_request.merged_at), Date.parse(merged.mergedAt));
	});

	test("given a PR whose head moved after it was read, when it is merged with the old head, then nothing merges", async () => {
		const p = await project("moved");
		await p.protect();
		const old = await p.feature();
		const head = await p.commit("feat", "b");
		assert.deepEqual(
			await until(() => p.view(1, "headRefOid,mergeable"), (v) => v.headRefOid === head && v.mergeable === "MERGEABLE"),
			{ headRefOid: head, mergeable: "MERGEABLE" },
		);
		const unmerged = async () => {
			await settle();
			assert.deepEqual(p.view(1, "state,autoMergeRequest,headRefOid"), { state: "OPEN", autoMergeRequest: null, headRefOid: head });
		};

		// Checks not through: Gitea's own refusal comes before it looks at the head.
		await p.status(head, "pending");
		assert.match(p.fails("pr", "merge", "1", "--squash", "--match-head-commit", old), /status checks/);
		assert.match(p.fails("pr", "merge", "1", "--squash", "--auto", "--match-head-commit", old), /head/);
		await p.status(head, "success");
		await unmerged();
		// Checks through: Gitea compares the head as it merges.
		assert.match(p.fails("pr", "merge", "1", "--squash", "--match-head-commit", old), /head out of date/);
		assert.match(p.fails("pr", "merge", "1", "--squash", "--auto", "--match-head-commit", old), /head out of date/);
		await unmerged();

		p.forge("pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head);
		assert.equal(p.view(1, "state").state, "MERGED", "nothing to wait for: --auto merges at once");
	});

	test("a head that moves as auto-merge is being turned on turns it off again", async () => {
		const p = await project("race");
		await p.protect();
		const head = await p.feature();
		assert.deepEqual(
			await until(() => p.view(1, "headRefOid,mergeable"), (v) => v.headRefOid === head && v.mergeable === "MERGEABLE"),
			{ headRefOid: head, mergeable: "MERGEABLE" },
		);
		await p.status(head, "pending");

		// A `tea` that pushes a commit just before it asks Gitea to schedule the merge.
		const bin = tmpDir("racing-tea-");
		const real = spawnSync("sh", ["-c", "command -v tea"], { env: gitea.env, encoding: "utf8", timeout: 60_000 }).stdout.trim();
		const push = `curl -sf -o /dev/null -X POST -H "Authorization: token ${gitea.tokens.tester}" -H "Content-Type: application/json" -d '{"content":"Yg==","message":"late","branch":"feat"}' ${gitea.url}/api/v1${p.at}/contents/late`;
		fs.writeFileSync(path.join(bin, "tea"), `#!/bin/sh\nbody=$(cat)\ncase $body in *merge_when_checks_succeed*) ${push} ;; esac\nprintf %s "$body" | ${real} "$@"\n`, { mode: 0o755 });
		const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head], { ...gitea.env, PATH: gitea.env.PATH.replace(path.delimiter, `${path.delimiter}${bin}${path.delimiter}`) });

		assert.notEqual(done.status, 0, done.stdout);
		assert.match(done.stderr, /head .*moved/);
		// Gitea takes a push into the pull request a moment after the branch has it.
		assert.notEqual((await until(() => p.view(1, "headRefOid"), (v) => v.headRefOid !== head)).headRefOid, head);
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
	});

	/** An environment whose `tea` runs `script` (the payload in `$body`) ahead of the real one; `refuse` is Gitea's 405. */
	function wrappedTea(script: string): typeof gitea.env {
		const bin = tmpDir("wrapped-tea-");
		const real = spawnSync("sh", ["-c", "command -v tea"], { env: gitea.env, encoding: "utf8", timeout: 60_000 }).stdout.trim();
		const refuse = `refuse() { echo "HTTP/1.1 405 Method Not Allowed" >&2; echo '{"message":"Please try again later"}'; exit 0; }`;
		fs.writeFileSync(path.join(bin, "tea"), `#!/bin/sh\nbin="${bin}"\n${refuse}\nbody=$(cat)\n${script}\nprintf %s "$body" | ${real} "$@"\n`, { mode: 0o755 });
		return { ...gitea.env, PATH: gitea.env.PATH.replace(path.delimiter, `${path.delimiter}${bin}${path.delimiter}`) };
	}

	test("auto-merge is turned on, and on again, though Gitea first says to try later", async () => {
		const p = await project("later");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		// The first scheduling call is refused, and so is the first one after auto-merge was turned off.
		const env = wrappedTea(`case "$*" in *DELETE*) rm -f "$bin/refused" ;; esac
case $body in *merge_when_checks_succeed*) [ -e "$bin/refused" ] || { : >"$bin/refused"; refuse; } ;; esac`);
		for (const message of ["First.", "Second."]) {
			const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head, "--body", message], env);
			assert.equal(done.status, 0, done.stderr);
		}
		assert.ok(p.view(1, "autoMergeRequest").autoMergeRequest);
	});

	test("auto-merge retries the initial merge POST when Gitea says to try later", async () => {
		const p = await project("initial-later");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		const marker = path.join(tmpDir("initial-later-"), "refused");
		const env = wrappedTea(`case $body in
*merge_when_checks_succeed*) ;;
*Do*) [ -e "${marker}" ] || { : >"${marker}"; refuse; } ;;
esac`);

		const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head], env);

		assert.equal(done.status, 0, done.stderr);
		assert.ok(fs.existsSync(marker), "the initial merge POST was refused");
		assert.ok(p.view(1, "autoMergeRequest").autoMergeRequest);
	});

	test("when turning auto-merge on anew fails, the error says that it is now off", async () => {
		const p = await project("lost");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		p.forge("pr", "merge", "1", "--squash", "--auto");
		// Every scheduling call after auto-merge was turned off fails.
		const env = wrappedTea(`case "$*" in *DELETE*) : >"$bin/off" ;; esac
case $body in *merge_when_checks_succeed*) [ ! -e "$bin/off" ] || { echo "HTTP/1.1 500 Internal Server Error" >&2; echo '{"message":"boom"}'; exit 0; } ;; esac`);
		const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto"], env);

		assert.notEqual(done.status, 0, done.stdout);
		assert.match(done.stderr, /auto-merge is now off: .*HTTP 500.*boom/);
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
	});

	test("a head that moves while Gitea says to try later ends the retries", async () => {
		const p = await project("later-moved");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		const push = `curl -sf -o /dev/null -X POST -H "Authorization: token ${gitea.tokens.tester}" -H "Content-Type: application/json" -d '{"content":"Yg==","message":"late","branch":"feat"}' ${gitea.url}/api/v1${p.at}/contents/late`;
		const env = wrappedTea(`case $body in *merge_when_checks_succeed*) [ -e "$bin/pushed" ] || { ${push}; : >"$bin/pushed"; }; refuse ;; esac`);
		const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head], env);

		assert.notEqual(done.status, 0, done.stdout);
		assert.match(done.stderr, /head of #1 moved: .*nothing was turned on/);
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
	});

	test("when the branch cannot be looked up after auto-merge is turned on, it is turned off again", async () => {
		const p = await project("lookup");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");

		// A `tea` that can no longer read a branch once the merge is scheduled, and with `$stuck` cannot unschedule it.
		const bin = tmpDir("failing-tea-");
		const real = spawnSync("sh", ["-c", "command -v tea"], { env: gitea.env, encoding: "utf8", timeout: 60_000 }).stdout.trim();
		fs.writeFileSync(
			path.join(bin, "tea"),
			`#!/bin/sh
body=$(cat)
case $body in *merge_when_checks_succeed*) : >"${bin}/scheduled" ;; esac
case "$*" in
*/branches/*) [ -e "${bin}/scheduled" ] && { echo "branch lookup broke" >&2; exit 1; } ;;
*DELETE*) [ -n "$stuck" ] && { echo "delete broke" >&2; exit 1; } ;;
esac
printf %s "$body" | ${real} "$@"
`,
			{ mode: 0o755 },
		);
		const env = { ...gitea.env, PATH: gitea.env.PATH.replace(path.delimiter, `${path.delimiter}${bin}${path.delimiter}`) };
		const merge = (more: Record<string, string> = {}) => {
			fs.rmSync(path.join(bin, "scheduled"), { force: true });
			const done = run(p.dir, ["pr", "merge", "1", "--squash", "--auto", "--match-head-commit", head], { ...env, ...more });
			assert.notEqual(done.status, 0, done.stdout);
			return done.stderr;
		};

		assert.match(merge(), /branch lookup broke.*it is off again/s);
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
		assert.match(merge({ stuck: "1" }), /branch lookup broke.*still on.*delete broke/s);
		assert.ok(p.view(1, "autoMergeRequest").autoMergeRequest);
	});

	test("a branch names this repository's own pull request, not a fork's of the same name", async () => {
		const p = await project("forked");
		await gitea.api("PUT", `${p.at}/collaborators/reviewer`, { permission: "read" });
		await gitea.api("POST", `${p.at}/forks`, {}, "reviewer");
		await gitea.api("POST", "/repos/reviewer/forked/contents/a", { content: "YQ==", message: "a", branch: "main", new_branch: "feat" }, "reviewer");
		await gitea.api("POST", `${p.at}/pulls`, { head: "reviewer:feat", base: "main", title: "theirs" }, "reviewer");
		assert.match(p.fails("pr", "view", "feat"), /no pull request found for branch "feat"/);

		await p.commit("feat", "b", "main");
		p.forge("pr", "create", "--head", "feat", "--title", "ours", "--body", "");
		p.forge("pr", "close", "2");
		assert.equal(p.json("pr", "view", "feat", "--json", "number").number, 2, "closed, and still found");
		assert.deepEqual(p.json("pr", "list", "--state", "all", "--json", "number,isCrossRepository"), [
			{ number: 2, isCrossRepository: false },
			{ number: 1, isCrossRepository: true },
		]);
		assert.equal(p.json("pr", "view", "reviewer:feat", "--json", "number").number, 1, "a fork's, by owner and branch");
	});

	test("without a pull request named, a detached HEAD and pr threads say what to give", async () => {
		const p = await project("unnamed");
		assert.match(p.fails("pr", "threads"), /pr threads needs the pull request's number/);
		execFileSync("git", ["-C", p.dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "x"], { timeout: 60_000 });
		execFileSync("git", ["-C", p.dir, "checkout", "-q", "--detach"], { timeout: 60_000 });
		assert.match(p.fails("pr", "view"), /not on a branch/);
	});

	for (const [name, links] of [["depends-outside", true], ["depends-off", false]] as const)
		test(links ? "a blocker the merge does not close sets no closing order" : "auto-merge is turned on in a repository without issue dependencies", async () => {
			const p = await project(name);
			const [first, second, outside] = ["a", "b", "c"].map((title) => p.forge("issue", "create", "--title", title, "--body", "b").split("/").pop()!);
			if (links) p.forge("issue", "edit", second, "--add-blocked-by", outside);
			else await gitea.api("PATCH", p.at, { has_issues: true, internal_tracker: { enable_time_tracker: true, allow_only_contributors_to_track_time: true, enable_issue_dependencies: false } });
			const head = await p.commit("feat", "d", "main");
			await p.protect();
			await p.status(head, "pending");
			const pr = p.forge("pr", "create", "--head", "feat", "--title", "t", "--body", `closes #${first}, closes #${second}`).split("/").pop()!;
			// A rebase has no merge message to name an order in, so it is refused where there is one.
			p.forge("pr", "merge", pr, "--rebase", "--auto");
			assert.ok(p.view(Number(pr), "autoMergeRequest").autoMergeRequest);
		});

	test("PRs are edited, listed, commented on, closed and reopened", async () => {
		const p = await project("edit");
		await p.commit("spec/1-x", "a", "main");
		for (const name of ["bug", "docs"]) p.forge("label", "create", name);
		fs.writeFileSync(path.join(p.dir, "body.md"), "From a file.");
		p.forge("pr", "create", "-d", "-B", "main", "-H", "spec/1-x", "-t", "spec", "-F", "body.md", "-l", "bug", "-a", "@me");
		await p.commit("other", "b", "main");
		p.forge("pr", "create", "--head", "other", "--title", "other", "--body", "");

		assert.deepEqual(p.view(1, "body,labels,assignees,files,changedFiles,additions,deletions"), {
			body: "From a file.",
			labels: [{ name: "bug", description: "", color: "ededed" }],
			assignees: [{ login: "tester" }],
			files: [{ path: "a", additions: 1, deletions: 0 }],
			changedFiles: 1,
			additions: 1,
			deletions: 0,
		});
		p.forge("pr", "edit", "1", "--body", "New.", "--add-label", "docs", "--remove-label", "bug", "--remove-assignee", "@me");
		assert.deepEqual(p.view(1, "body,labels,assignees"), { body: "New.", labels: [{ name: "docs", description: "", color: "ededed" }], assignees: [] });
		p.forge("pr", "edit", "1", "--add-assignee", "@me", "--base", "other");
		assert.deepEqual(p.view(1, "assignees,baseRefName"), { assignees: [{ login: "tester" }], baseRefName: "other" });
		p.forge("pr", "edit", "1", "--base", "main");
		assert.match(p.fails("pr", "edit", "1"), /nothing to change/);
		assert.match(p.fails("pr", "edit", "1", "--add-label", "nope"), /label "nope" not found/);
		assert.match(p.fails("pr", "create", "--head", "other"), /--title/);

		const numbers = (...args: string[]) => p.json("pr", "list", "--json", "number", ...args).map((i: any) => i.number);
		assert.deepEqual(numbers(), [2, 1]);
		assert.deepEqual(numbers("--head", "other"), [2]);
		assert.deepEqual(numbers("--search", "head:spec/"), [1]);
		assert.deepEqual(numbers("--search", "in:title OTHER"), [2]);
		assert.deepEqual(numbers("--search", "no-such-word"), []);
		assert.deepEqual(numbers("--label", "docs", "--base", "main"), [1]);
		assert.deepEqual(numbers("--limit", "1"), [2]);
		assert.match(p.forge("pr", "list"), /^2\tother\tother\tOPEN/);
		assert.equal(p.json("pr", "view", "spec/1-x", "--json", "number").number, 1);
		assert.equal(p.json("pr", "view", `${gitea.url}/tester/edit/pulls/2`, "--json", "number").number, 2);
		spawnSync("git", ["symbolic-ref", "HEAD", "refs/heads/other"], { cwd: p.dir, env: gitea.env, timeout: 60_000 });
		assert.match(p.forge("pr", "view"), /title:\tother\nstate:\tOPEN/);
		assert.match(p.fails("pr", "view", "gone"), /no pull request found for branch "gone"/);

		p.forge("pr", "comment", "1", "--body", "Looks off.");
		const [comment] = p.view(1, "comments").comments;
		assert.deepEqual([comment.author.login, comment.body], ["tester", "Looks off."]);
		assert.match(p.fails("pr", "comment", "1"), /--body/);
		assert.match(p.forge("pr", "diff", "1"), /^diff --git a\/a b\/a/);

		p.forge("pr", "close", "2", "--comment", "No.");
		assert.equal(p.view(2, "state").state, "CLOSED");
		assert.deepEqual(numbers("--state", "closed"), [2]);
		assert.deepEqual(numbers("--state", "merged"), []);
		assert.deepEqual(numbers("--state", "all"), [2, 1]);
		assert.match(p.fails("pr", "list", "--state", "draft"), /not covered/);
		assert.match(p.fails("pr", "list", "--search", "author:me"), /not covered/);
		p.forge("pr", "reopen", "2");
		assert.equal(p.view(2, "state").state, "OPEN");

		p.forge("pr", "merge", "2", "--squash");
		const said = () => p.view(2, "comments").comments.length;
		const before = said();
		p.fails("pr", "reopen", "2", "--comment", "Once more.");
		assert.equal(said(), before, "a refused reopen leaves no comment");
		const day = new Date(Date.now() - 86_400_000).toISOString();
		assert.deepEqual(numbers("--state", "merged", "--search", `merged:>=${day}`), [2]);
		assert.deepEqual(numbers("--state", "merged", "--search", `merged:>=${new Date(Date.now() + 86_400_000).toISOString()}`), []);
	});

	test("reviews and threads are read, answered and resolved, and reviewers requested", async () => {
		const p = await project("review");
		await gitea.api("PUT", `${p.at}/collaborators/reviewer`, { permission: "write" });
		await p.feature("--reviewer", "reviewer");
		assert.deepEqual(p.view(1, "reviewRequests,reviews,reviewDecision"), { reviewRequests: [{ login: "reviewer" }], reviews: [], reviewDecision: "" });
		p.forge("pr", "edit", "1", "--remove-reviewer", "reviewer");
		assert.deepEqual(p.view(1, "reviewRequests").reviewRequests, []);
		p.forge("pr", "edit", "1", "--add-reviewer", "reviewer");
		assert.deepEqual(p.view(1, "reviewRequests").reviewRequests, [{ login: "reviewer" }]);

		const review = (event: string, body: string, comments?: unknown[]) => gitea.api("POST", `${p.at}/pulls/1/reviews`, { event, body, comments }, "reviewer");
		await review("REQUEST_CHANGES", "Not yet.", [{ path: "a", new_position: 1, body: "Why?" }]);
		const seen = p.view(1, "reviews,reviewDecision");
		assert.equal(seen.reviewDecision, "CHANGES_REQUESTED");
		assert.deepEqual(seen.reviews.map((r: any) => [r.author.login, r.state, r.body]), [["reviewer", "CHANGES_REQUESTED", "Not yet."]]);
		assert.ok(seen.reviews[0].commit.oid && seen.reviews[0].submittedAt);

		const [thread] = p.json("pr", "threads", "1");
		assert.deepEqual(
			{ isResolved: thread.isResolved, isOutdated: thread.isOutdated, path: thread.path, line: thread.line, comments: thread.comments.map((c: any) => [c.author.login, c.body]) },
			{ isResolved: false, isOutdated: null, path: "a", line: 1, comments: [["reviewer", "Why?"]] },
		);
		p.forge("pr", "reply", thread.id, "--body", "Because.");
		assert.deepEqual(p.json("pr", "threads", "1")[0].comments.map((c: any) => c.body), ["Why?", "Because."]);
		assert.equal(p.forge("pr", "threads", "1", "--jq", ".[].comments | length"), "2");
		p.forge("pr", "resolve", thread.id);
		assert.deepEqual(p.json("pr", "threads", "1"), []);
		assert.deepEqual(p.json("pr", "threads", "1", "--all").map((t: any) => [t.id, t.isResolved]), [[thread.id, true]]);
		assert.match(p.fails("pr", "reply", thread.id), /--body/);
		assert.match(p.fails("pr", "resolve", "PRRT_abc"), /not a thread/);

		await review("APPROVED", "Good.");
		assert.equal(p.view(1, "reviewDecision").reviewDecision, "APPROVED");
	});

	test("a PR says whether it is behind or has conflicts, and takes the base branch in", async () => {
		const p = await project("behind");
		await p.feature();
		const state = () => p.view(1, "mergeable,mergeStateStatus");
		assert.deepEqual(await until(state, (s) => s.mergeStateStatus === "CLEAN"), { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" });

		const base = await p.commit("main", "z");
		assert.deepEqual(await until(state, (s) => s.mergeStateStatus === "BEHIND"), { mergeable: "MERGEABLE", mergeStateStatus: "BEHIND" });
		assert.equal(p.view(1, "baseRefOid").baseRefOid, base);
		p.forge("pr", "update-branch", "1");
		assert.deepEqual(await until(state, (s) => s.mergeStateStatus === "CLEAN"), { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" });
		assert.match(p.forge("pr", "update-branch", "1"), /up-to-date/);

		await p.commit("main", "a", undefined, "another a\n");
		assert.deepEqual(await until(state, (s) => s.mergeStateStatus === "DIRTY"), { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
		assert.match(p.fails("pr", "update-branch", "1"), /conflict/);
		assert.match(p.fails("pr", "merge", "1", "--squash"), /try again/i);
	});

	test("a PR is BLOCKED by a rejection or a review request the base branch's rule blocks on", async () => {
		const p = await project("rules");
		await gitea.api("PUT", `${p.at}/collaborators/reviewer`, { permission: "write" });
		const rule = (on: Record<string, boolean>) => gitea.api("PATCH", `${p.at}/branch_protections/main`, on);
		const review = (event: string) => gitea.api("POST", `${p.at}/pulls/1/reviews`, { event, body: "b" }, "reviewer");
		const is = async (wanted: string) => {
			const found = await until(() => p.view(1, "mergeStateStatus").mergeStateStatus, (s) => s === wanted);
			assert.equal(found, wanted);
		};
		await gitea.api("POST", `${p.at}/branch_protections`, { rule_name: "main", enable_push: true });
		await p.feature();

		p.forge("pr", "edit", "1", "--add-reviewer", "reviewer");
		await is("CLEAN");
		await rule({ block_on_official_review_requests: true });
		await is("BLOCKED");

		// A rejection answers the request, and a comment after it changes nothing.
		await review("REQUEST_CHANGES");
		await review("COMMENT");
		await is("CLEAN");
		await rule({ block_on_rejected_reviews: true });
		await is("BLOCKED");

		// Someone who does not administer the repository is not told the rules: what may block counts as blocking.
		await rule({ block_on_rejected_reviews: false });
		execFileSync("tea", ["login", "default", "reviewer"], { env: gitea.env, timeout: 60_000 });
		try {
			await is("BLOCKED");
		} finally {
			execFileSync("tea", ["login", "default", "tester"], { env: gitea.env, timeout: 60_000 });
		}

		await rule({ block_on_rejected_reviews: true });
		await review("APPROVED");
		await is("CLEAN");
	});

	test("a squash message quotes the commits, oldest first, without what skips CI", async () => {
		const p = await project("squash-message");
		await p.feature();
		await p.commit("feat", "b");
		p.forge("pr", "edit", "1", "--title", "Both [skip ci]");
		assert.match(p.forge("pr", "squash-message", "1"), /^Both \(#1\)\n\n\* .*\ba\b.*\n\n\* .*\bb\b.*$/);
	});

	test("a PR's checks answer with GitHub's result words", async () => {
		const p = await project("checks");
		const head = await p.feature();
		assert.match(p.fails("pr", "checks", "1"), /no checks reported on the 'feat' branch/);

		await p.status(head, "success", "build");
		assert.equal(p.view(1, "mergeStateStatus").mergeStateStatus, "CLEAN");
		assert.match(p.forge("pr", "checks", "1"), /^build\tpass\t0\t/);

		await p.status(head, "pending", "test");
		const pending = run(p.dir, ["pr", "checks", "1"]);
		assert.equal(pending.status, 8, pending.stderr);
		assert.equal(p.view(1, "mergeStateStatus").mergeStateStatus, "UNSTABLE");

		await p.status(head, "failure", "test");
		await p.status(head, "skipped", "deploy");
		await p.status(head, "warning", "lint");
		await p.status(head, "failure", "e2e", "Canceled after 2s");
		const failed = run(p.dir, ["pr", "checks", "1"]);
		assert.equal(failed.status, 1, failed.stderr);
		const json = run(p.dir, ["pr", "checks", "1", "--json", "name,state,bucket"]);
		assert.equal(json.status, 0, "as gh: with --json the answer is in the JSON");
		assert.deepEqual(
			JSON.parse(json.stdout).map((c: any) => [c.name, c.bucket, c.state]).sort(),
			[
				["build", "pass", "SUCCESS"],
				["deploy", "skipping", "SKIPPED"],
				["e2e", "cancel", "CANCELLED"],
				["lint", "skipping", "NEUTRAL"],
				["test", "fail", "FAILURE"],
			],
		);
	});

	test("after a merge that closes an issue together with issues it depends on, all of them are closed", async () => {
		const p = await project("closes");
		for (const title of ["spec", "ticket", "ticket two", "other"]) p.forge("issue", "create", "--title", title, "--body", "");
		for (const ticket of [2, 3]) await gitea.api("POST", `${p.at}/issues/1/dependencies`, { owner: "tester", repo: "closes", index: ticket });
		await p.commit("feat", "a", "main");
		p.forge("pr", "create", "--head", "feat", "--title", "x", "--body", `Closes #1\nFixes: tester/closes#2\nresolves ${gitea.url}/tester/closes/issues/3\nPart of #4\n\`Closes #4\``);

		assert.deepEqual(p.view(5, "closingIssuesReferences").closingIssuesReferences, [1, 2, 3].map((number) => ({
			number,
			url: `${gitea.url}/tester/closes/issues/${number}`,
			repository: { name: "closes", owner: { login: "tester" } },
		})));
		p.forge("pr", "merge", "5", "--squash");
		assert.deepEqual(p.json("issue", "list", "--state", "open", "--json", "number"), [{ number: 4 }]);
	});

	test("an option's value is taken as it is, and a flag's attached value is what gh would make of it", async () => {
		const p = await project("options");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		p.forge("pr", "comment", "1", "--body", "-Rename the file");
		p.forge("pr", "comment", "1", "-b", "--repo=tester/other");
		assert.deepEqual(p.view(1, "comments").comments.map((c: any) => c.body), ["-Rename the file", "--repo=tester/other"]);

		for (const off of ["--auto=false", "--auto=0"]) assert.match(p.fails("pr", "merge", "1", "--squash", off), /status checks/);
		assert.equal(p.view(1, "autoMergeRequest").autoMergeRequest, null);
		assert.match(p.fails("pr", "merge", "1", "--squash", "--auto=maybe"), /--auto=maybe: --auto is true or false/);
		assert.match(p.fails("pr", "merge", "1", "-sx"), /-x is not covered/);
		assert.match(p.fails("pr", "merge", "1", "-s=false"), /needs one of/);
		p.forge("pr", "edit", "1", "-tshort");
		p.forge("pr", "ready", "1", "--undo=true");
		p.forge("pr", "ready", "1", "--undo=false");
		assert.deepEqual(p.view(1, "title,isDraft"), { title: "short", isDraft: false });
		p.forge("pr", "merge", "1", "-s", "--auto=true");
		assert.ok(p.view(1, "autoMergeRequest").autoMergeRequest);
	});

	test("pr merge --delete-branch deletes the branch on Gitea, at once and after an auto-merge", async () => {
		const p = await project("deletes");
		await p.protect();
		const branches = () => gitea.api("GET", `${p.at}/branches`).then((all: any[]) => all.map((b) => b.name).sort());
		const merge = (...args: string[]) => {
			const done = run(p.dir, ["pr", "merge", ...args]);
			assert.equal(done.status, 0, done.stderr);
			return done.stderr;
		};
		for (const [i, branch] of ["now", "kept", "later"].entries()) {
			const head = await p.commit(branch, branch, "main");
			p.forge("pr", "create", "--head", branch, "--title", branch, "--body", "");
			await p.status(head, branch === "later" ? "pending" : "success");
			if (branch === "now") assert.match(merge("1", "-sd"), /Deleted branch now on Gitea; a local one stays/);
			if (branch === "kept") assert.doesNotMatch(merge("2", "--squash", "--delete-branch=false"), /Deleted/);
			if (branch !== "later") continue;
			assert.match(merge(String(i + 1), "--squash", "--auto", "--delete-branch"), /branch later is deleted then/);
			assert.deepEqual(await branches(), ["kept", "later", "main"]);
			await p.status(head, "success");
		}
		assert.deepEqual(await until(() => p.view(3, "state").state, (state) => state === "MERGED"), "MERGED");
		for (let i = 0; i < 20 && (await branches()).includes("later"); i++) await new Promise((r) => setTimeout(r, 500));
		assert.deepEqual(await branches(), ["kept", "main"]);
	});

	test("pr merge --delete-branch finds the branch however -R is cased, leaves a fork's alone, and says when Gitea kept it", async () => {
		const p = await project("spares");
		const branches = (repo: string) => gitea.api("GET", `/repos/${repo}/branches`).then((all: any[]) => all.map((b) => b.name).sort());
		await p.feature();
		assert.match(run(p.dir, ["pr", "merge", "1", "-sd", "-R", `${gitea.url.replace(/^https?:\/\//, "")}/Tester/Spares`]).stderr, /Deleted branch feat/);

		await gitea.api("PUT", `${p.at}/collaborators/reviewer`, { permission: "read" });
		await gitea.api("POST", `${p.at}/forks`, {}, "reviewer");
		await gitea.api("POST", "/repos/reviewer/spares/contents/b", { content: "YQ==", message: "b", branch: "main", new_branch: "theirs" }, "reviewer");
		await gitea.api("POST", `${p.at}/pulls`, { head: "reviewer:theirs", base: "main", title: "theirs" }, "reviewer");
		const fork = run(p.dir, ["pr", "merge", "2", "-sd"]);
		assert.equal(fork.status, 0, fork.stderr);
		assert.doesNotMatch(fork.stderr, /Deleted/);
		assert.deepEqual(await branches("reviewer/spares"), ["main", "theirs"]);

		// Gitea keeps a branch that another open pull request still needs.
		await p.commit("base", "c", "main");
		await p.commit("twice", "d", "main");
		for (const base of ["main", "base"]) p.forge("pr", "create", "--head", "twice", "--base", base, "--title", base, "--body", "");
		assert.match(p.fails("pr", "merge", "3", "-sd"), /#?.*is merged, but Gitea kept its branch twice/);
		assert.equal(p.view(3, "state").state, "MERGED");
	});

	test("after an auto-merge that waits for its check, a spec and the tickets it depends on are all closed", async () => {
		const p = await project("autocloses");
		await p.protect();
		for (const title of ["spec", "ticket", "ticket two"]) p.forge("issue", "create", "--title", title, "--body", "");
		for (const [issue, index] of [[1, 2], [1, 3], [2, 3]]) await gitea.api("POST", `${p.at}/issues/${issue}/dependencies`, { owner: "tester", repo: "autocloses", index });
		const head = await p.commit("feat", "a", "main");
		// The spec is named first, and #99 is no issue at all.
		p.forge("pr", "create", "--head", "feat", "--title", "x", "--body", "Closes #1\nCloses #2\nCloses #3\nCloses #99");
		await p.status(head, "pending");
		assert.match(p.fails("pr", "merge", "4", "--rebase", "--auto"), /--auto --rebase.*#1.*--squash or --merge/s);
		assert.equal(p.view(4, "autoMergeRequest").autoMergeRequest, null);

		p.forge("pr", "merge", "4", "--squash", "--auto", "--body", "Mine.");
		await p.status(head, "success");
		const open = () => p.json("issue", "list", "--state", "open", "--json", "number");
		assert.deepEqual(await until(open, (found) => found.length === 0), []);
		const { mergeCommit } = p.view(4, "mergeCommit");
		const { message } = (await gitea.api("GET", `${p.at}/git/commits/${mergeCommit.oid}`)).commit;
		assert.match(message, /closes tester\/autocloses#3, closes tester\/autocloses#2, closes tester\/autocloses#1/);
		assert.match(message, /Mine\./);
	});

	test("an auto-merge message names closing issues when none depend on another", async () => {
		const p = await project("independent-closes");
		await p.protect();
		for (const title of ["spec", "ticket"]) p.forge("issue", "create", "--title", title, "--body", "");
		const head = await p.commit("feat", "a", "main");
		const pr = p.forge("pr", "create", "--head", "feat", "--title", "x", "--body", "Closes #2\nCloses #1").split("/").pop()!;
		await p.status(head, "pending");
		p.forge("pr", "merge", pr, "--squash", "--auto", "--body", "Mine.");
		await p.status(head, "success");
		const merged = await until(() => p.view(Number(pr), "state,mergeCommit"), (v) => v.state === "MERGED");
		assert.equal(merged.state, "MERGED");
		const { message } = (await gitea.api("GET", `${p.at}/git/commits/${merged.mergeCommit.oid}`)).commit;
		assert.match(message, /closes tester\/independent-closes#1, closes tester\/independent-closes#2\n\nMine\./);
	});

	test("auto-merge fails closed when the dependency order cannot be read", async () => {
		const p = await project("order-read-error");
		for (const title of ["spec", "ticket"]) p.forge("issue", "create", "--title", title, "--body", "");
		await gitea.api("POST", `${p.at}/issues/1/dependencies`, { owner: "tester", repo: "order-read-error", index: 2 });
		const head = await p.commit("feat", "a", "main");
		await p.protect();
		await p.status(head, "pending");
		const pr = p.forge("pr", "create", "--head", "feat", "--title", "x", "--body", "Closes #1\nCloses #2").split("/").pop()!;
		const env = wrappedTea(`case "$*" in *dependencies*) echo "HTTP/1.1 500 Internal Server Error" >&2; echo '{"message":"dependency read broke"}'; exit 0 ;; esac`);
		const done = run(p.dir, ["pr", "merge", pr, "--squash", "--auto"], env);

		assert.notEqual(done.status, 0, done.stdout);
		assert.match(done.stderr, /dependency read broke/);
		assert.equal(p.view(Number(pr), "autoMergeRequest").autoMergeRequest, null);
	});

	test("auto-merge fails closed when the dependency order is cyclic", async () => {
		const p = await project("order-cycle");
		for (const title of ["spec", "ticket"]) p.forge("issue", "create", "--title", title, "--body", "");
		const head = await p.commit("feat", "a", "main");
		await p.protect();
		await p.status(head, "pending");
		const pr = p.forge("pr", "create", "--head", "feat", "--title", "x", "--body", "Closes #1\nCloses #2").split("/").pop()!;
		const env = wrappedTea(`answer() { echo "HTTP/1.1 200 OK" >&2; echo "$1"; exit 0; }
case "$*" in
*dependencies*page=1*)
  case "$*" in
  *issues/1/dependencies*) answer '[{"number":2,"repository":{"full_name":"tester/order-cycle"}}]' ;;
  *issues/2/dependencies*) answer '[{"number":1,"repository":{"full_name":"tester/order-cycle"}}]' ;;
  esac ;;
*dependencies*) answer '[]' ;;
esac`);
		const done = run(p.dir, ["pr", "merge", pr, "--squash", "--auto"], env);

		assert.notEqual(done.status, 0, done.stdout);
		assert.match(done.stderr, /dependency cycle/);
		assert.equal(p.view(Number(pr), "autoMergeRequest").autoMergeRequest, null);
	});

	test("an auto-merge turned on again takes the message of the last call", async () => {
		const p = await project("again");
		await p.protect();
		const head = await p.feature();
		await p.status(head, "pending");
		p.forge("pr", "merge", "1", "--squash", "--auto", "--body", "First.");
		p.forge("pr", "merge", "1", "--squash", "--auto", "--subject", "Second (#1)", "--body", "Second.");
		assert.ok(p.view(1, "autoMergeRequest").autoMergeRequest);
		await p.status(head, "success");
		const merged = await until(() => p.view(1, "state,mergeCommit"), (v) => v.state === "MERGED");
		const { message } = (await gitea.api("GET", `${p.at}/git/commits/${merged.mergeCommit.oid}`)).commit;
		assert.match(message, /^Second \(#1\)\n\nSecond\./);
	});

	test("an issue Gitea refuses to close after the merge is said to be still open", async () => {
		const p = await project("stays");
		for (const title of ["spec", "ticket"]) p.forge("issue", "create", "--title", title, "--body", "");
		await gitea.api("POST", `${p.at}/issues/1/dependencies`, { owner: "tester", repo: "stays", index: 2 });
		await p.feature();
		p.forge("pr", "edit", "3", "--body", "Closes #1");
		const done = run(p.dir, ["pr", "merge", "3", "--squash"]);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stderr, new RegExp(`merged, but still open: ${gitea.url}/tester/stays/issues/1 `));
		assert.equal(p.json("issue", "view", "1", "--json", "state").state, "OPEN");
	});

	test("a PR into another branch than the default one closes no issue, and a URL on another host names none", async () => {
		const p = await project("elsewhere");
		p.forge("issue", "create", "--title", "kept", "--body", "");
		await p.commit("base", "a", "main");
		await p.commit("feat", "b", "base");
		p.forge("pr", "create", "--head", "feat", "--base", "base", "--title", "x", "--body", "Closes #1\nCloses https://git.example.test/tester/elsewhere/issues/1");
		assert.deepEqual(p.view(2, "closingIssuesReferences").closingIssuesReferences, []);
		p.forge("pr", "edit", "2", "--base", "main");
		assert.deepEqual(p.view(2, "closingIssuesReferences").closingIssuesReferences.map((i: any) => i.url), [`${gitea.url}/tester/elsewhere/issues/1`]);
		p.forge("pr", "edit", "2", "--body", "Closes https://git.example.test/tester/elsewhere/issues/1");
		assert.deepEqual(p.view(2, "closingIssuesReferences").closingIssuesReferences, []);
	});

	test("repo view, the reachability call and what is not covered", async () => {
		const p = await project("about");
		assert.deepEqual(p.json("repo", "view", "--json", "nameWithOwner,squashMergeAllowed,defaultBranchRef,url"), {
			nameWithOwner: "tester/about",
			squashMergeAllowed: true,
			defaultBranchRef: { name: "main" },
			url: `${gitea.url}/tester/about`,
		});
		assert.equal(p.forge("repo", "view", "-q", ".nameWithOwner", "--json", "nameWithOwner"), "tester/about");
		assert.match(p.forge("repo", "view"), /tester\/about/);
		assert.match(p.forge("api", "zen"), /Gitea 28/);
		assert.match(p.fails("api", "graphql"), /not covered/);
		assert.match(p.fails("pr", "merge", "1"), /--squash/);
		assert.match(p.fails("pr", "checkout", "1"), /not covered/);
	});
});
