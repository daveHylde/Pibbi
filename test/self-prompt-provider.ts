/**
 * test/self-prompt-provider.ts — smoke-test only, never shipped (not in the
 * manifest's `files`). Registers a provider whose `streamSimple` builds its
 * OWN system prompt — ignoring the transcript's system messages entirely — and
 * calls `options.onPayload` before "sending", which is what fires Pi's
 * `before_provider_request` extension hook. The payload before and after
 * onPayload is appended as JSONL to `PIBBI_SELF_PROMPT_CAPTURE` so the
 * integration test can assert what the hook restored. No model, no network, no
 * credentials: the stream answers a canned "ok". A session_before_compact
 * handler supplies a deterministic summary so the integration test can drive
 * a real compaction without a summarization model.
 *
 *   PIBBI_SELF_PROMPT_CAPTURE=<path>   JSONL capture file
 */

import { appendFileSync } from "node:fs";
import {
	createAssistantMessageEventStream,
	type AssistantMessage,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

interface SelfPromptApi {
	registerProvider(name: string, config: unknown): void;
	on(
		name: "session_before_compact",
		handler: (event: {
			preparation: { firstKeptEntryId: string; tokensBefore: number };
		}) => unknown,
	): void;
}

const CAPTURE_FILE = process.env.PIBBI_SELF_PROMPT_CAPTURE;

function capture(entry: unknown): void {
	if (!CAPTURE_FILE) return;
	try {
		appendFileSync(CAPTURE_FILE, JSON.stringify(entry) + "\n");
	} catch {
		/* capture is best-effort; the test fails on a missing file */
	}
}

/** The system prompt this provider builds itself: no Pibbi sections, no skill list. */
const OWN_SYSTEM = "You are a self-prompt provider. You build your own system prompt and ignore the harness prompt.";

/** A short canned reply; no network, no model. */
const CANNED_REPLY = "ok";

function cannedOutput(model: Model<any>): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: CANNED_REPLY }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function streamSelfPrompt(model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions) {
	const stream = createAssistantMessageEventStream();

	(async () => {
		// Build our OWN payload: our own system prompt, only the non-system
		// messages from the transcript. The harness prompt is dropped entirely.
		const payload = {
			model: model.id,
			messages: [
				{ role: "system", content: OWN_SYSTEM },
				...context.messages
					.filter((m) => m.role !== "system")
					.map((m) => ({
						role: m.role,
						content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
					})),
			],
		};

		capture({ phase: "before_onPayload", model: model.id, provider: model.provider, payload });

		// Fire the before_provider_request hook. The hook may return a replacement
		// payload; undefined keeps ours.
		const result = options?.onPayload ? await options.onPayload(payload, model) : undefined;
		const finalPayload = result !== undefined ? result : payload;

		capture({ phase: "after_onPayload", model: model.id, provider: model.provider, payload: finalPayload });

		const output = cannedOutput(model);
		stream.push({ type: "start", partial: output });
		stream.push({ type: "text_start", contentIndex: 0, partial: output });
		stream.push({ type: "text_delta", contentIndex: 0, delta: CANNED_REPLY, partial: output });
		stream.push({ type: "text_end", contentIndex: 0, content: CANNED_REPLY, partial: output });
		stream.push({ type: "done", reason: "stop", message: output });
		stream.end();
	})().catch((error) => {
		const output = cannedOutput(model);
		output.stopReason = "error";
		output.errorMessage = error instanceof Error ? error.message : String(error);
		capture({ phase: "error", model: model.id, error: output.errorMessage });
		stream.push({ type: "error", reason: "error", error: output });
		stream.end();
	});

	return stream;
}

export default function selfPromptProvider(pi: SelfPromptApi): void {
	pi.on("session_before_compact", (event) => ({
		compaction: {
			summary: "Summary from a real self-prompt integration-test compaction.",
			firstKeptEntryId: event.preparation.firstKeptEntryId,
			tokensBefore: event.preparation.tokensBefore,
		},
	}));

	pi.registerProvider("self-prompt", {
		name: "Self Prompt Provider",
		baseUrl: "http://127.0.0.1:1/v1",
		apiKey: "stub",
		api: "self-prompt-api",
		models: [
			{
				id: "self-1",
				name: "Self 1",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 1024,
			},
			{
				id: "self-2",
				name: "Self 2",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 1024,
			},
		],
		streamSimple: streamSelfPrompt,
	});
}
