import type { QuestionnaireResult } from "./tool/types.ts";

/**
 * Inline row budget. A component in Pi's editor slot only receives a width, and the
 * host clips the slot from the bottom when the dock outgrows the screen, so the inline
 * dialog caps itself — the same idiom Pi's own editor uses in that slot
 * (`max(5, floor(rows * 0.3))`). The floor keeps the dialog chrome plus a few option
 * rows; past the cap, `DialogView`'s scroll-to-focus partition takes over.
 */
export const INLINE_ROW_RATIO = 0.7;
export const INLINE_MIN_ROWS = 12;

/** Maps the terminal's row count to the rows the dialog may render. */
export type RowBudget = (terminalRows: number) => number;

/** The whole of `terminal.rows`: the overlay, and any host that already allocates the dialog's rows. */
export const fullRowBudget: RowBudget = (terminalRows) => terminalRows;

/**
 * Marker a host sets on `tui.terminal` when it reports the rows it has allocated to the
 * questionnaire as `terminal.rows` (rpiv-pi's lane console `cappedTui`). The inline cap
 * exists to leave the transcript room in Pi's editor slot; applying it to an allocation
 * would shrink an already-sized band a second time. A registry symbol, so hosts need no
 * import from this package.
 */
export const HOST_ALLOCATED_ROWS = Symbol.for("rpiv-ask-user-question:host-allocated-rows");

function hostAllocatesRows(terminal: object): boolean {
	return (terminal as Record<symbol, unknown>)[HOST_ALLOCATED_ROWS] === true;
}

/** The presentation's budget, unless the host has already allocated the rows itself. */
export function rowBudgetForHost(terminal: object, budget: RowBudget): RowBudget {
	return hostAllocatesRows(terminal) ? fullRowBudget : budget;
}

/**
 * Resolved by an inline mount that gives the editor slot up (see `mustYieldInlineSlot`);
 * `execute()` remounts as an overlay on seeing it. Compared by identity — a valid cancel
 * result, so it is harmless should it ever escape.
 *
 * Pibbi fork: dead. `resolvePresentation()` always picks the overlay, so nothing yields and
 * nothing remounts. Kept verbatim — with `inlineRowBudget` and `INLINE_*` — so a re-vendor
 * diffs against upstream line for line; delete the inline half when upstream grows the hook
 * Pibbi is waiting for (earendil-works/pi#12778) and the fork goes away.
 */
export const YIELD_TO_OVERLAY: QuestionnaireResult = Object.freeze({
	answers: [],
	cancelled: true,
}) as QuestionnaireResult;

/**
 * True when an inline mount would land underneath an overlay already on screen (e.g. an
 * open `/btw`). pi-tui hands focus to the newly mounted editor-slot component while
 * that overlay keeps painting over it, so keys — Esc included — would reach a question
 * the user cannot see. Stacking as an overlay instead keeps the question visible and
 * focused, and pi-tui returns focus to the other overlay when it closes. A host that
 * allocates the rows itself (rpiv-pi lane console) owns its geometry and is left alone.
 *
 * Only a capturing overlay counts. A `nonCapturing` one (a HUD or status panel) never
 * takes keyboard focus, so the inline question stays focused and keeps the transcript
 * scrollable; yielding to it would mount a focused overlay, which in fullscreen Pi takes
 * the viewport's PageUp/PageDown (and, before Pi 1.2, the wheel) until answered (#313).
 * pi-tui's `getTopmostVisibleOverlay()` applies that rule but is private in its typings,
 * so it is duck-typed, with `hasOverlay()` as the fallback for hosts without it.
 */
export function mustYieldInlineSlot(tui: { terminal: object; hasOverlay?: () => boolean }): boolean {
	if (hostAllocatesRows(tui.terminal)) return false;
	const { getTopmostVisibleOverlay } = tui as { getTopmostVisibleOverlay?: () => unknown };
	if (typeof getTopmostVisibleOverlay === "function") return getTopmostVisibleOverlay.call(tui) !== undefined;
	return typeof tui.hasOverlay === "function" && tui.hasOverlay();
}

/** Pibbi fork: dead with the inline path above — kept for re-vendor diffability. */
export const inlineRowBudget: RowBudget = (terminalRows) =>
	Math.min(terminalRows, Math.max(INLINE_MIN_ROWS, Math.floor(terminalRows * INLINE_ROW_RATIO)));

export interface Presentation {
	/** True → focused overlay (`ctx.ui.custom` overlay options); false → Pi's editor slot. */
	overlay: boolean;
	/**
	 * Overlay only: collapse may fully hide it (`OverlayHandle.setHidden`, reopened by the
	 * raw collapse listener). A card stacked over another overlay refuses to hide regardless
	 * — see `stackedRef` in `ask-user-question.ts`.
	 */
	hideOnCollapse?: boolean;
	rowBudget: RowBudget;
	/** Frees the inline slot; present only when this presentation claimed it. Call once, on teardown. */
	release?: () => void;
}

// Pi runs tool calls in parallel by default and has a single editor slot: a second
// inline mount would replace the first, whose `custom()` promise would never settle.
// Overlays stack safely, so a questionnaire mounts as one and never waits for the slot.

export const OVERLAY_PRESENTATION: Presentation = Object.freeze({
	overlay: true,
	rowBudget: fullRowBudget,
	hideOnCollapse: true,
});

/**
 * Pibbi fork: always the overlay. Pi's editor slot is as wide as the terminal and a
 * component cannot narrow it, so the card could never keep the transcript's column; the
 * overlay asks for `width: "100%"` — Pi re-resolves that every frame, so the band follows
 * a resize — and `frameBand()` pads the dialog out to it. See `ask-user-question.ts` and
 * `view/card-band.ts`.
 */
export function resolvePresentation(): Presentation {
	return OVERLAY_PRESENTATION;
}
