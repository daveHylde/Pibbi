/**
 * `!!cmd` output in a dismissable panel above the editor instead of a chat card.
 *
 * Core draws the `!` card into the chat container and no extension API removes it, so Enter on
 * `!!…` is consumed here before core dispatches it. The command runs through Pi's local bash
 * backend; its output tail streams into a widget. Esc while it runs aborts it; the first Esc
 * after it finishes (with no agent turn streaming) closes the panel. Nothing reaches the session.
 * Single `!cmd` is left to core.
 */
import { createLocalBashOperations, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, replaceControlCharacters, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

export const WIDGET_KEY = "pibbi-bang-panel";
export const MAX_LINES = 15;

export type PanelState = "none" | "running" | "done";
export type Action = { kind: "run"; command: string } | { kind: "abort"; consume: boolean } | { kind: "dismiss" } | undefined;

/** Command of a `!!` editor submit, or undefined for anything else (single `!` included). */
export function bangCommand(editorText: string): string | undefined {
	const text = editorText.trim();
	if (!text.startsWith("!!")) return undefined;
	const command = text.slice(2).trim();
	return command || undefined;
}

/** What a key does, given the editor text, the panel and whether an agent turn is streaming. */
export function route(key: "enter" | "escape" | "other", editorText: string, panel: PanelState, streaming: boolean): Action {
	if (key === "enter") {
		const command = bangCommand(editorText);
		return command ? { kind: "run", command } : undefined;
	}
	if (key !== "escape") return undefined;
	// Core's interrupt chain cannot see this command; abort it, and let core also see the key
	// when it has a turn of its own to abort.
	if (panel === "running") return { kind: "abort", consume: !streaming };
	if (panel === "done" && !streaming) return { kind: "dismiss" };
	return undefined;
}

/** Output lines with terminal sequences and carriage-return rewrites resolved. */
export function outputLines(output: string): string[] {
	const lines = stripTerminalSequences(output)
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => replaceControlCharacters(line.slice(line.lastIndexOf("\r") + 1).replace(/\t/g, "  ")));
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

class Panel {
	output = "";
	exitCode: number | null | undefined;
	aborted = false;
	readonly command: string;
	private readonly theme: Theme;
	constructor(command: string, theme: Theme) {
		this.command = command;
		this.theme = theme;
	}
	invalidate(): void {}
	render(width: number): string[] {
		const t = this.theme;
		const all = outputLines(this.output);
		const shown = all.slice(-MAX_LINES);
		const fit = (s: string) => truncateToWidth(s, width);
		const lines = [fit(t.fg("dim", `$ ${this.command}`))];
		if (all.length > shown.length) lines.push(fit(t.fg("dim", `… ${all.length - shown.length} earlier lines`)));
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

export default function (pi: ExtensionAPI) {
	let stop = () => {};
	pi.on("session_shutdown", () => stop());
	pi.on("session_start", (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		let panel: Panel | undefined;
		let controller: AbortController | undefined;
		let requestRender = () => {};

		const close = () => {
			controller?.abort();
			controller = undefined;
			panel = undefined;
			ctx.ui.setWidget(WIDGET_KEY, undefined);
		};
		stop = () => controller?.abort();

		const run = (command: string) => {
			close();
			const current = new Panel(command, ctx.ui.theme);
			const abort = new AbortController();
			panel = current;
			controller = abort;
			ctx.ui.setWidget(WIDGET_KEY, (tui) => {
				requestRender = () => tui.requestRender();
				return current;
			});
			createLocalBashOperations()
				.exec(command, ctx.cwd, {
					signal: abort.signal,
					onData: (data) => {
						current.output += data.toString("utf8");
						requestRender();
					},
				})
				.then(
					({ exitCode }) => (current.exitCode = exitCode),
					(error: unknown) => {
						if (!abort.signal.aborted) current.output += `\n${error instanceof Error ? error.message : String(error)}\n`;
						current.exitCode = null;
					},
				)
				.finally(() => {
					current.aborted = abort.signal.aborted;
					if (controller === abort) controller = undefined;
					requestRender();
				});
		};

		ctx.ui.onTerminalInput((data) => {
			if (isKeyRelease(data)) return undefined;
			const key = matchesKey(data, "enter") ? "enter" : matchesKey(data, "escape") ? "escape" : "other";
			if (key === "other") return undefined;
			const state: PanelState = !panel ? "none" : panel.exitCode === undefined ? "running" : "done";
			const action = route(key, ctx.ui.getEditorText(), state, !ctx.isIdle());
			if (!action) return undefined;
			if (action.kind === "run") {
				ctx.ui.setEditorText("");
				run(action.command);
				return { consume: true };
			}
			if (action.kind === "abort") {
				controller?.abort();
				return action.consume ? { consume: true } : undefined;
			}
			close();
			return { consume: true };
		});
	});
}
