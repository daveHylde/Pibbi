// The cap on a bash command (#760), through the bash tool a session calls, with real processes. Every scope made here is
// the test's own; small caps; a fixed number of short sleeps, never a fork loop.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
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

const dir = tmpDir("command-cap");
const unique = () => `${process.pid}x${Math.random().toString(36).slice(2, 8)}`;

/** The bash tool of a real session. Without extensions it is what an isolated subagent gets. */
async function bashTool(settings: Record<string, unknown> = {}) {
	const settingsManager = SettingsManager.inMemory(settings);
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noContextFiles: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
	await session.bindExtensions({ uiContext: {} as never, mode: "print" });
	return session.agent.state.tools.find((tool) => tool.name === "bash")!;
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
	assert.ok(await until(() => systemctl("show", unitOf(big.text), "-pActiveState").includes("=inactive")), "a failed unit stays");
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
