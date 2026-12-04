/**
 * Queued (steering / follow-up) messages:
 * - render as a box in the icon column + center, like a user message but only as wide as the
 *   center and on the darker `toolPendingBg`, so a delivered message "pops" into the full band;
 * - ↑ on an empty editor restores them for editing (herdr owns Pi's default alt+up);
 * - ctrl+enter sends now: interrupts the running turn and submits queued messages + editor text.
 */
import { type ExtensionAPI, InteractiveMode, type Theme } from "@earendil-works/pi-coding-agent";
import { Spacer, isKeyRelease, matchesKey, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { DIM, ICON_COL, ICONS, RESET, frame } from "./tool-rows-lib.ts";

let mode: any;
let theme: Theme | undefined;

class QueuedBox {
	constructor(
		private readonly steering: string[],
		private readonly followUp: string[],
	) {}
	invalidate(): void {}
	render(W: number): string[] {
		const { iconStart, text } = frame(W, 1);
		const bg = theme?.getBgAnsi("toolPendingBg") ?? "";
		const row = (cell: string, body = "") =>
			`${" ".repeat(iconStart)}${bg}${cell}${body}${bg}${" ".repeat(Math.max(0, text - visibleWidth(body)) + 1)}${RESET}`;
		const blank = row(" ".repeat(ICON_COL));
		const lines = [blank];
		const add = (label: string, msg: string) =>
			wrapTextWithAnsi(label + msg, text).forEach((l, i) =>
				lines.push(row(i ? " ".repeat(ICON_COL) : `${DIM}${ICONS.user}\x1b[22m${" ".repeat(ICON_COL - 1)}`, l)),
			);
		for (const m of this.steering) add("", m);
		for (const m of this.followUp) add(`${DIM}Follow-up:\x1b[22m `, m);
		lines.push(blank, row(" ".repeat(ICON_COL), `${DIM}↑ edit · ctrl+enter send now\x1b[22m`), blank);
		return lines;
	}
}

const proto = InteractiveMode.prototype as any;
proto.__origUpdatePendingMessagesDisplay ??= proto.updatePendingMessagesDisplay;
proto.updatePendingMessagesDisplay = function () {
	mode = this;
	const container = this.pendingMessagesContainer;
	container.clear();
	for (const c of this.pendingBashComponents) container.addChild(c);
	const { steering, followUp } = this.getAllQueuedMessages();
	if (!steering.length && !followUp.length) return;
	container.addChild(new Spacer(1));
	container.addChild(new QueuedBox(steering, followUp));
};

// Every agent event passes here, so the mode is known once anything has run.
proto.__origHandleEvent ??= proto.handleEvent;
proto.handleEvent = function (event: unknown) {
	mode = this;
	return proto.__origHandleEvent.call(this, event);
};

const hasQueued = () => {
	if (!mode) return false;
	const { steering, followUp } = mode.getAllQueuedMessages();
	return steering.length + followUp.length > 0;
};

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_e, ctx) => {
		theme = ctx.ui.theme;
		ctx.ui.onTerminalInput((data) => {
			if (isKeyRelease(data)) return undefined;
			if (matchesKey(data, "up") && hasQueued() && !ctx.ui.getEditorText().trim()) {
				mode.handleDequeue();
				return { consume: true };
			}
			if (!mode || !matchesKey(data, "ctrl+enter")) return undefined;
			void sendNow();
			return { consume: true };
		});
	});

	async function sendNow(): Promise<void> {
		// Moves queued messages above the editor text and aborts the running turn.
		mode.restoreQueuedMessagesToEditor({ abort: mode.session.isStreaming });
		await mode.session.waitForIdle();
		const text = mode.editor.getExpandedText?.() ?? mode.editor.getText();
		if (!text.trim()) return;
		mode.editor.setText("");
		mode.editor.onSubmit?.(text);
	}
}
