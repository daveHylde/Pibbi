import type { Fetch, Questions, SystemOneRequest, SystemOneResult } from "@typesafe-ai/sdk";
import type { BackendSpec } from "./backends.js";
import type { BatchEvaluation, BatchOptions } from "./batch.js";
import type { BlockedCap, SpendCaps, UsageLedger, UsageReport } from "./usage.js";
export { backendHost, backendPrice, resolveBackend, DECISIONS_BACKENDS, DEFAULT_BACKEND } from "./backends.js";
export type { BackendConfig, BackendEndpoint, BackendSpec, RegistryBackendConfig, ResolvedBackend, TypeSafeBackend } from "./backends.js";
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
    /** Estimated spend per local day, in US dollars. Unlimited by default. */
    maxUsdPerDay?: number;
    /** Price in USD per million input tokens, used for every request's cost and the USD cap; 0 means free. Default: the backend's price for the model sent, else DEFAULT_USD_PER_MTOK. */
    usdPerMTok?: number;
    /** The usage ledger; defaults to the store next to the key. Injected by tests. */
    ledger?: UsageLedger;
    /** Transport injection for extension authors and offline tests. */
    fetch?: Fetch;
}
export interface EvaluationOptions {
    signal?: AbortSignal;
}
export type Evaluation<Q extends Questions> = SystemOneResult<Q> & {
    readonly elapsedMs: number;
};
/** Session counters for one client instance, plus the cost estimate they add up to. */
export interface UsageSnapshot {
    readonly requestsStarted: number;
    readonly requestsSucceeded: number;
    readonly requestsFailed: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedUsd: number;
}
/** Session counters, today's persisted counters, the caps in force, and the cap that is currently reached. */
export interface SpendReport {
    readonly session: UsageSnapshot;
    readonly today: UsageReport;
    readonly caps: SpendCaps;
    /** The price of this client's default model. A request that names another model may be priced differently. */
    readonly usdPerMTok: number;
    readonly blocked?: BlockedCap;
}
export interface TypeSafe {
    evaluate<Q extends Questions>(request: SystemOneRequest<Q>, options?: EvaluationOptions): Promise<Evaluation<Q>>;
    /** Several requests with bounded concurrency; answers, usage, and model merged. Never throws. */
    evaluateMany<Q extends Questions>(requests: readonly SystemOneRequest<Q>[], options?: BatchOptions): Promise<BatchEvaluation<Q>>;
    /** One state, any number of questions: chunk to the per-request limit, then fan out. Never throws. */
    evaluateAll<Q extends Questions>(request: SystemOneRequest<Q>, options?: BatchOptions & {
        maxQuestions?: number;
    }): Promise<BatchEvaluation<Q>>;
    /** Model names available to the account. Verifies the key; does not count toward maxRequests. */
    listModels(options?: EvaluationOptions): Promise<string[]>;
    /** This client's session counters. */
    getUsage(): UsageSnapshot;
    /** Session counters, today's persisted totals, and the caps that stop the next request. */
    getSpend(): SpendReport;
}
/** Default attempts per client instance; the extension quotes the same number in its consent copy. */
export declare const DEFAULT_MAX_REQUESTS = 20;
/** A bounded, server-side TypeSafe client independent of Pi's runtime. */
export declare function createTypeSafe(options?: TypeSafeOptions): TypeSafe;
