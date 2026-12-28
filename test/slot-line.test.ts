import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ask, leave } from "../scripts/slots.ts";
import { tmpDir } from "./sandbox.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));

/** One machine: its own state and heavy lock folders, and checkouts with an origin. */
function world(t: TestContext) {
	const dir = tmpDir("line-");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		XDG_STATE_HOME: join(dir, "state"),
		SLOTS_HEAVY_DIR: join(dir, "heavy"), // never this machine's /run/heavy
		SLOTS_MACHINE_FILE: join(dir, "machine.json"),
	};
	const machine = (heavy: number) => writeFileSync(env.SLOTS_MACHINE_FILE!, JSON.stringify({ heavy }));
	machine(1);

	const checkout = (repo: string) => {
		const at = tmpDir("checkout-");
		for (const args of [["init", "-q"], ["remote", "add", "origin", `git@github.com:${repo}.git`]])
			assert.equal(spawnSync("git", args, { cwd: at }).status, 0);
		return at;
	};
	const run = (args: string[], cwd: string) =>
		spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { cwd, env, encoding: "utf8", timeout: 20_000 });
	const process_ = (): ChildProcess => {
		const child = spawn("sleep", ["60"]);
		t.after(() => child.kill("SIGKILL"));
		return child;
	};

	/** A job in line, in a checkout of the repo. */
	function job(repo: string, cwd = checkout(repo)) {
		const child = process_();
		return {
			child,
			pid: child.pid!,
			/** "next <slots>" or "wait <slots> <jobs ahead>". */
			turn: (held = 0, ...more: string[]) => {
				const result = run(["line", "turn", "heavy", "--pid", String(child.pid), "--id", "heavy", "--held", String(held), ...more], cwd);
				assert.equal(result.status, 0, result.stderr);
				return result.stdout.trim();
			},
			leave: () => assert.equal(run(["line", "leave", "heavy", "--pid", String(child.pid), "--id", "heavy"], cwd).status, 0),
		};
	}

	return { dir, env, machine, job, run, process: process_ };
}

const A = "acme/one";
const B = "acme/two";

test("jobs go in arrival order across repos, and one that left is out", (t) => {
	const w = world(t);
	const one = w.job(A);
	const two = w.job(B);
	const three = w.job(A);
	assert.equal(one.turn(), "next 1", "alone in line");
	assert.equal(two.turn(), "wait 1 1");
	assert.equal(three.turn(), "wait 1 2");
	assert.equal(one.turn(), "next 1");
	one.leave();
	assert.equal(two.turn(), "next 1");
	assert.equal(three.turn(), "wait 1 1");
});

test("a user who cannot write the shared line keeps their own, and no waiter counts twice", (t) => {
	const w = world(t);
	const shared = join(w.env.SLOTS_HEAVY_DIR!, "sizes");
	const own = join(w.env.XDG_STATE_HOME!, "slots", "line.json");
	mkdirSync(shared, { recursive: true });
	chmodSync(shared, 0o500);
	t.after(() => chmodSync(shared, 0o700));
	const one = w.job(A);
	const two = w.job(B);
	assert.equal(one.turn(), "next 1");
	assert.equal(two.turn(), "wait 1 1");
	assert.ok(existsSync(own));
	const stale = readFileSync(own, "utf8");
	chmodSync(shared, 0o700);
	assert.equal(two.turn(), "wait 1 1", "both files read, its two entries count as one");
	writeFileSync(own, stale); // the newer entry in the shared line wins over this one
	assert.equal(two.turn(), "wait 1 1");
	assert.equal(one.turn(), "next 1");
});

test("a job that has waited 10 minutes goes first, the longest first", (t) => {
	const w = world(t);
	const first = w.process();
	const second = w.process();
	const start = new Date("2026-05-01T12:00:00Z");
	const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
	const question = (child: ChildProcess, waited?: number) => ({ kind: "heavy" as const, pid: child.pid!, id: "heavy", held: 0, waited, cwd: w.dir });
	ask(question(first), w.env, at(0));
	ask(question(second), w.env, at(1));
	assert.deepEqual(ask(question(first), w.env, at(2)), { next: true, slots: 1, ahead: 0 });
	const long = w.process();
	const longer = w.process();
	ask(question(long, 600), w.env, at(3));
	assert.deepEqual(ask(question(long), w.env, at(4)), { next: true, slots: 1, ahead: 0 });
	ask(question(longer, 700), w.env, at(5));
	assert.deepEqual(ask(question(longer), w.env, at(6)), { next: true, slots: 1, ahead: 0 });
	assert.deepEqual(ask(question(long), w.env, at(7)), { next: false, slots: 1, ahead: 1 });
	assert.deepEqual(ask(question(first), w.env, at(8)), { next: false, slots: 1, ahead: 2 });
});

test("as many are next as slots are free, and one that cannot use them holds nobody up", (t) => {
	const w = world(t);
	w.machine(3);
	const one = w.job(A);
	const two = w.job(A);
	const three = w.job(A);
	assert.equal(one.turn(1, "--slots", "1"), "wait 1 0", "its own number is full");
	assert.equal(two.turn(1), "next 3");
	assert.equal(three.turn(1), "next 3", "two free slots, and #1 cannot use one");
	assert.equal(three.turn(2), "wait 3 1");
	w.machine(5);
	assert.equal(three.turn(2), "next 5", "the number is read at every ask");
});

test("a waiter that died, left or stopped asking does not hold up the line", async (t) => {
	const w = world(t);
	const [dead, gone, silent, last] = [w.process(), w.process(), w.process(), w.process()];
	const start = new Date("2026-05-01T12:00:00Z");
	const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
	const env = w.env;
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

test("the line command refuses what it does not know", (t) => {
	const w = world(t);
	const result = w.run(["line", "turn", "heavy"], w.dir);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /usage/);
});

