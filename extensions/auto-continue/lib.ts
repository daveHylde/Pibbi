/** Event: the session's provider account changed, so a wait for the old one's limit is over. */
export const ACCOUNT_SWITCHED = "pibbi:account-switched";

/** Errors worth waiting out. Billing/credit problems never fix themselves. */
export function isLimitError(msg: string): boolean {
	if (/insufficient|billing|balance|credit|payment|expired|invalid.*(key|token)/i.test(msg)) return false;
	return /rate.?limit|usage.?limit|too many requests|\b429\b|overloaded|quota|limit (will )?reset/i.test(msg);
}

/**
 * When the limit lifts, as epoch ms, or undefined if nothing says.
 * Sources, most trusted first: Anthropic unified-reset header, Retry-After, the error text.
 */
export function resetAt(headers: Record<string, string> | undefined, msg: string, now: number): number | undefined {
	const unified = Number(headers?.["anthropic-ratelimit-unified-reset"]);
	if (unified > 0) return unified * 1000;

	const ra = headers?.["retry-after"];
	if (ra) {
		const secs = Number(ra);
		if (Number.isFinite(secs)) return now + secs * 1000;
		const date = Date.parse(ra);
		if (Number.isFinite(date)) return date;
	}

	// "reset at 2026-08-12 17:11:22" / "resets at 2026-08-12T17:11:22Z"
	const iso = msg.match(/reset\w*\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i);
	if (iso) {
		const date = Date.parse(iso[1].replace(" ", "T"));
		if (Number.isFinite(date)) return date;
	}

	// "reset after 8s" / "try again in 5 minutes" / "resets in 2h"
	const rel = msg.match(/(?:reset\w*|again)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(s|sec|second|m|min|minute|h|hr|hour)s?\b/i);
	if (rel) {
		const unit = rel[2].toLowerCase()[0];
		return now + Number(rel[1]) * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : 1000);
	}
	return undefined;
}
