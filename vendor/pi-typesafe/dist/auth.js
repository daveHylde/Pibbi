import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_BACKEND, resolveBackend } from "./backends.js";
import { credentialId, credentialsPath, keySituation, keySourceLabel, piTypesafeDir } from "./credentials.js";
import { TypeSafeIntegrationError } from "./errors.js";
import { MOCK_WEIGHTS_ENV, getWardenS1Status } from "./local-model.js";
import { defaultWardenS1StateDir, hasLiveDaemonMetadata } from "./warden-s1-daemon.js";
const AUTH_VERSION = 1;
const CODES = new Set([
    "configuration", "validation", "budget", "aborted", "timeout", "http", "connection", "response",
]);
function assertNever(value) {
    throw new Error(`Unexpected auth state: ${String(value)}`);
}
/**
 * How long a stored 401 vetoes the key. The next request proves the key again once the window passes, so one refusal
 * cannot disable judgments for good. Fifteen minutes is a policy choice, not a measured provider constant.
 */
export const AUTH_REJECTION_TTL_MS = 15 * 60 * 1000;
/**
 * Only HTTP 401 refuses the key itself. A 403 refuses one request — insufficient permissions, a guardrail block, a
 * moderation flag, or a provider cap — so it never vetoes the key. OpenRouter's error page, checked 2026-11-03, gives
 * 401 invalid credentials, 402 insufficient credits, and 403 forbidden.
 */
export function isKeyRejection(status) {
    return status === 401;
}
/** Single-writer pure transition reducer for one backend's persisted auth record. */
export function transitionAuthRecord(record, event) {
    switch (event.type) {
        case "verified":
            return { verifiedAt: event.at };
        case "failed":
            return {
                ...(record.verifiedAt === undefined ? {} : { verifiedAt: record.verifiedAt }),
                lastFailure: event.failure,
            };
        case "cleared":
            return {};
        default:
            return assertNever(event);
    }
}
/** `fresh` still vetoes the key, `expired` is only a record of what was refused when: no schema change, no manual reset. */
function rejectionOf(failure, nowMs) {
    if (failure === undefined || failure.code !== "http" || !isKeyRejection(failure.status))
        return "none";
    const at = Date.parse(failure.at);
    // A timestamp this code cannot read cannot prove the rejection is current, so it counts as spent.
    if (!Number.isFinite(at))
        return "expired";
    return nowMs - at < AUTH_REJECTION_TTL_MS ? "fresh" : "expired";
}
function evaluateAuth(situation, record, nowMs) {
    const rejection = rejectionOf(record.lastFailure, nowMs);
    const status = situation.kind === "missing" ? "missing"
        : situation.kind === "unusable" ? "unusable"
            : rejection === "fresh" ? "rejected"
                : rejection === "expired" ? "rejection_expired"
                    : record.verifiedAt === undefined ? "unverified"
                        : "verified";
    const usable = status !== "missing" && status !== "unusable" && status !== "rejected";
    // Keeps `verified` aligned with `verifiedAt` whenever no fresh 401 stands against it (including expired 401s).
    const verified = record.verifiedAt !== undefined && rejection !== "fresh";
    return { status, usable, verified };
}
/** The auth-state file: one small, owner-only record that outlives the process that wrote it. */
export function authStatePath() {
    return join(piTypesafeDir(), "auth-state.json");
}
function parseRecord(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return {};
    const obj = raw;
    const verifiedAt = typeof obj.verifiedAt === "string" && obj.verifiedAt.length <= 40 ? obj.verifiedAt : undefined;
    const failure = obj.lastFailure && typeof obj.lastFailure === "object" && !Array.isArray(obj.lastFailure)
        ? obj.lastFailure
        : undefined;
    const code = typeof failure?.code === "string" && CODES.has(failure.code) ? failure.code : undefined;
    const message = typeof failure?.message === "string" ? failure.message.slice(0, 300) : undefined;
    const at = typeof failure?.at === "string" && failure.at.length <= 40 ? failure.at : undefined;
    const status = typeof failure?.status === "number" && Number.isSafeInteger(failure.status) ? failure.status : undefined;
    const lastFailure = code && message && at
        ? { code, message, at, ...(status === undefined ? {} : { status }) }
        : undefined;
    return { ...(verifiedAt === undefined ? {} : { verifiedAt }), ...(lastFailure === undefined ? {} : { lastFailure }) };
}
function isNonEmptyRecord(record) {
    return record.verifiedAt !== undefined || record.lastFailure !== undefined;
}
function readStateMap(path) {
    const map = Object.create(null);
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            return map;
        const raw = parsed;
        if (raw.backends && typeof raw.backends === "object" && !Array.isArray(raw.backends)) {
            for (const [id, entry] of Object.entries(raw.backends)) {
                const record = parseRecord(entry);
                if (isNonEmptyRecord(record))
                    map[id] = record;
            }
        }
        // Pre-per-backend files hold top-level verifiedAt/lastFailure; heal them into DEFAULT_BACKEND on read.
        if (!(DEFAULT_BACKEND in map)) {
            const legacy = parseRecord(raw);
            if (isNonEmptyRecord(legacy))
                map[DEFAULT_BACKEND] = legacy;
        }
        return map;
    }
    catch {
        return map;
    }
}
/** Owner-only, atomic, and best-effort: an unwritable auth record never changes how a request behaves. */
function writeStateMap(path, backends) {
    const temporary = `${path}.${process.pid}.tmp`;
    try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, `${JSON.stringify({ version: AUTH_VERSION, backends: { ...backends } }, null, 2)}\n`, { mode: 0o600, flag: "w" });
        chmodSync(temporary, 0o600);
        renameSync(temporary, path);
    }
    catch {
        try {
            rmSync(temporary, { force: true });
        }
        catch { /* best-effort cleanup only */ }
    }
}
function isBackendEndpoint(value) {
    return "host" in value || "label" in value || "keyEnv" in value;
}
/**
 * What the key situation, the last outcome, and the clock add up to for a valid backend; it never throws for one. An
 * invalid backend throws the same `configuration` error as resolveBackend(), so validate a user-supplied endpoint
 * with resolveBackend() first.
 */
export function authState(options = {}) {
    const path = options.path ?? authStatePath();
    const backend = options.backend ?? DEFAULT_BACKEND;
    const config = resolveBackend(backend);
    if (config.local) {
        const stored = readStateMap(path)[credentialId(backend)] ?? {};
        const mockWeights = process.env[MOCK_WEIGHTS_ENV] === "1";
        const liveDaemon = hasLiveDaemonMetadata();
        const modelStatus = mockWeights || liveDaemon ? undefined : getWardenS1Status();
        const ready = mockWeights || liveDaemon || Boolean(modelStatus?.ready);
        const status = ready ? "verified" : "missing";
        const keyName = mockWeights ? "local daemon (mock weights)" : ready ? "local daemon (no key)" : "no local model";
        const reason = !ready ? modelStatus?.diagnostic : undefined;
        return {
            backend,
            status,
            kind: ready ? "local" : "missing",
            path: modelStatus?.modelDir ?? defaultWardenS1StateDir(),
            ...(reason === undefined ? {} : { reason }),
            keyName,
            verified: ready,
            ...(stored.verifiedAt === undefined ? {} : { verifiedAt: stored.verifiedAt }),
            ...(stored.lastFailure === undefined ? {} : { lastFailure: stored.lastFailure }),
            usable: ready,
        };
    }
    const situation = keySituation(backend);
    const stored = readStateMap(path)[credentialId(backend)] ?? {};
    const source = situation.kind === "environment" ? "environment" : situation.kind === "stored" ? "stored" : undefined;
    const { status, usable, verified } = evaluateAuth(situation, stored, Date.now());
    return {
        backend,
        status,
        kind: situation.kind,
        ...(source === undefined ? {} : { source }),
        path: situation.kind === "unusable" ? situation.path : credentialsPath(),
        ...(situation.kind === "unusable" ? { reason: situation.reason } : {}),
        keyName: keySourceLabel(situation),
        verified,
        ...(stored.verifiedAt === undefined ? {} : { verifiedAt: stored.verifiedAt }),
        ...(stored.lastFailure === undefined ? {} : { lastFailure: stored.lastFailure }),
        usable,
    };
}
/** Record that the key was accepted: login verification, or any successful request. Clears the last failure. */
export function recordAuthVerified(at = new Date(), options = {}) {
    const path = options.path ?? authStatePath();
    const id = credentialId(options.backend);
    const map = readStateMap(path);
    map[id] = transitionAuthRecord(map[id] ?? {}, { type: "verified", at: at.toISOString() });
    writeStateMap(path, map);
}
/** Record the failure that degraded a backend. The verification timestamp is kept so a recovered key stays known. */
export function recordAuthFailure(error, at = new Date(), options = {}) {
    const path = options.path ?? authStatePath();
    const id = credentialId(options.backend);
    const map = readStateMap(path);
    const failure = {
        code: error.code,
        message: error.message,
        at: at.toISOString(),
        ...(error.status === undefined ? {} : { status: error.status }),
    };
    map[id] = transitionAuthRecord(map[id] ?? {}, { type: "failed", failure });
    writeStateMap(path, map);
}
/** Forget verification and degradation: removes the whole file with no backend, or clears only that backend's entry. */
export function clearAuthState(options) {
    let backend;
    let path = authStatePath();
    if (typeof options === "string") {
        backend = options;
    }
    else if (options !== undefined) {
        if (isBackendEndpoint(options)) {
            backend = options;
        }
        else {
            backend = options.backend;
            if (options.path !== undefined)
                path = options.path;
        }
    }
    if (backend === undefined) {
        try {
            rmSync(path, { force: true });
        }
        catch { /* nothing to clear */ }
        return;
    }
    const id = credentialId(backend);
    const map = readStateMap(path);
    if (!(id in map))
        return;
    const next = transitionAuthRecord(map[id] ?? {}, { type: "cleared" });
    if (!isNonEmptyRecord(next))
        delete map[id];
    else
        map[id] = next;
    if (Object.keys(map).length === 0) {
        try {
            rmSync(path, { force: true });
        }
        catch { /* nothing to clear */ }
    }
    else {
        writeStateMap(path, map);
    }
}
/**
 * One line plus a level, so a status command, a headless log, or a consumer's own status line can call out a degraded
 * state instead of reporting "enabled".
 */
export function describeAuth(state = authState()) {
    const config = resolveBackend(state.backend);
    const since = state.lastFailure ? ` Last failure: ${state.lastFailure.message}${state.lastFailure.at ? ` (${state.lastFailure.at})` : ""}` : "";
    if (config.local) {
        if (state.status === "missing") {
            const detail = state.reason ? ` (${state.reason})` : "";
            return { level: "error", text: `${config.label}: not ready${detail} — run /typesafe model download to install local weights.${since}` };
        }
        return { level: "ok", text: `${config.label}: ${state.keyName} (ready).${since}` };
    }
    const label = `${config.label} key`;
    switch (state.status) {
        case "missing": {
            const how = `a key is configured (/typesafe login${config.name && config.name !== DEFAULT_BACKEND ? ` ${config.name}` : ""} or ${config.keyEnv})`;
            return { level: "error", text: `${label}: missing — every Jev judgment will fail until ${how}.${since}` };
        }
        case "unusable":
            return { level: "error", text: `${label}: unusable (${state.reason ?? "unknown reason"}) — judgments will fail until the key is fixed.${since}` };
        case "rejected":
            return { level: "error", text: `${label}: ${state.keyName} was rejected.${since}` };
        case "rejection_expired": {
            const at = state.lastFailure?.at;
            return { level: "warning", text: `${label}: ${state.keyName} was rejected${at === undefined ? "" : ` at ${at}`}; that rejection expired, so the next request proves the key.` };
        }
        case "unverified":
            return { level: "warning", text: `${label}: ${state.keyName} (not verified yet — the first request proves it).${since}` };
        case "verified":
            return { level: "ok", text: `${label}: ${state.keyName} (verified${state.verifiedAt ? ` ${state.verifiedAt}` : ""}).${since}` };
        default:
            return assertNever(state.status);
    }
}
