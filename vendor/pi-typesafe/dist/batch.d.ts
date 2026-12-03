import type { Questions, SystemOneRequest, Usage } from "@typesafe-ai/sdk";
import type { Evaluation, TypeSafe } from "./client.js";
/** Default number of requests in flight. TypeSafe answers in isolation, so a small pool is enough. */
export declare const DEFAULT_CONCURRENCY = 4;
/** One item's outcome. `skipped` marks work that was never started because of an abort or a stop rule. */
export type Settled<T> = {
    readonly ok: true;
    readonly index: number;
    readonly value: T;
} | {
    readonly ok: false;
    readonly index: number;
    readonly error: unknown;
    readonly skipped: boolean;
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
export interface BatchOptions {
    /** Requests in flight at once. Default: DEFAULT_CONCURRENCY. */
    concurrency?: number;
    signal?: AbortSignal;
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
    /** Usage summed over the requests that succeeded. */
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
 * Split a request that asks more questions than one request may carry into chunks of at most `maxQuestions`. Sharing
 * one state across several questions is one request; asking more than the per-request limit is the only reason to fan
 * out, and the state is repeated in each chunk. The order of `questions` is preserved. A pure splitter: admission still
 * happens once per chunk, in `evaluate` or `evaluateMany`, so what one accepts the others accept.
 */
export declare function chunkEvaluationRequest(request: SystemOneRequest<Questions>, options?: {
    maxQuestions?: number;
}): SystemOneRequest<Questions>[];
/**
 * Ask any number of questions about one state: chunk to the per-request limit, fan out, and merge the answers, usage,
 * and model. Use this when one coherent state carries many independent questions; use `evaluate` for one request.
 */
export declare function evaluateAll<Q extends Questions>(client: TypeSafe, request: SystemOneRequest<Q>, options?: BatchOptions & {
    maxQuestions?: number;
}): Promise<BatchEvaluation<Q>>;
