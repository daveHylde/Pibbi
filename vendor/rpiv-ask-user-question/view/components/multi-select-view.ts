import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { displayLabel } from "../../state/i18n-bridge.ts";
import type { QuestionData } from "../../tool/types.ts";
import { actionMarker, ICON_COL, numberMarker } from "../option-marker.ts";
import type { StatefulView } from "../stateful-view.ts";
import { renderInlineInputRow } from "./inline-input.ts";

const CHECKED = "[✔]";
const UNCHECKED = "[ ]";
const BOX_LABEL_GAP = " ";
// Pibbi fork: a description starts where its option's label starts — icon column, then the
// checkbox and its gap — so the card keeps one text column like the transcript does.
const CONTINUATION_INDENT = " ".repeat(ICON_COL + visibleWidth(`${CHECKED}${BOX_LABEL_GAP}`));

export const MULTI_SUBMIT_LABEL = "Submit";

export interface MultiSelectOtherRowProps {
	/**
 * The "Type something." row is the focused row. Pibbi fork (other-first): it is row 0
 * (optionIndex === otherIndex), authored options follow at rows 1..n, and Next trails.
 */
	active: boolean;
	/** Non-empty custom text counts as a selected multi-value. */
	checked: boolean;
	/** `state.inputMode` — true once the row has focus and keystrokes append to the buffer. */
	inputMode: boolean;
	/** Live inline-input buffer (read from `runtime.inputBuffer` / `ctx.inputBuffer`). */
	inputBuffer: string;
	inputCursorOffset: number | undefined;
}

export interface MultiSelectViewProps {
	rows: ReadonlyArray<{ checked: boolean; active: boolean }>;
	other: MultiSelectOtherRowProps;
	nextActive: boolean;
	nextLabel: string;
}

/**
 * Renders the multi-select option list (per option: number + checkbox + wrapped label,
 * then its wrapped description).
 *
 * `naturalHeight(width)` is the rendered height for the current props. It grows when
 * the custom-answer editor contains logical or visually wrapped lines, allowing the
 * dialog to reserve exactly the space the active draft needs.
 *
 * One width-keyed layout supplies rendering, height, and focused-row measurement;
 * `setProps` and `invalidate` discard that derived cache.
 */
interface MultiSelectLayout {
	lines: string[];
	focusedRange: [number, number];
}

/** Mutable row accumulator threaded through the append helpers during a layout miss. */
interface MultiSelectBuild {
	lines: string[];
	focusedRange: [number, number];
}

export class MultiSelectView implements StatefulView<MultiSelectViewProps> {
	private props: MultiSelectViewProps;
	private cachedLayout: { width: number; value: MultiSelectLayout } | undefined;
	private readonly theme: Theme;
	private readonly question: QuestionData;

	// Explicit fields, not parameter properties: the repo's test runner strips types only.
	constructor(theme: Theme, question: QuestionData) {
		this.theme = theme;
		this.question = question;
		this.props = {
			rows: [],
			other: { active: false, checked: false, inputMode: false, inputBuffer: "", inputCursorOffset: undefined },
			nextActive: false,
			nextLabel: displayLabel("next"),
		};
	}

	setProps(props: MultiSelectViewProps): void {
		this.props = props;
		this.cachedLayout = undefined;
	}

	handleInput(_data: string): void {}

	invalidate(): void {
		this.cachedLayout = undefined;
	}

	render(width: number): string[] {
		return this.layout(width).lines;
	}

	focusedItemRowRange(width: number): [number, number] {
		return this.layout(width).focusedRange;
	}

	naturalHeight(width: number): number {
		return this.layout(width).lines.length;
	}

	/**
	 * Pibbi fork: the height the dialog reserves for this tab. Every row shows its full label
	 * and description whatever the focus, so this is the natural height.
	 */
	maxHeight(width: number): number {
		return this.naturalHeight(width);
	}

	private layout(width: number): MultiSelectLayout {
		if (this.cachedLayout?.width === width) return this.cachedLayout.value;

		const build: MultiSelectBuild = { lines: [], focusedRange: [0, 0] };
		const contentWidth = Math.max(1, width - this.prefixVisibleWidth());

		// Pibbi fork (other-first): the free-text row leads, then options, then Next.
		const otherStart = build.lines.length;
		build.lines.push(...this.renderOtherRow(contentWidth));
		if (this.props.other.active) build.focusedRange = [otherStart, build.lines.length];

		this.appendOptionRows(build, width, contentWidth);

		this.appendNextRow(build, width);

		const value = { lines: build.lines, focusedRange: build.focusedRange };
		this.cachedLayout = { width, value };
		return value;
	}

	private appendOptionRows(build: MultiSelectBuild, width: number, contentWidth: number): void {
		for (let i = 0; i < this.question.options.length; i++) {
			const opt = this.question.options[i];
			const row = this.props.rows[i];
			if (!opt || !row) continue;
			const start = build.lines.length;
			// Options are rows 2..n+1: the "Type something." row owns row 1.
			const marker = this.marker(i + 2, row.active || row.checked);
			// Checked and active rows share the accent hue, matching the dialog's selection rhythm.
			const box = row.checked ? this.theme.fg("accent", CHECKED) : this.theme.fg("muted", UNCHECKED);
			// Pibbi fork: the label wraps in its column like single-select's, never cut with "…",
			// and every row carries its description, focused or not.
			wrapTextWithAnsi(opt.label, contentWidth).forEach((segment, index) => {
				const styled = row.active ? this.theme.fg("accent", this.theme.bold(segment)) : segment;
				const prefix = index === 0 ? `${marker}${box}${BOX_LABEL_GAP}` : CONTINUATION_INDENT;
				build.lines.push(truncateToWidth(`${prefix}${styled}`, width, ""));
			});
			if (opt.description) {
				for (const segment of wrapTextWithAnsi(opt.description, contentWidth)) {
					build.lines.push(CONTINUATION_INDENT + this.theme.fg("muted", segment));
				}
			}
			if (row.active) build.focusedRange = [start, build.lines.length];
		}
	}

	private appendNextRow(build: MultiSelectBuild, width: number): void {
		const nextStart = build.lines.length;
		const nextMarker = this.theme.fg(this.props.nextActive ? "accent" : "muted", actionMarker());
		const nextLabel = this.props.nextActive
			? this.theme.fg("accent", this.theme.bold(this.props.nextLabel))
			: this.props.nextLabel;
		build.lines.push(truncateToWidth(`${nextMarker}${nextLabel}`, width, ""));
		if (this.props.nextActive) build.focusedRange = [nextStart, build.lines.length];
	}

	private renderOtherRow(contentWidth: number): string[] {
		const other = this.props.other;
		// Pibbi fork (other-first): the free-text row is row 1.
		const marker = this.marker(1, other.active || other.checked);
		const box = other.checked ? this.theme.fg("accent", CHECKED) : this.theme.fg("muted", UNCHECKED);
		const rowPrefix = `${marker}${box}${BOX_LABEL_GAP}`;
		const continuationPrefix = " ".repeat(visibleWidth(rowPrefix));
		const selectedText = (text: string) => this.theme.fg("accent", this.theme.bold(text));

		if (other.active && other.inputMode) {
			return renderInlineInputRow({
				buffer: other.inputBuffer,
				cursorOffset: other.inputCursorOffset,
				rowPrefix,
				continuationPrefix,
				contentWidth,
				selectedText,
			});
		}

		return wrapTextWithAnsi(other.inputBuffer || displayLabel("other"), contentWidth).map((segment, index) => {
			const line = `${index === 0 ? rowPrefix : continuationPrefix}${segment}`;
			return other.active ? selectedText(line) : line;
		});
	}

	/** Accent while the row is checked or live, muted otherwise — the digit is the marker. */
	private marker(number: number, emphasised: boolean): string {
		return this.theme.fg(emphasised ? "accent" : "muted", numberMarker(number));
	}

	private prefixVisibleWidth(): number {
		// Canonical prefix for OPTION rows: the numbered icon column + UNCHECKED + BOX_LABEL_GAP.
		// State-independent because the marker glyph is one cell in every state and CHECKED/UNCHECKED
		// share visibleWidth. Pibbi fork (other-first): the "Type something." row is number 1 and
		// options are 2..n+1, so the column still fits `options.length + 1` digits — never clipped.
		// The Next sentinel uses `actionMarker() + label` — its width never exceeds this prefix,
		// so it is safe to leave out of the canonical computation.
		return visibleWidth(`${UNCHECKED}${BOX_LABEL_GAP}`) + visibleWidth(numberMarker(1));
	}
}
