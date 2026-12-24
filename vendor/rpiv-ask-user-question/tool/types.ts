import { type Static, Type } from "typebox";
import { LABELS_BY_KIND, ROW_INTENT_META } from "../state/row-intent.ts";

// Pibbi fork: up to 12 questions per call (upstream 4), so a grilling round fits one call;
// header and label carry no length cap (upstream 16 and 60), the card wraps them.
export const MAX_QUESTIONS = 12;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;

/**
 * User-facing labels for the three runtime sentinel rows, keyed by their
 * `WrappingSelectItem.kind` discriminator. Sourced from
 * `ROW_INTENT_META` via `LABELS_BY_KIND` (`row-intent.ts`) — single source of
 * truth. Adding a new sentinel requires extending the `WrappingSelectItem`
 * union AND adding an entry to `ROW_INTENT_META`; this map then auto-extends.
 */
export const SENTINEL_LABELS = LABELS_BY_KIND;

export type SentinelKind = keyof typeof SENTINEL_LABELS;
export type SentinelLabel = (typeof SENTINEL_LABELS)[SentinelKind];

/**
 * Labels reserved for Pi-internal sentinels — authoring an option with any
 * of these labels triggers the `reserved_label` runtime guard. Two of the
 * three come from `ROW_INTENT_META` (the runtime kinds); `"Other"` is
 * reserved for CC parity only (the model is conditioned to reach for
 * "Other" in CC; we reject it so the runtime sentinel is the single source
 * of truth) and has no runtime kind.
 *
 * Reserved unconditionally — every question mode rejects these labels, even
 * when a given runtime sentinel is not appended in that mode.
 *
 * Order is pinned by `types.test.ts:292` — keep the explicit
 * `["Other", other, next]` literal so consumers using
 * `RESERVED_LABELS[i]` indexing or `Set` membership see no behavior change.
 */
export const RESERVED_LABELS = ["Other", ROW_INTENT_META.other.label, ROW_INTENT_META.next.label] as const;
export type ReservedLabel = (typeof RESERVED_LABELS)[number];

export const OptionSchema = Type.Object({
	label: Type.String({
		description: "The option the user selects.",
	}),
	description: Type.String({
		description: "The choice's full text: what it means, what follows from it, its trade-offs.",
	}),
	preview: Type.Optional(
		Type.String({
			description:
				"Optional markdown shown in a box under the option's description: mockups, code snippets, or visual comparisons. Single-select only.",
		}),
	),
});

export const QuestionSchema = Type.Object({
	question: Type.String({
		description:
			"The question with its full body: background, the choices and what hangs on them, one paragraph per idea, split by a blank line (\\n\\n), never one block.",
	}),
	header: Type.String({
		description: "The question's tab chip: `Q<n>` (Q1, Q2 …), never a title.",
	}),
	options: Type.Array(OptionSchema, {
		minItems: MIN_OPTIONS,
		maxItems: MAX_OPTIONS,
		description:
			"The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). The preselected first row of every card is the free-text 'Type something.' editor — do NOT author it (your options are rows 2+).",
	}),
	multiSelect: Type.Optional(
		Type.Boolean({
			default: false,
			description:
				"Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
		}),
	),
});

export const QuestionsSchema = Type.Array(QuestionSchema, {
	minItems: 1,
	maxItems: MAX_QUESTIONS,
	description: `Questions to ask the user (1-${MAX_QUESTIONS} questions)`,
});

export const QuestionParamsSchema = Type.Object({
	// Pibbi fork: see answer-channel.ts
	id: Type.Optional(
		Type.String({
			pattern: "^q[0-9]+$",
			description:
				"The question's mail id (q17), when the card asks an `ask the user q<n>` or a question announced with `waiting q<n>`: `withdraw q<n>:` closes only the card carrying its id, `withdraw all:` every card.",
		}),
	),
	questions: QuestionsSchema,
});

export type OptionData = Static<typeof OptionSchema>;
export type QuestionData = Static<typeof QuestionSchema>;
export type QuestionParams = Static<typeof QuestionParamsSchema>;

/**
 * Answer-intent discriminated union. `kind` is the single discriminator —
 * pre-1.0.3 boolean flags have been removed (see `banned-flags.test.ts`).
 * Mirrors the row-side `WrappingSelectItem.kind` vocabulary where possible;
 * `multi` is the multi-select variant (no row-side analog).
 *
 * Variant semantics:
 * - `option`: user picked one of the author-defined options. `answer` is the option's label.
 * - `custom`: user typed free-text on a single-select question. `answer` is the typed text or null.
 * - `multi`: user committed a multi-select question. `selected` carries chosen labels and `answer`
 *   carries optional custom text.
 */
export interface QuestionAnswer {
	questionIndex: number;
	question: string;
	kind: "option" | "custom" | "multi";
	answer: string | null;
	selected?: string[];
	notes?: string;
	/**
	 * Markdown text from the matched option's `preview` field, populated only
	 * when the user lands on a single-select option carrying a `preview`.
	 * Used by `buildQuestionnaireResponse` to echo `selected preview: <preview>`
	 * into the LLM-facing envelope. Undefined for multi-select and custom-text
	 * (`kind: "custom"`) answers.
	 */
	preview?: string;
}

export type QuestionnaireError =
	| "no_ui"
	| "no_custom_ui"
	| "no_questions"
	| "empty_options"
	| "too_many_questions"
	| "duplicate_question"
	| "duplicate_option_label"
	| "reserved_label"
	| "session_load_failed"
	| "stale_module_cache";

/** Pibbi fork: a mail that took the card's question back; `mail` is the whole mail when it says more than that. */
export interface Withdrawal {
	by: string;
	reason: string;
	mail?: string;
}

export interface QuestionnaireResult {
	/** Set when the card was closed by a withdrawal: cancelled, with nothing the user chose or typed. */
	withdrawn?: Withdrawal;
	answers: QuestionAnswer[];
	cancelled: boolean;
	/**
	 * Global note authored on the Submit tab: `n` opens the shared notes editor there,
	 * and the committed text lives at the `notesByTab[questions.length]` pseudo-index
	 * (a slot no question tab can occupy) until `doneFor` lifts it onto the result —
	 * attached on both submit and cancel, like per-question `answers[].notes`.
	 * Conditional-spread contract, mirroring `QuestionAnswer.notes`: the key appears
	 * only via conditional spread of a non-empty string — never assigned `undefined`,
	 * never kept for an empty/whitespace-only draft — so note-free results stay
	 * byte-identical (`!("globalNote" in result)` holds).
	 */
	globalNote?: string;
	/**
	 * Indexes of the questions left blank on a partial submit (#291), set only by the
	 * envelope builder on an answered result — never present when every question is
	 * answered or the result is a decline, so those stay byte-identical.
	 */
	unanswered?: number[];
	error?: QuestionnaireError;
}

export function isQuestionnaireResult(value: unknown): value is QuestionnaireResult {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	return Array.isArray(v.answers) && typeof v.cancelled === "boolean";
}
