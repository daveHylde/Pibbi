/**
 * Wrap assistant replies at 75 columns (or the terminal width, if narrower) for
 * easier reading. Display-only: inserts newlines into the Markdown, which Pi's
 * renderer keeps as line breaks. Continuation lines keep the blockquote and get
 * a hanging indent under list markers and status marks (see status-icons.ts).
 * Code blocks, tables, headings, and inline code/link URLs are never split.
 * Centering lives in tool-rows (shared icon column + center).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

const MAX = 75;
// indent/quote | list marker | status mark, raw or already swapped to an icon
const PREFIX =
	/^((?:[ \t]*>)*[ \t]*)((?:[-*+]|\d+[.)])[ \t]+)?((?:[✔ℹ✘➜]\uFE0F?[ \t]+)|(?:\x1b\[\d+m[\u{f0000}-\u{fffff}]\x1b\[39m \u00a0))?/u;
const SKIP = /^\s*(?:#|\||<|```|~~~|$)/;

// Split at plain spaces outside inline code spans and link URLs.
function words(text: string): string[] {
	const out: string[] = [];
	let cur = "";
	let tick = 0; // open code span's backtick run length
	let paren = 0; // depth inside a link URL "](...)"
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "`") {
			let n = 1;
			while (text[i + n] === "`") n++;
			if (!tick) tick = n;
			else if (tick === n) tick = 0;
			cur += text.slice(i, i + n);
			i += n - 1;
			continue;
		}
		if (!tick) {
			if (c === "(" && (paren || text[i - 1] === "]")) paren++;
			else if (c === ")" && paren) paren--;
		}
		if (c === " " && !tick && !paren) {
			if (cur) out.push(cur);
			cur = "";
		} else cur += c;
	}
	if (cur) out.push(cur);
	return out;
}

function wrapLine(line: string, width: number): string {
	if (visibleWidth(line) <= width || SKIP.test(line)) return line;
	const [head, quote, list = "", mark = ""] = line.match(PREFIX)!;
	const hang = quote + " ".repeat(visibleWidth(list)) + (mark ? "   " : "");
	const budget = width - visibleWidth(hang);
	const lines: string[] = [];
	let cur = "";
	let curWidth = 0;
	for (const w of words(line.slice(head.length))) {
		const ww = visibleWidth(w);
		if (cur && curWidth + 1 + ww > budget) {
			lines.push(cur);
			cur = w;
			curWidth = ww;
		} else {
			cur = cur ? `${cur} ${w}` : w;
			curWidth += (curWidth ? 1 : 0) + ww;
		}
	}
	if (cur) lines.push(cur);
	return lines.map((l, i) => (i ? hang : head) + l).join("\n");
}

export function wrap(markdown: string, width: number): string {
	let fence = false;
	return markdown
		.split("\n")
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) fence = !fence;
			return fence ? line : wrapLine(line, width);
		})
		.join("\n");
}

export default function (pi: ExtensionAPI) {
	pi.registerMarkdownTransformer((markdown, { availableWidth }) => wrap(markdown, Math.min(MAX, availableWidth)), {
		messageTypes: ["assistant"],
	});
}
