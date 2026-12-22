import { type Server } from "node:http";
export declare const LINEAR_LAYERS: readonly [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18, 20, 21, 22];
export declare const FULL_LAYERS: readonly [3, 7, 11, 15, 19, 23];
export declare const MAX_CHUNK_LEN = 64;
export declare const HIDDEN_SIZE = 1024;
export declare const DEFAULT_ABSTAIN_BAND: readonly [number, number];
export interface OrtTensorLike {
    readonly type: string;
    readonly data: Float32Array | BigInt64Array | Int32Array | Uint8Array;
    readonly dims: readonly number[];
    dispose?: () => void;
}
export interface OrtSessionLike {
    run(feeds: Record<string, OrtTensorLike>, fetches?: readonly string[]): Promise<Record<string, OrtTensorLike>>;
}
export interface OrtLike {
    Tensor: new (type: string, data: Float32Array | BigInt64Array | Int32Array | Uint8Array, dims: readonly number[]) => OrtTensorLike;
    InferenceSession: {
        create(modelPathOrBuf: string | Uint8Array, options?: Record<string, unknown>): Promise<OrtSessionLike>;
    };
}
export interface OnnxModelManifest {
    readonly architecture: {
        readonly hidden_size?: number;
        readonly max_chunk_len?: number;
        readonly linear_layers?: readonly number[];
        readonly full_layers?: readonly number[];
        readonly linear_conv_dim?: number;
        readonly linear_conv_kernel?: number;
        readonly linear_num_heads?: number;
        readonly linear_head_dim?: number;
        readonly full_num_kv_heads?: number;
        readonly full_head_dim?: number;
        readonly score_bins?: number;
    };
    readonly models: {
        readonly embed: {
            readonly onnx: string;
        };
        readonly backbone: {
            readonly onnx: string;
            readonly outputs: readonly string[];
        };
        readonly heads: {
            readonly onnx: string;
        };
    };
    readonly auxiliary?: {
        readonly tokenizer?: string;
    };
}
export interface ChunkInput {
    readonly label?: string;
    readonly char_start?: number;
    readonly char_end?: number;
    readonly token_start?: number;
    readonly token_end?: number;
}
export interface ChunkDescriptor {
    readonly index: number;
    readonly label: string;
    readonly token_start: number;
    readonly token_end: number;
    readonly salience?: number;
}
export interface LocusSummary {
    readonly top_chunk: number;
    readonly top_prob: number;
    readonly chunk_probs: readonly number[];
}
export interface S1Metadata {
    readonly session_id: string;
    readonly runtime: "mlx" | "onnx";
    readonly cache_mode: "exact" | "delta" | "miss";
    readonly boundary_healed: boolean;
    readonly page_tier: "L1" | "L2_RAM" | "L3_DISK" | "NEW";
    readonly prefix_reuse_tokens: number;
    readonly delta_tokens: number;
    readonly state_tokens: number;
    readonly swap_ms: number;
    readonly prefill_ms: number;
    readonly probe_ms: number;
    readonly total_ms: number;
    readonly chunks: readonly ChunkDescriptor[];
    readonly salience: readonly number[];
    readonly locus: LocusSummary & {
        readonly by_question: Readonly<Record<string, LocusSummary>>;
    };
    readonly abstentions: Readonly<Record<string, boolean>>;
}
export interface SystemOneResponse {
    readonly model: string;
    readonly usage: {
        readonly input_tokens: number;
        readonly output_tokens: number;
    };
    readonly answers: Record<string, unknown>;
    readonly s1: S1Metadata;
}
export interface PrewarmResponse {
    readonly ok: true;
    readonly session_id: string;
    readonly runtime: "mlx" | "onnx";
    readonly state_tokens: number;
    readonly prefix_reuse_tokens: number;
    readonly delta_tokens: number;
    readonly cache_mode: "exact" | "delta" | "miss";
    readonly boundary_healed: boolean;
    readonly page_tier: "L1" | "L2_RAM" | "L3_DISK" | "NEW";
    readonly recheckpointed: boolean;
    readonly swap_ms: number;
    readonly prefill_ms: number;
    readonly salience: readonly number[];
    readonly chunks: readonly ChunkDescriptor[];
}
export interface SalienceResponse {
    readonly ok: true;
    readonly session_id: string;
    readonly runtime: "mlx" | "onnx";
    readonly state_tokens: number;
    readonly cache_mode: "exact" | "delta" | "miss";
    readonly boundary_healed: boolean;
    readonly page_tier: "L1" | "L2_RAM" | "L3_DISK" | "NEW";
    readonly swap_ms: number;
    readonly salience: readonly number[];
    readonly chunks: readonly ChunkDescriptor[];
}
export interface DaemonStats {
    readonly status: "ok";
    readonly runtime: "mlx" | "onnx";
    readonly activeExecutionProvider?: string;
    readonly intraOpNumThreads?: number;
    readonly pid: number;
    readonly instance_id: string;
    readonly model: string;
    readonly model_dir: string;
    readonly idle_shutdown_sec: number;
    readonly idle_sec: number;
    readonly in_flight: number;
    readonly rss_mb?: number;
    readonly weights_active_mb?: number;
    readonly metal_active_mb?: number;
    readonly metal_max_active_mb?: number;
    readonly under_1024_mib?: boolean;
    readonly active_session_id: string | null;
    readonly active_prefix_tokens: number;
    readonly l2_ram_sessions: number;
    readonly l3_disk_sessions: number;
    readonly zstd_enabled: boolean;
    readonly requests_served: number;
    readonly prewarms_served: number;
    readonly cache_exact_hits: number;
    readonly cache_delta_hits: number;
    readonly cache_boundary_healed_hits: number;
    readonly cache_misses: number;
    readonly l1_hits: number;
    readonly l2_ram_swaps: number;
    readonly l3_disk_swaps: number;
    readonly swap_ms_p50: number;
    readonly swap_ms_p95: number;
    readonly latency_ms_p50: number;
    readonly latency_ms_p95: number;
}
export declare const BYTES_TO_UNICODE: readonly string[];
export interface TokenizerJsonLike {
    readonly model?: {
        readonly vocab?: Record<string, number>;
        readonly merges?: readonly (string | readonly [string, string])[];
    };
    readonly added_tokens?: readonly {
        readonly content?: string;
        readonly id?: number;
    }[];
}
export declare class ByteLevelBPETokenizer {
    readonly vocab: Map<string, number>;
    readonly bpeRanks: Map<string, number>;
    readonly addedTokens: Map<string, number>;
    private readonly addedRegex;
    private readonly bpeCache;
    constructor(tokenizerJson: TokenizerJsonLike);
    bpe(token: string): readonly string[];
    private encodeSegmentWithOffsets;
    encode(text: string): number[];
    encodeWithOffsets(text: string): {
        ids: number[];
        offsets: Array<[number, number]>;
    };
}
export declare function createByteLevelFallbackTokenizer(extraMerges?: readonly string[]): ByteLevelBPETokenizer;
export declare function serializeState(stateInput: unknown): string;
export interface RawCharChunk {
    readonly index: number;
    readonly label: string;
    readonly charStart: number;
    readonly charEnd: number;
    readonly text: string;
}
export declare function extractStateChunks(stateInput: unknown): {
    text: string;
    chunks: RawCharChunk[];
};
export declare function mapCharChunksToTokenSpans(rawText: string, chunks: readonly RawCharChunk[], seqLen: number, offsets: readonly [number, number][], explicitChunks?: readonly ChunkInput[]): {
    meta: ChunkDescriptor[];
    spans: Array<[number, number]>;
};
export interface NormalizedQuestion {
    readonly type: "noul" | "choice" | "score" | "locus";
    readonly instructions: string;
    readonly choiceCriteria?: Record<string, string>;
    readonly scoreCriteria?: string[];
}
export declare function normalizeQuestion(raw: Record<string, unknown>): NormalizedQuestion;
export declare function formatProbePrompt(headType: "noul" | "choice" | "score" | "locus" | "salience", question: {
    instructions?: string;
    criteria?: Record<string, string> | readonly string[];
}): {
    prompt: string;
    optionStrings: string[];
    optionKeys?: string[];
};
export declare function projectScoreBins(binProbs: ArrayLike<number>, numLevelsRaw: number): {
    score: number;
    expected01: number;
    confidence: number;
    probabilities: Record<string, number>;
};
export interface OnnxState {
    readonly prefixLen: number;
    readonly tensors: Record<string, OrtTensorLike>;
}
export interface ChunkAccumulatorState {
    readonly spans: Array<[number, number]>;
    readonly sums: Array<Float64Array | null>;
    readonly counts: number[];
    readonly meta: ChunkDescriptor[];
}
export interface SessionPageRecord {
    readonly ids: number[];
    readonly state: OnnxState;
    readonly ckptRec: Record<string, OrtTensorLike> | null;
    readonly ckptLen: number;
    readonly fullChunks: ChunkAccumulatorState;
    readonly ckptChunks: ChunkAccumulatorState | null;
    readonly chunkReprs: OrtTensorLike;
}
export declare function loadOrtModule(ortPath?: string, stateDir?: string): Promise<OrtLike>;
export declare function resolveOnnxThreads(explicit?: number, env?: NodeJS.ProcessEnv, cpuCount?: number): number;
export declare function resolveOnnxProviderCandidates(params: {
    providers?: readonly string[];
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    hasNvidiaDevice?: boolean;
}): string[][];
export declare class WardenS1OnnxBackend {
    readonly ort: OrtLike;
    readonly manifest: OnnxModelManifest;
    readonly tokenizer: ByteLevelBPETokenizer;
    readonly embedSession: OrtSessionLike;
    readonly backboneSession: OrtSessionLike;
    readonly headsSession: OrtSessionLike;
    readonly activeExecutionProvider: string;
    readonly intraOpNumThreads: number;
    readonly hiddenSize: number;
    readonly maxChunkLen: number;
    readonly linearLayers: readonly number[];
    readonly fullLayers: readonly number[];
    readonly convDim: number;
    readonly convKernel: number;
    readonly linearNumHeads: number;
    readonly linearHeadDim: number;
    readonly fullNumKvHeads: number;
    readonly fullHeadDim: number;
    readonly scoreBins: number;
    readonly backboneOutputs: readonly string[];
    constructor(params: {
        ort: OrtLike;
        manifest: OnnxModelManifest;
        tokenizer: ByteLevelBPETokenizer;
        embedSession: OrtSessionLike;
        backboneSession: OrtSessionLike;
        headsSession: OrtSessionLike;
        activeExecutionProvider?: string;
        intraOpNumThreads?: number;
    });
    static loadFromLocalDir(params: {
        modelDir: string;
        ortPath?: string;
        stateDir?: string;
        providers?: readonly string[];
        threads?: number;
        platform?: NodeJS.Platform;
        env?: NodeJS.ProcessEnv;
        hasNvidiaDevice?: boolean;
    }): Promise<WardenS1OnnxBackend>;
    initEmptyState(): OnnxState;
    snapshotRecurrentState(state: OnnxState): Record<string, OrtTensorLike>;
    restoreFromBoundaryCheckpoint(fullState: OnnxState, ckptRec: Record<string, OrtTensorLike>, ckptLen: number): OnnxState;
    cloneState(state: OnnxState): OnnxState;
    embedIds(ids: readonly number[]): Promise<OrtTensorLike>;
    stepChunk(chunkIds: readonly number[], state: OnnxState, mutate: boolean): Promise<{
        hidden: OrtTensorLike;
        state: OnnxState;
    }>;
    buildChunkReprsTensor(spans: readonly [number, number][], sums: readonly (Float64Array | null)[], counts: readonly number[]): OrtTensorLike;
    encodeSlice(tokenIds: readonly number[], prevState: OnnxState | null, chunkSpans: readonly [number, number][], spanSums: Array<Float64Array | null>, spanCounts: number[]): Promise<{
        state: OnnxState;
        chunkReprs: OrtTensorLike;
    }>;
    scoreProbes(state: OnnxState, chunkReprs: OrtTensorLike, queryIdsList: readonly (readonly number[])[], choiceQueryIndices: readonly number[], choiceOptionIdsList: readonly (readonly (readonly number[])[])[]): Promise<{
        noulProbs: number[];
        scoreProbs: OrtTensorLike;
        locusProbs: OrtTensorLike;
        salienceProbs: number[];
        choiceProbs: OrtTensorLike;
    }>;
}
export declare function createSyntheticOnnxBackend(options?: {
    tokenizer?: ByteLevelBPETokenizer;
    hiddenSize?: number;
    stepDelayMs?: number;
}): WardenS1OnnxBackend;
export declare class OnnxSessionPager {
    readonly ramSlots: number;
    readonly pageDir: string;
    readonly ramPages: Map<string, SessionPageRecord>;
    readonly diskPages: Map<string, string>;
    l2Swaps: number;
    l3Swaps: number;
    readonly swapLatenciesMs: number[];
    constructor(options?: {
        ramSlots?: number;
        pageDir?: string;
    });
    private safePagePath;
    private serializePage;
    private deserializePage;
    writeDiskPage(sid: string, rec: SessionPageRecord): {
        path: string;
        rawBytes: number;
        compBytes: number;
        writeMs: number;
    };
    pageOut(sid: string, rec: SessionPageRecord): number;
    pageIn(sid: string, ort: OrtLike): {
        tier: "L2_RAM" | "L3_DISK" | "NEW";
        record: SessionPageRecord | null;
        ms: number;
    };
    evictRamToDisk(targetSid?: string | null): Array<{
        sid: string;
        raw_mb: number;
        disk_mb: number;
        write_ms: number;
    }>;
    dropSession(sid: string, skipDispose?: SessionPageRecord | null): boolean;
    purgePageDirFiles(): void;
    clearAll(skipDispose?: SessionPageRecord | null): void;
    close(): void;
}
declare class PriorityTaskQueue {
    private readonly high;
    private readonly low;
    private running;
    inFlight: number;
    lastActivityAt: number;
    get pendingCount(): number;
    idleSeconds(): number;
    enqueue<T>(priority: 0 | 1, isInference: boolean, fn: () => Promise<T>): Promise<T>;
    private pump;
}
export interface WardenS1OnnxEngineOptions {
    readonly backend: WardenS1OnnxBackend;
    readonly modelId: string;
    readonly modelDir: string;
    readonly instanceId?: string;
    readonly idleShutdownSec?: number;
    readonly maxTokens?: number;
    readonly ramSlots?: number;
    readonly pageDir?: string;
    readonly boundaryGuard?: number;
}
export declare class WardenS1OnnxEngine {
    readonly backend: WardenS1OnnxBackend;
    readonly modelId: string;
    readonly modelDir: string;
    readonly instanceId: string;
    readonly idleShutdownSec: number;
    readonly maxTokens: number;
    readonly boundaryGuard: number;
    readonly pager: OnnxSessionPager;
    readonly queue: PriorityTaskQueue;
    private activeSid;
    private activeRecord;
    requestsServed: number;
    prewarmsServed: number;
    cacheExactHits: number;
    cacheDeltaHits: number;
    cacheBoundaryHealedHits: number;
    cacheMisses: number;
    l1Hits: number;
    readonly recentTelemetry: Array<Record<string, unknown>>;
    constructor(options: WardenS1OnnxEngineOptions);
    idleSeconds(): number;
    private resolveSessionId;
    private truncateIds;
    private prepareState;
    private evictL1ToL2;
    private activateSessionSlot;
    private replaceActiveRecord;
    private encodeWithBoundaryCkpt;
    private encodeIncremental;
    private runSalienceHead;
    evaluate(payload: Record<string, unknown>, explicitSid?: string): Promise<{
        response: SystemOneResponse;
        telemetry: Record<string, unknown>;
    }>;
    prewarm(payload: Record<string, unknown>, explicitSid?: string): Promise<PrewarmResponse>;
    salience(payload: Record<string, unknown>, explicitSid?: string): Promise<SalienceResponse>;
    evictToDisk(sessionId?: string | null): Promise<{
        evicted: unknown[];
        ram_slots_used: number;
        disk_pages: number;
    }>;
    dropSession(sessionId: string): Promise<{
        dropped: boolean;
        session_id: string;
    }>;
    resetCache(): Promise<{
        reset: true;
    }>;
    close(): void;
    stats(): DaemonStats;
}
export interface OnnxWorkerServerOptions {
    readonly modelDir?: string;
    readonly mockWeights?: boolean;
    readonly backend?: WardenS1OnnxBackend;
    readonly ortPath?: string;
    readonly stateDir?: string;
    readonly host?: string;
    readonly port?: number;
    readonly modelId?: string;
    readonly maxTokens?: number;
    readonly ramSlots?: number;
    readonly pageDir?: string;
    readonly idleShutdownSec?: number;
    readonly token?: string;
    readonly instanceId?: string;
    readonly stateFile?: string;
    readonly stepDelayMs?: number;
    readonly threads?: number;
}
export interface OnnxWorkerServerHandle {
    readonly server: Server;
    readonly engine: WardenS1OnnxEngine;
    readonly host: string;
    readonly port: number;
    readonly url: string;
    readonly token: string;
    readonly instanceId: string;
    readonly close: () => Promise<void>;
}
export declare function startOnnxWorkerServer(options: OnnxWorkerServerOptions): Promise<OnnxWorkerServerHandle>;
export {};
