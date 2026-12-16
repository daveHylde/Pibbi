/**
 * TypeSafe bills input tokens only; output is free. The default mirrors the $42-per-billion-input-token rate the README
 * quotes, so a spend cap means something before anyone configures a price. Override it when the rate changes.
 */
export declare const DEFAULT_USD_PER_MTOK = 0.042;
/** Counters for one window (a session, or one local day). */
export interface UsageTotals {
    readonly requestsStarted: number;
    readonly requestsSucceeded: number;
    readonly requestsFailed: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
}
/** One day of persisted totals plus the cost estimate for that day. */
export interface UsageReport extends UsageTotals {
    readonly day: string;
    readonly estimatedUsd: number;
}
/**
 * Client-side spend caps. Every field is optional; an absent field is unlimited. Session caps come from the client
 * options only; day caps also read the `PI_TYPESAFE_MAX_*` environment variables so a headless run can bound itself
 * without editing code. A cap that is reached raises a `budget` error before the next request leaves the process.
 */
export interface SpendCaps {
    readonly maxRequests?: number;
    readonly maxRequestsPerDay?: number;
    readonly maxInputTokensPerDay?: number;
    readonly maxUsdPerDay?: number;
}
/** The cap that stops the next request, with what it allows and what has been used today. */
export interface BlockedCap {
    readonly cap: "requestsPerDay" | "inputTokensPerDay" | "usdPerDay";
    readonly limit: number;
    readonly used: number;
    readonly day: string;
}
/**
 * One stored day. `costUsd` is the cost recorded request by request, at each request's own price, and
 * `costedInputTokens` the input tokens it covers. A day written before costs were recorded has neither, so all of its
 * input tokens are estimated at the ledger's rate.
 */
interface DayRecord extends UsageTotals {
    readonly costUsd?: number;
    readonly costedInputTokens?: number;
}
export declare function localDay(now?: Date): string;
/** The stored ledger. Alongside the key store so one directory holds every pi-typesafe file. */
export declare function usagePath(): string;
/** Input-token cost, rounded to a micro-dollar so the number stays readable. */
export declare function estimateUsd(inputTokens: number, usdPerMTok: number): number;
export declare function emptyTotals(): UsageTotals;
/** Longest an update waits for the ledger lock. A request that cannot get it keeps its delta and adds it with the next update. */
export declare const LOCK_WAIT_MS = 200;
/** A lock this old belongs to a process that died while holding it; the next update takes it over. */
export declare const LOCK_STALE_MS = 5000;
/** Single attempt to acquire the exclusive lock file. */
export type LockProbe = {
    readonly status: "acquired";
    readonly release: () => void;
} | {
    readonly status: "contended_stale";
} | {
    readonly status: "contended_active";
} | {
    readonly status: "unavailable";
};
/** Final result of waiting up to LOCK_WAIT_MS for the ledger lock. */
export type LockOutcome = {
    readonly status: "acquired";
    readonly release: () => void;
} | {
    readonly status: "timed_out";
} | {
    readonly status: "unavailable";
};
/** In-process delta buffer state keyed by local day so held-back deltas survive contention and midnight rollover. */
export type DeltaBufferState = {
    readonly status: "synced";
} | {
    readonly status: "buffered";
    readonly pending: Readonly<Record<string, DayRecord>>;
};
export type DeltaBufferEvent = {
    readonly type: "record";
    readonly day: string;
    readonly delta: DayRecord;
} | {
    readonly type: "flushed";
};
/** Single-writer transition helper for the in-process usage delta buffer. */
export declare function transitionDeltaBuffer(state: DeltaBufferState, event: DeltaBufferEvent): DeltaBufferState;
/** One non-blocking probe of the lock file; unlinks a lock older than LOCK_STALE_MS before signaling retry. */
export declare function probeLock(lock: string, nowMs: number): LockProbe;
/**
 * Take the lock file next to the ledger, created exclusively. Waits at most LOCK_WAIT_MS; a lock older than
 * LOCK_STALE_MS is taken over.
 */
export declare function takeLock(lock: string): LockOutcome;
/** The caps a headless run may set without code: `PI_TYPESAFE_MAX_USD_PER_DAY` and its siblings. */
export declare function capsFromEnvironment(env?: NodeJS.ProcessEnv): SpendCaps;
/** Environment first for day caps, then the explicit option; a cap is never raised by the environment. */
export declare function mergeCaps(explicit: SpendCaps, environment: SpendCaps): SpendCaps;
export interface UsageLedgerOptions {
    /** Defaults to usagePath(); tests point it at a temporary file. */
    path?: string;
    /** Clock for the local day and for rollover; injectable for tests. */
    now?: () => Date;
    /** Rate for input tokens that have no recorded cost: requests recorded without one, and days from an older ledger file. Default: DEFAULT_USD_PER_MTOK. */
    usdPerMTok?: number;
}
/**
 * One day of persisted request, token, and cost totals, plus the caps that stop the next request. The file is the
 * record for every process: each update adds its delta to the file's current content under a lock, and `today()`,
 * `blocked()`, and `describe()` read the file, so a cap counts every process that writes it. A delta that cannot be
 * written in time (the lock is held, or the file is unwritable) stays in this process and is added with its next
 * update. Reads are defensive, writes are atomic and best-effort, and a day rolls over on the local date.
 */
export interface UsageLedger {
    readonly path: string;
    readonly usdPerMTok: number;
    /** Today's totals, after any rollover. */
    today(): UsageReport;
    /** Count the attempt before it is submitted; a request that never returns still counts. */
    recordStart(): void;
    /** `usd` is this request's cost at its own price; without it the request is estimated at the ledger's rate. */
    recordSuccess(inputTokens: number, outputTokens: number, usd?: number): void;
    recordFailure(): void;
    /** The reached day cap that blocks the next request, or undefined. The caller owns the caps. */
    blocked(caps: SpendCaps): BlockedCap | undefined;
    /** One line for status output: today's requests, tokens, and cost, with the caps that apply. */
    describe(caps?: SpendCaps): string;
    /** Add to the file any delta this process still holds. Updates do this themselves; call it before the process exits. */
    flush?(): void;
}
export declare function openUsageLedger(options?: UsageLedgerOptions): UsageLedger;
export {};
