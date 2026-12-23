/** Pure helpers for slim, kept apart so they can be tested without the pi runtime. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HostConfig, insideCheckout } from "../host-config.ts";
export const BASH_HEAD_LINES = 20;
export const BASH_TAIL_LINES = 60;
export const BASH_MAX_LINES = BASH_HEAD_LINES + BASH_TAIL_LINES;
export const BASH_MAX_BYTES = 4096;

/** Drop gh `hint:` blocks (the line plus following indented lines) and ANSI escape codes. */
export const stripNoise = (text: string) =>
	text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/^hint: .*(?:\n[ \t]+.*)*\n?/gm, "");

const bytes = (s: string) => Buffer.byteLength(s);

/**
 * Cap text to its first BASH_HEAD_LINES and last BASH_TAIL_LINES lines (whole result within
 * BASH_MAX_BYTES; the tail shrinks first, then the head) with a marker naming the omitted lines and
 * the full-output path. `totalLines` is the line count of the full output. Returns undefined when
 * the text is already within the line and byte limits.
 */
export function capOutput(text: string, totalLines: number, path: string): string | undefined {
	const lines = text.split("\n");
	if (lines.length <= BASH_MAX_LINES && bytes(text) <= BASH_MAX_BYTES) return;
	let head = lines.slice(0, BASH_HEAD_LINES);
	let tail = lines.slice(BASH_HEAD_LINES).slice(-BASH_TAIL_LINES);
	const build = () => {
		const omitted = Math.max(totalLines - head.length - tail.length, 0);
		const marker = `[… ${omitted} lines omitted; full output: ${path} — grep/tail it rather than re-running]`;
		return [...head, marker, ...tail].join("\n");
	};
	let out = build();
	while (bytes(out) > BASH_MAX_BYTES && tail.length) (tail = tail.slice(1)), (out = build());
	while (bytes(out) > BASH_MAX_BYTES && head.length > 1) (head = head.slice(0, -1)), (out = build());
	if (bytes(out) > BASH_MAX_BYTES && head.length) {
		const room = BASH_MAX_BYTES - bytes(build()) + bytes(head[0]);
		head = [Buffer.from(head[0]).subarray(0, Math.max(room, 0)).toString().replace(/\uFFFD$/, "")];
		out = build();
	}
	return out;
}

const ABBREV = /(?:^|\W)(?:e\.g|i\.e|etc|vs)\.$/i;

/** Cut to the last full sentence (. ! ? before a space/newline, not e.g./i.e./etc./vs.) that fits in max chars past 40, else hard-cut with …. */
export const clip = (text: string, max: number) => {
	if (text.length <= max) return text;
	const head = text.slice(0, max);
	let cut = -1;
	for (const m of head.matchAll(/[.!?](?=[ \n])/g)) if (!ABBREV.test(head.slice(0, m.index + 1))) cut = m.index;
	return cut > 40 ? head.slice(0, cut + 1) : `${head.trimEnd()}…`;
};

/**
 * Groups that start undeclared unless `pibbi-host.json` `lazyGroups` says otherwise: every group slim
 * ships but lsp, so a fresh session declares only the tools outside them (read, bash, edit, write, grep,
 * find, ls, Agent, ask_user_question, task_done, verify_gate, enable_tools, memory_add, memory_search,
 * and the lsp tools).
 */
export const DEFAULT_LAZY_GROUPS = ["chrome", "dbg", "workflow", "jev", "memory", "mcp", "todo", "recall", "agents", "session", "web"];

/** The custom entry slim appends when a trigger, not enable_tools, enables a group; /resume and /reload read it back. */
export const AUTO_ENABLED = "slim-auto-enabled";

/**
 * The names a text cites: a name with `_` or a capital (lsp_hover, SubagentWorkflow) anywhere as a word;
 * a plain lowercase word (todo, mcp, jev) only in backticks, so prose like "a todo list" cites nothing.
 */
export function mentionedTools(text: string, names: readonly string[]): string[] {
	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return names.filter((name) =>
		/^[a-z]+$/.test(name) ? text.includes(`\`${name}\``) : new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(text),
	);
}

/** The lazy set: the host's `lazyGroups` (unknown names dropped) when declared, else the default plus the host's own groups. */
export function resolveLazyGroups(declared: string[] | undefined, known: readonly string[], hostGroups: readonly string[] = []): Set<string> {
	return new Set((declared ?? [...DEFAULT_LAZY_GROUPS, ...hostGroups]).filter((group) => known.includes(group)));
}

/** A name matches a list of exact names and `prefix*` patterns. */
export const matchesAny = (name: string, patterns: readonly string[]) =>
	patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : name === p));

/** Whether a skill stays out of the model's index: Pibbi's own list, or one of the host's lists for this cwd. */
export function hiddenSkill(
	name: string,
	cwd: string,
	shipped: readonly string[],
	host: Pick<HostConfig, "hiddenSkills" | "hiddenSkillsByPath" | "hiddenSkillsOutside">,
): boolean {
	if (matchesAny(name, shipped) || matchesAny(name, host.hiddenSkills)) return true;
	if (host.hiddenSkillsByPath.some((e) => insideCheckout(cwd, e.path) && matchesAny(name, e.skills))) return true;
	return (host.hiddenSkillsOutside ?? []).some((e) => !e.paths.some((p) => insideCheckout(cwd, p)) && matchesAny(name, e.skills));
}

/** Fill `{servers}` in a description override with the upstream "Servers: …" line (the host's MCP config), or drop it. */
export function fillServers(text: string, upstream: string | undefined): string {
	const servers = /^Servers: (.+)$/m.exec(upstream ?? "")?.[1]?.trim();
	return text.replace("{servers}", servers ? ` (servers: ${servers})` : "");
}

/**
 * Upstream text with its host-specific parts masked, so the baseline hash means the same on every
 * host and in every project: install paths (`…/node_modules/`, the agent dir, home), pi-subagents'
 * agent-type lists (Agent, SubagentWorkflow: global and project custom agents), and pi-mcp-adapter's server lines (the host's
 * MCP config).
 */
export function hostNeutral(text: unknown, agentDir: string, home: string): unknown {
	if (typeof text !== "string") return text;
	// A path of "" or "/" would match everywhere; a trailing-boundary check keeps /home/a out of /home/ab.
	const mask = (s: string, path: string, to: string) =>
		path.length > 1 ? s.replace(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g"), to) : s;
	return mask(mask(text, agentDir, "<agentDir>"), home, "~")
		.replace(/[^\s`'"(]*\/node_modules\//g, "<node_modules>/")
		.replace(/((?:^|\n)[^\n]*[Aa]gent types[^\n]*:)\n[\s\S]*?(?=\n\n|$)/g, "$1\n<types>")
		.replace(/\n(?:Servers: |Search-mode servers \(|Disabled servers \()[^\n]*\n/g, "\n");
}

/** A git checkout or worktree of Pibbi (a dev install the drift fix can branch from), not a plain package install. */
export const isDevCheckout = (root: string) => existsSync(join(root, ".git"));

/** Groups enabled on a session branch: successful enable_tools results (details.group, else the "Enabled <group>:" text) and AUTO_ENABLED entries. */
export function enabledGroups(branch: any[], groups: string[]): Set<string> {
	const out = new Set<string>();
	for (const e of branch) {
		if (e.type === "custom" && e.customType === AUTO_ENABLED && groups.includes(e.data?.group)) out.add(e.data.group);
		const m = e.type === "message" ? e.message : undefined;
		if (m?.role !== "toolResult" || m.toolName !== "enable_tools" || m.isError) continue;
		const group = m.details?.group ?? /^Enabled (\S+):/.exec(m.content?.[0]?.text ?? "")?.[1];
		if (groups.includes(group)) out.add(group);
	}
	return out;
}

/** Read the baseline file; create it from current only when missing. A corrupt file is reported, never overwritten. */
export function readBaseline(path: string, current: Record<string, string>): { baseline?: Record<string, string>; error?: string } {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { error: String(e) };
		writeFileSync(path, JSON.stringify(current, null, 1));
		return {};
	}
	try {
		return { baseline: JSON.parse(raw) };
	} catch (e) {
		return { error: String(e) };
	}
}

/** Upstream text slim overrides that changed since the baseline (key → current upstream text), plus payload blocks whose pattern went stale. */
export type Drift = { changed: Record<string, unknown>; stale: string[] };

/** Drift between baseline and current hashes (none without a baseline) plus stale block tags; undefined when there is nothing to report. */
export function driftReport(
	baseline: Record<string, string> | undefined,
	current: Record<string, string>,
	upstream: Record<string, unknown>,
	stale: Iterable<string>,
): Drift | undefined {
	const changed = Object.fromEntries(
		Object.keys(current)
			.filter((key) => baseline && baseline[key] !== current[key])
			.map((key) => [key, upstream[key] ?? null]),
	);
	const staleList = [...stale];
	return Object.keys(changed).length || staleList.length ? { changed, stale: staleList } : undefined;
}

/** Write the drift report as JSON, or delete the file when there is no drift (machine-readable for slim-sync). */
export function writeDrift(path: string, drift: Drift | undefined): void {
	if (drift) writeFileSync(path, JSON.stringify(drift, null, 1));
	else rmSync(path, { force: true });
}

/**
 * Doctor's view of the shipped baseline: slim writes `slim-drift.json` when upstream moved past
 * `config/slim-baseline.json` (or a block pattern went stale), so a file there means the baseline is stale.
 */
export function baselineDriftNotes(path: string): string[] {
	let drift: Drift;
	try {
		drift = JSON.parse(readFileSync(path, "utf8"));
	} catch (e) {
		return existsSync(path) ? [`Slim baseline: cannot read ${path} (${(e as Error).message}).`] : [];
	}
	return [`Slim baseline stale: upstream changed ${driftKeys(drift).join(", ")} — run /slim-sync, or update Pibbi.`];
}

/** The keys of one drift set, sorted: its identity across sessions. */
export const driftKeys = (drift: Drift): string[] => [...Object.keys(drift.changed), ...drift.stale].sort();

/** When the last auto-sync of each drift set (driftKeys, comma-joined) started. */
export type SyncAttempts = Record<string, number>;

/** slim-sync-attempt.json as parsed; the old one-entry shape `{key, at}` counts as that one set, junk as none. */
export function readAttempts(raw: unknown): SyncAttempts {
	if (!raw || typeof raw !== "object") return {};
	const old = raw as { key?: unknown; at?: unknown };
	const entries = typeof old.key === "string" ? [[old.key, old.at]] : Object.entries(raw);
	return Object.fromEntries(entries.filter(([, at]) => typeof at === "number")) as SyncAttempts;
}

/**
 * Whether to start a sync for this drift: not without one, and not while the same drift set was tried
 * within the cooldown, whatever other sets were tried since (a failed fix must not re-run every session).
 */
export function shouldAutoSync(drift: Drift | undefined, attempts: SyncAttempts, now: number, cooldownMs: number): boolean {
	if (!drift) return false;
	const at = attempts[driftKeys(drift).join(",")];
	return at === undefined || now - at > cooldownMs;
}

/** The attempts with this one added; those past their cooldown are dropped, so the file stays small. */
export function recordAttempt(attempts: SyncAttempts, drift: Drift, now: number, cooldownMs: number): SyncAttempts {
	const live = Object.entries(attempts).filter(([, at]) => now - at <= cooldownMs);
	return { ...Object.fromEntries(live), [driftKeys(drift).join(",")]: now };
}

/** Replace the block matched by re (non-global); stale when the block's opening tag is present but re no longer matches. */
export const replaceBlock = (text: string, open: string, re: RegExp, replacement: string) =>
	re.test(text) ? { text: text.replace(re, replacement), stale: false } : { text, stale: text.includes(open) };

type Block = { type: string; text?: string; [k: string]: unknown };

/**
 * Clean and cap a bash tool result's content blocks. Text blocks are stripped of noise; when the
 * joined text exceeds the limits it is replaced by one capped text block (non-text blocks follow).
 * The full output stays in `details.fullOutputPath` (its line count is the total) or is written to
 * a temp file. When `details.fullOutputPath` exists the file is the source (pi's in-memory text is only its tail). Returns undefined when nothing changed.
 */
export function slimBashContent(content: Block[], details: { fullOutputPath?: string } | undefined, toolCallId: string): Block[] | undefined {
	let changed = false;
	const cleaned = content.map((block) => {
		if (block.type !== "text") return block;
		const text = stripNoise(block.text ?? "");
		if (text !== block.text) changed = true;
		return { ...block, text };
	});
	const fullPath = details?.fullOutputPath;
	const path = fullPath ?? join(tmpdir(), `pi-bash-${toolCallId}.log`);
	// pi already truncated the in-memory text to its tail, so the head must come from the full file.
	let full = cleaned.filter((b) => b.type === "text").map((b) => b.text).join("\n");
	if (fullPath) {
		try {
			full = stripNoise(readFileSync(path, "utf8").replace(/\n$/, ""));
		} catch {
			return changed ? cleaned : undefined; // pi removed the temp file; keep its in-memory text
		}
	}
	const capped = capOutput(full, full.split("\n").length, path);
	if (capped === undefined) return changed ? cleaned : undefined;
	if (!fullPath) writeFileSync(path, full);
	const first = cleaned.findIndex((b) => b.type === "text");
	return [...cleaned.slice(0, first), { type: "text", text: capped }, ...cleaned.slice(first + 1).filter((b) => b.type !== "text")];
}
