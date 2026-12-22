import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { tmpDir } from "./sandbox.ts";
import agentSlots, { slotWait, waitOrActivity } from "../extensions/agent-slots.ts";
import { agentDone, agentTurn, claim, claimSpec, releaseSpec, status } from "../scripts/slots.ts";

const SHARED = (globalThis as any)[Symbol.for("pibbi:agent-slots")];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, ok: () => boolean) {
	for (let i = 0; i < 400; i++) {
		if (ok()) return;
		await sleep(25);
	}
	assert.fail(`never: ${what}`);
}

interface Options {
	mode?: "tui" | "print" | "child";
	/** This session's file, and its parent's. */
	file?: string;
	parent?: string;
	/** herdr agent name of the session's pane. */
	herdr?: string;
	pollMs?: number;
}

/** One machine with `agents` agent slots; `session` is one pi session or subagent on it. */
function world(t: TestContext, agents: number) {
	const dir = tmpDir("agent-slots-");
	const bin = join(dir, "bin");
	for (const d of [bin, join(dir, "heavy"), join(dir, "work")]) mkdirSync(d);
	const names = join(dir, "herdr.json");
	writeFileSync(join(bin, "herdr"), `#!/bin/sh\ncat ${names}\n`);
	chmodSync(join(bin, "herdr"), 0o755);
	const machine = join(dir, "machine.json");
	writeFileSync(machine, JSON.stringify({ spec: 1, agent: agents, heavy: 1, unfinishedSpecs: 1 }));
	const env = {
		PATH: `${bin}:${process.env.PATH}`,
		HOME: dir,
		XDG_STATE_HOME: join(dir, "state"),
		SLOTS_HEAVY_DIR: join(dir, "heavy"),
		SLOTS_MACHINE_FILE: machine,
	};
	SHARED.warned = false;
	const sessions: { emit(name: string, event?: object): Promise<void> }[] = [];
	t.after(async () => {
		for (const s of sessions) await s.emit("session_shutdown");
	});

	let n = 0;
	function session(options: Options = {}) {
		const { mode = "tui", parent, herdr } = options;
		const number = ++n;
		const file = options.file ?? `s${number}.jsonl`;
		const handlers = new Map<string, (event: any, ctx: any) => unknown>();
		const own: NodeJS.ProcessEnv = { ...env };
		if (herdr !== undefined) {
			own.HERDR_PANE_ID = "w1:p1";
			writeFileSync(names, JSON.stringify({ result: { agents: [{ pane_id: "w1:p1", name: herdr }] } }));
		}
		agentSlots({ on: (name: string, handler: any) => handlers.set(name, handler) } as any, { env: own, pollMs: options.pollMs ?? 20, lendMs: 300 });
		const statuses: (string | undefined)[] = [];
		const notes: string[] = [];
		let controller = new AbortController();
		const ctx = {
			mode: mode === "child" ? "print" : mode,
			hasUI: mode === "tui",
			cwd: join(dir, "work"),
			get signal() {
				return controller.signal;
			},
			ui: { setStatus: (_key: string, text?: string) => statuses.push(text), notify: (text: string) => notes.push(text) },
			sessionManager: { getHeader: () => ({ parentSession: parent }), getSessionId: () => `id-${number}`, getSessionFile: () => file },
		};
		const emit = async (name: string, event: object = {}) => void (await handlers.get(name)?.(event, ctx));
		const s = {
			emit,
			handlers,
			ctx,
			statuses,
			notes,
			file,
			sessionId: `id-${number}`,
			/** A request to the model; settles once the session may make it. */
			request(prompt = "task") {
				const state = { done: false, promise: Promise.resolve() };
				state.promise = emit("context", { messages: [{ role: "user", content: prompt }] }).then(() => void (state.done = true));
				return state;
			},
			type: (text: string, source = "interactive", streamingBehavior?: string) => emit("input", { text, source, streamingBehavior }),
			esc() {
				controller.abort();
				controller = new AbortController();
			},
			start: (id: string, toolName = "Agent", args: object = {}) => emit("tool_execution_start", { toolCallId: id, toolName, args }),
			end: (id: string) => emit("tool_execution_end", { toolCallId: id }),
			settle: () => emit("agent_settled"),
		};
		sessions.push(s);
		return s;
	}

	const used = () => status(env).agent.used;
	const inLine = () => {
		try {
			return JSON.parse(readFileSync(join(env.XDG_STATE_HOME, "slots", "line.json"), "utf8")).length as number;
		} catch {
			return 0;
		}
	};
	return { dir, env, machine, session, used, inLine };
}

test("a working session or subagent takes one slot, and an idle one takes none", async (t) => {
	const w = world(t, 3);
	const main = w.session();
	const child = w.session({ mode: "child", parent: main.file });
	assert.equal(w.used(), 0);
	await main.request().promise;
	await main.request().promise; // the next request of the same run
	assert.equal(w.used(), 1);
	await child.request().promise;
	assert.equal(w.used(), 2);
	await main.settle();
	await child.settle();
	await child.settle();
	assert.equal(w.used(), 0);
});

test("an agent keeps its slot while its command runs or waits for a heavy slot", async (t) => {
	const w = world(t, 1);
	const s = w.session();
	await s.request().promise;
	await s.start("1", "bash", { command: "heavy make" });
	await s.start("2", "get_subagent_result", { wait: false });
	assert.equal(w.used(), 1);
});

test("a waiting agent shows that it waits, and works once a slot is free", async (t) => {
	const w = world(t, 1);
	const first = w.session();
	const main = w.session();
	const child = w.session({ mode: "child" });
	await first.request().promise;
	const mainWait = main.request();
	await until("the session says it waits", () => main.statuses.at(-1) === "waiting for an agent slot");
	const childWait = child.request("review the diff");
	await until("the subagent's row can say it waits", () => slotWait({ session: child.sessionId }) === "waiting for an agent slot (1 ahead)");
	assert.equal(slotWait({ prompt: "review the diff" }), "waiting for an agent slot (1 ahead)");
	assert.equal(slotWait({ prompt: "something else" }), undefined);
	const right = (row: { toolName: string; isPartial?: boolean; result?: unknown; args?: unknown }, agentId?: string) =>
		waitOrActivity(row, agentId, () => child.sessionId, () => "reading", (text) => `dim:${text}`)?.();
	const running = { toolName: "Agent", isPartial: true, args: { prompt: "review the diff" } };
	assert.equal(right(running), "dim:waiting for an agent slot (1 ahead)");
	assert.equal(right({ ...running, args: {} }), "dim:");
	assert.equal(right({ toolName: "Agent", result: {} }, "a1"), "dim:waiting for an agent slot (1 ahead)");
	assert.equal(right({ toolName: "Agent", result: {} }), undefined);
	assert.equal(right({ toolName: "bash", isPartial: true }), undefined);
	assert.equal(mainWait.done || childWait.done, false);
	await first.settle();
	await mainWait.promise;
	assert.equal(main.statuses.at(-1), undefined);
	await main.settle();
	await childWait.promise;
	assert.equal(slotWait({ session: child.sessionId }), undefined);
	assert.equal(waitOrActivity({ toolName: "Agent" }, "a1", () => child.sessionId, () => "reading", String)?.(), "reading");
	assert.equal(w.used(), 1);
	assert.equal(w.inLine(), 0);
});

test("a waiting parent lends its slot to its first child, ahead of the line, and waits in line to go on", async (t) => {
	const w = world(t, 1);
	const parent = w.session();
	const other = w.session();
	await parent.request().promise;
	const otherWait = other.request();
	await until("the other session is in line", () => w.inLine() === 1);
	await parent.start("a");
	await parent.start("b");
	const child = w.session({ mode: "child", parent: parent.file });
	await child.request().promise;
	assert.equal(otherWait.done, false);
	await parent.end("a");
	await child.settle();
	await otherWait.promise; // the freed slot goes to the line
	await parent.end("b");
	const back = parent.request();
	await until("the parent waits in line", () => w.inLine() === 1);
	assert.equal(back.done, false);
	await other.settle();
	await back.promise;
});

test("a lent slot no child takes is released, and a background call gives it straight back", async (t) => {
	const w = world(t, 1);
	const parent = w.session();
	await parent.request().promise;
	await parent.start("bg");
	await parent.end("bg");
	await sleep(500);
	assert.equal(w.used(), 1);
	await parent.start("wait", "get_subagent_result", { wait: true });
	await until("released", () => w.used() === 0);
	await parent.end("wait");
	await parent.request().promise;
	assert.equal(w.used(), 1);
});

test("verify_gate keeps its offer for the reviewers it starts later", async (t) => {
	const w = world(t, 1);
	const parent = w.session();
	await parent.request().promise;
	await parent.start("v", "verify_gate");
	await sleep(500);
	const reviewer = w.session({ mode: "child", parent: parent.file });
	await reviewer.request().promise;
	assert.equal(w.used(), 1);
});

test("two sessions that each lend while all slots are taken do not lock each other out", async (t) => {
	const w = world(t, 2);
	const parents = [w.session(), w.session()];
	for (const p of parents) await p.request().promise;
	for (const [i, p] of parents.entries()) await p.start(`c${i}`);
	const children = parents.map((p) => w.session({ mode: "child", parent: p.file }));
	for (const c of children) await c.request().promise;
	assert.equal(w.used(), 2);
	for (const [i, c] of children.entries()) {
		await c.settle();
		await parents[i]!.end(`c${i}`);
	}
	for (const p of parents) await p.request().promise;
	assert.equal(w.used(), 2);
});

test("a headless parent with background children does not lock them out", async (t) => {
	const w = world(t, 1);
	const parent = w.session({ mode: "print" });
	await parent.request().promise;
	await parent.start("bg");
	await parent.end("bg");
	const child = w.session({ mode: "child", parent: parent.file });
	const childWait = child.request();
	await until("the child is in line", () => w.inLine() === 1);
	await parent.emit("agent_end");
	await childWait.promise;
});

test("a headless session releases on agent_end without making pi wait for it", async (t) => {
	const w = world(t, 1);
	const s = w.session({ mode: "print" });
	await s.request().promise;
	assert.equal(s.handlers.get("agent_end")!({}, s.ctx), undefined);
	await until("the slot is free", () => w.used() === 0);
	await s.request().promise;
	assert.equal(w.used(), 1);
});

test("herr-nilsson never waits, its slot is outside the number, and its subagents are ordinary agents", async (t) => {
	const w = world(t, 1);
	const other = w.session();
	await other.request().promise;
	for (const name of ["herr-nilsson", "herr-nilsson-pibbi"]) {
		const nilsson = w.session({ herdr: name });
		await nilsson.request().promise;
		assert.equal(w.used(), 1);
		await nilsson.start("a");
		const child = w.session({ mode: "child", parent: nilsson.file, herdr: name });
		const childWait = child.request();
		await until("the child waits", () => w.inLine() === 1);
		assert.equal(childWait.done, false);
		child.esc();
		await childWait.promise;
		await until("the child left the line", () => w.inLine() === 0);
	}
	const spec = w.session({ herdr: "spec-437" });
	assert.equal(spec.statuses.length, 0);
	const specWait = spec.request();
	await until("another agent waits", () => w.inLine() === 1);
	assert.equal(specWait.done, false);
});

test("a turn the user types never waits, also after lending", async (t) => {
	const w = world(t, 1);
	const busy = w.session();
	await busy.request().promise;
	const typed = w.session();
	await typed.type("fix it");
	await typed.request().promise;
	assert.equal(w.used(), 2);
	await typed.start("a", "get_subagent_result", { wait: true });
	await until("released", () => w.used() === 1);
	await typed.end("a");
	await typed.request().promise;
	assert.equal(w.used(), 2);
});

test("a turn started by mail, CI or a finished subagent waits, until the user types", async (t) => {
	const w = world(t, 1);
	const busy = w.session();
	await busy.request().promise;
	for (const [text, source] of [["from kid: done: it", "interactive"], ["ci #1: green", "interactive"], ["agent finished", "extension"]] as const) {
		const s = w.session();
		await s.type(text, source);
		const wait = s.request();
		await until("in line", () => w.inLine() === 1);
		assert.equal(wait.done, false, text);
		await s.type("never mind, go", "interactive", "steer");
		await wait.promise;
		assert.equal(w.used(), 2);
		await s.settle();
		assert.equal(w.inLine(), 0);
	}
});

test("a typed turn stays typed after the run only until it settles", async (t) => {
	const w = world(t, 1);
	const busy = w.session();
	await busy.request().promise;
	const s = w.session();
	await s.type("go");
	await s.settle();
	const wait = s.request();
	await until("in line", () => w.inLine() === 1);
	assert.equal(wait.done, false);
});

test("Esc while waiting ends the wait and leaves the line", async (t) => {
	const w = world(t, 1);
	const busy = w.session();
	await busy.request().promise;
	const s = w.session();
	const wait = s.request();
	await until("in line", () => w.inLine() === 1);
	s.esc();
	await wait.promise;
	await until("left the line", () => w.inLine() === 0);
	assert.equal(s.statuses.at(-1), undefined);
	assert.equal(w.used(), 1);
});

test("/new or /reload gives up a held slot and a wait, and a late context takes nothing", async (t) => {
	const w = world(t, 1);
	const held = w.session();
	await held.request().promise;
	const waiting = w.session();
	const wait = waiting.request();
	await until("in line", () => w.inLine() === 1);
	await waiting.emit("session_shutdown");
	await wait.promise;
	await until("left the line", () => w.inLine() === 0);
	await held.emit("session_shutdown");
	assert.equal(w.used(), 0);
	await held.request().promise;
	await waiting.request().promise;
	assert.equal(w.used(), 0);
});

test("a SIGKILLed holder's slot is free", async (t) => {
	const w = world(t, 1);
	const holder = spawn("sleep", ["60"]);
	await once(holder, "spawn");
	assert.ok(claim("agent", { pid: holder.pid!, id: "gone" }, w.env));
	const s = w.session();
	const wait = s.request();
	await until("in line", () => w.inLine() === 1);
	holder.kill("SIGKILL");
	await wait.promise;
	assert.equal(w.used(), 1);
});

test("a broken slot command: the agent works on without a slot and says so once", async (t) => {
	const w = world(t, 1);
	writeFileSync(w.env.XDG_STATE_HOME, "a file, so the store cannot be made");
	const s = w.session();
	await s.request().promise;
	await s.request().promise;
	await s.settle();
	await s.request().promise;
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0]!, /^agent slots: working without a slot: slots: /);
});

test("a session that cannot show the warning prints it", async (t) => {
	const w = world(t, 1);
	writeFileSync(w.env.XDG_STATE_HOME, "a file");
	const s = w.session();
	s.ctx.ui.notify = () => {
		throw new Error("stale ctx");
	};
	const printed = t.mock.method(console, "error", () => {});
	await s.request().promise;
	assert.match(String(printed.mock.calls[0]?.arguments[0]), /^agent slots: working without a slot/);
});

test("a handler that fails never stops the request", async (t) => {
	const w = world(t, 1);
	const s = w.session();
	const stale = () => {
		throw new Error("stale ctx");
	};
	await s.request().promise;
	await s.emit("input", Object.defineProperty({}, "source", { get: stale }));
	assert.equal(s.notes.length, 1);
	s.ctx.sessionManager.getSessionFile = stale;
	await s.start("a");
	const other = w.session();
	other.ctx.sessionManager.getSessionId = stale;
	await other.request().promise;
	assert.equal(w.used(), 1);
});

test("typing ends a wait between two tries, and a session started again takes slots again", async (t) => {
	const w = world(t, 1);
	const busy = w.session();
	await busy.request().promise;
	const s = w.session({ pollMs: 60_000 });
	const wait = s.request();
	await until("in line", () => s.statuses.length === 1);
	await s.type("go", "interactive", "steer");
	await wait.promise;
	await s.emit("session_shutdown");
	await s.emit("session_start");
	await s.type("again");
	await s.request().promise;
	assert.equal(w.used(), 2);
});

test("herdr that cannot tell gives no reserved slot, and the command says how to call it", (t) => {
	const w = world(t, 1);
	const env = { ...w.env, HERDR_PANE_ID: "w1:p1" }; // the fake herdr has no agent list to print
	assert.equal(agentTurn({ pid: process.pid, id: "x" }, { main: true }, env).state, "taken");
	const script = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));
	const bad = spawnSync("node", ["--experimental-strip-types", script, "agent", "take", "--nope"], { env, encoding: "utf8" });
	assert.equal(bad.status, 2);
	assert.match(bad.stderr, /usage:/);
});

test("PIBBI_AGENT_SLOTS=off registers nothing", () => {
	agentSlots({ on: () => assert.fail("registered") } as any, { env: { PIBBI_AGENT_SLOTS: "off" } });
});

test("an agent that has waited 10 minutes goes first", (t) => {
	const w = world(t, 1);
	const holder = { pid: process.pid, id: "holder" };
	const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));
	const [old, fresh] = [{ pid: process.pid, id: "old" }, { pid: process.pid, id: "fresh" }];
	assert.equal(agentTurn(holder, {}, w.env, at(0)).state, "taken");
	assert.equal(agentTurn(old, {}, w.env, at(0)).state, "wait");
	for (let minute = 1; minute <= 10; minute++) assert.equal(agentTurn(old, {}, w.env, at(minute)).state, "wait");
	assert.deepEqual(agentTurn(fresh, {}, w.env, at(10)), { state: "wait", ahead: 1 });
	agentDone(holder, w.env);
	assert.equal(agentTurn(fresh, {}, w.env, at(10)).state, "wait");
	assert.equal(agentTurn(old, {}, w.env, at(10)).state, "taken");
});

test("every agent definition that limits its extensions loads this one", () => {
	const agents = fileURLToPath(new URL("../agents", import.meta.url));
	for (const file of readdirSync(agents).filter((name) => name.endsWith(".md"))) {
		const list = /^extensions:\s*(.*)$/m.exec(readFileSync(join(agents, file), "utf8"))?.[1];
		if (list !== undefined && list !== "true") assert.match(list, /\bagent-slots\b/, file);
	}
});

/** The world's checkout is acme/one, where #5 is a spec: it has the open ticket #6. */
function withSpec(dir: string) {
	for (const args of [["init", "-q"], ["remote", "add", "origin", "git@github.com:acme/one.git"]])
		assert.equal(spawnSync("git", args, { cwd: join(dir, "work") }).status, 0);
	const issue = { title: "", labels: ["ready-for-agent"], createdAt: "2026-01-01T00:00:00Z", priority: null, parent: null, blockedBy: [], started: false };
	const parent = { repo: "acme/one", number: 5, open: true, labels: ["ready-for-agent"], priority: null };
	const work = { repo: "acme/one", priorityField: false, issues: [{ ...issue, number: 5 }, { ...issue, number: 6, parent }] };
	mkdirSync(join(dir, "state", "slots", "order"), { recursive: true });
	writeFileSync(join(dir, "state", "slots", "order", "acme_one.json"), JSON.stringify({ at: Date.now(), work }));
}

for (const tool of ["Agent", "verify_gate"]) {
	test(`${tool}: a child that takes a lent agent slot takes its spec's spec slot too`, async (t) => {
		const w = world(t, 2);
		withSpec(w.dir);
		const parent = w.session({ herdr: "spec5-owner" });
		await parent.request().promise;
		assert.equal(status(w.env).spec.used, 0, "a main session needs none");
		await parent.start("a", tool);
		const child = w.session({ mode: "child", parent: parent.file, herdr: "spec5-owner" });
		await child.request().promise;
		assert.equal(w.used(), 1, "the lent one");
		assert.equal(status(w.env).spec.used, 1);
	});

	test(`${tool}: with every spec slot taken, the child of a lending parent waits and holds nothing`, async (t) => {
		const w = world(t, 1);
		withSpec(w.dir);
		assert.equal(claimSpec("acme/one", 9, w.env), undefined);
		const parent = w.session({ herdr: "spec5-owner" });
		await parent.request().promise;
		await parent.start("a", tool);
		const child = w.session({ mode: "child", parent: parent.file, herdr: "spec5-owner" });
		const childWait = child.request();
		await until("the child is in line", () => w.inLine() === 1 && w.used() === 0);
		await sleep(100);
		assert.equal(childWait.done, false);
		releaseSpec("acme/one", 9, w.env);
		await childWait.promise;
		assert.equal(w.used(), 1);
		assert.equal(status(w.env).spec.used, 1);
	});
}
