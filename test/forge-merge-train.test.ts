import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

// The merge train on a real Gitea with a real runner and a protected main: the ready gate, the train order and the train.
const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/merge-train");
const CHECK = "Checks / test (pull_request)";

/** The head branch says what its CI does. */
const WORKFLOW = `name: Checks
on: pull_request
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: |
          case "$GITHUB_HEAD_REF" in
            fail*) exit 1 ;;
            flaky*) [ -f "/tmp/$GITHUB_HEAD_REF" ] || { touch "/tmp/$GITHUB_HEAD_REF"; exit 1; } ;;
          esac
`;

describe("the merge train on Gitea", { skip: noDocker, timeout: 15 * 60_000 }, () => {
	let gitea: Gitea;
	let dir: string;
	let env: Record<string, string>;
	let state: string;
	const at = "/repos/tester/train";
	const agent = tmpDir("agent-");
	let key: string; // what the repo's files are named by: its host, owner and name

	before(async () => {
		gitea = await startGitea();
		dir = await gitea.repo("train");
		key = `${new URL(gitea.url).host}_tester_train`;
		const bin = tmpDir("herdr-");
		fs.writeFileSync(path.join(bin, "herdr"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		state = tmpDir("state-");
		env = { ...gitea.env, PATH: `${bin}${path.delimiter}${gitea.env.PATH}`, XDG_STATE_HOME: state, PI_CODING_AGENT_DIR: agent };
		fs.mkdirSync(path.join(agent, "herr-nilsson"));
		fs.writeFileSync(path.join(agent, `herr-nilsson/${key}.decisions.json`), '{"merge_mode":{"mode":"all"}}');
		await gitea.runner();
		await file(".gitea/workflows/checks.yml", WORKFLOW, "main");
		await file("shared.txt", "one\n", "main");
		await gitea.api("POST", `${at}/labels`, { name: "needs-human", color: "#ff0000" });
		await gitea.api("POST", `${at}/branch_protections`, {
			rule_name: "main",
			enable_push: true,
			enable_status_check: true,
			status_check_contexts: [CHECK],
			block_on_outdated_branch: true,
		});
	});
	after(() => gitea?.stop());

	const file = (name: string, content: string, branch: string, from?: string, says = "") =>
		gitea.api("POST", `${at}/contents/${name}`, {
			content: Buffer.from(content).toString("base64"),
			message: `add ${name}${says}`,
			...(from ? { branch: from, new_branch: branch } : { branch }),
		});

	async function change(name: string, content: string, branch: string): Promise<void> {
		const { sha } = await gitea.api("GET", `${at}/contents/${name}`);
		await gitea.api("PUT", `${at}/contents/${name}`, { content: Buffer.from(content).toString("base64"), message: `change ${name}`, sha, new_branch: branch, branch: "main" });
	}

	/** A pull request of `branch`, which adds or changes a file; `says` ends the commit's message. */
	async function open(branch: string, name = `${branch}.txt`, content = `${branch}\n`, body = "", says = ""): Promise<number> {
		if (name === "shared.txt") await change(name, content, branch);
		else await file(name, content, branch, "main", says);
		return (await gitea.api("POST", `${at}/pulls`, { title: branch, head: branch, base: "main", body })).number;
	}

	const run = (script: string, args: string[]) =>
		spawnSync("bash", [path.join(SKILL, script), ...args], { cwd: dir, env, input: "", encoding: "utf8", timeout: 120_000 });
	const forge = (...args: string[]) => {
		const done = spawnSync("forge", args, { cwd: dir, env, input: "", encoding: "utf8", timeout: 60_000 });
		assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.replace(/\n$/, "");
	};
	const view = (n: number, field: string) => JSON.parse(forge("pr", "view", `${n}`, "--json", field))[field];
	const gate = (n: number, ...args: string[]) => {
		const done = run("ready-gate.sh", [...args, `${n}`]);
		return { code: done.status, out: done.stdout.trim(), err: done.stderr };
	};
	const round = () => {
		const done = run("merge-train.sh", ["--once", "--notify", "overseer"]);
		assert.equal(done.status, 0, done.stderr);
		return done.stdout + done.stderr;
	};
	const status = () => JSON.parse(fs.readFileSync(path.join(state, "merge-train", key, "status.json"), "utf8"));
	const told = () => fs.readFileSync(path.join(state, "merge-train", key, "outbox"), "utf8");

	async function until<T>(what: string, poll: () => T | undefined | false | Promise<T | false>, pause = 3000): Promise<T> {
		for (const limit = Date.now() + 4 * 60_000; ; ) {
			const found = await poll();
			if (found) return found;
			assert.ok(Date.now() < limit, `${what} did not happen`);
			await new Promise((r) => setTimeout(r, pause));
		}
	}
	const settled = (n: number) =>
		until(`CI on #${n}`, () => {
			const done = run("ci-green.sh", [`${n}`]);
			const running = /running|waiting|queued|pending|no CI run/.test(done.stderr);
			return !running && { code: done.status };
		});
	const log: string[] = [];
	const rounds = (what: string, done: () => boolean) =>
		until(what, () => (log.push(round()), done()), 5000);

	test("two queued PRs land one after the other, the train bringing each level", async () => {
		const first = await open("first");
		const second = await open("second");
		await settled(first);
		await settled(second);
		await file("moved.txt", "main moved\n", "main");

		for (const n of [first, second]) {
			const queued = gate(n);
			assert.deepEqual([queued.code, queued.out], [0, `queued #${n}: auto-merge on; the merge train lands it`], queued.err);
		}
		assert.equal(view(second, "state"), "OPEN");

		const order: number[] = [];
		await rounds("both PRs merged", () => {
			for (const n of [first, second]) if (!order.includes(n) && view(n, "state") === "MERGED") order.push(n);
			// The second is brought level only once the first has landed.
			if (!order.includes(first)) assert.equal(view(second, "mergeStateStatus"), "BEHIND");
			return order.length === 2;
		});
		assert.deepEqual(order, [first, second]);
		await rounds("the merges are told", () => told().includes(`merged #${second}.`) || log.join("").includes(`merged #${second}.`));
		assert.match(log.join(""), new RegExp(`brought #${first} level with main[\\s\\S]*brought #${second} level with main`));
	});

	test("the ready gate does not queue a PR with a failed check, and the train takes it off after one rerun", async () => {
		const n = await open("fail-always");
		await settled(n);
		const refused = gate(n);
		assert.equal(refused.code, 1, refused.err);
		assert.match(refused.out, /^not-ready #\d+: CI: /);
		forge("pr", "merge", `${n}`, "--squash", "--auto");
		log.length = 0;
		await rounds("the PR is pulled", () => status().last_pulled?.pr === n);
		assert.match(log.join(""), /rerunning the failed jobs once/);
		assert.match(status().last_pulled.reason, /failed again after one rerun/);
		assert.equal(view(n, "autoMergeRequest"), null);
	});

	test("a flaky failure is rerun and the PR lands", async () => {
		const n = await open("flaky-once");
		await settled(n);
		forge("pr", "merge", `${n}`, "--squash", "--auto");
		log.length = 0;
		await rounds("the PR merged", () => view(n, "state") === "MERGED");
		assert.match(log.join(""), /rerunning the failed jobs once/);
	});

	test("a PR that conflicts is taken off the train", async () => {
		const n = await open("conflicting", "shared.txt", "theirs\n");
		await settled(n);
		// Behind main, so that auto-merge waits for the train.
		await file("unrelated.txt", "x\n", "main");
		forge("pr", "merge", `${n}`, "--squash", "--auto");
		const other = await open("ours", "shared.txt", "ours\n");
		await settled(other);
		forge("pr", "merge", `${other}`, "--squash");
		assert.match(gate(n).out, /it conflicts with main/);
		// Once is not enough: Gitea says the same while it is still checking.
		round();
		assert.ok(view(n, "autoMergeRequest"));
		await rounds("the PR is pulled", () => status().last_pulled?.pr === n);
		assert.equal(status().last_pulled.reason, "it conflicts with main");
		assert.equal(view(n, "autoMergeRequest"), null);
	});

	test("needs-human on the PR keeps it out and pulls a queued one; an approval queues it", async () => {
		const n = await open("human");
		await settled(n);
		await file("moved-again.txt", "x\n", "main");
		forge("pr", "merge", `${n}`, "--squash", "--auto");
		forge("pr", "edit", `${n}`, "--add-label", "needs-human");
		round();
		assert.match(status().last_pulled.reason, /labelled needs-human/);
		const verify = gate(n);
		assert.equal(verify.code, 4, verify.out + verify.err);
		const changeId = /on change ([0-9a-f]{12}),/.exec(verify.out)![1];
		forge("pr", "edit", `${n}`, "--remove-label", "needs-human");
		assert.equal(gate(n, "--approved", changeId).code, 0);
		await rounds("the PR merged", () => view(n, "state") === "MERGED");
		assert.equal(view(n, "state"), "MERGED");
	});

	test("an approval survives a merge of main and not new work, a binary file included", async () => {
		const n = await open("approval", "approval.bin", "\0one");
		await gitea.api("POST", `${at}/issues/${n}/labels`, { labels: ["needs-human"] });
		await settled(n);
		const changeId = () => /on change ([0-9a-f]{12}),/.exec(gate(n).out)![1];
		const approved = changeId();
		await file("elsewhere.txt", "x\n", "main");
		forge("pr", "update-branch", `${n}`);
		await settled(n);
		assert.equal(changeId(), approved);
		const { sha } = await gitea.api("GET", `${at}/contents/approval.bin?ref=approval`);
		await gitea.api("PUT", `${at}/contents/approval.bin`, { content: Buffer.from("\0two").toString("base64"), message: "more", sha, branch: "approval" });
		await settled(n);
		assert.notEqual(changeId(), approved);
		forge("pr", "close", `${n}`);
	});

	test("the train order waits for an earlier PR sharing a file, and the gate honours holds and safe-only paths", async () => {
		await file("src.txt", "a\nb\nc\nd\ne\nf\ng\nh\n", "main");
		const earlier = await open("earlier", "both.txt");
		await file("both-too.txt", "x\n", "earlier");
		const later = await open("later", "both.txt");
		const orders = path.join(agent, `herr-nilsson/${key}.orders.md`);
		fs.writeFileSync(orders, `- order: #${earlier} #${later} first the first\n`);
		await settled(earlier);
		await settled(later);
		assert.match(gate(later).out, /^waiting #\d+: after #\d+ \(shares both\.txt\)/);
		fs.writeFileSync(orders, "- hold: both.txt not yet\n");
		assert.equal(gate(later).code, 5);
		fs.rmSync(orders);
		for (const n of [earlier, later]) forge("pr", "close", `${n}`);
	});

	test("a PR branch protection blocks with no check failing or running is pulled after three rounds", async () => {
		await gitea.api("PATCH", `${at}/branch_protections/main`, { required_approvals: 1 });
		const n = await open("unreviewed");
		await settled(n);
		forge("pr", "merge", `${n}`, "--squash", "--auto");
		for (let i = 0; i < 3; i++) round();
		assert.match(status().last_pulled.reason, /blocked with no check failing or running/);
		assert.equal(status().last_pulled.pr, n);
		await gitea.api("PATCH", `${at}/branch_protections/main`, { required_approvals: 0, status_check_contexts: ["never-reported"] });
		assert.equal(view(n, "mergeStateStatus"), "BLOCKED");
		await gitea.api("PATCH", `${at}/branch_protections/main`, { status_check_contexts: [CHECK] });
	});

	test("what the gate queues lands with its message, which closes the issues dependencies first", async () => {
		const issue = async (title: string) => (await gitea.api("POST", `${at}/issues`, { title })).number as number;
		const spec = await issue("a spec");
		const ticket = await issue("a ticket");
		await gitea.api("POST", `${at}/issues/${spec}/dependencies`, { owner: "tester", repo: "train", index: ticket });
		const n = await open("closing", "closing.txt", "c\n", `Closes #${spec}\nCloses #${ticket}`, `\n\nWhy. [skip ci]`);
		// The forge runs no CI for a head whose message skips it: the marker is in an earlier commit.
		await file("more.txt", "m\n", "closing");
		await settled(n);
		await file("moved-on.txt", "x\n", "main");
		assert.equal(gate(n).code, 0);
		await rounds("the PR merged", () => view(n, "state") === "MERGED");
		const { message } = (await gitea.api("GET", `${at}/git/commits/${view(n, "mergeCommit").oid}`)).commit;
		assert.match(message, new RegExp(`^closing \\(#${n}\\)\n\ncloses tester/train#${ticket}, closes tester/train#${spec}\n\n\\* add closing\\.txt\n\nWhy\\.\n\n\\* add more\\.txt`));
		assert.doesNotMatch(message, /skip ci/);
		const state = async (i: number) => (await gitea.api("GET", `${at}/issues/${i}`)).state;
		await until("the issues closing", async () => (await state(spec)) === "closed" && (await state(ticket)) === "closed");
		assert.equal(forge("api", `repos/tester/train/pulls/${n}/files?per_page=1`, "--jq", "length"), "1");
	});

	test("the train runs the gate for the owner of a green PR nobody queued, and leaves one labelled merge-later", async () => {
		const issue = (await gitea.api("POST", `${at}/issues`, { title: "owned" })).number as number;
		await gitea.api("POST", `${at}/labels`, { name: "merge-later", color: "#00ff00" });
		const owner = `spec${issue}-owner`;
		const box = (name: string) => path.join(state, "herr-nilsson/mail", name);
		for (const name of [owner, "herr-nilsson-train"]) {
			for (const sub of ["tmp", "new", "cur"]) fs.mkdirSync(path.join(box(name), sub), { recursive: true });
			fs.writeFileSync(path.join(box(name), "pane"), "w1:p1\n");
		}
		const decisions = path.join(agent, `herr-nilsson/${key}.decisions.json`);
		fs.writeFileSync(decisions, '{"merge_mode":{"mode":"none"}}');
		// The branch names no issue: the forge says which it closes.
		const n = await open("handed", "handed.txt", "h\n", `Closes #${issue}`);
		const held = await open("kept-back");
		forge("pr", "edit", `${held}`, "--add-label", "merge-later");
		await settled(n);
		await settled(held);

		const since = (pr: number) => path.join(state, "merge-train", key, `green-since-${pr}`);
		round();
		// Green for two minutes, without the wait.
		fs.writeFileSync(since(n), fs.readFileSync(since(n), "utf8").replace(/ \d+/, " 0"));
		assert.match(round(), new RegExp(`ready gate: decide #${n}: asked herr-nilsson-train`));
		const mails = fs.readdirSync(path.join(box("herr-nilsson-train"), "new")).map((file) => fs.readFileSync(path.join(box("herr-nilsson-train"), "new", file), "utf8"));
		assert.match(mails.join("\n"), new RegExp(`from ${owner}: decide q\\d+: merge #${n}\\?`));
		assert.ok(!fs.existsSync(since(held)), "the train looked at a merge-later PR");
		assert.match(gate(held, "--for", view(held, "headRefOid"), owner).out, /^not-ready #\d+: it is labelled merge-later/);
		fs.writeFileSync(decisions, '{"merge_mode":{"mode":"all"}}');
		for (const pr of [n, held]) forge("pr", "close", `${pr}`);
	});

	test("the train names the issues a PR works on", async () => {
		const issue = async (title: string) => (await gitea.api("POST", `${at}/issues`, { title })).number as number;
		const spec = await issue("spec");
		const ticket = await issue("ticket");
		const closed = await issue("closed");
		await gitea.api("POST", `${at}/issues/${spec}/dependencies`, { owner: "tester", repo: "train", index: ticket });
		await gitea.api("PATCH", `${at}/issues/${ticket}`, { body: `Part of #${spec}\n` });
		const n = await open(`${ticket}-work`, "work.txt", "w\n", `Closes #${closed}`);
		const done = spawnSync("bash", ["-c", `. "$1" && work_issues ${n} ${ticket}-work 999 999-none`, "bash", path.join(SKILL, "pr-lib.sh")], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
		assert.equal(done.status, 1, "there is no pull request 999");
		const found = spawnSync("bash", ["-c", `. "$1" && work_issues ${n} ${ticket}-work`, "bash", path.join(SKILL, "pr-lib.sh")], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
		assert.equal(found.stdout, `${n} ${ticket} ${spec} ${closed}\n`, found.stderr);
		for (const [args, said] of [
			[["api", "repos/tester/other"], /`forge api repos\/tester\/other` is not covered on Gitea/],
			[["pr", "work-issues", `${n}`], /usage: forge pr work-issues/],
		] as const) {
			const refused = spawnSync("forge", args, { cwd: dir, env, input: "", encoding: "utf8", timeout: 60_000 });
			assert.equal(refused.status, 1, refused.stdout);
			assert.match(refused.stderr, said);
		}
	});
});
