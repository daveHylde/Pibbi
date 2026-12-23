import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { t } from "../../state/i18n-bridge.ts";
import { numberMarker } from "../option-marker.ts";
import type { StatefulView } from "../stateful-view.ts";

export const SUBMIT_LABEL = "Submit answers";
export const CANCEL_LABEL = "Cancel";

/**
 * Per-tick projection of SubmitPicker state. The picker is a fixed 2-row
 * structure (Submit / Cancel) — labels are static, only the active marker
 * varies per tick. `selectSubmitPickerProps` precomputes `active` per row.
 */
export interface SubmitPickerProps {
	/** Per-row active flag. Length always 2: row 0 = Submit, row 1 = Cancel. */
	rows: ReadonlyArray<{ active: boolean }>;
}

/**
 * Static 2-row picker rendered on the Submit Tab. Row 0 = "Submit answers", Row 1 = "Cancel".
 *
 * - The accented digit (`1`, `2`) follows `props.rows[i].active` per tick.
 * - Both rows render in normal style at all times — D1 (revised) allows partial submission,
 *   so Submit is never dimmed or visually marked as unselectable. The warning header in
 *   `buildSubmitContainer` is the sole signal of incompleteness.
 * - `naturalHeight(width)` is state-INDEPENDENT and returns a constant 2, so the
 *   chrome-mirror layout in `buildSubmitContainer` can subtract a fixed 2 lines without
 *   re-rendering.
 */
export class SubmitPicker implements StatefulView<SubmitPickerProps> {
	private props: SubmitPickerProps;

	private readonly theme: Theme;

	constructor(theme: Theme) {
		this.theme = theme;
		this.props = { rows: [{ active: false }, { active: false }] };
	}

	setProps(props: SubmitPickerProps): void {
		this.props = props;
	}

	handleInput(_data: string): void {}

	invalidate(): void {}

	naturalHeight(_width: number): number {
		return 2;
	}

	render(width: number): string[] {
		const lines: string[] = [];
		for (let i = 0; i < 2; i++) {
			const text = i === 0 ? t("submit.label", SUBMIT_LABEL) : t("submit.cancel", CANCEL_LABEL);
			const active = this.props.rows[i]?.active ?? false;
			const marker = this.theme.fg(active ? "accent" : "muted", numberMarker(i + 1));
			const label = active ? this.theme.fg("accent", this.theme.bold(text)) : this.theme.fg("text", text);
			lines.push(truncateToWidth(`${marker}${label}`, width, ""));
		}
		return lines;
	}
}
