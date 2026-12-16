import type { ChunkInput, DaemonStats, PrewarmResponse, SalienceResponse, SystemOneResponse } from "./warden-s1-onnx-worker.js";
export declare const DEFAULT_IDLE_SHUTDOWN_SEC = 1800;
export declare const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
export declare const DEFAULT_LOCK_TIMEOUT_MS = 35000;
export declare const DEFAULT_RPC_TIMEOUT_MS = 15000;
export declare const ONNX_MIN_TIMEOUT_MS = 25000;
export declare const ONNX_DEFAULT_TIMEOUT_CUTOFF_MS = 5000;
export type WardenS1Runtime = "mlx" | "onnx";
export declare function effectiveWardenS1TimeoutMs(timeoutMs: number, runtime?: WardenS1Runtime): number;
export interface DaemonMetadata {
    readonly pid: number;
    readonly instanceId: string;
    readonly host: string;
    readonly port: number;
    readonly socketPath?: string;
    readonly runtime: WardenS1Runtime;
    readonly modelId: string;
    readonly modelDir: string;
    readonly startedAt: string;
    readonly idleShutdownSec: number;
    readonly token: string;
}
export interface DaemonEndpoint extends DaemonMetadata {
    readonly url: string;
    readonly stateDir: string;
}
export interface EnsureDaemonOptions {
    readonly runtime: WardenS1Runtime;
    readonly modelDir?: string;
    readonly modelId?: string;
    readonly stateDir?: string;
    readonly idleShutdownSec?: number;
    readonly ramSlots?: number;
    readonly maxTokens?: number;
    readonly pythonBin?: string;
    readonly ortPath?: string;
    readonly mockWeights?: boolean;
    readonly stepDelayMs?: number;
    readonly threads?: number;
    readonly startupTimeoutMs?: number;
    readonly lockTimeoutMs?: number;
    readonly healthTimeoutMs?: number;
}
export interface DaemonStatus {
    readonly running: boolean;
    readonly endpoint?: DaemonEndpoint;
    readonly stats?: DaemonStats;
    readonly reason?: string;
}
export interface DaemonRpcOptions {
    readonly sessionId?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}
export interface DaemonEvaluatePayload {
    readonly state: unknown;
    readonly questions: Record<string, unknown>;
    readonly model?: string;
    readonly session_id?: string;
    readonly chunks?: readonly ChunkInput[];
    readonly abstain_band?: readonly [number, number];
    readonly ephemeral_last_chunk?: boolean;
}
export interface DaemonPrewarmPayload {
    readonly state: unknown;
    readonly session_id?: string;
    readonly recheckpoint?: boolean;
    readonly chunks?: readonly ChunkInput[];
}
export interface DaemonSaliencePayload {
    readonly state?: unknown;
    readonly session_id?: string;
    readonly chunks?: readonly ChunkInput[];
}
export declare function defaultWardenS1StateDir(env?: NodeJS.ProcessEnv): string;
export declare function daemonMetadataPath(stateDir: string): string;
export declare function daemonLockPath(stateDir: string): string;
export declare function daemonPagesPath(stateDir: string): string;
export declare function daemonPidsDir(stateDir: string): string;
export declare function daemonPidFilePath(stateDir: string, pid: number): string;
export interface DaemonPidRecord {
    readonly pid: number;
    readonly instanceId: string;
    readonly startedAt: string;
    readonly runtime?: WardenS1Runtime;
}
export declare function sweepOrphanDaemonPids(stateDirInput: string, options?: {
    readonly keepPid?: number;
    readonly keepInstanceId?: string;
    readonly timeoutMs?: number;
}): Promise<number[]>;
export declare function isPidAlive(pid: number): boolean;
export declare function hasLiveDaemonMetadata(stateDirInput?: string): boolean;
export declare function attachHealthyDaemon(stateDirInput?: string, healthTimeoutMs?: number): Promise<DaemonEndpoint | null>;
export declare function ensureWardenS1Daemon(options: EnsureDaemonOptions): Promise<DaemonEndpoint>;
export declare function getWardenS1DaemonStatus(stateDirInput?: string, healthTimeoutMs?: number): Promise<DaemonStatus>;
export declare function stopWardenS1Daemon(stateDirInput?: string, timeoutMs?: number): Promise<{
    stopped: boolean;
    pid?: number;
    reapedPids?: number[];
}>;
export declare function daemonEvaluate(endpoint: DaemonEndpoint, payload: DaemonEvaluatePayload, options?: DaemonRpcOptions): Promise<SystemOneResponse>;
export declare function daemonPrewarm(endpoint: DaemonEndpoint, payload: DaemonPrewarmPayload, options?: DaemonRpcOptions): Promise<PrewarmResponse>;
export declare function daemonSalience(endpoint: DaemonEndpoint, payload: DaemonSaliencePayload, options?: DaemonRpcOptions): Promise<SalienceResponse>;
export declare function daemonStats(endpoint: DaemonEndpoint, options?: Omit<DaemonRpcOptions, "sessionId">): Promise<DaemonStats & {
    readonly recent: readonly Record<string, unknown>[];
}>;
export declare function daemonEvictToDisk(endpoint: DaemonEndpoint, sessionId?: string | null, options?: Omit<DaemonRpcOptions, "sessionId">): Promise<{
    evicted: unknown[];
    ram_slots_used: number;
    disk_pages: number;
}>;
export declare function daemonDropSession(endpoint: DaemonEndpoint, sessionId: string, options?: Omit<DaemonRpcOptions, "sessionId">): Promise<{
    dropped: boolean;
    session_id: string;
}>;
