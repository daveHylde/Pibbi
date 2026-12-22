/**
 * The ask-user card's Pibbi fork, tested where it can be: the marker column, the band the
 * card is laid into, and the rows inside it. All pure, so they hold without a terminal;
 * the rest of the card (keys, notes, collapse) is upstream's and only a real session
 * exercises it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripJuicesharp } from "./strip-juicesharp.ts";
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

const plainSelectTheme = {
	selectedText: (text: string) => text,
	description: (text: string) => text,
	marker: (text: string) => text,
};
const plainTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as never;

test("every option shows its description, focused or not", () => {
	const select = new WrappingSelect(
		[
			{ kind: "option", label: "Band full width", description: "Across the terminal." },
			{ kind: "option", label: "78-cell card", description: "A slab in the middle." },
		],
		plainSelectTheme,
	);
	for (const focused of [true, false]) {
		select.setFocused(focused);
		for (const index of [0, 1]) {
			select.setSelectedIndex(index);
			assert.deepEqual(select.render(78), [
				"1  Band full width",
				"   Across the terminal.",
				"2  78-cell card",
				"   A slab in the middle.",
			]);
		}
	}
	// A long description wraps in the label's column instead of being cut.
	const long = new WrappingSelect([{ kind: "option", label: "Long", description: "word ".repeat(40).trim() }], plainSelectTheme);
	const rows = long.render(40);
	assert.ok(rows.length > 2);
	for (const row of rows.slice(1)) assert.match(row, /^ {3}word/u);
	assert.equal(rows.slice(1).join(" ").replace(/\s+/gu, " ").trim(), "word ".repeat(40).trim());
});

test("no row cap: every option renders, with no scroll counter", () => {
	const items = Array.from({ length: 12 }, (_, i) => ({ kind: "option" as const, label: `Option ${i + 1}` }));
	const select = new WrappingSelect(items, plainSelectTheme);
	select.setSelectedIndex(11);
	const rows = select.render(78);
	assert.equal(rows.length, 12);
	assert.match(rows[11] ?? "", /Option 12$/u);
	assert.ok(!rows.some((row) => /\(\d+\/\d+\)/u.test(row)), "no (n/N) counter");
});

test("every option's preview sits in its own box under its description, at the card's width", () => {
	const boxes: number[] = [];
	const select = new WrappingSelect(
		[
			{ kind: "option", label: "A", description: "First." },
			{ kind: "option", label: "B", description: "Second." },
			{ kind: "option", label: "C", description: "No preview." },
		],
		plainSelectTheme,
		{
			previewRows: (index, width) => {
				if (index === 2) return [];
				boxes.push(width);
				return [`┌${"─".repeat(width - 2)}┐`, `│ preview ${index}`.padEnd(width - 1) + "│", `└${"─".repeat(width - 2)}┘`];
			},
		},
	);
	select.setSelectedIndex(0);
	const rows = select.render(78);
	assert.deepEqual(rows.slice(0, 2), ["1  A", "   First."]);
	assert.match(rows[3] ?? "", /preview 0/u);
	assert.deepEqual(rows.slice(5, 7), ["2  B", "   Second."]);
	assert.match(rows[8] ?? "", /preview 1/u, "the unfocused option's preview shows too");
	assert.deepEqual(rows.slice(10), ["3  C", "   No preview."]);
	assert.ok(boxes.every((width) => width === 78), "boxes span the card");
	assert.equal(visibleWidth(rows[2] ?? ""), 78);
});

test("a preview renders in full, never cut to a row budget", async () => {
	const { PreviewBlockRenderer } = await import(
		"../vendor/rpiv-ask-user-question/view/components/preview/preview-block-renderer.ts"
	);
	const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
	const identity = new Proxy({}, { get: () => (text: string) => text });
	const block = new PreviewBlockRenderer({
		question: {
			question: "Q?",
			header: "H",
			options: [
				{ label: "A", description: "a", preview: lines.join("\n\n") },
				{ label: "B", description: "b" },
			],
		},
		theme: plainTheme,
		markdownTheme: identity as never,
	});
	const box = block.renderBlock(78, 0);
	assert.ok(box.some((row) => row.includes("line 40")), "last line shown");
	assert.ok(!box.some((row) => row.includes("hidden")), "no hidden-lines marker");
	assert.match(box[0] ?? "", /^┌─+┐$/u);
	assert.equal(visibleWidth(box[0] ?? ""), 78);
	assert.deepEqual(block.renderBlock(78, 1), [], "an option without a preview draws no box");
});

test("multi-select shows every description and wraps long labels", async () => {
	const { MultiSelectView } = await import("../vendor/rpiv-ask-user-question/view/components/multi-select-view.ts");
	const label = "A label long enough that it has to wrap onto a second row of the card at forty cells";
	const view = new MultiSelectView(plainTheme, {
		question: "Which?",
		header: "Pick",
		multiSelect: true,
		options: [
			{ label, description: "First description." },
			{ label: "Short", description: "Second description." },
		],
	});
	view.setProps({
		rows: [
			{ checked: false, active: false },
			{ checked: false, active: true },
		],
		other: { active: false, checked: false, inputMode: false, inputBuffer: "", inputCursorOffset: undefined },
		nextActive: false,
		nextLabel: "Next",
	});
	const rows = view.render(40);
	const text = rows.join("\n");
	assert.ok(!text.includes("…"), "label not cut");
	assert.match(text, /First description\./u, "unfocused option's description shown");
	assert.match(text, /Second description\./u);
	// Pibbi fork (other-first): the "Type something." row is row 1, options are 2..n+1.
	assert.match(rows[0] ?? '', /1 {2}\[ \] Type something\./u, "the free-text row leads and is numbered 1");
	const labelRows = rows.slice(1, rows.findIndex((row) => row.includes("First description")));
	assert.ok(labelRows.length > 1, "label wraps");
	assert.equal(labelRows.map((row) => row.replace(/^2 {2}\[ \] /u, "").trim()).join(" "), label);
	for (const row of rows) assert.ok(visibleWidth(row) <= 40, row);
	// Height no longer depends on focus.
	assert.equal(view.maxHeight(40), rows.length);
});

test("the tab line is words and one check mark, and adds no blank row", () => {
	const bar = new TabBar(plainTheme);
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

test("the tab bar wraps between tabs, every header in full", () => {
	const bar = new TabBar(plainTheme);
	const headers = Array.from({ length: 12 }, (_, i) => `Question header number ${i + 1}`);
	bar.setProps({
		tabs: headers.map((label, i) => ({ label, answered: i === 0, active: i === 1 })),
		submit: { active: false, allAnswered: false },
	});
	const rows = bar.render(78);
	assert.ok(rows.length > 1, "wraps onto more lines");
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= 78, row);
		assert.ok(!row.includes("…"), `nothing cut: ${row}`);
		assert.ok(!/·\s*$/u.test(row) && !/^\s*·/u.test(row), `breaks between tabs: ${row}`);
	}
	assert.deepEqual(
		rows.join(" · ").split(" · "),
		[`${headers[0]} ✓`, ...headers.slice(1), "Submit"],
		"every header, in order",
	);
});

test("up to 12 questions per call; header and label have no length cap", async () => {
	const { Value } = await import("typebox/value");
	const { QuestionParamsSchema } = await import("../vendor/rpiv-ask-user-question/tool/types.ts");
	const { validateQuestionnaire } = await import("../vendor/rpiv-ask-user-question/tool/validate-questionnaire.ts");
	const question = (n: number) => ({
		question: `Question ${n}?`,
		header: `A header far longer than sixteen characters ${n}`,
		options: [
			{ label: `An option label that is well over sixty characters long, number ${n}, to be sure`, description: "a" },
			{ label: `Second ${n}`, description: "b" },
		],
	});
	const twelve = { questions: Array.from({ length: 12 }, (_, i) => question(i + 1)) };
	assert.ok(Value.Check(QuestionParamsSchema, twelve), "12 questions with long header and label pass the schema");
	assert.equal(validateQuestionnaire(twelve).ok, true);
	const thirteen = { questions: Array.from({ length: 13 }, (_, i) => question(i + 1)) };
	assert.equal(Value.Check(QuestionParamsSchema, thirteen), false, "13 fail the schema");
	assert.equal(validateQuestionnaire(thirteen).ok, false, "and the runtime guard");
	const schema = JSON.stringify(QuestionParamsSchema);
	assert.ok(!/maxLength|CHARACTERS|concise|1-5 words|[Ss]hort/u.test(schema), "schema says nothing about length");
});

test("the question body is the whole list; its focus range spans the option's text and preview", async () => {
	const { OptionListView } = await import("../vendor/rpiv-ask-user-question/view/components/option-list-view.ts");
	const { PreviewPane } = await import("../vendor/rpiv-ask-user-question/view/components/preview/preview-pane.ts");
	const { PreviewBlockRenderer } = await import(
		"../vendor/rpiv-ask-user-question/view/components/preview/preview-block-renderer.ts"
	);
	const question = {
		question: "Which layout?",
		header: "Layout",
		options: [1, 2, 3, 4].map((n) => ({
			label: `Option ${n}`,
			description: "word ".repeat(30).trim(),
			preview: Array.from({ length: 30 }, (_, i) => `option ${n} line ${i + 1}`).join("\n\n"),
		})),
	};
	const items = [
		...question.options.map((o) => ({ kind: "option" as const, label: o.label, description: o.description })),
		{ kind: "other" as const, label: "Type something." },
	];
	const identity = new Proxy({}, { get: () => (text: string) => text });
	const previewBlock = new PreviewBlockRenderer({ question, theme: plainTheme, markdownTheme: identity as never });
	const optionList = new OptionListView({ items, theme: plainSelectTheme, previewBlock });
	const body = new PreviewPane({ question, optionListView: optionList });
	optionList.setProps({ selectedIndex: 3, focused: true, inputBuffer: "" });
	const rows = body.render(78);
	for (const n of [1, 2, 3, 4]) {
		assert.ok(rows.some((row) => row.startsWith(`${n}  Option ${n}`)), `option ${n} shown`);
		assert.ok(rows.some((row) => row.includes(`option ${n} line 30`)), `option ${n}'s preview in full`);
	}
	assert.ok(rows.length > 4 * 30, "no row cap or allowance trims the body");
	assert.equal(body.maxNaturalHeight(78), rows.length, "the round reserves the full body");
	const [start, end] = body.focusedItemRowRange(78);
	assert.match(rows[start] ?? "", /^4 {2}Option 4/u);
	assert.match(rows[end - 1] ?? "", /^└─+┘$/u, "focus ends with the option's preview box");
	assert.match(rows[end] ?? "", /Type something\./u);
});

/**
 * `DialogView` reaches `@juicesharp/rpiv-config`, which ships TypeScript that Node will not strip
 * under node_modules; a load hook strips that package's types so the dialog loads here.
 */
async function loadDialogView() {
	stripJuicesharp();
	return (await import("../vendor/rpiv-ask-user-question/view/dialog-builder.ts")).DialogView;
}

test("the card grows to fit and scrolls only past the terminal, focus in view, heading pinned", async () => {
	const DialogView = await loadDialogView();
	const { OptionListView } = await import("../vendor/rpiv-ask-user-question/view/components/option-list-view.ts");
	const { PreviewPane } = await import("../vendor/rpiv-ask-user-question/view/components/preview/preview-pane.ts");
	const description = "word ".repeat(60).trim();
	const questions = Array.from({ length: 12 }, (_, q) => ({
		question: `Which layout for part ${q + 1}?`,
		header: `Question header number ${q + 1}`,
		options: [1, 2, 3, 4].map((n) => ({ label: `Option ${n}`, description })),
	}));
	const tabsByIndex = questions.map((question) => {
		const items = [
			...question.options.map((o) => ({ kind: "option" as const, label: o.label, description: o.description })),
			{ kind: "other" as const, label: "Type something." },
		];
		const optionList = new OptionListView({ items, theme: plainSelectTheme });
		optionList.setProps({ selectedIndex: 3, focused: true, inputBuffer: "" });
		return { optionList, preview: new PreviewPane({ question, optionListView: optionList }) };
	});
	const tabBar = new TabBar(plainTheme);
	tabBar.setProps({
		tabs: questions.map((q, i) => ({ label: q.header, answered: false, active: i === 0 })),
		submit: { active: false, allAnswered: false },
	});
	let rows = 200;
	const state = {
		currentTab: 0,
		optionIndex: 3,
		inputMode: false,
		notesVisible: false,
		answers: new Map(),
		multiSelectChecked: new Set<number>(),
		customDraftsByTab: new Map(),
		notesByTab: new Map(),
		submitChoiceIndex: 0,
		notesDraft: "",
	};
	const dialog = new DialogView(
		{
			theme: { ...(plainTheme as object), bold: (text: string) => `*${text}*` } as never,
			questions,
			tabBar,
			notesInput: {} as never,
			isMulti: true,
			tabsByIndex,
			getTerminalRows: () => rows,
			collapseKey: "off",
			notesKey: "n",
		},
		{ state: state as never, activePreviewPane: tabsByIndex[0]!.preview },
	);
	const tabRows = tabBar.render(78);
	assert.ok(tabRows.length > 1);
	const tall = dialog.render(78);
	assert.ok(tall.length < rows, "fits: the card is as tall as its content, not the terminal");
	assert.deepEqual(tall.slice(1, 1 + tabRows.length), tabRows, "every tab row under the rule");
	for (const n of [1, 2, 3, 4]) assert.ok(tall.some((row) => row.startsWith(`${n}  Option ${n}`)), `Option ${n}`);
	const first = tall.findIndex((row) => row.startsWith("1  Option 1"));
	assert.match(tall[first + 1] ?? "", /^ {3}word/u, "an unfocused option's description shows in the card");
	assert.ok(!tall.some((row) => /^[↑↓↕]$/u.test(row.trim())), "no overflow arrows when it fits");
	rows = 24;
	const short = dialog.render(78);
	assert.equal(short.length, 24, "scrolls at the terminal's height");
	assert.deepEqual(short.slice(1, 1 + tabRows.length), tabRows, "tab bar stays");
	assert.ok(short.some((row) => row.includes("Which layout for part 1?")), "heading pinned");
	assert.ok(!short.some((row) => row.includes("*Which layout")), "the question is plain text, not bold");
	assert.ok(short.some((row) => row.startsWith("4  Option 4")), "focused option in view");
	assert.ok(!short.some((row) => row.startsWith("1  Option 1")), "top of the list scrolled away");
	assert.ok(short.some((row) => /^[↑↕]$/u.test(row.trim())), "overflow marked");
});

test("an option taller than the card scrolls through to its bottom before focus moves on", async () => {
	const DialogView = await loadDialogView();
	const { OptionListView } = await import("../vendor/rpiv-ask-user-question/view/components/option-list-view.ts");
	const { PreviewPane } = await import("../vendor/rpiv-ask-user-question/view/components/preview/preview-pane.ts");
	const question = {
		question: "Ship it?",
		header: "Q1",
		options: [
			{ label: "Tall", description: `${"word ".repeat(400)}LASTWORD` },
			{ label: "Short", description: "Brief." },
		],
	};
	const items = [
		...question.options.map((o) => ({ kind: "option" as const, label: o.label, description: o.description })),
		{ kind: "other" as const, label: "Type something." },
	];
	const optionList = new OptionListView({ items, theme: plainSelectTheme });
	optionList.setProps({ selectedIndex: 0, focused: true, inputBuffer: "" });
	const preview = new PreviewPane({ question, optionListView: optionList });
	const state = {
		currentTab: 0,
		optionIndex: 0,
		inputMode: false,
		notesVisible: false,
		answers: new Map(),
		multiSelectChecked: new Set<number>(),
		customDraftsByTab: new Map(),
		notesByTab: new Map(),
		submitChoiceIndex: 0,
		notesDraft: "",
	};
	const dialog = new DialogView(
		{
			theme: plainTheme,
			questions: [question],
			tabBar: undefined,
			notesInput: {} as never,
			isMulti: false,
			tabsByIndex: [{ optionList, preview }],
			getTerminalRows: () => 20,
			collapseKey: "off",
			notesKey: "n",
		},
		{ state: state as never, activePreviewPane: preview },
	);
	const first = dialog.render(78);
	assert.ok(first.some((row) => row.startsWith("1  Tall")), "starts at the option's top");
	assert.ok(!first.some((row) => row.includes("LASTWORD")), "its bottom is out of view");
	assert.equal(dialog.scrollFocused(-1), false, "↑ at the top moves focus as before");
	let presses = 0;
	while (dialog.scrollFocused(1)) {
		dialog.render(78);
		assert.ok(++presses < 50, "scrolling ends");
	}
	assert.ok(presses > 0, "↓ scrolls within the tall option");
	assert.ok(dialog.render(78).some((row) => row.includes("LASTWORD")), "its bottom comes into view");
	assert.equal(dialog.scrollFocused(1), false, "↓ at the bottom moves focus as before");
	assert.equal(dialog.scrollFocused(-1), true, "↑ scrolls back up");
	optionList.setProps({ selectedIndex: 1, focused: true, inputBuffer: "" });
	dialog.setProps({ state: { ...state, optionIndex: 1 } as never, activePreviewPane: preview });
	dialog.render(78);
	assert.equal(dialog.scrollFocused(1), false, "a short option never scrolls");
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

test("every question leads with the free-text row, preselected and live", async () => {
	// Not the host module: `ask-user-question.ts` pulls the view layer, whose
	// `transcript.ts` uses parameter properties Node's strip-only loader refuses.
	const { buildItemsForQuestion } = await import("../vendor/rpiv-ask-user-question/state/build-items.ts");
	const single = { question: "Q?", header: "Q1", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] };
	assert.deepEqual(buildItemsForQuestion(single), [
		{ kind: "other", label: "Type something." },
		{ kind: "option", label: "A", description: "a" },
		{ kind: "option", label: "B", description: "b" },
	]);
	const multi = { ...single, multiSelect: true };
	assert.deepEqual(buildItemsForQuestion(multi).map((item) => item.kind), ["other", "option", "option", "next"]);
});

test("multi-select toggles address authored options, not rows (other-first)", async () => {
	const { optionIndexOfRow } = await import("../vendor/rpiv-ask-user-question/state/row-intent.ts");
	const items = [
		{ kind: "other" as const, label: "Type something." },
		{ kind: "option" as const, label: "A" },
		{ kind: "option" as const, label: "B" },
		{ kind: "next" as const, label: "Next" },
	];
	assert.equal(optionIndexOfRow(items, 0), undefined, "the other row has no option to toggle");
	assert.equal(optionIndexOfRow(items, 1), 0, "option row 1 is authored option 0");
	assert.equal(optionIndexOfRow(items, 2), 1, "option row 2 is authored option 1");
	assert.equal(optionIndexOfRow(items, 3), undefined, "the next row toggles nothing");
	assert.equal(optionIndexOfRow(items, 9), undefined, "out of range toggles nothing");
});

test("the card opens with the free-text editor live: keys dictate, digits move", async () => {
	const { routeKey } = await import("../vendor/rpiv-ask-user-question/state/key-router.ts");
	const enter = "\r";
	const up = "\x1b[A";
	const down = "\x1b[B";
	const bound: Record<string, string> = {
		"tui.select.confirm": enter,
		"tui.input.submit": enter,
		"tui.select.up": up,
		"tui.select.down": down,
	};
	const kb = { matches: (data: string, name: string) => bound[name] !== undefined && data === bound[name] };
	const questions = [
		{ question: "Q?", header: "Q1", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] },
	];
	const items = [
		{ kind: "other" as const, label: "Type something." },
		{ kind: "option" as const, label: "A" },
		{ kind: "option" as const, label: "B" },
	];
	const state = {
		currentTab: 0,
		optionIndex: 0,
		inputMode: true,
		notesVisible: false,
		answers: new Map(),
		multiSelectChecked: new Set<number>(),
		customDraftsByTab: new Map(),
		notesByTab: new Map(),
		submitChoiceIndex: 0,
		notesDraft: "",
		collapsed: false,
	};
	const runtime = {
		keybindings: kb,
		inputBuffer: "my own words",
		canMoveInputUp: false,
		canMoveInputDown: false,
		questions,
		isMulti: false,
		currentItem: items[0],
		items,
		collapseKey: "off",
		notesKey: "n",
	};
	// Dictation: plain characters reach the editor, Enter with a draft commits it.
	assert.deepEqual(routeKey("h", state as never, runtime as never), { kind: "ignore" });
	assert.deepEqual(routeKey(enter, state as never, { ...runtime, inputBuffer: "my own words" } as never), {
		kind: "confirm",
		answer: { questionIndex: 0, question: "Q?", kind: "custom", answer: "my own words" },
		autoAdvanceTab: undefined,
	});
	// A blank draft is not an answer — Enter stays on the row.
	assert.deepEqual(routeKey(enter, state as never, { ...runtime, inputBuffer: "  " } as never), { kind: "ignore" });
	// ↑/↓ leave the editor for the authored options.
	assert.deepEqual(routeKey(down, state as never, runtime as never), { kind: "nav", nextIndex: 1, inputValue: "my own words" });
	assert.deepEqual(routeKey(up, state as never, runtime as never), { kind: "nav", nextIndex: 2, inputValue: "my own words" });
});

test("entering a tab lands on the free-text row with its editor live", async () => {
	const { reduce } = await import("../vendor/rpiv-ask-user-question/state/state-reducer.ts");
	const questions = [
		{ question: "Q1?", header: "Q1", options: [{ label: "A", description: "a" }] },
		{ question: "Q2?", header: "Q2", options: [{ label: "B", description: "b" }] },
	];
	const itemsByTab = [
		[{ kind: "other" as const, label: "Type something." }, { kind: "option" as const, label: "A" }],
		[{ kind: "other" as const, label: "Type something." }, { kind: "option" as const, label: "B" }],
	];
	const state = {
		currentTab: 0,
		optionIndex: 1,
		inputMode: false,
		notesVisible: false,
		answers: new Map(),
		multiSelectChecked: new Set<number>(),
		customDraftsByTab: new Map(),
		notesByTab: new Map(),
		submitChoiceIndex: 0,
		notesDraft: "",
		collapsed: false,
	};
	const result = reduce(state as never, { kind: "tab_switch", nextTab: 1 }, { questions, itemsByTab });
	assert.equal(result.state.currentTab, 1);
	assert.equal(result.state.optionIndex, 0, "unanswered questions open on the free-text row");
	assert.equal(result.state.inputMode, true, "and its editor is live");
});

test("the rpc walker lists the free-text row first and reads replies as line indexes", async () => {
	const { runRpcQuestionnaire } = await import("../vendor/rpiv-ask-user-question/rpc-fallback.ts");
	const question = {
		question: "Q?",
		header: "Q1",
		options: [
			{ label: "A", description: "a" },
			{ label: "B", description: "b" },
		],
	};
	const titles: string[] = [];
	const lists: string[][] = [];
	let step = 0;
	const ui = {
		select: async (title: string, options: string[]) => {
			titles.push(title);
			lists.push(options);
			return options[step++ === 0 ? 2 : 1]; // first round: option B; second: the typed reply
		},
		input: async () => "dictated answer",
	};
	const result = await runRpcQuestionnaire(ui, { questions: [question] } as never);
	assert.equal(result.cancelled, false);
	assert.deepEqual(lists[0], [
		"1. Type something.",
		"2. A — a",
		"3. B — b",
	]);
	assert.deepEqual(result.answers, [{ questionIndex: 0, question: "Q?", kind: "option", answer: "B", preview: undefined }]);
});

test("the rpc multi-select list keeps plain 1..n numbering its parser agrees with", async () => {
	const { runRpcQuestionnaire } = await import("../vendor/rpiv-ask-user-question/rpc-fallback.ts");
	const question = {
		question: "Which?",
		header: "Q1",
		multiSelect: true,
		options: [
			{ label: "A", description: "a" },
			{ label: "B", description: "b" },
		],
	};
	let inputTitle: string | undefined;
	const ui = {
		select: async () => undefined, // never reached for multi-select
		input: async (title: string) => {
			inputTitle = title;
			return "2"; // the user answers with the number AS DISPLAYED
		},
	};
	const result = await runRpcQuestionnaire(ui, { questions: [question] } as never);
	assert.match(inputTitle ?? "", /1\. A — a/u, "options are numbered 1..n (no free-text row on this surface)");
	assert.match(inputTitle ?? "", /2\. B — b/u);
	assert.deepEqual(result.answers, [
		{ questionIndex: 0, question: "Which?", kind: "multi", answer: null, selected: ["B"] },
	]);
});

test("an inline card may grow to the terminal height less Pi's dock reserve (#119)", async () => {
	const { resolvePresentation } = await import("../vendor/rpiv-ask-user-question/presentation.ts");
	const inline = resolvePresentation();
	inline.release?.();
	assert.deepEqual(
		[10, 18, 24, 40, 50].map(inline.rowBudget),
		[10, 12, 18, 34, 44],
		"rows − 6, at least 12, never past the terminal",
	);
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

test("given a card closed with Escape, when the session gets the result, then it says neither yes nor no", async () => {
	const { runRpcQuestionnaire } = await import("../vendor/rpiv-ask-user-question/rpc-fallback.ts");
	const { buildQuestionnaireResponse } = await import("../vendor/rpiv-ask-user-question/tool/response-envelope.ts");
	const params = { questions: [{ question: "Merge?", header: "Q1", options: [{ label: "Yes", description: "y" }, { label: "No", description: "n" }] }] };
	// the RPC dialog's Escape: select() resolves to nothing
	const ui = { select: async () => undefined, input: async () => undefined };
	const result = buildQuestionnaireResponse(await runRpcQuestionnaire(ui, params), params);
	assert.equal(result.content[0].text, "The card was closed without an answer. This is neither a yes nor a no: record no decision, and do nothing that needed the answer.");
	assert.equal(result.details.cancelled, true);
	// a submit with nothing in it is no answer either
	assert.equal(buildQuestionnaireResponse({ answers: [], cancelled: false }, params).content[0].text, result.content[0].text);
	const { renderAskResult } = await import("../vendor/rpiv-ask-user-question/view/transcript.ts");
	const theme = { fg: (_: string, text: string) => text } as never;
	const row = renderAskResult(result, params, theme, { expanded: false, isError: false });
	assert.deepEqual(row.render(40).map((line) => line.trim()), ["✗ no answer"]);
});
