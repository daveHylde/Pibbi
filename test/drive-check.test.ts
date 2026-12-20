import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// lille-gubben's drive-check.sh in a real git checkout, with a fake gh, herdr and capacity.sh, and a temp state dir.
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/lille-gubben/drive-check.sh");

type Pr = { number: number; headRefOid: string; isDraft?: boolean; statusCheckRollup?: object[] };
type Agent = { name?: string | null; agent_status: string; cwd: string; pane_id?: string };

const green = { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" };
const running = { __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" };
const failed = { __typename: "StatusContext", state: "FAILURE" };

function org() {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "drive-check-"));
	const bin = path.join(T, "bin");
	const repo = path.join(T, "repo");
	fs.mkdirSync(bin);
	fs.mkdirSync(repo);
	const git = (args: string[]) => {
		const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
		assert.equal(r.status, 0, r.stderr);
	};
	git(["init", "-q", "-b", "main"]);
	git(["commit", "-q", "--allow-empty", "-m", "base"]);
	fs.writeFileSync(
		path.join(bin, "gh"),
		`#!/usr/bin/env bash
[ -f "${T}/gh-fail" ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
case "$1 $2" in
  "pr list") cat "${T}/prs.json" ;;
  "issue list") cat "${T}/issues.json" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`,
		{ mode: 0o755 },
	);
	fs.writeFileSync(
		path.join(bin, "herdr"),
		`#!/usr/bin/env bash\n[ -f "${T}/herdr-fail" ] && { echo "herdr: server not running" >&2; exit 1; }\n[ "$1 $2" = "agent list" ] && cat "${T}/agents.json"\n`,
		{ mode: 0o755 },
	);
	const capacity = path.join(T, "capacity.sh");
	fs.writeFileSync(
		capacity,
		`#!/usr/bin/env bash\n[ -f "${T}/cap-fail" ] && { echo "heavy: command not found" >&2; exit 127; }\necho "heavy 0/2 busy, 0 waiting · verdict: $(cat "${T}/verdict")"\n`,
		{ mode: 0o755 },
	);
	const set = (s: { prs?: Pr[]; issues?: number[]; agents?: Agent[]; verdict?: string }) => {
		if (s.prs) fs.writeFileSync(path.join(T, "prs.json"), JSON.stringify(s.prs.map((p) => ({ isDraft: false, statusCheckRollup: [], ...p }))));
		if (s.issues) fs.writeFileSync(path.join(T, "issues.json"), JSON.stringify(s.issues.map((number) => ({ number }))));
		if (s.agents) fs.writeFileSync(path.join(T, "agents.json"), JSON.stringify({ id: "cli:agent:list", result: { agents: s.agents.map((a) => ({ agent: "pi", pane_id: "w1:p1", ...a })) } }));
		if (s.verdict) fs.writeFileSync(path.join(T, "verdict"), s.verdict);
	};
	const run = (hour = "2026122010") => {
		const r = spawnSync("bash", [SCRIPT, "lille-gubben-x"], {
			cwd: repo,
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(T, "state"), DRIVE_CHECK_CAPACITY: capacity, CAPACITY_ORDERS: path.join(T, "orders.md"), DRIVE_CHECK_HOUR: hour },
			encoding: "utf8",
		});
		return { code: r.status, out: r.stdout.trim(), err: r.stderr };
	};
	set({ prs: [{ number: 12, headRefOid: "aaaaaaa111", statusCheckRollup: [running] }], issues: [5], agents: [{ name: "spec5-owner", agent_status: "working", cwd: repo }], verdict: "go" });
	const flag = (name: string) => (on: boolean) => (on ? fs.writeFileSync(path.join(T, name), "") : fs.rmSync(path.join(T, name), { force: true }));
	return { T, repo, git, set, run, failGh: flag("gh-fail"), failHerdr: flag("herdr-fail"), failCapacity: flag("cap-fail"), orders: (text: string) => fs.writeFileSync(path.join(T, "orders.md"), text) };
}

test("drive-check.sh: the first run counts as changed, a rerun on the same state exits 1 silently", () => {
	const o = org();
	const first = o.run();
	assert.equal(first.code, 0);
	assert.match(first.out, /first check/);
	assert.equal(fs.existsSync(path.join(o.T, "state", "herr-nilsson", "drive", "lille-gubben-x.last")), true);
	assert.deepEqual(o.run(), { code: 1, out: "", err: "" });
});

test("drive-check.sh names what changed: a PR head moved, a new PR, a check result", () => {
	const o = org();
	o.run();
	o.set({ prs: [{ number: 12, headRefOid: "bbbbbbb222", statusCheckRollup: [running] }, { number: 14, headRefOid: "ccccccc333" }] });
	const moved = o.run();
	assert.equal(moved.code, 0);
	assert.equal(moved.out, "prs: #12 head aaaaaaa→bbbbbbb, #14 new");
	o.set({ prs: [{ number: 12, headRefOid: "bbbbbbb222", statusCheckRollup: [green, failed] }] });
	assert.deepEqual(o.run(), { code: 0, out: "prs: #12 checks pending→fail, #14 gone", err: "" });
	assert.equal(o.run().code, 1);
});

test("drive-check.sh sees issues, the repo's agents, worktrees and the capacity verdict; other repos' agents and the org's own roles are left out", () => {
	const o = org();
	const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "drive-check-other-"));
	o.run();
	o.git(["worktree", "add", "-q", "-b", "14-fix", path.join(o.T, "repo.14-fix")]);
	o.set({
		issues: [5, 9],
		agents: [
			{ name: "spec5-owner", agent_status: "idle", cwd: o.repo },
			{ name: "t14", agent_status: "working", cwd: path.join(o.T, "repo.14-fix", "src") },
			{ name: "lille-gubben-x", agent_status: "working", cwd: o.repo },
			{ name: "herr-nilsson-x", agent_status: "working", cwd: o.repo },
			{ name: "spec7-owner", agent_status: "working", cwd: elsewhere },
		],
		verdict: "hold",
	});
	const r = o.run();
	assert.equal(r.code, 0);
	assert.equal(r.out, ["issues: #9 new", "agents: spec5-owner status working→idle, t14 new", "worktrees: 14-fix new", "capacity: verdict go→hold"].join("\n"));
});

test("drive-check.sh exits 2 on a failed gh call, naming it, and keeps the previous state", () => {
	const o = org();
	o.run();
	o.failGh(true);
	const r = o.run();
	assert.equal(r.code, 2);
	assert.match(r.out, /drive-check: gh pr list failed: HTTP 502: Bad Gateway/);
	o.failGh(false);
	assert.equal(o.run().code, 1);
});

test("drive-check.sh exits 2 when herdr agent list fails, naming it, and keeps the previous state", () => {
	const o = org();
	o.run();
	o.failHerdr(true);
	assert.deepEqual(o.run(), { code: 2, out: "drive-check: herdr agent list failed: herdr: server not running", err: "" });
	o.failHerdr(false);
	assert.equal(o.run().code, 1);
});

test("drive-check.sh exits 2 when capacity.sh gives no verdict: it crashed, or printed an empty one", () => {
	const o = org();
	o.run();
	o.failCapacity(true);
	assert.deepEqual(o.run(), { code: 2, out: "drive-check: capacity.sh gave no verdict", err: "" });
	o.failCapacity(false);
	o.set({ verdict: " " });
	assert.deepEqual(o.run(), { code: 2, out: "drive-check: capacity.sh gave no verdict", err: "" });
	o.set({ verdict: "go" });
	assert.equal(o.run().code, 1);
});

test("drive-check.sh fingerprints a detached worktree and an agent with no name (by its pane) stably", () => {
	const o = org();
	o.git(["worktree", "add", "-q", "--detach", path.join(o.T, "repo.probe")]);
	o.set({ agents: [{ name: null, pane_id: "w2:p9", agent_status: "working", cwd: path.join(o.T, "repo.probe") }] });
	assert.equal(o.run().code, 0);
	const saved = fs.readFileSync(path.join(o.T, "state", "herr-nilsson", "drive", "lille-gubben-x.last"), "utf8");
	assert.match(saved, /^agents w2:p9 status=working$/m);
	assert.match(saved, new RegExp(`^worktrees detached:${path.join(o.T, "repo.probe")}$`, "m"));
	assert.deepEqual(o.run(), { code: 1, out: "", err: "" });
});

test("drive-check.sh wakes when herr-nilsson's standing orders file changes, and only then", () => {
	const o = org();
	o.run();
	assert.equal(o.run().code, 1);
	o.orders("- rule: no force pushes\n");
	const r = o.run();
	assert.equal(r.code, 0);
	assert.match(r.out, /^orders: file sha none→[0-9a-f]+$/);
	assert.equal(o.run().code, 1);
	o.orders("- rule: no force pushes\n- pause: stop\n");
	assert.equal(o.run().code, 0);
});

test("drive-check.sh wakes once an hour on a quiet org: the heartbeat that keeps lille-gubben from going passive (#266)", () => {
	const o = org();
	o.run();
	assert.equal(o.run().code, 1);
	const r = o.run("2026122011");
	assert.equal(r.code, 0);
	assert.match(r.out, /^heartbeat: clock hour 2026122010→2026122011$/);
	assert.equal(o.run("2026122011").code, 1);
});

test("drive-check.sh is executable", () => {
	assert.ok(fs.statSync(SCRIPT).mode & 0o100);
});
