import type { SystemOneRequest } from "@typesafe-ai/sdk";
import { Type } from "typebox";
/** Default UTF-8 JSON byte budget for one evaluation request; the tool and the client share it. */
export declare const DEFAULT_MAX_INPUT_BYTES = 65536;
/** Default UTF-8 JSON byte budget for local 128K-context evaluations (2 MiB). */
export declare const LOCAL_MAX_INPUT_BYTES = 2097152;
/** Questions one request may ask. More than this needs `chunkEvaluationRequest`, which splits and fans out. */
export declare const DEFAULT_MAX_QUESTIONS = 32;
/** What one request may ask on a backend. A backend can only narrow the schema's own bounds, never widen them. */
export interface BackendLimits {
    /** Questions in one request. */
    readonly maxQuestions: number;
    /** Options in one Choice question, at least. */
    readonly minChoiceOptions: number;
    /** Options in one Choice question, at most. */
    readonly maxChoiceOptions: number;
    /** Levels in one Score rubric, at most. */
    readonly maxScoreLevels: number;
}
/** The schema's own bounds: the limits of a backend that declares none. */
export declare const DEFAULT_BACKEND_LIMITS: BackendLimits;
/** The JSON schema used by both the Pi tool and the programmatic interface. */
export declare const evaluationSchema: Type.TObject<{
    state: Type.TUnion<(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[]>;
    questions: Type.TRecord<"^.*$", Type.TUnion<[Type.TObject<{
        type: Type.TLiteral<"noul">;
        instructions: Type.TOptional<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
        criteria: Type.TOptional<Type.TUnion<[Type.TNull, Type.TObject<{
            true: Type.TOptional<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
            false: Type.TOptional<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
        }>]>>;
    }>, Type.TObject<{
        type: Type.TLiteral<"choice">;
        instructions: Type.TOptional<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
        criteria: Type.TRecord<"^.*$", Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
    }>, Type.TObject<{
        type: Type.TLiteral<"score">;
        instructions: Type.TOptional<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
        criteria: Type.TArray<Type.TUnion<[...(Type.TArray<Type.TUnknown> | Type.TRecord<"^.*$", Type.TUnknown> | Type.TString)[], Type.TNull]>>;
    }>]>>;
    model: Type.TOptional<Type.TString>;
}>;
/** Canonical request admission stages, in strict precedence order. */
export declare const ADMISSION_STAGES: readonly ["normalize", "json_safe", "supported_shape", "schema", "backend_limits", "byte_budget"];
export type AdmissionStage = (typeof ADMISSION_STAGES)[number];
/** Validate without including submitted content in validation errors. Prefer prepareEvaluationRequest(), which also accepts near-misses and enforces the byte budget. */
export declare function parseEvaluationRequest(value: unknown): SystemOneRequest;
/** Accept common near-misses from language models without loosening the schema itself. Prefer prepareEvaluationRequest(), which applies this before validating. */
export declare function normalizeEvaluationRequest(value: unknown): unknown;
export interface PrepareEvaluationOptions {
    /** UTF-8 JSON bytes of the serialized request. Default: DEFAULT_MAX_INPUT_BYTES. */
    maxInputBytes?: number;
    /** The backend's limits, checked after the schema. Default: DEFAULT_BACKEND_LIMITS, which the schema already enforces. */
    limits?: BackendLimits;
}
/** One byte rule for every limit check: measure the serialized request and name the configured limit. */
export declare function assertWithinByteLimit(text: string, maxInputBytes: number): void;
/**
 * The one admission rule: normalize known near-miss aliases, validate the schema and JSON-safety, check the backend's
 * limits, then enforce the byte budget — always in that order. The Pi tool, the playground, and client.evaluate() all
 * pass through here, so what one accepts the others accept.
 */
export declare function prepareEvaluationRequest(value: unknown, options?: PrepareEvaluationOptions): SystemOneRequest;
