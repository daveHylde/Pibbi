import type { Questions, SystemOneRequest, Usage } from "@typesafe-ai/sdk";
import type { Evaluation, EvaluationOptions, TypeSafe } from "./client.js";
import { TypeSafeIntegrationError } from "./errors.js";
import type { BackendSpec } from "./backends.js";
/** Default number of requests in flight. TypeSafe answers in isolation, so a small pool is enough. */
export declare const DEFAULT_CONCURRENCY = 4;
/** Terminal state of one item in a batch. */
export type SettledStatus = "succeeded" | "failed" | "skipped";
/** Why an unstarted batch item was skipped. */
export type SkipReason = "aborted" | "stopped";
/** One item's outcome. `status` discriminates every terminal state while keeping `ok` and `skipped` narrowable. */
export type Settled<T> = {
    readonly status: "succeeded";
    readonly ok: true;
    readonly index: number;
    readonly value: T;
} | {
    readonly status: "failed";
    readonly ok: false;
    readonly skipped: false;
    readonly index: number;
    readonly error: unknown;
} | {
    readonly status: "skipped";
    readonly ok: false;
    readonly skipped: true;
    readonly skipReason: SkipReason;
    readonly index: number;
    readonly error: TypeSafeIntegrationError;
};
export interface FanOutOptions {
    /** Requests in flight at once. Default: DEFAULT_CONCURRENCY. */
    concurrency?: number;
    /** Stops starting new work once aborted; in-flight work still finishes. */
    signal?: AbortSignal;
    /** Stop launching new work once this returns true for a failure, e.g. a `budget` error. */
    stopOn?: (error: unknown) => boolean;
}
/**
 * Run `worker` over `items` with bounded concurrency, preserving input order. Never throws: every item comes back as a
 * settled result. This is the pool the client's batching methods use, exported so script authors stop hand-rolling one.
 */
export declare function fanOut<I, O>(items: readonly I[], worker: (item: I, index: number) => Promise<O>, options?: FanOutOptions): Promise<Settled<O>[]>;
/** Pool settings, plus the signal, session, and trace every request in the batch carries. */
export interface BatchOptions extends EvaluationOptions {
    /** Requests in flight at once. Default: DEFAULT_CONCURRENCY. */
    concurrency?: number;
}
/** Per-request outcomes plus the merged view callers usually want. */
export interface BatchEvaluation<Q extends Questions = Questions> {
    /** True when every request succeeded. */
    readonly ok: boolean;
    /** Per-request outcomes in input order. */
    readonly results: readonly Settled<Evaluation<Q>>[];
    /** Failures, including requests that were never submitted. */
    readonly failures: number;
    /** Work never started, because of an abort or a `budget` stop. */
    readonly skipped: number;
    /** Answers merged in input order; a repeated question id keeps the last answer. Empty when nothing succeeded. */
    readonly answers: Partial<Evaluation<Q>["answers"]>;
    /** The model of the first successful request, when there is one. */
    readonly model?: string;
    /** Usage summed over the requests that succeeded; a token count the API did not report adds nothing. */
    readonly usage: Usage;
    /** Wall-clock time for the whole batch. */
    readonly elapsedMs: number;
}
/**
 * Send several requests with bounded concurrency, in input order, and merge what came back. Each request passes through
 * the same admission seam as `evaluate`, so an invalid request is one settled failure, not a thrown error. A `budget` or
 * cancellation failure stops the rest from being submitted. Never throws.
 */
export declare function evaluateMany<Q extends Questions>(client: TypeSafe, requests: readonly SystemOneRequest<Q>[], options?: BatchOptions): Promise<BatchEvaluation<Q>>;
/**
 * Split a request that asks more questions than one request may carry into chunks of at most `maxQuestions`, capped at
 * the question limit of `backend` (default: the TypeSafe backend). Sharing one state across several questions is one
 * request; asking more than the per-request limit is the only reason to fan out, and the state is repeated in each
 * chunk. The order of `questions` is preserved. A pure splitter: admission still happens once per chunk, in `evaluate`
 * or `evaluateMany`, so what one accepts the others accept.
 */
export declare function chunkEvaluationRequest(request: SystemOneRequest<Questions>, options?: {
    maxQuestions?: number;
    backend?: BackendSpec;
}): SystemOneRequest<Questions>[];
/**
 * Ask any number of questions about one state: chunk to the client's question limit, or the caller's `maxQuestions`
 * when smaller, fan out, and merge the answers, usage, and model. Use this when one coherent state carries many
 * independent questions; use `evaluate` for one request.
 */
export declare function evaluateAll<Q extends Questions>(client: TypeSafe, request: SystemOneRequest<Q>, options?: BatchOptions & {
    maxQuestions?: number;
}): Promise<BatchEvaluation<Q>>;
