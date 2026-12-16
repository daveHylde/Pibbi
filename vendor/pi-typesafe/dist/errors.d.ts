import type { BackendConfig, BackendSpec } from "./backends.js";
export type IntegrationErrorCode = "configuration" | "validation" | "budget" | "aborted" | "timeout" | "http" | "connection" | "response";
export type ErrorTarget = "configuration" | "validation" | "credentials" | "billing" | "permission" | "budget" | "cancelled" | "response";
/** Machine-readable retryability and remediation target so callers and agents never parse error prose. */
export type ErrorDisposition = {
    readonly status: "transient";
    readonly retryable: true;
    readonly retryAfterSeconds?: number;
} | {
    readonly status: "permanent";
    readonly retryable: false;
    readonly target: ErrorTarget;
};
export declare function markContextLimitError(error: TypeSafeIntegrationError): TypeSafeIntegrationError;
export declare function isContextLimitError(error: unknown): boolean;
/**
 * Safe to display: never contains upstream bodies, keys, or submitted state. The only header value a message can
 * quote is a numeric Retry-After count in seconds, which cannot carry a secret.
 */
export declare class TypeSafeIntegrationError extends Error {
    readonly code: IntegrationErrorCode;
    readonly status?: number | undefined;
    readonly name = "TypeSafeIntegrationError";
    constructor(code: IntegrationErrorCode, message: string, status?: number | undefined);
    get disposition(): ErrorDisposition;
    get retryable(): boolean;
}
/** Attach a known disposition to a non-throwing envelope (such as a failed AskAnswer) without adding properties to it. */
export declare function attachErrorDisposition(envelope: object, disposition: ErrorDisposition): void;
/**
 * Pure retryability classifier for `TypeSafeIntegrationError`, SDK errors, failed `AskAnswer` envelopes, or unknown
 * throwables. Advises callers whether their own workflow may retry (`transient`) or must address a fixed target (`permanent`).
 */
export declare function classifyError(error: unknown): ErrorDisposition;
/**
 * Classify an error into a message safe to display. The subject of every message is the backend that answered — its
 * `label`, or the caller's endpoint label — falling back to TypeSafe when no backend is passed. `backend` also names
 * the key variable the 401 advice tells the user to check and selects the 402 wording.
 */
export declare function safeError(error: unknown, backend?: BackendSpec | BackendConfig): TypeSafeIntegrationError;
