/**
 * `!!cmd` output in a dismissable panel above the editor instead of a chat card.
 *
 * Core draws the `!` card into the chat container and no extension API removes it, so Enter on
 * `!!…` is consumed here before core dispatches it (only while the editor has focus and no
 * autocomplete list is open). The command runs through Pi's local bash backend, capped
 * (command-cap.ts); a bounded tail of its output streams into a widget. While the panel is open the first Esc is its own, even
 * with an agent turn streaming: it aborts a running command, or closes a finished panel, and
 * core never sees it. The next Esc reaches core's interrupt chain. Nothing reaches the session.
 * Single `!cmd` is left to core (command-cap.ts caps it too).
 */
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, isKeyRelease, matchesKey, replaceControlCharacters, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

import { cappedBashOperations } from "./command-cap.ts";

export const WIDGET_KEY = "pibbi-bang-panel";
export const MAX_LINES = 15;

export type PanelState = "none" | "running" | "done";
export type Action = { kind: "run"; command: string } | { kind: "abort" } | { kind: "dismiss" } | undefined;

/** Command of a `!!` editor submit, or undefined for anything else (single `!` included). */
export function bangCommand(editorText: string): string | undefined {
	const text = editorText.trim();
	if (!text.startsWith("!!")) return undefined;
	const command = text.slice(2).trim();
	return command || undefined;
}

/**
 * What a key does. `editorReady` is true when the editor has focus with no autocomplete list
 * open; otherwise the key belongs to whatever has focus. An open panel consumes Esc, so it never
 * also interrupts a streaming agent turn.
 */
export function route(key: "enter" | "escape" | "other", editorText: string, panel: PanelState, editorReady: boolean): Action {
	if (!editorReady) return undefined;
	if (key === "enter") {
		const command = bangCommand(editorText);
		return command ? { kind: "run", command } : undefined;
	}
	if (key !== "escape") return undefined;
	if (panel === "running") return { kind: "abort" };
	if (panel === "done") return { kind: "dismiss" };
	return undefined;
}

/** One output line with terminal sequences and carriage-return rewrites resolved. */
export function cleanLine(line: string): string {
	const text = stripTerminalSequences(line.replace(/\r$/, ""));
	return replaceControlCharacters(text.slice(text.lastIndexOf("\r") + 1).replace(/\t/g, "  "));
}

const MAX_PARTIAL = 4096;

/** Bounded output tail: the last `MAX_LINES` complete lines, a count of older ones, and the open line. */
export class Tail {
	lines: string[] = [];
	dropped = 0;
	partial = "";
	push(text: string): void {
		const parts = (this.partial + text).split("\n");
		this.partial = parts.pop()!.slice(-MAX_PARTIAL);
		for (const part of parts.slice(-MAX_LINES)) this.lines.push(cleanLine(part));
		this.dropped += Math.max(0, parts.length - MAX_LINES);
		const over = this.lines.length - MAX_LINES;
		if (over > 0) {
			this.lines.splice(0, over);
			this.dropped += over;
		}
	}
	/** Visible lines (the open line included) and how many earlier lines are hidden. */
	view(): { lines: string[]; hidden: number } {
		const all = this.partial ? [...this.lines, cleanLine(this.partial)] : this.lines;
		const lines = all.slice(-MAX_LINES);
		return { lines, hidden: this.dropped + all.length - lines.length };
	}
}

class Panel {
	readonly tail = new Tail();
	exitCode: number | null | undefined;
	aborted = false;
	readonly command: string;
	private readonly theme: Theme;
	constructor(command: string, theme: Theme) {
		this.command = command;
		this.theme = theme;
	}
	render(width: number): string[] {
		const t = this.theme;
		const { lines: shown, hidden } = this.tail.view();
		const fit = (s: string) => truncateToWidth(s, width);
		const lines = [fit(t.fg("dim", `$ ${this.command}`))];
		if (hidden) lines.push(fit(t.fg("dim", `… ${hidden} earlier lines`)));
		for (const line of shown) lines.push(fit(line));
		const running = this.exitCode === undefined;
		const status = running
			? "running · esc abort"
			: this.aborted
				? "aborted · esc dismiss"
				: this.exitCode === 0
					? "esc dismiss"
					: `exit ${this.exitCode ?? "?"} · esc dismiss`;
		lines.push(fit(t.fg(!running && this.exitCode !== 0 ? "error" : "dim", status)));
		return lines;
	}
}

type FocusedEditor = Component & { isShowingAutocomplete(): boolean; addToHistory?(text: string): void };

export default function (pi: ExtensionAPI) {
	let stop = () => {};
	pi.on("session_shutdown", () => stop());
	pi.on("session_start", (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		let panel: Panel | undefined;
		let controller: AbortController | undefined;
		let requestRender = () => {};
		let focusedEditor = (): FocusedEditor | undefined => undefined;

		// One permanent widget, empty while no panel shows; it also hands over the TUI for focus checks.
		ctx.ui.setWidget(WIDGET_KEY, (tui) => {
			requestRender = () => tui.requestRender();
			focusedEditor = () => {
				// On TuiBase, the class behind every TUI, though not on the TUI interface.
				const focused = (tui as { getFocusedComponent?(): Component | null }).getFocusedComponent?.() as
					| Partial<FocusedEditor>
					| null
					| undefined;
				return typeof focused?.isShowingAutocomplete === "function" ? (focused as FocusedEditor) : undefined;
			};
			return { invalidate() {}, render: (width: number) => panel?.render(width) ?? [] };
		});

		const close = () => {
			controller?.abort();
			controller = undefined;
			panel = undefined;
			requestRender();
		};
		stop = () => controller?.abort();

		const run = (command: string) => {
			close();
			const current = new Panel(command, ctx.ui.theme);
			const abort = new AbortController();
			const decoder = new TextDecoder();
			panel = current;
			controller = abort;
			requestRender();
			cappedBashOperations()
				.exec(command, ctx.cwd, {
					signal: abort.signal,
					onData: (data) => {
						current.tail.push(decoder.decode(data, { stream: true }));
						requestRender();
					},
				})
				.then(
					({ exitCode }) => (current.exitCode = exitCode),
					(error: unknown) => {
						if (!abort.signal.aborted) current.tail.push(`\n${error instanceof Error ? error.message : String(error)}\n`);
						current.exitCode = null;
					},
				)
				.finally(() => {
					current.tail.push(decoder.decode());
					current.aborted = abort.signal.aborted;
					if (controller === abort) controller = undefined;
					requestRender();
				});
		};

		ctx.ui.onTerminalInput((data) => {
			if (isKeyRelease(data)) return undefined;
			const key = matchesKey(data, "enter") ? "enter" : matchesKey(data, "escape") ? "escape" : "other";
			if (key === "other") return undefined;
			const editor = focusedEditor();
			const ready = !!editor && !editor.isShowingAutocomplete();
			const state: PanelState = !panel ? "none" : panel.exitCode === undefined ? "running" : "done";
			const text = ctx.ui.getEditorText();
			const action = route(key, text, state, ready);
			if (!action) return undefined;
			if (action.kind === "run") {
				editor?.addToHistory?.(text.trim());
				ctx.ui.setEditorText("");
				run(action.command);
				return { consume: true };
			}
			if (action.kind === "abort") {
				controller?.abort();
				return { consume: true };
			}
			close();
			return { consume: true };
		});
	});
}
