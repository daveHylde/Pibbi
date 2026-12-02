/**
 * Pibbi copy-last.
 *
 * `/copy-last` and `ctrl+shift+y` put the assistant's last text reply on the
 * clipboard; `/edit-last` and `ctrl+shift+e` open it in Pi's popup editor and
 * copy the edited version. The reply is captured when it arrives
 * (`message_end`), so copying or editing costs no model call and re-runs
 * nothing — the last answer stays reachable after the transcript scrolls away
 * or the session is compacted.
 *
 * Clipboard tools own the selection and stay alive to serve later paste
 * requests: waiting for wl-copy, xclip or clip.exe to *exit* hangs forever. So
 * each one is spawned detached, fed on stdin and unref'd, and only its *spawn*
 * is awaited — milliseconds, not the daemon's lifetime. That await is what
 * turns "wl-copy is not installed" into a clear notification instead of a crash
 * from an unhandled `error` event, and it keeps the "Copied N chars" claim
 * honest.
 *
 * The interfaces below mirror the host extension API this file uses so the file
 * typechecks without the host package installed.
 */

import { spawn } from "node:child_process";

/** One part of a structured message: only `text` parts carry copyable output. */
interface MessagePart {
	type?: string;
	text?: string;
}

/** Enough of the host's `ctx.ui` for these commands: feedback plus one editor. */
export interface CopyLastUi {
	notify(message: string, kind?: "info" | "warning" | "error"): void;
	editor(title: string, text: string): Promise<string | undefined>;
}

export interface CopyLastContext {
	ui: CopyLastUi;
}

type NotifyKind = "info" | "warning" | "error";
type Handler = (ctx: CopyLastContext) => void | Promise<void>;

/** The host surface this extension registers on. */
export interface CopyLastPi {
	on(event: "message_end", handler: (event: { message?: unknown }) => void | Promise<void>): void;
	registerCommand(name: string, options: { description: string; handler: (args: string, ctx: CopyLastContext) => void | Promise<void> }): void;
	registerShortcut(shortcut: string, options: { description: string; handler: Handler }): void;
}

/** The environment variables that pick a clipboard tool, plus WSL detection. */
export interface ClipboardEnvironment {
	WSL_DISTRO_NAME?: string;
	WSLENV?: string;
	TERMUX_VERSION?: string;
	WAYLAND_DISPLAY?: string;
	DISPLAY?: string;
}

/** What the clipboard attempt produced, so the caller can say something true. */
export type CopyResult =
	| { copied: true; command: string[] }
	| { copied: false; why: "no-tool" }
	| { copied: false; why: "spawn-failed"; command: string[] };

/** The messages this extension shows. Kept in one place so the README and smoke agree. */
export const NOTICES = {
	empty: "No output yet.",
	noTool:
		"No clipboard tool found: use wl-copy (Wayland), xclip (X11), pbcopy (macOS), clip.exe (WSL) or termux-clipboard-set (Termux).",
	spawnFailed: (command: string): string => `Copying failed: could not run ${command}.`,
	copied: (chars: number): string => `Copied ${chars} chars to clipboard.`,
	edited: (chars: number): string => `Edited copy on clipboard (${chars} chars).`,
} as const;

/**
 * The assistant's text from one `message_end` payload, or `null` when the
 * message carries none (a user turn, a tool-only answer, blank output).
 *
 * Text parts are joined with newlines, the way Pi renders them; thinking and
 * tool-call parts are dropped, since pasting them would paste the model's
 * working, not its answer.
 */
export function assistantText(message: unknown): string | null {
	const { role, content } = (message ?? {}) as { role?: unknown; content?: unknown };
	if (role !== "assistant") return null;
	if (typeof content === "string") return content.trim() ? content : null;
	if (!Array.isArray(content)) return null;
	const text = content
		.filter((part): part is MessagePart => typeof part === "object" && part !== null && (part as MessagePart).type === "text")
		.map((part) => part.text ?? "")
		.join("\n");
	return text.trim() ? text : null;
}

/**
 * The clipboard command for this session, or `null` when none applies.
 *
 * macOS and WSL are handled rather than left to a DISPLAY heuristic: `WSLg` sets
 * `DISPLAY` on Windows-to-Linux installs, where `xclip` is not installed but
 * `clip.exe` is. WSL therefore wins over X11, and Termux (Android's own
 * clipboard) wins over both.
 */
export function clipboardCommand(env: ClipboardEnvironment, platform: string = process.platform): string[] | null {
	if (platform === "darwin") return ["pbcopy"];
	if (env.TERMUX_VERSION) return ["termux-clipboard-set"];
	if (env.WSL_DISTRO_NAME || env.WSLENV !== undefined) return ["clip.exe"];
	if (env.WAYLAND_DISPLAY) return ["wl-copy", "--type", "text/plain"];
	if (env.DISPLAY) return ["xclip", "-selection", "clipboard"];
	return null;
}

/** The subset of `child_process.spawn` this module uses — the seam the tests stub. */
export type SpawnLike = (
	command: string,
	args: string[],
	options: { stdio: ["pipe", "ignore", "ignore"]; detached: true },
) => {
	stdin: { end(text?: string): void; on?(event: "error", listener: (error: Error) => void): unknown } | null;
	once(event: "spawn", listener: () => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
	unref(): void;
};

/**
 * Put `text` on the clipboard through whichever tool this session offers.
 *
 * Resolves as soon as the tool has started — not when it exits, which it will
 * not, since it has to outlive the copy to serve the paste. A started tool is
 * unref'd so Pi can exit without waiting for it either.
 */
export async function copyToClipboard(
	text: string,
	options: {
		env?: ClipboardEnvironment;
		platform?: string;
		spawnImpl?: SpawnLike;
	} = {},
): Promise<CopyResult> {
	const command = clipboardCommand(options.env ?? (process.env as ClipboardEnvironment), options.platform);
	if (!command) return { copied: false, why: "no-tool" };

	const spawnImpl = (options.spawnImpl ?? spawn) as unknown as SpawnLike;
	const child = spawnImpl(command[0], command.slice(1), { stdio: ["pipe", "ignore", "ignore"], detached: true });
	const started = await new Promise<boolean>((resolve) => {
		child.once("spawn", () => resolve(true));
		child.once("error", () => resolve(false));
	});
	if (!started) return { copied: false, why: "spawn-failed", command };

	// Feed the text after the tool is up: a tool that refuses stdin mid-write
	// must not surface as an unhandled stream error in the session.
	child.stdin?.on?.("error", () => undefined);
	try {
		child.stdin?.end(text);
	} catch {
		/* the copy still stands as far as the tool is concerned */
	}
	child.unref();
	return { copied: true, command };
}

/** The notification for a failed or successful copy, or `null` when it worked silently. */
function noticeFor(result: CopyResult, chars: number): { message: string; kind: NotifyKind } | null {
	if (result.copied) return { message: NOTICES.copied(chars), kind: "info" };
	if (result.why === "no-tool") return { message: NOTICES.noTool, kind: "error" };
	return { message: NOTICES.spawnFailed(result.command[0]), kind: "error" };
}

export default function copyLastExtension(pi: CopyLastPi): void {
	let lastText: string | null = null;

	pi.on("message_end", (event) => {
		const text = assistantText(event.message);
		if (text !== null) lastText = text;
	});

	const copy = async (ctx: CopyLastContext, text: string, edited = false): Promise<void> => {
		const result = await copyToClipboard(text);
		const notice = noticeFor(result, text.length);
		if (notice) ctx.ui.notify(notice.message, notice.kind);
		else if (edited) ctx.ui.notify(NOTICES.edited(text.length), "info");
	};

	const copyLast = async (ctx: CopyLastContext): Promise<void> => {
		if (lastText === null) {
			ctx.ui.notify(NOTICES.empty, "warning");
			return;
		}
		await copy(ctx, lastText);
	};

	const editLast = async (ctx: CopyLastContext): Promise<void> => {
		if (lastText === null) {
			ctx.ui.notify(NOTICES.empty, "warning");
			return;
		}
		const edited = await ctx.ui.editor("Last output — ctrl+s to save, esc to cancel", lastText);
		if (edited === undefined || edited === lastText) return;
		lastText = edited;
		await copy(ctx, edited, true);
	};

	pi.registerCommand("copy-last", {
		description: "Copy the last assistant output to the clipboard",
		handler: (_args, ctx) => copyLast(ctx),
	});
	pi.registerCommand("edit-last", {
		description: "Open the last assistant output in a popup editor, copy the edited version",
		handler: (_args, ctx) => editLast(ctx),
	});
	pi.registerShortcut("ctrl+shift+y", { description: "Copy the last output to the clipboard", handler: copyLast });
	pi.registerShortcut("ctrl+shift+e", { description: "Open the last output in a popup editor", handler: editLast });
}
