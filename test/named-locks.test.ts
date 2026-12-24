/**
 * Named locks (ticket #443), tested through the slot command and its exports: `gh` faked on PATH, the state folder a
 * temp one, the clock an argument.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { heldLocks, takeLocks } from "../scripts/slots.ts";
import { tmpDir } from "./sandbox.ts";

const SLOTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/slots.ts");
const PATH = process.env.PATH;
const at = (minutes: number) => new Date(Date.parse("2026-12-22T12:00:00Z") + minutes * 60_000);

type Ticket = { labels?: string[]; spec?: number; blockedBy?: number[]; priority?: string; state?: "CLOSED" };
type Pr = { headRefName: string; state: "OPEN" | "MERGED" | "CLOSED"; closedAt?: string };
type Repo = { issues: Record<number, Ticket>; prs?: Pr[] };

const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const world = JSON.parse(fs.readFileSync(path.join(__dirname, "world.json"), "utf8"));
const args = process.argv.slice(2);
// \`forge issue view\` asks REST, for the repo in GH_REPO.
const issue = args[0] === "api" && /^repos\\/\\{owner\\}\\/\\{repo\\}\\/issues\\/(\\d+)$/.exec(args[1]);
if (fs.existsSync(path.join(__dirname, "fail-" + (issue ? "issue" : args[0])))) { console.error("gh: HTTP 502"); process.exit(1); }
const after = (flag) => args[args.indexOf(flag) + 1];
const list = (nodes) => ({ totalCount: nodes.length, nodes });
if (args[0] === "pr") {
	const head = after("--search").replace("head:", "");
	const prs = (world[after("--repo")].prs ?? []).filter((p) => p.headRefName.startsWith(head));
	console.log(JSON.stringify(prs.map((p) => ({ closedAt: null, isCrossRepository: false, ...p }))));
} else if (issue) {
	console.log(JSON.stringify({ state: (world[process.env.GH_REPO].issues[issue[1]]?.state ?? "OPEN").toLowerCase() }));
} else {
	const field = (name) => args.find((a) => a.startsWith(name + "=")).slice(name.length + 1);
	const repo = field("owner") + "/" + field("name");
	const all = world[repo].issues;
	const labels = (i) => list(["ready-for-agent", ...(i.labels ?? [])].map((name) => ({ name })));
	const prio = (i) => list(i?.priority ? [{ name: i.priority, field: { name: "Priority" } }] : []);
	if (args.join(" ").includes("refs(")) {
		console.log(JSON.stringify([{ data: { repository: { refs: { pageInfo: { hasNextPage: false }, nodes: [] } } } }]));
	} else {
		const nodes = Object.entries(all).filter(([, i]) => i.state !== "CLOSED").map(([number, i]) => ({
			number: Number(number), title: "issue " + number, createdAt: "2026-12-01T08:00:00Z", subIssuesSummary: { total: 0 }, labels: labels(i), issueFieldValues: prio(i), projectItems: list([]),
			parent: i.spec ? { number: i.spec, state: "OPEN", repository: { nameWithOwner: repo }, labels: labels(all[i.spec]), issueFieldValues: prio(all[i.spec]), projectItems: list([]) } : null,
			blockedBy: list((i.blockedBy ?? []).map((n) => ({ number: n, state: "OPEN", repository: { nameWithOwner: repo } }))),
		}));
		console.log(JSON.stringify([{ data: { repository: { nameWithOwner: repo, issueFields: { nodes: [{ name: "Priority" }] }, projectsV2: list([]), issues: { pageInfo: { hasNextPage: false }, nodes } } } }]));
	}
}
`;

/** A machine of its own: the repos GitHub knows, and an empty state folder. */
function world(repos: Record<string, Repo>) {
	const dir = tmpDir("named-locks-");
	const set = (next: Record<string, Repo>) => fs.writeFileSync(path.join(dir, "world.json"), JSON.stringify(next));
	set(repos);
	fs.writeFileSync(path.join(dir, "gh"), FAKE_GH, { mode: 0o755 });
	process.env.PATH = `${dir}:${PATH}`;
	process.env.XDG_STATE_HOME = path.join(dir, "state");
	process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
	const run = (...args: string[]) => {
		const r = spawnSync("node", ["--experimental-strip-types", SLOTS, ...args], { cwd: dir, env: process.env, encoding: "utf8" });
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const failing = (command: "pr" | "issue", on = true) =>
		on ? fs.writeFileSync(path.join(dir, `fail-${command}`), "") : fs.rmSync(path.join(dir, `fail-${command}`));
	return { dir, set, run, failing };
}

const holders = () => heldLocks().map((l) => `${l.lock}=${l.repo}#${l.spec}`).sort();

/** Specs 10 and 20 each have two tickets, one needing `db` and one needing `mail`. */
const two = (): Record<string, Repo> => ({
	"o/r": {
		issues: {
			10: {},
			11: { spec: 10, labels: ["lock:db"] },
			12: { spec: 10, labels: ["lock:mail"] },
			20: {},
			21: { spec: 20, labels: ["lock:mail"] },
			22: { spec: 20, labels: ["lock:db"] },
			23: { spec: 20 },
		},
	},
});

test("a spec takes all the locks it still needs at once; the other gets none and is told which and who holds it", () => {
	world(two());
	assert.deepEqual(takeLocks("o/r", 11, at(0)), { taken: true, spec: { repo: "o/r", number: 10 }, locks: ["db", "mail"], waits: [] });
	assert.deepEqual(takeLocks("o/r", 21, at(1)), {
		taken: false,
		spec: { repo: "o/r", number: 20 },
		locks: ["db", "mail"],
		waits: ["lock db is held by o/r#10", "lock mail is held by o/r#10"],
	});
	assert.deepEqual(holders(), ["db=o/r#10", "mail=o/r#10"]);
	assert.equal(heldLocks()[0].since, at(0).toISOString());
	// Again, and for the other ticket: it holds them already.
	assert.equal(takeLocks("o/r", 11, at(2)).taken, true);
	assert.equal(takeLocks("o/r", 12, at(2)).taken, true);
	assert.equal(heldLocks()[0].since, at(0).toISOString());
	// A ticket that needs no lock is never held back.
	assert.deepEqual(takeLocks("o/r", 23, at(3)), { taken: true, spec: { repo: "o/r", number: 20 }, locks: [], waits: [] });
});

test("the command: take exits 0 with the locks, 3 with the holder; a lone ticket is its own spec; names are shared by all repos", () => {
	const { run } = world({ "o/r": { issues: { 5: { labels: ["lock:db"] } } }, "o/other": { issues: { 7: { labels: ["lock:DB"] } } } });
	const first = run("take", "5", "--repo", "o/r");
	assert.equal(first.code, 0, first.err);
	assert.equal(first.out, "o/r#5 holds lock db\n");
	const second = run("take", "#7", "--repo", "o/other");
	assert.equal(second.code, 3, second.err);
	assert.equal(second.err, "o/other#7 waits: lock db is held by o/r#5\n");
});

test("a lock is held, with no session, until the spec's pull request is merged or closed; a failed read releases nothing", () => {
	const repos = two();
	const { set, failing } = world(repos);
	takeLocks("o/r", 11, at(0));
	const with_ = (prs: Pr[], state?: "CLOSED") => set({ "o/r": { prs, issues: { ...repos["o/r"].issues, 10: { state } } } });
	// No pull request yet; one that was closed before the lock was taken; an open one, though the issue is closed.
	assert.deepEqual(holders(), ["db=o/r#10", "mail=o/r#10"]);
	with_([{ headRefName: "spec/10-x", state: "CLOSED", closedAt: at(-5).toISOString() }, { headRefName: "spec/100-y", state: "MERGED", closedAt: at(5).toISOString() }]);
	assert.equal(holders().length, 2);
	with_([{ headRefName: "spec/10-x", state: "OPEN" }], "CLOSED");
	assert.equal(holders().length, 2);
	// Merged, but GitHub does not answer for the pull requests; then none, a closed issue, and no answer for the issue.
	with_([{ headRefName: "spec/10-x", state: "MERGED", closedAt: at(5).toISOString() }], "CLOSED");
	failing("pr");
	assert.equal(holders().length, 2);
	failing("pr", false);
	with_([], "CLOSED");
	failing("issue");
	assert.equal(holders().length, 2);
	failing("issue", false);
	assert.deepEqual(holders(), []);
});

test("a merged or closed pull request frees the lock for the next ask, and so does a closed spec issue without one", () => {
	const repos = two();
	const { set } = world(repos);
	takeLocks("o/r", 11, at(0));
	set({ "o/r": { issues: repos["o/r"].issues, prs: [{ headRefName: "spec/10-x", state: "CLOSED", closedAt: at(5).toISOString() }] } });
	assert.equal(takeLocks("o/r", 21, at(6)).taken, true);
	assert.deepEqual(holders(), ["db=o/r#20", "mail=o/r#20"]);
	set({ "o/r": { issues: { ...repos["o/r"].issues, 20: { state: "CLOSED" } } } });
	assert.deepEqual(holders(), []);
});

test("unlock releases one lock by hand, and locks lists what is held", () => {
	const { run } = world(two());
	takeLocks("o/r", 11, at(0));
	assert.equal(run("locks").out, `db held by o/r#10 since ${at(0).toISOString()}\nmail held by o/r#10 since ${at(0).toISOString()}\n`);
	const unlocked = run("unlock", "lock:db");
	assert.equal(unlocked.code, 0, unlocked.err);
	assert.equal(unlocked.out, "lock db released from o/r#10\n");
	assert.deepEqual(holders(), ["mail=o/r#10"]);
	assert.equal(run("unlock", "db").out, "lock db is not held\n");
	assert.deepEqual(JSON.parse(run("locks", "--json").out).map((l: { lock: string }) => l.lock), ["mail"]);
});

test("a free lock goes to the first in the calculated order among those that asked in the last hour, not to who asks first", () => {
	const spec = (priority: string, lock = "lock:db"): Ticket => ({ labels: [lock], priority });
	// #1 holds it; Low #2 asks before Urgent #3, which is in another repo.
	const repos: Record<string, Repo> = { "o/r": { issues: { 1: spec("Low"), 2: spec("Low") } }, "o/b": { issues: { 3: spec("Urgent") } } };
	const { run } = world(repos);
	takeLocks("o/r", 1, at(0));
	assert.equal(takeLocks("o/r", 2, at(1)).taken, false);
	assert.equal(takeLocks("o/b", 3, at(2)).taken, false);
	assert.equal(run("unlock", "db").code, 0);
	assert.deepEqual(takeLocks("o/r", 2, at(10)).waits, ["lock db goes first to o/b#3"]);
	assert.equal(takeLocks("o/b", 3, at(11)).taken, true);
	assert.equal(run("unlock", "db").code, 0);
	// Back in line, #3 stops asking: after an hour #2 passes it.
	takeLocks("o/r", 1, at(12));
	takeLocks("o/b", 3, at(13));
	takeLocks("o/r", 2, at(40));
	run("unlock", "db");
	assert.equal(takeLocks("o/r", 2, at(72)).taken, false);
	assert.equal(takeLocks("o/r", 2, at(74)).taken, true);
});

test("who waits for a lock it cannot get, or never asked, keeps no free lock idle", () => {
	const { run } = world({
		"o/r": { issues: { 1: { labels: ["lock:db"] }, 2: { labels: ["lock:db", "lock:mail"], priority: "Urgent" }, 3: { labels: ["lock:mail"], priority: "Low" }, 4: { labels: ["lock:mail"], priority: "Urgent" } } },
	});
	takeLocks("o/r", 1, at(0));
	assert.equal(takeLocks("o/r", 2, at(1)).taken, false);
	// #2 is ahead but cannot take mail without db, and #4 never asked.
	assert.equal(takeLocks("o/r", 3, at(2)).taken, true);
	assert.equal(run("locks").code, 0);
});

test("tickets says of each open ticket of a spec whether it can start or what it waits for", () => {
	const repos = two();
	repos["o/r"].issues[24] = { spec: 20, blockedBy: [23] };
	const { run } = world(repos);
	const free = run("tickets", "20", "--repo", "o/r");
	assert.equal(free.code, 0, free.err);
	assert.equal(free.out, "#21 can start\n#22 can start\n#23 can start\n#24 waits: blocked by #23\n");
	takeLocks("o/r", 11, at(0));
	assert.equal(run("tickets", "20", "--repo", "o/r").out, "#21 waits: lock db is held by o/r#10, lock mail is held by o/r#10\n#22 waits: lock db is held by o/r#10, lock mail is held by o/r#10\n#23 can start\n#24 waits: blocked by #23\n");
	assert.deepEqual(JSON.parse(run("tickets", "10", "--repo", "o/r", "--json").out).map((t: { number: number; waits: string[] }) => [t.number, t.waits]), [[11, []], [12, []]]);
});

test("the order names the lock and its holder, until the holder's pull request is merged", () => {
	const issues = { 1: { labels: ["lock:db"], priority: "Low" }, 2: { labels: ["lock:db"], priority: "Low" } };
	const { run, set } = world({ "o/r": { issues } });
	takeLocks("o/r", 1, at(0));
	assert.match(run("order", "--repo", "o/r").out, /\nWaiting\n {2}#2 issue 2 — lock db is held by o\/r#1\n/);
	set({ "o/r": { issues, prs: [{ headRefName: "spec/1-x", state: "MERGED", closedAt: at(5).toISOString() }] } });
	assert.doesNotMatch(run("order", "--repo", "o/r").out, /Waiting/);
});

test("a lock command used wrong prints the usage and exits 2", () => {
	const { run } = world({});
	for (const args of [["take"], ["tickets", "x"], ["unlock"], ["locks", "db"], ["take", "1", "--repo", "nope"]]) {
		const result = run(...args);
		assert.equal(result.code, 2, args.join(" "));
		assert.match(result.err, /^usage: slots\.ts take <ticket>/);
	}
});
