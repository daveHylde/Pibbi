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
const CI_WATCH = path.join(SKILLS, "shippediduda/ci-watch.sh");
const CI_GREEN = path.join(SKILLS, "merge-train/ci-green.sh");
const UPLOAD = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/upload-artifact.sh"));
// A zip of TestResults/a.trx, holding "trx-content".
const ZIP = "UEsDBBQAAAAAAAAAIVzIMPaUDAAAAAwAAAARAAAAVGVzdFJlc3VsdHMvYS50cnh0cngtY29udGVudApQSwECFAMUAAAAAAAAACFcyDD2lAwAAAAMAAAAEQAAAAAAAAAAAAAAgAEAAAAAVGVzdFJlc3VsdHMvYS50cnhQSwUGAAAAAAEAAQA/AAAAOwAAAAAA";

/** Started by hand only: says its inputs and how often it has run, and keeps two artifacts. */
const DEPLOY = `name: Deploy Run
on:
  workflow_dispatch:
    inputs:
      tag:
        required: true
      size:
        type: choice
        options: [small, big]
        default: small
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - shell: bash
        run: |
          n=$(($(cat /tmp/deploys-$GITHUB_RUN_ID 2>/dev/null || echo 0) + 1)); echo $n >/tmp/deploys-$GITHUB_RUN_ID
          echo "tag=\${{ inputs.tag }} size=\${{ inputs.size }} try=$n"
          echo ${UPLOAD.toString("base64")} | base64 -d >/tmp/upload.sh
          echo ${ZIP} | base64 -d >/tmp/a.zip
          bash /tmp/upload.sh test-results /tmp/a.zip
          bash /tmp/upload.sh other /tmp/a.zip
  never:
    if: false
    runs-on: ubuntu-latest
    steps:
      - run: exit 1
`;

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

	/** What the verify gate's lookup says of the jobs with this name on a commit. */
	const conclusions = (sha: string, name: string): (string | null)[] =>
		json("api", `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100`).check_runs.map((r: any) => r.conclusion);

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
		assert.equal(json("run", "list", "--commit", sha, "--json", "headSha")[0].headSha, sha);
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

		// One job, by its id, with or without its run.
		const { headSha, jobs } = json("run", "view", id, "--json", "headSha,jobs");
		assert.equal(headSha, sha);
		assert.deepEqual(json("run", "list", "--commit", sha, "--json", "headSha"), [{ headSha: sha }]);
		const job = (name: string) => String(jobs.find((j: any) => j.name === name).databaseId);
		assert.equal(forge("run", "view", "--job", job("test"), "--log"), log);
		assert.equal(forge("run", "view", id, "-j", job("test"), "--log-failed"), log);
		assert.match(forge("run", "view", "--job", job("lint"), "--log"), /^lint\t/);
		assert.equal(forge("run", "view", "--job", job("lint"), "--log-failed"), "");
		assert.equal(forge("run", "view", "--job", job("lint")).split("\n").slice(1).join("\n"), `success\tlint\t${job("lint")}`);
		assert.equal(json("run", "view", "--job", job("lint"), "--json", "databaseId").databaseId, failed.databaseId);
		assert.match(fails("run", "view", "--job", "lint"), /needs the job's id/);
		assert.match(fails("run", "view", "--job", job("lint"), "--attempt", "1"), /--job does not go with --attempt/);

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
		assert.deepEqual(conclusions(sha, "Checks / test (push)"), ["failure"]);
	});

	test("check-runs shows two jobs of one name both, so that a green one never hides a red one", async () => {
		const twin = (exit: number) => `name: Twin\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: exit ${exit}\n`;
		await file(".gitea/workflows/twin-red.yml", twin(1), "twins");
		const green = { content: Buffer.from(twin(0)).toString("base64"), message: "add twin-green.yml", branch: "twins" };
		const { sha } = (await gitea.api("POST", `${at}/contents/.gitea/workflows/twin-green.yml`, green)).commit;
		const both = await until("both twins finish", () => conclusions(sha, "Twin / test (push)"), (found) => found.length === 2 && !found.includes(null));
		assert.deepEqual(both.sort(), ["failure", "success"]);
	});

	test("a cancelled run is reported as such, and ci-green.sh reruns it", async () => {
		const { sha, pr } = await feature("stuck");
		const [running] = await until("the run starts", () => list("--commit", sha), (runs) => runs[0]?.status === "in_progress");
		const id = String(running.databaseId);
		assert.match(fails("run", "rerun", id), /not done/);
		assert.match(fails("run", "view", id, "--log-failed"), /still in progress/);
		const job = String(json("run", "view", id, "--json", "jobs").jobs.find((j: any) => j.name === "test").databaseId);
		for (const log of ["--log", "--log-failed"]) assert.match(fails("run", "view", "--job", job, log), /still in progress/);
		const result = watch(pr);
		forge("run", "cancel", id);

		assert.equal((await result).status, 1);
		const [cancelled] = await finished(sha);
		assert.equal(cancelled.conclusion, "cancelled");
		assert.ok(conclusions(sha, "Checks / test (push)").includes("cancelled"));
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

		// As the setup report asks: the runs pull requests started in a span of time, and the pull requests last updated.
		const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
		const started = (from: string, to: string) => json("api", `repos/{owner}/{repo}/actions/runs?event=pull_request&created=${from}..${to}&per_page=100&page=1`);
		const { total_count, workflow_runs } = started(day(-1), day(1));
		assert.deepEqual([total_count, workflow_runs.map((r: any) => [r.name, r.head_branch, r.conclusion])], [1, [["pr.yml", "proposed", "success"]]]);
		assert.ok(Date.parse(workflow_runs[0].updated_at) >= Date.parse(workflow_runs[0].run_started_at));
		assert.equal(started(day(-3), day(-2)).total_count, 0);
		assert.match(fails("api", "repos/{owner}/{repo}/actions/runs?created=soon"), /<from>\.\.<to>/);
		assert.match(fails("api", "repos/{owner}/{repo}/actions/runs?event=push"), /only with `created=/);
		assert.match(fails("api", "repos/{owner}/{repo}/pulls?head=tester:proposed&sort=updated"), /takes `sort` only for/);
		const updated = (page: number) => json("api", `repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=2&page=${page}`);
		const [first, second] = updated(1);
		assert.equal(updated(1).length, 2);
		assert.ok(Date.parse(first.updated_at) >= Date.parse(second.updated_at));
		assert.ok(!updated(2).some((pr: any) => [first.number, second.number].includes(pr.number)));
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

	test("--version and auth status say that forge is there and signed in to this repo's Gitea", () => {
		assert.match(forge("--version"), /^forge version \S+ \(Pibbi\), for Gitea$/);
		const host = new URL(gitea.url).host;
		assert.equal(forge("auth", "status"), `${host}\n  ✓ Logged in to ${host} account tester (tea login tester)`);
		assert.match(fails("auth", "status", "--hostname", "nowhere.test"), /tea login add --url https:\/\/nowhere\.test/);
		assert.match(fails("auth", "status", "--show-token"), /--show-token is not covered/);
	});

	let deployed = "";

	test("workflow run starts a workflow with its inputs, and refuses what GitHub would", async () => {
		await file(".gitea/workflows/deploy.yml", DEPLOY, "main");
		assert.match(fails("workflow", "run", "deploy.yml", "-f", "tag=v1", "-f", "tga=v1"), /Unexpected inputs provided: \["tga"\]/);
		assert.match(fails("workflow", "run", "deploy.yml"), /Required input 'tag' not provided/);
		assert.match(fails("workflow", "run", "deploy.yml", "-f", "tag=v1", "-f", "size=huge"), /'huge' is not one of size's options/);
		assert.match(fails("workflow", "run", "deploy.yml", "-f", "tag"), /key=value/);
		assert.match(fails("workflow", "run", "nothing.yml"), /could not find any workflows named nothing\.yml/);
		assert.match(fails("workflow", "run", "checks.yml"), /workflow_dispatch/);
		assert.match(fails("workflow", "run"), /needs a workflow/);
		assert.deepEqual(list("--workflow", "deploy.yml"), []);

		const started = run("forge", ["workflow", "run", "deploy.yml", "-f", "tag=v1"]);
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stderr, /Created workflow_dispatch event for deploy\.yml at main/);
		deployed = /\/actions\/runs\/(\d+)$/m.exec(started.stdout.trim())![1];
	});

	test("run list filters by workflow, event and status, and says the branch", async () => {
		const query = ["--json", "databaseId,headBranch,status,conclusion"];
		const found = await until("the deploy succeeds", () => json("run", "list", "--workflow", "Deploy Run", ...query), (runs) => runs[0]?.status === "completed");
		assert.deepEqual(found, [{ databaseId: Number(deployed), headBranch: "main", status: "completed", conclusion: "success" }]);
		assert.deepEqual(json("run", "list", "-w", "deploy.yml", "-e", "workflow_dispatch", "-s", "success", ...query), found);
		assert.deepEqual(json("run", "list", "--status", "completed", "--event", "workflow_dispatch", ...query), found);
		assert.deepEqual(json("run", "list", "--workflow", "deploy.yml", "--event", "push", ...query), []);
		assert.deepEqual(json("run", "list", "--workflow", "deploy.yml", "--status", "failure", ...query), []);
		assert.ok(json("run", "list", "--event", "pull_request", ...query).every((r: any) => r.headBranch !== "main"));
		assert.match(fails("run", "list", "--status", "green"), /invalid argument "green"/);
		assert.match(fails("run", "list", "--workflow", "nothing.yml"), /could not find any workflows named nothing\.yml/);
		// A commit status is no run of a workflow, but it has a status.
		const sha = (await gitea.api("GET", `${at}/branches/bare`)).commit.id;
		assert.deepEqual(list("--commit", sha, "--workflow", "deploy.yml"), []);
		assert.deepEqual(list("--commit", sha, "--event", "push"), []);
		assert.equal(list("--commit", sha, "--status", "success").length, 1);
		assert.deepEqual(list("--commit", sha, "--status", "failure"), []);
	});

	test("run view --log prints every job's log, of the attempt asked for, and api reads the run and its jobs", async () => {
		const log = forge("run", "view", deployed, "--log");
		assert.match(log, /^deploy\tUNKNOWN STEP\t\d{4}-\d\d-\d\dT[\d:.]+Z tag=v1 size=small try=1$/m);
		assert.doesNotMatch(log, /^never\t/m);

		forge("run", "rerun", deployed);
		await until("the rerun succeeds", () => list("--workflow", "deploy.yml"), (runs) => runs[0].status === "completed" && /try=2/.test(run("forge", ["run", "view", deployed, "--log"]).stdout));
		assert.match(forge("run", "view", deployed, "--log", "--attempt", "1"), /try=1$/m);
		assert.equal(json("run", "view", deployed, "--attempt", "1", "--json", "jobs").jobs.length, 2);
		assert.match(fails("run", "view", deployed, "--attempt", "9"), /404/);
		assert.match(fails("run", "view", deployed, "--attempt", "x"), /--attempt x/);
		assert.match(fails("run", "view", deployed, "--log", "--log-failed"), /only one of/);
		assert.match(fails("run", "view", deployed, "--log", "--json", "jobs"), /does not go with/);

		const sha = (await gitea.api("GET", `${at}/branches/main`)).commit.id;
		const runs = "repos/{owner}/{repo}/actions/runs";
		assert.equal(forge("api", `${runs}/${deployed}`, "--jq", ".head_sha"), sha);
		const jobs = (ref: string) => json("api", `${runs}/${ref}/jobs`).jobs;
		const latest = jobs(deployed);
		assert.deepEqual(latest.map((j: any) => [j.name, j.conclusion]).sort(), [["deploy", "success"], ["never", "skipped"]]);
		assert.ok(latest.find((j: any) => j.name === "deploy").steps[0].started_at);
		assert.deepEqual(jobs(`${deployed}/attempts/1`).map((j: any) => j.run_attempt), [1, 1]);
		assert.match(fails("api", "repos/{owner}/{repo}/actions/workflows"), /actions\/workflows` is not covered on Gitea/);
		assert.match(fails("api", `${runs}/${deployed}`, "--paginate"), /--paginate is not covered/);
		assert.match(fails("api", "zen", "--jq", "."), /--jq is not covered/);
	});

	test("run download unpacks a run's artifacts as gh lays them out", async () => {
		const read = (...parts: string[]) => fs.readFileSync(path.join(...parts, "TestResults/a.trx"), "utf8");
		const one = tmpDir("download-");
		forge("run", "download", deployed, "-n", "test-results", "-D", one);
		assert.equal(read(one), "trx-content\n");
		assert.match(fails("run", "download", deployed, "--name", "test-results", "--dir", one), /already exists/);
		const all = tmpDir("download-");
		forge("run", "download", deployed, "--dir", all);
		assert.deepEqual([read(all, "test-results"), read(all, "other")], ["trx-content\n", "trx-content\n"]);
		assert.match(fails("run", "download", deployed, "-n", "nothing", "-D", tmpDir("download-")), /no artifact matches/);
		const [plain] = list("--workflow", "checks.yml", "--limit", "1");
		assert.match(fails("run", "download", String(plain.databaseId)), /no valid artifacts found to download.*upload-artifact v4/);
		assert.match(fails("run", "download"), /needs the run's id/);
	});

	test("a commit's statuses through api, and a pull request's statusCheckRollup, in GitHub's words", async () => {
		const { sha, pr } = await feature("rolled");
		await finished(sha);
		await gitea.api("POST", `${at}/statuses/${sha}`, { state: "failure", context: "kustomization/jobbi/x" });
		await gitea.api("POST", `${at}/statuses/${sha}`, { state: "pending", context: "kustomization/jobbi/x", target_url: "https://flux.test/x" });

		const statuses = `repos/{owner}/{repo}/commits/${sha}/statuses`;
		const pages = json("api", "--paginate", "--slurp", `${statuses}?per_page=100`);
		assert.equal(pages.length, 1);
		const flux = pages[0].filter((s: any) => s.context === "kustomization/jobbi/x");
		// Newest first, as on GitHub.
		assert.deepEqual(flux.map((s: any) => s.state), ["pending", "failure"]);
		assert.ok(flux[0].created_at);
		assert.equal(json("api", `${statuses}?per_page=1`).length, 1);
		assert.equal(json("api", "--paginate", statuses).length, pages[0].length);
		assert.equal(forge("api", statuses, "--jq", ".[0].context"), "kustomization/jobbi/x");
		assert.match(fails("api", "--slurp", statuses), /--slurp needs --paginate/);
		assert.match(fails("api", "--paginate", "--slurp", statuses, "--jq", "."), /--slurp does not go with --jq/);
		assert.match(fails("api", `${statuses}?sort=oldest`), /not covered on Gitea/);

		// The verify gate's lookup of a job's result.
		const checkRuns = (query: string) => json("api", `repos/{owner}/{repo}/commits/${sha}/check-runs?${query}`);
		const job = "Checks / test (push)";
		const green = { name: job, status: "completed", conclusion: "success", head_sha: sha };
		assert.deepEqual(checkRuns(`check_name=${encodeURIComponent(job)}&per_page=100`), { total_count: 1, check_runs: [green] });
		assert.deepEqual(checkRuns("check_name=test&per_page=100"), { total_count: 0, check_runs: [] });
		// A status that is no Actions job is no check run.
		assert.deepEqual(checkRuns("check_name=kustomization%2Fjobbi%2Fx"), { total_count: 0, check_runs: [] });
		assert.ok(checkRuns("per_page=100").check_runs.some((r: any) => r.name === job));
		assert.match(fails("api", `repos/{owner}/{repo}/commits/${sha}/check-runs?filter=all`), /not covered on Gitea/);

		const rollup = json("pr", "view", pr, "--json", "statusCheckRollup").statusCheckRollup;
		const check = rollup.find((c: any) => c.name === "Checks / test (push)");
		assert.deepEqual(
			{ ...check, startedAt: typeof check.startedAt, completedAt: typeof check.completedAt, detailsUrl: /\/actions\/runs\/\d+\/jobs\/\d+$/.test(check.detailsUrl) },
			{ __typename: "CheckRun", name: "Checks / test (push)", workflowName: "Checks", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "string", completedAt: "string", detailsUrl: true },
		);
		const external = rollup.find((c: any) => c.context === "kustomization/jobbi/x");
		assert.deepEqual({ ...external, startedAt: typeof external.startedAt }, { __typename: "StatusContext", context: "kustomization/jobbi/x", state: "PENDING", targetUrl: "https://flux.test/x", startedAt: "string" });
	});

	test("statusCheckRollup says a job that has not finished is queued or in progress", async () => {
		await file(".gitea/workflows/waiting.yml", "on: pull_request\njobs:\n  idle:\n    runs-on: nobody\n    steps:\n      - run: exit 0\n", "main");
		const { pr, sha } = await feature("unfinished");
		const idle = await until(
			"the job shows",
			() => json("pr", "view", pr, "--json", "statusCheckRollup").statusCheckRollup.find((c: any) => c.name.includes("idle")),
			(found) => !!found,
		);
		assert.deepEqual([idle.status, idle.conclusion, idle.completedAt], ["QUEUED", "", "0001-01-01T00:00:00Z"]);
		const { check_runs } = json("api", `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(idle.name)}`);
		assert.deepEqual(check_runs, [{ name: idle.name, status: "in_progress", conclusion: null, head_sha: sha }]);
	});

	test("what is not covered on Gitea is said", () => {
		assert.match(fails("run", "watch", "1"), /not covered on Gitea/);
		assert.match(fails("run", "list", "--all"), /not covered on Gitea/);
		assert.match(fails("run", "view"), /needs the run's id/);
		assert.match(fails("run", "view", "999999"), /404/);
		assert.match(fails("api", "repos/{owner}/{repo}/git/ref/heads/no-such", "--jq", ".object.sha"), /404/);
	});
});
