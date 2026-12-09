import { optionIndexOfRow } from "../../state/row-intent.ts";
import type { StatefulView } from "../stateful-view.ts";
import type { PreviewBlockRenderer } from "./preview/preview-block-renderer.ts";
import { WrappingSelect, type WrappingSelectItem, type WrappingSelectTheme } from "./wrapping-select.ts";

export interface OptionListViewConfig {
	items: readonly WrappingSelectItem[];
	theme: WrappingSelectTheme;
	/** Pibbi fork: draws each option's preview box under its description. */
	previewBlock?: PreviewBlockRenderer;
}

/**
 * Per-tick projection of OptionListView state. `inputBuffer`
 * is part of the props bag — the session-owned `inlineInput` (a headless
 * `pi-tui` Editor instance) supplies its current `getText()` here per tick.
 * `OptionListView` is purely props-driven; the imperative buffer surface and
 * read-back getters are gone.
 */
export interface OptionListViewProps {
	selectedIndex: number;
	focused: boolean;
	inputBuffer: string;
	inputCursorOffset?: number;
	/** Optional previously-confirmed indicator. Omit when no marker should be drawn. */
	confirmed?: { index: number; labelOverride?: string };
}

/**
 * Sole owner of the option list's interactive state. Wraps a single
 * `WrappingSelect`. Implements `StatefulView<OptionListViewProps>`:
 * `setProps` is the only mutator; render output reflects the last props
 * received.
 */
export class OptionListView implements StatefulView<OptionListViewProps> {
	private readonly select: WrappingSelect;
	private readonly previewBlock: PreviewBlockRenderer | undefined;

	constructor(config: OptionListViewConfig) {
		const previewBlock = config.previewBlock;
		this.previewBlock = previewBlock;
		// Pibbi fork: no visible-row cap; the dialog scrolls a card taller than the terminal.
		// Pibbi fork: preview blocks hang under authored options, while `WrappingSelect`
		// addresses rows. The other-first ordering (option row = option index + 1) means the
		// two no longer coincide, so convert every row index through the kind table instead
		// of assuming an offset — sentinel rows get no preview either way.
		this.select = new WrappingSelect(config.items, config.theme, {
			numberStartOffset: 0,
			totalItemsForNumbering: config.items.length,
			...(previewBlock
				? {
						previewRows: (index: number, width: number) => {
							const optionIndex = optionIndexOfRow(config.items, index);
							return optionIndex === undefined ? [] : previewBlock.renderBlock(width, optionIndex);
						},
					}
				: {}),
		});
	}

	setProps(props: OptionListViewProps): void {
		this.select.setSelectedIndex(props.selectedIndex);
		this.select.setFocused(props.focused);
		this.select.setConfirmedIndex(props.confirmed?.index, props.confirmed?.labelOverride);
		this.select.setInputBuffer(props.inputBuffer);
		this.select.setInputCursorOffset(props.inputCursorOffset);
	}

	handleInput(_data: string): void {}

	invalidate(): void {
		this.previewBlock?.invalidate();
		this.select.invalidate();
	}

	render(width: number): string[] {
		return this.select.render(width);
	}

	/** Rows with the tallest option focused (see `WrappingSelect.maxRenderedRows`). */
	maxHeight(width: number): number {
		return this.select.maxRenderedRows(width);
	}

	focusedItemRowRange(width: number): [number, number] {
		return this.select.focusedItemRowRange(width);
	}
}
