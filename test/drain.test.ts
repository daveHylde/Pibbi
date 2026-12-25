/**
 * The drain extension driven by a fake host, its marks written and read back as restart.sh would.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import drain, { CARRY_ON, REFUSAL } from "../extensions/drain.ts";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

const REGISTRY = Symbol.for("pi-subagents:manager");
const hosts: Array<() => void> = [];
after(() => {
	for (const stop of hosts) stop();
	delete (globalThis as Record<symbol, unknown>)[REGISTRY];
});

const SESSION = "/sessions/a.jsonl";
/** A pid no process has. */
const gonePid = () => spawnSync("true").pid!;
const tick = () => new Promise((r) => setTimeout(r, 60));

function host({ hasUI = true, root = tmpDir("drain-") } = {}) {
	const dir = join(root, "pibbi", "drain");
	mkdirSync(dir, { recursive: true });
	const facts = { idle: true };
	const sent: Array<[string, unknown]> = [];
	const handlers = new Map<string, (e: unknown, ctx: unknown) => any>();
	const bus = new Map<string, (d: unknown) => void>();
	const guards = fired();
	drain(
		{
			on: (name: string, h: any) => handlers.set(name, h),
			events: { on: (name: string, h: any) => (bus.set(name, h), () => bus.delete(name)), emit: guards.emit },
			sendUserMessage: (text: string, options: unknown) => sent.push([text, options]),
		} as any,
		{ env: { XDG_STATE_HOME: root }, intervalMs: 10 },
	);
	const ctx = { hasUI, isIdle: () => facts.idle, hasPendingMessages: () => false, sessionManager: { getSessionFile: () => SESSION } };
	const fire = (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx);
	hosts.push(() => fire("session_shutdown"));
	const file = join(dir, "owner.json");
	const mark = (change: object = {}) =>
		writeFileSync(file, JSON.stringify({ name: "owner", pid: process.pid, sessionFile: SESSION, since: Date.now(), expires: Date.now() + 60_000, carryOn: false, ...change }));
	return {
		guards,
		root,
		facts,
		sent,
		fire,
		file,
		mark,
		emit: (name: string) => bus.get(name)?.({}),
		call: (toolName = "Agent") => fire("tool_call", { toolName }) as { block: boolean; reason: string } | undefined,
		carryOn: () => JSON.parse(readFileSync(file, "utf8")).carryOn as boolean,
	};
}

test("a drained session is refused a new subagent or workflow and told to end its turn; other tools run", () => {
	const s = host();
	s.fire("session_start");
	assert.equal(s.call(), undefined);
	s.mark();
	for (const tool of ["Agent", "SubagentWorkflow"]) assert.deepEqual(s.call(tool), { block: true, reason: REFUSAL });
	assert.match(REFUSAL, /end your turn.*carry on by yourself/s);
	assert.deepEqual(s.guards.take(), ["drain", "drain"], "one event per refusal, none for a call let through");
	for (const tool of ["bash", "get_subagent_result", "steer_subagent"]) assert.equal(s.call(tool), undefined);
	assert.equal(s.carryOn(), true, "it was refused one");
});

test("a running subagent starts subagents of its own", () => {
	const parent = host();
	parent.fire("session_start");
	parent.mark();
	const child = host({ hasUI: false, root: parent.root });
	child.fire("session_start");
	assert.equal(child.call(), undefined);
});

test("a drain that is called off, expired, or for another process or conversation refuses nothing", () => {
	const s = host();
	s.fire("session_start");
	rmSync(join(s.file, ".."), { recursive: true });
	assert.equal(s.call(), undefined, "no drain was ever asked");
	mkdirSync(join(s.file, ".."));
	writeFileSync(join(s.file, "..", "torn.json"), "{"); // a mark half written by a crashed command
	for (const change of [{ expires: Date.now() - 1 }, { pid: 1 }, { sessionFile: "/other.jsonl" }]) {
		s.mark(change);
		assert.equal(s.call(), undefined, JSON.stringify(change));
	}
});

test("carryOn: a turn, running subagents or one finishing since the drain was asked; an idle session stays false", async () => {
	const s = host();
	s.fire("session_start");
	const asked = async (act: () => void) => {
		await tick();
		s.mark();
		await tick();
		act();
		s.emit("pibbi:quitting");
		return s.carryOn();
	};
	s.fire("agent_settled"); // work before the drain was asked does not count
	assert.equal(await asked(() => {}), false);
	assert.equal(await asked(() => s.fire("agent_start")), true);
	assert.equal(await asked(() => s.emit("subagents:completed")), true);
	assert.equal(await asked(() => s.emit("subagents:failed")), true);
	s.facts.idle = false;
	assert.equal(await asked(() => {}), true, "in a turn");
	s.facts.idle = true;
	(globalThis as Record<symbol, unknown>)[REGISTRY] = { hasRunning: () => true };
	try {
		assert.equal(await asked(() => {}), true, "subagents running");
	} finally {
		delete (globalThis as Record<symbol, unknown>)[REGISTRY];
	}
});

test("carryOn that restart.sh's refresh overwrote is noted again, whatever the clock says; a later drain starts afresh", async () => {
	const s = host();
	s.fire("session_start");
	const since = Date.now() + 60_000; // its clock is ahead, so no work counts as later than the drain
	s.mark({ since });
	s.call();
	assert.equal(s.carryOn(), true);
	s.mark({ since });
	await tick();
	assert.equal(s.carryOn(), true);
	s.mark({ since: since + 1 });
	await tick();
	assert.equal(s.carryOn(), false);
});

test("carryOn is written into the mark itself, so a mark removed between the read and the write is not brought back", () => {
	const s = host();
	s.fire("session_start");
	s.mark();
	const ino = statSync(s.file).ino;
	s.emit("pibbi:quitting"); // not in a turn, nothing running: nothing to carry on
	s.facts.idle = false;
	s.emit("pibbi:quitting");
	assert.equal(s.carryOn(), true);
	assert.equal(statSync(s.file).ino, ino, "no temp file renamed over it");

	s.facts.idle = true;
	s.mark();
	// Asked between the read and the write: the drain is called off right then.
	(globalThis as Record<symbol, unknown>)[REGISTRY] = { hasRunning: () => (rmSync(s.file, { force: true }), true) };
	try {
		s.emit("pibbi:quitting");
	} finally {
		delete (globalThis as Record<symbol, unknown>)[REGISTRY];
	}
	assert.deepEqual(readdirSync(join(s.file, "..")), []);
});

test("a carryOn that cannot be written is written at a later look", { skip: process.getuid?.() === 0 }, () => {
	const s = host();
	s.fire("session_start");
	s.mark();
	chmodSync(s.file, 0o444);
	assert.equal(s.call()?.block, true);
	assert.equal(s.carryOn(), false);
	chmodSync(s.file, 0o644);
	s.emit("pibbi:quitting");
	assert.equal(s.carryOn(), true);
});

test("the resumed conversation takes the mark once: removed, then one message, and none for an idle or expired one", async () => {
	const s = host();
	s.mark({ pid: gonePid(), carryOn: true });
	s.fire("session_start");
	await tick();
	assert.deepEqual(s.sent, [[CARRY_ON, undefined]]);
	assert.deepEqual(s.guards.take(), ["drain-carry-on"]);
	assert.equal(existsSync(s.file), false);
	const again = host({ root: s.root });
	again.fire("session_start");
	await tick();
	assert.deepEqual(again.sent, []);

	for (const change of [{ carryOn: false }, { carryOn: true, expires: Date.now() - 1 }]) {
		const quiet = host();
		quiet.mark({ pid: gonePid(), ...change });
		quiet.fire("session_start");
		await tick();
		assert.deepEqual(quiet.sent, [], JSON.stringify(change));
		assert.equal(existsSync(quiet.file), false);
	}
});

test("a mark whose process still runs, or of another conversation, is left alone; a busy session gets it once idle", async () => {
	for (const change of [{ pid: 1 }, { pid: gonePid(), sessionFile: "/other.jsonl" }]) {
		const s = host();
		s.mark({ carryOn: true, ...change });
		s.fire("session_start");
		await tick();
		assert.deepEqual(s.sent, [], JSON.stringify(change));
		assert.equal(existsSync(s.file), true);
	}
	const busy = host();
	busy.facts.idle = false;
	busy.mark({ pid: gonePid(), carryOn: true });
	busy.fire("session_start");
	await tick();
	assert.deepEqual(busy.sent, [], "nothing is queued in a busy session");
	busy.facts.idle = true;
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual(busy.sent, [[CARRY_ON, undefined]]);
});

test("a mark that cannot be removed sends no message, so none is ever sent twice", { skip: process.getuid?.() === 0 }, async () => {
	const h = host();
	h.mark({ pid: gonePid(), carryOn: true });
	chmodSync(join(h.root, "pibbi", "drain"), 0o555);
	h.fire("session_start");
	await tick();
	chmodSync(join(h.root, "pibbi", "drain"), 0o755);
	assert.equal(existsSync(h.file), true);
	assert.deepEqual(h.sent, []);
});
