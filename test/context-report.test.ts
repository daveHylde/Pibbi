/**
 * The retro skill's context report, read from a small fixture session: start context,
 * jumps with their causes, largest tool results and compactions, on the active branch only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { report } from "../skills/engineering/retro/scripts/context-report.ts";
import { expect } from "./expect.ts";

const SCRIPT = fileURLToPath(new URL("../skills/engineering/retro/scripts/context-report.ts", import.meta.url));

const assistant = (id: string, parentId: string, cacheRead: number, output: number, calls: Array<[string, string, object]> = []) => ({
	type: "message",
	id,
	parentId,
	message: {
		role: "assistant",
		usage: { input: 0, cacheRead, cacheWrite: 0, output },
		content: calls.map(([callId, name, args]) => ({ type: "toolCall", id: callId, name, arguments: args })),
	},
});
const result = (id: string, parentId: string, toolCallId: string, size: number) => ({
	type: "message",
	id,
	parentId,
	message: { role: "toolResult", toolCallId, toolName: "x", content: [{ type: "text", text: "a".repeat(size) }] },
});

const FIXTURE = [
	{ type: "session", version: 3, id: "s" },
	{ type: "session_info", id: "i", parentId: "s", name: "fixture" },
	{ type: "message", id: "u1", parentId: "i", message: { role: "user", content: [{ type: "text", text: "go" }] } },
	assistant("a1", "u1", 20000, 100, [["c1", "read", { path: "/repo/big.ts" }]]),
	assistant("x1", "a1", 90000, 100),
	result("r1", "a1", "c1", 40000),
	assistant("a2", "r1", 31000, 2000, [["c2", "bash", { command: "ls -la\n  src" }]]),
	result("r2", "a2", "c2", 100),
	assistant("a3", "r2", 32000, 100),
	{ type: "compaction", id: "k1", parentId: "a3", tokensBefore: 32000, details: { reason: "threshold" } },
	{ type: "message", id: "u2", parentId: "k1", message: { role: "user", content: [{ type: "text", text: "next" }] } },
	assistant("a4", "u2", 8000, 100),
]
	.map((entry) => JSON.stringify(entry))
	.join("\n");

const EXPECTED = [
	"== fixture-session | fixture | 4 requests | start 20.0k | peak 32.0k | end 8.0k",
	"  jump +11.0k -> 31.0k at #2: read[/repo/big.ts] 40.0kc",
	"  big  read[/repo/big.ts] 40.0kc before #2",
	"  big  bash[ls -la src] 0.1kc before #3",
	"  cmp  compaction before #4: 32.0k (threshold) -> 8.0k",
];

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

test("a session reports its start, jumps, largest results and compaction, on the active branch only", () => {
	expect(report(FIXTURE, "fixture-session")).toEqual(EXPECTED);
});

test("growth below --min reports no jumps", () => {
	expect(report(FIXTURE, "fixture-session", 12000)[1]).toBe("  no jumps >= 12.0k");
});

test("a jump the log cannot explain names the previous output and the unlogged rest", () => {
	const lines = [
		{ type: "session", version: 3, id: "s" },
		assistant("a1", "s", 10000, 3000),
		{ type: "message", id: "u1", parentId: "a1", message: { role: "user", content: [{ type: "text", text: "ok" }] } },
		assistant("a2", "u1", 20000, 100),
	].map((entry) => JSON.stringify(entry));
	expect(report(lines.join("\n"), "s")[1]).toBe("  jump +10.0k -> 20.0k at #2: user 0.0kc; prev output 3.0k tok; unlogged ~7.0k tok");
});

test("a malformed line is skipped, the rest still reported", () => {
	expect(report(`${FIXTURE}\n{"type":"message","id":"trunc`, "fixture-session")).toEqual(EXPECTED);
});

test("a user ! shell command counts as a jump cause; a !! one stays out of context", () => {
	const lines = [
		{ type: "session", version: 3, id: "s" },
		assistant("a1", "s", 10000, 100),
		{ type: "message", id: "b1", parentId: "a1", message: { role: "bashExecution", command: "cat log", output: "a".repeat(39993) } },
		{ type: "message", id: "b2", parentId: "b1", message: { role: "bashExecution", command: "env", output: "a".repeat(50000), excludeFromContext: true } },
		assistant("a2", "b2", 20000, 100),
	].map((entry) => JSON.stringify(entry));
	expect(report(lines.join("\n"), "s")[1]).toBe("  jump +10.0k -> 20.0k at #2: !bash[cat log] 40.0kc");
});

test("--cwd --last reads the newest sessions of that project", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "context-report-"));
	roots.push(agentDir);
	const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir };
	const dir = join(agentDir, "sessions", "--repo-app--");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "2026-01-01_old.jsonl"), FIXTURE);
	writeFileSync(join(dir, "2026-01-02_new.jsonl"), FIXTURE);
	const out = execFileSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--cwd", "/repo/app", "--last", "1"], { env, encoding: "utf8" });
	expect(out.split("\n").filter((line) => line.startsWith("=="))).toEqual([
		"== 2026-01-02_new | fixture | 4 requests | start 20.0k | peak 32.0k | end 8.0k",
	]);
});
