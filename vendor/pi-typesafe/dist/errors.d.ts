import type { BackendConfig, BackendSpec } from "./backends.js";
export type IntegrationErrorCode = "configuration" | "validation" | "budget" | "aborted" | "timeout" | "http" | "connection" | "response";
/**
 * Safe to display: never contains upstream bodies, keys, or submitted state. The only header value a message can
 * quote is a numeric Retry-After count in seconds, which cannot carry a secret.
 */
export declare class TypeSafeIntegrationError extends Error {
    readonly code: IntegrationErrorCode;
    readonly status?: number | undefined;
    readonly name = "TypeSafeIntegrationError";
    constructor(code: IntegrationErrorCode, message: string, status?: number | undefined);
}
/**
 * Classify an error into a message safe to display. `backend` names the key variable the 401 advice tells the user
 * to check and selects the 402 wording; omitting it keeps the one-argument call and assumes the default TypeSafe key.
 */
export declare function safeError(error: unknown, backend?: BackendSpec | BackendConfig): TypeSafeIntegrationError;
