/**
 * Session index: the pure rules that turn session metadata into resume-picker
 * rows. No I/O here; the picker loads the metadata and renders the rows.
 */

import { visibleWidth } from "@earendil-works/pi-tui";

/** What the picker knows about one session file: header, name and first user message. */
export interface SessionMeta {
	path: string;
	/** Latest session_info name, if any. */
	name?: string;
	/** Header `parentSession`: set for subagent, handoff and fork sessions. */
	parentSessionPath?: string;
	/** Last activity, epoch ms. */
	modified: number;
	/** First user message text, raw. */
	firstMessage: string;
}

/** One picker row: the session it opens, its title and its last activity. */
export interface SessionRow {
	path: string;
	title: string;
	modified: number;
}

/** pi-subagents names its sessions `<type>#<8 hex>`. */
const SUBAGENT_NAME = /^[\w-]+#[0-9a-f]{8}$/i;

/** Whether `name` is a pi-subagents session name (`<type>#<8 hex>`). */
export function isSubagentName(name: string | undefined): boolean {
	return SUBAGENT_NAME.test(name ?? "");
}

function isSubagent(session: SessionMeta): boolean {
	return session.parentSessionPath !== undefined && isSubagentName(session.name);
}

/** One line of plain text: whitespace collapsed, control characters (escape codes) dropped. */
function oneLine(text: string): string {
	return text
		.replace(/\s+/g, " ")
		.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
		.trim();
}

/** A real name: not empty, not the stray "main", not a subagent-style `<type>#<id>`. */
function realName(name: string | undefined): string | undefined {
	const trimmed = oneLine(name ?? "");
	if (trimmed === "" || trimmed === "main" || isSubagentName(trimmed)) return undefined;
	return trimmed;
}

/**
 * Known prompt boilerplate and what it reduces to. A skill invocation keeps
 * the skill as `/<name>` so the title still says what the session was for.
 */
const BOILERPLATE: ReadonlyArray<[RegExp, string]> = [
	// A `/skill:x args` expanded by pi: `<skill name="x" …>body</skill>\n\nargs`.
	[/^<skill name="([^"]+)"[^>]*>[\s\S]*?<\/skill>/, "/$1 "],
	// Pibbi's skill prompts: "Use the `x` skill: read … and follow it. Context: args".
	[/^Use the `([^`]+)` skill: read .*? and follow it\.(?: (?:Context|Extra guidance):)?/, "/$1 "],
	// Handoff and resume kick-offs: only the focus says what the session is about.
	[/^Read (?:the handoff document at )?\S+ and continue the work it describes\. Focus:/, ""],
];

function firstMessageTitle(message: string): string {
	let title = message.trim();
	for (const [pattern, replacement] of BOILERPLATE) title = title.replace(pattern, replacement);
	return oneLine(title);
}

/** Picker rows for the main sessions in `sessions`. */
export function sessionRows(sessions: readonly SessionMeta[]): SessionRow[] {
	return sessions
		.filter((session) => !isSubagent(session))
		.map((session) => ({
			path: session.path,
			title: realName(session.name) ?? firstMessageTitle(session.firstMessage),
			modified: session.modified,
		}))
		.sort((a, b) => b.modified - a.modified);
}

/** `title` cut to `width` terminal columns (wide characters count two), ending in "…" when cut. */
export function fitTitle(title: string, width: number): string {
	if (visibleWidth(title) <= width) return title;
	if (width <= 0) return "";
	let cut = "";
	let used = 0;
	for (const { segment } of new Intl.Segmenter().segment(title)) {
		const segmentWidth = visibleWidth(segment);
		if (used + segmentWidth > width - 1) break;
		cut += segment;
		used += segmentWidth;
	}
	return `${cut}…`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Compact age of `modified` at `now`: "now", "5m", "3h", "2d", "1w", "4mo", "1y". */
export function formatAge(modified: number, now: number): string {
	const elapsed = now - modified;
	if (elapsed < MINUTE) return "now";
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
	if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d`;
	if (elapsed < 30 * DAY) return `${Math.floor(elapsed / (7 * DAY))}w`;
	if (elapsed < 365 * DAY) return `${Math.floor(elapsed / (30 * DAY))}mo`;
	return `${Math.floor(elapsed / (365 * DAY))}y`;
}
