/**
 * Pure row-rendering and schema helpers for tool-rows, testable without the pi runtime.
 *
 * Pibbi's row API: `tool-rows.ts` renders the transcript with it, and the other
 * Pibbi extensions that print into the same icon column + centre (warning-box,
 * queued-messages) import `frame`, `layout`, `ICON_COL`, `ICONS`, `DIM` and
 * `RESET` from here rather than carrying their own copy.
 */
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";

export const CYAN = "\x1b[36m";
export const YELLOW = "\x1b[33m";
export const MAGENTA = "\x1b[35m";
export const GREEN = "\x1b[32m";
export const RED = "\x1b[31m";
export const DIM = "\x1b[2m";
export const BOLD = "\x1b[1m";
export const RESET = "\x1b[0m";

/** Splits a row into head and right-aligned summary; the renderer fills it with spaces. */
export const SEP = "\x1f";

/** Expanded lines start at the center column: one blank icon column. */
const INDENT = "   ";

/** Transcript geometry for terminal width `W`, in cells (spec "Layout (T5–T7)"). */
export interface Layout {
	gutter: number;
	icon: number;
	centerStart: number;
	center: number;
	right: number;
}

export const ICON_COL = 3;

/** Widest center column, in cells. The ask-user card is this wide, so it lines up with replies. */
export const CENTER = 75;

/** Cells kept free right of the gutter: a row's cap and inner cell, or a running row's extra icons (`ACTIVITY_LEAD`). */
export const GUTTER_GAP = 5;

/** One animation step of a running row, in ms. */
export const SPIN_MS = 120;

/**
 * Cells left of its home a running row's extra icons take: a space, then two icons each followed by a
 * space. Ghostty draws a Nerd Font icon two cells wide only when a space follows it, so the space keeps
 * the moving icons the size of the settled one.
 */
export const ACTIVITY_LEAD = 5;
/** How long each of a running row's three icons stays brightest, in ms. */
export const ACTIVITY_MS = SPIN_MS * 3;

/** The brightest of the three icons (0, 1, 2, left to right) at each step: out to the home icon and back. */
const BOUNCE = [0, 1, 2, 1] as const;

/** The bounce step (0–3) a running row's icons are at, at `now` (ms). */
export const activityPhase = (now: number): number => Math.floor(now / ACTIVITY_MS) % BOUNCE.length;

/** `ACTIVITY_SHADES` index of icon `i` at bounce step `phase`: bright where the wave is, mid where it just was. */
const activityShade = (phase: number, i: number): number =>
	i === BOUNCE[phase] ? 0 : i === BOUNCE[(phase + BOUNCE.length - 1) % BOUNCE.length] ? 1 : 2;

/** A row's leading icon cell: its colour codes, the one-cell glyph, its reset. */
const LEADING_ICON = /^((?:\x1b\[[0-9;]*m)*)(\S)(\x1b\[0m)?/u;

/** Shades of the activity icons after the icon's own colour: bright (dim lifted), mid (dim), faint (grey). */
export const ACTIVITY_SHADES = ["\x1b[22m", DIM, "\x1b[22m\x1b[38;5;242m"] as const;

/**
 * A running row's icon as three in a row, its home icon the last, with a brightness wave bouncing
 * between the ends: the brightest at `phase`, the one it left mid, the other faint. Returns the lead
 * (`ACTIVITY_LEAD` cells: a space and the first two, each with a space after) and the line with its
 * home icon shaded.
 */
export function activityIcons(line: string, phase: number): { lead: string; line: string } {
	const m = LEADING_ICON.exec(line);
	if (!m || /\p{Extended_Pictographic}/u.test(m[2]!)) return { lead: " ".repeat(ACTIVITY_LEAD), line };
	const icon = (i: number) => `${m[1]}${ACTIVITY_SHADES[activityShade(phase, i)]}${m[2]}${RESET}`;
	return { lead: ` ${icon(0)} ${icon(1)} `, line: `${icon(2)}${line.slice(m[0].length)}` };
}

/** Pi working-indicator frames, one per bounce step: three dots shaded like a running row's icons, coloured by `paint`. */
export const activityDots = (paint: (text: string) => string): string[] =>
	BOUNCE.map((_, phase) => [0, 1, 2].map((i) => `${paint(`${ACTIVITY_SHADES[activityShade(phase, i)]}●`)}${RESET}`).join(""));

/** Frames of the lead for a settled call whose background work (a job, a subagent) still runs. */
export const BACKGROUND_PULSE = ["·", "∙", "•", "∙"];
/** The background lead at `now` (ms): a slow dim pulse and a space, two cells. */
export const backgroundLead = (now: number): string =>
	`${DIM}${BACKGROUND_PULSE[Math.floor(now / (SPIN_MS * 3)) % BACKGROUND_PULSE.length]}${RESET} `;

/** Env var bash calls export with their tool call id; every process they start inherits it. */
export const BACKGROUND_MARKER = "PIBBI_TOOL_CALL";

/** Can this command leave a process running after it returns (`cmd &`, nohup, setsid, disown)? */
export const mayBackground = (command: string): boolean => /(?<![&|<>])&(?![&>])|\b(?:nohup|setsid|disown)\b/.test(command);

/** The file a command's last stdout redirect (`> f`, `>> f`, `&> f`) writes, so a background job's row can tail it; never /dev/null. */
export function logTarget(command: string): string | undefined {
	let target: string | undefined;
	for (const m of command.matchAll(/(?:^|[\s;()])(?:1|&)?>>?\s*([^\s;&|()<>'"]+)/g)) if (m[1] !== "/dev/null") target = m[1];
	return target;
}

/**
 * The last non-blank line of `text` (`\r` ends one too, so progress output shows its latest state),
 * ANSI codes and control characters dropped, whitespace collapsed; undefined when there is none.
 * Scans back from the end: a streamed block is re-read on every token.
 */
export function lastLine(text: unknown): string | undefined {
	if (typeof text !== "string") return undefined;
	let end = text.length;
	while (end > 0) {
		const start = Math.max(text.lastIndexOf("\n", end - 1), text.lastIndexOf("\r", end - 1)) + 1;
		const line = text
			.slice(start, end)
			.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
			.replace(/[\x00-\x1f\x7f]/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		if (line) return line;
		end = start - 1;
	}
	return undefined;
}

/**
 * What a running subagent is doing now, from one of its session events: the tool it starts (with
 * the call's `reasoning`), or the last line of the thinking or reply it is streaming.
 */
export function agentActivity(event: any): string | undefined {
	if (event?.type === "tool_execution_start") {
		const reason = lastLine(event.args?.reasoning);
		return reason ? `${event.toolName} · ${reason}` : String(event.toolName ?? "") || undefined;
	}
	if (event?.type !== "message_update" || !Array.isArray(event.message?.content)) return undefined;
	const block = event.message.content.at(-1);
	if (block?.type === "thinking") {
		const line = lastLine(block.thinking);
		return line ? `thinking… ${line}` : "thinking…";
	}
	return block?.type === "text" ? lastLine(block.text) : undefined;
}

/** Tool call ids that live processes carry as their marker, in one async pass (Linux /proc; elsewhere none). */
export async function markedCalls(): Promise<Set<string>> {
	const calls = new Set<string>();
	let pids: string[];
	try {
		pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
	} catch {
		return calls;
	}
	const prefix = `${BACKGROUND_MARKER}=`;
	await Promise.all(
		pids.map(async (pid) => {
			try {
				for (const entry of (await readFile(`/proc/${pid}/environ`, "latin1")).split("\0"))
					if (entry.startsWith(prefix)) calls.add(entry.slice(prefix.length));
			} catch {}
		}),
	);
	return calls;
}

/**
 * Gutter and right column drop out when narrow; the icon+center block is centered on the page,
 * shifted only as far as it takes to clear the gutter (plus its gap) and the right column.
 */
export function layout(W: number): Layout {
	const gutter = W >= 95 ? 14 : 0;
	const right = W >= 130 ? 36 : 0;
	const minStart = gutter ? gutter + GUTTER_GAP : 0;
	// The right-column clamp keeps one more cell for a row's right pad, so a row ends before the column.
	const center = Math.max(1, Math.min(CENTER, W - minStart - right - ICON_COL - (right ? 1 : 0)));
	const block = ICON_COL + center;
	const start = Math.max(minStart, Math.min(Math.floor((W - block) / 2), W - right - block - (right ? 1 : 0)));
	return { gutter, icon: ICON_COL, centerStart: start + ICON_COL, center, right };
}

/**
 * Where a block with `pad` cells of right padding goes: icon column start, text width (shrunk so
 * text plus pad fits `W`), and the width to render Pi's padded components at.
 */
export function frame(W: number, pad: number): { iconStart: number; text: number; inner: number } {
	const L = layout(W);
	const text = Math.max(1, Math.min(L.center, W - L.centerStart - pad));
	return { iconStart: L.centerStart - L.icon, text, inner: text + 2 * pad };
}

/** `icon` in `color`, padded to fill the icon column (pictographs draw two cells). */
export function iconCell(icon: string, color = ""): string {
	const width = /\p{Extended_Pictographic}/u.test(icon) ? 2 : 1;
	return `${color}${icon}${RESET}${" ".repeat(ICON_COL - width)}`;
}

// Leading OSC 133 zone marks Pi puts on a message's first and last line. They stay at column 0:
// terminals such as Ghostty start a fresh line on `133;A` past column 0, which shoves the line left.
const ZONES = /^((?:\x1b\][^\x07]*\x07)*)/;

// A status icon from status-icons.ts at the start of a line: colored Nerd Font glyph, space, no-break space.
const STATUS_ICON = /^(?:\x1b\[[0-9;]*m)*\x1b\[3\dm[\u{f0000}-\u{fffff}]\x1b\[39m \u00a0/u;

// A symbol opening an extension's plain-text notice (a subagent's ✓/✗), maybe colored, then one space.
const NOTICE_MARK = /^((?:\x1b\[[0-9;]*m)*(\p{S})(?:\x1b\[[0-9;]*m)*) (?=\S)/u;

/**
 * An extension's plain-text notice Pi rendered at `frame().inner`, moved into the icon column +
 * center like a reply. A symbol opening its first line takes the icon column, and the notice's own
 * two-space hanging indent under it collapses onto the text column; any other notice is placed
 * exactly as a reply.
 */
export function placeNotice(lines: string[], W: number, pad: number): string[] {
	const first = lines.findIndex((line) => line.trim());
	const body = (line: string) => line.slice(line.match(ZONES)![1].length).slice(pad);
	const mark = first < 0 ? null : body(lines[first]).match(NOTICE_MARK);
	if (!mark) return placeReply(lines, W, pad);
	const margin = " ".repeat(frame(W, pad).iconStart);
	const width = /\p{Extended_Pictographic}/u.test(mark[2]) ? 2 : 1;
	return lines.map((line, i) => {
		const zone = line.match(ZONES)![1];
		const text = body(line);
		if (i < first || !line.slice(zone.length)) return line;
		if (i === first) return zone + margin + mark[1] + " ".repeat(Math.max(1, ICON_COL - width)) + text.slice(mark[0].length);
		return zone + margin + " ".repeat(ICON_COL) + (text.startsWith("  ") ? text.slice(2) : text);
	});
}

// A hanging-indent line under a status icon: plain spaces, or status-icons.ts's no-break spaces,
// maybe after a style Pi's Markdown reopens on a wrapped line (a bold head's SGR 1).
const HANG = new RegExp(`^(?:\x1b\\[[0-9;]*m)*[ \u00a0]{${ICON_COL}}`);

/**
 * Reply lines Pi rendered at `frame().inner` (each starting with `pad` spaces), moved into the
 * icon column + center: a status icon fills the icon column; its paragraph's hanging-indent lines
 * keep their 3-cell indent as the blank icon column; every other line gets a blank icon column.
 */

export function placeReply(lines: string[], W: number, pad: number): string[] {
	const margin = " ".repeat(frame(W, pad).iconStart);
	const lead = " ".repeat(pad);
	let marked = false;
	let note = false; // inside the paragraph a note icon opens
	return lines.map((line) => {
		const zone = line.match(ZONES)![1];
		const rest = line.slice(zone.length);
		if (!rest.startsWith(lead)) {
			marked = false;
			note = false;
			return rest ? zone + margin + " ".repeat(ICON_COL) + rest : line;
		}
		let body = rest.slice(pad);
		const icon = body.match(STATUS_ICON)?.[0];
		if (icon) marked = true;
		else if (!(marked && HANG.test(body) && body.trim())) marked = false;
		if (icon) note = icon.includes(NOTE_GLYPH);
		else if (!body.trim()) note = false;
		if (note) body = icon ? icon + inNoteColor(body.slice(icon.length)) : inNoteColor(body);
		return zone + margin + (marked ? body : " ".repeat(ICON_COL) + body);
	});
}

// status-icons.ts's NOTE_ICON: the blue information glyph leading a progress note.
const NOTE_GLYPH = "\x1b[34m\u{f02fc}";
const NOTE_COLOR = "\x1b[34m";

/** A progress note's text in its icon's blue, reopened after any reset an inline style emits. */
function inNoteColor(text: string): string {
	return `${NOTE_COLOR}${text.replace(/\x1b\[(?:0|39)?m/g, (reset) => reset + NOTE_COLOR)}\x1b[39m`;
}

/**
 * A placed reply that is only a progress note (one paragraph opened by the note icon): its lines
 * without the blank lines around them, so it stacks with tool rows. The blank lines' zone marks move
 * onto the note's first and last line. Undefined for any other reply.
 */
export function noteRows(lines: string[]): string[] | undefined {
	const blank = (line: string) => !stripAnsi(line).trim();
	const first = lines.findIndex((line) => !blank(line));
	if (first < 0) return undefined;
	let last = lines.length - 1;
	while (blank(lines[last])) last--;
	const note = lines.slice(first, last + 1);
	if (!note[0].includes(NOTE_GLYPH) || note.some(blank)) return undefined;
	const zones = (from: string[]) => from.map((line) => line.match(ZONES)![1]).join("");
	note[0] = zones(lines.slice(0, first)) + note[0];
	note[note.length - 1] = zones(lines.slice(last + 1)) + note[note.length - 1];
	return note;
}

/** What pi-subagents' `subagent-notification` message carries per finished agent. */
export interface AgentNotice {
	description?: string;
	status?: string;
	resultPreview?: string;
	outputFile?: string;
}

/**
 * A finished background agent's row: `<✓|✗> <description> <status>`; when expanded, its result
 * (first 30 lines) and transcript path below.
 */
export function agentNoticeRow(notice: AgentNotice, expanded: boolean): string[] {
	const failed = ["error", "stopped", "aborted"].includes(String(notice.status));
	const status = failed ? String(notice.status) : notice.status === "steered" ? "completed (steered)" : "completed";
	const head = `${failed ? iconCell(ICONS.error, RED) : iconCell(ICONS.ok, GREEN)}${oneLine(String(notice.description ?? "agent"))} ${DIM}${status}${RESET}`;
	if (!expanded) return [head];
	const preview = String(notice.resultPreview ?? "").replace(/\s+$/, "");
	const body = preview ? preview.split("\n").slice(0, 30) : [];
	if (notice.outputFile) body.push(`transcript: ${notice.outputFile}`);
	return [head, ...body.map((line) => `${INDENT}${DIM}${expandTabs(line)}${RESET}`)];
}

// Image width in cells from a kitty (`c=`) or iTerm2 (`width=`) graphics sequence.
const IMAGE_COLUMNS = /\x1b_G[^;\x1b]*\bc=(\d+)|\x1b\]1337;File=[^:\x07]*\bwidth=(\d+)/;

/**
 * Image lines rendered at `frame().text + 2` (Pi's Image keeps 2 cells spare), shifted so the image
 * sits centered in the center column. `widthOf` measures and `cut` truncates a fallback text line.
 */
export function placeImage(
	lines: string[],
	W: number,
	widthOf: (line: string) => number,
	cut: (line: string, width: number) => string,
): string[] {
	const L = layout(W);
	const { text } = frame(W, 0);
	return lines.map((line) => {
		if (!line) return line;
		const m = line.match(IMAGE_COLUMNS);
		if (!m && widthOf(line) > W - L.centerStart) line = cut(line, Math.max(1, W - L.centerStart));
		const cols = m ? Number(m[1] ?? m[2]) : widthOf(line);
		return " ".repeat(L.centerStart + Math.max(0, Math.floor((text - cols) / 2))) + line;
	});
}

// Leading SGR codes (the user message background) before the left pad.
const ESCAPES = /^((?:\x1b\[[0-9;]*m)*)/;
const stripAnsi = (s: string) => s.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;]*m/g, "");

/**
 * User message lines rendered at `frame().inner`, as a full-width band that marks each chat segment:
 * Pi's blank padding lines stay, the background runs from column 0 to `W`, the left pad becomes the
 * icon column with a dim chevron on the first text line, and the text stays in the center column.
 */
export function placeUser(lines: string[], W: number, pad: number): string[] {
	const { iconStart, inner } = frame(W, pad);
	const fill = Math.max(0, W - iconStart - ICON_COL - (inner - pad));
	let arrowed = false;
	return lines.map((line) => {
		const zone = line.match(ZONES)![1];
		const body = line.slice(zone.length);
		const esc = body.match(ESCAPES)![1];
		const rest = body.slice(esc.length);
		if (!esc || !rest.startsWith(" ".repeat(pad))) return zone + " ".repeat(iconStart) + body;
		let cell = " ".repeat(ICON_COL);
		if (!arrowed && stripAnsi(rest).trim()) {
			arrowed = true;
			cell = `${DIM}${ICONS.user}\x1b[22m${" ".repeat(ICON_COL - 1)}`;
		}
		return `${zone}${esc}${" ".repeat(iconStart)}${cell}${rest.slice(pad)}${esc}${" ".repeat(fill)}${RESET}`;
	});
}

export const BUILTIN_TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls"] as const;

/**
 * Row icons: Nerd Font Material Design glyphs (nf-md-*), the same source as status-icons.ts. Keep their
 * codepoints in ghostty's font-codepoint-map so they draw at the status icons' size.
 */
export const ICONS = {
	read: "\u{f0b63}", // book_open_outline
	edit: "\u{f0cb6}", // pencil_outline
	bash: "\u{f140c}", // lightning_bolt_outline
	tool: "\u{f01a7}", // cube_outline
	codemode: "\u{f0169}", // code_braces
	skill: "\u{f0336}", // lightbulb_outline
	diff: "\u{f08aa}", // file_compare
	user: "\u{f0142}", // chevron_right
	ok: "\u{f012c}", // check
	error: "\u{f0156}", // close
	tokens: "\u{f0695}", // circle_multiple_outline (coins)
	toolUses: "\u{f08ea}", // hammer
};

export function style(name: string): { icon: string; color: string } {
	if (["read", "grep", "find", "ls"].includes(name)) return { icon: ICONS.read, color: CYAN };
	if (["write", "edit"].includes(name)) return { icon: ICONS.edit, color: YELLOW };
	if (name === "bash") return { icon: ICONS.bash, color: MAGENTA };
	return { icon: ICONS.tool, color: MAGENTA };
}

/** Collapse whitespace and newlines to one line (width fitting happens at render). */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Compact elapsed time: "<1s", "42s", "3m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
	if (ms < 1000) return "<1s";
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${(seconds % 60).toString().padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${(minutes % 60).toString().padStart(2, "0")}m`;
}

const pad2 = (n: number) => n.toString().padStart(2, "0");

/** Gutter duration, at most 4 cells: "3s", "59s", "1m04", "12m", "2h05", "14h". */
export function formatDuration(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 10) return `${m}m${pad2(s % 60)}`;
	if (m < 60) return `${m}m`;
	const h = Math.floor(m / 60);
	return h < 10 ? `${h}h${pad2(m % 60)}` : `${h}h`;
}

/** The 14-cell gutter of a tool row: `HH:MM:SS  dur` in `color` (default faint); an unknown part stays blank. */
export function gutterText(startedAt?: number, elapsedMs?: number, color = (s: string) => `${DIM}${s}${RESET}`): string {
	const time = startedAt === undefined ? " ".repeat(8) : new Date(startedAt).toTimeString().slice(0, 8);
	const duration = elapsedMs === undefined ? "" : formatDuration(elapsedMs);
	return color(`${time}  ${duration.padStart(4)}`);
}

/** A subagent's spend for its row's gutter, after the time: tokens in thousands, then tool calls. */
export function agentStats(tokens: number, toolUses: number): string {
	return `${ICONS.tokens} ${Math.round(tokens / 1000)}k ${ICONS.toolUses} ${toolUses}`;
}

/**
 * A background subagent launch's state for its row, from the launch's `details`, the agent's
 * live record (`startedAt`, `completedAt`) and the final duration this launch's end event
 * left: running and counting up until the agent completes, then its final duration. The final
 * duration wins, so a resume of the same agent never reopens an earlier launch's row. Undefined
 * for any other result.
 */
export function backgroundRun(
	details: any,
	record: { startedAt?: number; completedAt?: number } | undefined,
	finalMs: number | undefined,
	now: number,
): { agentId: string; running: boolean; elapsedMs: number | undefined } | undefined {
	if (details?.status !== "background" || typeof details.agentId !== "string") return undefined;
	const agentId: string = details.agentId;
	const started = record?.startedAt;
	const completed = record?.completedAt;
	if (finalMs !== undefined || !Number.isFinite(started)) return { agentId, running: false, elapsedMs: finalMs };
	if (Number.isFinite(completed)) return { agentId, running: false, elapsedMs: Math.max(0, completed! - started!) };
	return { agentId, running: true, elapsedMs: Math.max(0, now - started!) };
}

/** Start time of a settled call: persisted `startedAt`, else result timestamp minus elapsed. */
export function startOf(details: any, timestamp?: number): number | undefined {
	const { startedAt, piTidyElapsedMs } = details ?? {};
	if (Number.isFinite(startedAt)) return startedAt;
	if (Number.isFinite(timestamp) && Number.isFinite(piTidyElapsedMs)) return timestamp! - piTidyElapsedMs;
	return undefined;
}

/** Text blocks of a tool result, joined by newlines. */
export function textFromResult(r: any): string {
	const content = r?.content;
	if (Array.isArray(content)) {
		const text = content
			.filter((x: any) => x?.type === "text" && x.text)
			.map((x: any) => x.text)
			.join("\n");
		if (text) return text;
	}
	if (typeof r?.details?.error === "string") return r.details.error;
	return "";
}

export function grepResultCounts(text: string): { matches: number; files: number } {
	if (/^No matches found/.test(text.trim())) return { matches: 0, files: 0 };
	const hits = text
		.split("\n")
		.map((line) => line.match(/^(.+):\d+:/))
		.filter((m): m is RegExpMatchArray => m !== null);
	if (hits.length > 0) return { matches: hits.length, files: new Set(hits.map((m) => m[1])).size };
	return { matches: text.trim().split("\n").filter(Boolean).length, files: 0 };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const isBuiltin = (name: string) => (BUILTIN_TOOLS as readonly string[]).includes(name);

/**
 * Colored settled summary for one call; bash appends `in <elapsed>` unless `elapsedMs` is undefined
 * (the gutter shows it). Success says nothing: bash shows only the elapsed time, other tools `N lines`
 * of result text or nothing; errors say `error`.
 */
export function summarize(name: string, result: any, isError: boolean, args: Record<string, unknown> = {}, elapsedMs?: number): string {
	const text = textFromResult(result);
	if (!isBuiltin(name)) {
		if (isError) return `${RED}error${RESET}`;
		const body = text.replace(/\s+$/, "");
		return body ? `${GREEN}${plural(body.split("\n").length, "line", "lines")}${RESET}` : "";
	}
	const exit = Number([...text.matchAll(/(?:exited with code|exit code:?) (\d+)/gi)].at(-1)?.[1] ?? 0);
	const took = elapsedMs === undefined ? "" : ` ${DIM}in ${formatElapsed(elapsedMs)}${RESET}`;
	if (isError) {
		if (name === "bash") return `${RED}${exit ? `exit ${exit}` : "error"}${RESET}${took}`;
		return `${RED}${text.split("\n")[0] || "error"}${RESET}`;
	}
	if (name === "read") return `${GREEN}${plural(text.split("\n").length, "line", "lines")}${RESET}`;
	if (name === "write") {
		const content = typeof args.content === "string" ? args.content : "";
		const lines = content.length === 0 ? 0 : (content.match(/\n/g)?.length ?? 0) + (content.endsWith("\n") ? 0 : 1);
		return `${GREEN}${plural(lines, "line", "lines")}${RESET}`;
	}
	if (name === "edit") {
		const diff = result?.details?.diff;
		if (typeof diff !== "string" || !diff) return `${GREEN}applied${RESET}`;
		const { add, del } = diffCounts(diff);
		return `${GREEN}+${add}${RESET}${DIM}/${RESET}${RED}-${del}${RESET}`;
	}
	if (name === "bash") {
		if (exit !== 0) return `${RED}exit ${exit}${RESET}${took}`;
		return elapsedMs === undefined ? "" : `${DIM}${formatElapsed(elapsedMs)}${RESET}`;
	}
	if (name === "grep") {
		const { matches, files } = grepResultCounts(text);
		return `${GREEN}${plural(matches, "match", "matches")}${RESET} ${DIM}in${RESET} ${CYAN}${plural(files, "file", "files")}${RESET}`;
	}
	const count = text.trim().split("\n").filter(Boolean).length;
	if (name === "find") return `${DIM}${plural(count, "file", "files")}${RESET}`;
	if (name === "ls") return `${DIM}${plural(count, "entry", "entries")}${RESET}`;
	return `${DIM}${plural(count, "result", "results")}${RESET}`;
}

// Argument names that usually identify a call of a tool without a tool-rows renderer, best first.
const MAIN_ARG_KEYS = ["description", "subject", "question", "query", "prompt", "url", "command", "path", "tool", "name", "agent_id", "id"];

/** The argument that best identifies a call of any tool, on one line: a known key, else the first string, searched depth-first. */
export function mainArg(args: unknown): string {
	if (typeof args === "string") return oneLine(args);
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	for (const key of MAIN_ARG_KEYS) if (typeof record[key] === "string" && record[key].trim()) return oneLine(record[key]);
	for (const value of Object.values(record)) {
		const found = typeof value === "number" ? String(value) : mainArg(value);
		if (found) return found;
	}
	return "";
}

/** A `read` of a `SKILL.md` or a `bash` command naming one: its row never expands. */
export function loadsSkill(name: string, args: Record<string, unknown>): boolean {
	if (name === "read") return typeof args.path === "string" && /(^|\/)SKILL\.md$/.test(args.path);
	return name === "bash" && typeof args.command === "string" && /SKILL\.md\b/.test(args.command);
}

/** The argument that identifies a call (command, path, pattern), on one line; other tools: `<tool> <main arg>`. */
export function argDetail(name: string, args: Record<string, unknown>): string {
	if (!isBuiltin(name)) return oneLine(`${name} ${mainArg(args)}`);
	if (name === "bash" && typeof args.command === "string") return oneLine(args.command);
	if ((name === "grep" || name === "find") && typeof args.pattern === "string")
		return oneLine(typeof args.path === "string" ? `${args.pattern} in ${args.path}` : args.pattern);
	if (typeof args.path === "string") return oneLine(args.path);
	return "";
}

/** Replace tabs with spaces at 8-column stops. */
function expandTabs(text: string): string {
	let column = 0;
	let out = "";
	for (const ch of text) {
		if (ch === "\t") {
			const spaces = 8 - (column % 8);
			out += " ".repeat(spaces);
			column += spaces;
		} else {
			out += ch;
			column++;
		}
	}
	return out;
}

/** Keep a diff line's number prefix out of tab-stop math. */
function expandDiffTabs(line: string): string {
	const numbered = line.match(/^([ +\-]\s*\d+ )(.*)$/);
	return numbered ? `${numbered[1]}${expandTabs(numbered[2])}` : expandTabs(line);
}

/** Color a unified or line-numbered diff (edit/write `details.diff`). */
export function colorizeDiff(diff: string): string[] {
	return diff.split("\n").map((raw) => {
		const line = expandDiffTabs(raw);
		if (line.startsWith("+") && !line.startsWith("+++")) return `${GREEN}${line}${RESET}`;
		if (line.startsWith("-") && !line.startsWith("---")) return `${RED}${line}${RESET}`;
		if (line.startsWith("@@")) return `${CYAN}${line}${RESET}`;
		return `${DIM}${line}${RESET}`;
	});
}

/** ctrl+o lines: bash command then output; write content numbered; edit diff; else result text. */
export function expandedLines(name: string, args: Record<string, unknown>, result: any): string[] {
	const out: string[] = [];
	if (name === "bash" && typeof args.command === "string") {
		args.command
			.replace(/\s+$/, "")
			.split("\n")
			.forEach((line, i) => out.push(`${INDENT}${i === 0 ? `${CYAN}$ ` : `${DIM}  `}${RESET}${CYAN}${line}${RESET}`));
	}
	if (name === "write" && typeof args.content === "string") {
		if (args.content.length === 0) return [`${INDENT}${DIM}(empty file)${RESET}`];
		const split = args.content.split("\n");
		const lines = args.content.endsWith("\n") ? split.slice(0, -1) : split;
		const width = String(lines.length).length;
		lines.forEach((line, i) => out.push(`${INDENT}${DIM}${String(i + 1).padStart(width, " ")} ${RESET}${expandTabs(line)}`));
		return out;
	}
	const diff = result?.details?.diff;
	if (typeof diff === "string" && diff.trim()) {
		for (const line of colorizeDiff(diff)) out.push(`${INDENT}${line}`);
		return out;
	}
	const text = textFromResult(result).replace(/\s+$/, "");
	if (text) for (const raw of text.split("\n")) out.push(`${INDENT}${DIM}${expandTabs(raw)}${RESET}`);
	return out;
}

/**
 * Lines for one call: `<icon> <reasoning>` SEP `<summary>` (summary right-aligned at render), plus expanded lines when settled and
 * expanded. Running calls show the elapsed time as summary (the renderer adds the `· ` lead).
 * With `gutter` the gutter shows the duration: settled summaries drop it, running rows have no summary.
 */
export function buildRow(
	name: string,
	args: Record<string, unknown>,
	result: any,
	opts: { isError?: boolean; isPartial?: boolean; expanded?: boolean; elapsedMs?: number; gutter?: boolean } = {},
): string[] {
	const { isError = false, isPartial = false, expanded = false, elapsedMs = 0, gutter = false } = opts;
	if (name === CODEMODE_TOOL) return codemodeRow(args ?? {}, result, { isError, isPartial, expanded, elapsedMs, gutter });
	const { reasoning, rest } = stripReasoning(args ?? {});
	const { icon, color } = style(name);
	const headline = reasoning?.trim() ? oneLine(reasoning) : `${DIM}${argDetail(name, rest)}${RESET}`;
	const head = `${iconCell(icon, color)}${color}${headline}${RESET}`;
	if (isPartial && gutter) return [head];
	const summary = isPartial
		? `${DIM}${formatElapsed(elapsedMs)}${RESET}`
		: summarize(name, result, isError, rest, gutter ? undefined : elapsedMs);
	const lines = [`${head}${SEP}${summary}`];
	if (expanded && !isPartial && !loadsSkill(name, rest ?? {})) lines.push(...expandedLines(name, rest, result));
	return lines;
}

export const CODEMODE_TOOL = "codemode";

export const CODEMODE_REASONING_GUIDELINE =
	'Start every codemode script with a "// @reasoning: <goal>" line (directly after the "// @options:" line when you use one) stating the GOAL of the script, not the tools it calls. Tools called from scripts do not take a "reasoning" argument.';

export const MISSING_REASONING_ERROR =
	'codemode scripts must start with a "// @reasoning: <goal>" line (after the "// @options:" line, if any) stating the GOAL of the script. Re-issue the call with that line.';

const DIRECTIVE = /^\/\/\s*@reasoning:\s*(.*?)\s*$/;

/** The goal of a script's leading `// @reasoning:` comment; only comment lines before the first code line count. */
export function scriptReasoning(code: unknown): string | undefined {
	if (typeof code !== "string") return undefined;
	for (const raw of code.split("\n")) {
		const line = raw.trim();
		if (line === "") continue;
		if (!line.startsWith("//")) return undefined;
		const match = line.match(DIRECTIVE);
		if (match) return match[1] || undefined;
	}
	return undefined;
}

/** First line of actual code, the row's headline when the script states no goal. */
export function firstCodeLine(code: unknown): string {
	if (typeof code !== "string") return "";
	for (const raw of code.split("\n")) {
		const line = raw.trim();
		if (line !== "" && !line.startsWith("//")) return line;
	}
	return "";
}

/**
 * Run the host's codemode extension factory against a proxy of `pi` that records the `codemode`
 * tool instead of registering it; every other call goes to the real `pi`. Undefined without a factory.
 */
export function captureCodemodeDefinition(pi: object, createCodemodeExtension: unknown): any {
	if (typeof createCodemodeExtension !== "function") return undefined;
	let captured: any;
	const proxy = new Proxy(pi, {
		get(target, key) {
			if (key === "registerTool")
				return (tool: any) => {
					if (tool?.name === CODEMODE_TOOL) captured = tool;
				};
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	createCodemodeExtension()(proxy);
	return captured;
}

const CALL_MARK: Record<string, string> = {
	ok: `${GREEN}${ICONS.ok}${RESET}`,
	error: `${RED}${ICONS.error}${RESET}`,
	cancelled: `${DIM}⊘${RESET}`,
	running: `${DIM}…${RESET}`,
};
const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/;

/** Output up to this many lines shows on the collapsed row. */
export const SHORT_OUTPUT_LINES = 5;

const nestedCalls = (result: any): any[] => (Array.isArray(result?.details?.calls) ? result.details.calls : []);

/** A nested call's duration in whole seconds: "<1s", "13s". */
const callSeconds = (ms: number) => (ms < 1000 ? "<1s" : `${Math.round(ms / 1000)}s`);

/** First line of an error that is not a script result (the call was rejected before running), else "". */
export function codemodeRejection(result: any): string {
	const text = textFromResult(result);
	return /^Script (completed|failed)\n/.test(text) ? "" : oneLine(text.split("\n")[0]);
}

/** The script's own output: every text block after the `Script …` header block. */
function codemodeOutput(result: any): string[] {
	const texts: string[] = (Array.isArray(result?.content) ? result.content : [])
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text);
	if (texts.length > 0 && SCRIPT_HEADER.test(texts[0])) {
		texts[0] = texts[0].replace(SCRIPT_HEADER, "");
		if (texts[0] === "") texts.shift();
	}
	const text = texts.join("\n").replace(/\s+$/, "");
	return text ? text.split("\n") : [];
}

/** Output short enough for the collapsed row, else none (ctrl+o shows it); a rejected call has none. */
function codemodeShortOutput(result: any, isError: boolean): string[] {
	if (isError && codemodeRejection(result)) return [];
	const lines = codemodeOutput(result);
	return lines.length <= SHORT_OUTPUT_LINES ? lines : [];
}

/**
 * A codemode call: `<icon> <goal>` SEP `N calls` (red `failed (N calls)`), then one line per nested call
 * (mark, tool, duration, arguments), a rejected call's reason, and short output. Expanded: nested
 * failures, the script, then output not already shown.
 */
export function codemodeRow(
	args: Record<string, unknown>,
	result: any,
	opts: { isError: boolean; isPartial: boolean; expanded: boolean; elapsedMs: number; gutter: boolean },
): string[] {
	const { isError, isPartial, expanded, elapsedMs, gutter } = opts;
	const goal = scriptReasoning(args.code);
	const head = `${iconCell(ICONS.codemode, MAGENTA)}${MAGENTA}${goal ? oneLine(goal) : `${DIM}${oneLine(firstCodeLine(args.code))}`}${RESET}`;
	if (isPartial) return gutter ? [head] : [`${head}${SEP}${DIM}${formatElapsed(elapsedMs)}${RESET}`];
	const calls = nestedCalls(result);
	const took = gutter ? "" : ` in ${formatElapsed(elapsedMs)}`;
	const count = plural(calls.length, "call", "calls");
	const summary = isError ? `${RED}failed${RESET} ${DIM}(${count})${took}${RESET}` : `${DIM}${count}${took}${RESET}`;
	const lines = [`${head}${SEP}${summary}`];
	for (const call of calls) {
		const mark = CALL_MARK[call?.status] ?? CALL_MARK.running;
		const duration = typeof call?.durationMs === "number" ? ` ${DIM}${callSeconds(call.durationMs)}${RESET}` : "";
		const callArgs = oneLine(String(call?.args ?? ""));
		lines.push(`${INDENT}${mark} ${call?.status === "error" ? RED : BOLD}${call?.name ?? "?"}${RESET}${duration}${callArgs ? ` ${DIM}${callArgs}${RESET}` : ""}`);
	}
	const rejection = isError ? codemodeRejection(result) : "";
	if (rejection) lines.push(`${INDENT}${RED}${rejection}${RESET}`);
	const short = codemodeShortOutput(result, isError);
	for (const line of short) lines.push(`${INDENT}${expandTabs(line)}`);
	if (!expanded) return lines;
	for (const call of calls)
		if (typeof call?.error === "string") lines.push(`${INDENT}${RED}${ICONS.error} ${call?.name ?? "?"}: ${oneLine(call.error)}${RESET}`);
	if (typeof args.code === "string")
		for (const line of args.code.replace(/\s+$/, "").split("\n")) lines.push(`${INDENT}${CYAN}${expandTabs(line)}${RESET}`);
	if (!short.length && !rejection) for (const line of codemodeOutput(result)) lines.push(`${INDENT}${DIM}${expandTabs(line)}${RESET}`);
	return lines;
}

/** A skill invocation: `<icon> skill <name>`, its full text below when expanded. */
export function skillRow(name: string, content: string, expanded: boolean): string[] {
	const head = `${iconCell(ICONS.skill, MAGENTA)}${MAGENTA}skill ${oneLine(name)}${RESET}`;
	if (!expanded) return [head];
	const body = content.replace(/\s+$/, "");
	return [head, ...(body ? body.split("\n").map((line) => `${INDENT}${DIM}${expandTabs(line)}${RESET}`) : [])];
}

/** JSON-Schema fragment for the injected goal field. */
export const REASONING_PROPERTY = {
	type: "string",
	description:
		'Goal of this call (≤12 words), not its target: path/command are shown already. E.g. "confirm the map leak is fixed".',
} as const;

/** Clone a JSON-schema params object with a required `reasoning` property first. */
export function withReasoning(schema: any): any {
	const properties = { reasoning: REASONING_PROPERTY, ...(schema?.properties ?? {}) };
	const required = Array.from(new Set(["reasoning", ...(schema?.required ?? [])]));
	return { ...schema, properties, required };
}

/** Split off the injected `reasoning`, keeping every other argument. */
export function stripReasoning(params: any): { reasoning?: string; rest: any } {
	if (!params || typeof params !== "object" || !Object.hasOwn(params, "reasoning")) return { rest: params };
	const { reasoning, ...rest } = params;
	return { reasoning: typeof reasoning === "string" ? reasoning : undefined, rest };
}

/** Fill an omitted `reasoning` with "" so a codemode-script call passes validation. */
export function fillMissingReasoning(args: any): any {
	if (!args || typeof args !== "object" || Array.isArray(args) || Object.hasOwn(args, "reasoning")) return args;
	return { ...args, reasoning: "" };
}

/**
 * Wrap a built-in tool: `reasoning` injected into its schema and stripped before `execute`;
 * when `tolerateMissing()` holds, `prepareArguments` fills a missing one.
 */
export function composeTool<T extends { name: string; parameters: any; execute: (...a: any[]) => any; prepareArguments?: (a: unknown) => unknown }>(
	source: T,
	tolerateMissing: () => boolean,
): T & { prepareArguments: (a: unknown) => unknown } {
	if (Object.hasOwn(source.parameters?.properties ?? {}, "reasoning")) throw new Error(`${source.name} schema already has reasoning`);
	return {
		...source,
		parameters: withReasoning(source.parameters),
		prepareArguments(args: unknown) {
			const prepared = source.prepareArguments ? source.prepareArguments.call(source, args) : args;
			return tolerateMissing() ? fillMissingReasoning(prepared) : prepared;
		},
		execute(id: string, params: any, ...more: any[]) {
			return source.execute.call(source, id, stripReasoning(params).rest, ...more);
		},
	};
}

/** One successful edit/write recorded during a turn; `diff` is its raw `details.diff`. */
export interface TurnDiff {
	tool: string;
	path: string;
	diff: string;
}

/** `~`-relative path for paths under the home directory. */
export function shortPath(path: string, home = homedir()): string {
	return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Added and removed lines of an edit/write `details.diff`. */
export function diffCounts(diff: string): { add: number; del: number } {
	let add = 0;
	let del = 0;
	for (const l of diff.split("\n")) {
		if (l.startsWith("+") && !l.startsWith("+++")) add++;
		if (l.startsWith("-") && !l.startsWith("---")) del++;
	}
	return { add, del };
}

/**
 * The right-column label for an edit/write: the file name, uncolored (the counts are in the row's
 * summary). Empty when the diff has no changed lines.
 */
export function statLine(path: string, diff: unknown): string {
	if (typeof diff !== "string") return "";
	const { add, del } = diffCounts(diff);
	return add || del ? basename(path) : "";
}

/** The `/diff` recap: header, then per file `<edit icon> <short path>` and its colorized diff. */
export function buildTurnDiffBlock(diffs: TurnDiff[], home = homedir()): string[] {
	const n = diffs.length;
	const lines = [`${iconCell(ICONS.diff, MAGENTA)}${BOLD}last turn diff${RESET} ${DIM}(${n} file${n === 1 ? "" : "s"})${RESET}`];
	diffs.forEach((d, i) => {
		if (i > 0) lines.push("");
		const { icon, color } = style(d.tool);
		lines.push(`${iconCell(icon, color)}${color}${BOLD}${shortPath(d.path, home)}${RESET}`);
		if (d.diff.trim()) lines.push(...colorizeDiff(d.diff.replace(/\s+$/, "")).map((l) => INDENT + l));
		else lines.push(`${INDENT}${DIM}(new file / full overwrite — no line diff)${RESET}`);
	});
	return lines;
}

// A pasted clipboard image: Pi writes it to `<tmpdir>/pi-clipboard-<uuid>.<ext>` and inserts the path.
const CLIPBOARD_IMAGE = /\S*pi-clipboard-[0-9a-f-]+\.\w+/g;

/** `text` with each pasted clipboard image path shown as `[imgN]`; `seen` numbers paths in first-seen order. */
export function labelClipboardImages(text: string, seen: Map<string, number>): string {
	return text.replace(CLIPBOARD_IMAGE, (path) => {
		if (!seen.has(path)) seen.set(path, seen.size + 1);
		return `[img${seen.get(path)}]`;
	});
}

/** The pasted images a draft still holds: each known `[imgN]` label in `text`, once, in label order. */
export function draftImages(text: string, seen: Map<string, number>): Array<{ label: string; path: string }> {
	const paths = new Map([...seen].map(([path, n]) => [n, path]));
	const found = new Set([...text.matchAll(/\[img(\d+)\]/g)].map((m) => Number(m[1])).filter((n) => paths.has(n)));
	return [...found].sort((a, b) => a - b).map((n) => ({ label: `[img${n}]`, path: paths.get(n)! }));
}

// A kitty (`ESC _G`) or iTerm2 (`ESC ]1337;File=`) image sequence: its own placement, not text width.
const IMAGE_SEQUENCE = /\x1b_G|\x1b\]1337;File=/;

/** Cells per draft thumbnail, and the gap between two. */
export const THUMB = { cols: 20, rows: 6, gap: 2 };

/**
 * Draft thumbnails side by side in the text column, each label dim under its picture. A picture's
 * lines are an image's own render: a kitty sequence (which leaves the cursor where it was) on the
 * first line, blanks below; or one fallback text line when the terminal shows no images. Each cell
 * is padded to `THUMB.cols`, so the next picture starts in its own column.
 */
export function thumbRow(
	thumbs: Array<{ label: string; lines: string[] }>,
	W: number,
	width: (line: string) => number,
	fit: (line: string, w: number) => string,
): string[] {
	if (!thumbs.length) return [];
	const margin = " ".repeat(frame(W, 0).iconStart + ICON_COL);
	const cell = (line: string) => {
		if (IMAGE_SEQUENCE.test(line)) return line + " ".repeat(THUMB.cols + THUMB.gap);
		const text = fit(line, THUMB.cols);
		return text + " ".repeat(THUMB.cols + THUMB.gap - width(text));
	};
	// As many pictures per row as fit; the rest wrap to the next row.
	const perRow = Math.max(1, Math.floor((W - margin.length + THUMB.gap) / (THUMB.cols + THUMB.gap)));
	const rows: string[] = [];
	for (let s = 0; s < thumbs.length; s += perRow) {
		const group = thumbs.slice(s, s + perRow);
		const height = Math.max(...group.map((t) => t.lines.length));
		for (let i = 0; i < height; i++) rows.push(group.map((t) => cell(t.lines[i] ?? "")).join(""));
		rows.push(group.map((t) => cell(`${DIM}${t.label}${RESET}`)).join(""));
	}
	return rows.map((row) => {
		const line = (margin + row).trimEnd();
		return IMAGE_SEQUENCE.test(line) ? line : fit(line, W);
	});
}

/** `text` with each `[imgN]` label from `labelClipboardImages` turned back into its path; unknown labels stay. */
export function expandClipboardLabels(text: string, seen: Map<string, number>): string {
	const paths = new Map([...seen].map(([path, n]) => [n, path]));
	return text.replace(/\[img(\d+)\]/g, (label, n) => paths.get(Number(n)) ?? label);
}
