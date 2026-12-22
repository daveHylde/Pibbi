/** Context budget math for the context-nudge extension (pure, so it is unit-tested). */

/** Footer colour points: yellow from WARN, red from ALERT. */
export const WARN = 100_000;
export const ALERT = 125_000;
/** Growth after a failed compaction before the next try. */
export const STEP = 25_000;

type Reserve = { reserveTokens?: number };
export type Settings = { compaction?: Reserve & { modelOverrides?: Record<string, Reserve> } };

/** Context size the extension compacts at, whatever the window; WARN and ALERT belong to it and scale with another limit. */
export const COMPACT_AT = 150_000;
/** The same for herr-nilsson: all it needs is in files it re-reads, and every turn of its long run pays for the context. */
export const NILSSON_COMPACT_AT = 80_000;

/** Token count where pi itself auto-compacts `provider/modelId`: window − reserve, resolved like pi (override → default → 16384). */
export const piCompactionPoint = (settings: Settings, model: string, window: number) => {
	const c = settings.compaction;
	return window - (c?.modelOverrides?.[model]?.reserveTokens ?? c?.reserveTokens ?? 16_384);
};

/** Effective compaction point: `limit` (150k), or pi's own point when the window puts that lower. */
export const compactionPoint = (settings: Settings, model: string, window: number, limit = COMPACT_AT) =>
	Math.min(limit, piCompactionPoint(settings, model, window));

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
