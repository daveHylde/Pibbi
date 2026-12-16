import { TypeSafeIntegrationError } from "./errors.js";
/** What OpenRouter's Decisions request names each `Trace` field. */
const TRACE_FIELDS = {
    traceId: "trace_id",
    traceName: "trace_name",
    spanName: "span_name",
    generationName: "generation_name",
    parentSpanId: "parent_span_id",
};
/** OpenRouter's bound on `session_id`; trace values are held to the same one. */
const MAX_LENGTH = 256;
const SESSION_MESSAGE = `sessionId must be a nonempty string of at most ${MAX_LENGTH} characters.`;
const TRACE_MESSAGE = "trace must be an object with only traceId, traceName, spanName, generationName, and parentSpanId.";
function refuse(message) {
    throw new TypeSafeIntegrationError("validation", message);
}
/** Sent as written: a session or trace id only groups requests, so it is bounded, not rewritten. */
function validText(value) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_LENGTH;
}
/**
 * The body fields for a request's `sessionId` and `trace`: `session_id`, and `trace` with each field in OpenRouter's
 * snake_case name. A field left out, or a trace with no fields, adds nothing. Messages never quote a caller value,
 * because an id can name a user or carry submitted content.
 */
export function traceFields({ sessionId, trace }) {
    if (sessionId !== undefined && !validText(sessionId))
        refuse(SESSION_MESSAGE);
    const sent = {};
    if (trace !== undefined) {
        if (trace === null || typeof trace !== "object" || Array.isArray(trace))
            refuse(TRACE_MESSAGE);
        const prototype = Object.getPrototypeOf(trace);
        if (prototype !== Object.prototype && prototype !== null)
            refuse(TRACE_MESSAGE);
        if (Object.keys(trace).some(key => !Object.hasOwn(TRACE_FIELDS, key)))
            refuse(TRACE_MESSAGE);
        for (const [field, wire] of Object.entries(TRACE_FIELDS)) {
            if (!Object.hasOwn(trace, field))
                continue;
            const value = trace[field];
            if (value === undefined)
                continue;
            if (!validText(value))
                refuse(`Trace ${field} must be a nonempty string of at most ${MAX_LENGTH} characters.`);
            sent[wire] = value;
        }
    }
    return {
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        ...(Object.keys(sent).length === 0 ? {} : { trace: sent }),
    };
}
