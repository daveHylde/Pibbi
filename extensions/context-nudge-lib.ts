/** Context budget math for the context-nudge extension (pure, so it is unit-tested). */

/** Footer colour points: yellow from WARN, red from ALERT. */
export const WARN = 100_000;
export const ALERT = 125_000;
/** Growth before the next compaction, after one that failed or left too large a summary. */
export const STEP = 25_000;

/** Carried-over summary (about 30k tokens) above which compacting leaves too little room to work in. */
export const MAX_SUMMARY_CHARS = 65_000;
export const summaryTooLarge = (summary: string) => summary.length > MAX_SUMMARY_CHARS;

type Reserve = { reserveTokens?: number };
export type Settings = { compaction?: Reserve & { modelOverrides?: Record<string, Reserve> } };

/** Context size the extension compacts at, whatever the window. */
export const COMPACT_AT = 150_000;

/** Token count where pi itself auto-compacts `provider/modelId`: window − reserve, resolved like pi (override → default → 16384). */
export const piCompactionPoint = (settings: Settings, model: string, window: number) => {
	const c = settings.compaction;
	return window - (c?.modelOverrides?.[model]?.reserveTokens ?? c?.reserveTokens ?? 16_384);
};

/** Effective compaction point: 150k, or pi's own point when the window puts that lower. */
export const compactionPoint = (settings: Settings, model: string, window: number) =>
	Math.min(COMPACT_AT, piCompactionPoint(settings, model, window));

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
