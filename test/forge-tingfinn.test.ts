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
const noGo = spawnSync("go", ["version"]).status !== 0 && "no Go";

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
		assert.match(shown, /needs-human|needs you/i, shown);
		assert.match(shown, /## Actions[\s\S]*Checks/, shown);
		assert.doesNotMatch(shown, /forge (pr|api|issue)\b.*exit status/, shown);
		process.stderr.write(shown);
	});
});
