/**
 * Warnings (`ctx.ui.notify(…, "warning")`, managed-tool warnings) render like reply text: a
 * yellow circled-alert icon in the icon column (same glyph family and size as the reply
 * status icons from status-icons.ts) and yellow text, instead of Pi's `Warning: …` line.
 */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { Spacer, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ICON_COL, RESET, frame } from "./tool-rows-lib.ts";

const YELLOW = "\x1b[33m"; // same yellow as the ℹ reply icon
// nf-md-alert_circle_outline; Ghostty draws it two cells wide over the plain space after it,
// so a no-break space keeps the gap (as in status-icons.ts).
const ICON = `${YELLOW}\u{f05d6}${RESET} \u00a0`;

class WarningBox {
	constructor(private readonly message: string) {}
	invalidate(): void {}
	render(W: number): string[] {
		const { iconStart, text } = frame(W, 1);
		const indent = " ".repeat(iconStart);
		return wrapTextWithAnsi(this.message, text).map(
			(l, i) => `${indent}${i ? " ".repeat(ICON_COL) : ICON}${YELLOW}${l}${RESET}`,
		);
	}
}

function add(mode: any, message: string) {
	mode.chatContainer.addChild(new Spacer(1));
	mode.chatContainer.addChild(new WarningBox(message));
	mode.ui.requestRender();
}

const proto = InteractiveMode.prototype as any;
proto.__origShowWarning ??= proto.showWarning;
proto.showWarning = function (message: string) {
	add(this, message);
};

proto.__origShowManagedToolStatus ??= proto.showManagedToolStatus;
proto.showManagedToolStatus = function (status: { type: string; message: string }) {
	if (status.type !== "warning") return proto.__origShowManagedToolStatus.call(this, status);
	this.managedToolStatusStarted = true;
	add(this, status.message);
	this.lastStatusSpacer = undefined;
	this.lastStatusText = undefined;
};

export default function () {}
