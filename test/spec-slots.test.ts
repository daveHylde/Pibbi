import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ask, claimSpec, leave, release, releaseSpec, status } from "../scripts/slots.ts";
import type { Issue, Priority } from "../scripts/work-order.ts";
import { tmpDir } from "./sandbox.ts";
import { setTimeout as sleep } from "node:timers/promises";

const SCRIPT = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));
const A = "acme/one";
const B = "acme/two";

type Spec = { number: number; priority?: Priority; started?: boolean; parent?: number; blockedBy?: number[]; labels?: string[]; lone?: boolean; ticketsClosed?: boolean };

/** One machine: its own state folder, a `gh` that answers nothing, a `herdr` with a pane per spec, and checkouts. */
function world(t: TestContext) {
	const dir = tmpDir("spec-slots-");
	const bin = join(dir, "bin");
	mkdirSync(bin);
	const script = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	script("gh", "exit 1");
	script("herdr", `[ -f "${dir}/herdr.fail" ] && exit 1; cat "${dir}/agents.json"`);
	const agents = Array.from({ length: 20 }, (_, i) => ({ pane_id: `p${i + 1}`, name: `spec${i + 1}-owner` }));
	writeFileSync(join(dir, "agents.json"), JSON.stringify({ result: { agents } }));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		XDG_STATE_HOME: join(dir, "state"),
		XDG_CONFIG_HOME: join(dir, "config"),
		PI_CODING_AGENT_DIR: join(dir, "agent"),
		SLOTS_MACHINE_FILE: join(dir, "machine.json"),
		SLOTS_HEAVY_DIR: join(dir, "heavy"),
	};
	delete env.HERDR_PANE_ID;
	const machine = (numbers: { spec?: number; agent?: number; heavy?: number; unfinishedSpecs?: number }) =>
		writeFileSync(env.SLOTS_MACHINE_FILE!, JSON.stringify({ spec: 1, agent: 9, heavy: 4, unfinishedSpecs: 9, ...numbers }));
	machine({});
	const slots = join(dir, "state", "slots");
	mkdirSync(join(slots, "order"), { recursive: true });

	const cacheFile = (repo: string) => join(slots, "order", `${repo.replace("/", "_")}.json`);
	/** The repo's work as last read from GitHub; an issue with no parent is a spec, with an open ticket, unless `lone`. It stays fresh for the hour the tests' clock runs ahead. */
	const cache = (repo: string, issues: Spec[], at = Date.now() + 3_600_000) => {
		const tickets = issues.filter((i) => !i.parent && !i.lone && !i.ticketsClosed).map((i): Spec => ({ number: 1000 + i.number, parent: i.number, started: false }));
		const all: Issue[] = [...issues, ...tickets].map((i) => ({
			number: i.number,
			title: `issue ${i.number}`,
			labels: i.labels ?? ["ready-for-agent"],
			createdAt: "2026-01-01T00:00:00Z",
			priority: i.priority ?? null,
			parent: i.parent ? { repo, number: i.parent, open: true, labels: ["ready-for-agent"], priority: null } : null,
			blockedBy: (i.blockedBy ?? []).map((number) => ({ repo, number })),
			started: i.started ?? false,
			subIssues: i.ticketsClosed ? 1 : 0,
		}));
		writeFileSync(cacheFile(repo), JSON.stringify({ at, work: { repo, priorityField: true, issues: all } }));
	};

	cache(A, Array.from({ length: 4 }, (_, i) => ({ number: i + 1 })));

	const checkout = (repo = A, branch = "main") => {
		const at = tmpDir("checkout-");
		for (const args of [["init", "-q", "-b", branch], ["remote", "add", "origin", `git@github.com:${repo}.git`]])
			assert.equal(spawnSync("git", args, { cwd: at }).status, 0);
		return at;
	};
	const home = checkout();
	const pane = (spec?: number) => ({ ...env, HERDR_PANE_ID: spec ? `p${spec}` : undefined });
	const process_ = (): ChildProcess & { pid: number } => {
		const child = spawn("sleep", ["60"]);
		t.after(() => child.kill("SIGKILL"));
		return child as ChildProcess & { pid: number };
	};
	const run = (args: string[], extra = env, cwd = home) =>
		spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { cwd, env: extra, encoding: "utf8", timeout: 20_000 });
	const start = Date.now();
	const at = (seconds: number) => new Date(start + seconds * 1000);

	/** A waiter: a heavy job, or with `subagent` given an agent, of the spec's pane (none: of the checkout in `cwd`). */
	function waiter(spec: number | undefined, { subagent, cwd = home }: { subagent?: boolean; cwd?: string } = {}) {
		const child = process_();
		const kind = subagent === undefined ? ("heavy" as const) : ("agent" as const);
		const holder = { pid: child.pid, id: "a" };
		return {
			child,
			holder,
			turn: (seconds = 0, held = 0) => ask({ kind, ...holder, held, subagent, cwd }, pane(spec), at(seconds)),
			/** As `heavy` does with its slot in hand. */
			leave: () => leave(kind, holder, env),
		};
	}
	/** An agent of the spec that works: it holds an agent slot. */
	function agent(spec: number | undefined, cwd = home) {
		const child = process_();
		const holder = { pid: child.pid, id: "a" };
		const r = run(["claim", "agent", "--pid", String(child.pid), "--id", "a"], pane(spec), cwd);
		assert.equal(r.status, 0, r.stderr);
		return { child, holder, done: (seconds: number) => release("agent", holder, env, at(seconds)) };
	}
	const used = (seconds = 0) => status(env, at(seconds)).spec.used;
	const kill = async (child: ChildProcess) => {
		child.kill("SIGKILL");
		await once(child, "exit");
	};
	return { dir, slots, env, machine, cache, cacheFile, checkout, pane, run, at, waiter, agent, used, kill, process: process_ };
}

test("with no agent or heavy job of a spec working for 2 minutes its spec slot is free", (t) => {
	const w = world(t);
	assert.equal(claimSpec(A, 1, w.env, w.at(0)), undefined);
	assert.equal(w.used(119), 1, "2 minutes from the claim");
	assert.equal(w.used(120), 0);

	claimSpec(A, 1, w.env, w.at(200));
	const main = w.agent(1);
	const sub = w.agent(1);
	assert.equal(w.used(1000), 1, "its agents work");
	main.done(1000);
	assert.equal(w.used(2000), 1, "one still does");
	sub.done(2000);
	assert.equal(w.used(2119), 1);
	assert.equal(w.used(2120), 0);
});

test("a heavy job keeps its spec's slot while it waits and runs, and is no waiter once it runs", async (t) => {
	const w = world(t);
	w.machine({ heavy: 1 });
	const job = w.waiter(1);
	assert.equal(job.turn(0, 1).next, false, "the one heavy slot is taken");
	assert.equal(w.used(0), 0, "and it takes no spec slot before it can run");
	assert.equal(job.turn(1).next, true);
	assert.equal(w.used(1), 1);
	job.leave();
	assert.equal(w.used(1000), 1, "runs for a long time");
	const next = w.waiter(undefined);
	assert.deepEqual(next.turn(1000), { next: true, slots: 1, ahead: 0 }, "a running job is not in line");
	await w.kill(job.child);
	assert.equal(w.used(1119), 1);
	assert.equal(w.used(1120), 0);
});

test("a killed holder's spec slot is free 2 minutes after it was last seen working", async (t) => {
	const w = world(t);
	claimSpec(A, 1, w.env, w.at(0));
	const agent = w.agent(1);
	assert.equal(w.used(500), 1);
	await w.kill(agent.child);
	assert.equal(w.used(560), 1);
	assert.equal(w.used(620), 0);
});

test("a spec that wakes to answer a mail or queue a merge needs no spec slot", (t) => {
	const w = world(t);
	claimSpec(A, 1, w.env, w.at(0));
	const main = w.waiter(2, { subagent: false });
	assert.equal(main.turn().next, true, "the only spec slot is spec 1's");
	w.agent(2);
	assert.equal(w.used(), 1, "and its work takes none");
	releaseSpec(A, 1, w.env, w.at(0));
	assert.equal(w.used(), 0, "also with one free");
});

test("a spec that starts a subagent or heavy job needs a spec slot, and takes a free one", (t) => {
	const w = world(t);
	claimSpec(A, 1, w.env, w.at(0));
	const sub = w.waiter(2, { subagent: true });
	const job = w.waiter(3);
	assert.deepEqual(sub.turn(), { next: false, slots: 9, ahead: 1 });
	assert.equal(job.turn().next, false);
	releaseSpec(A, 1, w.env, w.at(1));
	assert.equal(job.turn(2).next, false, "the free slot goes to the one that asked first");
	assert.equal(sub.turn(2).next, true);
	assert.equal(w.used(2), 1);
	assert.equal(job.turn(3).next, false);
	const own = w.waiter(2);
	assert.equal(own.turn(3).next, true, "spec 2 holds one now");
});

test("a heavy job of a spec without a slot does not hold up another spec's job", (t) => {
	const w = world(t);
	w.machine({ heavy: 1 });
	claimSpec(A, 2, w.env, w.at(0));
	const without = w.waiter(1);
	const holds = w.waiter(2);
	assert.deepEqual(without.turn(), { next: false, slots: 1, ahead: 1 }, "never '0 ahead', or heavy keeps its gate");
	assert.deepEqual(holds.turn(), { next: true, slots: 1, ahead: 0 });
});

test("among specs that want one free spec slot the order decides: started before new at the same Priority", (t) => {
	const w = world(t);
	w.cache(A, [
		{ number: 1, priority: "High", started: true },
		{ number: 2, priority: "High" },
		{ number: 3, priority: "Urgent" },
		{ number: 9, priority: "Low", started: true },
	]);
	claimSpec(A, 9, w.env, w.at(0));
	const started = w.waiter(1);
	assert.equal(started.turn().next, false);
	releaseSpec(A, 9, w.env, w.at(1));
	assert.match(claimSpec(A, 2, w.env, w.at(1))!, /no free spec slot: acme\/one#1 goes first/);
	assert.equal(claimSpec(A, 3, w.env, w.at(1)), undefined, "an Urgent new spec goes before it");
	releaseSpec(A, 3, w.env, w.at(1));
	assert.equal(started.turn(2).next, true);
	assert.match(claimSpec(A, 2, w.env, w.at(2))!, /^no free spec slot$/);
});

test("two specs racing for the last spec slot: one gets it", async (t) => {
	const w = world(t);
	const jobs = [1, 2, 3, 4].map((spec) => ({ spec, child: w.process() }));
	const answers = jobs.map(({ spec, child }) => {
		const turn = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "line", "turn", "heavy", "--pid", String(child.pid), "--id", "a", "--held", "0"], { cwd: w.checkout(), env: w.pane(spec) });
		let out = "";
		turn.stdout.on("data", (data) => (out += data));
		return once(turn, "close").then(() => out);
	});
	assert.equal((await Promise.all(answers)).filter((out) => out.startsWith("next")).length, 1);
	assert.equal(w.used(), 1);

	const c = world(t);
	const claims = [1, 2, 3, 4].map((spec) => {
		const claim = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "claim", "spec", "--repo", A, "--spec", String(spec)], { env: c.env, stdio: "ignore" });
		return once(claim, "exit").then(([code]) => code);
	});
	assert.deepEqual((await Promise.all(claims)).sort(), [0, 3, 3, 3]);
});

test("a session without a spec takes no spec slot: David's own, a lone ticket, and whoever cannot be named", (t) => {
	const w = world(t);
	w.machine({ spec: 0 });
	w.cache(A, [{ number: 5 }, { number: 6, parent: 1 }, { number: 1 }]);
	assert.equal(w.waiter(undefined, { cwd: w.checkout(A, "tidy-up") }).turn().next, true, "David's own");
	assert.equal(w.waiter(undefined, { cwd: w.checkout(A, "5-lone") }).turn().next, true, "a lone ticket");
	assert.equal(w.waiter(undefined, { cwd: w.checkout(A, "6-a-ticket") }).turn().next, false, "a ticket of a spec is its spec");
	assert.equal(w.waiter(undefined, { cwd: w.checkout(B, "6-a-ticket") }).turn().next, true, "its repo was never read");
	writeFileSync(join(w.dir, "herdr.fail"), "");
	assert.equal(w.waiter(1).turn().next, true, "herdr does not answer");
	w.agent(undefined, w.checkout(A, "tidy-up"));
	assert.equal(w.used(), 0);
});

test("unreadable data stops no work", (t) => {
	const w = world(t);
	claimSpec(A, 2, w.env, w.at(0));
	writeFileSync(join(w.slots, "specs.json"), "{");
	assert.equal(w.waiter(1).turn().next, true, "unreadable records count as none");
	writeFileSync(join(w.slots, "specs.json"), "{}");
	assert.equal(w.used(), 0);
	writeFileSync(join(w.slots, "slots.json"), "{");
	const error = console.error;
	const said: string[] = [];
	console.error = (line: string) => said.push(line);
	t.after(() => (console.error = error));
	assert.equal(w.waiter(3).turn().next, true);
	assert.match(said.join("\n"), /spec slots not checked/);
	assert.throws(() => release("agent", { pid: process.pid, id: "none" }, w.env), "a release still needs its slot store");
	assert.match(said.join("\n"), /spec slots not renewed/);
});

test("status counts the started specs of every cached repo, and leaves the number out when it cannot be known", (t) => {
	const w = world(t);
	const unfinished = (seconds = 0) => status(w.env, w.at(seconds)).unfinishedSpecs;
	rmSync(w.cacheFile(A));
	assert.deepEqual(unfinished(), { limit: 9 }, "no repo read yet");
	w.cache(A, [{ number: 1, started: true }, { number: 2 }, { number: 3, parent: 1, started: true }]);
	w.cache(B, [{ number: 1, started: true }]);
	assert.deepEqual(unfinished(), { used: 2, limit: 9 });
	claimSpec(A, 2, w.env, w.at(0));
	assert.deepEqual(unfinished(), { used: 3, limit: 9 }, "one just started has a spec slot before it has a branch");
	assert.match(w.run(["status"]).stdout, /^unfinished specs: 3\/9$/m);
	assert.deepEqual(JSON.parse(w.run(["status", "--json"]).stdout).unfinishedSpecs, { used: 3, limit: 9 });
	w.cache(B, [], Date.now() - 2 * 86_400_000);
	assert.deepEqual(unfinished(), { limit: 9 }, "a day old says nothing");
	writeFileSync(w.cacheFile(B), "{");
	assert.deepEqual(unfinished(), { limit: 9 });
	writeFileSync(w.cacheFile(B), "{}");
	assert.deepEqual(unfinished(), { limit: 9 });
});

test("at the limit a claim starts only Urgent work and work that unblocks a started spec", (t) => {
	const w = world(t);
	w.machine({ spec: 9, unfinishedSpecs: 2 });
	w.cache(A, [
		{ number: 1, started: true, blockedBy: [4] },
		{ number: 2, priority: "High" },
		{ number: 3, priority: "Urgent" },
		{ number: 4, priority: "Low" },
		{ number: 5, priority: "High" },
	]);
	assert.equal(claimSpec(A, 2, w.env, w.at(0)), undefined, "under the limit");
	assert.equal(claimSpec(A, 5, w.env, w.at(0)), "limit on unfinished specs (2 of 2)", "one round cannot start past it");
	assert.equal(claimSpec(A, 3, w.env, w.at(0)), undefined, "Urgent");
	assert.equal(claimSpec(A, 4, w.env, w.at(0)), undefined, "unblocks #1");
	assert.equal(claimSpec(A, 1, w.env, w.at(0)), undefined, "started already");
});

test("claim spec and release spec take the repo and number, or the checkout's origin", (t) => {
	const w = world(t);
	assert.equal(w.run(["claim", "spec", "--repo", A, "--spec", "7"]).status, 0);
	assert.equal(w.run(["claim", "spec", "--spec", "#7"]).status, 0, "its own again");
	assert.equal(w.used(), 1);
	const full = w.run(["claim", "spec", "--repo", B, "--spec", "7"]);
	assert.equal(full.status, 3);
	assert.match(full.stderr, /acme\/two#7 waits: no free spec slot/);
	assert.equal(w.run(["release", "spec", "--repo", "ACME/one", "--spec", "7"]).status, 0);
	assert.equal(w.used(), 0);
	for (const args of [["claim", "spec"], ["claim", "spec", "--spec", "x"], ["claim", "spec", "--spec", "1", "--repo", "one"], ["release", "spec", "--spec", "1", "--force"]]) {
		const r = w.run(args);
		assert.equal(r.status, 2, args.join(" "));
		assert.match(r.stderr, /usage: slots\.ts claim\|release spec/, args.join(" "));
	}
});

test("a lone ticket the dispatcher started, in a pane named spec<n>-owner, takes no spec slot", (t) => {
	const w = world(t);
	w.cache(A, [{ number: 1, lone: true }, { number: 2 }]);
	assert.equal(w.waiter(1).turn().next, true);
	assert.equal(w.waiter(1, { subagent: true }).turn().next, true);
	w.agent(1);
	assert.equal(w.used(), 0, "no open tickets, so no spec");
	assert.equal(w.waiter(2, { cwd: w.checkout(B) }).turn().next, true);
	assert.equal(w.used(), 0, "its repo was never read, so it cannot be told");
	assert.equal(w.waiter(2).turn().next, true);
	assert.equal(w.used(), 1, "a spec: it has an open ticket");
});

test("work read more than 10 minutes ago still tells what is a spec", (t) => {
	const w = world(t);
	w.cache(A, [{ number: 1 }, { number: 2 }], Date.now() - 11 * 60_000);
	assert.equal(w.waiter(1).turn().next, true);
	w.agent(1);
	assert.equal(w.used(1000), 1, "its slot does not lapse");
	assert.equal(w.waiter(2).turn(1000).next, false, "the limit still applies");
});

test("a started lone ticket is no unfinished spec", (t) => {
	const w = world(t);
	w.machine({ spec: 9, unfinishedSpecs: 1 });
	w.cache(A, [{ number: 1, lone: true, started: true, blockedBy: [3] }, { number: 2 }, { number: 3, priority: "Low" }]);
	assert.deepEqual(status(w.env, w.at(0)).unfinishedSpecs, { used: 0, limit: 1 });
	assert.equal(claimSpec(A, 2, w.env, w.at(0)), undefined, "under the limit");
	assert.equal(claimSpec(A, 3, w.env, w.at(0)), "limit on unfinished specs (1 of 1)", "unblocking a lone ticket unblocks no spec");
});

test("a started spec whose tickets are all closed is still a spec, and unfinished", (t) => {
	const w = world(t);
	w.machine({ spec: 9 });
	w.cache(A, [{ number: 1, ticketsClosed: true, started: true }, { number: 2, ticketsClosed: true }]);
	assert.deepEqual(status(w.env, w.at(0)).unfinishedSpecs, { used: 1, limit: 9 });
	w.waiter(1, { subagent: true }).turn();
	assert.equal(w.used(), 1, "its reviewers need its slot");
	w.waiter(2).turn();
	assert.equal(w.used(), 1, "without a branch it is told apart only by an open ticket");
});

test("with every agent slot taken, a subagent takes no spec slot", (t) => {
	const w = world(t);
	w.machine({ agent: 1 });
	w.cache(A, [{ number: 2 }, { number: 3, parent: 2 }]);
	w.agent(undefined, w.checkout(A, "tidy-up"));
	const r = w.run(["agent", "take", "--pid", String(w.process().pid), "--id", "a"], w.pane(2));
	assert.equal(r.stdout.trim(), "wait 0", r.stderr);
	assert.equal(w.used(), 0);
});

test("a subagent waiting for an agent slot holds no spec slot back from the spec that has the agent slot", (t) => {
	const w = world(t);
	w.machine({ agent: 1 });
	w.cache(A, [{ number: 1 }, { number: 2, priority: "Urgent" }, { number: 3, parent: 1 }, { number: 4, parent: 2 }]);
	w.agent(1);
	const r = w.run(["agent", "take", "--pid", String(w.process().pid), "--id", "a"], w.pane(2));
	assert.equal(r.stdout.trim(), "wait 0", r.stderr);
	assert.equal(w.waiter(1).turn().next, true, "or neither would ever run");
});

test("one slot request starts one read of old cached work, however many agents and waiters there are", async (t) => {
	const w = world(t);
	w.machine({ spec: 9, agent: 20 });
	const issues = Array.from({ length: 17 }, (_, i) => ({ number: i + 1 }));
	w.cache(A, issues);
	for (let n = 1; n <= 11; n++) w.agent(n);
	const waiters = Array.from({ length: 6 }, (_, i) => w.waiter(12 + i));
	for (const waiter of waiters) waiter.turn();

	w.cache(A, issues, w.at(-241).getTime());
	const log = join(w.dir, "starts");
	const counter = join(w.dir, "count.mjs");
	writeFileSync(counter, `import { appendFileSync } from "node:fs";\nif (process.argv.includes("refresh")) appendFileSync(${JSON.stringify(log)}, "x");\n`);
	w.env.NODE_OPTIONS = `--import=${counter}`;
	waiters[0].turn();
	for (let i = 0; i < 100 && !existsSync(log); i++) await sleep(100);
	await sleep(3000); // for the others, were there any
	assert.equal(readFileSync(log, "utf8").length, 1);
});
