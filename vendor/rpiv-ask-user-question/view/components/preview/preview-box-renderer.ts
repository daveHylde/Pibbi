import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g;
const ANSI_OSC8_RE = /\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const FENCE_MARKER_RE = /^`{3}/;

/** Top + bottom border rows consumed by `renderBorderedBox`. */
export const BORDER_VERTICAL_OVERHEAD = 2;
/** Left + right vertical bar columns (`│ ... │`) consumed by `renderBorderedBox`. */
export const BORDER_HORIZONTAL_OVERHEAD = 2;
/** Inner horizontal padding (1 col) between each border bar and content area. */
export const BORDER_INNER_PADDING_HORIZONTAL = 1;

/**
 * Drops fenced-code-block marker lines (` ``` ` opener/closer) from rendered markdown.
 * pi-tui's Markdown emits literal opening ` ```lang ` and closing ` ``` ` lines around
 * code blocks; this strip leaves only the highlighted code body. Inline code
 * (`codespan`) is unaffected — pi-tui already renders it without backticks.
 */
export function stripFenceMarkers(lines: readonly string[]): string[] {
	return lines.filter((line) => {
		const clean = line.replace(ANSI_SGR_RE, "").replace(ANSI_OSC8_RE, "");
		return !FENCE_MARKER_RE.test(clean);
	});
}

/**
 * Wraps `lines` in a 4-sided ASCII border with 1 col of inner horizontal padding.
 * Layout per content row: `│` + ` ` + content padded to `contentInner` + ` ` + `│`,
 * where `contentInner = width - BORDER_HORIZONTAL_OVERHEAD - 2 * BORDER_INNER_PADDING_HORIZONTAL`.
 * Top/bottom dash runs span corner-to-corner (`width - BORDER_HORIZONTAL_OVERHEAD`). When
 * `hidden > 0`, the bottom-row dash run is replaced with ` ✂ ── N lines hidden ── ` (corners stay).
 */
export function renderBorderedBox(
	lines: readonly string[],
	width: number,
	colorFn: (s: string) => string,
	hidden = 0,
): string[] {
	const dashSpan = Math.max(1, width - BORDER_HORIZONTAL_OVERHEAD);
	const contentInner = Math.max(1, dashSpan - 2 * BORDER_INNER_PADDING_HORIZONTAL);
	const pad = " ".repeat(BORDER_INNER_PADDING_HORIZONTAL);
	const top = colorFn(`┌${"─".repeat(dashSpan)}┐`);
	const out: string[] = [top];
	for (const line of lines) {
		const padded = truncateToWidth(line, contentInner, "", true);
		out.push(`${colorFn("│")}${pad}${padded}${pad}${colorFn("│")}`);
	}
	if (hidden > 0) {
		const indicator = ` ✂ ── ${hidden} lines hidden ── `;
		const space = dashSpan - indicator.length;
		const leftFill = "─".repeat(Math.max(0, Math.floor(space / 2)));
		const rightFill = "─".repeat(Math.max(0, dashSpan - leftFill.length - indicator.length));
		out.push(colorFn(`└${leftFill}${indicator}${rightFill}┘`));
	} else {
		out.push(colorFn(`└${"─".repeat(dashSpan)}┘`));
	}
	return out;
}

/**
 * Compute box dimensions from the column the box sits in. Pure of args.
 *
 * Pibbi fork: upstream sized the box to its widest rendered line (`max(minWidth,
 * widest) + 4`, capped at the column) so it hugged its content — under a full-width
 * band that left a ragged right edge, and every line of pi-tui's `Markdown.render`
 * is padded to `width` anyway. The box spans the column it is given.
 */
export function computeBoxDimensions(
	maxInnerWidth: number,
): { innerWidth: number; boxWidth: number } {
	const innerWidth = Math.max(0, maxInnerWidth);
	const boxWidth = innerWidth + BORDER_HORIZONTAL_OVERHEAD + 2 * BORDER_INNER_PADDING_HORIZONTAL;
	return { innerWidth, boxWidth };
}
