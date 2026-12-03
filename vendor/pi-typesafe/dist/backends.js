import { TypeSafeIntegrationError } from "./errors.js";
/** The backend every key and auth function assumes when none is named. */
export const DEFAULT_BACKEND = "typesafe";
/** The environment variable and login store that the default backend reads. */
export const TYPESAFE_KEY_ENV = "TYPESAFE_API_KEY";
/** Registry of known judgment backends. Callers pass a `BackendEndpoint` for a host this registry does not name. */
export const DECISIONS_BACKENDS = {
    typesafe: { label: "TypeSafe", host: "https://api.typesafe.ai", keyEnv: TYPESAFE_KEY_ENV },
    openrouter: {
        label: "OpenRouter",
        host: "https://openrouter.ai",
        keyEnv: "OPENROUTER_API_KEY",
        path: "/api/alpha/decisions",
        modelsPath: "/api/v1/models",
        modelsField: "data",
        modelsIdField: "id",
        modelsVerifyKey: false,
    },
    commandcode: {
        label: "Command Code",
        host: "https://api.commandcode.ai",
        keyEnv: "COMMANDCODE_API_KEY",
        path: "/provider/v1/systemone",
        modelsPath: "/provider/v1/models",
        modelsField: "data",
        modelsIdField: "id",
        modelsVerifyKey: false,
    },
    liquid: {
        label: "Liquid AI",
        host: "https://api.liquid.ai",
        keyEnv: "LIQUID_API_KEY",
        path: "/decisions/v1/systemone",
        modelsPath: "/decisions/v1/models",
        modelsVerifyKey: true,
        prices: { d1: 0.04, "d1:free": 0 },
    },
};
/** The registry entry for a backend name; a `configuration` error for a name the registry does not know. */
export function backendConfig(name) {
    const backend = DECISIONS_BACKENDS[name];
    if (!backend)
        throw new TypeSafeIntegrationError("configuration", `Unknown judgment backend "${name}". Valid backends: ${Object.keys(DECISIONS_BACKENDS).join(", ")}.`);
    return backend;
}
/** Each backend's default model id as the caller writes it, before mapping: OpenRouter pins a version, TypeSafe follows latest. */
const DEFAULT_MODEL = {
    typesafe: "jev-latest",
    openrouter: "typesafe/jev-1.13",
    commandcode: "typesafe/jev",
    liquid: "d1:free",
};
/**
 * The model id to send for a caller's `model` on this backend. OpenRouter routes a bare Jev id under the `typesafe`
 * author: `jev-latest` becomes its alias form `~typesafe/jev-latest`, and a bare `jev-<major>.<minor>` — with or
 * without TypeSafe direct's optional `.<patch>` segment — becomes `typesafe/jev-<major>.<minor>`. An id that already
 * carries an author (`vendor/model`), a bare id this rule does not know, and every model on a backend without a
 * mapping go through unchanged. Every mapped id contains `/`, so mapping an already-mapped id changes nothing.
 */
export function backendModelId(backend, model) {
    if (model.includes("/"))
        return model;
    if (backend !== "openrouter")
        return model;
    if (model === "jev-latest")
        return "~typesafe/jev-latest";
    const version = /^jev-(\d+)\.(\d+)(?:\.\d+)?$/.exec(model);
    return version === null ? model : `typesafe/jev-${version[1]}.${version[2]}`;
}
/** The model a client sends when the caller names none: the backend's own default, in the form that backend accepts. */
export function defaultModelId(backend) {
    return backendModelId(backend, DEFAULT_MODEL[backend]);
}
/**
 * The registry's price for a model, in USD per million input tokens, or undefined when the backend names none.
 * `model` is the id as sent. A caller-supplied endpoint has no prices.
 */
export function backendPrice(backend, model) {
    const prices = backend.prices;
    return prices !== undefined && Object.hasOwn(prices, model) ? prices[model] : undefined;
}
/**
 * Whether a backend's key comes from the TypeSafe resolution (`TYPESAFE_API_KEY`, then the login store) or only from
 * its own environment variable. Only the TypeSafe backend has a login store; every other backend is environment-only.
 */
export function usesTypesafeKey(backend) {
    return (backend.keyEnv ?? TYPESAFE_KEY_ENV) === TYPESAFE_KEY_ENV;
}
const KEY_ENV_MESSAGE = "Backend keyEnv must name an environment variable: letters, digits, and underscores, not starting with a digit.";
const HOST_MESSAGE = "Backend host must be an absolute https: URL with no user info, path, query, or fragment (http: is allowed only for localhost, 127.0.0.0/8, and [::1]).";
function refuse(message) {
    throw new TypeSafeIntegrationError("configuration", message);
}
/** `https://gw.example.com?` and `https://gw.example.com#` parse clean, so the raw string itself must carry neither. */
function hasRawQueryOrFragment(value) {
    return value.includes("?") || value.includes("#");
}
/**
 * Resolve a registry name or a caller-supplied endpoint into the validated form the client uses. A name resolves to
 * its registry entry unchanged; an endpoint is validated field by field and returned as a fresh object whose `host`
 * is origin-only. Messages never quote a caller value — a host can carry credentials in its user info — except the
 * label, and only after it is validated. Validation runs on every call; nothing is cached.
 */
export function resolveBackend(backend) {
    const spec = backend === undefined ? DEFAULT_BACKEND : backend;
    if (typeof spec === "string") {
        const entry = backendConfig(spec);
        return {
            ...entry,
            name: spec,
            host: entry.host,
            keyEnv: entry.keyEnv ?? TYPESAFE_KEY_ENV,
            defaultModel: defaultModelId(spec),
            modelsVerifyKey: entry.modelsVerifyKey !== false,
        };
    }
    if (spec === null || typeof spec !== "object") {
        refuse("backend must be a registry name or a backend object.");
    }
    const label = typeof spec.label === "string" ? spec.label.trim() : "";
    if (!label || label.length > 60)
        refuse("Backend label must be a nonempty string of at most 60 characters.");
    let host;
    if (typeof spec.host !== "string" || hasRawQueryOrFragment(spec.host))
        refuse(HOST_MESSAGE);
    try {
        host = new URL(spec.host);
    }
    catch {
        refuse(HOST_MESSAGE);
    }
    const loopback = host.hostname === "localhost" || host.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host.hostname);
    if (host.protocol !== "https:" && !(host.protocol === "http:" && loopback))
        refuse(HOST_MESSAGE);
    if (host.username !== "" || host.password !== "" || host.pathname !== "/" || host.search !== "" || host.hash !== "")
        refuse(HOST_MESSAGE);
    for (const [field, message] of [["path", 'Backend path must be a string that starts with "/".'], ["modelsPath", 'Backend modelsPath must be a string that starts with "/".']]) {
        const value = spec[field];
        if (value !== undefined && (typeof value !== "string" || !value.startsWith("/") || hasRawQueryOrFragment(value)))
            refuse(message);
    }
    if (spec.modelsField !== undefined && (typeof spec.modelsField !== "string" || !spec.modelsField))
        refuse("Backend modelsField must be a nonempty string.");
    if (spec.modelsIdField !== undefined && (typeof spec.modelsIdField !== "string" || !spec.modelsIdField))
        refuse("Backend modelsIdField must be a nonempty string.");
    if (spec.modelsVerifyKey !== undefined && typeof spec.modelsVerifyKey !== "boolean")
        refuse("Backend modelsVerifyKey must be a boolean.");
    if (typeof spec.keyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(spec.keyEnv))
        refuse(KEY_ENV_MESSAGE);
    if (spec.keyEnv.toUpperCase() === TYPESAFE_KEY_ENV) {
        refuse("Backend keyEnv must not be TYPESAFE_API_KEY: the TypeSafe key is only sent to the typesafe backend. Give this endpoint its own variable.");
    }
    if (spec.defaultModel !== undefined && (typeof spec.defaultModel !== "string" || !spec.defaultModel.trim() || spec.defaultModel.length > 100)) {
        refuse("Backend defaultModel must be a nonempty string of at most 100 characters.");
    }
    return {
        label,
        host: host.origin,
        keyEnv: spec.keyEnv,
        modelsVerifyKey: spec.modelsVerifyKey === true,
        ...(spec.path === undefined ? {} : { path: spec.path }),
        ...(spec.modelsPath === undefined ? {} : { modelsPath: spec.modelsPath }),
        ...(spec.modelsField === undefined ? {} : { modelsField: spec.modelsField }),
        ...(spec.modelsIdField === undefined ? {} : { modelsIdField: spec.modelsIdField }),
        ...(spec.defaultModel === undefined ? {} : { defaultModel: spec.defaultModel }),
    };
}
/** The destination host only — scheme, host, and port, e.g. `api.commandcode.ai` — for consent text. */
export function backendHost(backend) {
    return new URL(resolveBackend(backend).host).host;
}
