export type LocalModelRuntime = "auto" | "mlx" | "onnx";
export interface LocalModelConfig {
    readonly runtime?: LocalModelRuntime;
    readonly cacheDir?: string;
}
export interface HostDirs {
    readonly agentDir: string;
    readonly configDirName?: string;
}
export declare const MOCK_WEIGHTS_ENV = "PI_WARDEN_S1_MOCK_WEIGHTS";
export declare function expandHome(value: string): string;
export declare function defaultHostDirs(env?: NodeJS.ProcessEnv): HostDirs;
export type WardenS1ModelState = "not_downloaded" | "incomplete" | "runtime_missing" | "ready" | "unsupported";
export declare function deriveWardenS1ModelState(input: {
    readonly ready: boolean;
    readonly installed: boolean;
    readonly incomplete: boolean;
    readonly diagnostic?: string | undefined;
}): WardenS1ModelState;
export declare const MLX_MODEL_REPO = "DevMortimer/Warden-S1-752M-MLX-4bit";
export declare const ONNX_MODEL_REPO = "DevMortimer/Warden-S1-752M-ONNX-Int4";
export declare const MLX_MODEL_ID = "warden-s1-752m-mlx-q4";
export declare const ONNX_MODEL_ID = "warden-s1-752m-onnx-int4";
export declare const MLX_EXPECTED_MIB = 415.5;
export declare const ONNX_EXPECTED_MIB = 461.3;
export declare const MLX_MODEL_DIR_NAME = "warden-s1-752m-mlx-4bit";
export declare const ONNX_MODEL_DIR_NAME = "warden-s1-752m-onnx-int4";
export declare const DEFAULT_IDLE_SHUTDOWN_SEC = 1800;
export declare const DEFAULT_HF_BASE_URL = "https://huggingface.co";
export declare const READY_MANIFEST_FILE = "warden_s1_ready.json";
export declare const ONNX_MANIFEST_FILE = "onnx_manifest.json";
export declare const MLX_REQUIRED_FILES: readonly ["config.json", "calibration.json", "chat_template.jinja", "model.safetensors", "model.safetensors.index.json", "s1_heads.safetensors", "tokenizer.json", "tokenizer_config.json"];
export type SelectedRuntime = "mlx" | "onnx";
export interface MlxProbeResult {
    readonly available: boolean;
    readonly python?: string;
    readonly reason?: string;
}
export interface ProbeMlxOptions {
    readonly refresh?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly arch?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly candidates?: readonly string[];
    readonly timeoutMs?: number;
    readonly exec?: (python: string, args: readonly string[], timeoutMs: number) => {
        status: number | null;
        stderr?: string;
        error?: Error;
    };
}
export interface RuntimeSelection {
    readonly runtime: SelectedRuntime;
    readonly requestedRuntime: LocalModelRuntime;
    readonly repoId: string;
    readonly modelId: string;
    readonly expectedMib: number;
    readonly modelDir: string;
    readonly modelsRoot: string;
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly mlxPython?: string;
    readonly diagnostic?: string;
}
export interface SelectRuntimeOptions {
    readonly platform?: NodeJS.Platform;
    readonly arch?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly refreshProbe?: boolean;
    readonly probeMlx?: () => MlxProbeResult;
    readonly forDownload?: boolean;
}
export interface ReadyManifestFile {
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
}
export interface ReadyManifest {
    readonly version: 1;
    readonly runtime: SelectedRuntime;
    readonly repoId: string;
    readonly modelId: string;
    readonly downloadedAt: string;
    readonly totalBytes: number;
    readonly files: readonly ReadyManifestFile[];
}
export interface WardenS1Status {
    readonly state: WardenS1ModelState;
    readonly runtime: SelectedRuntime;
    readonly requestedRuntime: LocalModelRuntime;
    readonly repoId: string;
    readonly modelId: string;
    readonly expectedMib: number;
    readonly modelDir: string;
    readonly modelsRoot: string;
    readonly ready: boolean;
    readonly installed: boolean;
    readonly incomplete: boolean;
    readonly downloadedBytes: number;
    readonly totalBytes: number;
    readonly missingFiles: readonly string[];
    readonly partFiles: readonly string[];
    readonly mlxPython?: string;
    readonly ortRuntimePath?: string;
    readonly diagnostic?: string;
    readonly manifest?: ReadyManifest;
}
export interface StatusOptions extends SelectRuntimeOptions {
    readonly stateDir?: string;
    readonly dirs?: HostDirs;
}
export interface DownloadProgress {
    readonly runtime: SelectedRuntime;
    readonly repoId: string;
    readonly file: string;
    readonly fileIndex: number;
    readonly fileCount: number;
    readonly downloadedBytes: number;
    readonly totalBytes: number;
    readonly percent: number;
}
export interface DownloadOptions extends StatusOptions {
    readonly hfBaseUrl?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: DownloadProgress) => void;
    readonly ensureOrtRuntime?: (runtimeDir: string) => Promise<string | undefined>;
    readonly ensureMlxRuntime?: (venvDir: string) => Promise<string | undefined>;
}
export interface DownloadResult {
    readonly runtime: SelectedRuntime;
    readonly repoId: string;
    readonly modelId: string;
    readonly modelDir: string;
    readonly files: readonly ReadyManifestFile[];
    readonly totalBytes: number;
    readonly resumedFiles: readonly string[];
    readonly skippedFiles: readonly string[];
    readonly mlxPython?: string;
    readonly ortRuntimePath?: string;
}
export interface RemoveOptions {
    readonly env?: NodeJS.ProcessEnv;
    readonly runtime?: SelectedRuntime;
    readonly stateDir?: string;
}
export interface RemoveResult {
    readonly removedDirs: readonly string[];
    readonly freedBytes: number;
}
export declare function resolveCacheRoot(env?: NodeJS.ProcessEnv): string;
export declare function resolveManagedMlxVenvDir(env?: NodeJS.ProcessEnv): string;
export declare function resolveManagedMlxPython(env?: NodeJS.ProcessEnv): string;
export declare function resolveModelsRoot(config?: Partial<LocalModelConfig>, env?: NodeJS.ProcessEnv): string;
export declare function resolveModelDir(runtime: SelectedRuntime, config?: Partial<LocalModelConfig>, env?: NodeJS.ProcessEnv): string;
export declare function resolveWardenStateDir(dirs?: HostDirs, env?: NodeJS.ProcessEnv): string;
export declare function resolveOrtRuntimeDir(stateDir?: string, dirs?: HostDirs, env?: NodeJS.ProcessEnv): string;
export declare function resolveInstalledOrtPath(options?: {
    stateDir?: string;
    dirs?: HostDirs;
    env?: NodeJS.ProcessEnv;
}): string | undefined;
export declare function probeMlxPython(options?: ProbeMlxOptions): MlxProbeResult;
export declare function selectWardenS1Runtime(config?: Partial<LocalModelConfig>, options?: SelectRuntimeOptions): RuntimeSelection;
export declare function getWardenS1Status(config?: Partial<LocalModelConfig>, options?: StatusOptions): WardenS1Status;
export declare function formatDownloadProgress(progress: DownloadProgress): string;
export declare function removeWardenS1(config?: Partial<LocalModelConfig>, options?: RemoveOptions): RemoveResult;
export declare function downloadWardenS1(config?: Partial<LocalModelConfig>, options?: DownloadOptions): Promise<DownloadResult>;
