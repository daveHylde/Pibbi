/**
 * OpenRouter's trace keys for one request, forwarded to the observability destinations configured in its Broadcast
 * settings (https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-questions-and-answers-request).
 * Sent only to the `openrouter` backend, in the request body's `trace`.
 */
export interface Trace {
    /** The trace the request belongs to, sent as `trace_id`. */
    readonly traceId?: string;
    /** The trace's display name, sent as `trace_name`. */
    readonly traceName?: string;
    /** The span the request runs in, sent as `span_name`. */
    readonly spanName?: string;
    /** The request's own name in the trace, sent as `generation_name`. */
    readonly generationName?: string;
    /** The span the request is nested under, sent as `parent_span_id`. */
    readonly parentSpanId?: string;
}
/** The request-body fields a session and trace add, in OpenRouter's own names. */
export interface TraceFields {
    readonly session_id?: string;
    readonly trace?: Readonly<Record<string, string>>;
}
/**
 * The body fields for a request's `sessionId` and `trace`: `session_id`, and `trace` with each field in OpenRouter's
 * snake_case name. A field left out, or a trace with no fields, adds nothing. Messages never quote a caller value,
 * because an id can name a user or carry submitted content.
 */
export declare function traceFields({ sessionId, trace }: {
    readonly sessionId?: string;
    readonly trace?: Trace;
}): TraceFields;
