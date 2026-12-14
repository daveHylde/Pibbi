/**
 * CHANGELOG.md merges with `merge=union` (.gitattributes), so concurrent branches never
 * conflict on it, but a merge keeps both sides of an entry one branch rewrote: the old and the
 * new text end up as two entries with one title. No release section may repeat an entry title.
 * Nor may a blank line split one section's bullets: reviewers flagged both by hand.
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

/** 1-based numbers of blank lines that sit between two bullets of one list (after a bullet or its continuation). */
export function blankLinesBetweenBullets(changelog: string): number[] {
	const lines = changelog.split("\n");
	const found: number[] = [];
	lines.forEach((line, i) => {
		if (line === "" && /^(- |  )/.test(lines[i - 1] ?? "") && /^- /.test(lines[i + 1] ?? "")) found.push(i + 1);
	});
	return found;
}

test("blankLinesBetweenBullets finds a blank line inside a list, not around it", () => {
	const md = "### Changes\n\n- **A.** text\n  - nested\n\n- **B.** text\n\n### Fixes\n\n- **C.** text\n";
	assert.deepEqual(blankLinesBetweenBullets(md), [5]);
});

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

test("no CHANGELOG list has a blank line between its bullets", () => {
	const md = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
	assert.deepEqual(blankLinesBetweenBullets(md), [], "CHANGELOG.md lines that split a list; delete them");
});
