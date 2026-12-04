import type { BackendSpec } from "./backends.js";
import type { KeySource } from "./credentials.js";
import { TypeSafeIntegrationError } from "./errors.js";
import type { IntegrationErrorCode } from "./errors.js";
/** The last request that degraded TypeSafe, with no upstream body, header, key, or submitted state. */
export interface AuthFailure {
    readonly code: IntegrationErrorCode;
    readonly status?: number;
    readonly message: string;
    readonly at: string;
}
/**
 * The whole answer to "is Jev actually available right now": which key is in effect, whether it has been accepted, and
 * the last failure that degraded it. Consumers must consult this instead of treating their own consent flag as proof
 * that judgments will happen — an enabled extension with no key used to look identical to a working one.
 */
export interface AuthState {
    /** The judgment backend this state describes; each backend has its own key. Holds the value the caller passed. */
    readonly backend: BackendSpec;
    /** Same kinds as KeySituation: where the key in effect comes from. */
    readonly kind: "environment" | "stored" | "missing" | "unusable";
    readonly source?: KeySource;
    /** Where the key would be read from. */
    readonly path: string;
    /** Why a stored key cannot be used, when that is the case. */
    readonly reason?: string;
    /** Short human label for the key source: `TYPESAFE_API_KEY`, `OPENROUTER_API_KEY`, `/typesafe login`, `no key`, `unusable key`. */
    readonly keyName: string;
    /**
     * True when the key in effect was accepted by the backend (login verifies a TypeSafe key; a successful request proves
     * any key). The record is shared across backends: switching backends keeps the last outcome until the next request.
     */
    readonly verified: boolean;
    readonly verifiedAt?: string;
    /** The last failure, cleared by the next successful request. */
    readonly lastFailure?: AuthFailure;
    /** A key is present and the last authentication outcome was not a rejection. False means judgments are skipped. */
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
export declare function recordAuthVerified(at?: Date): void;
/** Record the failure that degraded TypeSafe. The verification timestamp is kept so a recovered key stays known. */
export declare function recordAuthFailure(error: TypeSafeIntegrationError, at?: Date): void;
/** Forget verification and degradation: used when the key itself changes (login or logout). */
export declare function clearAuthState(): void;
export interface AuthReport {
    /** `error` when judgments are skipped or were rejected, `warning` when the key is unverified, otherwise `ok`. */
    readonly level: "ok" | "warning" | "error";
    /** One line naming the key source and, when degraded, the reason. Safe to display. */
    readonly text: string;
}
/**
 * One line plus a level, so a status command, a headless log, or a consumer's own status line can call out a degraded
 * state instead of reporting "enabled".
 */
export declare function describeAuth(state?: AuthState): AuthReport;
