// The cap on a bash command (#760), through the bash tool a session calls, with real processes. Every scope made here is
// the test's own; small caps; a fixed number of short sleeps, never a fork loop.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stopCoverage, takeCoverage } from "node:v8";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession, createBashTool } from "@earendil-works/pi-coding-agent";
import { tmpDir } from "./sandbox.ts";
import { capSettings, cappedBashOperations } from "../extensions/command-cap.ts";

const MB = 1024 * 1024;
// The sandbox drops where the user's systemd listens.
process.env.XDG_RUNTIME_DIR = `/run/user/${process.getuid!()}`;
process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${process.env.XDG_RUNTIME_DIR}/bus`;
const SCOPES = spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"]).status === 0;
const scoped = { skip: SCOPES ? false : "no user systemd here: no scope can be made", timeout: 60_000 };
const MODULE = fileURLToPath(new URL("../extensions/command-cap.ts", import.meta.url));

// The tests may run below a heavy job's slice, where commands make no scope.
Object.assign(capSettings, { tasks: 20, memory: 64 * MB, swap: 0, self: "/user.slice/pibbi-test.scope" });

const SUBAGENTS = fileURLToPath(new URL("../extensions/subagents.ts", import.meta.url));
const dir = tmpDir("command-cap");
// A session with the subagents extension leaves jiti's cache and pi-subagents' run folder in the temp directory.
process.env.TMPDIR = dir;
const unique = () => `${process.pid}x${Math.random().toString(36).slice(2, 8)}`;

/** A real session. Without extensions it is what an isolated subagent gets. */
async function newSession(settings: Record<string, unknown> = {}, extensions: string[] = []) {
	const settingsManager = SettingsManager.inMemory(settings);
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noExtensions: true,
		additionalExtensionPaths: extensions,
		noSkills: true,
		noContextFiles: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
	await session.bindExtensions(extensions.length ? { mode: "print" } : { uiContext: {} as never, mode: "print" });
	return session;
}

async function bashTool(settings: Record<string, unknown> = {}) {
	const session = await newSession(settings);
	return session.agent.state.tools.find((tool) => tool.name === "bash")!;
}

/** A session with a model of the test's own: each request's messages land in `requests`. */
async function talkingSession(extensions?: string[]) {
	const session = await newSession({}, extensions);
	const faux = fauxProvider({ provider: `faux${unique()}` });
	session.modelRuntime.registerNativeProvider(faux.provider);
	await session.setModel(faux.getModel());
	const requests: any[][] = [];
	const answer = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => {
		requests.push([...context.messages]);
		return reply;
	};
	faux.setResponses(Array.from({ length: 10 }, () => answer(fauxAssistantMessage("noted"))));
	const bash = session.agent.state.tools.find((tool) => tool.name === "bash")!;
	/** The messages the session got about stopped commands. */
	const wakes = () => session.messages.filter((m: any) => m.role === "custom" && m.customType === "command-cap").map((m: any) => String(m.content));
	return { session, faux, requests, answer, bash, wakes };
}

/** Output of a call and whether it was an error. */
async function run(command: string, options: { timeout?: number; signal?: AbortSignal; tool?: Awaited<ReturnType<typeof bashTool>> } = {}) {
	const tool = options.tool ?? (await bashTool());
	try {
		const result: any = await tool.execute("call", { command, timeout: options.timeout, reasoning: "test" } as never, options.signal);
		return { text: result.content[0].text as string, error: !!result.isError };
	} catch (error) {
		return { text: (error as Error).message, error: true };
	}
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const pidsIn = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : []);
async function until(done: () => boolean, ms = 10_000) {
	for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(50);
	return done();
}
const allDead = (pids: number[]) => until(() => !pids.some(alive));
const unitOf = (text: string) => text.match(/pibbi-cmd-[a-z0-9]+\.scope/)![0];
const systemctl = (...args: string[]) => execFileSync("systemctl", ["--user", ...args], { encoding: "utf8" });

/** 40 detached sleeps, their pids in `file`: twice the test's process cap. */
const forty = (file: string) => `for i in $(seq 40); do setsid sleep 30 >/dev/null 2>&1 & echo $! >>${file}; done; sleep 30`;

test("a command over the process cap is stopped with everything it started, and the session runs the next", scoped, async () => {
	const pids = join(dir, unique());
	const tool = await bashTool();
	const [stopped, other] = await Promise.all([
		run(`cat /proc/self/cgroup; echo before; ${forty(pids)}; echo after`, { tool }),
		run("cat /proc/self/cgroup; sleep 2; echo other done", { tool }),
	]);
	assert.ok(stopped.error);
	assert.match(stopped.text, /^before$/m);
	assert.doesNotMatch(stopped.text, /^after$/m);
	assert.match(stopped.text, /Stopped: the command reached its limit of 20 processes and threads\. All its processes were killed\./);
	assert.ok(pidsIn(pids).length > 0);
	assert.ok(await allDead(pidsIn(pids)), "a detached process is left");
	assert.equal(other.error, false);
	assert.match(other.text, /other done/);
	assert.notEqual(unitOf(other.text), unitOf(stopped.text));
	assert.match((await run("echo next", { tool })).text, /^next$/m);
});

test("a command over the memory cap is stopped with everything it started, and no failed unit stays", scoped, async () => {
	const pids = join(dir, unique());
	const stopped = await run(`cat /proc/self/cgroup; echo before; setsid sleep 30 >/dev/null 2>&1 & echo $! >${pids}; head -c 200m /dev/zero | tail; echo after`);
	assert.ok(stopped.error);
	assert.match(stopped.text, /^before$/m);
	assert.doesNotMatch(stopped.text, /^after$/m);
	assert.match(stopped.text, /Stopped: the command reached its limit of 64 MB of memory\. All its processes were killed\./);
	assert.ok(await allDead(pidsIn(pids)));
	assert.match(systemctl("show", unitOf(stopped.text), "-pActiveState"), /=inactive/);
});

test("what runs in the background is stopped at the cap after its call returned", scoped, async () => {
	const pids = join(dir, unique());
	const many = await run(`{ sleep 1; ${forty(pids)}; } >/dev/null 2>&1 &`);
	const big = await run("cat /proc/self/cgroup; { sleep 1; head -c 200m /dev/zero | tail; sleep 30; } >/dev/null 2>&1 &");
	assert.equal(many.error || big.error, false);
	assert.ok(await until(() => pidsIn(pids).length > 0));
	assert.ok(await allDead(pidsIn(pids)));
	const state = () => systemctl("show", unitOf(big.text), "-pActiveState", "-pResult");
	assert.ok(await until(() => state().includes("ActiveState=inactive")), `a failed unit stays: ${state()}`);
});

const PROCESS_STOP = "Stopped: the command reached its limit of 20 processes and threads. All its processes were killed.";
const MEMORY_STOP = "Stopped: the command reached its limit of 64 MB of memory. All its processes were killed.";
const count = (text: string, part: string) => text.split(part).length - 1;

test("a background command stopped at a cap wakes its idle session with one message", scoped, async () => {
	for (const [work, stop] of [
		[(file: string) => forty(file), PROCESS_STOP],
		[(file: string) => `setsid sleep 30 >/dev/null 2>&1 & echo $! >${file}; head -c 200m /dev/zero | tail; sleep 30`, MEMORY_STOP],
	] as const) {
		const { session, bash, wakes, requests } = await talkingSession();
		const pids = join(dir, unique());
		const command = `{ sleep 1; ${work(pids)}; } >/dev/null 2>&1 &`;
		assert.doesNotMatch((await run(command, { tool: bash })).text, /Stopped:/);
		assert.ok(await until(() => requests.length === 1), "no turn was started");
		await session.waitForIdle();
		assert.ok(await allDead(pidsIn(pids)), "a process is left");
		await sleep(500);
		assert.equal(requests.length, 1);
		assert.equal(wakes().length, 1);
		assert.ok(wakes()[0].includes(command), wakes()[0]);
		assert.ok(wakes()[0].includes(stop), wakes()[0]);
		assert.ok(JSON.stringify(requests[0]).includes(stop), "the turn did not see it");
	}
});

test("the message comes too when the kernel tells that the scope is empty before it tells of the memory", scoped, async (t) => {
	// kernfs hands out its notices last-in-first-out, so a late worker tells the later one first.
	const real = fs.watch;
	let held: (() => void)[] = [];
	let watched = false;
	t.mock.method(fs, "watch", ((path: string, listener: (type: string, name: string) => void) => {
		const file = basename(path);
		watched ||= file === "memory.events";
		let closed = false;
		const watcher = real(path, (type, name) => {
			if (file === "memory.events") return void held.push(() => closed || listener(type, String(name)));
			listener(type, String(name));
			if (file !== "cgroup.events") return;
			for (const later of held.splice(0)) later();
		});
		const close = watcher.close.bind(watcher);
		watcher.close = () => {
			closed = true;
			close();
		};
		return watcher;
	}) as typeof fs.watch);
	syncBuiltinESMExports();
	let unit = "";
	try {
		const { session, bash, wakes, requests } = await talkingSession();
		const command = "cat /proc/self/cgroup; { sleep 1; head -c 200m /dev/zero | tail; sleep 30; } >/dev/null 2>&1 &";
		unit = unitOf((await run(command, { tool: bash })).text);
		assert.ok(await until(() => requests.length === 1), "no turn was started");
		await session.waitForIdle();
		await sleep(500);
		assert.ok(watched, "the notices did not go through the wrapper");
		assert.equal(wakes().length, 1);
		assert.ok(wakes()[0].includes(MEMORY_STOP), wakes()[0]);
		assert.match(systemctl("show", unit, "-pActiveState", "-pResult"), /^ActiveState=inactive$/m);
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
		if (unit) spawnSync("systemctl", ["--user", "reset-failed", unit]);
	}
});

test("a memory stop is told when no notice comes from the kernel, for a call and for the background", scoped, async (t) => {
	// As when the kernel removes the scope before it counts it empty: the watches are armed and stay silent.
	const real = fs.watch;
	const silenced = t.mock.method(fs, "watch", ((path: string) => real(path, () => {})) as typeof fs.watch);
	syncBuiltinESMExports();
	const units: string[] = [];
	try {
		const { session, bash, wakes, requests } = await talkingSession();
		const filler = "head -c 200m /dev/zero | tail";
		const now = await run(`cat /proc/self/cgroup; ${filler}`, { tool: bash });
		units.push(unitOf(now.text));
		const later = await run(`cat /proc/self/cgroup; { sleep 1; ${filler}; sleep 30; } >/dev/null 2>&1 &`, { tool: bash });
		units.push(unitOf(later.text));
		await until(() => requests.length === 1);
		await session.waitForIdle();
		// Longer than the interval the scope is looked at on: a second message would have come.
		await sleep(700);
		assert.ok(silenced.mock.callCount() > 0, "the watches did not go through the wrapper");
		assert.deepEqual(
			{ call: now.text.includes(MEMORY_STOP), messages: wakes().map((wake) => wake.includes(MEMORY_STOP)) },
			{ call: true, messages: [true] },
		);
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
		if (units.length) spawnSync("systemctl", ["--user", "reset-failed", ...units]);
	}
});

test("the message reaches a working session without cutting off its turn", scoped, async () => {
	const { session, faux, requests, answer, wakes } = await talkingSession();
	const call = (command: string) => fauxAssistantMessage(fauxToolCall("bash", { command, reasoning: "test" }), { stopReason: "toolUse" });
	faux.setResponses([
		answer(call(`{ sleep 1; ${forty(join(dir, unique()))}; } >/dev/null 2>&1 &`)),
		answer(call("sleep 4; echo worked on")),
		answer(fauxAssistantMessage("done")),
	]);
	await session.prompt("go");
	await session.waitForIdle();
	assert.equal(requests.length, 3);
	const seen = requests[2].map((message) => JSON.stringify(message));
	const worked = seen.findIndex((text) => text.includes('"toolResult"') && text.includes("worked on"));
	const stop = seen.findIndex((text) => text.includes(PROCESS_STOP));
	assert.ok(worked >= 0 && stop > worked, `${worked} ${stop}`);
	assert.equal(wakes().length, 1);
});

test("a command that ends by itself, is stopped by its session or says so in its result sends no message", scoped, async () => {
	const { bash: tool, wakes, requests } = await talkingSession();
	await run("{ sleep 0.5; echo over; } >/dev/null 2>&1 &", { tool });
	const started = await run("sleep 30 >/dev/null 2>&1 & echo $!", { tool });
	await run(`kill ${Number(started.text)}`, { tool });
	await run("sleep 30", { tool, timeout: 1 });
	const abort = new AbortController();
	const running = run("sleep 30", { tool, signal: abort.signal });
	await sleep(500);
	abort.abort();
	await running;
	const told = await run(forty(join(dir, unique())), { tool });
	assert.equal(count(told.text, PROCESS_STOP), 1);
	await sleep(1500);
	assert.deepEqual(wakes(), []);
	assert.equal(requests.length, 0);
});

test("a command that reaches its cap as its call returns is told exactly once", scoped, async () => {
	for (let round = 0; round < 5; round++) {
		const { session, bash, wakes } = await talkingSession();
		const pids = join(dir, unique());
		const result = await run(`${forty(pids).replace(/; sleep 30$/, "")} >/dev/null 2>&1`, { tool: bash });
		await sleep(700);
		await session.waitForIdle();
		assert.equal(count(result.text, PROCESS_STOP) + wakes().length, 1, `${result.text} ${wakes()}`);
		assert.ok(await allDead(pidsIn(pids)));
	}
});

// command-cap.ts and send-when-idle.ts both learn that a session ended from its `dispose`, and Pi loads them in either
// order, again on a reload. A query makes a module instance of its own, as a reload does.
for (const order of [
	["command-cap", "send-when-idle"],
	["send-when-idle", "command-cap"],
]) {
	test(`a session that has ended gets no message, a reloaded one still does (${order.join(", then ")})`, scoped, async () => {
		for (const name of order) await import(`../extensions/${name}.ts?${order.join()}`);
		const ended = await talkingSession();
		const reloaded = await talkingSession();
		const pids = [join(dir, unique()), join(dir, unique())];
		for (const [index, { bash }] of [ended, reloaded].entries()) await run(`{ sleep 1; ${forty(pids[index])}; } >/dev/null 2>&1 &`, { tool: bash });
		ended.session.dispose();
		await reloaded.session.reload();
		assert.ok(await until(() => reloaded.requests.length === 1), "the reloaded session got none");
		await reloaded.session.waitForIdle();
		assert.equal(reloaded.wakes().length, 1);
		assert.ok(await allDead(pids.flatMap(pidsIn)));
		await sleep(500);
		assert.deepEqual(ended.wakes(), []);
		assert.equal(ended.requests.length, 0);
	});
}

test("where the scope cannot be watched, a command is stopped at its cap all the same and says which", scoped, async (t) => {
	const { session, bash, wakes } = await talkingSession();
	// As when the user's inotify limit is reached: the scope is there, its watch is refused.
	t.mock.method(fs, "watch", () => {
		throw Object.assign(new Error("System limit for number of file watchers reached"), { code: "ENOSPC" });
	});
	syncBuiltinESMExports();
	try {
		const many = await run(`${forty(join(dir, unique()))}; echo after`, { tool: bash });
		assert.ok(many.error);
		assert.ok(many.text.includes(PROCESS_STOP), many.text);
		const big = await run("{ sleep 1; head -c 200m /dev/zero | tail; sleep 30; } >/dev/null 2>&1 &", { tool: bash });
		assert.equal(big.error, false);
		assert.ok(await until(() => wakes().length === 1), "no message");
		assert.ok(wakes()[0].includes(MEMORY_STOP), wakes()[0]);
		await session.waitForIdle();
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

/** A process of its own that runs `command` capped and exits when its call has returned. */
function otherPi(command: string) {
	const script = join(dir, `pi-${unique()}.mjs`);
	writeFileSync(
		script,
		`import { capSettings, cappedBashOperations } from ${JSON.stringify(MODULE)};
Object.assign(capSettings, { tasks: 20, memory: ${64 * MB}, swap: 0, self: "/user.slice/pibbi-test.scope" });
await cappedBashOperations().exec(${JSON.stringify(command)}, process.cwd(), { onData: (d) => process.stdout.write(d) });`,
	);
	return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { cwd: dir, encoding: "utf8", timeout: 30_000 }).stdout;
}

test("a failed unit left by a Pi that has exited is cleared by the next, a live one's is not", scoped, async () => {
	const state = (unit: string) => systemctl("show", unit, "-pActiveState").trim();
	const left = unitOf(otherPi("cat /proc/self/cgroup; { sleep 1; head -c 200m /dev/zero | tail; } >/dev/null 2>&1 &"));
	// This process stands for a live Pi that has yet to read why.
	const mine = `pibbi-cmd-test${unique()}.scope`;
	const properties = ["-p", "MemoryMax=64M", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=kill"];
	spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--slice=agents.slice", `--unit=${mine}`, `--description=Pibbi command of process ${process.pid}`, ...properties, "sh", "-c", "head -c 200m /dev/zero | tail"]);
	try {
		assert.ok(await until(() => state(left) === "ActiveState=failed" && state(mine) === "ActiveState=failed"), `${state(left)} ${state(mine)}`);
		otherPi("true");
		assert.equal(state(left), "ActiveState=inactive");
		assert.equal(state(mine), "ActiveState=failed");
	} finally {
		spawnSync("systemctl", ["--user", "reset-failed", mine]);
	}
});

test("memory that ran out outside the command's own cap is named as that", scoped, async () => {
	// A slice of the test's own with less memory than the command's cap stands for a full machine.
	const slice = `pibbitest${unique()}.slice`;
	systemctl("set-property", "--runtime", slice, "MemoryMax=64M", "MemorySwapMax=0");
	Object.assign(capSettings, { slice, memory: 1024 * MB });
	try {
		const stopped = await run("echo before; head -c 200m /dev/zero | tail; echo after");
		assert.ok(stopped.error);
		assert.match(stopped.text, /Stopped: the machine ran out of memory, so the system killed the command\./);
		assert.doesNotMatch(stopped.text, /reached its limit/);
	} finally {
		Object.assign(capSettings, { slice: "agents.slice", memory: 64 * MB });
		spawnSync("systemctl", ["--user", "stop", slice]);
		spawnSync("systemctl", ["--user", "revert", slice]);
	}
});

test("below the cap, output, exit code, shell variables and environment are as in Pi's own bash", scoped, async () => {
	const rc = join(dir, "bashenv");
	writeFileSync(rc, "echo sourced\n");
	process.env.BASH_ENV = rc;
	try {
		const command = 'echo "$0 $SHLVL $- [$PFX] $#"; env | grep -v ^INVOCATION_ID= | sort; echo "${INVOCATION_ID-none}"; ls /proc/$$/fd; pwd; echo err >&2';
		const mine = await run(command, { tool: await bashTool({ shellCommandPrefix: "PFX=kept" }) });
		const plain: any = await createBashTool(dir, { commandPrefix: "PFX=kept" }).execute("call", { command }, undefined);
		// The plain tool has no session, so it sets no PI_* variables.
		const lines = (text: string) => text.split("\n").filter((line) => !line.startsWith("PI_"));
		assert.deepEqual(lines(mine.text), lines(plain.content[0].text));
		assert.match(mine.text, /\[kept\]/);
	} finally {
		delete process.env.BASH_ENV;
	}
	const failed = await run("echo out; exit 3");
	assert.match(failed.text, /out[\s\S]*Command exited with code 3/);
	const self = await run("kill -9 $$");
	assert.match(self.text, /Command exited with code 137/);
	assert.doesNotMatch(self.text, /Stopped:/);
});

test("below the cap, timeout, abort and background processes are as before", scoped, async () => {
	const pids = join(dir, unique());
	const timedOut = await run("echo partial; sleep 30", { timeout: 1 });
	assert.match(timedOut.text, /partial[\s\S]*Command timed out after 1 seconds/);

	const abort = new AbortController();
	const running = run(`echo $$ >${pids}; sleep 30`, { signal: abort.signal });
	assert.ok(await until(() => pidsIn(pids).length === 1));
	abort.abort();
	assert.match((await running).text, /Command aborted/);
	assert.ok(await allDead(pidsIn(pids)));

	const later = join(dir, unique());
	const started = Date.now();
	const background = await run(`sleep 30 >/dev/null 2>&1 & echo $!; { sleep 1; echo up >${later}; } >/dev/null 2>&1 &`);
	assert.ok(Date.now() - started < 10_000);
	const pid = Number(background.text.trim());
	assert.ok(await until(() => existsSync(later)), "the background process did not run on");
	assert.ok(alive(pid));
	process.kill(pid);
});

test("the command's processes have a higher OOM score than the session", scoped, async () => {
	const own = Number(readFileSync("/proc/self/oom_score_adj", "utf8"));
	const score = Number((await run("sh -c 'cat /proc/self/oom_score_adj'")).text);
	assert.ok(score >= 500 && score > own, `${score}, the session ${own}`);
});

test("a command inside a capped command shares its cap", scoped, async () => {
	const script = join(dir, "nested.mjs");
	writeFileSync(
		script,
		`import { cappedBashOperations } from ${JSON.stringify(MODULE)};
await cappedBashOperations().exec("cat /proc/self/cgroup", process.cwd(), { onData: (d) => process.stdout.write("inner " + d) });`,
	);
	// Node alone outgrows the small caps.
	Object.assign(capSettings, { tasks: 100, memory: 1024 * MB });
	const result = await run(`cat /proc/self/cgroup; "${process.execPath}" --experimental-strip-types --no-warnings ${script}`);
	Object.assign(capSettings, { tasks: 20, memory: 64 * MB });
	const [outer, inner] = result.text.trim().split("\n");
	assert.match(outer, /pibbi-cmd-/);
	assert.equal(inner, `inner ${outer}`);
});

/** Stands for `heavy`: from a command's scope it runs the job in a scope bound to that one. */
function fakeHeavy(job: string) {
	const script = join(dir, "heavy");
	writeFileSync(
		script,
		`#!/usr/bin/env bash
cg=$(cat /proc/self/cgroup); leaf=\${cg##*/}
case $leaf in pibbi-cmd-*.scope) ;; *) echo "not in a command's scope"; exit 1 ;; esac
systemd-run --user --scope --quiet --collect --slice=agents.slice --unit=${job} -p "BindsTo=$leaf" -p "After=$leaf" -p TimeoutStopSec=5 -- bash -c 'echo $$ >"$0"; exec sleep 30' "$1" &
wait
`,
	);
	chmodSync(script, 0o755);
	return script;
}

for (const stop of ["abort", "timeout", "process cap"] as const) {
	test(`stopping a command by ${stop} stops the heavy job it started`, scoped, async () => {
		const pids = join(dir, unique());
		const extra = join(dir, unique());
		const heavy = fakeHeavy(`pibbi-test-job-${unique()}`);
		const abort = new AbortController();
		const more = stop === "process cap" ? `sleep 2; ${forty(extra)}` : "wait";
		const running = run(`${heavy} ${pids} & ${more}`, { signal: abort.signal, timeout: stop === "timeout" ? 3 : undefined });
		assert.ok(await until(() => pidsIn(pids).length === 1), "the job did not start");
		if (stop === "abort") abort.abort();
		assert.ok((await running).error);
		assert.ok(await allDead([...pidsIn(pids), ...pidsIn(extra)]), "the heavy job runs on");
	});
}

test("what a command leaves running ends with the herdr scope its session runs in", scoped, async () => {
	const herdr = `pibbi-test-herdr-${unique()}`;
	const pids = join(dir, unique());
	const script = join(dir, "session.mjs");
	writeFileSync(
		script,
		`import { cappedBashOperations } from ${JSON.stringify(MODULE)};
await cappedBashOperations().exec("setsid sleep 30 >/dev/null 2>&1 & echo $! >${pids}", process.cwd(), { onData() {} });
setTimeout(() => {}, 30_000);`,
	);
	const args = ["--user", "--scope", "--quiet", "--collect", "--slice=agents.slice", `--unit=${herdr}`, "--", process.execPath, "--experimental-strip-types", "--no-warnings", script];
	const session = spawn("systemd-run", args, { env: { ...process.env, HERDR_PANE_ID: "test" }, stdio: "inherit" });
	try {
		assert.ok(await until(() => pidsIn(pids).length === 1));
		await sleep(300);
		assert.ok(alive(pidsIn(pids)[0]));
		systemctl("stop", `${herdr}.scope`);
		assert.ok(await allDead(pidsIn(pids)));
	} finally {
		session.kill();
	}
});

test("the bash tool of the Transcript rows is capped too", scoped, () => {
	// jiti compiles the extension, and this module with it, itself: its offsets would spoil the suite's coverage.
	const env = { ...process.env, NODE_V8_COVERAGE: undefined, JITI_FS_CACHE: "false" };
	const result = spawnSync(process.execPath, [fileURLToPath(new URL("command-cap-rows.mjs", import.meta.url))], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
	assert.match(result.stdout, /pibbi-cmd-[a-z0-9]+\.scope/, result.stderr);
	assert.match(result.stdout, /call=call/);
});

test("a session with the Transcript rows is told too, and the row's processes are gone", scoped, () => {
	const env = { ...process.env, NODE_V8_COVERAGE: undefined, JITI_FS_CACHE: "false" };
	const script = fileURLToPath(new URL("command-cap-rows.mjs", import.meta.url));
	const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script, forty(join(dir, unique()))], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
	const told = JSON.parse(result.stdout || "{}");
	assert.equal(told.running, true, result.stderr);
	assert.equal(told.after, false);
	assert.equal(told.messages.length, 1);
	assert.ok(told.messages[0].includes(PROCESS_STOP), told.messages[0]);
});

test("where no scope can be made, the command runs as before, exactly once", async () => {
	const bin = tmpDir("command-cap-bin");
	const calls = join(dir, unique());
	const ran = join(dir, unique());
	writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\necho tried >>${calls}\necho "Failed to connect to bus" >&2\nexit 1\n`, { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${path}`;
	try {
		const result = await run(`echo ran >>${ran}; echo out; echo err >&2`);
		assert.equal(result.text, "out\nerr\n");
		assert.equal(readFileSync(ran, "utf8"), "ran\n");
		assert.equal(readFileSync(calls, "utf8"), "tried\n", "the session's bash did not try a scope");
		assert.match((await run("exit 4")).text, /Command exited with code 4/);
	} finally {
		process.env.PATH = path;
	}
});

test("a command makes no scope below the heavy slice, and one too long for one still runs", async () => {
	const self = capSettings.self;
	const chunks: string[] = [];
	const exec = (command: string) => cappedBashOperations().exec(command, dir, { onData: (d) => chunks.push(String(d)) });
	capSettings.self = "/user.slice/agents.slice/agents-heavy.slice/run-1.scope";
	await exec("cat /proc/self/cgroup");
	capSettings.self = self;
	assert.doesNotMatch(chunks.join(""), /pibbi-cmd-/);
	chunks.length = 0;
	await exec(`echo long # ${"x".repeat(131_040)}`);
	assert.equal(chunks.join(""), "long\n");
});

// /tmp is never filled: a few MB go to a folder of the test's own in /dev/shm, a tmpfs, and `statfs` is made to tell of a
// small /tmp that holds them.
const TMPFS = 0x01021994;
function fakeTmp(t: test.TestContext, options: { bytes?: number; files?: number; type?: number; ready?: () => boolean } = {}) {
	const folder = mkdtempSync("/dev/shm/pibbi-test-");
	const tmp = { folder, old: 0 };
	const { bytes = 10 * MB, files = 1_000_000, type = TMPFS, ready = () => true } = options;
	capSettings.tmp = {
		period: 500,
		statfs: () => {
			const sizes = ready() ? readdirSync(folder).map((name) => statSync(join(folder, name)).size) : [];
			const used = tmp.old + sizes.reduce((sum, size) => sum + size, 0);
			return { type, bsize: 1024, blocks: bytes / 1024, bfree: (bytes - used) / 1024, files, ffree: files - sizes.length };
		},
	};
	t.after(() => {
		capSettings.tmp = undefined;
		Object.assign((globalThis as any)[Symbol.for("pibbi.command-cap.tmp")], { quiet: 0, warned: new WeakSet() });
		rmSync(folder, { recursive: true, force: true });
	});
	return tmp;
}
const write = (file: string, kb: number) => `head -c ${kb}k /dev/zero >${file}`;
const fillStop = (resource: string) => `Stopped: the command was filling /tmp, which reached 90% of its ${resource}. All its processes were killed. Its files are still there: delete them.`;
const WARNING = "No running command is clearly what fills it, so none was stopped.";

test("a command that fills /tmp's space is stopped and its result says so; its files stay", scoped, async (t) => {
	const tmp = fakeTmp(t);
	const result = await run(`${write(`${tmp.folder}/big`, 9500)}; sleep 30; echo after`);
	assert.ok(result.error);
	assert.ok(result.text.includes(fillStop("space")), result.text);
	assert.doesNotMatch(result.text, /^after$/m);
	assert.equal(statSync(`${tmp.folder}/big`).size, 9500 * 1024);
});

test("a background command that fills /tmp with files is stopped and its session told", scoped, async (t) => {
	const tmp = fakeTmp(t, { files: 5000 });
	const { session, bash, wakes } = await talkingSession();
	const pids = join(dir, unique());
	await run(`{ sleep 1; seq 4600 | sed "s|^|${tmp.folder}/f|" | xargs touch; echo $BASHPID >${pids}; exec sleep 30; } >/dev/null 2>&1 &`, { tool: bash });
	assert.ok(await until(() => wakes().some((wake) => wake.includes(fillStop("files")))), `${wakes()}`);
	await session.waitForIdle();
	assert.ok(await allDead(pidsIn(pids)));
});

test("two commands that grow /tmp alike are not stopped, and their session is warned once", scoped, async (t) => {
	const done = [join(dir, unique()), join(dir, unique())];
	// /tmp is seen to grow only once both have written.
	const tmp = fakeTmp(t, { ready: () => done.every((file) => existsSync(file)) });
	const { session, bash, wakes } = await talkingSession();
	const results = await Promise.all(done.map((file, i) => run(`sleep 1; ${write(`${tmp.folder}/${i}`, 4752)}; touch ${file}; sleep 4; echo over`, { tool: bash })));
	await session.waitForIdle();
	assert.deepEqual(results.map((result) => result.text), ["over\n", "over\n"]);
	assert.equal(wakes().length, 1, `${wakes()}`);
	assert.ok(wakes()[0].includes(WARNING), wakes()[0]);
});

test("a /tmp full of old files warns once until it has been well below full, and stops nothing", scoped, async (t) => {
	const tmp = fakeTmp(t);
	tmp.old = 9500 * 1024;
	const { session, bash, wakes } = await talkingSession();
	const quiet = async (command: string) => {
		const result = await run(command, { tool: bash });
		await session.waitForIdle();
		assert.doesNotMatch(result.text, /Stopped:/);
	};
	await quiet(`${write(`${tmp.folder}/small`, 100)}; sleep 2`);
	assert.equal(wakes().length, 1, `${wakes()}`);
	assert.ok(wakes()[0].includes(WARNING), wakes()[0]);
	// Just below full is the same episode.
	tmp.old = 8700 * 1024;
	await quiet("sleep 1");
	tmp.old = 9500 * 1024;
	await quiet("sleep 1");
	assert.equal(wakes().length, 1);
	tmp.old = 0;
	await quiet("sleep 1");
	tmp.old = 9500 * 1024;
	await quiet("sleep 1");
	assert.equal(wakes().length, 2);
});

test("a command that writes to another tmpfs while /tmp is nearly full is not stopped", scoped, async (t) => {
	const tmp = fakeTmp(t);
	tmp.old = 9300 * 1024;
	const other = mkdtempSync("/dev/shm/pibbi-test-");
	t.after(() => rmSync(other, { recursive: true, force: true }));
	const { session, bash, wakes } = await talkingSession();
	const result = await run(`${write(`${other}/big`, 5000)}; ${write(`${tmp.folder}/small`, 100)}; sleep 4; echo over`, { tool: bash });
	await session.waitForIdle();
	assert.equal(result.text, "over\n");
	assert.equal(wakes().length, 1, `${wakes()}`);
	assert.ok(wakes()[0].includes(WARNING), wakes()[0]);
});

test("a command that starts when /tmp is over 90% full, and fills the rest, is stopped", scoped, async (t) => {
	const tmp = fakeTmp(t);
	tmp.old = 9300 * 1024;
	const result = await run(`${write(`${tmp.folder}/rest`, 500)}; sleep 30`);
	assert.ok(result.text.includes(fillStop("space")), result.text);
});

test("what a command writes before the first look counts against it", scoped, async (t) => {
	const tmp = fakeTmp(t);
	tmp.old = 9300 * 1024;
	const statfs = capSettings.tmp!.statfs!;
	let slow = true;
	// The first read comes a second late: after the write, if the command runs by then.
	capSettings.tmp!.statfs = (path) => {
		if (slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
		slow = false;
		return statfs(path);
	};
	const result = await run(`${write(`${tmp.folder}/rest`, 500)}; sleep 10`);
	assert.ok(result.text.includes(fillStop("space")), result.text);
});

test("only what a command wrote lately counts against it", scoped, async (t) => {
	const tmp = fakeTmp(t);
	capSettings.tmp!.period = 200;
	const late = join(dir, unique());
	// Most of /tmp is this command's, but what fills it at the end is not.
	Object.defineProperty(tmp, "old", { get: () => (existsSync(late) ? 3900 * 1024 : 0) });
	const { session, bash, wakes } = await talkingSession();
	const result = await run(`${write(`${tmp.folder}/early`, 5500)}; sleep 6; touch ${late}; sleep 2; echo over`, { tool: bash });
	await session.waitForIdle();
	assert.equal(result.text, "over\n");
	assert.equal(wakes().length, 1, `${wakes()}`);
});

test("after a stop no session is told that nothing was stopped", scoped, async (t) => {
	const tmp = fakeTmp(t);
	const one = await talkingSession();
	const other = await talkingSession();
	const [stopped] = await Promise.all([
		run(`sleep 1; ${write(`${tmp.folder}/big`, 9500)}; sleep 30`, { tool: one.bash }).then(async (result) => {
			await run("sleep 2", { tool: one.bash });
			return result;
		}),
		run("sleep 5", { tool: other.bash }),
	]);
	assert.ok(stopped.text.includes(fillStop("space")), stopped.text);
	assert.deepEqual([...one.wakes(), ...other.wakes()], []);
});

test("a command with no session to warn runs on when /tmp is full", scoped, async (t) => {
	fakeTmp(t).old = 9500 * 1024;
	const chunks: Buffer[] = [];
	const result = await cappedBashOperations().exec("sleep 2; echo over", dir, { onData: (data) => void chunks.push(data) });
	assert.equal(result.exitCode, 0);
	assert.equal(Buffer.concat(chunks).toString(), "over\n");
});

test("what a command's heavy job writes counts as the command's", scoped, async (t) => {
	const tmp = fakeTmp(t);
	const pids = join(dir, unique());
	// As `heavy` makes a job's scope. The echo keeps the shell in the command's scope, where `heavy` stays too.
	const job = `echo $$ >${pids}; sleep 2; ${write(`${tmp.folder}/big`, 9500)}; sleep 30`;
	const result = await run(`own=$(cat /proc/self/cgroup); own=\${own##*/}
systemd-run --user --scope --quiet --collect --expand-environment=no --slice=agents-heavy.slice -p "BindsTo=$own" -p "After=$own" -p TimeoutStopSec=5s bash -c '${job}'; echo ended`);
	assert.ok(result.text.includes(fillStop("space")), result.text);
	assert.ok(await allDead(pidsIn(pids)));
});

test("where /tmp is no tmpfs, or is not there, nothing is stopped or told", scoped, async (t) => {
	const tmp = fakeTmp(t, { type: 0xef53 });
	const { bash, wakes } = await talkingSession();
	assert.equal((await run(`${write(`${tmp.folder}/big`, 9500)}; sleep 2; echo over`, { tool: bash })).text, "over\n");
	capSettings.tmp = { path: join(dir, "missing"), period: 100 };
	assert.equal((await run("sleep 1; echo over", { tool: bash })).text, "over\n");
	assert.deepEqual(wakes(), []);
});

// Last in the file: jiti compiles the extension, and Pibbi's modules with it, in this process, and its offsets would spoil
// the suite's coverage. So what ran so far is written, and nothing after.
test("a finished subagent reads the message when it is resumed, without a turn of its own; a working one at its next step", scoped, async () => {
	takeCoverage();
	stopCoverage();
	const { session, faux, requests, answer } = await talkingSession([SUBAGENTS]);
	const call = (name: string, args: Record<string, string | boolean>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
	const bash = (command: string) => answer(call("bash", { command, reasoning: "test" }));
	const agent = { subagent_type: "general-purpose", description: "t", prompt: "go", run_in_background: false };
	const pids = [join(dir, unique()), join(dir, unique())];
	const background = (file: string) => `{ sleep 1; ${forty(file)}; } >/dev/null 2>&1 &`;
	const seen = (index: number) => JSON.stringify(requests[index]);

	faux.setResponses([
		answer(call("Agent", agent)),
		bash(background(pids[0])),
		bash("sleep 4; echo worked on"),
		answer(fauxAssistantMessage("child done")),
		answer(fauxAssistantMessage("main done")),
	]);
	await session.prompt("go");
	await session.waitForIdle();
	assert.equal(requests.length, 5);
	assert.ok(seen(2).indexOf(PROCESS_STOP) < 0 && seen(3).includes(PROCESS_STOP), "the working subagent did not read it at its next step");

	faux.setResponses([answer(call("Agent", agent)), bash(background(pids[1])), answer(fauxAssistantMessage("child done")), answer(fauxAssistantMessage("main done"))]);
	await session.prompt("again");
	await session.waitForIdle();
	assert.equal(requests.length, 9);
	assert.ok(await until(() => pidsIn(pids[1]).length > 0));
	assert.ok(await allDead(pidsIn(pids[1])));
	await sleep(1000);
	// Calls made, answered or not: an unwanted turn finds no answer queued.
	assert.equal(faux.state.callCount, 9, "the finished subagent ran a turn");

	const { agentId } = (session.messages.findLast((m: any) => m.toolName === "Agent") as any).details;
	faux.setResponses([answer(call("Agent", { ...agent, resume: agentId })), answer(fauxAssistantMessage("child resumed")), answer(fauxAssistantMessage("main done"))]);
	await session.prompt("resume");
	await session.waitForIdle();
	assert.equal(requests.length, 12);
	assert.ok(seen(10).includes(PROCESS_STOP), "the resumed subagent did not read it");
});
