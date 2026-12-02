import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { cardBand } from "./option-marker.ts";

/** SGR sequences only: enough to tell a rule row from a row of text. */
const ANSI = /\x1b\[[0-9;]*m/g;
/** A rule row is box-drawing horizontals and blanks, nothing else. */
const RULE_ONLY = /^[\u2500\s]+$/u;

function isRuleRow(row: string): boolean {
	const plain = row.replace(ANSI, "");
	return plain.includes("\u2500") && RULE_ONLY.test(plain);
}

/**
 * Pibbi fork: lay the card's rows into the band.
 *
 * The dialog renders into the Pibbi column — icon column plus the 75-cell center, the
 * width reply text uses — and this pads it out to the terminal's full width. Two
 * consequences, both intended: the card reads as a band across the screen like Pi's dock
 * instead of a 78-cell slab floating mid-page, and every line of its text still starts at
 * the transcript's column, with the leftover columns as padding.
 *
 * The dialog's rules are the exception: a rule that stopped at the text column would cut
 * the page in half, so the rule rows are redrawn at full width. The dialog keeps drawing
 * one (the opening rule); the dock's own rule closes the band.
 */
export function frameBand(lines: readonly string[], columns: number, rule: (width: number) => string): string[] {
	const { width, padLeft, inner } = cardBand(columns);
	const pad = " ".repeat(padLeft);
	return lines.map((line) => {
		if (isRuleRow(line)) return rule(width);
		const body = truncateToWidth(line, inner, "");
		return pad + body + " ".repeat(Math.max(0, width - padLeft - visibleWidth(body)));
	});
}
