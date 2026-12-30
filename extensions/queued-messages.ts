/**
 * Queued (steering / follow-up) messages:
 * - render as a box in the icon column + center, like a user message but only as wide as the
 *   center and on the darker `toolPendingBg`, so a delivered message "pops" into the full band;
 * - ↑ on an empty editor restores them for editing (herdr owns Pi's default alt+up);
 * - ctrl+enter sends now: interrupts the running turn and submits queued messages + editor text. They
 *   stay in the box until the turn has stopped. With nothing to send it leaves the turn alone.
 */
import { type ExtensionAPI, InteractiveMode, type Theme } from "@earendil-works/pi-coding-agent";
import { Spacer, isKeyRelease, matchesKey, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { DIM, ICON_COL, ICONS, RESET, frame } from "./tool-rows-lib.ts";

let mode: any;
let theme: Theme | undefined;
/** What ctrl+enter took and submits once the interrupted turn has stopped. */
let sending: string[] | undefined;

class QueuedBox {
	private readonly steering: string[];
	private readonly followUp: string[];
	private readonly hint: string;
	constructor(steering: string[], followUp: string[], hint: string) {
		this.steering = steering;
		this.followUp = followUp;
		this.hint = hint;
	}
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
		lines.push(blank, row(" ".repeat(ICON_COL), `${DIM}${this.hint}\x1b[22m`), blank);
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
	if (!sending && !steering.length && !followUp.length) return;
	container.addChild(new Spacer(1));
	const hint = sending ? "↑ edit · sending…" : "↑ edit · ctrl+enter send now";
	container.addChild(new QueuedBox([...(sending ?? []), ...steering], followUp, hint));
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
			if (matchesKey(data, "up") && (sending || hasQueued()) && !ctx.ui.getEditorText().trim()) {
				if (sending) {
					const texts = [...sending, ...take()];
					sending = undefined;
					mode.editor.setText(texts.join("\n\n"));
					mode.updatePendingMessagesDisplay();
					mode.ui.requestRender();
				} else mode.handleDequeue();
				return { consume: true };
			}
			if (!mode || !matchesKey(data, "ctrl+enter")) return undefined;
			void sendNow();
			return { consume: true };
		});
	});

	/** Takes the queued messages and the editor text, in that order. */
	function take(): string[] {
		const { steering, followUp } = mode.clearAllQueues();
		const typed = mode.editor.getExpandedText?.() ?? mode.editor.getText();
		mode.editor.setText("");
		return [...steering, ...followUp, typed].filter((text) => text.trim());
	}

	async function sendNow(): Promise<void> {
		let texts = take();
		// Enter empties the editor a moment before its message is in the queue; the two keys can arrive together.
		for (let i = 0; !texts.length && !sending && mode.session.isStreaming && i < 25; i++) {
			await new Promise((done) => setTimeout(done, 20));
			if (hasQueued()) texts = take();
		}
		// Nothing to send: a second press, or the turn took the message by itself. Escape is the key that only stops.
		if (!texts.length) return;
		const waiting = sending !== undefined;
		sending = [...(sending ?? []), ...texts];
		mode.updatePendingMessagesDisplay();
		mode.ui.requestRender();
		if (waiting) return;
		if (mode.session.isStreaming) void mode.session.abort();
		await mode.session.waitForIdle();
		const text = sending?.join("\n\n");
		sending = undefined;
		mode.updatePendingMessagesDisplay();
		mode.ui.requestRender();
		if (text) mode.editor.onSubmit?.(text);
	}
}
