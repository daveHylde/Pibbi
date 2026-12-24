/**
 * The setup report's parts: what each one costs and how much it is used. `setup-report.ts` reads the logs and
 * hands each entry here; `finish` gives the list. README "Setup report" says how each number is found.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chars, contextTokens } from "./context-report.ts";

export type Week = "current" | "previous";
export type Weeks<T> = { current: T; previous: T };
export type Pair = { current: number | null; previous: number | null };
export const AREAS = ["workflow", "rules and system prompts", "MD files", "skills", "tools", "settings"] as const;
type Area = (typeof AREAS)[number];
type Kind = "tool" | "rule" | "guard";
const AREA: Record<Kind, Area> = { tool: "tools", rule: "rules and system prompts", guard: "workflow" };

export type Part = {
	id: string;
	area: Area;
	kind: Kind;
	name: string;
	/** Estimated tokens of one load; null for a part that has no text. */
	size: number | null;
	sessions: Pair;
	tokens: { cached: Pair; new: Pair };
	measured: boolean;
	/** Null when not measured. */
	uses: Pair | null;
	lastUsed: string | null;
};

type Counts = {
	size: number;
	sizedAt: number;
	sessions: Weeks<number>;
	/** The session last counted in `sessions`. */
	seenIn: Partial<Record<Week, number>>;
	cached: Weeks<number>;
	new: Weeks<number>;
	uses: Weeks<number>;
	lastUsed: number;
};

type Block = { type?: string; id?: string; name?: string; text?: string; thinking?: string; arguments?: Record<string, unknown> };
type System = { sections?: Record<string, string | null>; toolsAdded?: Array<{ name: string }>; toolsRemoved?: Array<{ name: string }> };
export type Entry = {
	type?: string;
	id?: string;
	timestamp?: string;
	cwd?: string;
	systemMessage?: System;
	message?: System & {
		role?: string;
		content?: unknown;
		timestamp?: number;
		toolCallId?: string;
		durationMs?: number;
		isError?: boolean;
		usage?: Parameters<typeof contextTokens>[0] & { cacheRead?: number };
	};
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Prompt sections that hold data of the session and nothing of the setup. */
const NOT_A_PART = new Set(["cwd", "model"]);

const tokensIn = (length: number) => Math.round(length / 4);
const toolName = (name: string) => name.replace(/^mcp__custom-tools__/, "");

/** The guard and nudge names the code records, so one that never fired is listed too. */
function guardNames(): string[] {
	const names = new Set<string>();
	for (const top of ["extensions", "vendor"]) {
		let files: string[] = [];
		try {
			files = readdirSync(join(ROOT, top), { recursive: true, encoding: "utf8" });
		} catch {
			// this copy has no such directory
		}
		for (const file of files) {
			if (!/\.(ts|js|mjs)$/.test(file) || file.includes("node_modules")) continue;
			const text = readFileSync(join(ROOT, top, file), "utf8");
			for (const [, name] of text.matchAll(/\b(?:recordGuard|blockCall|refuse)\(\s*(?:pi,\s*)?"([a-z0-9-]+)"/g)) names.add(name);
		}
	}
	return [...names];
}

export function createParts(weekOf: (at: number) => Week | undefined) {
	const parts = new Map<string, Counts>();
	const part = (id: string) => {
		let counts = parts.get(id);
		if (!counts) {
			const none = () => ({ current: 0, previous: 0 });
			parts.set(id, (counts = { size: 0, sizedAt: 0, sessions: none(), seenIn: {}, cached: none(), new: none(), uses: none(), lastUsed: 0 }));
		}
		return counts;
	};
	const use = (id: string, at: number, counted: boolean) => {
		if (!(at > 0)) return;
		const counts = part(id);
		counts.lastUsed = Math.max(counts.lastUsed, at);
		const week = counted ? weekOf(at) : undefined;
		if (week) counts.uses[week]++;
	};
	/** Guard firings and tool calls in the statistics, kept until it is known which sessions are out of scope. */
	const events: Array<{ id: string; session: string; at: number }> = [];
	let sessions = 0;

	/** The assistant's tool calls in one entry. */
	const calls = (entry: Entry, at: number, counted: boolean) => {
		for (const block of Array.isArray(entry.message?.content) ? (entry.message.content as Block[]) : []) {
			if (block.type === "toolCall" && block.name) use(`tool:${toolName(block.name)}`, at, counted);
		}
	};

	return {
		stats(event: { kind?: string; name?: string; session?: string }, at: number) {
			if (event.kind === "guard") events.push({ id: `guard:${event.name}`, session: String(event.session), at });
			else if (event.kind === "tool") {
				const counts = parts.get(`tool:${toolName(String(event.name))}`) ?? part(`tool:${toolName(String(event.name))}`);
				counts.lastUsed = Math.max(counts.lastUsed, at || 0);
			}
		},

		/** A line of a log that is not counted: older than both weeks, or of another repo. It only dates a last use. */
		scan(line: string) {
			if (!line.includes('"toolCall"')) return;
			let entry: Entry;
			try {
				entry = JSON.parse(line);
			} catch {
				return;
			}
			if (entry?.message?.role === "assistant") calls(entry, Date.parse(entry.timestamp ?? ""), false);
		},

		/** A counted session: what it has loaded, and what each request of it sends. */
		session() {
			const index = ++sessions;
			const sections = new Map<string, string>();
			const tools = new Map<string, number>();
			const loaded = () => [...[...sections].map(([name, text]) => [`rule:${name}`, text.length] as const), ...[...tools].map(([name, length]) => [`tool:${name}`, length] as const)];
			let current: ReadonlyArray<readonly [string, number]> | undefined;
			const apply = (system: System, at: number) => {
				for (const [name, text] of Object.entries(system.sections ?? {})) {
					if (NOT_A_PART.has(name)) continue;
					if (typeof text === "string") sections.set(name, text);
					else sections.delete(name);
				}
				for (const tool of system.toolsRemoved ?? []) tools.delete(toolName(tool.name));
				for (const tool of system.toolsAdded ?? []) tools.set(toolName(tool.name), JSON.stringify(tool).length);
				current = loaded();
				for (const [id, length] of current) {
					const counts = part(id);
					if (at >= counts.sizedAt) [counts.size, counts.sizedAt] = [tokensIn(length), at];
				}
			};
			return {
				/** `counted` is false for an entry a fork or handoff copied from a session already read. */
				entry(entry: Entry, counted: boolean) {
					const at = Date.parse(entry.timestamp ?? "");
					if (entry.type === "compaction" && entry.systemMessage) {
						sections.clear();
						tools.clear();
						apply(entry.systemMessage, at);
					}
					const message = entry.message;
					if (!message) return;
					if (message.role === "system") apply(message, at);
					if (message.role !== "assistant") return;
					if (counted) calls(entry, at, true);
					const week = weekOf(at);
					const context = message.usage ? contextTokens(message.usage) : 0;
					if (!counted || !week || !current) return;
					// The system prompt and the tools come first in a request, so the cache covers them first.
					const prefix = current.reduce((sum, [, length]) => sum + length, 0) / 4;
					const cached = prefix ? Math.min(1, (message.usage?.cacheRead ?? 0) / prefix) : 0;
					for (const [id, length] of current) {
						const counts = part(id);
						if (counts.seenIn[week] !== index) {
							counts.seenIn[week] = index;
							counts.sessions[week]++;
						}
						if (!context) continue;
						counts.cached[week] += tokensIn(length) * cached;
						counts.new[week] += tokensIn(length) * (1 - cached);
					}
				},
			};
		},

		finish({ skipped, pair }: { skipped: Set<string>; pair: <T>(source: "sessions" | "stats", both: Weeks<T>, read: (week: T) => number) => Pair }): Part[] {
			const fired = new Set<string>();
			for (const { id, session, at } of events) {
				fired.add(id);
				use(id, at, !skipped.has(session));
			}
			for (const name of guardNames()) part(`guard:${name}`);
			return [...parts].map(([id, counts]) => {
				const kind = id.slice(0, id.indexOf(":")) as Kind;
				const name = id.slice(kind.length + 1);
				const measured = kind === "tool" || (kind === "guard" && fired.has(id));
				const whole = (both: Weeks<number>) => pair("sessions", both, (count) => Math.round(count));
				return {
					id,
					area: AREA[kind],
					kind,
					name,
					size: counts.sizedAt ? counts.size : null,
					sessions: whole(counts.sessions),
					tokens: { cached: whole(counts.cached), new: whole(counts.new) },
					measured,
					uses: measured ? pair(kind === "guard" ? "stats" : "sessions", counts.uses, (count) => count) : null,
					lastUsed: counts.lastUsed ? new Date(counts.lastUsed).toISOString() : null,
				};
			});
		},
	};
}
