import type { Component } from "@earendil-works/pi-tui";
import type { QuestionData } from "../../../tool/types.ts";
import type { StatefulView } from "../../stateful-view.ts";
import type { OptionListView } from "../option-list-view.ts";

/**
 * Per-tick projection of PreviewPane state, derived from canonical state by
 * `selectPreviewPaneProps`.
 */
export interface PreviewPaneProps {
	notesVisible: boolean;
	/** The question carries a saved note (#197). */
	hasNote: boolean;
	selectedIndex: number;
	focused: boolean;
	/** True while the "other" (custom-answer) row is focused and accepting input. */
	inputMode: boolean;
}

export interface PreviewPaneConfig {
	question: QuestionData;
	optionListView: OptionListView;
}

/**
 * The single-select question body.
 *
 * Pibbi fork: every option's preview renders inside the option list, in its own box under
 * the option's description (`OptionListViewConfig.previewRows`), so the body is the list at
 * the card's width. Upstream laid the focused option's preview beside the list (or below it on
 * a narrow pane) and fitted both to a row allowance; the dialog's scroll window now handles a
 * body taller than the terminal.
 */
export class PreviewPane implements StatefulView<PreviewPaneProps>, Component {
	private readonly optionListView: OptionListView;

	constructor(config: PreviewPaneConfig) {
		this.optionListView = config.optionListView;
	}

	setProps(_props: PreviewPaneProps): void {}

	handleInput(_data: string): void {}

	invalidate(): void {
		this.optionListView.invalidate();
	}

	render(width: number): string[] {
		return this.optionListView.render(width);
	}

	focusedItemRowRange(width: number): [number, number] {
		return this.optionListView.focusedItemRowRange(width);
	}

	naturalHeight(width: number): number {
		return this.optionListView.render(width).length;
	}

	/** The tallest body any focus position reaches; the dialog reserves it so the card holds still. */
	maxNaturalHeight(width: number): number {
		return this.optionListView.maxHeight(width);
	}
}
