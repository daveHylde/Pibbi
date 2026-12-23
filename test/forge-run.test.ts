import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

// CI on a real Gitea with a real runner: `forge run …`, and the two scripts that wait for CI and judge it.
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi");
const CI_WATCH = path.join(SKILLS, "herr-nilsson/ci-watch.sh");
const CI_GREEN = path.join(SKILLS, "merge-train/ci-green.sh");

/** The branch says what its CI does. */
const WORKFLOW = `name: Checks
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo "marker-$GITHUB_REF_NAME"
          case "$GITHUB_REF_NAME" in
            fail*) exit 1 ;;
            flaky*) [ -f "/tmp/$GITHUB_REF_NAME" ] || { touch "/tmp/$GITHUB_REF_NAME"; exit 1; } ;;
            stuck*) [ -f "/tmp/$GITHUB_REF_NAME" ] || { touch "/tmp/$GITHUB_REF_NAME"; sleep 600; } ;;
          esac
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: echo lint
`;

describe("forge run on Gitea", { skip: noDocker, timeout: 15 * 60_000 }, () => {
	let gitea: Gitea;
	let dir: string;
	const at = "/repos/tester/ci";

	before(async () => {
		gitea = await startGitea();
		dir = await gitea.repo("ci");
		await file(".gitea/workflows/checks.yml", WORKFLOW, "main");
	});
	after(() => gitea?.stop());

	const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: dir, env: gitea.env, input: "", encoding: "utf8", timeout: 60_000 });
	const forge = (...args: string[]) => {
		const done = run("forge", args);
		assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.replace(/\n$/, "");
	};
	const fails = (...args: string[]) => {
		const done = run("forge", args);
		assert.notEqual(done.status, 0, `forge ${args.join(" ")}: ${done.stdout}`);
		return done.stderr;
	};
	const json = (...args: string[]) => JSON.parse(forge(...args));
	const list = (...args: string[]) => json("run", "list", ...args, "--json", "databaseId,workflowName,status,conclusion");

	/** A commit on `branch`, made from main when it is new; its SHA. */
	async function file(name: string, content: string, branch: string): Promise<string> {
		const to = branch === "main" ? { branch } : { branch: "main", new_branch: branch };
		const done = await gitea.api("POST", `${at}/contents/${name}`, { content: Buffer.from(content).toString("base64"), message: `add ${name}`, ...to });
		return done.commit.sha;
	}
	/** A branch with one commit and a PR for it. */
	async function feature(branch: string) {
		const sha = await file(branch, `${branch}\n`, branch);
		const pr = await gitea.api("POST", `${at}/pulls`, { title: branch, head: branch, base: "main" });
		return { sha, pr: String(pr.number) };
	}
	async function until<T>(what: string, read: () => T, done: (value: T) => boolean): Promise<T> {
		for (const limit = Date.now() + 90_000; ; ) {
			const value = read();
			if (done(value)) return value;
			assert.ok(Date.now() < limit, `${what}: still ${JSON.stringify(value)}`);
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	const finished = (sha: string) => until("the runs finish", () => list("--commit", sha), (runs) => runs.length > 0 && runs.every((r: any) => r.status === "completed"));

	/** ci-watch.sh in the background; resolves with the result it wrote. */
	function watch(pr: string): Promise<{ status: number | null; err: string }> {
		const results = tmpDir("ci-watch-gitea-");
		const env: Record<string, string> = { ...gitea.env, CI_WATCH_DIR: results };
		const child = spawn("bash", [CI_WATCH, pr], { cwd: dir, env, stdio: "ignore", timeout: 3 * 60_000 });
		return new Promise((done) =>
			child.on("close", () => {
				const read = (kind: string) => (fs.existsSync(path.join(results, `ci-${pr}.${kind}`)) ? fs.readFileSync(path.join(results, `ci-${pr}.${kind}`), "utf8") : "");
				done({ status: Number(read("exit").trim() || "-1"), err: read("err") });
			}),
		);
	}

	test("ci-watch.sh waits for CI that has not started yet; a commit status with no run counts", async () => {
		// Pushed with no CI yet: the branch's workflow is taken away, and a status arrives only later.
		await gitea.api("POST", `${at}/branches`, { new_branch_name: "bare", old_branch_name: "main" });
		const workflow = await gitea.api("GET", `${at}/contents/.gitea/workflows/checks.yml?ref=bare`);
		await gitea.api("DELETE", `${at}/contents/.gitea/workflows/checks.yml`, { branch: "bare", sha: workflow.sha, message: "no CI" });
		const sha = (await gitea.api("GET", `${at}/branches/bare`)).commit.id;
		const pr = await gitea.api("POST", `${at}/pulls`, { title: "bare", head: "bare", base: "main" });
		const before = list("--commit", sha);
		assert.deepEqual(before, []);

		const result = watch(String(pr.number));
		await new Promise((r) => setTimeout(r, 5000));
		await gitea.api("POST", `${at}/statuses/${sha}`, { state: "success", context: "external" });

		assert.deepEqual(await result, { status: 0, err: "" });
		assert.deepEqual(list("--commit", sha), [{ databaseId: 0, workflowName: "external", status: "completed", conclusion: "success" }]);
		assert.equal(run("bash", [CI_GREEN, String(pr.number)]).status, 0);
		assert.match(fails("run", "rerun", "0"), /commit status/);
	});

	test("runs are listed by commit and by branch in GitHub's words, before and after a runner takes them", async () => {
		const { sha } = await feature("fine");
		const queued = await until("the run shows", () => list("--commit", sha), (runs) => runs.length > 0);
		assert.deepEqual(queued.map((r: any) => [r.workflowName, r.status, r.conclusion]), [["Checks", "queued", ""]]);

		await gitea.runner();
		const [done] = await finished(sha);
		assert.equal(done.conclusion, "success");
		assert.deepEqual(list("--branch", "fine"), [done]);
		assert.deepEqual(list("-b", "fine", "-c", sha, "-L", "1"), [done]);
		assert.deepEqual(list("--branch", "nothing-here"), []);
		assert.match(forge("run", "list", "--branch", "fine"), new RegExp(`^completed\tsuccess\t.*\tChecks\tfine\tpush\t${done.databaseId}$`));
		assert.equal(forge("run", "list", "--commit", sha, "--json", "createdAt", "--jq", ".[].createdAt > \"2000\""), "true");

		const view = json("run", "view", String(done.databaseId), "--json", "databaseId,status,conclusion,jobs");
		assert.deepEqual([view.status, view.conclusion], ["completed", "success"]);
		assert.deepEqual(view.jobs.map((j: any) => [j.name, j.status, j.conclusion]).sort(), [["lint", "completed", "success"], ["test", "completed", "success"]]);
		assert.match(forge("run", "view", String(done.databaseId)), /Checks.*\n[\s\S]*success\ttest/);
		assert.equal(forge("run", "view", String(done.databaseId), "--log-failed"), "");
	});

	test("given a failed run, when its failed jobs are rerun, then the new result is reported", async () => {
		const { sha, pr } = await feature("flaky");
		const [failed] = await finished(sha);
		assert.equal(failed.conclusion, "failure");
		const id = String(failed.databaseId);

		const log = forge("run", "view", id, "--log-failed");
		assert.match(log, /^test\t.*marker-flaky$/m);
		assert.doesNotMatch(log, /^lint\t/m);

		forge("run", "rerun", id, "--failed");
		const [again] = await until("the rerun succeeds", () => list("--commit", sha), (runs) => runs[0].conclusion === "success");
		assert.equal(again.databaseId, failed.databaseId);
		assert.equal(run("bash", [CI_GREEN, pr]).status, 0);

		assert.match(fails("run", "rerun", id, "--failed"), /no failed jobs/);
		assert.match(fails("run", "cancel", id), /already completed/);
		forge("run", "rerun", id);
		await finished(sha);
	});

	test("ci-watch.sh and ci-green.sh report a failed check as failed", async () => {
		const { sha, pr } = await feature("fail");
		assert.equal((await watch(pr)).status, 1);
		const [failed] = await finished(sha);
		const green = run("bash", [CI_GREEN, pr]);
		assert.equal(green.status, 1);
		assert.match(green.stderr, new RegExp(`Checks ${failed.databaseId} completed/failure`));
	});

	test("a cancelled run is reported as such, and ci-green.sh reruns it", async () => {
		const { sha, pr } = await feature("stuck");
		const [running] = await until("the run starts", () => list("--commit", sha), (runs) => runs[0]?.status === "in_progress");
		const id = String(running.databaseId);
		assert.match(fails("run", "rerun", id), /not done/);
		assert.match(fails("run", "view", id, "--log-failed"), /still in progress/);
		const result = watch(pr);
		forge("run", "cancel", id);

		assert.equal((await result).status, 1);
		const [cancelled] = await finished(sha);
		assert.equal(cancelled.conclusion, "cancelled");
		assert.equal(json("pr", "checks", pr, "--json", "bucket").some((c: any) => c.bucket === "cancel"), true);

		assert.equal(run("bash", [CI_GREEN, pr]).status, 1);
		await until("ci-green's rerun succeeds", () => list("--commit", sha), (runs) => runs[0].conclusion === "success");
		assert.equal(run("bash", [CI_GREEN, pr]).status, 0);
	});

	test("a run a pull request started is listed under its branch", async () => {
		await file(".gitea/workflows/pr.yml", "on: pull_request\njobs:\n  review:\n    runs-on: ubuntu-latest\n    steps:\n      - run: exit 0\n", "main");
		const { sha } = await feature("proposed");
		const rows = await until("both runs show", () => forge("run", "list", "--branch", "proposed").split("\n"), (found) => found.length === 2);
		assert.deepEqual(rows.map((row) => row.split("\t").slice(3, 6)).sort(), [["Checks", "proposed", "push"], ["pr.yml", "proposed", "pull_request"]]);
		await finished(sha);
	});

	test("a workflow file Gitea cannot read fails its run without a job, which the log says", async () => {
		const sha = await file(".gitea/workflows/broken.yml", "on: push\njobs:\n  j: [\n", "unreadable");
		const runs = await until("the broken run fails", () => list("--commit", sha), (found) => found.some((r: any) => r.conclusion === "failure"));
		const broken = runs.find((r: any) => r.conclusion === "failure");
		assert.match(fails("run", "view", String(broken.databaseId), "--log-failed"), /no job/);
	});

	test("pr checks --watch returns when the checks are done, and takes its options only with it", async () => {
		const { sha, pr } = await feature("fine-watched");
		await until("the run shows", () => list("--commit", sha), (runs) => runs.length > 0);
		assert.match(forge("pr", "checks", pr, "--watch", "--interval", "1"), /pass/);
		assert.match(fails("pr", "checks", pr, "--fail-fast"), /need --watch/);
		assert.match(fails("pr", "checks", pr, "--watch", "--json", "bucket"), /does not go with --watch/);
		assert.match(fails("pr", "checks", pr, "--watch", "--interval", "0"), /not a positive number/);
	});

	test("a run with more jobs than one page holds says all of them", async () => {
		// No runner has this label: the jobs are there and wait.
		const jobs = Array.from({ length: 53 }, (_, i) => `  j${i}:\n    runs-on: nobody\n    steps:\n      - run: exit 0\n`).join("");
		const sha = await file(".gitea/workflows/wide.yml", `on: push\njobs:\n${jobs}`, "wide");
		const runs = await until("the wide run shows", () => list("--commit", sha), (found) => found.some((r: any) => r.workflowName === "wide.yml"));
		const id = String(runs.find((r: any) => r.workflowName === "wide.yml").databaseId);
		assert.equal(json("run", "view", id, "--json", "jobs").jobs.length, 53);
		forge("run", "cancel", id);
	});

	test("what is not covered on Gitea is said", () => {
		assert.match(fails("run", "watch", "1"), /not covered on Gitea/);
		assert.match(fails("run", "list", "--workflow", "checks.yml"), /not covered on Gitea/);
		assert.match(fails("run", "view"), /needs the run's id/);
		assert.match(fails("run", "view", "999999"), /404/);
		assert.match(fails("api", "repos/{owner}/{repo}/git/ref/heads/no-such", "--jq", ".object.sha"), /404/);
	});
});
