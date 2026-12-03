/**
 * Pibbi status icons.
 *
 * The output-style rule asks the model to lead each reply line with a status
 * mark — ✔ done, ℹ be aware, ✘ not done, ➜ next action. Models cannot emit
 * Nerd Font private-use glyphs, so they write those plain Unicode marks and
 * this display-only Markdown transformer swaps them for the outlined-circle
 * Nerd Font icons, colored by status: green, yellow, red, blue.
 *
 * The swap is display-only: Pi renders the transformed Markdown, the session
 * and the model context keep the plain marks (so Claude Code, which has no
 * transformer hook, still shows them).
 *
 * Terminal requirements are the user's side and are documented in the README:
 * a Nerd Font is required, and a *Mono* Nerd Font is the portable choice
 * because it keeps private-use glyphs one cell wide, which is the width Pi
 * assumes here. No terminal-specific configuration ships — a terminal that
 * draws the icons two cells wide (Ghostty's `font-codepoint-map`, say) stays
 * the user's own tweak. Each icon is followed by one plain space, so with a
 * Mono Nerd Font the replacement keeps the original mark-and-space cell width
 * exactly.
 *
 * The active role decides whether icons render at all (`icons` in its
 * extension selection, see `role-config.ts`): a role that turns icons off gets
 * the plain marks back, exactly as a terminal without a Nerd Font shows them.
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
	"\u2714": "\x1b[32m\u{f05e1}\x1b[39m", // ✔ nf-md-check_circle_outline
	"\u2139": "\x1b[33m\u{f02fd}\x1b[39m", // ℹ nf-md-information_outline
	"\u2718": "\x1b[31m\u{f015a}\x1b[39m", // ✘ nf-md-close_circle_outline
	"\u279c": "\x1b[34m\u{f0057}\x1b[39m", // ➜ nf-md-arrow_right_circle_outline
};

/**
 * A mark that opens a line, optionally after list indentation and a bullet: the
 * output-style rule puts it there, so a mark inside a sentence or a table cell
 * is left alone. A variation selector after the mark is dropped with it.
 */
const STATUS_MARK = /^(\s*(?:[-*]\s+)?)([\u2714\u2139\u2718\u279c])\uFE0F? ?/gm;

/** Swap every status mark that opens a line for its icon. */
export function transformStatusMarks(markdown: string): string {
	return markdown.replace(STATUS_MARK, (_, lead: string, mark: string) => `${lead}${STATUS_ICONS[mark]} \u00a0`);
}

export default function statusIconsExtension(pi: PiLike): void {
	// Assistant replies only: a user's own paste of a status mark stays as typed.
	pi.registerMarkdownTransformer((markdown) => (iconsEnabled() ? transformStatusMarks(markdown) : markdown), {
		messageTypes: ["assistant"],
	});
}
