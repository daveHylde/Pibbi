/**
 * CHANGELOG.md merges with `merge=union` (.gitattributes), so concurrent branches never
 * conflict on it, but a merge keeps both sides of an entry one branch rewrote: the old and the
 * new text end up as two entries with one title. No release section may repeat an entry title.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** Entry titles per `## ` section: the first bold run of a top-level bullet, after a `**Breaking:**` tag. */
export function entryTitles(changelog: string): Map<string, string[]> {
	const sections = new Map<string, string[]>();
	let titles: string[] | undefined;
	for (const line of changelog.split("\n")) {
		if (line.startsWith("## ")) sections.set(line, (titles = []));
		const title = line.replace(/^- \*\*Breaking:\*\* /, "- ").match(/^- \*\*(.+?)\*\*/)?.[1];
		if (title && titles) titles.push(title);
	}
	return sections;
}

test("entryTitles keys on the bold title, skipping a Breaking tag", () => {
	const md = "## [Unreleased]\n\n### Changes\n\n- **A thing.** old text\n- **Breaking:** **B thing.** text\n  - **Nested.** not an entry\n- **A thing.** new text\n";
	assert.deepEqual([...entryTitles(md)], [["## [Unreleased]", ["A thing.", "B thing.", "A thing."]]]);
});

test("no CHANGELOG section repeats an entry title (a union-merge leftover)", () => {
	const md = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
	for (const [section, titles] of entryTitles(md)) {
		const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
		assert.deepEqual(dupes, [], `${section} repeats an entry; keep the current one and delete the stale copy`);
	}
});
