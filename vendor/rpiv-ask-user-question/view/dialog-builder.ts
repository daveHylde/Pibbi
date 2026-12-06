import { DynamicBorder, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, CURSOR_MARKER, type Editor, Spacer } from "@earendil-works/pi-tui";
import type { QuestionnaireState } from "../state/state.ts";
import type { QuestionData } from "../tool/types.ts";
import type { PreviewPaneProps } from "./components/preview/preview-pane.ts";
import type { TabBar } from "./components/tab-bar.ts";
import { computeScrollStart, decorateOverflow } from "./scroll-window.ts";
import type { StatefulView } from "./stateful-view.ts";
import type { TabComponents } from "./tab-components.ts";
import { QuestionTabStrategy, renderedRows, SubmitTabStrategy, type TabContentStrategy } from "./tab-content-strategy.ts";

export {
	COLLAPSED_HINT_TEMPLATE,
	HINT_MULTI,
	HINT_PART_CANCEL,
	HINT_PART_CLEAR,
	HINT_PART_COLLAPSE,
	HINT_PART_COLLAPSE_TEMPLATE,
	HINT_PART_ENTER,
	HINT_PART_EXPAND_TEMPLATE,
	HINT_PART_NAV,
	HINT_PART_NEW_LINE,
	HINT_PART_NOTES,
	HINT_PART_TAB,
	HINT_PART_TOGGLE,
	HINT_SINGLE,
	INCOMPLETE_WARNING_PREFIX,
	KEY_PLACEHOLDER,
	READY_PROMPT,
	REVIEW_HEADING,
} from "./dialog-copy.ts";

/**
 * Rows the scroll window must keep for the body before the heading (header badge +
 * question) is pinned above it. Below this the heading scrolls with the body, so a
 * tiny terminal still reaches its options.
 */
const MIN_SCROLL_ROWS_WITH_PINNED_HEADING = 3;

/** The band ends where its content does: trailing blank rows would paint an empty tail. */
function trimTrailingBlanks(lines: readonly string[]): string[] {
	let end = lines.length;
	while (end > 0 && (lines[end - 1] ?? "").trim() === "") end--;
	return lines.slice(0, end);
}

/** Blank rows inserted just above the footer, so the options stay put and the hint stays at the bottom. */
function padAboveFooter(lines: readonly string[], rows: number, footerRows: number): string[] {
	if (rows <= 0) return [...lines];
	const at = lines.length - footerRows;
	return [...lines.slice(0, at), ...Array<string>(rows).fill(""), ...lines.slice(at)];
}

/** Terminal too small for any middle content — show just chrome, hard-clamped to termRows. */
function renderChromeOnly(natural: readonly string[], topFixed: number, bottomFixed: number, termRows: number): string[] {
	const chromeOnly = [...natural.slice(0, topFixed), ...natural.slice(natural.length - bottomFixed)];
	return chromeOnly.length > termRows ? chromeOnly.slice(0, termRows) : chromeOnly;
}

/** Shift an end-exclusive row range by `delta` rows; undefined (no focus) passes through. */
function offsetRange(range: [number, number] | undefined, delta: number): [number, number] | undefined {
	return range && [range[0] + delta, range[1] + delta];
}

export type DialogState = QuestionnaireState;

/** Per-tick projection of dialog state. Written by the adapter; read by the strategy thunk. */
export interface DialogProps {
	state: DialogState;
	activePreviewPane: StatefulView<PreviewPaneProps>;
}

/** Construction-time config for `DialogView`. Frozen after construction. */
export interface DialogConfig {
	theme: Theme;
	questions: readonly QuestionData[];
	tabBar: TabBar | undefined;
	notesInput: Editor;
	isMulti: boolean;
	tabsByIndex: ReadonlyArray<TabComponents>;
	/** Optional so single-question mode and non-submit tests can omit it; SubmitTabStrategy falls back to Spacer rows. */
	submitPicker?: Component;
	/**
	 * Row budget getter, read at render time: `tui.terminal.rows` passed through the
	 * presentation's row budget (identity for the overlay, capped for inline).
	 */
	getTerminalRows: () => number;
	/**
	 * Resolved collapse/expand key spec (`resolveCollapseKey` output: `"ctrl+]"`,
	 * `"alt+o"`, or `"off"`). Construction-time config, NOT canonical state —
	 * `QuestionnaireRuntime.collapseKey` must never reach view setProps consumers.
	 * The footer hint interpolates it, and drops the collapse part when `"off"`.
	 */
	collapseKey: string;
	/** Resolved notes key (`resolveNotesKey` output), named by both tabs' notes hints. */
	notesKey: string;
}

/**
 * The 7th renderable, promoted from a structural literal to a named class so
 * all view-layer components share one explicit `implements StatefulView<P>`
 * contract. `setProps(DialogProps)` writes the live cell read by the
 * strategy thunk during `render()`. `liveProps.activePreviewPane` is a
 * resolved pane reference threaded by the adapter per tick — the dialog
 * itself does not derive it.
 */
export class DialogView implements StatefulView<DialogProps> {
	private liveProps: DialogProps;
	private readonly config: DialogConfig;
	private readonly questionStrategy: TabContentStrategy;
	private readonly submitStrategy: TabContentStrategy | undefined;

	constructor(config: DialogConfig, initialProps: DialogProps) {
		this.config = config;
		this.liveProps = initialProps;
		this.questionStrategy = new QuestionTabStrategy({
			theme: config.theme,
			questions: config.questions,
			getPreviewPane: () => this.liveProps.activePreviewPane,
			tabsByIndex: config.tabsByIndex,
			notesInput: config.notesInput,
			isMulti: config.isMulti,
			collapseKey: config.collapseKey,
			notesKey: config.notesKey,
		});
		this.submitStrategy = config.isMulti
			? new SubmitTabStrategy({
					theme: config.theme,
					questions: config.questions,
					submitPicker: config.submitPicker,
					notesInput: config.notesInput,
					notesKey: config.notesKey,
				})
			: undefined;
	}

	setProps(props: DialogProps): void {
		this.liveProps = props;
	}

	handleInput(_data: string): void {}

	// Invalidation is driven by `QuestionnairePropsAdapter.invalidate()`, which
	// owns the full set of renderables (binding registries + extras like
	// `notesInput`). DialogView has no cached layout of its own.
	invalidate(): void {}

	render(width: number): string[] {
		const state = this.liveProps.state;
		const onSubmit = this.config.isMulti && state.currentTab === this.config.questions.length;
		const strategy = onSubmit && this.submitStrategy ? this.submitStrategy : this.questionStrategy;

		// Cache heading rows (avoid double construction in render and container build).
		const headingRowCache = strategy.headingRows(state);
		// Rendered rows, not components: a long question wraps.
		const headingHeight = renderedRows(headingRowCache, width);

		// Fixed region sizes. The fork's TabBar.render() returns one row, and the container adds
		// one Spacer under it. The footer is measured: its key hint wraps rather than clips.
		const topFixed = 1 + (this.config.isMulti && this.config.tabBar ? 1 : 0) + 1;
		const bottomFixed = renderedRows(strategy.footerRows(state), width);
		const termRows = this.config.getTerminalRows();

		this.allotBodyRows(
			onSubmit,
			termRows - topFixed - headingHeight - bottomFixed - this.rowsAroundBody(strategy, width),
		);

		const natural = this.buildContainerFromStrategy(strategy, headingRowCache).render(width);

		// Pibbi fork: the card holds one height for the whole round — the tallest question tab
		// in any focus state — so moving the cursor or switching tabs never resizes it. The
		// padding sits above the footer (upstream padded below it, a dead band under the hint).
		if (natural.length <= termRows) {
			const trimmed = trimTrailingBlanks(natural);
			const target = Math.min(termRows, this.roundHeight(width, topFixed));
			return padAboveFooter(trimmed, target - trimmed.length, bottomFixed);
		}

		// OVERFLOW — apply 3-region partition with scroll-to-focus. The heading joins the
		// fixed top whenever the body keeps a usable window, so the question being answered
		// never scrolls out of view; heading height is measured in rendered rows, since a
		// long question wraps.
		const pinHeading = termRows - topFixed - headingHeight - bottomFixed >= MIN_SCROLL_ROWS_WITH_PINNED_HEADING;
		const top = pinHeading ? topFixed + headingHeight : topFixed;
		const middleRows = natural.length - top - bottomFixed;
		const availableMiddle = Math.max(0, termRows - top - bottomFixed);
		if (availableMiddle === 0) {
			return renderChromeOnly(natural, top, bottomFixed, termRows);
		}

		// Never slice past the middle region into the bottom-fixed rows, which are appended
		// below — that would draw the bottom border and hint twice (#260).
		const windowRows = Math.min(availableMiddle, middleRows);
		const rowsBeforeBody = pinHeading ? 0 : headingHeight;
		// Scroll-to-focus target in middle-region rows. While the notes editor is open it is the
		// keyboard's target, so the window follows it rather than the focused option (#317).
		const focusedRange = state.notesVisible
			? this.notesFocusRange(natural.slice(top, top + middleRows), strategy, width, windowRows)
			: offsetRange(strategy.focusedItemRowRange(width, state), rowsBeforeBody);
		const scrollStart = computeScrollStart(focusedRange, 0, windowRows, middleRows);
		const scrollableMiddle = natural.slice(top + scrollStart, top + scrollStart + windowRows);
		const focusedInWindow = offsetRange(focusedRange, -scrollStart);
		decorateOverflow(
			scrollableMiddle,
			scrollStart > 0,
			scrollStart + windowRows < middleRows,
			this.config.theme,
			focusedInWindow,
		);

		const result = [...natural.slice(0, top), ...scrollableMiddle, ...natural.slice(natural.length - bottomFixed)];
		// Safety: never exceed terminal rows (covers the availableMiddle === 0 case
		// where topFixed + bottomFixed > termRows).
		return result.length > termRows ? result.slice(0, termRows) : result;
	}

	/**
	 * Tallest any question tab gets with its editors closed: heading, the body with its
	 * tallest option focused (description or preview), a saved-note row, and the footer in
	 * its longest hint variant (typing on the custom row). An open notes editor or the submit
	 * tab may still exceed it; the card then grows for as long as they need.
	 */
	private roundHeight(width: number, topFixed: number): number {
		const state = this.liveProps.state;
		const strategy = this.questionStrategy;
		let tallest = 0;
		for (let tab = 0; tab < this.config.questions.length; tab++) {
			const resting = { ...state, currentTab: tab, notesVisible: false, inputMode: false };
			const typing = { ...resting, inputMode: true };
			const rows =
				topFixed +
				renderedRows(strategy.headingRows(resting), width) +
				this.maxBodyRows(tab, width) +
				1 +
				// The saved-note row, reserved before the first note is saved.
				Math.max(1, renderedRows(strategy.midRows(resting), width)) +
				Math.max(
					renderedRows(strategy.footerRows(resting), width),
					renderedRows(strategy.footerRows(typing), width),
				);
			tallest = Math.max(tallest, rows);
		}
		return tallest;
	}

	private maxBodyRows(tab: number, width: number): number {
		const components = this.config.tabsByIndex[tab];
		if (!components) return 0;
		if (this.config.questions[tab]?.multiSelect === true && components.multiSelect) {
			return components.multiSelect.maxHeight(width);
		}
		return components.preview.maxNaturalHeight(width);
	}

	/** Rows between the body and the footer: the body's trailing Spacer(1) plus any mid rows (e.g. the notes editor). */
	private rowsAroundBody(strategy: TabContentStrategy, width: number): number {
		return 1 + strategy.midRows(this.liveProps.state).reduce((rows, c) => rows + c.render(width).length, 0);
	}

	/**
	 * Focus range, in middle-region rows, for the open notes editor. Mid rows end the middle
	 * region, so the whole editor block (header included) is kept in view when it fits; a taller
	 * one is followed by the row carrying the editor's cursor marker, so typed text and an IME
	 * composition window stay on screen (#317).
	 */
	private notesFocusRange(
		middle: readonly string[],
		strategy: TabContentStrategy,
		width: number,
		windowRows: number,
	): [number, number] {
		const notesRows = this.rowsAroundBody(strategy, width) - 1;
		const notesStart = middle.length - notesRows;
		if (notesRows <= windowRows) return [notesStart, middle.length];
		const cursorRow = middle.findIndex((line, i) => i >= notesStart && line.includes(CURSOR_MARKER));
		return cursorRow === -1 ? [notesStart, middle.length] : [cursorRow, cursorRow + 1];
	}

	/**
	 * Hand the active question's preview pane the rows its body may use this frame, so a body
	 * taller than the space fits itself — options scroll in their column, the preview box
	 * shrinks but closes — instead of the scroll window below slicing through it (#210).
	 * Other tabs' panes are cleared so a stale allowance never skews the cross-tab height.
	 * Below `MIN_SCROLL_ROWS_WITH_PINNED_HEADING` the dialog's own scroll window takes over.
	 */
	private allotBodyRows(onSubmit: boolean, bodyRows: number): void {
		const active =
			onSubmit || bodyRows < MIN_SCROLL_ROWS_WITH_PINNED_HEADING ? undefined : this.liveProps.activePreviewPane;
		for (const tab of this.config.tabsByIndex) {
			tab.preview?.setRowAllowance?.(tab.preview === active ? bodyRows : undefined);
		}
	}

	private buildContainerFromStrategy(strategy: TabContentStrategy, headingRowCache: Component[]): Container {
		const { theme, isMulti, tabBar } = this.config;
		const state = this.liveProps.state;
		const container = new Container();
		const border = () => new DynamicBorder((s) => theme.fg("accent", s));

		container.addChild(border());
		if (isMulti && tabBar) container.addChild(tabBar);
		container.addChild(new Spacer(1));

		for (const c of headingRowCache) container.addChild(c);
		container.addChild(strategy.bodyComponent(state));
		container.addChild(new Spacer(1));
		for (const c of strategy.midRows(state)) container.addChild(c);

		// Pibbi fork: no closing rule. The card sits directly on Pi's dock, whose own rule
		// ends it — two rules one row apart read as a box drawn around nothing.
		for (const c of strategy.footerRows(state)) container.addChild(c);

		return container;
	}
}
