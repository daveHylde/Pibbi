import type { SystemOneRequest } from "@typesafe-ai/sdk";
import { Type } from "typebox";
/** Default UTF-8 JSON byte budget for one evaluation request; the tool and the client share it. */
export declare const DEFAULT_MAX_INPUT_BYTES = 65536;
/** Questions one request may ask. More than this needs `chunkEvaluationRequest`, which splits and fans out. */
export declare const DEFAULT_MAX_QUESTIONS = 32;
/** The JSON schema used by both the Pi tool and the programmatic interface. */
export declare const evaluationSchema: Type.TObject<{
    state: Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>;
    questions: Type.TRecord<"^.*$", Type.TUnion<[Type.TObject<{
        type: Type.TLiteral<"noul">;
        instructions: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
        criteria: Type.TOptional<Type.TUnion<[Type.TNull, Type.TObject<{
            true: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
            false: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
        }>]>>;
    }>, Type.TObject<{
        type: Type.TLiteral<"choice">;
        instructions: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
        criteria: Type.TRecord<"^.*$", Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
    }>, Type.TObject<{
        type: Type.TLiteral<"score">;
        instructions: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
        criteria: Type.TArray<Type.TUnion<[Type.TString, Type.TNull, Type.TArray<Type.TUnknown>, Type.TRecord<"^.*$", Type.TUnknown>]>>;
    }>]>>;
    model: Type.TOptional<Type.TString>;
}>;
/** Validate without including submitted content in validation errors. Prefer prepareEvaluationRequest(), which also accepts near-misses and enforces the byte budget. */
export declare function parseEvaluationRequest(value: unknown): SystemOneRequest;
/** Accept common near-misses from language models without loosening the schema itself. Prefer prepareEvaluationRequest(), which applies this before validating. */
export declare function normalizeEvaluationRequest(value: unknown): unknown;
export interface PrepareEvaluationOptions {
    /** UTF-8 JSON bytes of the serialized request. Default: DEFAULT_MAX_INPUT_BYTES. */
    maxInputBytes?: number;
}
/** One byte rule for every limit check: measure the serialized request and name the configured limit. */
export declare function assertWithinByteLimit(text: string, maxInputBytes: number): void;
/**
 * The one admission rule: normalize known near-miss aliases, validate the schema and JSON-safety, then enforce the byte
 * budget — always in that order. The Pi tool, the playground, and client.evaluate() all pass through here, so what one
 * accepts the others accept.
 */
export declare function prepareEvaluationRequest(value: unknown, options?: PrepareEvaluationOptions): SystemOneRequest;
