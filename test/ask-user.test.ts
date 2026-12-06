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
import { TabBar } from "../vendor/rpiv-ask-user-question/view/components/tab-bar.ts";
import { WrappingSelect } from "../vendor/rpiv-ask-user-question/view/components/wrapping-select.ts";
import {
	BORDER_HORIZONTAL_OVERHEAD,
	BORDER_INNER_PADDING_HORIZONTAL,
	computeBoxDimensions,
} from "../vendor/rpiv-ask-user-question/view/components/preview/preview-box-renderer.ts";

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
	const { padLeft: cutPad, inner: cutInner } = cardBand(150);
	const cutPlain = (cut[0] ?? "").replace(/\x1b\[[0-9;]*m/gu, "");
	assert.equal(cutPlain, `${" ".repeat(cutPad)}${"x".repeat(cutInner)}${" ".repeat(150 - cutPad - cutInner)}`);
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

test("one row per option: only the live row shows its description", () => {
	const theme = {
		selectedText: (text: string) => text,
		description: (text: string) => text,
		scrollInfo: (text: string) => text,
		marker: (text: string) => text,
	};
	const select = new WrappingSelect(
		[
			{ kind: "option", label: "Band full width", description: "Across the terminal." },
			{ kind: "option", label: "78-cell card", description: "A slab in the middle." },
		],
		10,
		theme,
	);
	const rows = select.render(78);
	assert.equal(rows.length, 3, "two options and the live row's description");
	assert.match(rows[0] ?? "", /^1 {2}Band full width$/u);
	assert.equal(rows[1], " ".repeat(3) + "Across the terminal.");
	assert.match(rows[2] ?? "", /^2 {2}78-cell card$/u);
});

test("the tab line is words and one check mark, and adds no blank row", () => {
	const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
	const bar = new TabBar(theme as never);
	bar.setProps({
		tabs: [
			{ label: "Layout", answered: true, active: true },
			{ label: "Glyphs", answered: false, active: false },
		],
		submit: { active: false, allAnswered: false },
	});
	assert.deepEqual(bar.render(78), ["Layout ✓ · Glyphs · Submit"], "one row, no arrow or box glyphs");
});

test("a preview box fills the column it sits in", () => {
	const { innerWidth, boxWidth } = computeBoxDimensions(76);
	assert.equal(innerWidth, 76, "content width is the column, not the widest line");
	assert.equal(boxWidth, innerWidth + BORDER_HORIZONTAL_OVERHEAD + 2 * BORDER_INNER_PADDING_HORIZONTAL);
});

test("the list reserves the tallest focused row, so moving the cursor never resizes it", () => {
	const theme = {
		selectedText: (text: string) => text,
		description: (text: string) => text,
		scrollInfo: (text: string) => text,
		marker: (text: string) => text,
	};
	const select = new WrappingSelect(
		[
			{ kind: "option", label: "Short", description: "One row." },
			{ kind: "option", label: "Long", description: "word ".repeat(40).trim() },
			{ kind: "other", label: "Type something." },
		],
		10,
		theme,
	);
	select.setFocused(true);
	const heights = [0, 1, 2].map((index) => {
		select.setSelectedIndex(index);
		return select.render(40).length;
	});
	const reserved = select.maxRenderedRows(40);
	assert.equal(reserved, Math.max(...heights));
	assert.ok(heights.some((h) => h < reserved), "focus on a short row renders fewer rows than reserved");
});

test("the key hint wraps between parts instead of clipping", async () => {
	const { WrappedHint } = await import("../vendor/rpiv-ask-user-question/view/components/wrapped-hint.ts");
	const parts = ["enter select", "↑↓ move", "tab next", "esc cancel", "Ctrl+] collapse", "shift+enter newline", "ctrl+u clear"];
	const hint = new WrappedHint(parts.join(" · "), (s) => s, 1).render(40);
	assert.ok(hint.length > 1, "hint takes more than one row at 40 cells");
	for (const row of hint) {
		assert.ok(visibleWidth(row) <= 40, row);
		assert.ok(!row.includes("…"), `no clipped part: ${row}`);
		assert.ok(!/·\s*$/u.test(row) && !/^\s*·/u.test(row), `breaks between parts: ${row}`);
	}
	assert.deepEqual(hint.map((r) => r.trim()).join(" · ").split(" · "), parts, "every part shown, in order");
	assert.deepEqual(new WrappedHint("a · b", (s) => s, 1).render(80), [" a · b"], "fits → one row");
});

test("the card takes Pi's editor slot; a parallel question stacks as an overlay", async () => {
	const { resolvePresentation } = await import("../vendor/rpiv-ask-user-question/presentation.ts");
	const first = resolvePresentation();
	assert.equal(first.overlay, false, "inline, so the transcript shrinks above it");
	const second = resolvePresentation();
	assert.equal(second.overlay, true, "slot held → overlay");
	first.release?.();
	first.release?.();
	const third = resolvePresentation();
	assert.equal(third.overlay, false, "released slot is free again");
	third.release?.();
});
