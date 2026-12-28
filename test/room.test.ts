import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";

import { cost, used, walk } from "../scripts/room.ts";
import { startTime, status } from "../scripts/slots.ts";

const SCRIPT = new URL("../scripts/slots.ts", import.meta.url).pathname;
const ROOM = { cores: 16, memoryGb: 32, small: { cores: 4, memoryGb: 4 } };

const made: string[] = [];
const children = new Set<ChildProcess>();

async function stop(child: ChildProcess, group = false): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
	const exited = once(child, "exit");
	try {
		process.kill(group ? -child.pid : child.pid, "SIGKILL");
	} catch {
		return;
	}
	await exited;
}

function track<T extends ChildProcess>(child: T): T {
	children.add(child);
	child.once("exit", () => children.delete(child));
	return child;
}

after(async () => {
	await Promise.all([...children].map((child) => stop(child)));
	made.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/** A made-up machine: its file, store and heavy lock folder. */
function machine(room: object | null = ROOM) {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-room-"));
	made.push(dir);
	const file = join(dir, "machine.json");
	writeFileSync(file, JSON.stringify({ heavy: 4, ...(room && { room }) }));
	const heavy = join(dir, "heavy");
	mkdirSync(join(heavy, "sizes"), { recursive: true });
	for (let n = 1; n <= 8; n++) writeFileSync(join(heavy, `slot.${n}`), "");
	const env: NodeJS.ProcessEnv = { ...process.env, SLOTS_MACHINE_FILE: file, XDG_STATE_HOME: join(dir, "state"), XDG_CONFIG_HOME: join(dir, "config"), SLOTS_HEAVY_DIR: heavy, HERDR_PANE_ID: "" };
	return { dir, heavy, env };
}

/** A process that lives until the test ends. */
function sleeper(t: TestContext) {
	const child = track(spawn("sleep", ["60"], { stdio: "ignore" }));
	t.after(() => stop(child));
	return child.pid!;
}

/** Holds slot `n` as `heavy` does, until the returned function or the test ends. */
async function hold(t: TestContext, heavy: string, n: number) {
	const child = track(spawn("flock", [join(heavy, `slot.${n}`), "bash", "-c", "echo; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"], detached: true }));
	const free = () => stop(child, true);
	t.after(free);
	await new Promise((resolve) => child.stdout!.once("data", resolve));
	return free;
}

function record(dir: string, n: number, pid: number, size: string, cores: number, memoryGb: number, extra?: object) {
	writeFileSync(join(dir, `slot.${n}`), `${pid} ${startTime(pid)} ${size} ${cores} ${memoryGb}\n${extra ? JSON.stringify(extra) : ""}\n`);
}

test("a held slot counts whatever disk its folder is on, and through a symlink", async (t) => {
	// The checkout's own disk, btrfs on some machines, where stat gives another device than /proc/locks (#778); and tmpfs.
	for (const parent of [process.cwd(), "/dev/shm"].filter((d) => existsSync(d))) {
		const heavy = mkdtempSync(join(parent, ".room-test-"));
		made.push(heavy);
		writeFileSync(join(heavy, "slot.1"), "");
		const m = machine();
		const link = join(m.dir, "link");
		symlinkSync(heavy, link);
		await hold(t, heavy, 1);
		for (const dir of [heavy, link]) assert.equal(status({ ...m.env, SLOTS_HEAVY_DIR: dir }).heavy.used, 1, dir);
	}
});

test("status --json gives the room taken and each running job; a held slot without a size counts as M", async (t) => {
	const m = machine();
	const pid = sleeper(t);
	await hold(t, m.heavy, 1);
	await hold(t, m.heavy, 2);
	await hold(t, m.heavy, 3);
	record(join(m.heavy, "sizes"), 1, pid, "L", 8, 8, { command: "bun test", repo: "acme/one", ci: false });
	record(join(m.heavy, "sizes"), 2, pid, "pad", 0, 0);
	const s = status(m.env);
	assert.deepEqual(s.room, { cores: { used: 12, total: 16, small: 4 }, memoryGb: { used: 12, total: 32, small: 4 } });
	assert.deepEqual(s.jobs, [
		{ state: "running", size: "L", cores: 8, memoryGb: 8, command: "bun test", repo: "acme/one", pid, ci: false },
		{ state: "running", size: "M", cores: 4, memoryGb: 4, command: null, repo: null, pid: null, ci: null },
	]);
	assert.deepEqual(s.heavy, { used: 2, total: 4 });
});

test("a record whose process has ended counts for nothing but the M of a held slot; one of the user's own store counts", async (t) => {
	const m = machine();
	const pid = sleeper(t);
	const gone = sleeper(t);
	record(join(m.heavy, "sizes"), 1, gone, "XL", 12, 16);
	process.kill(gone, "SIGKILL");
	await hold(t, m.heavy, 1);
	await hold(t, m.heavy, 2);
	const store = join(m.env.XDG_STATE_HOME!, "slots", "heavy");
	mkdirSync(store, { recursive: true });
	record(store, 2, pid, "S", 2, 2, { command: "x", repo: null, ci: false });
	while (startTime(gone)) await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(status(m.env).jobs!.map((j) => j.size), ["M", "S"]);
});

test("without a room in the machine file its totals are unknown", () => {
	const m = machine(null);
	assert.deepEqual(status(m.env).room, { cores: { used: 0, total: null, small: null }, memoryGb: { used: 0, total: null, small: null } });
});

test("a record with anything but whole numbers for its cores and memory counts like none: an M", async (t) => {
	const m = machine();
	record(join(m.heavy, "sizes"), 1, sleeper(t), "XL", "x[$(true)]" as unknown as number, 16);
	await hold(t, m.heavy, 1);
	assert.deepEqual(status(m.env).room.cores.used, 4);
	assert.deepEqual(status(m.env).jobs.map((j) => j.size), ["M"]);
});

test("a bad memory field alone, or a number of more than 12 digits, makes a record count like none", async (t) => {
	const m = machine();
	record(join(m.heavy, "sizes"), 1, sleeper(t), "XL", 12, "much" as unknown as number);
	record(join(m.heavy, "sizes"), 2, sleeper(t), "XL", 1_000_000_000_000, 16);
	record(join(m.heavy, "sizes"), 3, sleeper(t), "XL", 999_999_999_999, 16);
	for (const n of [1, 2, 3]) await hold(t, m.heavy, n);
	assert.deepEqual(status(m.env).jobs.map((j) => j.cores), [4, 4, 999_999_999_999]);
});

test("a pipe where a record goes is not read", async (t) => {
	const m = machine();
	assert.equal(spawnSync("mkfifo", [join(m.heavy, "sizes", "slot.1")]).status, 0);
	await hold(t, m.heavy, 1);
	// in a process of its own: reading the pipe would block this one for ever
	const r = spawnSync("node", ["--experimental-strip-types", SCRIPT, "status", "--json"], { env: m.env, encoding: "utf8", timeout: 20_000 });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout).room.cores.used, 4);
});

test("a room that is not whole numbers is named on stderr and left out", () => {
	const m = machine({ cores: 16, memoryGb: 32 });
	const r = spawnSync("node", ["--experimental-strip-types", SCRIPT, "status", "--json"], { env: m.env, encoding: "utf8" });
	assert.match(r.stderr, /"room" needs whole cores and memoryGb/);
	assert.equal(JSON.parse(r.stdout).room.cores.total, null);
});

type W = { name: string; size?: "S" | "M" | "L" | "XL" | "XXL"; since: number };
const NOW = 1_000_000;
const fresh = (name: string, size?: W["size"]): W => ({ name, size, since: NOW });
const waited = (name: string, size: W["size"]): W => ({ name, size, since: NOW - 600_000 });
const running = (...sizes: ("S" | "M" | "L" | "XL" | "XXL")[]) => used(sizes.map((size) => ({ size, ...cost(size, ROOM), command: null, repo: null, pid: null, ci: null })));
/** What each waiter of the line is told. */
const told = (line: W[], taken = running()) => Object.fromEntries(line.map((w) => [w.name, walk(line, w, taken, ROOM, NOW)]));

test("jobs that fit start together; a later one passes one that does not fit yet", () => {
	assert.deepEqual(told([fresh("a", "L"), fresh("b", "M"), fresh("s", "S")]), { a: "go", b: "go", s: "go" });
	assert.deepEqual(told([fresh("big", "XL"), fresh("m", "M")], running("M")), { big: "wait", m: "go" });
	assert.deepEqual(told([fresh("a", "M"), fresh("old"), fresh("c", "M"), fresh("d", "M")]), { a: "go", old: "go", c: "go", d: "wait" }, "no size: an M");
});

test("M and larger never take the part for S; an S job may use the whole room", () => {
	assert.deepEqual(told([fresh("m", "M"), fresh("s", "S")], running("L", "M")), { m: "wait", s: "go" });
	const eight = Array.from({ length: 9 }, (_, i) => fresh(`s${i}`, "S"));
	assert.deepEqual(Object.values(told(eight)), [...Array(8).fill("go"), "wait"]);
	// S jobs beyond their part take from the rest
	assert.deepEqual(told([fresh("l", "L"), fresh("m", "M")], running("S", "S", "S", "S")), { l: "go", m: "wait" });
});

test("an XXL is held to the room outside the part for S, and only S jobs run beside it", () => {
	assert.deepEqual(cost("XXL", ROOM), { cores: 12, memoryGb: 28 });
	assert.deepEqual(cost("XXL", { cores: 10, memoryGb: 24, small: { cores: 2, memoryGb: 2 } }), { cores: 8, memoryGb: 22 });
	assert.deepEqual(told([fresh("m", "M"), fresh("s1", "S"), fresh("s2", "S"), fresh("s3", "S")], running("XXL")), { m: "wait", s1: "go", s2: "go", s3: "wait" });
	assert.deepEqual(told([fresh("x", "XXL")]), { x: "go" });
});

test("once one has waited 10 minutes and does not fit, only S jobs within the part for S pass it", () => {
	const line = [waited("big", "XXL"), fresh("m", "M"), fresh("s1", "S"), fresh("s2", "S"), fresh("s3", "S")];
	assert.deepEqual(told(line, running("M")), { big: "save", m: "wait", s1: "go", s2: "go", s3: "wait" });
	assert.equal(told([fresh("big", "XXL"), fresh("m", "M")], running("M")).m, "go", "before 10 minutes it passes");
	assert.deepEqual(told([waited("big", "XXL")]), { big: "go" });
});

/**
 * `slots.ts line wait` for a process of its own: what it has said, and how to await a line of it. It runs outside the
 * repo: on a spec's or ticket's branch it would read the repo's work in a detached process, which outlives the cleanup.
 */
function waiter(t: TestContext, env: NodeJS.ProcessEnv, size: string, extra: string[] = []) {
	const pid = sleeper(t);
	const child = track(spawn("node", ["--experimental-strip-types", SCRIPT, "line", "wait", "heavy", "--pid", String(pid), "--id", "heavy", "--size", size, ...extra], { cwd: tmpdir(), env, stdio: ["ignore", "pipe", "inherit"] }));
	t.after(() => stop(child));
	let said = "";
	child.stdout!.on("data", (data) => (said += data));
	const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
	/** The first line it says from now that matches. */
	const says = async (want: RegExp) => {
		said = "";
		const end = Date.now() + 20_000;
		for (;;) {
			const line = said.split("\n").slice(0, -1).find((l) => want.test(l));
			if (line) return line;
			assert.ok(Date.now() < end, `${size} said ${said.slice(-200)}, not ${want}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	return { pid, says, exited };
}

test("line wait tells every job that fits to go, the others how many are ahead, and ends once its job holds a slot", async (t) => {
	const m = machine();
	const first = waiter(t, m.env, "L", ["--command", "bun test"]);
	await first.says(/^go 4 8 8 16 32 4 4$/); // slots, the job's cores and memory, the room, its part for S
	const second = waiter(t, m.env, "M");
	await second.says(/^go 4 4 4 16 32 4 4$/);
	const third = waiter(t, m.env, "XL", ["--ci"]);
	await third.says(/^wait 4 2 12 16 16 32 4 4$/);
	const jobs = status(m.env).jobs.map((j) => [j.state, j.size, j.cores, j.command, j.ci, j.pid]);
	assert.deepEqual(jobs, [["waiting", "L", 8, "bun test", false, first.pid], ["waiting", "M", 4, null, false, second.pid], ["waiting", "XL", 12, null, true, third.pid]]);

	await hold(t, m.heavy, 1);
	await hold(t, m.heavy, 2);
	record(join(m.heavy, "sizes"), 1, first.pid, "L", 8, 8);
	record(join(m.heavy, "sizes"), 2, first.pid, "pad", 0, 0);
	assert.equal(await first.exited, 0, "it marks its job running and ends");
	assert.deepEqual(status(m.env).jobs.map((j) => [j.state, j.size]), [["running", "L"], ["waiting", "M"], ["waiting", "XL"]]);
});

test("line wait says save to the first that has waited 10 minutes and does not fit, and lets only S pass it", async (t) => {
	const m = machine();
	const pid = sleeper(t);
	const free = await hold(t, m.heavy, 1);
	record(join(m.heavy, "sizes"), 1, pid, "M", 4, 4);
	const big = waiter(t, m.env, "XXL", ["--waited", "600"]);
	await big.says(/^save 4 0 12 28 16 32 4 4$/);
	await waiter(t, m.env, "M").says(/^wait 4 1 4 4 16 32 4 4$/);
	await waiter(t, m.env, "S").says(/^go 4 2 2 16 32 4 4$/);
	await free();
	await big.says(/^go 4 12 28 16 32 4 4$/);
});

test("line wait without a room counts jobs against the machine's number", async (t) => {
	const m = machine(null);
	for (const n of [1, 2, 3]) await hold(t, m.heavy, n);
	const first = waiter(t, m.env, "XXL");
	await first.says(/^go 4$/);
	await waiter(t, m.env, "S").says(/^wait 4 1$/);
});

test("line turn heavy, of an earlier `heavy`, answers next only while an M fits, and never 0 ahead", async (t) => {
	const m = machine();
	const turn = (pid: number, held: number) => spawnSync("node", ["--experimental-strip-types", SCRIPT, "line", "turn", "heavy", "--pid", String(pid), "--id", "heavy", "--held", String(held), "--waited", "0"], { cwd: m.dir, env: m.env, encoding: "utf8" }).stdout.trim();
	const a = sleeper(t);
	assert.equal(turn(a, 0), "next 4");
	await hold(t, m.heavy, 1);
	record(join(m.heavy, "sizes"), 1, sleeper(t), "XXL", 12, 28);
	assert.equal(turn(a, 3), "wait 4 1", "no room for an M, though fewer than 4 slots are held");
});

test("line turn heavy says wait to an earlier `heavy` while 4 slots are held, though an M would fit", (t) => {
	const m = machine();
	const r = spawnSync("node", ["--experimental-strip-types", SCRIPT, "line", "turn", "heavy", "--pid", String(sleeper(t)), "--id", "heavy", "--held", "4"], { cwd: m.dir, env: m.env, encoding: "utf8" });
	assert.equal(r.stdout, "wait 4 1\n");
});

test("a save held by a waiter of another line keeps its room: only S jobs within the part for S pass", async (t) => {
	const m = machine();
	const other = sleeper(t);
	const free = await hold(t, m.heavy, 1);
	const now = Math.floor(Date.now() / 1000);
	record(join(m.heavy, "sizes"), 1, other, "save", now - 700, 0);
	assert.deepEqual(status(m.env).room.cores.used, 0, "a save is no running job");
	assert.deepEqual(status(m.env).jobs, []);
	const m4 = waiter(t, m.env, "M");
	await m4.says(/^wait 4 0 4 4 16 32 4 4$/);
	await waiter(t, m.env, "S").says(/^go 4 2 2 16 32 4 4$/);
	// one that began to wait before the save did does not give way to it
	await waiter(t, m.env, "L", ["--waited", "800"]).says(/^go 4 8 8 16 32 4 4$/);
	await free();
	await m4.says(/^go /);
});

test("a waiter saved for that does not fit is not told to save while an older save holds", () => {
	const line = [waited("big", "XXL"), fresh("s", "S")];
	assert.equal(walk(line, line[0], running("M"), ROOM, NOW, true), "wait");
	assert.equal(walk(line, line[1], running("M"), ROOM, NOW, true), "go");
});

test("a waiter that may not start yet, so is not among the open ones, waits though there is room", () => {
	const now = Date.now();
	const me = { size: "S" as const, since: now };
	assert.equal(walk([], me, used([]), ROOM, now), "wait");
	assert.equal(walk([{ size: "S" as const, since: now }], me, used([]), ROOM, now), "wait");
	assert.equal(walk([me], me, used([]), ROOM, now), "go");
});

test("a second line that is JSON but no job, or with fields of another type, names nothing and stops nothing", async (t) => {
	const m = machine();
	for (const [n, second] of ["null", "7", '{"command":7,"repo":{},"ci":"yes"}'].entries()) {
		const pid = sleeper(t);
		writeFileSync(join(m.heavy, "sizes", `slot.${n + 1}`), `${pid} ${startTime(pid)} S 2 2\n${second}\n`);
		await hold(t, m.heavy, n + 1);
	}
	assert.deepEqual(status(m.env).jobs.map((j) => [j.size, j.command, j.repo, j.ci]), Array(3).fill(["S", null, null, null]));
});

test("a living process's record with a size that is none counts as M", async (t) => {
	const m = machine();
	record(join(m.heavy, "sizes"), 1, sleeper(t), "HUGE", 1, 1);
	await hold(t, m.heavy, 1);
	assert.deepEqual(status(m.env).jobs.map((j) => [j.size, j.cores]), [["M", 4]]);
});

test("status says when a waiting job's save record holds room", async (t) => {
	const m = machine();
	const job = waiter(t, m.env, "M");
	await job.says(/^go /);
	const free = await hold(t, m.heavy, 1);
	record(join(m.heavy, "sizes"), 1, job.pid, "save", Math.floor(Date.now() / 1000), 0);
	const waiting = status(m.env).jobs.find((job) => job.state === "waiting");
	assert.equal(waiting?.pid, job.pid);
	assert.equal(waiting?.saving, true);
	await free();
});

test("line wait ends when its job's process is gone", async (t) => {
	const m = machine();
	const job = waiter(t, m.env, "S");
	await job.says(/^go /);
	process.kill(job.pid, "SIGKILL");
	assert.equal(await Promise.race([job.exited, new Promise((r) => setTimeout(() => r("still running"), 10_000).unref())]), 0);
});
