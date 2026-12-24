/**
 * Usage stats: the recording extension driven by a fake host (events in, stats
 * file lines out) and `/pibbi stats` read from a fixture stats file.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import usageStats, { blockCall, errorDetail, errorReason, maskSecrets, recordGuard, runStats } from "../extensions/usage-stats.ts";
import verifyGate from "../extensions/verify-gate/index.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-stats-"));
	roots.push(dir);
	return dir;
}

/** A fake host: collects `pi.on` handlers and a shared event bus, and fires them like Pi does. */
function host() {
	const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
	const bus = new Map<string, Array<(data: unknown) => void>>();
	const pi = {
		on: (name: string, handler: (event: any, ctx: any) => unknown) => {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
		events: {
			on: (name: string, handler: (data: unknown) => void) => {
				bus.set(name, [...(bus.get(name) ?? []), handler]);
				return () => {};
			},
			emit: (name: string, data: unknown) => {
				for (const handler of bus.get(name) ?? []) handler(data);
			},
		},
		getCommands: () => [
			{ name: "pibbi", source: "extension" },
			{ name: "shippediduda", source: "prompt" },
			{ name: "skill:tdd", source: "skill" },
		],
	};
	let terminal: ((data: string) => unknown) | undefined;
	let editor = "";
	const ctx = {
		hasUI: true,
		cwd: "/repo",
		sessionManager: { getSessionId: () => "s1" },
		ui: {
			onTerminalInput: (handler: (data: string) => unknown) => {
				terminal = handler;
				return () => {};
			},
			getEditorText: () => editor,
		},
	};
	const fire = async (name: string, event: object = {}) => {
		for (const handler of handlers.get(name) ?? []) await handler({ type: name, ...event }, ctx);
	};
	/** The user types `text` into the editor and presses Enter. */
	const submit = (text: string) => {
		editor = text;
		terminal?.("\r");
	};
	return { pi, fire, submit, emit: pi.events.emit };
}

test("fed events become one compact stats line each, with no payload content but a failing call's detail and error", async () => {
	const agentDir = tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const child = join(agentDir, "child.jsonl");
	const call = (name: string) => JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "x", name, arguments: { path: "/secret/file" } }] } });
	writeFileSync(child, [call("read"), call("write"), call("edit"), call("bash"), call("edit"), call("write")].join("\n") + "\n");

	const { pi, fire, submit, emit } = host();
	usageStats(pi as any);
	await fire("session_start", { reason: "startup" });
	await fire("tool_call", { toolName: "read", input: { path: "/home/u/.agents/skills/tdd/SKILL.md" } });
	await fire("tool_call", { toolName: "bash", input: { command: "echo secret-token" } });
	await fire("tool_result", { toolName: "bash", input: { command: "false" }, content: [{ type: "text", text: "boom\n\nCommand exited with code 1" }], isError: true });
	await fire("input", { text: "/skill:grilling secret plan", source: "interactive" });
	await fire("input", { text: "/shippediduda secret-arg", source: "interactive" });
	await fire("input", { text: "plain secret prompt", source: "interactive" });
	submit("/pibbi doctor secret");
	submit("/shippediduda"); // a prompt template: counted once, by the input event
	await fire("session_compact", {});
	await fire("tool_result", { toolName: "handoff_session", input: { path: "/tmp/secret.md" }, content: [], isError: false, details: { handedOff: true } });
	// A refused handoff (no doc) is a normal result too, but nothing was handed off.
	await fire("tool_result", { toolName: "handoff_session", input: {}, content: [], isError: false, details: {} });
	emit("pibbi:usage", { kind: "verdict", name: "passed" });
	emit("pibbi:usage", { kind: "task_done", name: "passed" });
	emit("subagents:completed", { type: "general-purpose", sessionFile: child, result: "secret result" });

	const text = readFileSync(join(agentDir, "pibbi-stats.jsonl"), "utf8");
	assert.doesNotMatch(text, /secret/);
	const lines = text.trim().split("\n").map((line) => JSON.parse(line));
	for (const line of lines) {
		assert.match(line.ts, /^\d{4}-\d\d-\d\dT/);
		assert.equal(line.session, "s1");
	}
	assert.deepEqual(
		lines.map(({ ts: _ts, session: _session, ...rest }) => rest),
		[
			{ kind: "tool", name: "read" },
			{ kind: "skill", name: "tdd" },
			{ kind: "tool", name: "bash" },
			{ kind: "tool_error", name: "bash", detail: "false", error: "boom Command exited with code 1" },
			{ kind: "skill", name: "grilling" },
			{ kind: "command", name: "shippediduda" },
			{ kind: "command", name: "pibbi" },
			{ kind: "compaction", name: "session" },
			{ kind: "handoff", name: "handoff_session" },
			{ kind: "verdict", name: "passed" },
			{ kind: "task_done", name: "passed" },
			{ kind: "subagent_writes", name: "general-purpose", count: 4 },
		],
	);
});

test("a task_done that left no diff is recorded as its outcome", async () => {
	const agentDir = tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const { pi, fire } = host();
	const tools = new Map<string, any>();
	const gateHandlers = new Map<string, (event: any, ctx: any) => unknown>();
	usageStats(pi as any);
	verifyGate({
		...pi,
		on: (name: string, handler: any) => gateHandlers.set(name, handler),
		registerTool: (tool: any) => tools.set(tool.name, tool),
		registerCommand: () => {},
		registerMessageRenderer: () => {},
		sendMessage: () => {},
		exec: async () => ({ code: 128, stdout: "", stderr: "not a git repository" }),
	} as any);
	await fire("session_start", {});
	await tools.get("task_done").execute();
	await gateHandlers.get("agent_settled")!({}, { hasUI: true, isIdle: () => true, hasPendingMessages: () => false, ui: { setStatus: () => {}, notify: () => {} } });
	const lines = readFileSync(join(agentDir, "pibbi-stats.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(lines.map((l) => [l.kind, l.name]), [["task_done", "no diff"]]);
});

test("a findings event keeps its repo and each finding's reviewer and short text, capped; malformed ones are dropped", async () => {
	const agentDir = tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const { pi, fire, emit } = host();
	usageStats(pi as any);
	await fire("session_start", {});
	const long = `a.ts:1 — ${"x".repeat(500)}`;
	emit("pibbi:usage", { kind: "findings", name: "Pibbi", findings: [{ reviewer: "SpecReviewer", text: "a.ts:1 — missing flag" }, { reviewer: "StandardsReviewer", text: long }, { reviewer: 3, text: "bad" }, "bad"] });
	emit("pibbi:usage", { kind: "findings", name: "Pibbi", findings: "not a list" });
	emit("pibbi:usage", { kind: "findings", name: "Pibbi", findings: Array.from({ length: 40 }, (_, i) => ({ reviewer: "CombinedReviewer", text: `f${i}` })) });
	const lines = readFileSync(join(agentDir, "pibbi-stats.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(lines[0].findings, [
		{ reviewer: "SpecReviewer", text: "a.ts:1 — missing flag" },
		{ reviewer: "StandardsReviewer", text: `${long.slice(0, 199)}…` },
	]);
	assert.deepEqual(lines[1], { ts: lines[1].ts, session: "s1", kind: "findings", name: "Pibbi" });
	assert.equal(lines[2].findings.length, 20);
});

test("recording never throws when the stats file cannot be written", async () => {
	const blocker = join(tempDir(), "not-a-dir");
	writeFileSync(blocker, "");
	process.env.PI_CODING_AGENT_DIR = blocker; // the stats file would live under a regular file
	const { pi, fire, emit } = host();
	usageStats(pi as any);
	await fire("session_start", {});
	await fire("tool_call", { toolName: "bash", input: { command: "ls" } });
	await fire("tool_result", { toolName: "bash", input: {}, content: [], isError: true });
	emit("pibbi:usage", { kind: "verdict", name: "passed" });
	emit("subagents:completed", { type: "general-purpose", sessionFile: join(blocker, "missing.jsonl") });
});

const NOW = Date.parse("2026-12-06T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function fixture(): string {
	const file = join(tempDir(), "pibbi-stats.jsonl");
	const at = (days: number) => new Date(NOW - days * DAY).toISOString();
	const line = (days: number, session: string, kind: string, name: string, count?: number) => JSON.stringify({ ts: at(days), session, kind, name, ...(count === undefined ? {} : { count }) });
	writeFileSync(
		file,
		[
			line(1, "a", "tool", "read"),
			line(1, "a", "tool", "bash"),
			line(1, "a", "tool_error", "bash"),
			line(1, "a", "tool_error", "bash"),
			line(2, "b", "tool_error", "edit"),
			line(1, "a", "skill", "tdd"),
			line(1, "a", "command", "pibbi"),
			line(1, "a", "verdict", "passed"),
			line(2, "b", "verdict", "passed"),
			line(2, "b", "verdict", "not verified"),
			line(1, "a", "task_done", "passed"),
			line(1, "a", "subagent_writes", "general-purpose", 2),
			line(1, "a", "subagent_writes", "general-purpose", 3),
			line(2, "b", "subagent_writes", "general-purpose", 3),
			line(2, "c", "subagent_writes", "Explore", 9),
			line(90, "old", "tool", "grep"),
			line(90, "old", "subagent_writes", "general-purpose", 20),
			"not json",
		].join("\n") + "\n",
	);
	return file;
}

const inventory = { skills: ["tdd", "grilling"], tools: ["read", "bash", "grep", "edit"], commands: ["pibbi", "verify"] };

test("/pibbi stats reports zero-use items, top errors, verdicts and general-purpose writers", () => {
	const report = runStats({ args: "", file: fixture(), inventory, now: NOW });
	assert.match(report, /Zero-use skills: grilling/);
	assert.match(report, /Zero-use tools: edit, grep/); // grep's only use is 90 days old
	assert.match(report, /Zero-use commands: verify/);
	assert.match(report, /Top tool errors: bash 2, edit 1/);
	assert.match(report, /Gate verdicts: passed 2, not verified 1/);
	assert.match(report, /general-purpose subagents made more than 3 writes: a \(5\)/);
	assert.doesNotMatch(report, /\bb \(3\)|old|\bc \(/);
});

test("/pibbi stats shows every skill, tool and command's last-used date, never-used and oldest first", () => {
	const report = runStats({ args: "7", file: fixture(), inventory, now: NOW });
	assert.match(report, /^Last used skills: grilling never, tdd 2026-12-05$/m);
	// grep's last use lies outside the window and still shows
	assert.match(report, /^Last used tools: edit never, grep 2026-09-07, bash 2026-12-05, read 2026-12-05$/m);
	assert.match(report, /^Last used commands: verify never, pibbi 2026-12-05$/m);
});

test("/pibbi stats counts gate verdicts and task_done outcomes per session", () => {
	const report = runStats({ args: "", file: fixture(), inventory, now: NOW });
	assert.match(report, /^Outcomes per session:\n {2}a: verdicts passed 1; task_done passed 1\n {2}b: verdicts not verified 1, passed 1; task_done none$/m);
});

test("/pibbi stats only reports: the stats file and its directory are untouched", () => {
	const file = fixture();
	const dir = dirname(file);
	const before = { files: readdirSync(dir), text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs };
	for (const args of ["", "1", "120", "soon"]) runStats({ args, file, inventory, now: NOW });
	assert.deepEqual({ files: readdirSync(dir), text: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs }, before);

	const empty = tempDir();
	runStats({ args: "", file: join(empty, "pibbi-stats.jsonl"), inventory, now: NOW });
	assert.deepEqual(readdirSync(empty), []);
});

test("/pibbi stats defaults to the last 60 days", () => {
	const file = join(tempDir(), "pibbi-stats.jsonl");
	const at = (days: number) => JSON.stringify({ ts: new Date(NOW - days * DAY).toISOString(), session: "s", kind: "tool", name: days === 59 ? "read" : "bash" });
	writeFileSync(file, `${at(59)}\n${at(61)}\n`);
	const report = runStats({ args: "", file, inventory, now: NOW });
	assert.match(report, /last 60 days \(1 events\)/);
	assert.match(report, /Zero-use tools: bash, edit, grep$/m);
});

test("/pibbi stats [days] widens the window", () => {
	const report = runStats({ args: "120", file: fixture(), inventory, now: NOW });
	assert.match(report, /last 120 days/);
	assert.match(report, /Zero-use tools: edit$/m);
	assert.match(report, /old \(20\)/);
});

test("/pibbi stats with no stats file says so; a bad argument prints usage", () => {
	assert.match(runStats({ args: "", file: join(tempDir(), "none.jsonl"), inventory, now: NOW }), /No usage recorded/);
	assert.match(runStats({ args: "soon", file: fixture(), inventory, now: NOW }), /Usage: \/pibbi stats/);
});

test("a tool_error detail is the command, else the first string field, else JSON, one-spaced and cut to 100 characters", () => {
	assert.equal(errorDetail({ command: "bun  run\n test", timeout: 60 }), "bun run test");
	assert.equal(errorDetail({ limit: 5, path: "src/a.ts" }), "src/a.ts");
	assert.equal(errorDetail({ edits: [{ oldText: "x" }] }), '{"edits":[{"oldText":"x"}]}');
	assert.equal(errorDetail(undefined), "null");
	assert.equal(errorDetail({ command: "x".repeat(150) }).length, 100);
	assert.equal(errorDetail({ size: 1n }), "");
});

test("a tool_error detail masks every listed secret shape, before the cut", () => {
	const cases: Array<[string, string]> = [
		["curl -H 'Authorization: Bearer abc.def'", "curl -H 'Authorization: Bearer ***'"],
		["git clone https://dave:hunter2@github.com/x/y", "git clone https://dave:***@github.com/x/y"],
		["echo ghp_abc123", "echo ghp_***"],
		["echo gho_abc123", "echo gho_***"],
		["echo ghs_abc123", "echo ghs_***"],
		["echo github_pat_11AB_cd", "echo github_pat_***"],
		["echo sk-proj-abc123", "echo sk-***"],
		["echo xoxb-123-abc", "echo xox***"],
		["true; GITHUB_TOKEN=t1 gh pr list", "true; GITHUB_TOKEN=*** gh pr list"],
		["true; DB_PASSWORD='a b' run", "true; DB_PASSWORD=*** run"],
		["true; client_secret=\"s 1\" run", "true; client_secret=*** run"],
		["run --api-key=k1", "run --api-key=***"],
		["mysql -u root -phunter2 db", "mysql -u root -p*** db"],
		["login --password hunter2", "login --password ***"],
		["login --Password=hunter2", "login --Password=***"],
		['psql --password "a b" db', "psql --password *** db"],
		["mysql -p'my pass' db", "mysql -p*** db"],
		["-phunter2 at start", "-p*** at start"],
	];
	for (const [input, masked] of cases) assert.equal(errorDetail({ command: input }), masked, input);
	// Masked before the cut: a secret straddling character 100 leaves no prefix of itself behind.
	const detail = errorDetail({ command: `${"x".repeat(94)} TOKEN=abcdefghij` });
	assert.equal(detail, `${"x".repeat(94)} TOKEN`);
	assert.doesNotMatch(detail, /abc/);
	assert.equal(errorDetail({ command: "bun run test -p 8080 --filter x" }), "bun run test -p 8080 --filter x");
});

const masksTo = (cases: Array<[string, string]>) => {
	for (const [input, masked] of cases) assert.equal(errorDetail({ command: input }), masked, input);
};

test("a JSON quoted key with a double-quoted value is masked, spaces and all", () => {
	masksTo([
		['{"password": "a b c", "user": "x"}', '{"password": ***, "user": "x"}'],
		['{"token":"t1","n":1}', '{"token":***,"n":1}'],
		['{"token": "Bearer abc.def", "n": 1}', '{"token": ***, "n": 1}'],
	]);
	assert.equal(errorDetail({ a: { password: "p w" } }), '{"a":{"password":***}}');
});

test("a value with escaped quotes inside is masked whole", () => {
	masksTo([[String.raw`{"secret": "a\"b c", "n": 1}`, '{"secret": ***, "n": 1}']]);
});

test("JSON with escaped quotes, as inside another string, is masked", () => {
	masksTo([
		[String.raw`curl -d "{\"password\": \"a b\", \"n\": 1}"`, String.raw`curl -d "{\"password\": ***, \"n\": 1}"`],
		[String.raw`{\"token\":\"a\\\"b c\"}`, String.raw`{\"token\":***}`],
	]);
});

test("a single-quoted key and value are masked", () => {
	masksTo([
		["{'password': 'a b', 'n': 1}", "{'password': ***, 'n': 1}"],
		["password: 'it''s secret' # x", "password: *** # x"],
	]);
});

test("a quoted value that never closes is masked to the end of its line", () => {
	assert.equal(errorReason([{ type: "text", text: 'password: "a b c\nfailed' }]), "password: *** failed");
});

test("a quote after a colon does not hide a later command's secret from its mask", () => {
	const spaced = "zq7 wv8";
	const shapes: Array<(quote: (text: string) => string, value: string) => string> = [
		(quote, value) => `X_TOKEN=${quote(value)} run`,
		(quote, value) => `psql --password ${quote(value)} db`,
		(quote, value) => `mysql -p${quote(value)} db`,
		(quote) => `curl -H ${quote("Bearer zq7wv8")}`,
		(quote) => `git clone ${quote("https://u:zq7wv8@host/r")}`,
	];
	const quotes: Array<[(text: string) => string, string]> = [
		[(text) => `"${text}"`, spaced],
		[(text) => `'${text}'`, spaced],
		[(text) => text, "zq7wv8"],
	];
	for (const before of ["'key:'", `"token:"`, "'key: '", `"token: "`, `'"key":'`])
		for (const shape of shapes)
			for (const [quote, value] of quotes) {
				const command = `grep ${before} f; ${shape(quote, value)}`;
				assert.doesNotMatch(maskSecrets(command), /zq7|wv8/, command);
			}
});

test("a command secret that ends a JSON string hides it and the next key's value", () => {
	const commands = [
		"curl -H Authorization: Bearer zq7wv8",
		"X_KEY=zq7wv8",
		"psql --password zq7wv8",
		"psql --password=zq7wv8",
		"mysql -pzq7wv8",
		"git clone https://u:zq7wv8@host/r",
	];
	const escaped = (json: string) => JSON.stringify(json).slice(1, -1);
	for (const command of commands) {
		const compact = JSON.stringify({ headers: { a: command }, password: "q r s" });
		const jsons = [
			compact,
			JSON.stringify({ a: command, password: "q r s" }),
			JSON.stringify({ a: [command], password: "q r s" }),
			`{"a": "${command}", "password": "q r s"}`,
			escaped(compact),
		];
		for (const json of jsons) assert.doesNotMatch(maskSecrets(json), /zq7|wv8|q r|r s/, json);
	}
});

test("a command secret with a quote inside its shell word is masked whole", () => {
	masksTo([
		['X_KEY=abc"def"', 'X_KEY=***"'],
		['psql --password abc"def db', "psql --password *** db"],
		["mysql -pabc'def db", "mysql -p*** db"],
		['Bearer "abc"', 'Bearer ***"'],
		['curl -H "Authorization: Bearer abc"', 'curl -H "Authorization: Bearer ***"'],
	]);
});

test("a quote right after a bare key's colon opens no value", () => {
	masksTo([
		[`grep "token:" src/a.ts "b c"`, `grep "token:" src/a.ts "b c"`],
		["grep 'key:' f.yml; DB_PASSWORD='hunter2' run", "grep 'key:' f.yml; DB_PASSWORD=*** run"],
	]);
});

test("an unclosed single-quoted value is masked to the end of its line", () => {
	assert.equal(errorReason([{ type: "text", text: "password: 'abc def\nfailed" }]), "password: *** failed");
});

test("the first line of a YAML block value is masked", () => {
	for (const indicator of ["|", ">", "|-", ">+", "|2", "| # note"]) {
		const masked = maskSecrets(`password: ${indicator}\n\n  hunter2\nuser: x`);
		assert.doesNotMatch(masked, /hunter2/, indicator);
		assert.match(masked, /\*\*\*\nuser: x$/, indicator);
	}
});

test("every line of a YAML block value is masked, up to the next key at the margin", () => {
	const masked = maskSecrets("private_key: |\n  -----BEGIN KEY-----\n  l1sec\n\n  l2sec\r\n\tl3sec\nuser: x");
	assert.equal(masked, "private_key: ***\n  ***\nuser: x");
	for (const start of ["  password: |", '"password": |', "'password': >-", "key: !!binary |", "key: &a !x |"]) {
		assert.doesNotMatch(maskSecrets(`${start}\n    l1sec\n    l2sec`), /sec/, start);
	}
});

test("a YAML key with a bare value is masked", () => {
	masksTo([
		["token: abc123", "token: ***"],
		["password: ab,cd} user: x", "password: *** user: x"],
		["token: 1234", "token: ***"],
	]);
});

test("a quoted JSON key with a bare value is masked", () => {
	masksTo([['{"token":12345,"n":1}', '{"token":***,"n":1}']]);
});

test("compound keys are masked", () => {
	masksTo([
		["api_key: k1", "api_key: ***"],
		['"accessToken": "k2"', '"accessToken": ***'],
		["client_secret: k3", "client_secret: ***"],
		["X-Api-Key: k4", "X-Api-Key: ***"],
	]);
});

test("an email address is masked", () => {
	masksTo([
		["git config user.email jo.doe+x@mail.example.co.uk", "git config user.email <address>"],
		['{"email": "a@b.no"}', '{"email": "<address>"}'],
	]);
});

test("what an existing mask already masked is not masked twice", () => {
	masksTo([
		["token: ghp_abc123", "token: ***"],
		["token: Bearer abc.def", "token: ***"],
		['api_key: "sk-abc123" x', "api_key: *** x"],
		["password: a@b.no", "password: ***"],
		["echo TOKEN=*** token: ***", "echo TOKEN=*** token: ***"],
		["git clone https://dave:hunter2@github.com/x/y", "git clone https://dave:***@github.com/x/y"],
	]);
});

test("ordinary output is not masked", () => {
	for (const text of [
		"tokens: 1234",
		"author: x",
		"error: expected ';' after expression",
		"src/a.ts:3:5 - error TS2322: Type 'string' is not assignable to type 'number'.",
		"SyntaxError: Unexpected token: }",
		"keys: 3, secrets: none",
		"npm i lodash@4.17.21 @types/node@22.1.0",
		"monkey:12: assertion failed",
	])
		assert.equal(errorDetail({ command: text }), text);
});

test("a JSON secret whose key lies before the last 100 characters does not leak from the error", () => {
	const error = errorReason([{ type: "text", text: `{"password": "${"a".repeat(60)} ${"b".repeat(60)}"}\ndenied` }]);
	assert.equal(error, '{"password": ***} denied');
});

test("a long run of address characters does not slow the masks", () => {
	const started = performance.now();
	errorReason([{ type: "text", text: "a.".repeat(100_000) }]);
	assert.ok(performance.now() - started < 1000);
});

test("a tool_error line's error is the end of the failing result, masked before the cut and cut to 100 characters", async () => {
	const agentDir = tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const { pi, fire } = host();
	usageStats(pi as any);
	await fire("session_start", {});
	const failed = (content: unknown) => fire("tool_result", { toolName: "bash", input: { command: "export RTK_DB_PATH='/tmp/x/h.db'; make" }, content, isError: true });
	const reason = "make: *** No rule to make target 'all'.  Stop.\n\nCommand exited with code 2";
	await failed([{ type: "text", text: `${"noise line\n".repeat(40)}${reason}` }]);
	// The value's name lies before the last 100 characters, its value inside them.
	await failed([{ type: "text", text: `DB_PASSWORD="${"a".repeat(60)}\n${"b".repeat(60)}"\ndenied` }]);
	await failed([{ type: "image", data: "x" }]);
	await failed(undefined);
	const lines = readFileSync(join(agentDir, "pibbi-stats.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(lines.map((l) => l.detail), ["make", "make", "make", "make"]);
	assert.equal(lines[0].error, `${"noise line ".repeat(40)}${reason.replace(/\s+/g, " ")}`.slice(-100).trim());
	assert.equal(lines[1].error, "DB_PASSWORD=*** denied");
	assert.equal("error" in lines[2], false);
	assert.equal("error" in lines[3], false);
});

test("a tool_error line's error stays quick on a long unbroken output, and still masks a secret after it", () => {
	const started = performance.now();
	const error = errorReason([{ type: "text", text: `${"b".repeat(100_000)} ${"a".repeat(2000)}_TOKEN=hunter2 failed` }]);
	assert.ok(performance.now() - started < 1000, "one failed call must not hold up the session");
	assert.equal(error, "*** ***TOKEN=*** failed");
});

test("a tool_error detail leaves out a leading environment prefix", () => {
	const cases: Array<[string, string]> = [
		["export RTK_DB_PATH='/tmp/x/history.db'; cd /repo && make", "cd /repo && make"],
		["export KUBECONFIG=~/.kube/x.yaml\nkubectl get pods", "kubectl get pods"],
		['export A="x y" B=$HOME/z && make', "make"],
		["export RTK_DB_PATH='/tmp/h.db'; export KUBECONFIG=~/k; kubectl get ns", "kubectl get ns"],
		["env CI=1 NODE_ENV=test bun test", "bun test"],
		["CI=1 NODE_ENV='a b' \\\n  bun test", "bun test"],
		["export CERT='line one\nline two'; deploy", "deploy"],
		// a secret in the prefix goes with it, and the command it pushed out of view shows
		[`export API_TOKEN=${"t".repeat(120)}; curl https://example.test`, "curl https://example.test"],
		["export API_TOKEN=abc; echo ghp_abc123", "echo ghp_***"],
	];
	for (const [command, detail] of cases) assert.equal(errorDetail({ command }), detail, command);
});

test("a tool_error detail keeps what it cannot safely take for an environment prefix", () => {
	const kept = [
		"export TOKEN_FILE=$(mktemp); run",
		"TAG=`git describe` make release",
		"export A='open; run",
		"export PATH; run",
		"export A=1",
		"env",
		"env -i A=1 run",
		"env A=1 -u B run",
		"dir=/tmp/x; ls $dir",
		"dir=/tmp/x\nls $dir",
		"set -e; cd /repo",
		"cd /repo && export A=1; run",
	];
	for (const command of kept) assert.equal(errorDetail({ command }), command.replace(/\s+/g, " "), command);
	// a mask that eats a closing quote does not disturb where the prefix ends
	assert.equal(errorDetail({ command: 'export H="Bearer abc"; echo "hi"' }), 'echo "hi"');
	// only a command loses a prefix
	assert.equal(errorDetail({ path: "A=1 b" }), "A=1 b");
});

test("a tool_error detail is *** when the field it takes has a secret key, as the masks cannot see the dropped key", () => {
	for (const key of ["token", "password", "secret", "key", "apiKey", "client_secret", "accessToken", "DB_PASSWORD"])
		assert.equal(errorDetail({ [key]: "x" }), "***", key);
	// only the first string field counts, after any that is not a string
	assert.equal(errorDetail({ retries: 1, password: "x" }), "***");
	assert.equal(errorDetail({ path: "src/a.ts", password: "x" }), "src/a.ts");
	// a key that only contains such a word is not one
	assert.equal(errorDetail({ keyword: "x" }), "x");
	assert.equal(errorDetail({ tokenizer: "x" }), "x");
});

test("masking a long run of letters takes no noticeable time: it runs on pi's main thread", () => {
	const started = performance.now();
	assert.equal(maskSecrets("a".repeat(100_000)).length, 100_000);
	assert.ok(performance.now() - started < 2_000);
});

test("a guard that blocks a call records one event with its name and no content, and /pibbi stats counts it", async () => {
	const agentDir = tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const { pi, fire } = host();
	usageStats(pi as any);
	await fire("session_start", { reason: "startup" });

	assert.deepEqual(blockCall(pi as any, "drain", "secret reason"), { block: true, reason: "secret reason" });
	recordGuard(pi as any, "auto-continue");

	const file = join(agentDir, "pibbi-stats.jsonl");
	const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
	assert.deepEqual(lines.map(({ ts, ...rest }) => rest), [
		{ session: "s1", kind: "guard", name: "drain" },
		{ session: "s1", kind: "guard", name: "auto-continue" },
	]);
	assert.match(runStats({ args: "", file, inventory: { skills: [], tools: [], commands: [] } }), /^Guards and nudges fired: auto-continue 1, drain 1$/m);
});

test("a failed write or emit of a guard event never changes the call", async () => {
	process.env.PI_CODING_AGENT_DIR = join(tempDir(), "missing", "dir");
	const { pi } = host();
	usageStats(pi as any);
	assert.deepEqual(blockCall(pi as any, "drain", "no"), { block: true, reason: "no" });
	const broken = { events: { emit: () => { throw new Error("bus gone"); } } };
	assert.deepEqual(blockCall(broken, "drain", "no"), { block: true, reason: "no" });
	assert.deepEqual(blockCall({} as any, "drain", "no"), { block: true, reason: "no" });
});
