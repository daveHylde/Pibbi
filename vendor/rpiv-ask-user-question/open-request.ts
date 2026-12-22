/**
 * Pibbi fork: another Pibbi extension opens this same card from its own code. The tool stays `model-only`, so
 * `ctx.executeTool` cannot reach it (#310), and each extension has its own module instances, so an import would be a
 * second card with a second answer channel. In-process only: unlike the events in events.ts it carries live objects.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { QuestionnaireResult, QuestionParams } from "./tool/types.ts";

export const ASK_USER_OPEN_EVENT = "pibbi:ask-user:open" as const;

/** The most characters of a preview an RPC host is shown (rpc-fallback.ts); the rest is cut. */
export const RPC_PREVIEW_CHARS = 600;

export interface AskUserOpenRequest {
	/** The tool call that asks; it names the questionnaire on the other events. */
	toolCallId: string;
	params: QuestionParams;
	ctx: ExtensionContext;
	/** Its abort closes the card, unanswered. */
	signal?: AbortSignal;
	/** Set by the card's extension before `emit` returns; still unset means it is not loaded. */
	result?: Promise<{ content: { type: "text"; text: string }[]; details: QuestionnaireResult }>;
}
