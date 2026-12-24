/**
 * Cancelling and losing a heavy job on the other machine (spec #684).
 *   node --experimental-strip-types --test test/heavy-away-stop.test.ts
 *
 * Where this machine makes systemd user scopes, the stub `heavy` puts the job in one of the test's own, and the child
 * that left both the process group and the tree (`setsid`, then its parent gone) proves the scope is what was stopped.
 * The tests "without a scope" run everywhere and have a setsid child still in the tree.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { alive, fakeServe, git, machines, SCOPES, type Sent, succeeded, write } from "./away-fake.ts";
import { snapshot } from "../scripts/away-code.ts";

/** A job that ignores TERM, with a child in a session of its own; `orphan`: one whose parent has ended too. */
const job = (orphan: boolean) => `process.on("SIGTERM", () => {});
const child = cp.spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
const pids = [process.pid, child.pid];
if (${orphan}) pids.push(Number(cp.execSync("setsid sleep 300 >/dev/null 2>&1 & echo $!", { shell: "/bin/bash" })));
fs.writeFileSync(base + "/pids.new", pids.join(" "));
fs.renameSync(base + "/pids.new", base + "/pids");
process.stdout.write("up\\n");
setInterval(() => {}, 1000);`;

async function running(t: TestContext, scope: boolean) {
	const m = machines(t, { unit: 300 });
	if (scope) write(join(m.there, "scope"), "");
	m.job(job(scope));
	const sent = m.send();
	await sent.until(() => sent.stdout.includes("up\n"));
	const pids = m.read(join(m.base, "pids")).split(" ").map(Number);
	t.after(() => {
		for (const pid of pids)
			try {
				if (alive(pid)) process.kill(pid, "SIGKILL");
			} catch {}
	});
	assert.ok(pids.every(alive));
	return { m, sent, pids };
}

const gone = async (sent: Sent, pids: number[]) => {
	await sent.until(() => !pids.some(alive));
};

const WAYS: Record<string, (sent: Sent) => void> = {
	TERM: (sent) => void sent.child.kill("SIGTERM"),
	INT: (sent) => void sent.child.kill("SIGINT"),
	"a closed descriptor 4": (sent) => sent.hangUp(),
	"send killed": (sent) => void sent.child.kill("SIGKILL"),
};

for (const scope of [true, false])
	for (const [name, stop] of Object.entries(WAYS))
		test(`${name} stops the job there with its children, ${scope ? "in its scope" : "without a scope"}`, { skip: scope && !SCOPES }, async (t) => {
			const { sent, pids } = await running(t, scope);
			stop(sent);
			const ended = await sent.ended;
			if (name === "send killed") await gone(sent, pids);
			// Else it has confirmed before it exits.
			else assert.deepEqual(pids.filter(alive), [], `exited ${ended} before the job was gone`);
			assert.ok(!sent.messages.some((x) => x.startsWith("done") || x.startsWith("lost")), sent.messages.join());
		});

test("without a beat the job there is stopped, and here the connection is lost, not a failed check", { skip: !SCOPES }, async (t) => {
	const { m, sent, pids } = await running(t, true);
	sent.child.kill("SIGSTOP");
	await gone(sent, pids);
	sent.child.kill("SIGCONT");
	assert.equal(await sent.ended, 0);
	assert.deepEqual(sent.messages.filter((x) => !x.startsWith("started")), ["ready", "lost there"]);
	const record = JSON.parse(m.read(join(m.here, "state", "heavy", "runs.jsonl")));
	assert.deepEqual([record.exit, record.machine, record.cwd], [null, "there", m.checkout]);
});

test("a silent or a broken connection while the job runs is lost, and never `done`", async (t) => {
	for (const signal of ["SIGSTOP", "SIGKILL"] as const) {
		const { m, sent, pids } = await running(t, false);
		const serve = Number(m.read(join(m.base, "serve.pids")).trim().split("\n").at(-1));
		process.kill(serve, signal);
		await sent.until("lost");
		assert.equal(await sent.ended, 0);
		assert.deepEqual(sent.messages.filter((x) => !x.startsWith("started")), ["ready", "lost there"]);
		for (const pid of [...pids, serve])
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
	}
});

const snapshots = (tmp: string) => readdirSync(tmp).filter((name) => name.startsWith("heavy-away-"));

/** The next job: says where it runs, and which of the earlier job's processes it still finds. */
const next = (pids: number[]) => `const runs = (pid) => { try { return !/\\) [ZX]/.test(fs.readFileSync("/proc/" + pid + "/stat", "utf8")); } catch { return false; } };
console.log("in " + process.cwd() + " beside " + JSON.stringify([${pids}].filter(runs)));`;

for (const scope of [true, false])
	test(`what a killed serve left running is ended before its worktree is used again, ${scope ? "in its scope" : "without a scope"}`, { skip: scope && !SCOPES, timeout: 60_000 }, async (t) => {
		const { m, sent, pids } = await running(t, scope);
		process.kill(Number(m.read(join(m.base, "serve.pids")).trim().split("\n").at(-1)), "SIGKILL");
		await sent.until("lost");
		assert.ok(pids.every(alive), "the job lives on");
		m.job(next(pids));
		const second = await m.run();
		assert.equal(second.code, 0, second.stderr);
		assert.ok(second.stdout.endsWith(`in ${m.checkout} beside []\n`), second.stdout);
		assert.ok(existsSync(join(m.cache, "1", "job.js")) && !existsSync(join(m.cache, "2")), "in the same worktree");
	});

test("a worktree whose scope still runs is passed over and not deleted", { timeout: 60_000 }, async (t) => {
	const m = machines(t, { unit: 20 });
	succeeded(await m.run());
	// What a `serve` that could not end its job leaves: the scope's name, and here a systemd that says it runs.
	write(join(m.cache, "1.now"), "heavy-away-test-stuck.scope\n");
	write(join(m.there, "bin", "systemctl"), "#!/bin/sh\n[ \"$2\" != show ] || echo active\n", 0o755);
	const old = new Date(Date.now() - 8 * 86_400_000);
	utimesSync(join(m.cache, "1.lock"), old, old);
	m.job(`console.log("in " + process.cwd());`);
	const second = await m.run();
	succeeded(second);
	assert.ok(existsSync(join(m.cache, "1", "job.js")), "not deleted");
	assert.ok(existsSync(join(m.cache, "2", "job.js")), "the job ran in another");
});

test("a scope named before a reboot is not the job's: it may be another's now", { timeout: 60_000 }, async (t) => {
	const m = machines(t, { unit: 20 });
	succeeded(await m.run());
	write(join(m.cache, "1.now"), "heavy-away-test-other.scope\n");
	write(join(m.cache, "1.pid"), "another-boot 1 1");
	write(join(m.there, "bin", "systemctl"), `#!/bin/sh\n[ "$2" != kill ] || touch '${m.base}/killed'\n[ "$2" != show ] || echo active\n`, 0o755);
	succeeded(await m.run());
	assert.ok(!existsSync(join(m.base, "killed")), "killed another's scope");
	assert.ok(!existsSync(join(m.cache, "2")), "in the same worktree");
});

test("a process that got the old job's pid later is not ended", { timeout: 60_000 }, async (t) => {
	const m = machines(t, { unit: 20 });
	succeeded(await m.run());
	const other = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
	t.after(() => other.kill("SIGKILL"));
	let ended = false;
	other.on("exit", () => (ended = true));
	write(join(m.cache, "1.pid"), `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()} ${other.pid} 1`);
	succeeded(await m.run());
	assert.ok(!ended, "ended another's process");
	assert.ok(!existsSync(join(m.cache, "2")), "in the same worktree");
});

const EARLY: Record<string, (sent: Sent) => void> = {
	...Object.fromEntries((["SIGTERM", "SIGINT", "SIGHUP"] as const).map((signal) => [signal, (sent: Sent) => void sent.child.kill(signal)])),
	"a closed descriptor 4": (sent) => sent.hangUp(),
};

for (const [name, stop] of Object.entries(EARLY))
	test(`${name} during the first snapshot leaves no snapshot folder behind`, { timeout: 60_000 }, async (t) => {
		const m = machines(t);
		const tmp = join(m.base, "tmp");
		mkdirSync(tmp);
		// A slow clean filter keeps `git add` writing into the snapshot folder.
		git(m.checkout, "config", "filter.slow.clean", `touch '${m.base}/filtering'; sleep 2; cat`);
		write(join(m.checkout, ".git", "info", "attributes"), "* filter=slow\n");
		write(join(m.checkout, "uncommitted.txt"), "uncommitted");
		const sent = m.send("npm run test", { env: { TMPDIR: tmp } });
		await sent.until(() => existsSync(join(m.base, "filtering")));
		assert.ok(snapshots(tmp).length, "a snapshot is being made");
		stop(sent);
		await sent.ended;
		assert.deepEqual(snapshots(tmp), []);
		await new Promise((resolve) => setTimeout(resolve, 2500));
		assert.deepEqual(snapshots(tmp), [], "git wrote it anew");
	});

test("a stop removes the snapshot folder though something still writes into it", { timeout: 60_000 }, async (t) => {
	const m = machines(t);
	const tmp = join(m.base, "tmp");
	mkdirSync(tmp);
	// The filter outlives the killed git and writes as git does, a temp file renamed, as a git killed late may.
	write(join(m.base, "writer.cjs"), `const fs = require("fs"); const end = Date.now() + 1000; fs.writeFileSync(process.argv[2], "");
for (let i = 0; Date.now() < end; i++) try {
	const dir = process.env.GIT_OBJECT_DIRECTORY + "/" + (i % 256);
	fs.mkdirSync(dir, { recursive: false });
	fs.writeFileSync(dir + "/tmp", "");
	fs.renameSync(dir + "/tmp", dir + "/late");
} catch {}`);
	git(m.checkout, "config", "filter.late.clean", `node '${m.base}/writer.cjs' '${m.base}/filtering'; cat`);
	write(join(m.checkout, ".git", "info", "attributes"), "uncommitted.txt filter=late\n");
	write(join(m.checkout, "uncommitted.txt"), "uncommitted");
	const sent = m.send("npm run test", { env: { TMPDIR: tmp } });
	await sent.until(() => existsSync(join(m.base, "filtering")));
	sent.child.kill("SIGINT");
	assert.equal(await sent.ended, 130);
	assert.deepEqual(snapshots(tmp), []);
});

test("a snapshot folder that cannot be removed is named once, after 5 seconds", { timeout: 60_000 }, async (t) => {
	const m = machines(t);
	const said = t.mock.method(console, "error", () => {});
	const copy = await snapshot(m.checkout);
	const folder = dirname(copy.env.GIT_OBJECT_DIRECTORY!);
	chmodSync(folder, 0o500);
	t.after(() => {
		chmodSync(folder, 0o700);
		rmSync(folder, { recursive: true });
	});
	const start = Date.now();
	copy.dispose();
	const took = Date.now() - start;
	assert.ok(took >= 5000 && took < 15_000, `${took} ms`);
	copy.dispose();
	assert.deepEqual(said.mock.calls.map((c) => String(c.arguments[0]).includes(folder)), [true]);
});

test("stopping a moved job exits as soon as it is confirmed gone, not after the 10 s it would wait", { timeout: 60_000 }, async (t) => {
	const m = machines(t, { unit: 1000 });
	m.job(`process.stdout.write("up\\n"); setInterval(() => {}, 1000);`);
	const sent = m.send();
	await sent.until(() => sent.stdout.includes("up\n"));
	const from = Date.now();
	sent.child.kill("SIGTERM");
	assert.equal(await sent.ended, 143);
	assert.ok(Date.now() - from < 8000, `${Date.now() - from} ms`);
});

for (const stream of ["stdout", "stderr"] as const)
	test(`a reader of ${stream} that goes away, as head does, stops the job there`, { timeout: 60_000 }, async (t) => {
		const m = machines(t);
		m.job(`fs.writeFileSync(base + "/pids", String(process.pid)); setInterval(() => process.${stream}.write("line\\n"), 20);`);
		const sent = m.send();
		await sent.until(() => sent[stream].includes("line"));
		sent.child[stream]!.destroy();
		assert.equal(await sent.ended, 141);
		assert.ok(!alive(Number(m.read(join(m.base, "pids")))));
	});

test("a job that cannot be stopped there is not said to be: send exits after its wait", { skip: !SCOPES, timeout: 60_000 }, async (t) => {
	const { m, sent, pids } = await running(t, true);
	write(join(m.there, "bin", "systemctl"), "#!/bin/sh\n[ \"$2\" != show ] || echo active\n", 0o755);
	const from = Date.now();
	sent.child.kill("SIGTERM");
	assert.equal(await sent.ended, 143);
	assert.ok(Date.now() - from >= 2900, `it waits for the confirmation: ${Date.now() - from} ms`);
	assert.ok(existsSync(join(m.cache, "1.now")), "the marks stay for the next job there");
	await gone(sent, pids.slice(0, 2));
});

test("a stop that crosses `started` still waits for the confirmation", { timeout: 60_000 }, async (t) => {
	const m = machines(t);
	// The job starts as the stop arrives: `started` comes first, the confirmation half a second later.
	fakeServe(m, {
		run: `fs.writeFileSync(base + "/asked", "");`,
		cancel: `wire.send({ t: "started" }); setTimeout(() => { fs.writeFileSync(base + "/stopped", ""); wire.send({ t: "stopped" }); }, 500);`,
	});
	const sent = m.send();
	await sent.until(() => existsSync(join(m.base, "asked")));
	sent.child.kill("SIGTERM");
	assert.equal(await sent.ended, 143);
	assert.ok(existsSync(join(m.base, "stopped")), "exited before the job was gone");
});
