/**
 * Item-list synthesis for one question — split out of `ask-user-question.ts` so tests
 * can import it without pulling the view layer (`view/transcript.ts` uses TypeScript
 * parameter properties, which Node's strip-only loader refuses).
 */
import { displayLabel } from "./i18n-bridge.ts";
import { sentinelsToAppend } from "./row-intent.ts";
import type { QuestionData } from "../tool/types.ts";
import type { WrappingSelectItem } from "../view/components/wrapping-select.ts";

export function buildItemsForQuestion(question: QuestionData): WrappingSelectItem[] {
	// Pibbi fork: the free-text row leads every question and is preselected, so dictating a
	// custom answer needs no navigation — the card opens with the editor live. Authored
	// options follow (their digits shift by one), then the multi-select Next sentinel.
	const items: WrappingSelectItem[] = [{ kind: "other", label: displayLabel("other") }];
	for (const o of question.options) {
		items.push({ kind: "option", label: o.label, description: o.description });
	}
	for (const kind of sentinelsToAppend(question)) {
		if (kind === "other") continue; // already placed first
		items.push({ kind, label: displayLabel(kind) });
	}
	return items;
}
