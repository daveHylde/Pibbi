/**
 * Pibbi fork: option markers live in the icon column.
 *
 * Upstream draws `❯ 1. Label` — pointer, number and separator inline, in a prefix
 * column only the option list owns. Pibbi's transcript puts one glyph in a 3-cell
 * icon column and starts every line of text in the center column (see
 * `extensions/tool-rows-lib.ts`), so the card's rows do the same: the number in the
 * icon column, the label in the center column.
 *
 * The number is the digit itself, not a Nerd Font digit-in-box glyph: those read as
 * an anonymous square in any font that has the family but not the detail, and the
 * number is the thing the user presses. The live row paints its digit with the
 * theme's accent, which is why the `❯` pointer is gone — the accented digit is the
 * cursor.
 */
import { CENTER, ICON_COL, layout } from "../../../extensions/tool-rows-lib.ts";

/** Icon column + center column: the width the card's text keeps inside its band. */
export const CARD_WIDTH = ICON_COL + CENTER;

export { ICON_COL };

/** The glyph plus blanks, padded to fill the icon column. */
function iconColumn(text: string): string {
	const cells = [...text].length;
	return text + " ".repeat(Math.max(0, ICON_COL - cells));
}

/** Marker for a numbered row. Numbers past 9 still fit the column: two cells + one blank. */
export function numberMarker(number: number): string {
	return iconColumn(String(number));
}

/** Marker for an unnumbered action row (`Next`, `Submit`): Pibbi's stand-in for `➜`. */
export function actionMarker(): string {
	return iconColumn("→");
}

/** The icon column with no glyph in it: where a row's text starts. */
export function blankIconColumn(): string {
	return " ".repeat(ICON_COL);
}

/**
 * The card's band on a terminal `columns` wide.
 *
 * The band spans every column — Pibbi's dock does, and a card floating in the middle
 * only makes the transcript column look off-centre — while its *text* keeps the
 * transcript's icon column and center block, so the label column lines up with reply
 * text and the leftover on both sides is padding around the text. `layout()` owns
 * that block: it shifts left once the right column clamps it, and the center shrinks
 * on a narrow terminal, so the card asks it rather than centering itself.
 */
export function cardBand(columns: number): { width: number; padLeft: number; inner: number } {
	const width = Math.max(1, Math.floor(columns));
	const L = layout(width);
	// `layout()` floors its center at one cell, so on a 1–3 column terminal the block is wider
	// than the band: keep `inner` inside `width` so `frameBand` never pads a row wider than it.
	return { width, padLeft: L.centerStart - L.icon, inner: Math.min(width, L.icon + L.center) };
}
