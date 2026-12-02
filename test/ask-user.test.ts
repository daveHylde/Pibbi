/**
 * The ask-user card's Pibbi fork, tested where it can be: the marker column, the band the
 * card is laid into, and the rows inside it. All pure, so they hold without a terminal;
 * the rest of the card (keys, notes, collapse) is upstream's and only a real session
 * exercises it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { CENTER, ICON_COL, layout } from "../extensions/tool-rows-lib.ts";
import { frameBand } from "../vendor/rpiv-ask-user-question/view/card-band.ts";
import {
	actionMarker,
	blankIconColumn,
	CARD_WIDTH,
	cardBand,
	numberMarker,
} from "../vendor/rpiv-ask-user-question/view/option-marker.ts";

test("the card's text is as wide as the transcript's icon column plus center", () => {
	assert.equal(CARD_WIDTH, ICON_COL + CENTER);
	assert.equal(CARD_WIDTH, 78);
	// The card's band spans the terminal, but its rows keep Pibbi's block: icon column for the
	// number, center column for the label, so labels start where reply text starts.
	const wide = layout(200);
	assert.equal(CARD_WIDTH, wide.icon + wide.center);
	assert.equal(wide.center, CENTER);
	assert.deepEqual(cardBand(200), { width: 200, padLeft: wide.centerStart - wide.icon, inner: CARD_WIDTH });
});

test("the band keeps the transcript's block at every width", () => {
	for (const columns of [40, 60, 78, 100, 114, 120, 134, 140, 150, 151, 152, 160, 200, 400]) {
		const L = layout(columns);
		const band = cardBand(columns);
		assert.equal(band.width, columns, `${columns} cells`);
		assert.equal(band.padLeft, L.centerStart - L.icon, `padding at ${columns}`);
		assert.equal(band.inner, L.icon + L.center, `inner at ${columns}`);
		assert.ok(band.padLeft + band.inner <= columns, `fits in ${columns} cells`);
	}
	// Wherever Pibbi keeps its full 75-cell center, the card's text is exactly CARD_WIDTH wide.
	for (const columns of [152, 200, 400]) assert.equal(cardBand(columns).inner, CARD_WIDTH);
	// A narrow terminal narrows the text block with the center column instead of overflowing.
	assert.ok(cardBand(60).inner < CARD_WIDTH);
});

test("band rows are padded to the terminal, rules drawn edge to edge", () => {
	const rule = (width: number) => "─".repeat(width);
	const rows = frameBand(["─".repeat(20), " 1  Label", ""], 150, rule);
	assert.equal(rows.length, 3);
	assert.equal(rows[0], "─".repeat(150), "rule spans the band");
	// Text keeps the band's padding: the marker lands in the icon column, the label in center.
	const { padLeft } = cardBand(150);
	assert.equal(rows[1], `${" ".repeat(padLeft)} 1  Label${" ".repeat(150 - padLeft - 9)}`);
	for (const row of rows) assert.equal(visibleWidth(row), row === "" ? 0 : 150);
	// A row wider than the block is cut at the block, never into the right padding.
	const cut = frameBand([`x`.repeat(200)], 150, rule);
	assert.equal(visibleWidth(cut[0] ?? ""), 150);
	assert.equal(cut[0]?.slice(-1), " ".repeat(1).slice(-1), "padded, not overflowing");
});

test("markers are the digits themselves, in the icon column", () => {
	for (let number = 1; number <= 9; number++) {
		const marker = numberMarker(number);
		assert.equal(visibleWidth(marker), ICON_COL, String(number));
		assert.match(marker, /^\d {2}$/u);
	}
	// Two-digit numbering still fits the column: the second digit takes one of the blanks.
	assert.equal(visibleWidth(numberMarker(10)), ICON_COL);
	assert.match(numberMarker(10), /^10 $/u);
	assert.equal(visibleWidth(actionMarker()), ICON_COL);
	assert.equal(blankIconColumn(), " ".repeat(ICON_COL));
	// Distinct digits, so two rows never wear the same mark.
	assert.equal(new Set([1, 2, 3, 4, 5].map((number) => numberMarker(number))).size, 5);
});
