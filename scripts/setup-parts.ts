/**
 * The setup report's parts: what each one costs and how much it is used. `setup-report.ts` reads the logs and
 * hands each entry here; `finish` gives the list. README "Setup report" says how each number is found.
 */
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";

import { chars, contextTokens } from "./context-report.ts";
import { body, inventory, markdownFiles, mdName, read } from "./setup-inventory.ts";
import { settings } from "./setup-settings.ts";

export type Week = "current" | "previous";
export type Weeks<T> = { current: T; previous: T };
export type Pair = { current: number | null; previous: number | null };
export const AREAS = ["workflow", "rules and system prompts", "MD files", "skills", "tools", "settings"] as const;
type Area = (typeof AREAS)[number];
type Kind = "tool" | "rule" | "guard" | "skill" | "prompt" | "agent" | "extension" | "md" | "setting" | "retro";
const AREA: Record<Kind, Area> = {
	tool: "tools",
	rule: "rules and system prompts",
	prompt: "rules and system prompts",
	agent: "rules and system prompts",
	skill: "skills",
	md: "MD files",
	guard: "workflow",
	extension: "workflow",
	setting: "settings",
	retro: "workflow",
};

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
	/** The wall-clock time of its runs; only the automatic retro has it. */
	hours?: Pair;
	/** A setting's value and default, and whether any code reads it (null: not known). */
	value?: boolean | number | string | null;
	default?: unknown;
	read?: boolean | null;
};

/** The requests' estimated input beside what the provider reported, of which `cached` came from the cache. */
export type Tokens = { estimated: Pair; reported: Pair; cached: Pair; new: Pair; gapPercent: Pair };

type Counts = {
	size: number;
	sizedAt: number;
	sessions: Weeks<number>;
	/** The session last counted in `sessions`. */
	seenIn: Partial<Record<Week, number>>;
	cached: Weeks<number>;
	new: Weeks<number>;
	uses: Weeks<number>;
	/** Uses the statistics know by name, which the logs may show too. */
	typed: Weeks<number>;
	/** Sessions that started as this agent type. */
	started: Weeks<number>;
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
	summary?: string;
	content?: unknown;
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
type Source = "sessions" | "stats";
type Sent = readonly [id: string, length: number];

/** Prompt sections that hold data of the session and nothing of the setup. */
const NOT_A_PART = new Set(["cwd", "model"]);
/** The commands a session reads a file with in a shell. */
const READERS = /(^|[;&|(]\s*|\s)(cat|head|tail|sed|grep|rg|less|awk|wc|bat)\s/;

const tokensIn = (length: number) => Math.round(length / 4);
const toolName = (name: string) => name.replace(/^mcp__custom-tools__/, "");
const expand = (path: string, cwd: string) => resolve(cwd || "/", path.replace(/^(~|\$HOME)(?=\/|$)/, homedir()));
const text = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).map((block) => block.text ?? "").join("") : "");

const INSTRUCTIONS = /<project_instructions path="([^"]+)">[\s\S]*?<\/project_instructions>/g;
const SKILL_ENTRY = /<skill>\s*<name>([^<]+)<\/name>[\s\S]*?<\/skill>/g;
const ACTIVE_AGENT = /<active_agent name="([^"]+)"/g;

export function createParts(weekOf: (at: number) => Week | undefined) {
	const parts = new Map<string, Counts>();
	const part = (id: string) => {
		let counts = parts.get(id);
		if (!counts) {
			const none = () => ({ current: 0, previous: 0 });
			parts.set(id, (counts = { size: 0, sizedAt: 0, sessions: none(), seenIn: {}, cached: none(), new: none(), uses: none(), typed: none(), started: none(), lastUsed: 0 }));
		}
		return counts;
	};
	const use = (id: string, at: number, counted: boolean, how: "uses" | "typed" | "started" = "uses") => {
		if (!(at > 0)) return;
		const counts = part(id);
		counts.lastUsed = Math.max(counts.lastUsed, at);
		const week = counted ? weekOf(at) : undefined;
		if (week) counts[how][week]++;
	};
	/** Statistics lines, kept until it is known which sessions are out of scope. */
	const events: Array<{ id: string; session: string; at: number; kind: string }> = [];
	let sessions = 0;
	const none = () => ({ current: 0, previous: 0 });
	const requests = { estimated: none(), reported: none(), cached: none(), new: none() };

	/** Every prompt and agent type there is; a repo's own are added in `finish`, from their files. */
	const global = inventory([]);
	/** How a prompt's expanded text begins, up to its first argument. */
	const templates: Array<[name: string, head: string]> = [];
	for (const [name, file] of global.prompts) {
		const head = body(read(file)).split("$")[0].slice(0, 80);
		if (head.length >= 20) templates.push([name, head]);
	}
	const agentLength = new Map([...global.agents].map(([name, file]) => [name, body(read(file)).length]));

	/** The skill or prompt a user message started, and the length of what it sent. */
	const started = (message: string) => {
		const skill = /^<skill name="([^"]+)"/.exec(message)?.[1];
		if (skill) return `skill:${skill}`;
		const prompt = templates.find(([, head]) => message.startsWith(head))?.[0];
		return prompt ? `prompt:${prompt}` : undefined;
	};

	/** The part that reading `path` uses, when it is a skill or an MD file. */
	const fileId = (path: string) => (basename(path) === "SKILL.md" ? `skill:${basename(dirname(path))}` : path.endsWith(".md") ? `md:${path}` : undefined);

	/** The assistant's tool calls in one entry; gives the files each call reads. */
	const calls = (entry: Entry, at: number, counted: boolean, cwd: string, reads?: Map<string, string>) => {
		for (const block of Array.isArray(entry.message?.content) ? (entry.message.content as Block[]) : []) {
			if (block.type !== "toolCall" || !block.name) continue;
			const name = toolName(block.name);
			use(`tool:${name}`, at, counted);
			const args = block.arguments ?? {};
			if (name === "Agent" && typeof args.subagent_type === "string") use(`agent:${args.subagent_type}`, at, counted);
			if ((name === "read" || name === "grep") && typeof args.path === "string") {
				const id = fileId(expand(args.path, cwd));
				if (!id) continue;
				use(id, at, counted);
				if (block.id) reads?.set(block.id, id);
			}
			if (name !== "bash" || typeof args.command !== "string") continue;
			const command = args.command;
			// A skill is also used by running its scripts, and its file read by `cat`.
			const run = [...command.matchAll(/skills\/([\w./-]+)\.(?:sh|mts|ts|py|mjs|js)\b/g)].flatMap(([, path]) => path.split("/").slice(0, -1));
			for (const segment of new Set(run)) use(`skill:${segment}`, at, counted);
			if (!READERS.test(command)) continue;
			for (const [path] of command.matchAll(/[^\s'"`;|&<>()=]+\.md\b/g)) {
				if (basename(path) === "SKILL.md") use(`skill:${basename(dirname(path))}`, at, counted);
				// The command may have changed directory first, so a relative path is matched by its end.
				else use(/^[/~$]/.test(path) ? `md:${expand(path, cwd)}` : `mdend:${path.replace(/^(\.\.?\/)+/, "")}`, at, counted);
			}
		}
	};

	/** The parts one prompt section holds: files, skills and agent type by name, and the rest as the section's own. */
	const inSection = (section: string, value: string): Sent[] => {
		const out: Sent[] = [];
		let rest = value.length;
		for (const [whole, path] of value.matchAll(INSTRUCTIONS)) {
			out.push([`md:${path}`, whole.length]);
			rest -= whole.length;
		}
		for (const [whole, name] of value.matchAll(SKILL_ENTRY)) {
			out.push([`skill:${name}`, whole.length]);
			rest -= whole.length;
		}
		for (const [, name] of value.matchAll(ACTIVE_AGENT)) {
			const length = Math.min(rest, agentLength.get(name) ?? 0);
			out.push([`agent:${name}`, length]);
			rest -= length;
		}
		out.push([`rule:${section}`, rest]);
		return out;
	};

	return {
		stats(event: { kind?: string; name?: string; session?: string }, at: number) {
			if (typeof event.name !== "string" || !["guard", "tool", "command", "skill"].includes(event.kind ?? "")) return;
			events.push({ id: event.name, kind: event.kind as string, session: String(event.session), at });
		},

		/** A line of a log that is not counted: older than both weeks, or of another repo. It only dates a last use. */
		scan(line: string) {
			const call = line.includes('"toolCall"');
			const system = line.includes('"role":"system"');
			if (!call && !system && !line.includes('"role":"user"')) return;
			if (system) {
				// Without parsing: these lines are long, and only what they load is wanted.
				const at = Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1] ?? "");
				for (const [, path] of line.matchAll(/<project_instructions path=\\"([^"\\]+)\\">/g)) use(`md:${path}`, at, false);
				for (const [, name] of line.matchAll(/<active_agent name=\\"([^"\\]+)\\"/g)) use(`agent:${name}`, at, false);
				return;
			}
			let entry: Entry;
			try {
				entry = JSON.parse(line);
			} catch {
				return;
			}
			const at = Date.parse(entry?.timestamp ?? "");
			if (entry?.message?.role === "assistant") calls(entry, at, false, "");
			else if (entry?.message?.role === "user") {
				const id = started(text(entry.message.content));
				if (id) use(id, at, false);
			}
		},

		/** A counted session in `cwd`: what it has loaded, and what each request of it sends. */
		session(cwd: () => string) {
			const index = ++sessions;
			const sections = new Map<string, Sent[]>();
			const tools = new Map<string, number>();
			let current: Sent[] = [];
			/** What a use added to the conversation, sent again with every request until a compaction. */
			let carried: Array<{ id: string; length: number; sent: boolean }> = [];
			/** The tool calls that read a file that is a part. */
			const reads = new Map<string, string>();
			/** The characters of the conversation so far. */
			let history = 0;
			const loadedOnce = new Set<string>();
			const load = (system: System, at: number) => {
				for (const [name, value] of Object.entries(system.sections ?? {})) {
					if (NOT_A_PART.has(name)) continue;
					if (typeof value === "string") sections.set(name, inSection(name, value));
					else sections.delete(name);
				}
				for (const tool of system.toolsRemoved ?? []) tools.delete(toolName(tool.name));
				for (const tool of system.toolsAdded ?? []) tools.set(toolName(tool.name), JSON.stringify(tool).length);
				const all = new Map<string, number>();
				for (const [id, length] of [...sections.values()].flat()) all.set(id, Math.max(length, all.get(id) ?? 0));
				for (const [name, length] of tools) all.set(`tool:${name}`, length);
				current = [...all];
				for (const [id, length] of current) {
					const counts = part(id);
					if (at >= counts.sizedAt) [counts.size, counts.sizedAt] = [tokensIn(length), at];
				}
			};
			const had = (counts: Counts, week: Week) => {
				if (counts.seenIn[week] === index) return;
				counts.seenIn[week] = index;
				counts.sessions[week]++;
			};
			return {
				/** `counted` is false for an entry a fork or handoff copied from a session already read. */
				entry(entry: Entry, counted: boolean) {
					const at = Date.parse(entry.timestamp ?? "");
					if (entry.type === "custom_message") history += chars(entry.content);
					if (entry.type === "compaction") {
						carried = [];
						history = entry.summary?.length ?? 0;
						if (!entry.systemMessage) return;
						sections.clear();
						tools.clear();
						load(entry.systemMessage, at);
					}
					const message = entry.message;
					if (!message) return;
					if (message.role === "user" || message.role === "toolResult") history += chars(message.content);
					if (message.role === "system") load(message, at);
					else if (message.role === "user") {
						const value = text(message.content);
						const id = started(value);
						if (!id) return;
						if (counted) use(id, at, true);
						carried.push({ id, length: value.length, sent: false });
					} else if (message.role === "toolResult") {
						const id = reads.get(message.toolCallId ?? "");
						if (id) carried.push({ id, length: chars(message.content), sent: false });
					}
					if (message.role !== "assistant") return;
					calls(entry, at, counted, cwd(), reads);
					// The answer is in every later request, so it joins the history after this one is measured.
					const answered = (Array.isArray(message.content) ? (message.content as Block[]) : []).reduce((sum, block) => sum + (block.text?.length ?? 0) + (block.thinking?.length ?? 0) + (block.arguments ? JSON.stringify(block.arguments).length : 0), 0);
					const sent = history;
					history += answered;
					const week = weekOf(at);
					if (!counted || !week) return;
					const context = message.usage ? contextTokens(message.usage) : 0;
					// The system prompt and the tools come first in a request, so the cache covers them first.
					const prefix = current.reduce((sum, [, length]) => sum + length, 0) / 4;
					if (context) {
						requests.estimated[week] += prefix + sent / 4;
						requests.reported[week] += context;
						requests.cached[week] += message.usage?.cacheRead ?? 0;
						requests.new[week] += context - (message.usage?.cacheRead ?? 0);
					}
					const cached = prefix ? Math.min(1, (message.usage?.cacheRead ?? 0) / prefix) : 0;
					for (const [id, length] of current) {
						const counts = part(id);
						had(counts, week);
						// Loaded into context is a use of an MD file, and a start of an agent type.
						if (!loadedOnce.has(id) && (id.startsWith("md:") || id.startsWith("agent:"))) {
							loadedOnce.add(id);
							use(id, at, true, id.startsWith("md:") ? "uses" : "started");
						}
						if (!context) continue;
						counts.cached[week] += tokensIn(length) * cached;
						counts.new[week] += tokensIn(length) * (1 - cached);
					}
					for (const added of carried) {
						const counts = part(added.id);
						had(counts, week);
						if (!context) continue;
						counts[added.sent && message.usage?.cacheRead ? "cached" : "new"][week] += tokensIn(added.length);
						added.sent = true;
					}
				},
			};
		},

		/** How far the estimate from logged size is from the usage the provider reported. */
		tokens(pair: <T>(source: Source, both: Weeks<T>, read: (week: T) => number) => Pair): Tokens {
			const whole = (both: Weeks<number>) => pair("sessions", both, (count) => Math.round(count));
			const gap = (week: Week) => (requests.reported[week] ? Math.round((requests.estimated[week] / requests.reported[week] - 1) * 100) : null);
			return { estimated: whole(requests.estimated), reported: whole(requests.reported), cached: whole(requests.cached), new: whole(requests.new), gapPercent: { current: gap("current"), previous: gap("previous") } };
		},

		finish({ skipped, repos, pair }: { skipped: Set<string>; repos: string[]; pair: <T>(source: Source, both: Weeks<T>, read: (week: T) => number) => Pair }): Part[] {
			const own = inventory(repos);
			const commands = new Map<string, number[]>();
			const fired = new Set<string>();
			for (const { id: name, kind, session, at } of events) {
				const counted = !skipped.has(session);
				if (kind === "guard") {
					fired.add(`guard:${name}`);
					use(`guard:${name}`, at, counted);
				} else if (kind === "tool") {
					const counts = part(`tool:${toolName(name)}`);
					counts.lastUsed = Math.max(counts.lastUsed, at || 0);
				} else if (kind === "skill") use(`skill:${name}`, at, counted, "typed");
				else {
					// A typed command is a prompt, a slash-only skill or an extension's own.
					if (own.prompts.has(name)) use(`prompt:${name}`, at, counted, "typed");
					else if (own.skills.has(name)) use(`skill:${name}`, at, counted, "typed");
					else if (counted) commands.set(name, [...(commands.get(name) ?? []), at]);
				}
			}

			const md = markdownFiles(repos);
			/** One entry for every name of the same MD file. */
			const mds = new Map<string, Counts>();
			const merge = (into: Counts, from: Counts) => {
				for (const key of ["sessions", "cached", "new", "uses"] as const) {
					into[key].current += from[key].current;
					into[key].previous += from[key].previous;
				}
				if (from.sizedAt > into.sizedAt) [into.size, into.sizedAt] = [from.size, from.sizedAt];
				into.lastUsed = Math.max(into.lastUsed, from.lastUsed);
			};
			const ends: Array<[string, Counts]> = [];
			for (const [id, counts] of parts) {
				if (id.startsWith("mdend:")) ends.push([id.slice("mdend:".length), counts]);
				if (!id.startsWith("md:") && !id.startsWith("mdend:")) continue;
				parts.delete(id);
				if (id.startsWith("mdend:")) continue;
				const name = mdName(id.slice(3), repos);
				// A file that is gone or in no covered repo is listed only when it was loaded.
				if (!md.has(name) && !counts.sizedAt) continue;
				const into = mds.get(name);
				if (into) merge(into, counts);
				else mds.set(name, counts);
			}
			for (const [name, counts] of mds) parts.set(`md:${name}`, counts);
			for (const [name, length] of md) {
				const counts = part(`md:${name}`);
				if (!counts.sizedAt) [counts.size, counts.sizedAt] = [tokensIn(length), 1];
			}
			for (const [end, counts] of ends) {
				for (const name of md.keys()) if (name === end || name.endsWith(`/${end}`)) merge(part(`md:${name}`), counts);
			}

			// Names that came from a path or a command and are no skill.
			for (const [id, counts] of parts) if (id.startsWith("skill:") && !own.skills.has(id.slice(6)) && !counts.sizedAt) parts.delete(id);
			for (const [kind, files] of [["skill", own.skills], ["prompt", own.prompts], ["agent", own.agents]] as const) {
				for (const [name, file] of files) {
					const counts = part(`${kind}:${name}`);
					if (!counts.sizedAt) [counts.size, counts.sizedAt] = [tokensIn(body(read(file)).length), 1];
				}
			}
			for (const name of own.guards) part(`guard:${name}`);

			const measured = new Map<string, boolean>();
			for (const [name, extension] of own.extensions) {
				const counts = part(`extension:${name}`);
				const tools = extension.tools.map((tool) => parts.get(`tool:${tool}`)).filter((found) => found !== undefined);
				for (const tool of tools) {
					for (const key of ["cached", "new", "uses"] as const) {
						counts[key].current += tool[key].current;
						counts[key].previous += tool[key].previous;
					}
					counts.sessions.current = Math.max(counts.sessions.current, tool.sessions.current);
					counts.sessions.previous = Math.max(counts.sessions.previous, tool.sessions.previous);
					counts.size += tool.size;
					counts.sizedAt = Math.max(counts.sizedAt, tool.sizedAt);
					counts.lastUsed = Math.max(counts.lastUsed, tool.lastUsed);
				}
				for (const at of extension.commands.flatMap((command) => commands.get(command) ?? [])) use(`extension:${name}`, at, true);
				for (const guard of extension.guards) {
					const found = part(`guard:${guard}`);
					counts.uses.current += found.uses.current;
					counts.uses.previous += found.uses.previous;
					counts.lastUsed = Math.max(counts.lastUsed, found.lastUsed);
				}
				measured.set(`extension:${name}`, extension.traced || counts.lastUsed > 0);
			}

			const listed = [...parts].map(([id, counts]): Part => {
				const kind = id.slice(0, id.indexOf(":")) as Kind;
				const name = id.slice(kind.length + 1);
				const known = kind === "rule" ? false : kind === "guard" ? fired.has(id) : kind === "extension" ? (measured.get(id) ?? false) : true;
				const whole = (both: Weeks<number>) => pair("sessions", both, (count) => Math.round(count));
				const most = (week: Week) => Math.max(counts.uses[week], counts.typed[week], counts.started[week]);
				return {
					id,
					area: AREA[kind],
					kind,
					name,
					size: counts.sizedAt ? counts.size : null,
					sessions: whole(counts.sessions),
					tokens: { cached: whole(counts.cached), new: whole(counts.new) },
					measured: known,
					uses: known ? pair(kind === "guard" ? "stats" : "sessions", { current: most("current"), previous: most("previous") }, (count) => count) : null,
					lastUsed: counts.lastUsed ? new Date(counts.lastUsed).toISOString() : null,
				};
			});
			const unsized = () => ({ current: null, previous: null });
			for (const { id, name, value, default: preset, read } of settings(repos)) {
				listed.push({ id, area: "settings", kind: "setting", name, size: null, sessions: unsized(), tokens: { cached: unsized(), new: unsized() }, measured: false, uses: null, lastUsed: null, value, default: preset, read });
			}
			return listed;
		},
	};
}
