import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's capacity.sh against a fake /proc, heavy dir, heavy log, cgroup and `herdr agent list` output.
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/capacity.sh");
const NOW = Date.parse("2026-12-19T12:00:00") / 1000;

type Fake = { psi?: number; memKb?: number; held?: number[]; queue?: { held: number; waiting: number }; log?: string[]; slice?: number; agents?: string };

// agents: the `herdr agent list` JSON text; absent → the source is unreadable.
const agentList = (...names: (string | null)[]) => JSON.stringify({ id: "cli:agent:list", result: { agents: names.map((name) => ({ agent: "pi", name })) } });

function run(fake: Fake, env: Record<string, string> = {}, args: string[] = [], cwd?: string) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-"));
	const proc = path.join(T, "proc");
	const heavy = path.join(T, "heavy");
	const cg = path.join(T, "cg");
	fs.mkdirSync(path.join(proc, "pressure"), { recursive: true });
	fs.mkdirSync(heavy);
	fs.mkdirSync(cg);
	if (fake.psi !== undefined) fs.writeFileSync(path.join(proc, "pressure/cpu"), `some avg10=1.00 avg60=${fake.psi}.40 avg300=3.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`);
	if (fake.memKb !== undefined) fs.writeFileSync(path.join(proc, "meminfo"), `MemTotal: 65000000 kB\nMemAvailable: ${fake.memKb} kB\n`);
	if (fake.slice !== undefined) fs.writeFileSync(path.join(cg, "memory.current"), String(fake.slice));
	const locks: string[] = [];
	const ino = (f: string) => {
		fs.writeFileSync(f, "");
		return fs.statSync(f).ino;
	};
	let n = 1;
	for (const slot of [1, 2]) {
		const i = ino(path.join(heavy, `slot.${slot}`));
		if (fake.held?.includes(slot)) locks.push(`${n++}: FLOCK  ADVISORY  WRITE 100${slot} 00:1a:${i} 0 EOF`);
	}
	const q = ino(path.join(heavy, "queue"));
	for (let h = 0; h < (fake.queue?.held ?? 0); h++) locks.push(`${n++}: FLOCK  ADVISORY  WRITE 2000 00:1a:${q} 0 EOF`);
	for (let w = 0; w < (fake.queue?.waiting ?? 0); w++) locks.push(`${n}: -> FLOCK  ADVISORY  WRITE 300${w} 00:1a:${q} 0 EOF`);
	locks.push(`${n + 1}: FLOCK  ADVISORY  WRITE 9 00:1a:9${q} 0 EOF`); // another inode ending in the same digits
	fs.writeFileSync(path.join(proc, "locks"), `${locks.join("\n")}\n`);
	const log = path.join(T, "jobs.log");
	if (fake.log) fs.writeFileSync(log, `${fake.log.join("\n")}\n`);
	const agents = path.join(T, "agents.json");
	if (fake.agents !== undefined) fs.writeFileSync(agents, fake.agents);
	const r = spawnSync("bash", [SCRIPT, ...args], {
		cwd,
		env: { ...process.env, CAPACITY_RESERVE_PCT: "", CAPACITY_PROC: proc, CAPACITY_HEAVY_DIR: heavy, CAPACITY_HEAVY_LOG: log, CAPACITY_CGROUP: cg, CAPACITY_AGENTS: agents, CAPACITY_NOW: String(NOW), CAPACITY_ORDERS: "/nonexistent/orders.md", CAPACITY_DECISIONS: "/nonexistent/decisions.json", CAPACITY_USAGE: "/nonexistent/usage.json", HEAVY_SLOTS: "2", ...env },
		encoding: "utf8",
	});
	fs.rmSync(T, { recursive: true, force: true });
	return { out: r.stdout.trim(), code: r.status, err: r.stderr };
}

// The same default as `heavy`'s: 4 slots from 24 threads, else 2.
test("capacity.sh counts heavy's default slots from the thread count when HEAVY_SLOTS is unset", () => {
	for (const [threads, slots] of [[23, 2], [24, 4], [64, 4]]) {
		const bin = tmpDir("capacity-nproc-");
		fs.writeFileSync(path.join(bin, "nproc"), `#!/bin/sh\necho ${threads}\n`, { mode: 0o755 });
		const r = run({ psi: 5 }, { HEAVY_SLOTS: "", PATH: `${bin}:${process.env.PATH}` });
		assert.match(r.out, new RegExp(`^heavy 0/${slots} busy`), `${threads} threads`);
	}
});

const job = (at: string, waited: number) => `2026-12-19 ${at} slot=1 others=0 waited=${waited}s ran=20s exit=0 cwd=/r cmd=x`;

test("capacity.sh says go with one line naming every signal while the machine has headroom", () => {
	const r = run({ psi: 12, memKb: 36700160, held: [1], log: [job("11:50:00", 0), job("11:55:00", 4)], slice: 22 * 1073741824 });
	assert.equal(r.out, "heavy 1/2 busy, 0 waiting, recent wait 0s · cpu psi some avg60 12% · mem avail 35G · agents.slice 22G · usage window unknown · verdict: go");
	assert.equal(r.code, 0);
	assert.equal(r.err, "");
});

test("capacity.sh holds while heavy jobs wait in line, naming the reason", () => {
	const r = run({ psi: 5, memKb: 36700160, held: [1, 2], queue: { held: 1, waiting: 2 } });
	assert.equal(r.out, "heavy 2/2 busy, 3 waiting · cpu psi some avg60 5% · mem avail 35G · usage window unknown · verdict: hold (heavy line)");
	assert.equal(r.code, 1);
});

test("capacity.sh holds on long recent heavy waits, CPU pressure and low memory; old log lines do not count", () => {
	const waits = [job("11:40:00", 120), job("11:45:00", 90), job("11:50:00", 80), job("10:00:00", 0), job("11:55:00", 0)];
	const r = run({ psi: 72, memKb: 5 * 1048576, log: waits });
	assert.equal(r.out, "heavy 0/2 busy, 0 waiting, recent wait 80s · cpu psi some avg60 72% · mem avail 5G · usage window unknown · verdict: hold (heavy waits 80s, cpu psi 72%, mem 5G)");
	assert.equal(r.code, 1);
	assert.equal(run({ log: [job("09:00:00", 500)] }).out, "heavy 0/2 busy, 0 waiting · usage window unknown · verdict: go");
});

test("capacity.sh thresholds follow the environment", () => {
	const r = run({ psi: 30, memKb: 20 * 1048576, log: [job("11:59:00", 20)] }, { CAPACITY_PSI_MAX: "25", CAPACITY_MEM_MIN_GB: "24", CAPACITY_WAIT_MAX_S: "10" });
	assert.match(r.out, /verdict: hold \(heavy waits 20s, cpu psi 30%, mem 20G\)$/);
});

test("capacity.sh counts the local implementation sessions (spec<n>-owner) against CAPACITY_SESSIONS_MAX (default 10)", () => {
	const under = run({ psi: 5, agents: agentList("spec12-owner", "herr-nilsson-r", null, "spec3-owner-old", "xspec4-owner", "spec-owner") });
	assert.equal(under.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 1/10 · usage window unknown · verdict: go");
	assert.equal(under.code, 0);
	const at = run({ psi: 5, agents: agentList(...Array.from({ length: 10 }, (_, i) => `spec${i + 1}-owner`)) });
	assert.equal(at.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 10/10 · usage window unknown · verdict: hold (sessions 10/10)");
	assert.equal(at.code, 1);
	const over = run({ psi: 72, agents: agentList("spec1-owner", "spec2-owner", "spec3-owner") }, { CAPACITY_SESSIONS_MAX: "2" });
	assert.equal(over.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 72% · sessions 3/2 · usage window unknown · verdict: hold (cpu psi 72%, sessions 3/2)");
	assert.equal(over.code, 1);
	assert.equal(run({ agents: agentList() }).out, "heavy 0/2 busy, 0 waiting · sessions 0/10 · usage window unknown · verdict: go");
});

// The stall of 2026-12-21: 5/3 with 4 sessions finished (agent done or idle, spec merged or off plan) held all new work.
test("capacity.sh counts a done or idle session only while its spec PR is open or its issue is on plan", () => {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-board-"));
	try {
		const agents = JSON.stringify({ result: { agents: [
			{ name: "spec1-owner", agent_status: "working" },
			{ name: "spec2-owner", agent_status: "blocked" },
			{ name: "spec3-owner", agent_status: "done" },
			{ name: "spec4-owner", agent_status: "idle" },
			{ name: "spec5-owner", agent_status: "done" },
			{ name: "spec6-owner", agent_status: "idle" },
		] } });
		const prs = path.join(T, "prs.json");
		const decisions = path.join(T, "decisions.json");
		fs.writeFileSync(prs, JSON.stringify([{ headRefName: "spec/3-open" }, { headRefName: "fix/6-not-a-spec" }]));
		fs.writeFileSync(decisions, JSON.stringify({ version: 1, plan: [{ item: "Search after the cutover (#6) (#4, parallel with #5)" }, { item: 7 }] }));
		const env = { CAPACITY_PRS: prs, CAPACITY_DECISIONS: decisions, CAPACITY_SESSIONS_MAX: "3" };
		assert.equal(run({ psi: 5, agents }, env).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 4/3 · usage window unknown · verdict: hold (sessions 4/3)");
		const finished = JSON.stringify({ result: { agents: [
			{ name: "spec1-owner", agent_status: "working" },
			...[5, 6, 8, 9].map((n) => ({ name: `spec${n}-owner`, agent_status: n % 2 ? "done" : "idle" })),
		] } });
		assert.equal(run({ psi: 5, agents: finished }, env).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 1/3 · usage window unknown · verdict: go");
		// An unreadable PR list leaves a finished-looking session counted: it may hold an open PR.
		assert.equal(run({ psi: 5, agents: finished }, { ...env, CAPACITY_PRS: path.join(T, "missing.json") }).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 5/3 · usage window unknown · verdict: hold (sessions 5/3)");
	} finally {
		fs.rmSync(T, { recursive: true, force: true });
	}
});

test("capacity.sh reads open spec PRs from gh and the plan from the checkout's decisions file by default", () => {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-default-"));
	try {
		const repo = path.join(T, "repo");
		const bin = path.join(T, "bin");
		const agentDir = path.join(T, "agent");
		fs.mkdirSync(repo);
		fs.mkdirSync(bin);
		fs.mkdirSync(path.join(agentDir, "herr-nilsson"), { recursive: true });
		spawnSync("git", ["init", "-q", repo]);
		spawnSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:o/r.git"]);
		fs.writeFileSync(path.join(agentDir, "herr-nilsson", "o_r.decisions.json"), JSON.stringify({ version: 1, plan: [{ item: "Search (#4)" }] }));
		fs.writeFileSync(path.join(bin, "gh"), `#!/bin/bash\n[ "$*" = "pr list --state open --limit 200 --json headRefName" ] && echo '[{"headRefName":"spec/3-x"}]'\n`, { mode: 0o755 });
		const agents = JSON.stringify({ result: { agents: [3, 4, 5].map((n) => ({ name: `spec${n}-owner`, agent_status: "done" })) } });
		const r = run({ psi: 5, agents }, { PATH: `${bin}:${process.env.PATH}`, PI_CODING_AGENT_DIR: agentDir, CAPACITY_DECISIONS: "" }, [], repo);
		assert.equal(r.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 2/10 · usage window unknown · verdict: go");
	} finally {
		fs.rmSync(T, { recursive: true, force: true });
	}
});

// The user's cap of 5 lived only on tingfinn's command line and fell back to 3 on every restart.
test("capacity.sh takes the session cap from the decisions file's capacity.sessions_max; the environment overrides it; neither set, 10", () => {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-cap-"));
	try {
		const decisions = path.join(T, "decisions.json");
		fs.writeFileSync(decisions, JSON.stringify({ version: 1, capacity: { sessions_max: 7 }, plan: [] }));
		const agents = agentList("spec1-owner", "spec2-owner", "spec3-owner");
		const r = run({ psi: 5, agents }, { CAPACITY_DECISIONS: decisions });
		assert.equal(r.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 3/7 · usage window unknown · verdict: go");
		assert.equal(run({ psi: 5, agents }, { CAPACITY_DECISIONS: decisions, CAPACITY_SESSIONS_MAX: "2" }).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 3/2 · usage window unknown · verdict: hold (sessions 3/2)");
		fs.writeFileSync(decisions, JSON.stringify({ capacity: { sessions_max: 4.9 } }));
		assert.match(run({ psi: 5, agents }, { CAPACITY_DECISIONS: decisions }).out, /sessions 3\/4 · usage window unknown · verdict: go/);
		for (const body of ['{"version":1}', '{"capacity":{"sessions_max":"lots"}}', '{"capacity":{"sessions_max":0}}', '{"capacity":{"sessions_max":0.5}}', "not json"]) {
			fs.writeFileSync(decisions, body);
			assert.match(run({ psi: 5, agents }, { CAPACITY_DECISIONS: decisions }).out, /sessions 3\/10 · usage window unknown · verdict: go/, body);
		}
	} finally {
		fs.rmSync(T, { recursive: true, force: true });
	}
});

test("capacity.sh --ticket shows the sessions but skips their ceiling; other holds still count", () => {
	const full = agentList("spec1-owner", "spec2-owner", "spec3-owner", "spec4-owner");
	const r = run({ psi: 5, agents: full }, { CAPACITY_SESSIONS_MAX: "3" }, ["--ticket"]);
	assert.equal(r.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · sessions 4/3 · usage window unknown · verdict: go");
	assert.equal(r.code, 0);
	assert.equal(run({ psi: 72, agents: full }, { CAPACITY_SESSIONS_MAX: "3" }, ["--ticket"]).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 72% · sessions 4/3 · usage window unknown · verdict: hold (cpu psi 72%)");
});

test("capacity.sh leaves out sessions when the agent list is unreadable", () => {
	for (const agents of [undefined, "not json", '{"result":{}}']) {
		const r = run({ psi: 5, agents });
		assert.equal(r.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window unknown · verdict: go", `agents ${agents}`);
		assert.equal(r.err, "");
	}
});

test("capacity.sh leaves out what it cannot read, the usage window but as unknown, and never fails", () => {
	const r = spawnSync("bash", [SCRIPT], { env: { ...process.env, CAPACITY_PROC: "/nonexistent", CAPACITY_HEAVY_DIR: "/nonexistent", CAPACITY_CGROUP: "/nonexistent", CAPACITY_AGENTS: "/nonexistent", CAPACITY_USAGE: "/nonexistent" }, encoding: "utf8" });
	assert.equal(r.stdout.trim(), "usage window unknown · verdict: go");
	assert.equal(r.status, 0);
	assert.equal(r.stderr, "");
	assert.ok(fs.statSync(SCRIPT).mode & 0o100, "capacity.sh is executable");
});

test("capacity.sh holds on a pause line in herr-nilsson's standing orders, --ticket included; no pause line goes", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orders-"));
	const orders = path.join(dir, "o.orders.md");
	const env = { CAPACITY_ORDERS: orders };
	fs.writeFileSync(orders, "- rule: no force pushes\n- pause: the user asked to stop for the night\n");
	const held = run({ psi: 5 }, env);
	assert.equal(held.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window unknown · verdict: hold (paused)");
	assert.equal(held.code, 1);
	assert.equal(run({ psi: 5 }, env, ["--ticket"]).code, 1);
	fs.writeFileSync(orders, "- rule: no force pushes\n- note: pause is mentioned, not ordered\n");
	assert.equal(run({ psi: 5 }, env).code, 0);
	assert.equal(run({ psi: 5 }, env, ["--ticket"]).code, 0);
	fs.rmSync(dir, { recursive: true });
});

test("capacity.sh holds, --ticket included, once the 5-hour usage window is used up, or down to a reserve that is set; a missing, unreadable or stale file shows as unknown", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
	const usage = path.join(dir, "usage-window.json");
	const env = { CAPACITY_USAGE: usage };
	const write = (pct: number, resets: number) => fs.writeFileSync(usage, JSON.stringify({ used_percentage: pct, resets_at: resets }));
	write(40, NOW + 3600);
	assert.equal(run({ psi: 5 }, env).out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window 40% · verdict: go");
	write(99, NOW + 3600);
	assert.equal(run({ psi: 5 }, env).code, 0, "no reserve by default");
	assert.equal(run({ psi: 5 }, env, ["--ticket"]).code, 0);
	write(100, NOW + 3600);
	const full = run({ psi: 5 }, env);
	assert.equal(full.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window 100% · verdict: hold (usage window 100%, reserve 0%)");
	assert.equal(full.code, 1);
	assert.equal(run({ psi: 5 }, env, ["--ticket"]).code, 1);
	write(75, NOW + 3600);
	const reserve = { ...env, CAPACITY_RESERVE_PCT: "30" };
	const held = run({ psi: 5 }, reserve);
	assert.equal(held.out, "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window 75% · verdict: hold (usage window 75%, reserve 30%)");
	assert.equal(held.code, 1);
	assert.equal(run({ psi: 5 }, reserve, ["--ticket"]).code, 1);
	assert.equal(run({ psi: 5 }, { ...env, CAPACITY_RESERVE_PCT: "20" }).code, 0);
	write(99, NOW - 60); // the window has reset since the file was written
	const unknown = "heavy 0/2 busy, 0 waiting · cpu psi some avg60 5% · usage window unknown · verdict: go";
	assert.equal(run({ psi: 5 }, env).out, unknown);
	fs.writeFileSync(usage, "not json");
	assert.equal(run({ psi: 5 }, env).out, unknown);
	fs.rmSync(usage);
	assert.equal(run({ psi: 5 }, env).out, unknown);
	assert.equal(run({ psi: 5 }, env).code, 0);
	fs.rmSync(dir, { recursive: true });
});

// A user namespace gives the script its own /run, so the machine's real /run/heavy never matters.
const noUserns = spawnSync("unshare", ["-rm", "true"]).status !== 0;
test("capacity.sh reads heavy's slots in /run/heavy when it exists, else in the per-user runtime dir", { skip: noUserns && "no user namespaces" }, () => {
	const script = `set -e
mount -t tmpfs t /run
mkdir -p /run/u/heavy && touch /run/u/heavy/slot.1 && exec 8</run/u/heavy/slot.1 && flock 8
bash "$1" || true
mkdir /run/heavy && touch /run/heavy/slot.1 /run/heavy/slot.2 && exec 9</run/heavy/slot.1 7</run/heavy/slot.2 && flock 9 && flock 7
bash "$1" || true`;
	const { CAPACITY_HEAVY_DIR: _, ...env } = process.env;
	const res = spawnSync("unshare", ["-rm", "bash", "-c", script, "_", SCRIPT], { encoding: "utf8", env: { ...env, XDG_RUNTIME_DIR: "/run/u", HEAVY_SLOTS: "2", CAPACITY_AGENTS: "/nonexistent" } });
	assert.equal(res.status, 0, res.stderr);
	assert.deepEqual(res.stdout.match(/heavy \d\/2 busy/g), ["heavy 1/2 busy", "heavy 2/2 busy"]);
});

// The old line-by-line read of /proc/locks missed a held slot in a third or more of the runs under this churn.
// The page-at-a-time read rarely misses, but a slot whose entry sits at a page boundary can be missed often, so a second try takes fresh locks.
test("capacity.sh sees held slots while other locks come and go", { skip: (!fs.existsSync("/proc/locks") || spawnSync("python3", ["--version"]).status !== 0) && "needs /proc/locks and python3" }, () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "churn-"));
	for (const f of ["slot.1", "slot.2", "other"]) fs.writeFileSync(path.join(dir, f), "");
	const script = `cd "$1"
exec 8<slot.1 9<slot.2 && flock 8 && flock 9
python3 -I -c 'import fcntl
f = open("other")
print("up", flush=True)
while True: fcntl.flock(f, 2); fcntl.flock(f, 8)' 8<&- 9<&- >up & trap "kill $!" EXIT
until [ -s up ]; do sleep 0.05; done
for i in $(seq 40); do bash "$2" 8<&- 9<&-; done; true`;
	try {
		const env = { ...process.env, CAPACITY_HEAVY_DIR: dir, CAPACITY_HEAVY_LOG: "/nonexistent", CAPACITY_AGENTS: "/nonexistent", CAPACITY_ORDERS: "/nonexistent", CAPACITY_USAGE: "/nonexistent", HEAVY_SLOTS: "2" };
		const attempt = () => {
			fs.rmSync(path.join(dir, "up"), { force: true });
			const res = spawnSync("bash", ["-c", script, "_", dir, SCRIPT], { encoding: "utf8", env, timeout: 60_000 });
			assert.equal(res.status, 0, res.stderr);
			return res.stdout.match(/heavy 2\/2 busy/g)?.length ?? 0;
		};
		let right = attempt();
		if (right < 35) right = attempt();
		assert.ok(right >= 35, `${right} of 40 runs saw both slots held`);
	} finally {
		fs.rmSync(dir, { recursive: true });
	}
});

test("capacity.sh leaves out a heavy dir it cannot enter", { skip: process.getuid?.() === 0 && "root enters any directory" }, () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heavy-"));
	fs.writeFileSync(path.join(dir, "slot.1"), "");
	fs.chmodSync(dir, 0);
	try {
		const { out } = run({}, { CAPACITY_HEAVY_DIR: dir });
		assert.doesNotMatch(out, /heavy/);
	} finally {
		fs.chmodSync(dir, 0o700);
		fs.rmSync(dir, { recursive: true });
	}
});
