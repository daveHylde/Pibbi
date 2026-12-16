import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { piTypesafeDir } from "./credentials.js";
/**
 * TypeSafe bills input tokens only; output is free. The default mirrors the $42-per-billion-input-token rate the README
 * quotes, so a spend cap means something before anyone configures a price. Override it when the rate changes.
 */
export const DEFAULT_USD_PER_MTOK = 0.042;
/** Ledger days kept on disk; older entries are dropped on the next write. */
const KEEP_DAYS = 31;
const USAGE_VERSION = 1;
export function localDay(now = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
/** The stored ledger. Alongside the key store so one directory holds every pi-typesafe file. */
export function usagePath() {
    return join(piTypesafeDir(), "usage.json");
}
/** Input-token cost, rounded to a micro-dollar so the number stays readable. */
export function estimateUsd(inputTokens, usdPerMTok) {
    return Math.round((inputTokens * usdPerMTok) / 1e6 * 1e6) / 1e6;
}
export function emptyTotals() {
    return { requestsStarted: 0, requestsSucceeded: 0, requestsFailed: 0, inputTokens: 0, outputTokens: 0 };
}
function count(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function totalsOf(value) {
    const raw = (value ?? {});
    return {
        requestsStarted: count(raw.requestsStarted),
        requestsSucceeded: count(raw.requestsSucceeded),
        requestsFailed: count(raw.requestsFailed),
        inputTokens: count(raw.inputTokens),
        outputTokens: count(raw.outputTokens),
    };
}
function dayOf(value) {
    const raw = (value ?? {});
    const costUsd = raw.costUsd;
    const costedInputTokens = raw.costedInputTokens;
    const costed = typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd >= 0
        && typeof costedInputTokens === "number" && Number.isSafeInteger(costedInputTokens) && costedInputTokens >= 0;
    return costed ? { ...totalsOf(value), costUsd, costedInputTokens } : totalsOf(value);
}
/** Longest an update waits for the ledger lock. A request that cannot get it keeps its delta and adds it with the next update. */
export const LOCK_WAIT_MS = 200;
/** A lock this old belongs to a process that died while holding it; the next update takes it over. */
export const LOCK_STALE_MS = 5_000;
const LOCK_RETRY_MS = 2;
/**
 * The days stored in the file: `{}` for a missing or corrupt file, `undefined` when the file exists but cannot be read,
 * so the caller never replaces a ledger it could not see.
 */
function readDays(path) {
    let text;
    try {
        text = readFileSync(path, "utf8");
    }
    catch (error) {
        return error.code === "ENOENT" ? {} : undefined;
    }
    try {
        const parsed = JSON.parse(text);
        const days = parsed && typeof parsed === "object" ? parsed.days : undefined;
        if (!days || typeof days !== "object" || Array.isArray(days))
            return {};
        const result = {};
        for (const [day, totals] of Object.entries(days)) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(day))
                result[day] = dayOf(totals);
        }
        return result;
    }
    catch {
        // A corrupt ledger restarts the count; it never blocks a request.
        return {};
    }
}
function keepRecent(days, today) {
    const names = Object.keys(days).sort();
    const result = {};
    for (const name of names.slice(-KEEP_DAYS))
        result[name] = days[name];
    result[today] = days[today] ?? emptyTotals();
    return result;
}
/** `base` plus `delta`. Cost fields appear once either side has them, so a day from an older file stays as it was until a cost is recorded. */
function addDay(base, delta) {
    return {
        requestsStarted: base.requestsStarted + delta.requestsStarted,
        requestsSucceeded: base.requestsSucceeded + delta.requestsSucceeded,
        requestsFailed: base.requestsFailed + delta.requestsFailed,
        inputTokens: base.inputTokens + delta.inputTokens,
        outputTokens: base.outputTokens + delta.outputTokens,
        ...(delta.costUsd === undefined && base.costUsd === undefined ? {} : {
            costUsd: Math.round(((base.costUsd ?? 0) + (delta.costUsd ?? 0)) * 1e12) / 1e12,
            costedInputTokens: (base.costedInputTokens ?? 0) + (delta.costedInputTokens ?? 0),
        }),
    };
}
/** Owner-only and atomic. Returns false when the file could not be written: a ledger this process cannot write never fails a request. */
function writeDays(path, days) {
    const file = { version: USAGE_VERSION, days };
    const temporary = `${path}.${process.pid}.tmp`;
    try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: "w" });
        chmodSync(temporary, 0o600);
        renameSync(temporary, path);
        return true;
    }
    catch {
        try {
            rmSync(temporary, { force: true });
        }
        catch { /* best-effort cleanup only */ }
        return false;
    }
}
function pause(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
/** Single-writer transition helper for the in-process usage delta buffer. */
export function transitionDeltaBuffer(state, event) {
    switch (event.type) {
        case "record": {
            const base = state.status === "buffered" ? state.pending : {};
            const existing = base[event.day] ?? emptyTotals();
            return {
                status: "buffered",
                pending: { ...base, [event.day]: addDay(existing, event.delta) },
            };
        }
        case "flushed":
            return { status: "synced" };
    }
}
/** One non-blocking probe of the lock file; unlinks a lock older than LOCK_STALE_MS before signaling retry. */
export function probeLock(lock, nowMs) {
    try {
        closeSync(openSync(lock, "wx", 0o600));
        return { status: "acquired", release: () => { try {
                unlinkSync(lock);
            }
            catch { /* already gone */ } } };
    }
    catch (error) {
        if (error.code !== "EEXIST")
            return { status: "unavailable" };
    }
    try {
        if (nowMs - statSync(lock).mtimeMs > LOCK_STALE_MS) {
            try {
                unlinkSync(lock);
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    return { status: "unavailable" };
            }
            return { status: "contended_stale" };
        }
    }
    catch (error) {
        // The holder released it, or another process took it over, between our open and our stat.
        if (error.code !== "ENOENT")
            return { status: "unavailable" };
        return { status: "contended_stale" };
    }
    return { status: "contended_active" };
}
/**
 * Take the lock file next to the ledger, created exclusively. Waits at most LOCK_WAIT_MS; a lock older than
 * LOCK_STALE_MS is taken over.
 */
export function takeLock(lock) {
    const deadline = Date.now() + LOCK_WAIT_MS;
    try {
        mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
    }
    catch {
        return { status: "unavailable" };
    }
    for (;;) {
        const probe = probeLock(lock, Date.now());
        switch (probe.status) {
            case "acquired":
            case "unavailable":
                return probe;
            case "contended_stale":
                // Stale or just-released lock: retry without sleeping, still bounded by deadline.
                if (Date.now() >= deadline)
                    return { status: "timed_out" };
                continue;
            case "contended_active":
                if (Date.now() >= deadline)
                    return { status: "timed_out" };
                pause(LOCK_RETRY_MS);
                continue;
        }
    }
}
/** The caps a headless run may set without code: `PI_TYPESAFE_MAX_USD_PER_DAY` and its siblings. */
export function capsFromEnvironment(env = process.env) {
    const number = (name) => {
        const raw = env[name]?.trim();
        if (!raw)
            return undefined;
        const value = Number(raw);
        return Number.isFinite(value) && value > 0 ? value : undefined;
    };
    const maxRequestsPerDay = number("PI_TYPESAFE_MAX_REQUESTS_PER_DAY");
    const maxInputTokensPerDay = number("PI_TYPESAFE_MAX_INPUT_TOKENS_PER_DAY");
    const maxUsdPerDay = number("PI_TYPESAFE_MAX_USD_PER_DAY");
    return {
        ...(maxRequestsPerDay === undefined ? {} : { maxRequestsPerDay: Math.floor(maxRequestsPerDay) }),
        ...(maxInputTokensPerDay === undefined ? {} : { maxInputTokensPerDay: Math.floor(maxInputTokensPerDay) }),
        ...(maxUsdPerDay === undefined ? {} : { maxUsdPerDay }),
    };
}
/** Environment first for day caps, then the explicit option; a cap is never raised by the environment. */
export function mergeCaps(explicit, environment) {
    const lowest = (a, b) => a === undefined ? b : b === undefined ? a : Math.min(a, b);
    const maxRequestsPerDay = lowest(explicit.maxRequestsPerDay, environment.maxRequestsPerDay);
    const maxInputTokensPerDay = lowest(explicit.maxInputTokensPerDay, environment.maxInputTokensPerDay);
    const maxUsdPerDay = lowest(explicit.maxUsdPerDay, environment.maxUsdPerDay);
    return {
        ...(explicit.maxRequests === undefined ? {} : { maxRequests: explicit.maxRequests }),
        ...(maxRequestsPerDay === undefined ? {} : { maxRequestsPerDay }),
        ...(maxInputTokensPerDay === undefined ? {} : { maxInputTokensPerDay }),
        ...(maxUsdPerDay === undefined ? {} : { maxUsdPerDay }),
    };
}
export function openUsageLedger(options = {}) {
    const path = options.path ?? usagePath();
    const lock = `${path}.lock`;
    const now = options.now ?? (() => new Date());
    const usdPerMTok = options.usdPerMTok !== undefined && Number.isFinite(options.usdPerMTok) && options.usdPerMTok >= 0 ? options.usdPerMTok : DEFAULT_USD_PER_MTOK;
    let buffer = { status: "synced" };
    /** Recorded costs plus an estimate for the input tokens that have none. */
    const costOf = (value) => Math.round(((value.costUsd ?? 0) + estimateUsd(Math.max(0, value.inputTokens - (value.costedInputTokens ?? 0)), usdPerMTok)) * 1e6) / 1e6;
    const report = (value, name) => ({
        requestsStarted: value.requestsStarted,
        requestsSucceeded: value.requestsSucceeded,
        requestsFailed: value.requestsFailed,
        inputTokens: value.inputTokens,
        outputTokens: value.outputTokens,
        day: name,
        estimatedUsd: costOf(value),
    });
    /** The file's current content for today, plus whatever this process still holds. */
    const current = () => {
        const day = localDay(now());
        const stored = readDays(path)?.[day] ?? emptyTotals();
        const pendingDay = buffer.status === "buffered" ? buffer.pending[day] : undefined;
        return { day, totals: pendingDay === undefined ? stored : addDay(stored, pendingDay) };
    };
    const flush = () => {
        if (buffer.status === "synced")
            return;
        const owed = Object.entries(buffer.pending);
        const outcome = takeLock(lock);
        if (outcome.status !== "acquired")
            return;
        try {
            const stored = readDays(path);
            if (!stored)
                return;
            for (const [name, delta] of owed)
                stored[name] = addDay(stored[name] ?? emptyTotals(), delta);
            if (writeDays(path, keepRecent(stored, localDay(now())))) {
                buffer = transitionDeltaBuffer(buffer, { type: "flushed" });
            }
        }
        finally {
            outcome.release();
        }
    };
    const add = (delta) => {
        const day = localDay(now());
        buffer = transitionDeltaBuffer(buffer, { type: "record", day, delta: { ...emptyTotals(), ...delta } });
        flush();
    };
    return {
        path,
        usdPerMTok,
        today: () => { const { day, totals } = current(); return report(totals, day); },
        recordStart: () => add({ requestsStarted: 1 }),
        recordSuccess: (inputTokens, outputTokens, usd) => {
            const input = Number.isSafeInteger(inputTokens) && inputTokens > 0 ? inputTokens : 0;
            add({
                requestsSucceeded: 1,
                inputTokens: input,
                outputTokens: Number.isSafeInteger(outputTokens) && outputTokens > 0 ? outputTokens : 0,
                ...(usd !== undefined && Number.isFinite(usd) && usd >= 0 ? { costUsd: usd, costedInputTokens: input } : {}),
            });
        },
        recordFailure: () => add({ requestsFailed: 1 }),
        flush,
        blocked: (caps) => {
            const { day, totals } = current();
            const checks = [
                ["requestsPerDay", caps.maxRequestsPerDay, totals.requestsStarted],
                ["inputTokensPerDay", caps.maxInputTokensPerDay, totals.inputTokens],
                ["usdPerDay", caps.maxUsdPerDay, costOf(totals)],
            ];
            for (const [cap, limit, used] of checks) {
                if (limit !== undefined && used >= limit)
                    return { cap, limit, used, day };
            }
            return undefined;
        },
        describe: (caps = {}) => {
            const { day, totals } = current();
            const today = report(totals, day);
            const limits = [
                caps.maxRequestsPerDay === undefined ? undefined : `${today.requestsStarted}/${caps.maxRequestsPerDay} requests`,
                caps.maxInputTokensPerDay === undefined ? undefined : `${today.inputTokens}/${caps.maxInputTokensPerDay} input tokens`,
                caps.maxUsdPerDay === undefined ? undefined : `$${today.estimatedUsd.toFixed(4)}/$${caps.maxUsdPerDay.toFixed(2)}`,
            ].filter((part) => part !== undefined);
            return `${today.requestsStarted} requests today (${today.requestsSucceeded} ok, ${today.requestsFailed} failed), ${today.inputTokens} input / ${today.outputTokens} output tokens, ~$${today.estimatedUsd.toFixed(4)}${limits.length ? `; caps ${limits.join(", ")}` : "; no daily cap"}`;
        },
    };
}
