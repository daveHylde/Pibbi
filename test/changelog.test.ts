/**
 * A change writes its entry in `changelog.d/`, but CHANGELOG.md still merges with `merge=union`
 * (.gitattributes) for a branch that edits it: a local merge never conflicts, yet keeps both
 * sides of an entry one branch rewrote, so the old and the new text end up as two entries with
 * one title. No release section may repeat an entry title.
 * Nor may a blank line split one section's bullets: reviewers flagged both by hand.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { blankLinesBetweenBullets, entryTitles } from "../scripts/lib/changelog.ts";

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
