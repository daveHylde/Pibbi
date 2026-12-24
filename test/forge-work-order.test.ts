/**
 * The work order, slots, slot line and named locks on a throwaway Gitea (ticket #595): the commands run as their callers
 * run them. GitHub is a fake `gh` on PATH; state, standing orders and the machine file are the test's own.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { type Gitea, noDocker, startGitea } from "./gitea.ts";
import { tmpDir } from "./sandbox.ts";

const SLOTS = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));

const list = (nodes: unknown[]) => ({ totalCount: nodes.length, nodes });
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
/** GitHub's `tester/app`, the namesake: its one spec #1 is Low and started. */
const GITHUB_ISSUES = {
	data: {
		repository: {
			nameWithOwner: "tester/app",
			issueFields: { nodes: [{ name: "Priority" }] },
			projectsV2: list([]),
			issues: page([
				{
					number: 1,
					title: "the GitHub spec",
					createdAt: "2020-01-01T00:00:00Z",
					subIssuesSummary: { total: 0 },
					labels: list([{ name: "ready-for-agent" }]),
					issueFieldValues: list([{ name: "Low", field: { name: "Priority" } }]),
					projectItems: list([]),
					parent: null,
					blockedBy: list([]),
				},
			]),
		},
	},
};
const GITHUB_BRANCHES = { data: { repository: { refs: page([{ name: "spec/1-x", all: { totalCount: 0 }, open: { totalCount: 0 } }]) } } };

describe("work order, slots and named locks on Gitea", { skip: noDocker }, () => {
	let gitea: Gitea;
	let dir: string;
	let env: NodeJS.ProcessEnv;
	/** Checkouts of the Gitea repo `tester/app`, over HTTP and over SSH, and of GitHub's. */
	let app: string;
	let ssh: string;
	let hub: string;
	/** The Gitea repo's name in the stores: its web host with its path. */
	let key: string;

	before(async () => {
		gitea = await startGitea();
		app = await gitea.repo("app");
		key = `${new URL(gitea.url).host}/tester/app`;
		dir = tmpDir("forge-work-order-");
		const bin = path.join(dir, "bin");
		for (const d of [bin, path.join(dir, "agent", "herr-nilsson")]) fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(dir, "issues.json"), JSON.stringify([GITHUB_ISSUES]));
		fs.writeFileSync(path.join(dir, "branches.json"), JSON.stringify([GITHUB_BRANCHES]));
		fs.writeFileSync(
			path.join(bin, "gh"),
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${dir}/gh.log"
case "$*" in "pr list "*) echo '[]' ;; "issue view "*) echo '{"state":"OPEN"}' ;; *"refs("*) cat "${dir}/branches.json" ;; *) cat "${dir}/issues.json" ;; esac
`,
			{ mode: 0o755 },
		);
		fs.writeFileSync(path.join(dir, "machine.json"), JSON.stringify({ spec: 3, agent: 8, heavy: 1, unfinishedSpecs: 20 }));
		env = {
			...gitea.env,
			PATH: `${bin}${path.delimiter}${gitea.env.PATH}`,
			XDG_STATE_HOME: path.join(dir, "state"),
			PI_CODING_AGENT_DIR: path.join(dir, "agent"),
			SLOTS_MACHINE_FILE: path.join(dir, "machine.json"),
		};
		const checkout = (remote: string) => {
			const at = tmpDir("checkout-");
			for (const args of [["init", "-q"], ["remote", "add", "origin", remote]]) spawnSync("git", args, { cwd: at, env, timeout: 60_000 });
			return at;
		};
		ssh = checkout(`git@${new URL(gitea.url).hostname}:tester/app.git`);
		hub = checkout("git@github.com:tester/app.git");
		for (const label of ["ready-for-agent", "priority:urgent", "priority:high", "priority:medium", "priority:low", "lock:db"]) forge(["label", "create", label]);
	});
	after(() => gitea?.stop());

	const run = (command: string, args: string[], cwd = app, extra: NodeJS.ProcessEnv = {}) =>
		spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000 });
	function forge(args: string[]): string {
		const done = run("forge", args);
		assert.equal(done.status, 0, `forge ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.trim();
	}
	const slots = (args: string[], cwd = app, extra: NodeJS.ProcessEnv = {}) => run(process.execPath, ["--experimental-strip-types", SLOTS, ...args], cwd, extra);
	function ok(args: string[], cwd = app, extra: NodeJS.ProcessEnv = {}): string {
		const done = slots(args, cwd, extra);
		assert.equal(done.status, 0, `slots ${args.join(" ")}: ${done.stderr}`);
		return done.stdout.trim();
	}
	const create = (title: string, labels: string[], ...more: string[]) =>
		Number(forge(["issue", "create", "--title", title, "--body", "b", ...labels.flatMap((l) => ["--label", l]), ...more]).split("/").at(-1));
	type Line = { number: number; priority: string | null; started: boolean; tickets: number; reason: string };
	const order = (cwd = app, ...args: string[]) => JSON.parse(ok(["order", "--json", ...args], cwd)) as { repo: string; order: Line[]; waiting: Line[] };
	const numbers = (items: Line[]) => items.map((i) => i.number);
	const found = (items: Line[], n: number) => items.find((i) => i.number === n)!;
	/** A branch with one commit of its own, so that a pull request can be opened from it. */
	async function branch(name: string) {
		await gitea.api("POST", "/repos/tester/app/branches", { new_branch_name: name, old_branch_name: "main" });
		await gitea.api("POST", `/repos/tester/app/contents/${name.replaceAll("/", "-")}.txt`, { content: "eA==", branch: name, message: name });
	}
	const pr = (head: string) => Number(forge(["pr", "create", "--title", head, "--body", "b", "--head", head, "--base", "main"]).split("/").at(-1));

	const ids: Record<string, number> = {};

	test("issues are ordered by Priority, inherited Priority and blockers, as GitHub's are", async () => {
		ids.low = create("low", ["ready-for-agent", "priority:low"]);
		ids.high = create("high", ["ready-for-agent", "priority:high"]);
		ids.bare = create("no priority", ["ready-for-agent"]);
		ids.first = create("first", ["ready-for-agent"]);
		ids.urgent = create("urgent, blocked", ["ready-for-agent", "priority:urgent"], "--blocked-by", String(ids.first));
		ids.umbrella = create("umbrella", ["priority:medium"]);
		ids.child = create("child", ["ready-for-agent"], "--parent", String(ids.umbrella));
		ids.spec = create("spec", ["ready-for-agent", "priority:low"]);
		ids.ticket = create("ticket", ["ready-for-agent", "lock:db"], "--parent", String(ids.spec));

		const result = order();
		assert.equal(result.repo, key);
		assert.deepEqual(numbers(result.order), [ids.first, ids.high, ids.child, ids.low, ids.spec]);
		assert.equal(found(result.order, ids.first).priority, "Urgent");
		assert.match(found(result.order, ids.first).reason, new RegExp(`Urgent \\(from #${ids.urgent}\\)`));
		assert.match(found(result.order, ids.child).reason, new RegExp(`Medium \\(from #${ids.umbrella}\\)`));
		assert.equal(found(result.order, ids.spec).tickets, 1);
		assert.equal(found(result.waiting, ids.urgent).reason, `blocked by #${ids.first}`);
		assert.equal(found(result.waiting, ids.bare).reason, "no Priority");
		assert.deepEqual(order(ssh, "--cached").order, result.order, "an SSH remote names the same repo");
	});

	test("a closed parent still hands its Priority down, and a blocker in another repository blocks", async () => {
		await gitea.api("POST", "/user/repos", { name: "other", auto_init: true });
		const elsewhere = forge(["issue", "create", "-R", "tester/other", "--title", "elsewhere", "--body", "b"]);
		const closed = create("closed umbrella", ["priority:high"]);
		const orphan = create("orphan", ["ready-for-agent"]);
		forge(["issue", "close", String(closed)]);
		forge(["issue", "edit", String(closed), "--add-sub-issue", String(orphan)]);
		const waits = create("waits", ["ready-for-agent", "priority:low"], "--blocked-by", elsewhere);

		const result = order();
		assert.equal(found(result.order, orphan).priority, "High");
		assert.equal(found(result.waiting, waits).reason, `blocked by ${new URL(gitea.url).host}/tester/other#1`);
	});

	test("a spec branch shows its spec as started until its pull request is closed", async () => {
		await branch(`spec/${ids.spec}-x`);
		assert.equal(found(order().order, ids.spec).started, true);
		const next = slots(["next", String(ids.spec)]);
		assert.match(next.stderr, /has started/);

		const number = pr(`spec/${ids.spec}-x`);
		assert.equal(found(order().order, ids.spec).started, true);
		forge(["pr", "close", String(number)]);
		assert.equal(found(order().order, ids.spec).started, false);
	});

	test("repositories of one owner and name on GitHub and Gitea are not mixed up", () => {
		assert.equal(ok(["next", String(ids.low)]), `#${ids.low} of ${key} is next`);
		fs.writeFileSync(path.join(dir, "agent/herr-nilsson/tester_app.orders.md"), "- pause: GitHub only\n");
		const there = order();
		assert.equal(there.order[0].number, ids.low);
		const here = order(hub);
		assert.equal(here.repo, "tester/app");
		assert.deepEqual(numbers(here.order), []);
		assert.equal(found(here.waiting, 1).reason, "paused: GitHub only");
		assert.equal(ok(["pause"]), "");
		// By name, from anywhere: the host says which.
		assert.equal(order(hub, "--repo", key).order[0].number, ids.low);
		assert.equal(order(app, "--repo", "tester/app").repo, "tester/app");
		assert.equal(ok(["unnext", String(ids.low), "--repo", key], hub), `#${ids.low} of ${key} is no longer next`);
		fs.rmSync(path.join(dir, "agent/herr-nilsson/tester_app.orders.md"));
		assert.equal(slots(["order", "--repo", "github.com/tester/app"]).status, 2);
		const cached = fs.readdirSync(path.join(dir, "state/slots/order")).filter((f) => f.endsWith(".json"));
		assert.equal(cached.length, 2, cached.join());

		// David's yes to one is no yes to the other: the Gitea checkout records its own.
		const approvals = fileURLToPath(new URL("../scripts/approvals.ts", import.meta.url));
		const approval = (command: string, cwd: string) => {
			const done = run(process.execPath, ["--experimental-strip-types", approvals, command, String(ids.low)], cwd);
			assert.equal(done.status, 0, done.stderr);
		};
		const approved = () => [order(), order(hub)].map((o) => [...o.order, ...o.waiting].some((i: any) => i.number === ids.low && i.approved));
		approval("approve", app);
		assert.deepEqual(approved(), [true, false]);
		approval("withdraw", app);
		approval("approve", hub);
		assert.deepEqual(approved(), [false, true]);
	});

	test("specs of both forges share the machine's slots in one order", async (t) => {
		for (const repo of [key, "tester/app"]) ok(["line", "refresh", "--repo", repo]);
		const job = (cwd: string, name: string) => {
			spawnSync("git", ["symbolic-ref", "HEAD", `refs/heads/${name}`], { cwd, env, timeout: 60_000 });
			const child = spawn("sleep", ["300"]);
			t.after(() => child.kill("SIGKILL"));
			const who = ["heavy", "--pid", String(child.pid), "--id", "heavy"];
			return {
				turn: () => ok(["line", "turn", ...who, "--held", "0"], cwd, { HERDR_PANE_ID: "" }),
				leave: () => ok(["line", "leave", ...who], cwd),
			};
		};
		// GitHub's spec #1 is Low; on Gitea, `high` is a High spec of its own. First come is GitHub's.
		const low = job(hub, "spec/1-x");
		assert.equal(low.turn(), "next 1");
		const high = job(app, `spec/${ids.high}-x`);
		assert.equal(high.turn(), "next 1");
		assert.equal(low.turn(), "wait 1 1");
		assert.equal(high.turn(), "next 1");
		low.leave();
		high.leave();

		// And one count of spec slots, claimed from a checkout of each.
		const one = path.join(dir, "one-spec.json");
		fs.writeFileSync(one, JSON.stringify({ spec: 1, agent: 8, heavy: 1, unfinishedSpecs: 20 }));
		const there = { SLOTS_MACHINE_FILE: one, XDG_STATE_HOME: path.join(dir, "one-spec") };
		assert.equal(ok(["claim", "spec", "--spec", String(ids.spec)], app, there), "");
		const refused = slots(["claim", "spec", "--spec", "1"], hub, there);
		assert.equal(refused.status, 3, refused.stderr);
		assert.match(refused.stderr, /tester\/app#1 waits: no free spec slot/);
		ok(["release", "spec", "--spec", String(ids.spec)], app, there);
		ok(["claim", "spec", "--spec", "1"], hub, there);
	});

	test("a named lock is held until its spec's pull request is merged or closed", async () => {
		const spec = `${key}#${ids.spec}`;
		const holders = () => (JSON.parse(ok(["locks", "--json"], hub)) as { repo: string; spec: number }[]).map((h) => `${h.repo}#${h.spec}`);
		assert.equal(ok(["take", String(ids.ticket)]), `${spec} holds lock db`);
		assert.deepEqual(JSON.parse(ok(["tickets", String(ids.spec), "--json"])), [{ number: ids.ticket, title: "ticket", waits: [] }]);
		assert.deepEqual(holders(), [spec]);
		const closed = pr(`spec/${ids.spec}-x`);
		assert.deepEqual(holders(), [spec]);
		forge(["pr", "close", String(closed)]);
		assert.deepEqual(holders(), []);

		ok(["take", String(ids.ticket)]);
		await branch(`spec/${ids.spec}-y`);
		const merged = pr(`spec/${ids.spec}-y`);
		assert.deepEqual(holders(), [spec]);
		// Gitea answers "try again later" while it still works out whether the branch merges.
		for (let i = 0; run("forge", ["pr", "merge", String(merged), "--squash"]).status !== 0 && i < 50; i++) await new Promise((r) => setTimeout(r, 200));
		assert.deepEqual(holders(), []);
	});

	test("a Gitea that does not answer is said so, releases no lock and leaves GitHub's repo working", () => {
		ok(["take", String(ids.ticket)]);
		// The same logins, on a port nothing listens on.
		const config = tmpDir("dead-tea-");
		fs.cpSync(path.join(gitea.config, "tea"), path.join(config, "tea"), { recursive: true });
		const file = path.join(config, "tea", "config.yml");
		fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(new URL(gitea.url).host, "127.0.0.1:1"));
		fs.cpSync(path.join(dir, "state"), path.join(config, "state"), { recursive: true });
		const down = { XDG_CONFIG_HOME: config, HOME: config, XDG_STATE_HOME: path.join(config, "state") };
		const dead = "127.0.0.1:1/tester/app";
		const failed = slots(["order", "--repo", dead], hub, down);
		assert.equal(failed.status, 1);
		assert.match(failed.stderr, new RegExp(`could not read ${dead} from Gitea`));
		const held = slots(["locks"], hub, down);
		assert.equal(held.status, 0);
		assert.match(held.stderr, /keeps its locks/);
		assert.match(held.stdout, /^db held by/);
		assert.equal(JSON.parse(ok(["order", "--json"], hub, down)).repo, "tester/app");
		ok(["unlock", "db"]);
	});
});
