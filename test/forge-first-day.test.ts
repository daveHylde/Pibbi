/**
 * A repository's first day on Gitea (ticket #596): a spec with two tickets goes from the work order through its branch,
 * draft PR, CI, ready gate and merge train, run as their callers run them, on a throwaway Gitea with a real runner and a
 * protected main. State, standing orders and the machine file are the test's own.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { queryGithubPr } from "../vendor/pi-starship/dist/chunks/github-pr-7ACDA6O4.ts";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SLOTS = path.join(ROOT, "scripts/slots.ts");
const CHECK = "Checks / test (pull_request)";
const WORKFLOW = `name: Checks
on: pull_request
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: "true"
`;
const BRANCH = "spec/1-first-day";

describe("a spec's first day on Gitea", { skip: noDocker, timeout: 15 * 60_000 }, () => {
	let gitea: Gitea;
	let dir: string;
	let env: NodeJS.ProcessEnv;
	const at = "/repos/tester/day";

	before(async () => {
		gitea = await startGitea();
		dir = await gitea.repo("day");
		const own = tmpDir("day-");
		for (const d of ["bin", "agent/herr-nilsson"]) fs.mkdirSync(path.join(own, d), { recursive: true });
		fs.writeFileSync(path.join(own, "bin/herdr"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		fs.writeFileSync(path.join(own, `agent/herr-nilsson/${new URL(gitea.url).host}_tester_day.decisions.json`), '{"merge_mode":{"mode":"all"}}');
		fs.writeFileSync(path.join(own, "machine.json"), JSON.stringify({ spec: 3, agent: 8, heavy: 1, unfinishedSpecs: 20 }));
		env = {
			...gitea.env,
			PATH: `${path.join(own, "bin")}${path.delimiter}${gitea.env.PATH}`,
			XDG_STATE_HOME: path.join(own, "state"),
			PI_CODING_AGENT_DIR: path.join(own, "agent"),
			SLOTS_MACHINE_FILE: path.join(own, "machine.json"),
			HERDR_PANE_ID: "",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "http.extraHeader",
			GIT_CONFIG_VALUE_0: `Authorization: token ${gitea.tokens.tester}`,
			GIT_AUTHOR_NAME: "tester",
			GIT_AUTHOR_EMAIL: "tester@example.com",
			GIT_COMMITTER_NAME: "tester",
			GIT_COMMITTER_EMAIL: "tester@example.com",
		};
		await gitea.runner();
		await gitea.api("POST", `${at}/contents/.gitea/workflows/checks.yml`, { content: Buffer.from(WORKFLOW).toString("base64"), message: "ci", branch: "main" });
		await gitea.api("POST", `${at}/branch_protections`, { rule_name: "main", enable_status_check: true, status_check_contexts: [CHECK], block_on_outdated_branch: true });
	});
	after(() => gitea?.stop());

	const run = (command: string, args: string[], timeout = 120_000) => spawnSync(command, args, { cwd: dir, env, input: "", encoding: "utf8", timeout });
	function ok(command: string, args: string[], timeout?: number): string {
		const done = run(command, args, timeout);
		assert.equal(done.status, 0, `${command} ${args.join(" ")}: ${done.stdout}${done.stderr}`);
		return done.stdout.trim();
	}
	const forge = (...args: string[]) => ok("forge", args);
	const git = (...args: string[]) => ok("git", args);
	const skill = (name: string, ...args: string[]) => ok("bash", [path.join(ROOT, "skills/pibbi", name), ...args], 5 * 60_000);
	const order = () => JSON.parse(ok(process.execPath, ["--experimental-strip-types", SLOTS, "order", "--json"])) as { repo: string; order: any[]; waiting: any[] };
	const view = (n: number, field: string) => JSON.parse(forge("pr", "view", `${n}`, "--json", field))[field];
	const created = (out: string) => Number(out.split("/").at(-1));

	test("the spec and both tickets are closed by the merged PR", async () => {
		for (const label of ["ready-for-agent", "priority:high", "needs-human"]) forge("label", "create", label);
		const issue = (title: string, ...more: string[]) => created(forge("issue", "create", "--title", title, "--body", "b", "--label", "ready-for-agent", ...more));
		const spec = issue("first day", "--label", "priority:high");
		const one = issue("ticket one", "--parent", `${spec}`);
		const two = issue("ticket two", "--parent", `${spec}`, "--blocked-by", `${one}`);
		const before = order();
		assert.deepEqual(before.order.map((i) => [i.number, i.tickets, i.started]), [[spec, 2, false]]);

		git("fetch", "-q", "origin", "main");
		git("checkout", "-q", "-b", BRANCH, "origin/main");
		git("commit", "-q", "--allow-empty", "-m", "chore: open spec");
		git("push", "-q", "origin", BRANCH);
		const closes = [spec, one, two].map((n) => `Closes #${n}`).join("\n");
		const pr = created(forge("pr", "create", "--draft", "--base", "main", "--head", BRANCH, "--title", "feat: first day", "--body", `- [ ] #${one}\n- [ ] #${two}\n\n${closes}`));
		assert.equal(view(pr, "isDraft"), true);
		assert.equal(order().order[0].started, true);
		assert.match(forge("pr", "list", "--state", "open", "--search", "head:spec/"), new RegExp(`^${pr}\t`));

		for (const ticket of [one, two]) {
			fs.writeFileSync(path.join(dir, `${ticket}.txt`), "done\n");
			git("add", `${ticket}.txt`);
			git("commit", "-q", "-m", `feat: ticket\n\nTicket: #${ticket}`);
			git("push", "-q", "origin", `HEAD:${BRANCH}`);
		}
		forge("pr", "ready", `${pr}`);
		skill("herr-nilsson/ci-watch.sh", `${pr}`);
		assert.match(skill("herr-nilsson/ci-watch.sh", "--wait", `${pr}`), /^0$/m);

		// The verify gate's read of the branch's open PR.
		const open = JSON.parse(forge("api", `repos/{owner}/{repo}/pulls?state=open&head={owner}:${encodeURIComponent(BRANCH)}`));
		assert.deepEqual(
			open.map((p: any) => [p.number, p.draft, p.head.ref, p.head.repo.full_name === p.base.repo.full_name]),
			[[pr, false, BRANCH, true]],
		);
		assert.equal(forge("api", "repos/{owner}/{repo}/pulls?state=open&head=somebody:main"), "[]");

		// The prompt's PR segment.
		const segment = await queryGithubPr(
			async (command: string, args: string[], options: any) => {
				const done = spawnSync(command, args, { cwd: options.cwd, env: options.environment, encoding: "utf8", timeout: 60_000 });
				return { code: done.status, stdout: done.stdout, stderr: done.stderr };
			},
			dir,
			undefined,
			Date.now(),
			{ environment: env },
		);
		assert.equal(Number(segment?.number), pr);

		// The wizard names the repository from its URL, and the board and the work order must mean the same one.
		assert.equal(forge("repo", "view", "--json", "url", "-q", ".url").replace(/^https?:\/\//, ""), before.repo);

		assert.equal(skill("merge-train/ready-gate.sh", `${pr}`), `queued #${pr}: auto-merge on; the merge train lands it`);
		for (const limit = Date.now() + 4 * 60_000; view(pr, "state") !== "MERGED"; ) {
			assert.ok(Date.now() < limit, "the PR was not merged");
			skill("merge-train/merge-train.sh", "--once", "--notify", "overseer");
			await new Promise((r) => setTimeout(r, 3000));
		}
		for (const n of [spec, one, two]) assert.equal(JSON.parse(forge("issue", "view", `${n}`, "--json", "state")).state, "CLOSED", `#${n}`);
		assert.deepEqual([order().order, order().waiting], [[], []]);
	});
});
