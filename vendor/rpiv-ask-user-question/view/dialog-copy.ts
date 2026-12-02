import {
	DEFAULT_COLLAPSE_KEY,
	DEFAULT_NOTES_KEY,
	formatKeySpecForDisplay,
	formatNotesKeyForDisplay,
} from "../config.ts";

/** Leaf: imports nothing from `view/`, so `dialog-builder` and `tab-content-strategy` never form a runtime cycle (#208). */

export const HINT_PART_ENTER = "enter select";
export const HINT_PART_NAV = "↑↓ move";
export const HINT_PART_NEW_LINE = "shift+enter newline";
export const HINT_PART_CLEAR = "ctrl+u clear";
export const HINT_PART_TOGGLE = "space toggle";
export const HINT_PART_TAB = "tab questions";
export const HINT_PART_CANCEL = "esc cancel";
/**
 * Collapse/expand hint copy is templated on `KEY_PLACEHOLDER` because the
 * shortcut is configurable (`collapseKey`) and `rpiv-i18n`'s `tr` has no
 * interpolation — locale entries carry the same `{key}` placeholder and call
 * sites `.replace()` it with `formatKeySpecForDisplay(collapseKey)` after
 * lookup, so per-locale word order is preserved.
 */
export const KEY_PLACEHOLDER = "{key}";
export const HINT_PART_COLLAPSE_TEMPLATE = `${KEY_PLACEHOLDER} collapse`;
export const HINT_PART_EXPAND_TEMPLATE = `${KEY_PLACEHOLDER} expand`;
/** Notes hint, templated the same way on the configurable `notesKey`. */
export const HINT_PART_NOTES_TEMPLATE = `${KEY_PLACEHOLDER} notes`;
/** Default-key (`n`) rendering of the notes template. */
export const HINT_PART_NOTES = HINT_PART_NOTES_TEMPLATE.replace(
	KEY_PLACEHOLDER,
	formatNotesKeyForDisplay(DEFAULT_NOTES_KEY),
);
/** Default-key (`Ctrl+]`) rendering of the collapse template, for tests and default-config assertions. */
export const HINT_PART_COLLAPSE = HINT_PART_COLLAPSE_TEMPLATE.replace(
	KEY_PLACEHOLDER,
	formatKeySpecForDisplay(DEFAULT_COLLAPSE_KEY),
);
/**
 * Pibbi fork: the resting hint is telegraphic — `enter select · ↑↓ move · n notes ·
 * esc cancel` — because it sits one row under the list it describes and Pi's dock
 * already spells the same keys out in full.
 *
 * `HINT_SINGLE` / `HINT_MULTI` are the resting core hint for NON-multiSelect
 * question tabs only: `buildHintText` drops `NOTES` while the notes editor is
 * open (`state.notesVisible`) or the "Type something." row is capturing text
 * (`state.inputMode`), and on multiSelect tabs it interleaves `TOGGLE` between
 * `NAV` and `NOTES`, so neither composite is a substring there — assert on
 * `HINT_PART_*` constants in those states instead. The collapse affordance is
 * appended AFTER cancel by `buildHintText` so the resting core stays a contiguous
 * prefix substring of the rendered line. On narrow terminals the collapse tail
 * clips with `…` (`OneLineClippedText`); the core is preserved.
 */
export const HINT_SINGLE = [HINT_PART_ENTER, HINT_PART_NAV, HINT_PART_NOTES, HINT_PART_CANCEL].join(" · ");
export const HINT_MULTI = [HINT_PART_ENTER, HINT_PART_NAV, HINT_PART_NOTES, HINT_PART_TAB, HINT_PART_CANCEL].join(
	" · ",
);
/**
 * Template for the single-line footer shown by `QuestionnaireSession` when
 * `state.collapsed === true`. Bypasses `buildHintText`; the session replaces
 * `KEY_PLACEHOLDER` with the configured key's display form.
 */
export const COLLAPSED_HINT_TEMPLATE = [HINT_PART_EXPAND_TEMPLATE, HINT_PART_CANCEL].join(" · ");
export const REVIEW_HEADING = "Review your answers";
export const READY_PROMPT = "Ready to submit your answers?";
export const INCOMPLETE_WARNING_PREFIX = "⚠ Answer remaining questions before submitting:";
