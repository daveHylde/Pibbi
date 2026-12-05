/**
 * Pibbi resume picker.
 *
 * `/sessions` lists the main sessions of the current folder — subagent
 * sessions left out — titled by their name or first user message, newest
 * first, and switches to the one picked with enter.
 *
 * It ships as `/sessions` because the built-in `/resume` cannot be taken over:
 * pi's interactive editor matches `/resume` in its submit handler before
 * extension commands are looked up, so an extension command of that name never
 * runs.
 *
 * The rules (what counts as a main session, titles, order) live in the pure
 * `session-index.ts`. This file loads the metadata and draws the list. Loading
 * parses only the header, session-name entries and the first user message of
 * each file; it never decodes message text. A subagent file is dropped after
 * its first 16 KiB. A main session file is streamed whole, a chunk at a time,
 * because `/name` can append a name anywhere in it.
 *
 * The interfaces below mirror the host extension API this file uses so the file
 * typechecks without the host package installed.
 */

import { createReadStream } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import { fitTitle, formatAge, isSubagentName, sessionRows, type SessionMeta, type SessionRow } from "./session-index.ts";

/** The command this extension registers (see the file comment for why not `resume`). */
export const COMMAND_NAME = "sessions";

export interface PickerTheme {
	fg(color: "accent" | "dim", text: string): string;
}

export interface PickerKeybindings {
	matches(data: string, id: "tui.select.up" | "tui.select.down" | "tui.select.confirm" | "tui.select.cancel"): boolean;
}

export interface PickerComponent {
	render(width: number): string[];
	handleInput?(data: string): void;
	invalidate(): void;
}

export interface PickerContext {
	hasUI: boolean;
	sessionManager: { getSessionDir(): string };
	ui: {
		notify(message: string, kind?: "info" | "warning" | "error"): void;
		custom<T>(
			factory: (
				tui: { requestRender(): void },
				theme: PickerTheme,
				keybindings: PickerKeybindings,
				done: (result: T) => void,
			) => PickerComponent,
		): Promise<T>;
	};
	switchSession(sessionPath: string): Promise<{ cancelled: boolean }>;
}

export interface ResumePickerPi {
	registerCommand(
		name: string,
		options: { description: string; handler: (args: string, ctx: PickerContext) => unknown },
	): void;
}

/** Bytes read first: the header and, for a subagent, the name it sets right after. */
const HEAD_BYTES = 16 * 1024;
const SESSION_INFO = Buffer.from('"type":"session_info"');
const CONCURRENCY = 16;

function parseLine(text: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

/** The line of `buffer` that contains byte `at`. */
function lineAt(buffer: Buffer, at: number): string {
	const start = buffer.lastIndexOf(0x0a, at) + 1;
	const end = buffer.indexOf(0x0a, at);
	return buffer.toString("utf8", start, end === -1 ? buffer.length : end);
}

/** What a scan has found so far: the latest name entry and the first user text. */
interface ScanState {
	name?: string;
	firstMessage?: string;
}

const USER_ROLE = Buffer.from('"role":"user"');

function userText(entry: Record<string, unknown>): string | undefined {
	const message = entry.message as { role?: unknown; content?: unknown } | undefined;
	if (entry.type !== "message" || message?.role !== "user") return undefined;
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join(" ");
}

/**
 * Updates `state` from the lines of `buffer`, parsing only lines that hold a
 * name entry or, until one with text is found, a user message. A line cut off
 * at the end of `buffer` fails to parse and is ignored.
 */
function scan(buffer: Buffer, state: ScanState): void {
	for (let at = buffer.indexOf(SESSION_INFO); at !== -1; at = buffer.indexOf(SESSION_INFO, at + 1)) {
		const entry = parseLine(lineAt(buffer, at));
		if (entry?.type === "session_info") state.name = typeof entry.name === "string" ? entry.name : undefined;
	}
	for (let at = buffer.indexOf(USER_ROLE); state.firstMessage === undefined && at !== -1; at = buffer.indexOf(USER_ROLE, at + 1)) {
		const entry = parseLine(lineAt(buffer, at));
		const text = entry && userText(entry);
		if (text) state.firstMessage = text;
	}
}

/** Scans a whole file a chunk at a time, so memory stays bounded by the longest line. */
async function scanFile(path: string): Promise<ScanState> {
	const state: ScanState = {};
	let carry: Buffer = Buffer.alloc(0);
	for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 }) as AsyncIterable<Buffer>) {
		const buffer = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
		const end = buffer.lastIndexOf(0x0a) + 1;
		scan(buffer.subarray(0, end), state);
		carry = buffer.subarray(end);
	}
	scan(carry, state);
	return state;
}

async function readHead(path: string): Promise<{ head: Buffer; size: number; mtimeMs: number }> {
	const file = await open(path, "r");
	try {
		const { size, mtimeMs } = await file.stat();
		const head = Buffer.alloc(Math.min(size, HEAD_BYTES));
		const { bytesRead } = await file.read(head, 0, head.length, 0);
		return { head: head.subarray(0, bytesRead), size, mtimeMs };
	} finally {
		await file.close();
	}
}

/** Metadata of one session file, or undefined when it is not a session. */
async function readSessionMeta(path: string): Promise<SessionMeta | undefined> {
	const { head, size, mtimeMs } = await readHead(path);
	const newline = head.indexOf(0x0a);
	const header = parseLine(head.toString("utf8", 0, newline === -1 ? head.length : newline));
	if (header?.type !== "session") return undefined;
	const parentSessionPath = typeof header.parentSession === "string" ? header.parentSession : undefined;
	const headState: ScanState = {};
	scan(head, headState);
	// A subagent names itself right after the header; its body is never needed.
	if (parentSessionPath && isSubagentName(headState.name)) {
		return { path, name: headState.name, parentSessionPath, modified: Math.round(mtimeMs), firstMessage: "" };
	}
	const { name, firstMessage } = size > head.length ? await scanFile(path) : headState;
	return { path, name, parentSessionPath, modified: Math.round(mtimeMs), firstMessage: firstMessage ?? "" };
}

/** Metadata of every session file in `dir`; a missing directory has none. */
export async function loadSessionMetas(dir: string): Promise<SessionMeta[]> {
	let files: string[];
	try {
		files = (await readdir(dir)).filter((file) => file.endsWith(".jsonl"));
	} catch {
		return [];
	}
	const metas: SessionMeta[] = [];
	for (let i = 0; i < files.length; i += CONCURRENCY) {
		const batch = await Promise.all(
			files.slice(i, i + CONCURRENCY).map((file) => readSessionMeta(join(dir, file)).catch(() => undefined)),
		);
		for (const meta of batch) if (meta) metas.push(meta);
	}
	return metas;
}

const VISIBLE_ROWS = 12;

/** The picker list: one row per session (title, age), enter picks, escape cancels. */
export class SessionPicker implements PickerComponent {
	private selected = 0;
	private readonly rows: readonly SessionRow[];
	private readonly now: number;
	private readonly theme: PickerTheme;
	private readonly keybindings: PickerKeybindings;
	private readonly done: (path: string | undefined) => void;
	private readonly requestRender: () => void;

	constructor(
		rows: readonly SessionRow[],
		now: number,
		theme: PickerTheme,
		keybindings: PickerKeybindings,
		done: (path: string | undefined) => void,
		requestRender: () => void = () => undefined,
	) {
		this.rows = rows;
		this.now = now;
		this.theme = theme;
		this.keybindings = keybindings;
		this.done = done;
		this.requestRender = requestRender;
	}

	render(width: number): string[] {
		const first = Math.max(0, Math.min(this.selected - Math.floor(VISIBLE_ROWS / 2), this.rows.length - VISIBLE_ROWS));
		const lines = [this.theme.fg("accent", "Resume a session")];
		for (const [offset, row] of this.rows.slice(first, first + VISIBLE_ROWS).entries()) {
			const isSelected = first + offset === this.selected;
			const age = formatAge(row.modified, this.now);
			const titleWidth = Math.max(0, width - 2 - 1 - age.length);
			const title = fitTitle(row.title || "(empty session)", titleWidth);
			const line = `${isSelected ? "› " : "  "}${title}${" ".repeat(titleWidth - visibleWidth(title))} ${this.theme.fg("dim", age)}`;
			lines.push(isSelected ? this.theme.fg("accent", line) : line);
		}
		if (this.rows.length > VISIBLE_ROWS) lines.push(this.theme.fg("dim", `  ${this.selected + 1}/${this.rows.length}`));
		lines.push(this.theme.fg("dim", "↑↓ move · enter open · esc cancel"));
		return lines.map((line) => truncateToWidth(line, width, ""));
	}

	handleInput(data: string): void {
		if (this.keybindings.matches(data, "tui.select.confirm")) this.done(this.rows[this.selected]?.path);
		else if (this.keybindings.matches(data, "tui.select.cancel")) this.done(undefined);
		else if (this.keybindings.matches(data, "tui.select.up")) this.move(-1);
		else if (this.keybindings.matches(data, "tui.select.down")) this.move(1);
	}

	invalidate(): void {}

	private move(by: number): void {
		const next = Math.max(0, Math.min(this.rows.length - 1, this.selected + by));
		if (next === this.selected) return;
		this.selected = next;
		this.requestRender();
	}
}

async function openPicker(ctx: PickerContext): Promise<void> {
	const rows = sessionRows(await loadSessionMetas(ctx.sessionManager.getSessionDir()));
	if (rows.length === 0) {
		ctx.ui.notify("No sessions to resume in this folder.", "info");
		return;
	}
	const now = Date.now();
	const path = await ctx.ui.custom<string | undefined>(
		(tui, theme, keybindings, done) => new SessionPicker(rows, now, theme, keybindings, done, () => tui.requestRender()),
	);
	if (path) await ctx.switchSession(path);
}

export default function resumePickerExtension(pi: ResumePickerPi): void {
	pi.registerCommand(COMMAND_NAME, {
		description: "Resume a main session of this folder",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			await openPicker(ctx);
		},
	});
}
