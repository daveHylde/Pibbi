/**
 * Session state: the extension driven by a fake host, its `sessions/<pid>.json` read back as another process would,
 * with real child processes for the background jobs and a real git repo for the installed version.
 */

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import sessionState, { liveSessions, sessionNotes, type SessionState } from "../extensions/session-state.ts";

const roots: string[] = [];
const hosts: Array<() => void> = [];
const children: ChildProcess[] = [];
const REGISTRY = Symbol.for("pi-subagents:manager");
after(() => {
	for (const stop of hosts) stop();
	for (const child of children) child.kill("SIGKILL");
	delete (globalThis as Record<symbol, unknown>)[REGISTRY];
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (root: string, ...args: string[]) =>
	execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });

/** A started session with everything at rest; `state` and `facts` are what `ctx` and the machine answer. */
function session({ hasUI = true, pane = "w1:p1", pollMs = 60_000 } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-session-"));
	roots.push(dir);
	const install = join(dir, "install");
	mkdirSync(install);
	git(install, "init", "--quiet");
	git(install, "commit", "--quiet", "--allow-empty", "-m", "one");
	const env = {
		HOME: dir,
		XDG_STATE_HOME: join(dir, "state"),
		PIBBI_WIZARD_STATE: join(dir, "wizards"),
		PI_CODING_AGENT_DIR: join(dir, "agent"),
		HERDR_PANE_ID: pane,
	};
	const facts = { idle: true, queued: false, editor: "", editorError: "", fileError: "" };
	const notes: string[] = [];
	const ctx = {
		hasUI,
		isIdle: () => facts.idle,
		hasPendingMessages: () => facts.queued,
		sessionManager: {
			getSessionFile: () => {
				if (facts.fileError) throw new Error(facts.fileError);
				return "/sessions/a.jsonl";
			},
		},
		ui: {
			notify: (note: string) => notes.push(note),
			getEditorText: () => {
				if (facts.editorError) throw new Error(facts.editorError);
				return facts.editor;
			},
		},
	};
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const bus = new Map<string, Array<(d: unknown) => void>>();
	sessionState(
		{
			on: (name: string, h: any) => handlers.set(name, h),
			events: {
				on: (name: string, h: (d: unknown) => void) => {
					bus.set(name, [...(bus.get(name) ?? []), h]);
					return () => bus.set(name, (bus.get(name) ?? []).filter((x) => x !== h));
				},
				emit: () => {},
			},
		} as any,
		{ env, root: install, pollMs },
	);
	const fire = (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx);
	const file = join(env.XDG_STATE_HOME, "pibbi", "sessions", `${process.pid}.json`);
	hosts.push(() => fire("session_shutdown"));
	fire("session_start");
	return {
		dir,
		install,
		env,
		facts,
		notes,
		file,
		fire,
		emit: (name: string, data: unknown) => bus.get(name)?.forEach((h) => h(data)),
		read: () => JSON.parse(readFileSync(file, "utf8")) as SessionState,
		/** The reasons after the next write that no event of its own causes. */
		settle: () => {
			fire("agent_settled");
			return (JSON.parse(readFileSync(file, "utf8")) as SessionState).reasons;
		},
	};
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
	for (const start = Date.now(); !check(); ) {
		if (Date.now() - start > ms) assert.fail("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("an idle session publishes a safe state, and shutting down removes it", () => {
	const s = session();
	const state = s.read();
	assert.equal(state.pid, process.pid);
	assert.equal(state.pane, "w1:p1");
	assert.equal(state.name, null);
	assert.equal(state.agentSession, false);
	assert.equal(state.sessionFile, "/sessions/a.jsonl");
	assert.match(state.loaded!, /^[0-9a-f]{40}$/);
	assert.equal(state.installed, state.loaded);
	assert.equal(typeof state.idleSince, "number");
	assert.deepEqual([state.safe, state.reasons], [true, []]);
	s.fire("session_shutdown");
	assert.equal(existsSync(s.file), false);
});

test("a session that opens drops what was kept to start its conversation again, and only that", () => {
	const s = session();
	const failed = join(s.env.XDG_STATE_HOME, "pibbi", "failed");
	mkdirSync(failed, { recursive: true });
	writeFileSync(join(failed, "mine.json"), JSON.stringify({ session: s.read().sessionFile }));
	writeFileSync(join(failed, "other.json"), JSON.stringify({ session: "/other.jsonl" }));
	writeFileSync(join(failed, "broken.json"), "{");
	s.fire("session_start");
	assert.deepEqual([existsSync(join(failed, "mine.json")), existsSync(join(failed, "other.json"))], [false, true]);
});

test("a session whose pane claimed a mailbox is an agent session under that name", () => {
	const s = session();
	const box = join(s.env.XDG_STATE_HOME, "herr-nilsson", "mail", "worker-1");
	mkdirSync(box, { recursive: true });
	writeFileSync(join(box, "pane"), "w1:p1\n");
	s.settle();
	assert.deepEqual([s.read().agentSession, s.read().name], [true, "worker-1"]);
});

test("the box ci-watch.sh claims makes no agent session, and never hides the real name", () => {
	const s = session();
	const claim = (name: string) => {
		const box = join(s.env.XDG_STATE_HOME, "herr-nilsson", "mail", name);
		mkdirSync(box, { recursive: true });
		writeFileSync(join(box, "pane"), "w1:p1\n");
		s.settle();
	};
	claim("ci-w1_p1");
	assert.deepEqual([s.read().agentSession, s.read().name], [false, null]);
	claim("herr-nilsson-x");
	assert.deepEqual([s.read().agentSession, s.read().name], [true, "herr-nilsson-x"]);
});

test("a headless session (a subagent, `pi -p`) publishes nothing and removes nothing", () => {
	const s = session({ hasUI: false });
	mkdirSync(join(s.file, ".."), { recursive: true });
	writeFileSync(s.file, "the parent's");
	s.fire("agent_start");
	s.fire("session_shutdown");
	assert.equal(readFileSync(s.file, "utf8"), "the parent's");
});

test("in a turn: not safe, and idle since nothing", () => {
	const s = session();
	s.facts.idle = false;
	s.fire("agent_start");
	assert.deepEqual([s.read().safe, s.read().reasons, s.read().idleSince], [false, ["in a turn"], null]);
	s.facts.idle = true;
	s.fire("agent_settled");
	assert.equal(s.read().safe, true);
	assert.equal(typeof s.read().idleSince, "number");
});

test("queued messages and unsent text make it not safe, all reasons listed", () => {
	const s = session();
	s.facts.queued = true;
	s.facts.editor = "half a sent";
	assert.deepEqual(s.settle(), ["queued messages", "unsent text in the editor"]);
});

test("an open question makes it not safe, from each source that says so", () => {
	const s = session();
	for (const name of ["herdr:blocked", "rpiv:ask-user:blocked"]) {
		s.emit(name, { active: true });
		assert.deepEqual(s.read().reasons, ["a question is open"], name);
		s.emit(name, { active: false });
		assert.equal(s.read().safe, true, name);
	}
	s.fire("ui_prompt_start");
	assert.deepEqual(s.read().reasons, ["a question is open"]);
	s.fire("ui_prompt_end");
	assert.equal(s.read().safe, true);
});

test("a wizard this process runs makes it not safe; another's does not", () => {
	const s = session();
	const wizard = join(s.env.PIBBI_WIZARD_STATE, "set-up");
	mkdirSync(wizard, { recursive: true });
	const started = readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
	writeFileSync(join(wizard, "owner"), JSON.stringify({ pid: process.pid, started, session: "x" }));
	assert.deepEqual(s.settle(), ["a wizard is open"]);
	writeFileSync(join(wizard, "owner"), JSON.stringify({ pid: 1, started: "1", session: "x" }));
	assert.deepEqual(s.settle(), []);
});

test("running subagents and workflows make it not safe", () => {
	const s = session();
	let running = true;
	(globalThis as Record<symbol, unknown>)[REGISTRY] = { hasRunning: () => running };
	try {
		assert.deepEqual(s.settle(), ["subagents are running"]);
		running = false;
		assert.deepEqual(s.settle(), []);
		s.emit("subagents:workflow_started", { id: "w1" });
		assert.deepEqual(s.read().reasons, ["subagents are running"]);
		s.emit("subagents:workflow_settled", { id: "w1", status: "killed" });
		assert.equal(s.read().safe, true);
	} finally {
		delete (globalThis as Record<symbol, unknown>)[REGISTRY];
	}
});

test("a running verify gate makes it not safe", () => {
	const s = session();
	s.emit("pibbi:verify-gate", { running: true });
	assert.deepEqual(s.read().reasons, ["the verify gate is running"]);
	s.emit("pibbi:verify-gate", { running: false });
	assert.equal(s.read().safe, true);
});

test("a shell pi runs itself would die with it; helpers and what a command left behind would not", async () => {
	const s = session();
	mkdirSync(s.env.PI_CODING_AGENT_DIR, { recursive: true });
	const helper = join(s.env.PI_CODING_AGENT_DIR, "helper.sh");
	writeFileSync(helper, "sleep 60\n");
	const start = (command: string, args: string[], detached: boolean) => {
		const child = spawn(command, args, { detached, stdio: "ignore" });
		children.push(child);
		return child;
	};
	start("sleep", ["61"], false); // in pi's own group, as MCP and language servers are
	start("bash", [helper], true); // one of pi's detached helpers
	// a job the shell backgrounded and left: its parent is no longer this process
	execFileSync("bash", ["-c", "setsid sleep 3 >/dev/null 2>&1 &"]);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(s.settle(), []);
	const job = start("sleep", ["62"], true); // a bash tool call or `!` command still running
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(s.settle(), ["a background job would die: sleep 62"]);
	job.kill("SIGKILL");
	await new Promise((resolve) => job.on("exit", resolve));
	assert.deepEqual(s.settle(), []);
	for (const child of children) child.kill("SIGKILL"); // the helper is no other session's own
});

test("a check that fails counts as not safe and says so, without throwing", () => {
	const s = session();
	s.facts.editorError = "no editor";
	assert.deepEqual(s.settle(), ["could not check the editor: no editor"]);
});

test("a state that cannot be brought up to date leaves no file saying safe, without throwing", () => {
	const s = session();
	assert.equal(s.read().safe, true);
	s.facts.fileError = "gone";
	s.fire("agent_settled");
	assert.equal(existsSync(s.file), false);
});

test("an idle session finds out by itself that it runs old code, says so once, and keeps that over `/new`", async () => {
	const s = session({ pollMs: 20 });
	const loaded = s.read().loaded!;
	assert.deepEqual(s.notes, []);
	git(s.install, "commit", "--quiet", "--allow-empty", "-m", "two");
	await until(() => s.read().installed !== loaded);
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal(s.read().loaded, loaded);
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0], /restart pi/);
	s.fire("session_shutdown");
	// `/new` runs the extension again in the same process, which still has the old code
	let start: ((e: unknown, ctx: unknown) => void) | undefined;
	sessionState({ on: (name: string, h: any) => name === "session_start" && (start = h), events: { on: () => () => {} } } as any, { env: s.env, root: s.install });
	start?.({}, { hasUI: true, isIdle: () => true, hasPendingMessages: () => false, sessionManager: { getSessionFile: () => undefined }, ui: { notify: () => {}, getEditorText: () => "" } });
	assert.equal(s.read().loaded, loaded);
	rmSync(s.file);
});

test("a crashed session's file is not a live session, also when its pid was reused", () => {
	const s = session();
	assert.deepEqual(liveSessions({ XDG_STATE_HOME: join(s.dir, "nothing-published") }), []);
	const live = s.read();
	const write = (pid: number, started: string) => writeFileSync(join(s.file, "..", `${pid}.json`), JSON.stringify({ ...live, pid, started }));
	const gone = spawn("true");
	return new Promise<void>((resolve) =>
		gone.on("exit", () => {
			write(gone.pid!, "1"); // crash leftover
			write(1, "0"); // the pid is another process now
			writeFileSync(join(s.file, "..", "2.json"), "not json");
			assert.deepEqual(liveSessions(s.env).map((x) => x.pid), [process.pid]);
			resolve();
		}),
	);
});

test("the doctor's lines name each session on old code and why it is not safe; none is one line", () => {
	const s = session();
	assert.deepEqual(sessionNotes(s.env), ["Sessions: none publishes old code."]);
	git(s.install, "commit", "--quiet", "--allow-empty", "-m", "two");
	s.settle();
	const { loaded, installed } = s.read();
	const head = `Session pid ${process.pid} (pane w1:p1) runs old code (loaded ${loaded!.slice(0, 7)}, installed ${installed!.slice(0, 7)}): `;
	assert.deepEqual(sessionNotes(s.env), [`${head}safe to restart`]);
	s.facts.queued = true;
	s.facts.editor = "x";
	s.settle();
	assert.deepEqual(sessionNotes(s.env), [`${head}not safe to restart: queued messages; unsent text in the editor`]);
});

test("a finished subagent is not safe until its result reaches the session or is read", () => {
	const s = session();
	let consumed = false;
	(globalThis as Record<symbol, unknown>)[REGISTRY] = { hasRunning: () => false, getRecord: (id: string) => (id.startsWith("a") ? { resultConsumed: consumed } : undefined) };
	const waiting = ["a subagent's result has not reached the session"];
	const notified = (details: object) => s.fire("message_start", { message: { role: "custom", customType: "subagent-notification", details } });
	try {
		s.emit("subagents:completed", { id: "n1", parentAgentId: "a0" });
		s.emit("subagents:completed", { id: "w-agent", workflowId: "w1" });
		assert.equal(s.read().safe, true, "nested and workflow agents report to their owner");
		s.emit("subagents:completed", { id: "a1" });
		s.emit("subagents:failed", { id: "a2" });
		s.fire("tool_result", { toolName: "SubagentWorkflow", details: { taskId: "w1" } });
		assert.deepEqual(s.settle(), waiting);
		notified({ id: "a1", others: [{ id: "w1" }] });
		assert.deepEqual(s.read().reasons, waiting);
		notified({ id: "a2" });
		assert.equal(s.read().safe, true);
		s.emit("subagents:completed", { id: "a3" });
		assert.deepEqual(s.read().reasons, waiting);
		consumed = true; // get_subagent_result read it: no notification follows
		assert.deepEqual(s.settle(), []);
	} finally {
		delete (globalThis as Record<symbol, unknown>)[REGISTRY];
	}
});

test("a result that never arrives stops counting after ten minutes; a running workflow's clock starts when it settles", (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const s = session();
	const waiting = ["a subagent's result has not reached the session"];
	const running = "subagents are running";
	s.emit("subagents:completed", { id: "a1" });
	t.mock.timers.tick(10 * 60_000 - 1);
	assert.deepEqual(s.settle(), waiting);
	t.mock.timers.tick(1);
	assert.deepEqual(s.settle(), []);

	s.emit("subagents:workflow_started", { id: "w1" });
	s.fire("tool_result", { toolName: "SubagentWorkflow", details: { taskId: "w1" } });
	t.mock.timers.tick(60 * 60_000);
	assert.deepEqual(s.settle(), [running, ...waiting]);
	s.emit("subagents:workflow_settled", { id: "w1", status: "error" });
	t.mock.timers.tick(10 * 60_000 - 1);
	assert.deepEqual(s.settle(), waiting);
	t.mock.timers.tick(1);
	assert.deepEqual(s.settle(), []);
});

test("a SubagentWorkflow call that started no run leaves nothing to wait for", () => {
	const s = session();
	s.fire("tool_result", { toolName: "SubagentWorkflow", isError: true, details: {} });
	s.fire("tool_result", { toolName: "SubagentWorkflow", isError: false, details: undefined });
	assert.deepEqual(s.settle(), []);
});
