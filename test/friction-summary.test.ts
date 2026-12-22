/**
 * `/retro note`'s friction summary: one session's verdicts, findings, tool errors,
 * repeated failures, compactions and handoffs from a fixture stats file. Clibbi prints
 * the same format, without Findings or errors.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { frictionSummary } from "../scripts/friction-summary.ts";
import { expect } from "./expect.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const line = (session: string, kind: string, name: string, extra: object = {}) => JSON.stringify({ ts: "2026-12-14T10:00:00.000Z", session, kind, name, ...extra });
const failing = (detail: string) => line("s1", "tool_error", "bash", { detail });

test("the summary lists this session's friction in a fixed order, other sessions left out", () => {
	const jsonl = [
		line("s1", "verdict", "problems found"),
		line("s1", "findings", "Pibbi", { findings: [{ reviewer: "StandardsReviewer", text: `a.ts:3 — ${"x".repeat(200)}` }] }),
		line("s1", "verdict", "passed"),
		failing("bun run test"),
		failing("bun run test"),
		failing("bun run test"),
		failing("git push"),
		line("s1", "tool_error", "edit", { detail: "src/a.ts" }),
		// a line written before tool errors carried a detail: counted, never grouped
		line("s1", "tool_error", "edit"),
		line("s1", "tool_error", "edit"),
		line("s1", "tool", "bash"),
		line("s1", "compaction", "session"),
		line("s2", "verdict", "not verified"),
		line("s2", "tool_error", "bash", { detail: "bun run test" }),
		"{torn",
	].join("\n");
	expect(frictionSummary(jsonl, "s1")).toBe(
		[
			"Friction summary, session s1",
			"Gate verdicts: problems found → passed",
			"Findings: 1",
			`  StandardsReviewer: a.ts:3 — ${"x".repeat(91)}`,
			"Tool errors: bash 4, edit 3",
			"Failing 3+ times: bash 3× `bun run test`",
			"Compactions: 1",
			"Handoffs: 0",
		].join("\n"),
	);
});

test("an empty session says none, and findings past five are counted, not listed", () => {
	expect(frictionSummary("", "s1")).toBe(
		["Friction summary, session s1", "Gate verdicts: none", "Findings: none", "Tool errors: none", "Failing 3+ times: none", "Compactions: 0", "Handoffs: 0"].join("\n"),
	);
	const many = line("s1", "findings", "Pibbi", { findings: Array.from({ length: 7 }, (_, i) => ({ reviewer: "R", text: `f${i}` })) });
	expect(frictionSummary(many, "s1").split("\n").slice(2, 9)).toEqual(["Findings: 7", "  R: f0", "  R: f1", "  R: f2", "  R: f3", "  R: f4", "  … 2 more"]);
});

test("the script reads the agent dir's stats file for $PI_SESSION_ID or its argument; no stats file is all none, no session an error", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "pibbi-friction-"));
	roots.push(agentDir);
	writeFileSync(join(agentDir, "pibbi-stats.jsonl"), `${line("s9", "handoff", "handoff_session")}\n`);
	const script = fileURLToPath(new URL("../scripts/friction-summary.ts", import.meta.url));
	const out = execFileSync(process.execPath, ["--experimental-strip-types", script], { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SESSION_ID: "s9" }, encoding: "utf8" });
	expect(out.split("\n").at(-2)).toBe("Handoffs: 1");
	const empty = mkdtempSync(join(tmpdir(), "pibbi-friction-"));
	roots.push(empty);
	const none = execFileSync(process.execPath, ["--experimental-strip-types", script, "s9"], { env: { ...process.env, PI_CODING_AGENT_DIR: empty }, encoding: "utf8" });
	expect(none.split("\n").at(-2)).toBe("Handoffs: 0");
	const { PI_SESSION_ID: _id, ...noSession } = process.env;
	expect(() => execFileSync(process.execPath, ["--experimental-strip-types", script], { env: { ...noSession, PI_CODING_AGENT_DIR: empty }, stdio: "pipe" })).toThrow();
});

test("the script prints usage and exits 2 on an argument starting with -, not a summary for session --help", () => {
	const script = fileURLToPath(new URL("../scripts/friction-summary.ts", import.meta.url));
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "--help"], { env: { ...process.env, PI_SESSION_ID: "s9" }, encoding: "utf8" });
	expect(result.status).toBe(2);
	expect(result.stderr).toContain("Usage: friction-summary.ts");
	expect(result.stdout).toBe("");
});

test("a repeated failure shows the latest error it failed with", () => {
	const jsonl = ["first", undefined, "no rule to make target"].map((error) => line("s1", "tool_error", "bash", { detail: "make", ...(error && { error }) })).join("\n");
	expect(frictionSummary(jsonl, "s1").split("\n")).toContain("Failing 3+ times: bash 3× `make` → `no rule to make target`");
});
