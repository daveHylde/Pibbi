export type TypeSafeBackend = "typesafe" | "openrouter" | "commandcode" | "liquid";
export interface BackendConfig {
    /** Human name for status lines: "TypeSafe", "OpenRouter", "Command Code", "Liquid AI". */
    label: string;
    host: string;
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
}
/** A registry entry: a backend config that can also name a price per model. Caller-supplied endpoints carry none. */
export interface RegistryBackendConfig extends BackendConfig {
    /** USD per million input tokens, by the model id as it is sent. A model with no entry is priced at DEFAULT_USD_PER_MTOK. */
    prices?: Readonly<Record<string, number>>;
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
    readonly keyEnv: string;
    /** The model id sent when the caller names none, already in the backend's form. Absent when the endpoint names none. */
    readonly defaultModel?: string;
    /** Always explicit after resolution. */
    readonly modelsVerifyKey: boolean;
}
/** The backend every key and auth function assumes when none is named. */
export declare const DEFAULT_BACKEND: TypeSafeBackend;
/** The environment variable and login store that the default backend reads. */
export declare const TYPESAFE_KEY_ENV = "TYPESAFE_API_KEY";
/** Registry of known judgment backends. Callers pass a `BackendEndpoint` for a host this registry does not name. */
export declare const DECISIONS_BACKENDS: Record<TypeSafeBackend, RegistryBackendConfig>;
/** The registry entry for a backend name; a `configuration` error for a name the registry does not know. */
export declare function backendConfig(name: TypeSafeBackend): RegistryBackendConfig;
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
 * The registry's price for a model, in USD per million input tokens, or undefined when the backend names none.
 * `model` is the id as sent. A caller-supplied endpoint has no prices.
 */
export declare function backendPrice(backend: ResolvedBackend, model: string): number | undefined;
/**
 * Whether a backend's key comes from the TypeSafe resolution (`TYPESAFE_API_KEY`, then the login store) or only from
 * its own environment variable. Only the TypeSafe backend has a login store; every other backend is environment-only.
 */
export declare function usesTypesafeKey(backend: BackendConfig): boolean;
/**
 * Resolve a registry name or a caller-supplied endpoint into the validated form the client uses. A name resolves to
 * its registry entry unchanged; an endpoint is validated field by field and returned as a fresh object whose `host`
 * is origin-only. Messages never quote a caller value — a host can carry credentials in its user info — except the
 * label, and only after it is validated. Validation runs on every call; nothing is cached.
 */
export declare function resolveBackend(backend?: BackendSpec): ResolvedBackend;
/** The destination host only — scheme, host, and port, e.g. `api.commandcode.ai` — for consent text. */
export declare function backendHost(backend?: BackendSpec): string;
