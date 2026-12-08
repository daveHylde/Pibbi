import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, type Editor, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { COLLAPSE_KEY_OFF, formatKeySpecForDisplay, formatNotesKeyForDisplay } from "../config.ts";
import { t } from "../state/i18n-bridge.ts";
import { selectSavedNote } from "../state/selectors/derivations.ts";
import { formatAnswerScalar } from "../tool/format-answer.ts";
import type { QuestionData } from "../tool/types.ts";
import type { PreviewPane, PreviewPaneProps } from "./components/preview/preview-pane.ts";
import type { DialogState } from "./dialog-builder.ts";
import {
	HINT_PART_CANCEL,
	HINT_PART_CLEAR,
	HINT_PART_COLLAPSE_TEMPLATE,
	HINT_PART_ENTER,
	HINT_PART_NAV,
	HINT_PART_NEW_LINE,
	HINT_PART_NOTES_TEMPLATE,
	HINT_PART_TAB,
	HINT_PART_TOGGLE,
	INCOMPLETE_WARNING_PREFIX,
	KEY_PLACEHOLDER,
	READY_PROMPT,
	REVIEW_HEADING,
} from "./dialog-copy.ts";
import { WrappedHint } from "./components/wrapped-hint.ts";
import type { StatefulView } from "./stateful-view.ts";
import type { TabComponents } from "./tab-components.ts";

const NOTES_HEADER = "Notes:";
const GLOBAL_NOTES_HEADER = "Global note:";
const REVIEW_GLOBAL_HINT_TEMPLATE = `${KEY_PLACEHOLDER} notes`;
const REVIEW_NOTE_LABEL = "Note";
/** Label for a question's saved note — the question tab's resting row and the review entry (#197). */
const SAVED_NOTE_LABEL = "Note for this answer:";

/**
 * Single-row, width-clipped chrome cell (`truncateToWidth`, ANSI-aware) for rows that must
 * not crowd the card: the saved-note row and the submit prompt.
 */
class OneLineClippedText implements Component {
	private readonly text: string;
	private readonly paddingLeft: number;

	// Explicit fields, not parameter properties: the repo's test runner strips types only.
	constructor(text: string, paddingLeft = 0) {
		this.text = text;
		this.paddingLeft = paddingLeft;
	}

	render(width: number): string[] {
		const pad = " ".repeat(this.paddingLeft);
		const avail = Math.max(0, width - this.paddingLeft);
		return [pad + truncateToWidth(this.text, avail, "…", false)];
	}

	invalidate(): void {}

	handleInput(_data: string): void {}
}

/** Rendered rows of a component list at `width`. */
export function renderedRows(components: readonly Component[], width: number): number {
	return components.reduce((rows, c) => rows + c.render(width).length, 0);
}

/**
 * Per-tab content provider. Pure functional — closes over construction-time
 * config; per-tick state threads through method args.
 */
export interface TabContentStrategy {
	/** Variable rows above the body, after top chrome (border + tabBar + Spacer). */
	headingRows(state: DialogState): Component[];

	/** Body Component placed at the body slot. */
	bodyComponent(state: DialogState): Component;

	/** Optional rows between body's trailing Spacer and the footer. */
	midRows(state: DialogState): Component[];

	/** Footer rows below the body; `DialogView` measures them by rendering (the hint may wrap). */
	footerRows(state: DialogState): Component[];

	/** Row range of the focused item within the body's rendered output, or undefined if no interactive focus. */
	focusedItemRowRange(width: number, state: DialogState): [number, number] | undefined;
}

export interface QuestionTabStrategyConfig {
	theme: Theme;
	questions: readonly QuestionData[];
	getPreviewPane: () => StatefulView<PreviewPaneProps>;
	tabsByIndex: ReadonlyArray<TabComponents>;
	notesInput: Editor;
	isMulti: boolean;
	/** Resolved collapse key spec (`"ctrl+]"`, `"alt+o"`, or `"off"`). Drives the footer's collapse hint. */
	collapseKey: string;
	/** Resolved notes key (`resolveNotesKey` output). Named by the footer's notes hint. */
	notesKey: string;
}

export class QuestionTabStrategy implements TabContentStrategy {
	private readonly config: QuestionTabStrategyConfig;

	constructor(config: QuestionTabStrategyConfig) {
		this.config = config;
	}

	headingRows(state: DialogState): Component[] {
		const out: Component[] = [];
		const question = this.config.questions[state.currentTab];
		// In multi-question mode the tab bar already shows the header; suppress the inline badge.
		if (!this.config.isMulti && question?.header && question.header.length > 0) {
			out.push(new Text(this.config.theme.bg("selectedBg", ` ${question.header} `), 1, 0));
			out.push(new Spacer(1));
		}
		if (question) {
			out.push(new Text(this.config.theme.bold(question.question), 1, 0));
			out.push(new Spacer(1));
		}
		return out;
	}

	bodyComponent(state: DialogState): Component {
		const question = this.config.questions[state.currentTab];
		const mso = this.config.tabsByIndex[state.currentTab]?.multiSelect;
		if (question?.multiSelect === true && mso) return mso;
		return this.config.getPreviewPane();
	}

	midRows(state: DialogState): Component[] {
		if (state.notesVisible) {
			return [
				new Text(this.config.theme.fg("muted", t("notes.header", NOTES_HEADER)), 1, 0),
				this.config.notesInput,
				new Spacer(1),
			];
		}
		// A saved note stays visible once its editor closes (#197): one clipped row, so a long
		// or multi-line note cannot crowd the options — `n` reopens it in full. The round's
		// height reserves this row (`DialogView.roundHeight`), and a card taller than the
		// terminal scrolls, so the row is height-safe.
		const note = selectSavedNote(state.notesByTab, state.answers, state.currentTab);
		if (note === undefined) return [];
		const [firstLine = "", ...rest] = note.split("\n");
		const text = `${t("notes.saved_label", SAVED_NOTE_LABEL)} ${firstLine}${rest.length > 0 ? " …" : ""}`;
		return [new OneLineClippedText(this.config.theme.fg("dim", text), 1)];
	}

	footerRows(state: DialogState): Component[] {
		const question = this.config.questions[state.currentTab];
		return [
			new Spacer(1),
			new WrappedHint(
				buildHintText(question, this.config.isMulti, state, this.config.collapseKey, this.config.notesKey),
				(s) => this.config.theme.fg("dim", s),
				1,
			),
		];
	}

	focusedItemRowRange(width: number, state: DialogState): [number, number] | undefined {
		const question = this.config.questions[state.currentTab];
		const mso = this.config.tabsByIndex[state.currentTab]?.multiSelect;
		if (question?.multiSelect === true && mso) return mso.focusedItemRowRange(width);
		return (this.config.getPreviewPane() as unknown as PreviewPane).focusedItemRowRange(width);
	}
}

export interface SubmitTabStrategyConfig {
	theme: Theme;
	questions: readonly QuestionData[];
	submitPicker: Component | undefined;
	/** Shared notes Editor — mounted into midRows while the global-note editor is open on this tab. */
	notesInput: Editor;
	/** Resolved notes key (`resolveNotesKey` output). Named by the global-note hint. */
	notesKey: string;
}

export class SubmitTabStrategy implements TabContentStrategy {
	private readonly config: SubmitTabStrategyConfig;

	constructor(config: SubmitTabStrategyConfig) {
		this.config = config;
	}

	headingRows(_state: DialogState): Component[] {
		return [
			new Text(this.config.theme.bold(this.config.theme.fg("accent", t("review.heading", REVIEW_HEADING))), 1, 0),
			new Spacer(1),
		];
	}

	bodyComponent(state: DialogState): Component {
		const c = new Container();
		for (let i = 0; i < this.config.questions.length; i++) {
			const q = this.config.questions[i];
			const a = state.answers.get(i);
			if (!a) continue;
			const label = q.header && q.header.length > 0 ? q.header : `Q${i + 1}`;
			const answerText = formatAnswerScalar(a, "summary");
			c.addChild(new Text(this.config.theme.fg("muted", ` ● ${label}`), 1, 0));
			c.addChild(
				new Text(`   ${this.config.theme.fg("muted", "→")} ${this.config.theme.fg("text", answerText)}`, 1, 0),
			);
			if (a.notes && a.notes.length > 0) {
				c.addChild(
					new Text(
						this.config.theme.fg("dim", `     ${t("notes.saved_label", SAVED_NOTE_LABEL)} ${a.notes}`),
						1,
						0,
					),
				);
			}
		}
		// Committed global note (#182) as a review entry — pressing `n` gets visible
		// feedback and the note is reviewable before submit. Same presence predicate as
		// the reducer's doneFor lift. Hidden while the editor is open: the midRows editor
		// (seeded with this text) is the live surface then, and a stale copy above it
		// would read as a second note.
		const globalNote = state.notesByTab.get(this.config.questions.length);
		if (!state.notesVisible && globalNote && globalNote.length > 0) {
			c.addChild(new Text(this.config.theme.fg("muted", ` ● ${t("review.note_label", REVIEW_NOTE_LABEL)}`), 1, 0));
			c.addChild(
				new Text(`   ${this.config.theme.fg("muted", "→")} ${this.config.theme.fg("text", globalNote)}`, 1, 0),
			);
		}
		return c;
	}

	midRows(state: DialogState): Component[] {
		// notesVisible-gated mirror of QuestionTabStrategy.midRows: while the global-note
		// editor is open, the shared notesInput mounts below the answer summary under its
		// own header. The pseudo-index draft (notesByTab[questions.length]) is reducer-owned
		// state; the strategy only renders.
		if (!state.notesVisible) return [];
		return [
			new Text(this.config.theme.fg("muted", t("notes.global_header", GLOBAL_NOTES_HEADER)), 1, 0),
			this.config.notesInput,
			new Spacer(1),
		];
	}

	footerRows(state: DialogState): Component[] {
		const missing: string[] = [];
		for (let i = 0; i < this.config.questions.length; i++) {
			const q = this.config.questions[i];
			if (!state.answers.has(i)) {
				missing.push(q.header && q.header.length > 0 ? q.header : `Q${i + 1}`);
			}
		}
		const promptText =
			missing.length === 0
				? this.config.theme.fg("muted", t("review.ready", READY_PROMPT))
				: this.config.theme.fg(
						"warning",
						`${t("review.incomplete", INCOMPLETE_WARNING_PREFIX)} ${missing.join(", ")}`,
					);
		// One row, never wrapped: a long list of unanswered headers must not crowd the card (#261).
		const out: Component[] = [new Spacer(1), new OneLineClippedText(promptText, 1)];
		if (this.config.submitPicker) {
			out.push(this.config.submitPicker);
		} else {
			// Padding when the picker isn't wired — keeps the picker's two rows.
			out.push(new Spacer(1));
			out.push(new Spacer(1));
		}
		// Bottom key-hint row, mirroring QuestionTabStrategy's footer idiom (one dim
		// `·`-joined line below everything) — the prompt reads straight into its picker
		// with no hint wedged between them.
		out.push(
			new WrappedHint(buildSubmitHintText(state, this.config.notesKey), (s) => this.config.theme.fg("dim", s), 1),
		);
		return out;
	}

	focusedItemRowRange(_width: number, _state: DialogState): [number, number] | undefined {
		return undefined;
	}
}

/**
 * Build the controls hint line. Order:
 *   Enter · ↑/↓ [· Space toggle] [· n notes] [· Tab switch] · Esc [· <key> collapse]
 *   [· Shift+Enter newline] [· Ctrl+U clear]
 *
 * `NOTES` is part of the resting (notes-closed) core — it drops while the notes
 * editor or custom-answer input has the keyboard. Ctrl+G is Pi's global external-
 * editor shortcut and needs no local hint; the context-specific clear shortcut is
 * appended at the far right while input mode is active.
 *
 * The collapse part interpolates the configured `collapseKey` (display-cased)
 * and is omitted entirely when the shortcut is `"off"` — `routeKey` and the raw
 * terminal listener both refuse to collapse in that case, so advertising a key
 * would be a lie.
 */
export function buildHintText(
	question: QuestionData | undefined,
	isMulti: boolean,
	state: DialogState,
	collapseKey: string,
	notesKey: string,
): string {
	const parts: string[] = [t("hint.enter", HINT_PART_ENTER), t("hint.navigate", HINT_PART_NAV)];
	if (question?.multiSelect === true) parts.push(t("hint.toggle", HINT_PART_TOGGLE));
	if (question && !state.notesVisible && !state.inputMode)
		parts.push(notesHint("hint.notes", HINT_PART_NOTES_TEMPLATE, notesKey));
	if (isMulti) parts.push(t("hint.tab", HINT_PART_TAB));
	parts.push(t("hint.cancel", HINT_PART_CANCEL));
	if (collapseKey !== COLLAPSE_KEY_OFF) {
		parts.push(
			t("hint.collapse", HINT_PART_COLLAPSE_TEMPLATE).replace(KEY_PLACEHOLDER, formatKeySpecForDisplay(collapseKey)),
		);
	}
	if (state.notesVisible || state.inputMode) parts.push(t("hint.newline", HINT_PART_NEW_LINE));
	if (state.inputMode) parts.push(t("hint.clear", HINT_PART_CLEAR));
	return parts.join(" · ");
}

/**
 * Submit-tab counterpart of `buildHintText` — the same `·`-joined bottom-row idiom.
 * Resting: Enter · ↑/↓ · `n to add a note` · Esc. While the global-note editor is
 * open the note part drops (the editor is the affordance then) and the Shift+Enter
 * newline hint is appended after cancel, mirroring the question tabs' notes-open shape.
 */
export function buildSubmitHintText(state: DialogState, notesKey: string): string {
	const parts: string[] = [t("hint.enter", HINT_PART_ENTER), t("hint.navigate", HINT_PART_NAV)];
	if (!state.notesVisible) parts.push(notesHint("review.global_hint", REVIEW_GLOBAL_HINT_TEMPLATE, notesKey));
	parts.push(t("hint.cancel", HINT_PART_CANCEL));
	if (state.notesVisible) parts.push(t("hint.newline", HINT_PART_NEW_LINE));
	return parts.join(" · ");
}

/** A notes hint with the configured key in place of `{key}`. */
function notesHint(key: string, template: string, notesKey: string): string {
	return t(key, template).replace(KEY_PLACEHOLDER, formatNotesKeyForDisplay(notesKey));
}
