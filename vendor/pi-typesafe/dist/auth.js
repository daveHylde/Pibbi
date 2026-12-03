import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_BACKEND, TYPESAFE_KEY_ENV, resolveBackend, usesTypesafeKey } from "./backends.js";
import { credentialsPath, keySituation, keySourceLabel, piTypesafeDir } from "./credentials.js";
import { TypeSafeIntegrationError } from "./errors.js";
const AUTH_VERSION = 1;
const CODES = new Set([
    "configuration", "validation", "budget", "aborted", "timeout", "http", "connection", "response",
]);
/** Statuses that mean the key itself was refused, not that the service was busy. */
const REJECTED_STATUSES = new Set([401, 403]);
/** The auth-state file: one small, owner-only record that outlives the process that wrote it. */
export function authStatePath() {
    return join(piTypesafeDir(), "auth-state.json");
}
function readState(path) {
    try {
        const parsed = JSON.parse(readFileSync(path, "utf8"));
        if (!parsed || typeof parsed !== "object")
            return {};
        const raw = parsed;
        const verifiedAt = typeof raw.verifiedAt === "string" && raw.verifiedAt.length <= 40 ? raw.verifiedAt : undefined;
        const failure = raw.lastFailure && typeof raw.lastFailure === "object" ? raw.lastFailure : undefined;
        const code = typeof failure?.code === "string" && CODES.has(failure.code) ? failure.code : undefined;
        const message = typeof failure?.message === "string" ? failure.message.slice(0, 300) : undefined;
        const at = typeof failure?.at === "string" && failure.at.length <= 40 ? failure.at : undefined;
        const status = typeof failure?.status === "number" && Number.isSafeInteger(failure.status) ? failure.status : undefined;
        const lastFailure = code && message && at
            ? { code, message, at, ...(status === undefined ? {} : { status }) }
            : undefined;
        return { ...(verifiedAt === undefined ? {} : { verifiedAt }), ...(lastFailure === undefined ? {} : { lastFailure }) };
    }
    catch {
        return {};
    }
}
/** Owner-only, atomic, and best-effort: an unwritable auth record never changes how a request behaves. */
function writeState(path, state) {
    const temporary = `${path}.${process.pid}.tmp`;
    try {
        mkdirSync(piTypesafeDir(), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, `${JSON.stringify({ version: AUTH_VERSION, ...state }, null, 2)}\n`, { mode: 0o600, flag: "w" });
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
/**
 * What the key situation, the last outcome, and the clock add up to for a valid backend; it never throws for one. An
 * invalid backend throws the same `configuration` error as resolveBackend(), so validate a user-supplied endpoint
 * with resolveBackend() first.
 */
export function authState(options = {}) {
    const path = options.path ?? authStatePath();
    const backend = options.backend ?? DEFAULT_BACKEND;
    const situation = keySituation(backend);
    const stored = readState(path);
    const source = situation.kind === "environment" ? "environment" : situation.kind === "stored" ? "stored" : undefined;
    const rejected = stored.lastFailure?.code === "http" && stored.lastFailure.status !== undefined && REJECTED_STATUSES.has(stored.lastFailure.status);
    const usable = source !== undefined && !rejected;
    return {
        backend,
        kind: situation.kind,
        ...(source === undefined ? {} : { source }),
        path: situation.kind === "unusable" ? situation.path : credentialsPath(),
        ...(situation.kind === "unusable" ? { reason: situation.reason } : {}),
        keyName: keySourceLabel(situation),
        verified: stored.verifiedAt !== undefined && !rejected,
        ...(stored.verifiedAt === undefined ? {} : { verifiedAt: stored.verifiedAt }),
        ...(stored.lastFailure === undefined ? {} : { lastFailure: stored.lastFailure }),
        usable,
    };
}
/** Record that the key was accepted: login verification, or any successful request. Clears the last failure. */
export function recordAuthVerified(at = new Date()) {
    writeState(authStatePath(), { verifiedAt: at.toISOString() });
}
/** Record the failure that degraded TypeSafe. The verification timestamp is kept so a recovered key stays known. */
export function recordAuthFailure(error, at = new Date()) {
    const current = readState(authStatePath());
    const failure = {
        code: error.code,
        message: error.message,
        at: at.toISOString(),
        ...(error.status === undefined ? {} : { status: error.status }),
    };
    writeState(authStatePath(), { ...(current.verifiedAt === undefined ? {} : { verifiedAt: current.verifiedAt }), lastFailure: failure });
}
/** Forget verification and degradation: used when the key itself changes (login or logout). */
export function clearAuthState() {
    try {
        rmSync(authStatePath(), { force: true });
    }
    catch { /* nothing to clear */ }
}
/**
 * One line plus a level, so a status command, a headless log, or a consumer's own status line can call out a degraded
 * state instead of reporting "enabled".
 */
export function describeAuth(state = authState()) {
    const config = resolveBackend(state.backend);
    const label = `${config.label} key`;
    const since = state.lastFailure ? ` Last failure: ${state.lastFailure.message}${state.lastFailure.at ? ` (${state.lastFailure.at})` : ""}` : "";
    if (state.kind === "missing") {
        const how = usesTypesafeKey(config) ? `a key is configured (/typesafe login or ${TYPESAFE_KEY_ENV})` : `${config.keyEnv} is set in the environment`;
        return { level: "error", text: `${label}: missing — every Jev judgment is skipped until ${how}.${since}` };
    }
    if (state.kind === "unusable") {
        return { level: "error", text: `${label}: unusable (${state.reason ?? "unknown reason"}) — judgments are skipped until the key is fixed.${since}` };
    }
    const rejected = state.lastFailure?.code === "http" && state.lastFailure.status !== undefined && REJECTED_STATUSES.has(state.lastFailure.status);
    if (rejected) {
        return { level: "error", text: `${label}: ${state.keyName} was rejected.${since}` };
    }
    if (!state.verified) {
        return { level: "warning", text: `${label}: ${state.keyName} (not verified yet — the first request proves it).${since}` };
    }
    return { level: "ok", text: `${label}: ${state.keyName} (verified${state.verifiedAt ? ` ${state.verifiedAt}` : ""}).${since}` };
}
