/**
 * The ask-user card's Pibbi fork, tested where it can be: the marker column and the
 * width that puts the card in the transcript's block. Both are pure, so they hold
 * without a terminal; the rest of the card (keys, notes, collapse) is upstream's and
 * only a real session exercises it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { CENTER, ICON_COL, layout } from "../extensions/tool-rows-lib.ts";
import {
	actionMarker,
	blankIconColumn,
	CARD_WIDTH,
	numberMarker,
} from "../vendor/rpiv-ask-user-question/view/option-marker.ts";

test("the card is as wide as the transcript's icon column plus center", () => {
	assert.equal(CARD_WIDTH, ICON_COL + CENTER);
	assert.equal(CARD_WIDTH, 78);
	// The overlay is centered by Pi, and Pibbi centers the icon+center block: same left edge
	// means the card's rows start in the icon column and its text in the center column.
	const wide = layout(200);
	assert.equal(CARD_WIDTH, wide.icon + wide.center);
	assert.equal(wide.center, CENTER);
});

test("every marker fills the icon column", () => {
	for (let number = 1; number <= 9; number++) {
		for (const style of ["filled", "outline"] as const) {
			const marker = numberMarker(number, style);
			assert.equal(visibleWidth(marker), ICON_COL, `${style} ${number}`);
			assert.match(marker, /^[\u{f0000}-\u{fffff}] {2}$/u);
		}
	}
	assert.equal(visibleWidth(actionMarker()), ICON_COL);
	assert.equal(blankIconColumn(), " ".repeat(ICON_COL));
	// Numbers past 9 have no box glyph: plain digits padded, never wider than the column.
	assert.equal(visibleWidth(numberMarker(10, "filled")), ICON_COL);
	assert.match(numberMarker(10, "filled"), /^10 $/);
});

test("the live row is the filled digit, the rest are outlines", () => {
	for (let number = 1; number <= 9; number++) {
		assert.notEqual(numberMarker(number, "filled"), numberMarker(number, "outline"), String(number));
	}
	// Distinct digits, so two rows never wear the same mark.
	const marks = new Set([1, 2, 3, 4, 5].map((number) => numberMarker(number, "filled")));
	assert.equal(marks.size, 5);
});
