import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { StatefulView } from "../stateful-view.ts";

/** Pibbi fork: the tab line is words and one check mark, nothing else. */
const ANSWERED_MARK = "✓";
const TAB_SEPARATOR = " · ";
const SUBMIT_TAB_LABEL = "Submit";

/**
 * Per-tick projection of TabBar state. The selector
 * (`selectTabBarProps`) hoists every render-time derivation
 * (`allAnswered`, `answered`, `isActive`, `submitActive`) into props so
 * `render()` is pure styling.
 */
export interface TabBarProps {
	/** One per author-defined question, in order. */
	tabs: ReadonlyArray<{ label: string; answered: boolean; active: boolean }>;
	/** Submit-tab state. `allAnswered` drives the success/dim color picker. */
	submit: { active: boolean; allAnswered: boolean };
}

export class TabBar implements StatefulView<TabBarProps> {
	private props: TabBarProps;

	private readonly theme: Theme;

	// Explicit field, not a parameter property: the repo's runner is `node --experimental-strip-types`,
	// which cannot transform parameter properties — and this file is covered by `test/ask-user.test.ts`.
	constructor(theme: Theme) {
		this.theme = theme;
		this.props = { tabs: [], submit: { active: false, allAnswered: false } };
	}

	setProps(props: TabBarProps): void {
		this.props = props;
	}

	handleInput(_data: string): void {}

	invalidate(): void {}

	render(width: number): string[] {
		// Pibbi fork: plain words — `Layout ✓ · Glyphs · Submit`, the live tab accented.
		// Upstream's `←  □ Layout   ■ Glyphs   ✓ Submit  →` put three glyph vocabularies on
		// one row and out-shouted the question it was labelling.
		const pieces = this.props.tabs.map((tab) => {
			const label = tab.answered ? `${tab.label} ${ANSWERED_MARK}` : tab.label;
			if (tab.active) return this.theme.fg("accent", this.theme.bold(label));
			return this.theme.fg(tab.answered ? "success" : "muted", label);
		});
		const submit = this.props.submit;
		const submitLabel = submit.active
			? this.theme.fg("accent", this.theme.bold(SUBMIT_TAB_LABEL))
			: this.theme.fg(submit.allAnswered ? "success" : "dim", SUBMIT_TAB_LABEL);
		pieces.push(submitLabel);
		return packTabs(pieces, Math.max(1, width));
	}
}

/**
 * Pibbi fork: the tab line wraps between tabs onto as many rows as it needs, so every header
 * shows in full (a call carries up to 12). A header wider than the row wraps on its own rows.
 */
function packTabs(pieces: readonly string[], width: number): string[] {
	const rows: string[] = [];
	let row = "";
	for (const piece of pieces) {
		const joined = row === "" ? piece : `${row}${TAB_SEPARATOR}${piece}`;
		if (visibleWidth(joined) <= width) {
			row = joined;
			continue;
		}
		if (row !== "") rows.push(row);
		const segments = wrapTextWithAnsi(piece, width);
		rows.push(...segments.slice(0, -1));
		row = segments[segments.length - 1] ?? "";
	}
	if (row !== "") rows.push(row);
	return rows;
}
