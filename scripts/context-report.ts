#!/usr/bin/env -S node --experimental-strip-types
/**
 * Context-usage report for Pi session logs, from the real per-request token usage
 * (input + cacheRead + cacheWrite of each assistant message), not from prompt text in
 * the log: Pibbi rewrites the system prompt after it is logged, so text sizes mislead.
 *
 *   context-report.ts <session.jsonl>... [--min 5000]
 *   context-report.ts --cwd <dir> [--last 3] [--min 5000]
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

type Usage = { input?: number; cacheRead?: number; cacheWrite?: number; output?: number };
type Block = { type?: string; text?: string; name?: string; id?: string; arguments?: Record<string, unknown> };
type Entry = {
	type: string;
	id?: string;
	parentId?: string | null;
	name?: string;
	cwd?: string;
	customType?: string;
	content?: unknown;
	summary?: string;
	tokensBefore?: number;
	details?: { reason?: string };
	message?: {
		role: string;
		content?: unknown;
		usage?: Usage;
		toolCallId?: string;
		toolName?: string;
		toolsAdded?: Array<{ name: string }>;
		command?: string;
		output?: string;
		excludeFromContext?: boolean;
	};
};
type Cause = { label: string; chars: number };

const ARG_KEYS = ["path", "command", "pattern", "query", "url", "description", "tool", "group", "expression", "action"];

const k = (n: number) => `${(n / 1000).toFixed(1)}k`;

export function contextTokens(usage: Usage): number {
	return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}

export function chars(content: unknown): number {
	if (typeof content === "string") return content.length;
	if (!Array.isArray(content)) return 0;
	return (content as Block[]).reduce((sum, block) => sum + (typeof block.text === "string" ? block.text.length : 0), 0);
}

function hasImage(content: unknown): boolean {
	return Array.isArray(content) && (content as Block[]).some((block) => block.type === "image");
}

function argSummary(args: Record<string, unknown> | undefined): string {
	if (!args) return "";
	const key = ARG_KEYS.find((name) => typeof args[name] === "string" && args[name] !== "");
	const value = key ? (args[key] as string) : Object.values(args).find((v): v is string => typeof v === "string");
	const flat = (value ?? "").replace(/\s+/g, " ").trim();
	if (flat.length <= 60) return flat;
	return key === "path" ? `...${flat.slice(-57)}` : `${flat.slice(0, 57)}...`;
}

/** The active branch: walk back from the last entry, so abandoned branches add no false jumps. */
function activePath(entries: Entry[]): Entry[] {
	if (!entries.every((entry) => entry.type === "session" || entry.id !== undefined)) return entries;
	const byId = new Map(entries.filter((entry) => entry.id).map((entry) => [entry.id, entry]));
	const path: Entry[] = [];
	for (let entry = entries.at(-1); entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) path.push(entry);
	return path.reverse();
}

export function report(text: string, label: string, minJump = 5000): string[] {
	const entries = text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.flatMap((line) => {
			// Skip a malformed line (a truncated last write) the way Pi's session loader does.
			try {
				return [JSON.parse(line) as Entry];
			} catch {
				return [];
			}
		});
	const name = entries.find((entry) => entry.type === "session_info")?.name ?? "(unnamed)";
	const calls = new Map<string, string>();
	const results: Array<Cause & { request: number }> = [];
	const jumps: string[] = [];
	const compactions: string[] = [];
	let pending: Cause[] = [];
	let pendingCompaction: string | undefined;
	let start: number | undefined;
	let previous = 0;
	let previousOutput = 0;
	let peak = 0;
	let request = 0;

	for (const entry of activePath(entries)) {
		if (entry.type === "compaction") {
			pendingCompaction = `compaction before #${request + 1}: ${k(entry.tokensBefore ?? previous)}`;
			if (entry.details?.reason) pendingCompaction += ` (${entry.details.reason})`;
			continue;
		}
		if (entry.type === "custom_message" || entry.type === "branch_summary") {
			pending.push({ label: `${entry.type}${entry.customType ? `:${entry.customType}` : ""}`, chars: chars(entry.content ?? entry.summary) });
			continue;
		}
		const message = entry.message;
		if (entry.type !== "message" || !message) continue;
		if (message.role === "toolResult") {
			const label = calls.get(message.toolCallId ?? "") ?? message.toolName ?? "tool";
			const cause = { label: hasImage(message.content) ? `${label} +image` : label, chars: chars(message.content) };
			pending.push(cause);
			results.push({ ...cause, request: request + 1 });
		} else if (message.role === "user") {
			pending.push({ label: hasImage(message.content) ? "user +image" : "user", chars: chars(message.content) });
		} else if (message.role === "bashExecution" && !message.excludeFromContext) {
			pending.push({ label: `!bash[${argSummary({ command: message.command })}]`, chars: (message.command ?? "").length + (message.output ?? "").length });
		} else if (message.role === "system") {
			const added = message.toolsAdded?.map((tool) => tool.name) ?? [];
			pending.push({ label: added.length ? `tools added[${added.join(",").slice(0, 50)}]` : "system", chars: chars(message.content) });
		} else if (message.role === "assistant" && message.usage) {
			const context = contextTokens(message.usage);
			if (context === 0) continue;
			request++;
			if (start === undefined) start = context;
			if (pendingCompaction) {
				compactions.push(`${pendingCompaction} -> ${k(context)}`);
				pendingCompaction = undefined;
			} else if (request > 1 && context - previous >= minJump) {
				const causes = pending
					.filter((cause) => cause.chars > 0 || cause.label.endsWith("+image"))
					.sort((a, b) => b.chars - a.chars)
					.slice(0, 3)
					.map((cause) => `${cause.label} ${k(cause.chars)}c`);
				if (previousOutput >= 1000) causes.push(`prev output ${k(previousOutput)} tok`);
				const logged = pending.reduce((sum, cause) => sum + cause.chars, 0) / 4 + previousOutput;
				if (context - previous - logged >= 2000) causes.push(`unlogged ~${k(context - previous - logged)} tok`);
				jumps.push(`+${k(context - previous)} -> ${k(context)} at #${request}: ${causes.join("; ") || "(no logged input)"}`);
			} else if (request > 1 && previous - context >= 20000) {
				compactions.push(`drop at #${request}: ${k(previous)} -> ${k(context)} (no compaction entry)`);
			}
			previous = context;
			previousOutput = message.usage.output ?? 0;
			peak = Math.max(peak, context);
			pending = [];
			for (const block of Array.isArray(message.content) ? (message.content as Block[]) : []) {
				if (block.type === "toolCall" && block.id) calls.set(block.id, `${block.name}[${argSummary(block.arguments)}]`);
			}
		}
	}

	const lines = [`== ${label} | ${name} | ${request} requests | start ${k(start ?? 0)} | peak ${k(peak)} | end ${k(previous)}`];
	lines.push(...(jumps.length ? jumps.map((line) => `  jump ${line}`) : [`  no jumps >= ${k(minJump)}`]));
	for (const result of [...results].sort((a, b) => b.chars - a.chars).slice(0, 5))
		lines.push(`  big  ${result.label} ${k(result.chars)}c before #${result.request}`);
	lines.push(...compactions.map((line) => `  cmp  ${line}`));
	return lines;
}

function sessionDir(cwd: string): string {
	const root = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	return join(root, "sessions", `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
}

function main(argv: string[]): void {
	const files: string[] = [];
	let cwd: string | undefined;
	let last = 3;
	let minJump = 5000;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--cwd") cwd = argv[++i];
		else if (argv[i] === "--last") last = Number(argv[++i]);
		else if (argv[i] === "--min") minJump = Number(argv[++i]);
		else files.push(argv[i]);
	}
	if (cwd) {
		const dir = sessionDir(cwd);
		const names = readdirSync(dir).filter((file) => file.endsWith(".jsonl")).sort();
		files.push(...names.slice(-last).map((file) => join(dir, file)));
	}
	if (!files.length) {
		console.error("usage: context-report.ts <session.jsonl>... | --cwd <dir> [--last N] [--min tokens]");
		process.exit(2);
	}
	console.log("sizes: tokens from request usage; tool/message sizes in chars (c), roughly 4 chars per token");
	for (const file of files) console.log(report(readFileSync(file, "utf8"), basename(file, ".jsonl"), minJump).join("\n"));
}

if (import.meta.main) main(process.argv.slice(2));
