/**
 * Local usage stats: one append-only JSONL file in the agent dir
 * (`pibbi-stats.jsonl`), one event per line — timestamp, session id, event kind
 * and name, plus a write count on `subagent_writes`. Never network, and never
 * content except two things: a `findings` line (name: the repo) carries each
 * verify-gate reviewer finding's reviewer and short text (at most 20, each cut
 * to 200 characters), which `/retro flush` reads to turn repeats into checks;
 * and a `tool_error` line carries `detail`, the first 100 characters of the
 * failing call's command (less a leading environment prefix) or input, and `error`, the last 100
 * characters of its result, both with secret shapes and email addresses masked (an input field
 * with a secret key is `***` whole), which `/retro note`'s friction summary
 * (`scripts/friction-summary.ts`) groups into repeated failures.
 *
 * Kinds: `tool` (call by name), `tool_error`, `skill` (a SKILL.md read or a
 * `/skill:` command), `command` (prompt templates via the input event, extension
 * commands via the Enter key, which Pi runs without an input event),
 * `compaction`, `handoff`, `subagent_writes` (edit/write calls a finished
 * subagent made, counted from its session file), and `verdict` / `task_done` /
 * `findings` / `guard`, which other extensions report on the `pibbi:usage` event bus channel.
 * A `guard` line is one firing of a guard or nudge: an extension blocked or rewrote a tool call or
 * its result, or added a message or text for the model (`recordGuard`, `blockCall`). Its name is
 * the guard's, fixed in the code.
 *
 * Recording is best effort: a failed write is dropped, and no handler returns a
 * result, so it never blocks or fails a tool call. `/pibbi stats [days]` reads
 * this file only (`runStats`).
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import * as path from "node:path";

import { agentDirPath } from "./settings-file.ts";

/** The channel other extensions emit `{ kind, name }` usage events on. */
export const USAGE_EVENT = "pibbi:usage";
/**
 * Records that the guard or nudge `name` fired, on `pi`'s usage channel: the name and nothing else.
 * Never throws, so it cannot change what the guard does.
 */
export function recordGuard(pi: object, name: string): void {
	try {
		(pi as { events: { emit(channel: string, data: unknown): void } }).events.emit(USAGE_EVENT, { kind: "guard", name });
	} catch {
		// best effort, like all stats
	}
}

/** A `tool_call` refusal by the guard `name`, recorded. The only way an extension blocks a call (`test/guard-record-check.test.ts`). */
export function blockCall(pi: object, name: string, reason: string): { block: true; reason: string } {
	recordGuard(pi, name);
	return { block: true, reason };
}
const DAY = 24 * 60 * 60 * 1000;
const WRITE_TOOLS = new Set(["edit", "write"]);
/** More general-purpose writes than this in one session breaks "main writes, subagents read". */
const WRITE_LIMIT = 3;
const DEFAULT_DAYS = 60;

/** A `findings` line keeps at most this many findings, each cut to this many characters. */
const MAX_FINDINGS = 20;
const MAX_FINDING_CHARS = 200;
/** A `tool_error` line keeps this many characters each of the failing input (`detail`) and of the end of its error (`error`). */
const MAX_DETAIL_CHARS = 100;
/**
 * Secret shapes and email addresses masked in a `tool_error` line, applied in order. The command shapes
 * go first: a `:` mask can take a shell quote for a value's opening one and eat what they look for.
 * Then a quoted value under a `:`, before the bare masks; a bare key needs whitespace before its
 * quote, as in YAML. A block value goes before the bare mask eats its `|` or `>`: its
 * first line and every indented line after it.
 * A command shape's bare value ends at a quote that closes its shell word or JSON string: before `,`,
 * `}`, `]`, whitespace or the end. It runs through any other quote.
 * Clibbi's list is identical: change both together.
 */
const SECRET_MASKS: Array<[RegExp, string]> = [
	[/\bBearer\s+(?:[^\s"']|["']+[^\s"',}\]])+/gi, "Bearer ***"],
	[/(\/\/[^\s:/@]+):[^\s@/]+@/g, "$1:***@"],
	[/\b(ghp_|gho_|ghs_|github_pat_|sk-|xox)[A-Za-z0-9_-]+/g, "$1***"],
	[/((?:TOKEN|PASSWORD|SECRET|KEY)=)("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)/gi, "$1***"],
	[/(--password)(\s+|=)("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)/gi, "$1$2***"],
	[/(^|\s)-p("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)/g, "$1-p***"],
	[/((?:TOKEN|PASSWORD|SECRET|KEY)(?:\\?["'][ \t]*:\s*|[ \t]*:\s+))(\\"(?:\\\\\\.|\\\\|\\[^"\\\n]|[^"\\\n])*(?:\\")?|"(?:\\[\s\S]|[^"\\])*"|"[^\n]*|'(?:''|\\.|[^'\\])*'|'[^\n]*)/gi, "$1***"],
	[/((?:TOKEN|PASSWORD|SECRET|KEY)(?:\\?["'])?[ \t]*:[ \t]+(?:[!&]\S*[ \t]+){0,2}[|>][+\-0-9]*(?:[ \t]+#[^\n]*)?[ \t\r]*\n\s*)\S[^\n]*(?:\n[\r\n]*[ \t][^\n]*)*/gi, "$1***"],
	[/((?:TOKEN|PASSWORD|SECRET|KEY)\\?["']\s*:\s*)[^\s"'\\{}\[\],][^\s,{}\[\]]*/gi, "$1***"],
	[/((?:TOKEN|PASSWORD|SECRET|KEY)[ \t]*:[ \t]+)(?:Bearer[ \t]+)?[^\s"'\\{}\[\]]\S*/gi, "$1***"],
	[/[\w.+-]{1,64}@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g, "<address>"],
];

/** One shell word's value the prefix parser is sure of: no command substitution, no unclosed quote. */
const VALUE = String.raw`(?:[^\s;&|<>()'"\\$\x60]|\$(?!\()|'[^']*'|"(?:\\[\s\S]|\$(?!\()|[^"\\$\x60])*")*`;
const ASSIGN = String.raw`[A-Za-z_]\w*\+?=${VALUE}`;
const GAP = String.raw`(?:[ \t]|\\\n)+`;
/**
 * One leading environment prefix: `export X=…` up to its `;`, `&&` or newline, or `X=…` / `env X=…`
 * before the command it is for. A bare `X=…;` sets a shell variable the command reads, so it stays.
 */
const ENV_PREFIX = new RegExp(
	String.raw`^\s*(?:export${GAP}${ASSIGN}(?:${GAP}${ASSIGN})*[ \t]*(?:;|&&|\n)|(?:env${GAP})?${ASSIGN}(?:${GAP}${ASSIGN})*${GAP}(?![A-Za-z_]\w*\+?=)(?=[^\s;&|#<>()=-]))\s*`,
);

type Finding = { reviewer: string; text: string };
type StatsLine = { ts: string; session: string; kind: string; name: string; count?: number; findings?: Finding[]; detail?: string; error?: string };

export const maskSecrets = (text: string) => SECRET_MASKS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** `command` after its leading environment prefixes; all of it when nothing would be left. */
function withoutEnvPrefix(command: string): string {
	let rest = command;
	while (ENV_PREFIX.test(rest)) rest = rest.replace(ENV_PREFIX, "");
	return rest.trim() ? rest : command;
}

/**
 * A failing call's input in at most 100 characters: its `command` when a string, else its
 * first string field (path, pattern …), else the input as JSON. A field whose key ends in token,
 * password, secret or key (any case) gives `***`, as the key is dropped. Secret shapes are masked first
 * (`SECRET_MASKS`), then a command's leading environment prefix is left out, whitespace runs become
 * one space, then the cut. An input JSON cannot hold (circular, BigInt) gives an empty detail rather than a throw.
 */
export function errorDetail(input: unknown): string {
	try {
		return detailOf(input);
	} catch {
		return "";
	}
}

const SECRET_KEY = /(?:token|password|secret|key)$/i;

function detailOf(input: unknown): string {
	const fields = input && typeof input === "object" ? Object.entries(input as Record<string, unknown>) : [];
	const command = (input as { command?: unknown } | undefined)?.command;
	const field = typeof command === "string" ? undefined : fields.find(([, v]) => typeof v === "string");
	// The key is dropped from the detail, so the masks could not see it: judge it here.
	if (field && SECRET_KEY.test(field[0])) return "***";
	const raw = typeof command === "string" ? command : ((field?.[1] as string | undefined) ?? JSON.stringify(input ?? null));
	let masked = maskSecrets(raw);
	if (typeof command === "string") {
		// Parsed on the raw text, as a mask can eat a `;` or a quote; kept only as the end of the
		// masked whole, so the removal never unmasks anything.
		const rest = maskSecrets(withoutEnvPrefix(raw));
		if (masked.endsWith(rest)) masked = rest;
	}
	return oneLine(masked).slice(0, MAX_DETAIL_CHARS);
}

/** Unbroken runs this long are data, not a reason. */
const LONG_RUN = /[A-Za-z0-9_-]{1000,}/g;
/** A long run as `***`, keeping the word at its end that marks what follows as a secret. */
const shortRun = (run: string) => `***${/(?:TOKEN|PASSWORD|SECRET|KEY)$/i.exec(run.slice(-10))?.[0] ?? ""}`;

/** The end of a failing result's text, where the reason usually is: masked, one-spaced, then cut. */
export function errorReason(content: unknown): string {
	if (!Array.isArray(content)) return "";
	const text = content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n");
	return oneLine(maskSecrets(text.replace(LONG_RUN, shortRun))).slice(-MAX_DETAIL_CHARS).trim();
}

/** The well-formed findings, capped in number and length; undefined when `data` is not a list. */
function cappedFindings(data: unknown): Finding[] | undefined {
	if (!Array.isArray(data)) return undefined;
	return data
		.filter((f): f is Finding => typeof f?.reviewer === "string" && typeof f?.text === "string")
		.slice(0, MAX_FINDINGS)
		.map(({ reviewer, text }) => ({ reviewer, text: text.length > MAX_FINDING_CHARS ? `${text.slice(0, MAX_FINDING_CHARS - 1)}…` : text }));
}

export function statsFilePath(agentDir?: string): string {
	return path.join(agentDirPath(agentDir), "pibbi-stats.jsonl");
}

interface UsageContext {
	hasUI?: boolean;
	sessionManager?: { getSessionId?(): string };
	ui?: { onTerminalInput?(handler: (data: string) => unknown): () => void; getEditorText?(): string };
}

interface UsageApi {
	on(event: string, handler: (event: any, ctx: UsageContext) => unknown): void;
	events: { on(channel: string, handler: (data: unknown) => void): unknown };
	getCommands(): Array<{ name: string; source: string }>;
}

/** Edit/write tool calls in a session file; 0 when it cannot be read. */
function countWrites(sessionFile: string): number {
	let writes = 0;
	for (const line of readFileSync(sessionFile, "utf8").split("\n")) {
		if (!line.includes('"toolCall"')) continue;
		try {
			const content = JSON.parse(line)?.message?.content;
			if (Array.isArray(content)) writes += content.filter((c) => c?.type === "toolCall" && WRITE_TOOLS.has(c.name)).length;
		} catch {
			// a torn line: skip it
		}
	}
	return writes;
}

export default function usageStats(pi: UsageApi): void {
	let session = "";
	let unsubscribe: (() => void) | undefined;

	const record = (kind: string, name: string, count?: number, findings?: Finding[], detail?: string, error?: string) => {
		try {
			const line: StatsLine = { ts: new Date().toISOString(), session, kind, name, ...(count === undefined ? {} : { count }), ...(findings && { findings }), ...(detail && { detail }), ...(error && { error }) };
			appendFileSync(statsFilePath(process.env.PI_CODING_AGENT_DIR), `${JSON.stringify(line)}\n`);
		} catch {
			// best effort: stats never break the session
		}
	};

	pi.on("session_start", (_event, ctx) => {
		session = ctx.sessionManager?.getSessionId?.() ?? "";
		unsubscribe?.();
		unsubscribe = undefined;
		if (!ctx.hasUI || !ctx.ui?.onTerminalInput) return;
		// Extension commands skip the input event, so catch them on Enter, before the editor clears.
		unsubscribe = ctx.ui.onTerminalInput((data) => {
			if (data !== "\r") return undefined;
			const name = /^\/(\S+)/.exec(ctx.ui?.getEditorText?.() ?? "")?.[1];
			if (name && pi.getCommands().some((c) => c.source === "extension" && c.name === name)) record("command", name);
			return undefined;
		});
	});

	pi.on("tool_call", (event) => {
		record("tool", String(event.toolName));
		const file = event.toolName === "read" && typeof event.input?.path === "string" ? event.input.path : "";
		if (path.basename(file) === "SKILL.md") record("skill", path.basename(path.dirname(file)));
	});

	pi.on("tool_result", (event) => {
		if (event.isError) record("tool_error", String(event.toolName), undefined, undefined, errorDetail(event.input), errorReason(event.content));
		else if (event.toolName === "handoff_session" && event.details?.handedOff === true) record("handoff", "handoff_session");
	});

	pi.on("input", (event) => {
		const name = /^\/(\S+)/.exec(String(event.text ?? ""))?.[1];
		if (!name) return;
		if (name.startsWith("skill:")) record("skill", name.slice("skill:".length));
		else record("command", name);
	});

	pi.on("session_compact", () => record("compaction", "session"));

	pi.events.on(USAGE_EVENT, (data) => {
		const { kind, name, findings } = (data ?? {}) as { kind?: unknown; name?: unknown; findings?: unknown };
		if (typeof kind === "string" && typeof name === "string") record(kind, name, undefined, cappedFindings(findings));
	});

	pi.events.on("subagents:completed", (data) => {
		const { type, sessionFile } = (data ?? {}) as { type?: unknown; sessionFile?: unknown };
		if (typeof type !== "string" || typeof sessionFile !== "string") return;
		try {
			const writes = countWrites(sessionFile);
			if (writes > 0) record("subagent_writes", type, writes);
		} catch {
			// unreadable session file: nothing to count
		}
	});
}

/** Names with their use counts, most used first; ties by name. */
function ranked(counts: Map<string, number>): string {
	return [...counts]
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([name, n]) => `${name} ${n}`)
		.join(", ");
}

/** `/pibbi stats [days]`: usage over the last `days` (default 60) from the stats file alone. */
export function runStats(options: {
	args: string;
	file: string;
	inventory: { skills: string[]; tools: string[]; commands: string[] };
	now?: number;
}): string {
	const arg = options.args.trim();
	if (arg && !/^\d+$/.test(arg)) return `Usage: /pibbi stats [days] — usage over the last days (default ${DEFAULT_DAYS}): zero-use skills, tools and commands, top tool errors, gate verdicts, guards and nudges fired, general-purpose writers`;
	const days = arg ? Number(arg) : DEFAULT_DAYS;
	if (!existsSync(options.file)) return `No usage recorded yet (${options.file}).`;
	const since = (options.now ?? Date.now()) - days * DAY;
	const all: StatsLine[] = [];
	for (const raw of readFileSync(options.file, "utf8").split("\n")) {
		try {
			all.push(JSON.parse(raw) as StatsLine);
		} catch {
			// blank or torn line
		}
	}
	const lines = all.filter((l) => Date.parse(l.ts) >= since);
	/** Every name's last-use date over the whole file, never-used and oldest first. */
	const lastUsed = (names: string[], kind: string) => {
		const last = new Map<string, string>();
		for (const l of all) if (l.kind === kind && l.ts > (last.get(l.name) ?? "")) last.set(l.name, l.ts);
		return [...new Set(names)]
			.map((name) => [name, last.get(name)?.slice(0, 10) ?? ""] as const)
			.sort(([a, x], [b, y]) => x.localeCompare(y) || a.localeCompare(b))
			.map(([name, date]) => `${name} ${date || "never"}`)
			.join(", ") || "none";
	};
	const used = (kind: string) => new Set(lines.filter((l) => l.kind === kind).map((l) => l.name));
	const zero = (names: string[], kind: string) => {
		const seen = used(kind);
		return [...new Set(names)].filter((n) => !seen.has(n)).sort().join(", ") || "none";
	};
	const tally = (kind: string, from = lines) => {
		const counts = new Map<string, number>();
		for (const l of from) if (l.kind === kind) counts.set(l.name, (counts.get(l.name) ?? 0) + 1);
		return ranked(counts) || "none";
	};
	// Gate verdicts and task_done per session: the outcome proxy, latest session first.
	const outcomes = new Map<string, StatsLine[]>();
	for (const l of lines) if (l.kind === "verdict" || l.kind === "task_done") outcomes.set(l.session, [...(outcomes.get(l.session) ?? []), l]);
	const latest = (events: StatsLine[]) => events.reduce((max, l) => (l.ts > max ? l.ts : max), "");
	const perSession = [...outcomes]
		.sort(([a, x], [b, y]) => latest(y).localeCompare(latest(x)) || a.localeCompare(b))
		.map(([session, events]) => `  ${session}: verdicts ${tally("verdict", events)}; task_done ${tally("task_done", events)}`);
	const writes = new Map<string, number>();
	for (const l of lines) if (l.kind === "subagent_writes" && l.name === "general-purpose") writes.set(l.session, (writes.get(l.session) ?? 0) + (l.count ?? 0));
	const writers = [...writes].filter(([, n]) => n > WRITE_LIMIT).sort(([, x], [, y]) => y - x).map(([s, n]) => `${s} (${n})`).join(", ") || "none";
	return [
		`Usage stats, last ${days} days (${lines.length} events):`,
		`Zero-use skills: ${zero(options.inventory.skills, "skill")}`,
		`Zero-use tools: ${zero(options.inventory.tools, "tool")}`,
		`Zero-use commands: ${zero(options.inventory.commands, "command")}`,
		`Last used skills: ${lastUsed(options.inventory.skills, "skill")}`,
		`Last used tools: ${lastUsed(options.inventory.tools, "tool")}`,
		`Last used commands: ${lastUsed(options.inventory.commands, "command")}`,
		`Top tool errors: ${tally("tool_error").split(", ").slice(0, 10).join(", ")}`,
		`Gate verdicts: ${tally("verdict")}`,
		`task_done outcomes: ${tally("task_done")}`,
		`Guards and nudges fired: ${tally("guard")}`,
		`Outcomes per session:${perSession.length ? "" : " none"}`,
		...perSession,
		`Sessions where general-purpose subagents made more than ${WRITE_LIMIT} writes: ${writers}`,
	].join("\n");
}
