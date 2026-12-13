/**
 * Pibbi status icons.
 *
 * The output-style rule asks the model to lead each reply line with a status
 * mark — ✔ done, ℹ be aware, ✘ not done, ➜ session status and next agent step. Models cannot emit
 * Nerd Font private-use glyphs, so they write those plain Unicode marks and
 * this display-only Markdown transformer swaps them for the filled-circle
 * Nerd Font icons, colored by status: green, yellow, red, blue.
 *
 * Each mark line's head (its first sentence) renders bold. The lines under a
 * mark (its detail) render dimmed and hang under the head text. Pi's Markdown
 * has no dim, so the detail is wrapped in the ANSI dim sequence (`\x1b[2m` … `\x1b[22m`), the same passthrough the icon colors
 * use. The hang is three no-break spaces — the icon, its space and the
 * no-break space after it — because Pi's Markdown strips plain leading spaces.
 * Code fences pass through untouched.
 *
 * The swap is display-only: Pi renders the transformed Markdown, the session
 * and the model context keep the plain marks (so a harness without a
 * transformer hook still shows them).
 *
 * Terminal requirements are the user's side and are documented in the README:
 * a Nerd Font is required, and a *Mono* Nerd Font is the portable choice
 * because it keeps private-use glyphs one cell wide, which is the width Pi
 * assumes here. No terminal-specific configuration ships — a terminal that
 * draws the icons two cells wide (Ghostty's `font-codepoint-map`, say) stays
 * the user's own tweak.
 *
 * The active role decides whether icons render at all (`icons` in its
 * extension selection, see `role-config.ts`): a role that turns icons off gets
 * the plain marks back, exactly as a terminal without a Nerd Font shows them,
 * with no bold and no dim.
 *
 * The interfaces below mirror the host extension API this file uses
 * (`pi.registerMarkdownTransformer`, its `messageTypes` option) so the file
 * typechecks without the host package installed.
 */

import { iconsEnabled } from "./role-config.ts";

interface MarkdownTransformerOptions {
	/** Surfaces the transformer runs on. Default: user, assistant, thinking. */
	messageTypes: string[];
}

interface PiLike {
	registerMarkdownTransformer(transformer: (markdown: string) => string, options?: MarkdownTransformerOptions): void;
}

/** Status mark → colored Nerd Font icon. */
export const STATUS_ICONS: Record<string, string> = {
	"✔": "\x1b[32m\u{f05e0}\x1b[39m", // ✔ nf-md-check_circle
	"ℹ": "\x1b[33m\u{f02fc}\x1b[39m", // ℹ nf-md-information
	"✘": "\x1b[31m\u{f0159}\x1b[39m", // ✘ nf-md-close_circle
	"➜": "\x1b[34m\u{f0056}\x1b[39m", // ➜ nf-md-arrow_right_circle
};

/**
 * Blue information icon leading a reply that carries no status mark (a progress note). A reply with marks is a
 * final sitrep: its unmarked lead (the bottom line) renders as a ✔ line instead.
 */
export const NOTE_ICON = "\x1b[34m\u{f02fc}\x1b[39m";

/** Dim on / dim off (SGR 2 / SGR 22). */
export const DIM = "\x1b[2m";
export const DIM_OFF = "\x1b[22m";

/** Hanging indent under a mark: the icon, its space and a no-break space — three cells. */
export const MARK_HANG = "   ";

/**
 * A mark that opens a line, optionally after list indentation and a bullet: the
 * output-style rule puts it there, so a mark inside a sentence or a table cell
 * is left alone. A variation selector after the mark is dropped with it.
 */
const MARK_LINE = /^(\s*(?:[-*]\s+)?)([✔ℹ✘➜])️? ?(.*)$/;
const FENCE = /^\s*(```|~~~)/;
/** A Markdown block that starts at the margin (heading, table row, quote, list item): never detail. */
const BLOCK_LINE = /^(?:#{1,6}\s|\s{0,3}[|>]|[-*+]\s|\d+[.)]\s)/;
/** Prose for the note icon starts at the margin; indented lines are code or list continuations. */
const PROSE_LINE = /^\S/;
/** A thematic break: `---`, `***`, `___`. */
const RULE = /^([-*_])(\s*\1){2,}\s*$/;

/**
 * Split a mark line's text at its first sentence: the head runs to the first
 * `.`, `!` or `?` followed by a space or the end of the line; the rest is tail.
 */
export function splitHead(text: string): [head: string, tail: string] {
	const m = /^(.*?[.!?])(\s+.*)?$/.exec(text);
	return m ? [m[1]!, m[2] ?? ""] : [text, ""];
}

/** One detail line under a mark: dimmed, hanging under the head text. */
export function styleDetail(line: string): string {
	return `${MARK_HANG}${DIM}${line.trimStart()}${DIM_OFF}`;
}

/**
 * Style the Markdown: swap each line-leading status mark for its icon, bold the
 * head of that line, and dim the detail lines under it up to the next blank
 * line, fence or non-detail line.
 */
export function transformStatusMarks(markdown: string): string {
	const lines = markdown.split("\n");
	const { lead, marked } = scan(lines);
	if (lead >= 0 && marked) {
		lines[lead] = `✔ ${lines[lead]}`;
		return styleLines(lines).join("\n");
	}
	const out = styleLines(lines);
	if (lead >= 0) out[lead] = `${NOTE_ICON} \u00a0${out[lead]}`;
	return out.join("\n");
}

/** The first prose line before any mark (-1: none), and whether any line outside a fence carries a mark. */
function scan(lines: string[]): { lead: number; marked: boolean } {
	let fence = false;
	let lead = -1;
	let marked = false;
	lines.forEach((line, i) => {
		if (FENCE.test(line)) fence = !fence;
		else if (fence) return;
		else if (MARK_LINE.test(line)) marked = true;
		else if (lead < 0 && !marked && PROSE_LINE.test(line) && !BLOCK_LINE.test(line) && !RULE.test(line)) lead = i;
	});
	return { lead, marked };
}

/** Swap marks for icons, bold their heads and dim their detail, line for line. */
function styleLines(lines: string[]): string[] {
	const out: string[] = [];
	let fence = false;
	let detail = false; // inside the lines under a mark line
	for (const line of lines) {
		if (FENCE.test(line)) {
			fence = !fence;
			detail = false;
			out.push(line);
			continue;
		}
		if (fence) {
			out.push(line);
			continue;
		}
		const m = MARK_LINE.exec(line);
		if (m) {
			const [head, tail] = splitHead(m[3]!);
			const bold = head ? `**${head}**` : "";
			out.push(`${m[1]}${STATUS_ICONS[m[2]!]}  ${bold}${tail}`);
			detail = true;
		} else if (detail && line.trim() !== "" && !BLOCK_LINE.test(line)) {
			out.push(styleDetail(line));
		} else {
			detail = false;
			out.push(line);
		}
	}
	return out;
}

export default function statusIconsExtension(pi: PiLike): void {
	// Assistant replies only: a user's own paste of a status mark stays as typed.
	pi.registerMarkdownTransformer((markdown) => (iconsEnabled() ? transformStatusMarks(markdown) : markdown), {
		messageTypes: ["assistant"],
	});
}
