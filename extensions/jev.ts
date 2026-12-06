/**
 * jev — TypeSafe's Jev classifier as a `jev` tool, routed through Requesty.
 *
 * Built on the vendored pi-typesafe client (`vendor/pi-typesafe`): its 64 KiB input cap, 32-question
 * cap, per-session attempt cap, daily spend caps (`PI_TYPESAFE_MAX_*`) and usage ledger, and its
 * evaluation schema, so the tool behaves like upstream's.
 *
 * Host values come from `pibbi-host.json` `jev` (the setup wizard writes them):
 *   - `endpoint` — the Requesty router base URL; default {@link DEFAULT_ENDPOINT}.
 *   - `model`    — the Jev model id; default {@link DEFAULT_MODEL}.
 * The key is `REQUESTY_API_KEY` from the environment. Without it the tool does not register and
 * `/pibbi doctor` reports jev as disabled — an opt-out, not an error. Toggle the extension off in
 * `pi config`, or leave `jev` out of a role's `extensions`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { Static } from "typebox";

import { createTypeSafe, type Evaluation, type TypeSafe } from "../vendor/pi-typesafe/dist/client.js";
import { safeError } from "../vendor/pi-typesafe/dist/errors.js";
import {
	DEFAULT_MAX_INPUT_BYTES,
	evaluationSchema,
	normalizeEvaluationRequest,
	prepareEvaluationRequest,
} from "../vendor/pi-typesafe/dist/schema.js";
import { type HostConfig, hostConfigPath, readHostConfig } from "./host-config.ts";

/** Requesty's public router; a host on a regional router sets `jev.endpoint`. */
export const DEFAULT_ENDPOINT = "https://router.requesty.ai";
export const DEFAULT_MODEL = "typesafe/jev-1.14.0";
export const KEY_ENV = "REQUESTY_API_KEY";

/** Jev is cheap; upstream's 20-call session default is too tight for unasked second opinions. */
const MAX_REQUESTS = 200;

export type JevSetup = { enabled: boolean; endpoint: string; model: string };

/** What this host's jev would use: enabled only with a non-blank key. */
export function jevSetup(host: HostConfig, env: NodeJS.ProcessEnv = process.env): JevSetup {
	return {
		enabled: (env[KEY_ENV] ?? "").trim() !== "",
		endpoint: (host.jev?.endpoint ?? DEFAULT_ENDPOINT).replace(/\/+$/, ""),
		model: host.jev?.model ?? DEFAULT_MODEL,
	};
}

/** Doctor findings: a disabled jev, said as such. An enabled one is not a finding. */
export function jevDoctorNotes(env: NodeJS.ProcessEnv = process.env, host: HostConfig = readHostConfig().config): string[] {
	if (jevSetup(host, env).enabled) return [];
	return [`jev: disabled — ${KEY_ENV} is not set. Set it and run scripts/pibbi-setup (endpoint in ${hostConfigPath()} "jev") to enable the tool.`];
}

/**
 * Requesty refuses `/v1/systemone` but serves Jev on `/v1/chat/completions` with
 * `response_format: { type: "questions" }`. Translate the SDK's systemone call to that shape and the
 * chat completion back to `{ model, answers, usage }`. Error responses pass through untouched.
 */
const requestyChat = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
	const url = String(input);
	if (!url.endsWith("/v1/systemone") || typeof init?.body !== "string") return fetch(input, init);
	const { model, state, questions } = JSON.parse(init.body);
	const content = typeof state === "string" ? state : JSON.stringify(state);
	const response = await fetch(url.replace(/\/v1\/systemone$/, "/v1/chat/completions"), {
		...init,
		body: JSON.stringify({
			model,
			messages: [{ role: "user", content }],
			response_format: { type: "questions", questions },
		}),
	});
	if (!response.ok) return response;
	const chat = (await response.json()) as {
		model: string;
		choices: Array<{ message: { content: string } }>;
		usage: { prompt_tokens: number; completion_tokens: number };
	};
	const result = {
		model: chat.model,
		answers: JSON.parse(chat.choices[0].message.content),
		usage: { input_tokens: chat.usage.prompt_tokens, output_tokens: chat.usage.completion_tokens },
	};
	return new Response(JSON.stringify(result), {
		status: response.status,
		headers: { "content-type": "application/json" },
	});
};

/** Host-independent on purpose: slim's shipped baseline hashes this description. */
const disclosure =
	"Submitted state and questions will be sent to the host's Requesty router (TypeSafe Jev via Requesty) and may incur charges. Do not include secrets. Results are model judgments, not proof or authorization.";

const sample = {
	state: { message: "I was charged twice for my subscription. Please help today." },
	questions: {
		category: {
			type: "choice",
			instructions: "Which team should handle this message?",
			criteria: { billing: "Charges and payments", technical: "Software failures", other: "None of these" },
		},
		urgent: { type: "noul", instructions: "Does the sender request help today?" },
		frustration: {
			type: "score",
			instructions: "How frustrated does the sender sound?",
			criteria: ["Neutral request", "Frustrated but civil", "Angry or threatening"],
		},
	},
};

type JevAnswer =
	| { type: "noul"; noul: number }
	| { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
	| { type: "score"; score: number; probabilities: Record<string, number>; confidence: number };

function format(result: Evaluation<never>, expanded = false): string {
	const lines = [`Jev · ${JSON.stringify(result.model)} · ${result.elapsedMs} ms`];
	for (const [id, answer] of Object.entries(result.answers as Record<string, JevAnswer>)) {
		const label = JSON.stringify(id);
		if (answer.type === "noul") lines.push(`${label}: P(yes) = ${answer.noul.toFixed(3)}`);
		else if (answer.type === "choice") lines.push(`${label}: ${JSON.stringify(answer.choice)} · confidence ${answer.confidence.toFixed(3)}`);
		else lines.push(`${label}: ${answer.score.toFixed(3)} · confidence ${answer.confidence.toFixed(3)}`);
		if (expanded && answer.type !== "noul") lines.push(`  ${JSON.stringify(answer.probabilities)}`);
	}
	lines.push(`${result.usage.input_tokens} input / ${result.usage.output_tokens} output tokens`);
	lines.push("Confidence is distribution concentration, not proof of correctness.");
	return lines.join("\n");
}

export default function jevExtension(pi: ExtensionAPI) {
	const setup = jevSetup(readHostConfig().config);
	if (!setup.enabled) return;
	const backend = { label: "Requesty Jev", host: setup.endpoint, keyEnv: KEY_ENV, defaultModel: setup.model } as const;
	let client: TypeSafe | undefined;
	const getClient = () =>
		(client ??= createTypeSafe({ backend, apiKey: process.env[KEY_ENV], maxRequests: MAX_REQUESTS, fetch: requestyChat }));

	pi.registerTool({
		name: "jev",
		label: "Jev",
		description: `Evaluate supplied state with independent Choice, Score, and Noul questions in one Jev classifier request. Each question judges the whole state, so when several items are involved, put each item in a named state field (e.g. \`reports.r1\`) and ask one question per item per dimension (e.g. \`r1_owner\`, \`r2_owner\`), naming the field in the instructions; never aggregate several items into one question. ${disclosure} Limit: 32 questions, ${DEFAULT_MAX_INPUT_BYTES / 1024} KiB JSON, ${MAX_REQUESTS} attempts per session; no retries.`,
		promptSnippet: "Ask batched structured judgment questions with Jev (external classifier service)",
		promptGuidelines: [
			`Request shape, all three question kinds in one call: ${JSON.stringify(sample)}`,
			"jev is cheap and fast: use it freely, unasked, whenever a semantic judgment adds value (triage, classification, intent, tone, relevance, does-this-match-the-spec checks); not for calculations or exact lookups. Never send secrets.",
			"Use jev as a second opinion before committing to a judgment call: choosing between approaches, picking the recommended option, ranking severity or priority, deciding whether a finding is real or speculative, whether a change fully meets the request, or whether a plan has gaps. Put the options and evidence in state, ask before deciding, weigh its answer against your own reasoning, and say when it disagrees with you.",
			"Batch independent jev questions over the same state; use code or explicit permission rules for actions, never confidence as authorization.",
			"When jev judges several items, give each item a named state field and ask one question per item per dimension, naming the field in the instructions; one question over many items returns an unusable blend.",
			"Report jev answers as the model's judgments with their probabilities; do not replace them with your own guesses, and say when an answer is uncertain.",
		],
		parameters: evaluationSchema,
		prepareArguments: (args) => normalizeEvaluationRequest(args) as Static<typeof evaluationSchema>,
		async execute(_id, params, signal) {
			const request = prepareEvaluationRequest(params);
			try {
				const result = await getClient().evaluate(request, signal ? { signal } : {});
				return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
			} catch (error) {
				throw safeError(error);
			}
		},
		renderCall(args) {
			return new Text(`Jev · ${Object.keys((args as { questions?: object }).questions ?? {}).length} questions · external request`, 0, 0);
		},
		renderResult(result, { expanded, isPartial }) {
			if (isPartial) return new Text("Jev · waiting for response", 0, 0);
			const details = result.details as Evaluation<never> | undefined;
			if (!details?.answers)
				return new Text(result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n"), 0, 0);
			return new Text(format(details, expanded), 0, 0);
		},
	});

	pi.registerEntryRenderer("jev-result", (entry, { expanded }) =>
		new Text(entry.data ? format(entry.data as Evaluation<never>, expanded) : "Jev · no result", 0, 0));
}
