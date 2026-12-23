import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ask, leave } from "../scripts/slots.ts";
import { unfinishedSpecs } from "../scripts/spec-slots.ts";
import { tmpDir } from "./sandbox.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));

type Spec = { number: number; priority?: string; parent?: number; labels?: string[] };

const labels = (names: string[]) => ({ totalCount: names.length, nodes: names.map((name) => ({ name })) });
const values = (priority?: string) => ({
	totalCount: priority ? 1 : 0,
	nodes: priority ? [{ name: priority, field: { name: "Priority" } }] : [],
});

/** What GitHub answers for a repo's two queries. */
function answers(repo: string, issues: Spec[]) {
	const nodes = issues.map((i) => ({
		number: i.number,
		title: `issue ${i.number}`,
		createdAt: `2026-01-${String(i.number % 27 || 1).padStart(2, "0")}T00:00:00Z`,
		subIssuesSummary: { total: 0 },
		labels: labels(i.labels ?? ["ready-for-agent"]),
		issueFieldValues: values(i.priority),
		projectItems: { totalCount: 0, nodes: [] },
		parent: i.parent
			? { number: i.parent, state: "OPEN", repository: { nameWithOwner: repo }, labels: labels(["ready-for-agent"]), issueFieldValues: values(), projectItems: { totalCount: 0, nodes: [] } }
			: null,
		blockedBy: { totalCount: 0, nodes: [] },
	}));
	const page = (inner: unknown) => [{ data: { repository: inner } }];
	const pageInfo = { hasNextPage: false, endCursor: null };
	return {
		issues: page({ nameWithOwner: repo, issueFields: { nodes: [{ name: "Priority" }] }, projectsV2: { totalCount: 0, nodes: [] }, issues: { pageInfo, nodes } }),
		branches: page({ refs: { pageInfo, nodes: [] } }),
	};
}

/** One machine: its own state folder, fake `gh` and `herdr`, and checkouts with an origin. */
function world(t: TestContext) {
	const dir = tmpDir("line-");
	const bin = join(dir, "bin");
	const github = join(dir, "github");
	for (const d of [bin, github, join(dir, "config"), join(dir, "agent")]) mkdirSync(d, { recursive: true });
	const script = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	script(
		"gh",
		`echo "$*" >>"${dir}/gh.log"
for a in "$@"; do case "$a" in owner=*) o=\${a#owner=};; name=*) n=\${a#name=};; esac; done
[ -f "${dir}/gh.sleep" ] && sleep "$(cat "${dir}/gh.sleep")"
case "$*" in *"refs("*) cat "${github}/$o.$n.branches" ;; *) cat "${github}/$o.$n.issues" ;; esac`,
	);
	script("herdr", `[ -f "${dir}/herdr.fail" ] && exit 1; cat "${dir}/agents.json"`);
	const agents: { pane_id: string; name?: string }[] = [];
	writeFileSync(join(dir, "agents.json"), JSON.stringify({ result: { agents } }));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		XDG_STATE_HOME: join(dir, "state"),
		XDG_CONFIG_HOME: join(dir, "config"),
		PI_CODING_AGENT_DIR: join(dir, "agent"),
		SLOTS_MACHINE_FILE: join(dir, "machine.json"),
	};
	delete env.HERDR_PANE_ID;
	const machine = (heavy: number, spec = 9) => writeFileSync(env.SLOTS_MACHINE_FILE!, JSON.stringify({ spec, agent: 1, heavy, unfinishedSpecs: 1 }));
	machine(1);

	const checkout = (repo: string, branch = "main") => {
		const at = tmpDir("checkout-");
		for (const args of [["init", "-q", "-b", branch], ["remote", "add", "origin", `git@github.com:${repo}.git`]])
			assert.equal(spawnSync("git", args, { cwd: at }).status, 0);
		return at;
	};
	const run = (args: string[], cwd: string, extra: NodeJS.ProcessEnv = {}) =>
		spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 20_000 });
	const process_ = (): ChildProcess => {
		const child = spawn("sleep", ["60"]);
		t.after(() => child.kill("SIGKILL"));
		return child;
	};

	/** A job in line, in the pane of an agent with that name (or in the given checkout). */
	function job(repo: string, name: string | null, cwd = checkout(repo)) {
		const child = process_();
		const pane = `w:p${agents.length}`;
		agents.push({ pane_id: pane, ...(name === null ? {} : { name }) });
		writeFileSync(join(dir, "agents.json"), JSON.stringify({ result: { agents } }));
		const call = (held: number, more: string[], extra: NodeJS.ProcessEnv) => {
			const result = run(["line", "turn", "heavy", "--pid", String(child.pid), "--id", "heavy", "--held", String(held), ...more], cwd, extra);
			assert.equal(result.status, 0, result.stderr);
			return result.stdout.trim();
		};
		return {
			child,
			pid: child.pid!,
			cwd,
			/** Asks from the agent's pane: "next <slots>" or "wait <slots> <jobs ahead>". */
			turn: (held = 0, ...more: string[]) => call(held, more, { HERDR_PANE_ID: pane }),
			/** Asks from a terminal outside herdr. */
			bare: (held = 0, ...more: string[]) => call(held, more, {}),
			leave: () => assert.equal(run(["line", "leave", "heavy", "--pid", String(child.pid), "--id", "heavy"], cwd).status, 0),
		};
	}

	const repo = (name: string, issues: Spec[]) => {
		const answer = answers(name, issues);
		const [owner, short] = name.split("/");
		writeFileSync(join(github, `${owner}.${short}.issues`), JSON.stringify(answer.issues));
		writeFileSync(join(github, `${owner}.${short}.branches`), JSON.stringify(answer.branches));
	};
	const refresh = (name: string) => assert.equal(run(["line", "refresh", "--repo", name], dir).status, 0);
	const calls = () => (existsSync(join(dir, "gh.log")) ? readFileSync(join(dir, "gh.log"), "utf8").trim().split("\n").length : 0);
	const cache = (name: string) => join(dir, "state", "slots", "order", `${name.replace("/", "_")}.json`);
	return { dir, env, machine, job, repo, refresh, run, checkout, calls, cache, process: process_ };
}

const A = "acme/one";
const B = "acme/two";

/** Two repos with specs: #1 Low and #2 Urgent in `A`; #3 High and #4 Urgent marked by nobody in `B`. */
function specs(w: ReturnType<typeof world>) {
	w.repo(A, [{ number: 1, priority: "Low" }, { number: 2, priority: "Urgent" }, { number: 7, priority: "High", parent: 1 }]);
	w.repo(B, [{ number: 3, priority: "High" }]);
	w.refresh(A);
	w.refresh(B);
}

test("an Urgent spec's job goes before a Low one that came first, also across repos", (t) => {
	const w = world(t);
	specs(w);
	const low = w.job(A, "spec1-owner");
	const high = w.job(B, "spec3-two-owner");
	const urgent = w.job(A, "spec2-owner");
	assert.equal(low.turn(), "next 1", "alone in line");
	assert.equal(high.turn(), "next 1");
	assert.equal(urgent.turn(), "next 1");
	assert.equal(low.turn(), "wait 1 2");
	assert.equal(high.turn(), "wait 1 1");
	urgent.leave();
	assert.equal(high.turn(), "next 1");
	assert.equal(low.turn(), "wait 1 1");
});

test("herr-nilsson's and David's own jobs go before every spec's", (t) => {
	const w = world(t);
	specs(w);
	const urgent = w.job(A, "spec2-owner");
	urgent.turn();
	const nilsson = w.job(A, "herr-nilsson-one");
	const unnamed = w.job(A, null);
	const other = w.job(A, "pibbi-wizard");
	for (const own of [nilsson, unnamed, other]) own.turn();
	assert.equal(urgent.turn(), "wait 1 3");
	assert.equal(nilsson.turn(), "next 1", "first come among David's own");
	assert.equal(unnamed.turn(), "wait 1 1");
});

test("a job that has waited 10 minutes goes first, the longest first", (t) => {
	const w = world(t);
	specs(w);
	const nilsson = w.job(A, "herr-nilsson-one");
	nilsson.turn();
	const low = w.job(A, "spec1-owner");
	const longer = w.job(B, "spec3-two-owner");
	assert.equal(low.turn(0, "--waited", "590"), "wait 1 1", "not yet");
	assert.equal(low.turn(0), "wait 1 1", "since is kept from the first ask");
	const older = w.job(A, "spec1-owner");
	assert.equal(older.turn(0, "--waited", "600"), "next 1");
	assert.equal(longer.turn(0, "--waited", "700"), "next 1");
	assert.equal(older.turn(), "wait 1 1");
	assert.equal(nilsson.turn(), "wait 1 2");
});

test("as many are next as slots are free, and one that cannot use them holds nobody up", (t) => {
	const w = world(t);
	specs(w);
	w.machine(3);
	const one = w.job(A, "pibbi-wizard");
	const two = w.job(A, "pibbi-wizard");
	const three = w.job(A, "pibbi-wizard");
	assert.equal(one.turn(1, "--slots", "1"), "wait 1 0", "its own number is full");
	assert.equal(two.turn(1), "next 3");
	assert.equal(three.turn(1), "next 3", "two free slots, and #1 cannot use one");
	assert.equal(three.turn(2), "wait 3 1");
	w.machine(5);
	assert.equal(three.turn(2), "next 5", "the number is read at every ask");
});

test("a job of a spec that is not in the order comes after those that are", (t) => {
	const w = world(t);
	specs(w);
	const unknown = w.job(A, "spec99-owner");
	unknown.turn();
	const low = w.job(A, "spec1-owner");
	assert.equal(low.turn(), "next 1");
	assert.equal(unknown.turn(), "wait 1 1");
});

test("without a pane the branch names the spec: spec/<n>-…, or a ticket through its parent", (t) => {
	const w = world(t);
	specs(w);
	const ticket = w.job(A, null, w.checkout(A, "7-a-ticket-of-the-low-spec"));
	const urgent = w.job(A, null, w.checkout(A, "spec/2-urgent"));
	const own = w.job(A, null, w.checkout(A, "tidy-up"));
	const alone = w.job(A, null, w.checkout(A, "2-a-ticket-without-parent"));
	for (const j of [ticket, urgent, own, alone]) j.bare();
	assert.equal(own.bare(), "next 1", "David's own");
	assert.equal(alone.bare(), "wait 1 1");
	assert.equal(urgent.bare(), "wait 1 2");
	assert.equal(ticket.bare(), "wait 1 3");
});

test("first come, first served when the order or herdr cannot be read", (t) => {
	const w = world(t);
	w.repo(A, [{ number: 1, priority: "Low" }, { number: 2, priority: "Urgent" }]);
	const low = w.job(A, "spec1-owner");
	const urgent = w.job(A, "spec2-owner");
	writeFileSync(join(w.dir, "gh.sleep"), "5");
	assert.equal(low.turn(), "next 1");
	const nilsson = w.job(A, "herr-nilsson-one");
	assert.equal(urgent.turn(), "wait 1 1", "the order is not read yet");
	assert.equal(nilsson.turn(), "wait 1 2", "so David's own wait their turn too");

	const w2 = world(t);
	specs(w2);
	writeFileSync(join(w2.dir, "herdr.fail"), "");
	const first = w2.job(A, "spec1-owner");
	const second = w2.job(A, "spec2-owner");
	assert.equal(first.turn(), "next 1");
	assert.equal(second.turn(), "wait 1 1", "nobody knows who the two work for");

	const w3 = world(t);
	specs(w3);
	const lost = w3.job(A, "spec1-owner", w3.dir);
	const urgent3 = w3.job(A, "spec2-owner");
	assert.equal(lost.turn(), "next 1");
	assert.equal(urgent3.turn(), "wait 1 1", "a spec in a folder without an origin");
});

test("a waiter that died, left or stopped asking does not hold up the line", async (t) => {
	const w = world(t);
	const [dead, gone, silent, last] = [w.process(), w.process(), w.process(), w.process()];
	const start = new Date("2026-05-01T12:00:00Z");
	const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
	const env = { ...w.env, HERDR_PANE_ID: undefined };
	const question = (child: ChildProcess) => ({ kind: "heavy" as const, pid: child.pid!, id: "a", held: 0, cwd: w.dir });
	for (const [i, child] of [dead, gone, silent, last].entries()) ask(question(child), env, at(i));
	assert.deepEqual(ask(question(last), env, at(4)), { next: false, slots: 1, ahead: 3 });
	dead.kill("SIGKILL");
	await once(dead, "exit");
	leave("heavy", { pid: gone.pid!, id: "a" }, env);
	assert.deepEqual(ask(question(last), env, at(5)), { next: false, slots: 1, ahead: 1 });
	assert.deepEqual(ask(question(last), env, at(40)), { next: true, slots: 1, ahead: 0 }, "silent for 30 seconds");
	assert.deepEqual(ask(question(silent), env, at(41)), { next: true, slots: 1, ahead: 0 }, "back in its old place");
});

test("GitHub is read in the background, at most every 6 minutes, and the line does not wait for it", async (t) => {
	const w = world(t);
	w.repo(A, [{ number: 1, priority: "Low" }]);
	writeFileSync(join(w.dir, "gh.sleep"), "1");
	const jobs = [w.job(A, "spec1-owner"), w.job(A, "spec1-owner"), w.job(A, "spec1-owner")];
	const before = Date.now();
	for (const job of jobs) job.turn();
	assert.ok(Date.now() - before < 15_000);
	for (let i = 0; i < 100 && !existsSync(w.cache(A)); i++) await sleep(100);
	assert.ok(existsSync(w.cache(A)), "the order was read");
	for (const job of jobs) job.turn();
	w.refresh(A);
	assert.equal(w.calls(), 2, "one read: the issues and the branches");
	const lastTry = (seconds: number) => utimesSync(`${w.cache(A)}.try`, new Date(), new Date(Date.now() - seconds * 1000));
	lastTry(300);
	w.refresh(A);
	assert.equal(w.calls(), 2, "read less than 6 minutes ago");
	lastTry(361);
	w.refresh(A);
	assert.equal(w.calls(), 4, "read again");
});

/** Stores the repo's work as read `minutes` ago, with no read begun since. */
function storedAgo(w: ReturnType<typeof world>, repo: string, minutes: number) {
	const stored = JSON.parse(readFileSync(w.cache(repo), "utf8"));
	writeFileSync(w.cache(repo), JSON.stringify({ ...stored, at: Date.now() - minutes * 60_000 }));
	rmSync(`${w.cache(repo)}.try`, { force: true });
}
const readAt = (w: ReturnType<typeof world>, repo: string): number => JSON.parse(readFileSync(w.cache(repo), "utf8")).at;
async function readAgain(w: ReturnType<typeof world>, repo: string, since: number) {
	for (let i = 0; i < 100 && readAt(w, repo) <= since; i++) await sleep(100);
	assert.ok(readAt(w, repo) > since, `${repo} was read again`);
}

test("counting unfinished specs reads a stored repo again only after an hour; a waiter after 6 minutes", async (t) => {
	const w = world(t);
	specs(w);
	storedAgo(w, A, 7);
	storedAgo(w, B, 61);
	const before = w.calls();
	const [a, b] = [readAt(w, A), readAt(w, B)];
	assert.equal(unfinishedSpecs(w.env), 0);
	await readAgain(w, B, b);
	await sleep(500);
	assert.equal(readAt(w, A), a, "7 minutes is new enough to count by");
	assert.equal(w.calls(), before + 2);
	w.job(A, "spec1-owner").turn();
	await readAgain(w, A, a);
});

test("the count tries a repo that fails no more than hourly", async (t) => {
	const w = world(t);
	specs(w);
	const before = w.calls();
	const tried = (minutes: number) => {
		storedAgo(w, A, 120);
		writeFileSync(`${w.cache(A)}.try`, "");
		utimesSync(`${w.cache(A)}.try`, new Date(), new Date(Date.now() - minutes * 60_000));
	};
	// A count that starts no read leaves what is stored as it is.
	tried(7);
	unfinishedSpecs(w.env);
	await sleep(1000);
	assert.equal(w.calls(), before, "tried 7 minutes ago");

	tried(61);
	const a = readAt(w, A);
	unfinishedSpecs(w.env);
	await readAgain(w, A, a);
	// The same process asks again: what it started itself holds it back for the hour too.
	storedAgo(w, A, 120);
	const now = Date.now();
	t.mock.method(Date, "now", () => now + 7 * 60_000);
	unfinishedSpecs(w.env);
	await sleep(1000);
	assert.equal(w.calls(), before + 2);
});

test("a marks file that cannot be read makes the line first come, first served; a mark moves a spec up", (t) => {
	const w = world(t);
	specs(w);
	const marks = join(w.dir, "state", "pibbi", "next.json");
	mkdirSync(join(w.dir, "state", "pibbi"), { recursive: true });
	const low = w.job(A, "spec1-owner");
	const high = w.job(B, "spec3-two-owner");
	low.turn();
	high.turn();
	writeFileSync(marks, JSON.stringify({ version: 1, marks: [{ repo: A, issue: 1, at: "2026-05-01T00:00:00Z" }] }));
	assert.equal(high.turn(), "wait 1 1", "#1 is marked next, in the other repo");
	writeFileSync(marks, "{");
	assert.equal(low.turn(), "next 1");
	assert.equal(high.turn(), "wait 1 1");
});

test("a read of GitHub that another has begun is left to it", async (t) => {
	const w = world(t);
	w.repo(A, [{ number: 1 }]);
	mkdirSync(join(w.dir, "state", "slots", "order"), { recursive: true });
	const lock = `${w.cache(A)}.lock`;
	const holder = spawn("flock", [lock, "sh", "-c", "echo held; sleep 30"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
	t.after(() => process.kill(-holder.pid!, "SIGKILL"));
	await once(holder.stdout!, "data");
	w.refresh(A);
	assert.equal(w.calls(), 0);
});

test("the line command refuses what it does not know", (t) => {
	const w = world(t);
	const result = w.run(["line", "turn", "heavy"], w.dir);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /usage/);
});

test("the line keeps whether a waiting agent is a subagent", (t) => {
	const w = world(t);
	const env = w.env;
	ask({ kind: "agent", pid: process.pid, id: "sub", held: 1, subagent: true, cwd: w.checkout("o/r", "441-x") }, env);
	const [waiter] = JSON.parse(readFileSync(join(env.XDG_STATE_HOME!, "slots", "line.json"), "utf8"));
	assert.equal(waiter.subagent, true);
	assert.deepEqual(waiter.who, { repo: "o/r", ticket: 441 });
});
