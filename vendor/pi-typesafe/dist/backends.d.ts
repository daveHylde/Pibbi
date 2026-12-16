import type { BackendLimits } from "./schema.js";
export type TypeSafeBackend = "typesafe" | "openrouter" | "commandcode" | "liquid" | "subq" | "nace" | "warden-s1";
export interface BackendConfig {
    /** Human name for status lines: "TypeSafe", "OpenRouter", "Command Code", "Liquid AI", "SubQ", "Nace.AI", "Warden-S1". */
    label: string;
    host: string;
    /** True for a loopback local backend that needs no API key and sends nothing off-machine. */
    local?: boolean;
    /** The environment variable that carries this backend's key. Absent means the TypeSafe key resolution applies. */
    keyEnv?: string;
    /** Request path, when the backend does not serve the SDK's own `/v1/systemone`. */
    path?: string;
    /** Request path for the model list, when the backend does not serve the SDK's own `/v1/models`. */
    modelsPath?: string;
    /** Field the model list arrives in, when the backend does not use the SDK's own `models`. */
    modelsField?: string;
    /** Entry field carrying the id callers pass as `model:`, when the SDK's own `name` is only a label. */
    modelsIdField?: string;
    /** Whether the model list checks the key. A public list accepts any key, so it proves nothing. Absent means it does. */
    modelsVerifyKey?: boolean;
    /** What one request may ask, where the backend accepts less than the schema. An absent field keeps the schema's bound. */
    limits?: Readonly<Partial<BackendLimits>>;
}
/** A registry entry: a backend config that can also name a price per model and report what it billed. Caller-supplied endpoints carry neither. */
export interface RegistryBackendConfig extends BackendConfig {
    /** USD per million input tokens, by the model id as it is sent. A model with no entry is priced at DEFAULT_USD_PER_MTOK. */
    prices?: Readonly<Record<string, number>>;
    /** True when a response's `usage.cost` is what the request was billed, in USD; the client records it instead of an estimate. Absent means every request is estimated. */
    reportsCost?: boolean;
}
/** A caller-supplied endpoint that serves the Jev decisions protocol. Passed per call; never added to the registry. */
export interface BackendEndpoint extends BackendConfig {
    /** Required. The environment variable with this endpoint's key. Must not be TYPESAFE_API_KEY. */
    readonly keyEnv: string;
    /** Model sent when the caller names none. Without it, `model` must be passed to createTypeSafe. */
    readonly defaultModel?: string;
}
/** A registry name or a caller-supplied endpoint. */
export type BackendSpec = TypeSafeBackend | BackendEndpoint;
/** A backend resolved and validated: what the client will actually use. */
export interface ResolvedBackend extends RegistryBackendConfig {
    /** Registry name, absent for a caller-supplied endpoint. */
    readonly name?: TypeSafeBackend;
    /** Origin only: scheme, host, and port. */
    readonly host: string;
    readonly local: boolean;
    readonly keyEnv: string;
    /** The model id sent when the caller names none, already in the backend's form. Absent when the endpoint names none. */
    readonly defaultModel?: string;
    /** Always explicit after resolution. */
    readonly modelsVerifyKey: boolean;
    /** Every limit explicit: the backend's own, else the schema's bound. */
    readonly limits: BackendLimits;
}
/** The backend every key and auth function assumes when none is named. */
export declare const DEFAULT_BACKEND: TypeSafeBackend;
/** The environment variable and login store that the default backend reads. */
export declare const TYPESAFE_KEY_ENV = "TYPESAFE_API_KEY";
/** Registry of known judgment backends. Callers pass a `BackendEndpoint` for a host this registry does not name. */
export declare const DECISIONS_BACKENDS: Record<TypeSafeBackend, RegistryBackendConfig>;
/** The registry entry for a backend name; a `configuration` error for a name the registry does not know. */
export declare function backendConfig(name: TypeSafeBackend): RegistryBackendConfig;
/** The environment variable naming the judgment backend a Pi session uses; unset means `typesafe`. */
export declare const BACKEND_ENV = "PI_TYPESAFE_BACKEND";
/** The environment variable overriding the backend's default model; unset sends the backend's own default. */
export declare const MODEL_ENV = "PI_TYPESAFE_MODEL";
/**
 * The backend a Pi session uses, from `PI_TYPESAFE_BACKEND`. An unset or blank variable means the default backend; a
 * name the registry does not know is a `configuration` error naming the valid names, so a typo fails loudly at
 * session start instead of silently sending judgments to a host the operator did not choose.
 */
export declare function backendFromEnvironment(env?: NodeJS.ProcessEnv): TypeSafeBackend;
/**
 * The model the Pi session sends, from `PI_TYPESAFE_MODEL`; `undefined` when unset or blank, so the backend's own
 * default applies. Returned as the caller wrote it: the client maps it to the backend's id form.
 */
export declare function modelFromEnvironment(env?: NodeJS.ProcessEnv): string | undefined;
/**
 * The model id to send for a caller's `model` on this backend. OpenRouter routes a bare Jev id under the `typesafe`
 * author: `jev-latest` becomes its alias form `~typesafe/jev-latest`, and a bare `jev-<major>.<minor>` — with or
 * without TypeSafe direct's optional `.<patch>` segment — becomes `typesafe/jev-<major>.<minor>`. An id that already
 * carries an author (`vendor/model`), a bare id this rule does not know, and every model on a backend without a
 * mapping go through unchanged. Every mapped id contains `/`, so mapping an already-mapped id changes nothing.
 */
export declare function backendModelId(backend: TypeSafeBackend, model: string): string;
/** The model a client sends when the caller names none: the backend's own default, in the form that backend accepts. */
export declare function defaultModelId(backend: TypeSafeBackend): string;
/**
 * The model id a request carries on this backend: the caller's id mapped to the backend's id form, or the backend's
 * own default when the caller names none. The client sends this value and callers print it, so the two cannot disagree.
 */
export declare function sentModelId(backend: TypeSafeBackend, model?: string): string;
/**
 * The registry's price for a model, in USD per million input tokens, or undefined when the backend names none.
 * `model` is the id as sent. A caller-supplied endpoint has no prices.
 */
export declare function backendPrice(backend: ResolvedBackend, model: string): number | undefined;
/**
 * Resolve a registry name or a caller-supplied endpoint into the validated form the client uses. A name resolves to
 * its registry entry unchanged; an endpoint is validated field by field and returned as a fresh object whose `host`
 * is origin-only. Messages never quote a caller value — a host can carry credentials in its user info — except the
 * label, and only after it is validated. Validation runs on every call; nothing is cached.
 */
export declare function resolveBackend(backend?: BackendSpec): ResolvedBackend;
/** The destination host only — scheme, host, and port, e.g. `api.commandcode.ai` — for consent text. */
export declare function backendHost(backend?: BackendSpec): string;
