/**
 * Pibbi fork: option markers live in the icon column.
 *
 * Upstream draws `❯ 1. Label` — pointer, number and separator inline, in a prefix
 * column only the option list owns. Pibbi's transcript puts one glyph in a 3-cell
 * icon column and starts every line of text in the center column (see
 * `extensions/tool-rows-lib.ts`), so the card's rows do the same: a Nerd Font
 * digit-in-box glyph in the icon column, the label in the center column.
 *
 * The live row swaps the outlined digit for the filled one and takes the theme's
 * accent color, which is why the `❯` pointer is gone: the filled glyph is the cursor.
 *
 * Terminal requirement is the same as the status icons': a *Mono* Nerd Font keeps
 * the private-use glyph one cell wide, which is what `ICON_COL` assumes.
 */
import { CENTER, ICON_COL } from "../../../extensions/tool-rows-lib.ts";

/** `nf-md-numeric_<n>_box`, 1..9. The font's own codepoints — not a constant stride. */
const DIGIT_BOX = [0xf03a4, 0xf03a7, 0xf03aa, 0xf03ad, 0xf03b1, 0xf03b3, 0xf03b6, 0xf03b9, 0xf03bc];
/** `nf-md-numeric_<n>_box_outline`, same indices. */
const DIGIT_BOX_OUTLINE = [0xf03a6, 0xf03a9, 0xf03ac, 0xf03ae, 0xf03b0, 0xf03b5, 0xf03b8, 0xf03bb, 0xf03be];
/** `nf-md-arrow_right_bold_circle_outline` — the glyph Pibbi swaps in for `➜`. */
const ACTION_GLYPH = 0xf0057;

/** Icon column + center column: the card's width, so its rows match the transcript's. */
export const CARD_WIDTH = ICON_COL + CENTER;

export { ICON_COL };

export type MarkerStyle = "filled" | "outline";

/** The glyph plus blanks, padded to fill the icon column. Every glyph here is one cell. */
function iconColumn(glyph: string): string {
	// Code points, not UTF-16 units: the private-use icons sit above U+FFFF.
	const cells = [...glyph].length;
	return glyph + " ".repeat(Math.max(1, ICON_COL - cells));
}

/** Marker for a numbered row; numbers 1..9 get the box glyph, anything else its digits. */
export function numberMarker(number: number, style: MarkerStyle): string {
	const table = style === "outline" ? DIGIT_BOX_OUTLINE : DIGIT_BOX;
	const codepoint = table[number - 1];
	return iconColumn(codepoint === undefined ? String(number) : String.fromCodePoint(codepoint));
}

/** Marker for an unnumbered action row (`Next`): the arrow Pibbi uses for ➜. */
export function actionMarker(): string {
	return iconColumn(String.fromCodePoint(ACTION_GLYPH));
}

/** The icon column with no glyph in it: where a row's text starts. */
export function blankIconColumn(): string {
	return " ".repeat(ICON_COL);
}
