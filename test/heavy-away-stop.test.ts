/**
 * Cancelling and losing a heavy job on the other machine (spec #684).
 *   node --experimental-strip-types --test test/heavy-away-stop.test.ts
 *
 * Where this machine makes systemd user scopes, the stub `heavy` puts the job in one of the test's own, and the child
 * that left both the process group and the tree (`setsid`, then its parent gone) proves the scope is what was stopped.
 * The tests "without a scope" run everywhere and have a setsid child still in the tree.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { alive, machines, SCOPES, type Sent, write } from "./away-fake.ts";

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
