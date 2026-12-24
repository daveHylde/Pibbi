import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

// tingfinn on a real Gitea with a real runner: what it asks `forge` for, its snapshot, and board-up.sh.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BOARD_UP = path.join(ROOT, "skills/pibbi/herr-nilsson/board-up.sh");
const noGo = spawnSync("go", ["version"], { timeout: 60_000 }).status !== 0 && "no Go";

const WORKFLOW = `name: Checks
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: exit 1
`;

// Records `pane run`'s command and then says tingfinn runs in the pane.
const HERDR = `#!/bin/sh
case "$1 $2" in
"pane get") echo '{"result":{"pane":{"tab_id":"t1"}}}' ;;
"machine list") echo '[]' ;;
"pane list") echo '{"result":{"panes":[]}}' ;;
"pane split") echo '{"result":{"pane":{"pane_id":"p9"}}}' ;;
"pane run") printf '%s' "$4" > "$FAKE_DIR/ran" ;;
"pane process-info") echo '{"result":{"process_info":{"foreground_processes":[{"argv":["tingfinn"]}]}}}' ;;
"pane rename") ;;
*) echo '{}' ;;
esac
`;

describe("tingfinn on Gitea", { skip: noDocker || noGo, timeout: 15 * 60_000 }, () => {
	let gitea: Gitea;
	let dir: string;
	let env: NodeJS.ProcessEnv;
	let repo: string;
	let pr: number;
	const at = "/repos/tester/board";

	const file = async (name: string, content: string, branch: string) => {
		const to = branch === "main" ? { branch } : { branch: "main", new_branch: branch };
		await gitea.api("POST", `${at}/contents/${name}`, { content: Buffer.from(content).toString("base64"), message: `add ${name}`, ...to });
	};
	const run = (command: string, args: string[], cwd = dir) => {
		const done = spawnSync(command, args, { cwd, env, input: "", encoding: "utf8", timeout: 5 * 60_000 });
		assert.equal(done.status, 0, `${command} ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.trim();
	};
	const forge = (...args: string[]) => run(path.join(ROOT, "scripts/bin/forge"), args);
	const json = (...args: string[]) => JSON.parse(forge(...args));

	before(async () => {
		gitea = await startGitea();
		dir = await gitea.repo("board");
		env = { ...gitea.env, GOFLAGS: "-modcacherw", XDG_CACHE_HOME: tmpDir("cache-") };
		await gitea.runner();
		await file(".gitea/workflows/checks.yml", WORKFLOW, "main");
		await file("a.txt", "a\n", "feature");
		pr = (await gitea.api("POST", `${at}/pulls`, { title: "WIP: the feature", head: "feature", base: "main" })).number;
		await gitea.api("PATCH", `${at}/pulls/${pr}`, { title: "the feature" });
		const label = await gitea.api("POST", `${at}/labels`, { name: "needs-human", color: "#ff0000" });
		await gitea.api("POST", `${at}/issues/${pr}/labels`, { labels: [label.id] });
		// Without a required check, `--auto` merges at once.
		await gitea.api("POST", `${at}/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: ["*"] });
		repo = forge("repo", "gitea");
		for (const limit = Date.now() + 180_000; !json("run", "list", "--branch", "feature", "--json", "status").some((r: any) => r.status === "completed"); ) {
			assert.ok(Date.now() < limit, "the check finishes");
			await new Promise((done) => setTimeout(done, 2000));
		}
	});
	after(() => gitea?.stop());

	test("forge answers what tingfinn asks of it: the repo, a PR's commits and timeline, and the newest runs", () => {
		assert.match(repo, /^[^/]+\/tester\/board$/);
		const { commits } = json("pr", "view", String(pr), "--json", "commits", "-R", repo);
		assert.equal(commits.length, 1);
		assert.ok(Date.parse(commits[0].committedDate) > 0 && commits[0].oid.length === 40);
		const events = json("api", `repos/{owner}/{repo}/issues/${pr}/timeline`, "--paginate", "-R", repo);
		assert.deepEqual(events.map((e: any) => [e.event, e.label?.name]), [["ready_for_review", undefined], ["labeled", "needs-human"]]);
		assert.ok(events.every((e: any) => Date.parse(e.created_at) > 0));
		const { workflow_runs: runs } = json("api", "repos/{owner}/{repo}/actions/runs?per_page=50", "-R", repo);
		const found = runs.find((r: any) => r.head_branch === "feature");
		assert.deepEqual([found.name, found.status, found.conclusion], ["Checks", "completed", "failure"]);
		assert.match(found.html_url, /\/actions\/runs\/\d+$/);
		assert.ok(Date.parse(found.created_at) > 0 && Date.parse(found.run_started_at) > 0 && Date.parse(found.updated_at) > 0, JSON.stringify(found));
	});

	test("a change to a PR moves its updatedAt, but resolving a thread does not; auto-merge goes off", async () => {
		const view = () => json("pr", "view", String(pr), "--json", "updatedAt,autoMergeRequest,state", "-R", repo);
		// Gitea's times are in whole seconds.
		const moves = async (act: () => unknown) => {
			await new Promise((done) => setTimeout(done, 1100));
			const before = view().updatedAt;
			await act();
			return view().updatedAt !== before;
		};
		let review: any;
		assert.ok(await moves(async () => (review = await gitea.api("POST", `${at}/pulls/${pr}/reviews`, { event: "COMMENT", body: "x", comments: [{ path: "a.txt", body: "c", new_position: 1 }] }))));
		const [comment] = await gitea.api("GET", `${at}/pulls/${pr}/reviews/${review.id}/comments`);
		assert.equal(await moves(() => gitea.api("POST", `${at}/pulls/comments/${comment.id}/resolve`)), false);
		assert.deepEqual(json("pr", "threads", String(pr), "--all", "-R", repo).map((t: any) => t.isResolved), [true]);
		assert.ok(await moves(() => forge("pr", "merge", String(pr), "--auto", "--squash", "-R", repo)));
		assert.ok(view().autoMergeRequest.enabledAt);
		assert.ok(await moves(() => forge("pr", "merge", String(pr), "--disable-auto", "-R", repo)));
		assert.deepEqual([view().autoMergeRequest, view().state], [null, "OPEN"]);
		assert.ok(await moves(() => forge("pr", "edit", String(pr), "--remove-label", "needs-human", "-R", repo)));
		assert.ok(await moves(() => forge("pr", "edit", String(pr), "--add-label", "needs-human", "-R", repo)));
	});

	test("an issue's URL tells it from a PR's, and is what a closing PR names", async () => {
		const issue = (await gitea.api("POST", `${at}/issues`, { title: "do it" })).number;
		await gitea.api("PATCH", `${at}/pulls/${pr}`, { body: `Closes #${issue}` });
		const found = json("issue", "view", String(issue), "--json", "state,url", "-R", repo);
		assert.match(found.url, new RegExp(`/tester/board/issues/${issue}$`));
		assert.match(json("issue", "view", String(pr), "--json", "url", "-R", repo).url, new RegExp(`/tester/board/pulls/${pr}$`));
		const [closed] = json("pr", "view", String(pr), "--json", "closingIssuesReferences", "-R", repo).closingIssuesReferences;
		assert.deepEqual([closed.url, closed.repository.owner.login, closed.repository.name], [found.url, "tester", "board"]);
		assert.equal(forge("pr", "view", String(pr), "--json", "state", "--jq", ".state", "-R", repo), "OPEN");
		assert.deepEqual(json("issue", "list", "--state", "open", "--label", "needs-triage", "--limit", "100", "--json", "number,title,labels", "-R", repo), []);
	});

	test("board-up.sh starts tingfinn, whose snapshot shows the open PR and the failed run", () => {
		const bin = tmpDir("bin-");
		fs.writeFileSync(path.join(bin, "herdr"), HERDR, { mode: 0o755 });
		env = { ...env, PATH: `${bin}:${env.PATH}`, FAKE_DIR: bin, PI_CODING_AGENT_DIR: path.join(bin, "agent"), XDG_STATE_HOME: path.join(bin, "state"), BOARD_UP_WAIT: "5" };
		run("bash", [BOARD_UP, "p1"]);
		const ran = fs.readFileSync(path.join(bin, "ran"), "utf8");
		const key = repo.replaceAll("/", "_");
		assert.ok(ran.includes(`/herr-nilsson/${key.replace(":", "\\:")}.decisions.json`) || ran.includes(`/herr-nilsson/${key}.decisions.json`), ran);
		// The same command, as a snapshot: without the train and the dispatcher, which a snapshot does not start.
		const shown = run("bash", ["-c", ran.replace(/(\S*\/tingfinn) --decisions/, "$1 snapshot --decisions")]);
		assert.match(shown, new RegExp(`#${pr}\\b`), shown);
		assert.match(shown, /held for verification/, shown);
		assert.doesNotMatch(shown, /forge (pr|api|issue)\b.*exit status/, shown);
	});

	test("the snapshot's Priority board shows each issue's Priority, tickets, done count and marks", async () => {
		for (const name of ["priority:high", "priority:medium", "ready-for-agent", "needs-triage"]) await gitea.api("POST", `${at}/labels`, { name, color: "#00ff00" });
		const create = (title: string, ...args: string[]) => Number(forge("issue", "create", "--title", title, "--body", "x", ...args, "-R", repo).split("/").pop());
		const spec = create("big spec", "--label", "priority:high");
		const closed = create("closed ticket", "--parent", String(spec));
		const landed = create("landed ticket", "--parent", String(spec));
		create("open ticket", "--parent", String(spec));
		forge("issue", "close", String(closed), "-R", repo);
		await file("landed.txt", "l\n", `spec/${spec}-big`);
		await gitea.api("POST", `${at}/pulls`, { title: "the spec", head: `spec/${spec}-big`, base: "main", body: `- [x] #${landed} landed` });
		const loose = create("loose end");
		const blocked = create("blocked work", "--label", "priority:medium", "--label", "ready-for-agent", "--blocked-by", String(loose));
		create("fresh report", "--label", "needs-triage");

		// A snapshot reads the order as stored for up to 6 minutes; an order without `--cached` stores it anew.
		run(process.execPath, ["--experimental-strip-types", path.join(ROOT, "scripts/slots.ts"), "order", "--repo", repo]);
		const ran = fs.readFileSync(path.join(env.FAKE_DIR!, "ran"), "utf8");
		const shown = run("bash", ["-c", ran.replace(/(\S*\/tingfinn) --decisions/, "$1 snapshot --decisions")]);
		const board = shown.split("## Priority board")[1]?.split("\n## ")[0] ?? "";
		const line = (text: string) => board.split("\n").find((l) => l.includes(text)) ?? "";
		const order = ["High · 1", `#${spec} big spec`, "Medium · 1", `#${blocked} blocked work`, "No priority", `#${loose} loose end`, "fresh report"];
		const found = order.map((text) => board.indexOf(text));
		assert.deepEqual(found, [...found].sort((a, b) => a - b), shown);
		assert.ok(found[0] >= 0, shown);
		assert.match(line("big spec"), /\b2\/3\b/, shown);
		assert.match(line("blocked work"), new RegExp(`blocked by #${loose}\\b`), shown);
		assert.match(shown, /## Needs triage[^\n]*\n\s*#\d+ fresh report/, shown);
	});

	test("the snapshot shows a PR's pending check, open thread and auto-merge", async () => {
		// No run of the workflow on this commit, so the check posted below is its only one, and stays pending.
		await gitea.api("POST", `${at}/contents/w.txt`, { content: Buffer.from("w\n").toString("base64"), message: "add w [skip ci]", branch: "main", new_branch: "waiting" });
		const { number, head } = await gitea.api("POST", `${at}/pulls`, { title: "the waiting one", head: "waiting", base: "main" });
		await gitea.api("POST", `${at}/statuses/${head.sha}`, { state: "pending", context: "slow" });
		const review = await gitea.api("POST", `${at}/pulls/${number}/reviews`, { event: "COMMENT", body: "x", comments: [{ path: "w.txt", body: "c", new_position: 1 }] });
		forge("pr", "merge", String(number), "--auto", "--squash", "-R", repo);

		const ran = fs.readFileSync(path.join(env.FAKE_DIR!, "ran"), "utf8");
		const shown = run("bash", ["-c", ran.replace(/(\S*\/tingfinn) --decisions/, "$1 snapshot --decisions")]);
		assert.match(shown, new RegExp(`#${number} the waiting one.*· CI running, 1 open threads, queued\\b`, "m"), shown);
	});
});
