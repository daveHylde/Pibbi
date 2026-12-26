// The extension that puts `heavy` in front of a session's tests and builds (#781), with a `heavy` and an `npm` of the
// test's own on PATH, in real Pi sessions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { capSettings } from "../extensions/command-cap.ts";
import { unwrapped } from "../extensions/heavy-in-front.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXTENSION = fileURLToPath(new URL("../extensions/heavy-in-front.ts", import.meta.url));
// Registers a bash tool of its own, as in a main session and a normal subagent.
const ROWS = fileURLToPath(new URL("../extensions/tool-rows.ts", import.meta.url));
const dir = tmpDir("heavy-in-front");
process.env.TMPDIR = dir;
const bin = join(dir, "bin");
mkdirSync(bin);
const script = (name: string, body: string) => {
	writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
	chmodSync(join(bin, name), 0o755);
};
const fakeHeavy = () => script("heavy", 'echo "heavy: $*"\nexec "$@"');
script("npm", 'echo "npm ran"');
script("rtk", 'echo "rtk: $*"');
fakeHeavy();
const PATH = `${bin}:${process.env.PATH}`;
process.env.PATH = PATH;
const state = join(dir, "state");
process.env.XDG_STATE_HOME = state;

/** pi-rtk-optimizer's part: its `tool_call` handler leaves this in place of the command. */
const rtk = join(dir, "rtk-rewrites.ts");
writeFileSync(
	rtk,
	`export default (pi) => pi.on("tool_call", (event) => {
	if (event.toolName === "bash") event.input.command = event.input.command.replace(/^npm test$/, "export RTK_DB_PATH='/tmp/rtk/history.db'; rtk npm test");
});`,
);

/** What the bash tool said when the model called it in a session with these extensions. */
async function bash(command: string, { extensions = [], settings = {}, timeout, brokenSettings = false }: { extensions?: string[]; settings?: Record<string, unknown>; timeout?: number; brokenSettings?: boolean } = {}) {
	const settingsManager = SettingsManager.inMemory(settings);
	const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true });
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
	await session.bindExtensions({ mode: "print" });
	const faux = fauxProvider({ provider: `faux${Math.random().toString(36).slice(2, 8)}` });
	session.modelRuntime.registerNativeProvider(faux.provider);
	await session.setModel(faux.getModel());
	faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command, ...(timeout && { timeout }), reasoning: "test" }), { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
	const shown: string[] = [];
	session.subscribe((event: any) => {
		if (event.type === "tool_execution_start") shown.push(event.args.command);
	});
	if (brokenSettings) {
		const read = settingsManager.getGlobalSettings.bind(settingsManager);
		settingsManager.getGlobalSettings = () => Object.defineProperty(read(), "pibbi", { get: () => assert.fail("broken settings") });
	}
	await session.prompt("go");
	const result: any = session.messages.find((m: any) => m.role === "toolResult");
	const call: any = session.messages.flatMap((m: any) => (m.role === "assistant" ? m.content : [])).find((c: any) => c.type === "toolCall");
	const bang = async (typed: string) => (await session.executeBash(typed)).output.trim();
	const typedByUser = await bang("npm test");
	session.dispose();
	return { output: result.content.map((c: any) => c.text).join("").trim(), shown, asked: call.arguments.command, typedByUser };
}

test("Pi's loader loads the extension, which puts the rewrite in the bash tool", { timeout: 60_000 }, () => {
	const load = `
		import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
		const [dir, extension] = process.argv.slice(1);
		const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: SettingsManager.inMemory(), noExtensions: true, additionalExtensionPaths: [extension], noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true });
		await loader.reload();
		const { errors } = loader.getExtensions();
		console.log(errors.length, typeof globalThis[Symbol.for("pibbi.command-cap")]?.rewrite);`;
	// In a process without coverage: jiti compiles the extension's imports itself, and its offsets would spoil theirs.
	const env = { ...process.env, NODE_V8_COVERAGE: undefined, JITI_FS_CACHE: "false" };
	const result = spawnSync(process.execPath, ["--input-type=module", "-e", load, "--", dir, EXTENSION], { cwd: ROOT, env, encoding: "utf8", timeout: 50_000 });
	assert.equal(result.stdout, "0 function\n", result.stderr);
});

// The sessions below have the module imported here, as the one above has Pi's copy. An `isolated` subagent is stood in
// for by a session that loads no extensions; none of these is a real subagent.
test("a session with no extensions loaded, as an isolated subagent's, gets heavy, and the tool row keeps the command", { timeout: 60_000 }, async () => {
	const { output, shown } = await bash("npm test");
	assert.equal(output, "heavy: npm test\nnpm ran");
	assert.deepEqual(shown, ["npm test"]);
	assert.equal((await bash("echo npm test")).output, "npm test");
});

test("RTK's rewrite ends up under heavy exactly once", { timeout: 60_000 }, async () => {
	assert.equal((await bash("npm test", { extensions: [rtk] })).output, "heavy: rtk npm test\nrtk: npm test");
});

test("tool-rows' bash tool does too, with RTK before or after", { timeout: 60_000 }, async () => {
	assert.equal((await bash("npm test", { extensions: [ROWS] })).output, "heavy: npm test\nnpm ran");
	for (const extensions of [[rtk, ROWS], [ROWS, rtk]])
		assert.equal((await bash("npm test", { extensions })).output, "heavy: rtk npm test\nrtk: npm test", extensions.join(" "));
});

test("the call keeps the command as typed, and a ! command runs as typed", { timeout: 60_000 }, async () => {
	const { asked, typedByUser } = await bash("npm test");
	assert.deepEqual([asked, typedByUser], ["npm test", "npm ran"]);
});

test("settings that cannot be read do not stop the command", { timeout: 60_000 }, async () => {
	assert.equal((await bash("npm test", { brokenSettings: true })).output, "npm ran");
});

test("a timeout on a command that got heavy says that it counted the wait", { timeout: 60_000 }, async () => {
	const note = /the timeout counted the wait for a slot too.*`timeout 600 npm test`/;
	for (const extensions of [[], [ROWS]]) {
		assert.match((await bash("sleep 3 && npm test", { extensions, timeout: 1 })).output, note);
		assert.doesNotMatch((await bash("sleep 3 && echo done", { extensions, timeout: 1 })).output, note);
		assert.doesNotMatch((await bash("sleep 3 && heavy npm test", { extensions, timeout: 1 })).output, note);
	}
});

test("turned off, or without heavy on PATH, the command runs as typed", { timeout: 60_000 }, async () => {
	assert.equal((await bash("npm test", { settings: { pibbi: { heavyInFront: false } } })).output, "npm ran");
	rmSync(join(bin, "heavy"));
	process.env.PATH = `${bin}:/usr/bin:/bin`; // without the machine's own heavy
	try {
		assert.equal((await bash("npm test")).output, "npm ran");
	} finally {
		process.env.PATH = PATH;
		fakeHeavy();
	}
});

// The sandbox drops where the user's systemd listens.
process.env.XDG_RUNTIME_DIR = `/run/user/${process.getuid!()}`;
process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${process.env.XDG_RUNTIME_DIR}/bus`;
const scopes = spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"]).status === 0;

test("a busy command without heavy is logged by its program, without its arguments", { timeout: 60_000, skip: !scopes }, async () => {
	Object.assign(capSettings, { self: "/user.slice/pibbi-test.scope" });
	Object.assign(unwrapped, { seconds: 1, cores: 0.3, period: 100 });
	script("load-gen", 'end=$(($(date +%s%N) + 2000000000)); while [ "$(date +%s%N)" -lt $end ]; do :; done');
	const log = join(state, "heavy", "unwrapped.jsonl");
	await bash("sleep 2");
	assert.equal(existsSync(log), false, "a waiting command uses no cores");
	await bash("load-gen --key s3cret");
	const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(lines.map((l) => [l.programs, l.cwd, l.seconds, l.cores > 0.3]), [[["load-gen"], dir, 2, true]]);
	assert.doesNotMatch(readFileSync(log, "utf8"), /s3cret/);
});
