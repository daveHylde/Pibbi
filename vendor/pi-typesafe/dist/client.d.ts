import type { Fetch, Questions, SystemOneRequest, SystemOneResult } from "@typesafe-ai/sdk";
import type { Attribution } from "./attribution.js";
import type { BackendSpec } from "./backends.js";
import type { BatchEvaluation, BatchOptions } from "./batch.js";
import type { BackendLimits } from "./schema.js";
import type { Trace } from "./trace.js";
import type { BlockedCap, SpendCaps, UsageLedger, UsageReport } from "./usage.js";
export { BACKEND_ENV, MODEL_ENV, backendFromEnvironment, backendHost, backendPrice, modelFromEnvironment, resolveBackend, sentModelId, DECISIONS_BACKENDS, DEFAULT_BACKEND } from "./backends.js";
export type { BackendConfig, BackendEndpoint, BackendSpec, RegistryBackendConfig, ResolvedBackend, TypeSafeBackend } from "./backends.js";
export type { Attribution } from "./attribution.js";
export type { Trace } from "./trace.js";
export interface TypeSafeOptions {
    /** Defaults to TYPESAFE_API_KEY, then the key saved by `/typesafe login`; never returned. */
    apiKey?: string;
    /** Judgment backend: a registry name or a caller-supplied endpoint. When omitted, routes to the default TypeSafe host. */
    backend?: BackendSpec;
    /** Defaults to the backend's own default (`jev-latest`, `typesafe/jev-1.13` on OpenRouter); a bare Jev id is mapped to the backend's id form before sending. No model is inferred from submitted content. */
    model?: string;
    /** Per request. Default: 15 seconds. No automatic retries. */
    timeoutMs?: number;
    /** UTF-8 JSON bytes, including model/questions. Default: 64 KiB. Not a token limit. */
    maxInputBytes?: number;
    /** Attempts per client instance, including failed network requests. Default: 20. */
    maxRequests?: number;
    /** Requests per local day, counted across processes and restarts. Unlimited by default. */
    maxRequestsPerDay?: number;
    /** Input tokens per local day. Unlimited by default. */
    maxInputTokensPerDay?: number;
    /** Spend per local day, in US dollars: what the backend reported, else the estimate. Unlimited by default. */
    maxUsdPerDay?: number;
    /** Price in USD per million input tokens, used for a request's cost and the USD cap when the backend reports no cost; 0 means free. Default: the backend's price for the model sent, else DEFAULT_USD_PER_MTOK. */
    usdPerMTok?: number;
    /** The usage ledger; defaults to the store next to the key. Injected by tests. */
    ledger?: UsageLedger;
    /** How OpenRouter's app attribution names your app; sent only to the `openrouter` backend. Default: pi-typesafe. Validated on every backend. */
    attribution?: Attribution;
    /** Transport injection for extension authors and offline tests. */
    fetch?: Fetch;
}
export interface EvaluationOptions {
    signal?: AbortSignal;
    /** Groups related requests in OpenRouter's logs and Broadcast; at most 256 characters. Sent only to the `openrouter` backend, never to the model's provider. Validated on every backend. */
    sessionId?: string;
    /** OpenRouter's trace keys for this request, forwarded to its Broadcast destinations. Sent only to the `openrouter` backend. Validated on every backend. */
    trace?: Trace;
}
export type Evaluation<Q extends Questions> = SystemOneResult<Q> & {
    /** The backend's id for this response, such as OpenRouter's `gen-dec-…`; absent when the backend sends none, or none that validates. */
    readonly id?: string;
    /** The provider that served the request, such as `TypeSafe` on OpenRouter; absent when the backend sends none, or none that validates. */
    readonly provider?: string;
    readonly elapsedMs: number;
};
/** Session counters for one client instance, plus what they cost: the cost a backend reported, else the estimate. */
export interface UsageSnapshot {
    readonly requestsStarted: number;
    readonly requestsSucceeded: number;
    readonly requestsFailed: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedUsd: number;
}
/** Explicit budget machine: daily cap takes precedence over session cap because it persists across client instances. */
export type BudgetState = {
    readonly status: "within_budget";
    readonly remainingRequests: number;
} | {
    readonly status: "session_cap_reached";
    readonly used: number;
    readonly limit: number;
} | {
    readonly status: "daily_cap_reached";
    readonly blocked: BlockedCap;
};
/** Session counters, today's persisted counters, the caps in force, and the cap that is currently reached. */
export interface SpendReport {
    readonly session: UsageSnapshot;
    readonly today: UsageReport;
    readonly caps: SpendCaps;
    /** The price of this client's default model. A request that names another model may be priced differently. */
    readonly usdPerMTok: number;
    readonly blocked?: BlockedCap;
    readonly budget: BudgetState;
}
export interface TypeSafe {
    /** What one request may ask on this client's backend; known without a request. Absent only on a hand-built TypeSafe, which gets the schema's bounds. */
    readonly limits?: BackendLimits;
    evaluate<Q extends Questions>(request: SystemOneRequest<Q>, options?: EvaluationOptions): Promise<Evaluation<Q>>;
    /** Several requests with bounded concurrency; answers, usage, and model merged. Never throws. */
    evaluateMany<Q extends Questions>(requests: readonly SystemOneRequest<Q>[], options?: BatchOptions): Promise<BatchEvaluation<Q>>;
    /** One state, any number of questions: chunk to the backend's question limit, then fan out. Never throws. */
    evaluateAll<Q extends Questions>(request: SystemOneRequest<Q>, options?: BatchOptions & {
        maxQuestions?: number;
    }): Promise<BatchEvaluation<Q>>;
    /** Model names available to the account. Verifies the key; does not count toward maxRequests. */
    listModels(options?: Pick<EvaluationOptions, "signal">): Promise<string[]>;
    /** This client's session counters. */
    getUsage(): UsageSnapshot;
    /** Session counters, today's persisted totals, and the caps that stop the next request. */
    getSpend(): SpendReport;
}
/** Default attempts per client instance; the extension quotes the same number in its consent copy. */
export declare const DEFAULT_MAX_REQUESTS = 20;
/** A bounded, server-side TypeSafe client independent of Pi's runtime. */
export declare function createTypeSafe(options?: TypeSafeOptions): TypeSafe;
