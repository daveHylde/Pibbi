/**
 * Pibbi fork: another Pibbi extension opens this same card from its own code. The tool stays `model-only`, so
 * `ctx.executeTool` cannot reach it (#310), and each extension has its own module instances, so an import would be a
 * second card with a second answer channel. In-process only: unlike the events in events.ts it carries live objects.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { QuestionnaireResult, QuestionParams } from "./tool/types.ts";

export const ASK_USER_OPEN_EVENT = "pibbi:ask-user:open" as const;

export interface AskUserOpenRequest {
	/** The tool call that asks; it names the questionnaire on the other events. */
	toolCallId: string;
	params: QuestionParams;
	ctx: ExtensionContext;
	/** Set by the card's extension before `emit` returns; still unset means it is not loaded. */
	result?: Promise<{ content: { type: "text"; text: string }[]; details: QuestionnaireResult }>;
}
