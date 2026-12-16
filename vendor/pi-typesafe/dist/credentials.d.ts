import type { BackendSpec } from "./backends.js";
export type KeySource = "environment" | "stored";
/**
 * The complete answer to "which key is in effect" for a valid backend: it never throws. An invalid backend — an
 * unknown name or an endpoint object that fails validation — throws the same `configuration` error as resolveBackend.
 */
export type KeySituation = 
/** `keyEnv` names the variable that was read; absent means `TYPESAFE_API_KEY`. */
{
    readonly kind: "environment";
    readonly key: string;
    readonly keyEnv?: string;
} | {
    readonly kind: "stored";
    readonly key: string;
    readonly path: string;
} | {
    readonly kind: "missing";
} | {
    readonly kind: "unusable";
    readonly path: string;
    readonly reason: string;
};
/** Mirrors Pi's agent directory rule; every pi-typesafe file lives in this one directory. */
export declare function piTypesafeDir(): string;
/** Where the key lives, next to Pi's own auth.json. */
export declare function credentialsPath(): string;
/** Accepts the key only when it is a plausible token; never logs or echoes the value. */
export declare function normalizeApiKey(value: unknown): string;
/** Where a stored key belongs: the registry name, or an endpoint's `keyEnv`. Environment variables still win. */
export declare function credentialId(backend?: BackendSpec): string;
/**
 * The stored key for one backend, or `undefined` when the file is missing, unreadable, or holds no usable value. Throws
 * `configuration` when the file is readable by other users; keySituation() reports that case as `unusable` instead.
 */
export declare function readStoredApiKey(backend?: BackendSpec): string | undefined;
/**
 * What the environment, the login store, and file permissions add up to right now for one judgment backend. A valid
 * backend never throws: the "unusable" kind carries the user-facing reason (a stored key that other local users can
 * read). An invalid backend — an unknown name or an endpoint object that fails validation — throws the same
 * `configuration` error as resolveBackend(), so validate a user-supplied endpoint with resolveBackend() first.
 * One rule for every backend: its own environment variable, then the key stored for it, then missing.
 */
export declare function keySituation(backend?: BackendSpec): KeySituation;
/** Short phrase naming the source; full sentences stay with the caller. */
export declare function keySourceLabel(situation: KeySituation): string;
/**
 * The pre-0.4.0 key interface, frozen for existing callers: environment first so CI and scripts stay explicit, the
 * stored key as the interactive default, `undefined` when no key is configured, and a `configuration` error when a
 * store must not be read. New code should call keySituation() instead: same precedence, never throws for a valid
 * backend (an invalid one throws resolveBackend's `configuration` error), and the "must not be read" case arrives as
 * `unusable` with the reason.
 */
export declare function resolveApiKey(backend?: BackendSpec): {
    key: string;
    source: KeySource;
} | undefined;
export declare function storeApiKey(value: unknown, backend?: BackendSpec): string;
/** Remove one backend's stored key, or with no argument every stored key. Returns true when a key was removed. */
export declare function clearStoredApiKey(backend?: BackendSpec): boolean;
