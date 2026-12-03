import { TypeSafeIntegrationError } from "./errors.js";
import { DEFAULT_MAX_QUESTIONS, prepareEvaluationRequest } from "./schema.js";
/** Default number of requests in flight. TypeSafe answers in isolation, so a small pool is enough. */
export const DEFAULT_CONCURRENCY = 4;
/**
 * Run `worker` over `items` with bounded concurrency, preserving input order. Never throws: every item comes back as a
 * settled result. This is the pool the client's batching methods use, exported so script authors stop hand-rolling one.
 */
export async function fanOut(items, worker, options = {}) {
    const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY));
    const results = new Array(items.length);
    let next = 0;
    let stopped = false;
    const run = async () => {
        while (!stopped) {
            const index = next++;
            if (index >= items.length)
                return;
            if (options.signal?.aborted) {
                stopped = true;
                return;
            }
            try {
                results[index] = { ok: true, index, value: await worker(items[index], index) };
            }
            catch (error) {
                results[index] = { ok: false, index, error, skipped: false };
                if (options.stopOn?.(error))
                    stopped = true;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
    const reason = options.signal?.aborted ? "TypeSafe batch cancelled before this request was submitted." : "TypeSafe batch stopped after a failed request; this request was not submitted.";
    for (let index = 0; index < items.length; index++) {
        if (!results[index])
            results[index] = { ok: false, index, error: new TypeSafeIntegrationError("aborted", reason), skipped: true };
    }
    return results;
}
function summarize(results, elapsedMs) {
    const answers = {};
    let inputTokens = 0;
    let outputTokens = 0;
    let succeeded = 0;
    let skipped = 0;
    let model;
    for (const result of results) {
        if (!result.ok) {
            if (result.skipped)
                skipped++;
            continue;
        }
        succeeded++;
        Object.assign(answers, result.value.answers);
        inputTokens += result.value.usage.input_tokens;
        outputTokens += result.value.usage.output_tokens;
        model ??= result.value.model;
    }
    return {
        ok: succeeded === results.length,
        results,
        failures: results.length - succeeded,
        skipped,
        answers,
        ...(model === undefined ? {} : { model }),
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        elapsedMs,
    };
}
/** A failure that is worth stopping the batch for: no more requests will be accepted, or the caller cancelled. */
function stopsBatch(error) {
    return error instanceof TypeSafeIntegrationError && (error.code === "budget" || error.code === "aborted");
}
/**
 * Send several requests with bounded concurrency, in input order, and merge what came back. Each request passes through
 * the same admission seam as `evaluate`, so an invalid request is one settled failure, not a thrown error. A `budget` or
 * cancellation failure stops the rest from being submitted. Never throws.
 */
export async function evaluateMany(client, requests, options = {}) {
    const start = performance.now();
    const results = await fanOut(requests, (request) => client.evaluate(prepareEvaluationRequest(request), options.signal ? { signal: options.signal } : {}), {
        ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        stopOn: stopsBatch,
    });
    return summarize(results, Math.round(performance.now() - start));
}
/**
 * Split a request that asks more questions than one request may carry into chunks of at most `maxQuestions`. Sharing
 * one state across several questions is one request; asking more than the per-request limit is the only reason to fan
 * out, and the state is repeated in each chunk. The order of `questions` is preserved. A pure splitter: admission still
 * happens once per chunk, in `evaluate` or `evaluateMany`, so what one accepts the others accept.
 */
export function chunkEvaluationRequest(request, options = {}) {
    const limit = Math.max(1, Math.floor(options.maxQuestions ?? DEFAULT_MAX_QUESTIONS));
    const questions = request.questions;
    const entries = questions && typeof questions === "object" && !Array.isArray(questions) ? Object.entries(questions) : undefined;
    // Anything that is not a plain question map, or that already fits, is one chunk and is validated later.
    if (!entries || entries.length <= limit)
        return [request];
    const chunks = [];
    for (let index = 0; index < entries.length; index += limit) {
        const questions = Object.fromEntries(entries.slice(index, index + limit));
        chunks.push({ ...request, questions });
    }
    return chunks;
}
/**
 * Ask any number of questions about one state: chunk to the per-request limit, fan out, and merge the answers, usage,
 * and model. Use this when one coherent state carries many independent questions; use `evaluate` for one request.
 */
export async function evaluateAll(client, request, options = {}) {
    const chunks = chunkEvaluationRequest(request, options.maxQuestions === undefined ? {} : { maxQuestions: options.maxQuestions });
    return evaluateMany(client, chunks, options);
}
