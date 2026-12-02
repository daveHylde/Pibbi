import type { Theme } from "@earendil-works/pi-coding-agent";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
import type { QuestionData } from "../../../tool/types.ts";
import { MAX_PREVIEW_HEIGHT_SIDE_BY_SIDE, MAX_PREVIEW_HEIGHT_STACKED, MarkdownContentCache } from "./markdown-content-cache.ts";
import {
	BORDER_HORIZONTAL_OVERHEAD,
	BORDER_INNER_PADDING_HORIZONTAL,
	BORDER_VERTICAL_OVERHEAD,
	computeBoxDimensions,
	renderBorderedBox,
} from "./preview-box-renderer.ts";
import type { PreviewLayoutMode } from "./preview-layout-decider.ts";

/** Content row budget for a layout mode: the preview cap minus the borders. */
function contentBudgetFor(mode: PreviewLayoutMode): number {
	const cap = mode === "side-by-side" ? MAX_PREVIEW_HEIGHT_SIDE_BY_SIDE : MAX_PREVIEW_HEIGHT_STACKED;
	return Math.max(1, cap - BORDER_VERTICAL_OVERHEAD);
}

/**
 * Rows a preview block uses for `rawRows` of content. Unconstrained (no `maxRows`), content is
 * capped by the layout's fixed budget. Under a `maxRows` allowance that the full block would
 * exceed, content shrinks so the box still closes with its "N lines hidden" count. Undefined
 * when not even one content row fits inside a border.
 */
function fitBlock(
	rawRows: number,
	mode: PreviewLayoutMode,
	maxRows: number | undefined,
): { contentRows: number } | undefined {
	const contentRows = Math.min(rawRows, contentBudgetFor(mode));
	if (maxRows === undefined || BORDER_VERTICAL_OVERHEAD + contentRows <= maxRows) {
		return { contentRows };
	}
	const fitted = Math.min(contentRows, maxRows - BORDER_VERTICAL_OVERHEAD);
	return fitted >= 1 ? { contentRows: fitted } : undefined;
}

/** Inner (padding-aware) content width for a total block width. */
function innerWidthFor(width: number): number {
	return Math.max(1, width - BORDER_HORIZONTAL_OVERHEAD - 2 * BORDER_INNER_PADDING_HORIZONTAL);
}

export interface PreviewBlockRendererConfig {
	question: QuestionData;
	theme: Theme;
	markdownTheme: MarkdownTheme;
}

/**
 * Renders the bordered markdown preview block for a single question (one block per render call,
 * for the option at `optionIndex`). Owns a per-question `MarkdownContentCache`.
 *
 * NOT a `Component` — pure render-and-measure helper consumed by `PreviewPane`. The layout mode
 * is threaded as an explicit param (never re-derived from column width post-split).
 *
 * Pibbi fork: the block is the box. Upstream emitted a notes-affordance row under it (always,
 * blank when gated); the card's footer names the notes key, so the row and its blank separator
 * are gone and the block's row count is the box's.
 */
export class PreviewBlockRenderer {
	private readonly theme: Theme;
	private readonly cache: MarkdownContentCache;

	constructor(config: PreviewBlockRendererConfig) {
		this.theme = config.theme;
		this.cache = new MarkdownContentCache(config.question, config.theme, config.markdownTheme);
	}

	hasAnyPreview(): boolean {
		return this.cache.hasAnyPreview();
	}

	has(optionIndex: number): boolean {
		return this.cache.has(optionIndex);
	}

	invalidate(): void {
		this.cache.invalidate();
	}

	/**
	 * Height contribution of the preview block — always equal to `renderBlock(...).length`
	 * for the same arguments. `maxRows` is the row allowance the dialog can give the block;
	 * see `fitBlock`.
	 */
	blockHeight(width: number, optionIndex: number, mode: PreviewLayoutMode, maxRows?: number): number {
		const rawRows = this.cache.bodyFor(optionIndex, innerWidthFor(width)).length;
		const fit = fitBlock(rawRows, mode, maxRows);
		return fit ? BORDER_VERTICAL_OVERHEAD + fit.contentRows : 0;
	}

	/**
	 * Render the preview block at `width`: the bordered box, nothing under it. Under a `maxRows`
	 * allowance the box always closes and its bottom border counts the lines left out; with no
	 * room for a box the block is empty. `blockHeight(...)` equals this length.
	 */
	renderBlock(
		width: number,
		optionIndex: number,
		mode: PreviewLayoutMode,
		maxRows?: number,
	): string[] {
		const maxInnerWidth = innerWidthFor(width);
		const raw = this.cache.bodyFor(optionIndex, maxInnerWidth);
		const fit = fitBlock(raw.length, mode, maxRows);
		if (!fit) return [];
		const hidden = raw.length - fit.contentRows;
		const contentLines = hidden > 0 ? raw.slice(0, fit.contentRows) : raw;

		const { boxWidth } = computeBoxDimensions(maxInnerWidth);
		const colorFn = (s: string) => this.theme.fg("accent", s);
		const boxedLines = renderBorderedBox(contentLines, boxWidth, colorFn, hidden);
		// Pibbi fork: the box is the block. Upstream drew a notes-affordance row under it;
		// the card's footer already names the notes key, so the row is gone.
		return boxedLines;
	}
}
