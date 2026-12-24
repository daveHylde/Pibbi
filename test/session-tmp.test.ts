/**
 * Session temp folder: the extension driven by a fake host, with real child processes that print their temp
 * directory. The cache directory and the system's temp directory are made-up ones.
 */
import { ROOT, tmpDir } from "./sandbox.ts";

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { createBashTool } from "@earendil-works/pi-coding-agent";

import handoff from "../extensions/handoff.ts";
import sessionTmp, { sessionFolders } from "../extensions/session-tmp.ts";
import { execGroup } from "../extensions/group-exec.ts";
import { startedAt } from "../extensions/wizard/plan.ts";

const HOLDER = Symbol.for("pibbi:session-tmp");
/** Every test is a process of its own as far as the extension knows. */
const freshProcess = () => delete (globalThis as any)[HOLDER];

type Env = Record<string, string | undefined>;

/** A made-up cache directory, and the variables a session starts with. */
function machine(extra: Env = {}) {
	freshProcess();
	const cache = tmpDir("cache-");
	return { cache, root: join(cache, "pibbi", "tmp"), shared: join(cache, "pibbi", "shared"), env: { XDG_CACHE_HOME: cache, ...extra } as Env };
}

/** One instance of the extension, as each session in a process loads its own. */
function instance(env: Env, { hasUI = true } = {}) {
	const handlers = new Map<string, (event: any, ctx: any) => unknown>();
	const notes: string[] = [];
	sessionTmp({ on: (name: string, fn: any) => handlers.set(name, fn) } as any, { env });
	const ctx = (id: string) => ({ hasUI, ui: { notify: (text: string) => notes.push(text) }, sessionManager: { getSessionId: () => id } });
	return {
		notes,
		start: (id: string, reason = "startup") => handlers.get("session_start")!({ reason }, ctx(id)),
		stop: (reason = "quit") => handlers.get("session_shutdown")?.({ reason }, ctx("")),
	};
}

const record = (dir: string) => JSON.parse(readFileSync(join(dir, ".owner.json"), "utf8"));
const printed = (command: string, args: string[], env: Env) => execFileSync(command, args, { env: { PATH: process.env.PATH, ...env } as any, encoding: "utf8" }).trim();

test("a new session gets a folder of its own under the cache directory, private, short, and recording its owner", () => {
	const m = machine();
	instance(m.env, { hasUI: false }).start("s1");
	const dir = m.env.TMPDIR!;
	assert.equal(dirname(dir), m.root);
	assert.equal(basename(dir).length, 6, "a short name, for a Unix socket in it");
	assert.equal(statSync(dir).mode & 0o777, 0o700);
	assert.deepEqual(record(dir), { session: "s1", pid: process.pid, started: startedAt(process.pid) });
	assert.equal(dirname(printed("mktemp", ["-d"], m.env)), dir);
	assert.equal(printed("node", ["-p", "require('node:os').tmpdir()"], m.env), dir);
});

test("a command, a background command, a subagent's command and the verify gate's check all have the session's folder", async () => {
	const m = machine();
	const before = { ...process.env };
	after(() => {
		for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
		Object.assign(process.env, before);
	});
	delete process.env.TMPDIR;
	process.env.XDG_CACHE_HOME = m.cache;
	const main = instance(process.env);
	main.start("main");
	const dir = process.env.TMPDIR!;
	const sub = instance(process.env, { hasUI: false });
	sub.start("subagent");
	sub.stop();
	instance(process.env, { hasUI: false }).start("second subagent");
	assert.equal(process.env.TMPDIR, dir, "a subagent's session does not replace it");

	const script = 'echo "$TMPDIR"; (echo "$TMPDIR") & wait; mktemp -d; node -p "require(\'node:os\').tmpdir()"';
	const result = await createBashTool(ROOT).execute("call", { command: script });
	const [command, background, made, node] = (result.content[0] as { text: string }).text.trim().split("\n");
	assert.deepEqual([command, background, dirname(made), node], [dir, dir, dir, dir]);
	const check = await execGroup("bash", ["-c", 'echo "$TMPDIR"'], { cwd: ROOT, timeout: 30_000 });
	assert.equal(check.stdout.trim(), dir);
});

test("a resumed session gets its earlier folder back, unless another running process has it", async (t) => {
	const m = machine();
	const first = instance(m.env);
	first.start("s1");
	const dir = m.env.TMPDIR!;
	writeFileSync(join(dir, "kept"), "");
	first.stop();

	// A later process: the recorded one is gone.
	writeFileSync(join(dir, ".owner.json"), JSON.stringify({ session: "s1", pid: 2 ** 22 + 1, started: "1" }));
	freshProcess();
	delete m.env.TMPDIR;
	instance(m.env).start("s1", "resume");
	assert.equal(m.env.TMPDIR, dir);
	assert.equal(record(dir).pid, process.pid, "and records its new owner");

	// A reused process number does not count as the recorded process.
	writeFileSync(join(dir, ".owner.json"), JSON.stringify({ session: "s1", pid: process.ppid, started: "1" }));
	freshProcess();
	instance(m.env).start("s1", "resume");
	assert.equal(m.env.TMPDIR, dir);

	const other = spawn("sleep", ["30"]);
	t.after(() => other.kill());
	writeFileSync(join(dir, ".owner.json"), JSON.stringify({ session: "s1", pid: other.pid, started: startedAt(other.pid!) }));
	freshProcess();
	instance(m.env).start("s1", "resume");
	assert.notEqual(m.env.TMPDIR, dir);
	assert.equal(dirname(m.env.TMPDIR!), m.root);
});

test("before any session has had a folder there are none", () => {
	assert.deepEqual(sessionFolders(machine().env), []);
});

test("a folder whose record is missing or cut off is no session's, and no session takes it", () => {
	const m = machine();
	const strays = ["none", "cut"].map((name) => join(m.root, name));
	for (const dir of strays) mkdirSync(dir, { recursive: true });
	writeFileSync(join(strays[1], ".owner.json"), '{"session":"s1",');
	instance(m.env).start("s1");
	assert.equal(dirname(m.env.TMPDIR!), m.root);
	assert.ok(!strays.includes(m.env.TMPDIR!));
	assert.deepEqual(readdirSync(strays[0]), []);
	assert.equal(readFileSync(join(strays[1], ".owner.json"), "utf8"), '{"session":"s1",');
});

test("another session in the same process gets a folder of its own, and going back returns the first one", () => {
	const m = machine();
	const first = instance(m.env);
	first.start("s1");
	const dir = m.env.TMPDIR!;
	first.stop("new");
	const next = instance(m.env);
	next.start("s2", "new");
	assert.notEqual(m.env.TMPDIR, dir);
	assert.ok(existsSync(dir), "the earlier folder stays: its process runs");
	next.stop("resume");
	instance(m.env).start("s1", "resume");
	assert.equal(m.env.TMPDIR, dir);
});

test("when the folder cannot be made the session works with /tmp as before, and says so once", () => {
	const m = machine();
	const file = join(m.cache, "file");
	writeFileSync(file, "");
	m.env.XDG_CACHE_HOME = file;
	const first = instance(m.env);
	first.start("s1");
	assert.equal(m.env.TMPDIR, undefined);
	assert.equal(m.env.NODE_COMPILE_CACHE, undefined);
	first.stop("new");
	const next = instance(m.env);
	// As after a session whose folder was made: the earlier folder is not the new session's.
	m.env.TMPDIR = join(file, "pibbi", "tmp", "abcdef");
	next.start("s2", "new");
	assert.equal(m.env.TMPDIR, undefined);
	assert.equal(first.notes.length + next.notes.length, 1);
	assert.match(first.notes[0], /temp folder.*\/tmp/);
});

test("a TMPDIR someone chose is kept; /tmp and a parent session's folder are replaced", () => {
	const chosen = tmpDir("own-");
	const m = machine({ TMPDIR: chosen });
	instance(m.env).start("s1");
	assert.equal(m.env.TMPDIR, chosen);
	assert.equal(m.env.NODE_COMPILE_CACHE, undefined);
	assert.ok(!existsSync(m.root));

	// A test run inside a session: a directory of its own inside the session's folder.
	freshProcess();
	delete m.env.TMPDIR;
	instance(m.env).start("parent");
	const parent = m.env.TMPDIR!;
	const inside = join(parent, "pibbi-test-1-abcdef");
	freshProcess();
	m.env.TMPDIR = inside;
	instance(m.env).start("nested");
	assert.equal(m.env.TMPDIR, inside);

	for (const given of ["/tmp", "/tmp/", parent]) {
		freshProcess();
		m.env.TMPDIR = given;
		instance(m.env).start(`nested of ${given}`);
		assert.equal(dirname(m.env.TMPDIR!), m.root, given);
		assert.notEqual(m.env.TMPDIR, parent);
	}
});

test("tool caches are written to one shared place by all sessions", () => {
	const m = machine();
	const cached = () => {
		const script = join(tmpDir("script-"), "answer.ts");
		writeFileSync(script, "export const answer: number = 42;\n");
		const jiti = import.meta.resolve("jiti");
		printed(
			"node",
			["--input-type=module", "-e", `import m from "node:module"; m.enableCompileCache(); const { createJiti } = await import("${jiti}"); await createJiti("file:///nowhere/x.js").import(process.argv[1]); await import("${jiti}");`, script],
			// Node writes no compile cache while it collects coverage, which it hands on to child processes by itself.
			{ ...m.env, NODE_V8_COVERAGE: "" },
		);
	};
	const sessions = ["s1", "s2"].map((id) => {
		freshProcess();
		instance(m.env).start(id);
		cached();
		return m.env.TMPDIR!;
	});
	assert.notEqual(sessions[0], sessions[1]);
	assert.equal(m.env.NODE_COMPILE_CACHE, join(m.shared, "node-compile-cache"));
	assert.equal(m.env.NX_NATIVE_FILE_CACHE_DIRECTORY, join(m.shared, "nx-native-cache"));
	assert.ok(readdirSync(join(m.shared, "node-compile-cache")).length);
	assert.equal(readdirSync(join(m.shared, "jiti")).length >= 2, true, "both sessions' scripts");
	for (const dir of sessions) {
		assert.ok(lstatSync(join(dir, "jiti")).isSymbolicLink());
		assert.equal(realpathSync(join(dir, "jiti")), realpathSync(join(m.shared, "jiti")));
		assert.deepEqual(readdirSync(dir).sort(), [".owner.json", "jiti"], "no copy of its own");
	}
});

test("a handoff document is found by the next session, wherever the previous one wrote it", () => {
	const m = machine();
	const systemTmp = tmpDir("system-tmp-");
	const previous = instance(m.env);
	previous.start("previous");
	const written = join(m.env.TMPDIR!, "handoff-in-its-folder.md");
	writeFileSync(written, "");
	writeFileSync(join(systemTmp, "handoff-in-tmp.md"), "");
	previous.stop("new");
	instance(m.env).start("next", "new");

	let complete: (prefix: string) => { label: string }[] | null = () => null;
	handoff({ registerTool: () => {}, on: () => {}, registerCommand: (_name: string, c: any) => (complete = c.getArgumentCompletions) } as any, { env: m.env, systemTmp });
	assert.deepEqual(complete("")!.map((i) => i.label).sort(), [join(systemTmp, "handoff-in-tmp.md"), written].sort());
});
