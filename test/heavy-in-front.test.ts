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

const EXTENSION = fileURLToPath(new URL("../extensions/heavy-in-front.ts", import.meta.url));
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

/** What the bash tool said when the model called it in a session with these extensions; none is an `isolated` subagent. */
async function bash(command: string, { extensions = [EXTENSION], settings = {} }: { extensions?: string[]; settings?: Record<string, unknown> } = {}) {
	const settingsManager = SettingsManager.inMemory(settings);
	const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true });
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
	await session.bindExtensions({ mode: "print" });
	const faux = fauxProvider({ provider: `faux${Math.random().toString(36).slice(2, 8)}` });
	session.modelRuntime.registerNativeProvider(faux.provider);
	await session.setModel(faux.getModel());
	faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
	const shown: string[] = [];
	session.subscribe((event: any) => {
		if (event.type === "tool_execution_start") shown.push(event.args.command);
	});
	await session.prompt("go");
	const result: any = session.messages.find((m: any) => m.role === "toolResult");
	session.dispose();
	return { output: result.content.map((c: any) => c.text).join("").trim(), shown };
}

test("a test or build runs through heavy, and the tool row keeps the command as typed", { timeout: 60_000 }, async () => {
	const { output, shown } = await bash("npm test");
	assert.equal(output, "heavy: npm test\nnpm ran");
	assert.deepEqual(shown, ["npm test"]);
});

test("an isolated subagent's command does too, and another command is left alone", { timeout: 60_000 }, async () => {
	assert.equal((await bash("npm test", { extensions: [] })).output, "heavy: npm test\nnpm ran");
	assert.equal((await bash("echo npm test", { extensions: [] })).output, "npm test");
});

test("RTK's rewrite ends up under heavy exactly once, loaded before or after", { timeout: 60_000 }, async () => {
	for (const extensions of [[rtk, EXTENSION], [EXTENSION, rtk]])
		assert.equal((await bash("npm test", { extensions })).output, "heavy: rtk npm test\nrtk: npm test", extensions.join(" "));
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
