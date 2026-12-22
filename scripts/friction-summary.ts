#!/usr/bin/env -S node --experimental-strip-types
/**
 * One session's friction, read from Pibbi's usage stats file (`pibbi-stats.jsonl`),
 * for `/retro note` to write notes from: gate verdicts in order, reviewer findings,
 * tool errors with the commands that failed 3+ times and their latest error,
 * compactions and handoffs.
 * Clibbi prints the same lines from its own stats file, without Findings or errors.
 *
 *   friction-summary.ts [session id]   (default $PI_SESSION_ID)
 */
import { readFileSync } from "node:fs";

import { statsFilePath } from "../extensions/usage-stats.ts";

type Line = { session?: string; kind?: string; name?: string; detail?: string; error?: string; findings?: Array<{ reviewer?: string; text?: string }> };

const MAX_FINDING_LINES = 5;
const MAX_FINDING_CHARS = 100;
const REPEATED = 3;

/** Counts as `name n`, most first, ties by name; "none" when empty. */
function ranked(counts: Map<string, number>, format = (name: string, n: number) => `${name} ${n}`, sep = ", "): string {
	const sorted = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
	return sorted.length > 0 ? sorted.map(([name, n]) => format(name, n)).join(sep) : "none";
}

/** The summary for `session` from the stats file's JSONL text; torn lines are skipped. */
export function frictionSummary(jsonl: string, session: string): string {
	const lines: Line[] = [];
	for (const raw of jsonl.split("\n")) {
		try {
			const line = JSON.parse(raw) as Line;
			if (line?.session === session) lines.push(line);
		} catch {
			// blank or torn line
		}
	}
	const of = (kind: string) => lines.filter((l) => l.kind === kind);

	const verdicts = of("verdict").map((l) => l.name);
	const findings = of("findings").flatMap((l) => l.findings ?? []);
	const findingLines = findings.slice(0, MAX_FINDING_LINES).map((f) => `  ${f.reviewer}: ${String(f.text).slice(0, MAX_FINDING_CHARS)}`);
	if (findings.length > MAX_FINDING_LINES) findingLines.push(`  … ${findings.length - MAX_FINDING_LINES} more`);

	const errors = new Map<string, number>();
	const failing = new Map<string, number>();
	const reasons = new Map<string, string>();
	for (const l of of("tool_error")) {
		errors.set(String(l.name), (errors.get(String(l.name)) ?? 0) + 1);
		if (l.detail) {
			const key = `${l.name}\0${l.detail}`;
			failing.set(key, (failing.get(key) ?? 0) + 1);
			if (l.error) reasons.set(key, l.error);
		}
	}
	for (const [key, n] of failing) if (n < REPEATED) failing.delete(key);

	return [
		`Friction summary, session ${session}`,
		`Gate verdicts: ${verdicts.length > 0 ? verdicts.join(" → ") : "none"}`,
		`Findings: ${findings.length > 0 ? findings.length : "none"}`,
		...findingLines,
		`Tool errors: ${ranked(errors)}`,
		`Failing 3+ times: ${ranked(failing, (key, n) => `${key.split("\0")[0]} ${n}× \`${key.split("\0")[1]}\`${reasons.has(key) ? ` → \`${reasons.get(key)}\`` : ""}`, "; ")}`,
		`Compactions: ${of("compaction").length}`,
		`Handoffs: ${of("handoff").length}`,
	].join("\n");
}

if (import.meta.main) {
	const usage = "Usage: friction-summary.ts [session id] (default $PI_SESSION_ID)";
	if (process.argv[2]?.startsWith("-")) {
		console.error(usage);
		process.exit(2);
	}
	const session = process.argv[2] ?? process.env.PI_SESSION_ID ?? "";
	if (!session) {
		console.error(usage);
		process.exit(1);
	}
	let jsonl = "";
	try {
		jsonl = readFileSync(statsFilePath(process.env.PI_CODING_AGENT_DIR), "utf8");
	} catch {
		// no stats file yet: every count is empty
	}
	console.log(frictionSummary(jsonl, session));
}
