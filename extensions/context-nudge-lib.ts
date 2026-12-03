/** Context budget math for the context-nudge extension (pure, so it is unit-tested). */

export const SOFT = 100_000;
export const HANDOFF = 175_000;
const STEP = 25_000;

/** 0 below 100k, 1 (soft: next natural break) to 175k, then 2 at 175k, 3 at 200k, … — each new level earns one notice. */
export const nudgeLevel = (tokens: number) =>
	tokens < SOFT ? 0 : tokens < HANDOFF ? 1 : 2 + Math.floor((tokens - HANDOFF) / STEP);

type Reserve = { reserveTokens?: number };
export type Settings = { compaction?: Reserve & { modelOverrides?: Record<string, Reserve> } };

/** Token count where pi auto-compacts `provider/modelId`: window − reserve, resolved like pi (override → default → 16384). */
export const compactionPoint = (settings: Settings, model: string, window: number) => {
	const c = settings.compaction;
	return window - (c?.modelOverrides?.[model]?.reserveTokens ?? c?.reserveTokens ?? 16_384);
};

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number };
type Entry = { type: string; message?: { role?: string; stopReason?: string; usage?: Usage } };

/**
 * Context size as the provider last reported it: the newest assistant message's usage
 * (input + cache read/write + output) on the branch, or undefined when there is none since the
 * latest compaction / context edit (pi then only has a chars/4 estimate). Aborted and errored
 * replies carry no reliable usage, so they are skipped.
 */
export function reportedTokens(branch: Entry[]): number | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i];
		if (e.type === "compaction" || e.type === "context_edit") return undefined;
		const m = e.type === "message" ? e.message : undefined;
		if (m?.role !== "assistant" || !m.usage || m.stopReason === "aborted" || m.stopReason === "error") continue;
		const u = m.usage;
		const tokens = u.totalTokens || (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
		if (tokens > 0) return tokens;
	}
	return undefined;
}
