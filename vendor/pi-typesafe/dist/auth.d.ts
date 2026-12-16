import type { BackendSpec } from "./backends.js";
import type { KeySource } from "./credentials.js";
import { TypeSafeIntegrationError } from "./errors.js";
import type { IntegrationErrorCode } from "./errors.js";
/**
 * How long a stored 401 vetoes the key. The next request proves the key again once the window passes, so one refusal
 * cannot disable judgments for good. Fifteen minutes is a policy choice, not a measured provider constant.
 */
export declare const AUTH_REJECTION_TTL_MS: number;
/**
 * Only HTTP 401 refuses the key itself. A 403 refuses one request — insufficient permissions, a guardrail block, a
 * moderation flag, or a provider cap — so it never vetoes the key. OpenRouter's error page, checked 2026-11-03, gives
 * 401 invalid credentials, 402 insufficient credits, and 403 forbidden.
 */
export declare function isKeyRejection(status: number | undefined): boolean;
/** The last request that degraded TypeSafe, with no upstream body, header, key, or submitted state. */
export interface AuthFailure {
    readonly code: IntegrationErrorCode;
    readonly status?: number;
    readonly message: string;
    readonly at: string;
}
/** Explicit auth breaker state for one backend. */
export type AuthStatus = "missing" | "unusable" | "rejected" | "rejection_expired" | "unverified" | "verified";
/** Persisted per-backend auth record written through `transitionAuthRecord`. */
export interface AuthRecord {
    readonly verifiedAt?: string;
    readonly lastFailure?: AuthFailure;
}
export type AuthEvent = {
    readonly type: "verified";
    readonly at: string;
} | {
    readonly type: "failed";
    readonly failure: AuthFailure;
} | {
    readonly type: "cleared";
};
export interface AuthWriteOptions {
    readonly backend?: BackendSpec;
    readonly path?: string;
}
/** Single-writer pure transition reducer for one backend's persisted auth record. */
export declare function transitionAuthRecord(record: AuthRecord, event: AuthEvent): AuthRecord;
/**
 * The whole answer to "is Jev actually available right now": which key is in effect, whether it has been accepted, and
 * the last failure that degraded it. Consumers must consult this instead of treating their own consent flag as proof
 * that judgments will happen — an enabled extension with no key used to look identical to a working one.
 */
export interface AuthState {
    /** The judgment backend this state describes; each backend has its own key. Holds the value the caller passed. */
    readonly backend: BackendSpec;
    /** Explicit auth breaker state derived from key presence, persisted record, and the rejection window. */
    readonly status: AuthStatus;
    /** Same kinds as KeySituation, plus `local` when a zero-key local backend is ready. */
    readonly kind: "environment" | "stored" | "local" | "missing" | "unusable";
    readonly source?: KeySource;
    /** Where the key would be read from. */
    readonly path: string;
    /** Why a stored key cannot be used, when that is the case. */
    readonly reason?: string;
    /** Short human label for the key source: `TYPESAFE_API_KEY`, `OPENROUTER_API_KEY`, `/typesafe login`, `no key`, `unusable key`. */
    readonly keyName: string;
    /**
     * True when the key in effect was accepted by the backend (a login proves the backend it was asked for; a successful
     * request proves any key). A 401 rejection younger than `AUTH_REJECTION_TTL_MS` clears it; a 403 never does. Each
     * backend keeps its own record in `auth-state.json`.
     */
    readonly verified: boolean;
    readonly verifiedAt?: string;
    /** The last failure, cleared by the next successful request. */
    readonly lastFailure?: AuthFailure;
    /**
     * A key is present and no 401 rejection younger than `AUTH_REJECTION_TTL_MS` stands against it. A 403 never makes it
     * false, because it refuses one request, not the key. False means judgments will fail.
     */
    readonly usable: boolean;
}
/** The auth-state file: one small, owner-only record that outlives the process that wrote it. */
export declare function authStatePath(): string;
/**
 * What the key situation, the last outcome, and the clock add up to for a valid backend; it never throws for one. An
 * invalid backend throws the same `configuration` error as resolveBackend(), so validate a user-supplied endpoint
 * with resolveBackend() first.
 */
export declare function authState(options?: {
    path?: string;
    backend?: BackendSpec;
}): AuthState;
/** Record that the key was accepted: login verification, or any successful request. Clears the last failure. */
export declare function recordAuthVerified(at?: Date, options?: AuthWriteOptions): void;
/** Record the failure that degraded a backend. The verification timestamp is kept so a recovered key stays known. */
export declare function recordAuthFailure(error: TypeSafeIntegrationError, at?: Date, options?: AuthWriteOptions): void;
/** Forget verification and degradation: removes the whole file with no backend, or clears only that backend's entry. */
export declare function clearAuthState(options?: BackendSpec | AuthWriteOptions): void;
export interface AuthReport {
    /**
     * `error` when judgments will fail or the key was rejected, `warning` when the key is unverified or its rejection has
     * expired, otherwise `ok`.
     */
    readonly level: "ok" | "warning" | "error";
    /** One line naming the key source and, when degraded, the reason. Safe to display. */
    readonly text: string;
}
/**
 * One line plus a level, so a status command, a headless log, or a consumer's own status line can call out a degraded
 * state instead of reporting "enabled".
 */
export declare function describeAuth(state?: AuthState): AuthReport;
