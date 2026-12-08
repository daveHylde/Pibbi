import type { Theme } from "@earendil-works/pi-coding-agent";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
import type { QuestionData } from "../../../tool/types.ts";
import { MarkdownContentCache } from "./markdown-content-cache.ts";
import {
	BORDER_HORIZONTAL_OVERHEAD,
	BORDER_INNER_PADDING_HORIZONTAL,
	computeBoxDimensions,
	renderBorderedBox,
} from "./preview-box-renderer.ts";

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
 * Renders the bordered markdown preview box for one option of a question. Owns a
 * per-question `MarkdownContentCache`.
 *
 * NOT a `Component` — a pure render helper the option list calls under each option's
 * description.
 *
 * Pibbi fork: every option's preview shows in full, in its own box at the card's width.
 * Upstream drew only the focused option's preview, in a side pane or below the list, capped
 * at 15–20 rows with a "lines hidden" count, plus a notes-affordance row under it; the card
 * now hides nothing, and its footer names the notes key.
 */
export class PreviewBlockRenderer {
	private readonly theme: Theme;
	private readonly cache: MarkdownContentCache;

	constructor(config: PreviewBlockRendererConfig) {
		this.theme = config.theme;
		this.cache = new MarkdownContentCache(config.question, config.markdownTheme);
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

	/** The option's preview box at `width`, every line of it; empty when the option has no preview. */
	renderBlock(width: number, optionIndex: number): string[] {
		if (!this.cache.has(optionIndex)) return [];
		const maxInnerWidth = innerWidthFor(width);
		const contentLines = this.cache.bodyFor(optionIndex, maxInnerWidth);
		const { boxWidth } = computeBoxDimensions(maxInnerWidth);
		return renderBorderedBox(contentLines, boxWidth, (s) => this.theme.fg("accent", s));
	}
}
