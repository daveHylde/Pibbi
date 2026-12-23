#!/usr/bin/env -S node --experimental-strip-types
/**
 * Checks the changelog entries not yet released: the fragments under `changelog.d/`, one per
 * change, and CHANGELOG's `## [Unreleased]`, which only keeps entries from before fragments.
 *
 * Fails a line this branch adds to either that names a test in a "Verified by `test/….test.ts`"
 * sentence, which may wrap over several lines, while the branch leaves that test unchanged: the
 * named test then proves nothing about this change. A
 * name the entry of the same title already gave at the fork point passes while that test file
 * still exists, so correcting an older entry keeps its true references. Also fails a new entry
 * title added straight to `[Unreleased]` (it belongs in a fragment), a malformed fragment, a
 * blank line inside a bullet list, and an entry title that appears twice across the two.
 * Reviewers flagged the first, the blank lines and the repeats by hand.
 *
 *   changelog-verified.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { addedLines, changedFiles, fileAt, filesAt, forkPoint } from "./lib/added-lines.ts";
import { blankLinesBetweenBullets, entryTitle, FRAGMENT_DIR, fragmentProblems, fragmentsIn, isFragment, repeatedTitles, sortFragments, titleOfEachLine, unreleased } from "./lib/changelog.ts";

// A sentence ends at its full stop, or at the next bullet, heading or blank line.
const VERIFIED = /Verified\s+by\b([\s\S]*?)(?=\.\s|\.$|\n[ \t]*(?:[-*+] |#{1,6} |\n|$)|$)/g;
const TEST_PATH = /`([^`\s]+\.test\.[cm]?[jt]s)`/g;

/** Each test a "Verified by" sentence in `lines` names, with the 1-based line that names it. */
function namedTests(lines: string[]): { test: string; line: number }[] {
	const text = lines.join("\n");
	return [...text.matchAll(VERIFIED)].flatMap((sentence) => {
		const start = sentence.index + sentence[0].length - sentence[1].length;
		return [...sentence[1].matchAll(TEST_PATH)].map((path) => ({ test: path[1], line: text.slice(0, start + path.index).split("\n").length }));
	});
}

export function changelogVerified(cwd: string): { code: number; messages: string[] } {
	const fork = forkPoint(cwd);
	if (!fork) return { code: 0, messages: [] };
	const { start, section } = unreleased(readFileSync(join(fork.root, "CHANGELOG.md"), "utf8"));
	const titles = titleOfEachLine(section);
	const before = unreleased(fileAt(fork.root, fork.base, "CHANGELOG.md") ?? "").section;
	const namedBefore = new Set(
		[before, ...sortFragments(filesAt(fork.root, fork.base, FRAGMENT_DIR)).map((file) => fileAt(fork.root, fork.base, file)!.split("\n"))].flatMap((lines) => {
			const beforeTitles = titleOfEachLine(lines);
			return namedTests(lines).flatMap(({ test, line }) => (beforeTitles[line - 1] ? [`${beforeTitles[line - 1]}\n${test}`] : []));
		}),
	);
	const fragments: [string, string][] = fragmentsIn(fork.root).map((file) => [file, readFileSync(join(fork.root, file), "utf8")]);
	const fragmentTitles = new Map(fragments.map(([file, text]) => [file, titleOfEachLine(text.split("\n"))]));
	const changed = changedFiles(fork.root, fork.base);
	const problems: string[] = [];
	const blankLines = (file: string, text: string, offset: number) => blankLinesBetweenBullets(text).map((n) => `${file}:${offset + n}: blank line inside a bullet list; delete it`);
	if (start > 0) problems.push(...blankLines("CHANGELOG.md", section.join("\n"), start - 1));
	for (const [file, text] of fragments) problems.push(...fragmentProblems(file, text), ...blankLines(file, text, 0));
	problems.push(...repeatedTitles([["CHANGELOG.md", section.join("\n")], ...fragments]));
	const entriesBefore = new Set(before.map(entryTitle));
	section.forEach((line, i) => {
		const title = entryTitle(line);
		if (title && !entriesBefore.has(title)) problems.push(`CHANGELOG.md:${start + i}: add the new entry "${title}" as a fragment under changelog.d/ (changelog.d/README.md), not to [Unreleased]`);
	});
	const named = new Map(fragments.map(([file, text]) => [file, namedTests(text.split("\n"))]));
	named.set("CHANGELOG.md", namedTests(section).map(({ test, line }) => ({ test, line: start + line - 1 })));
	for (const { file, line } of addedLines(fork.root, fork.base, (f) => f === "CHANGELOG.md" || isFragment(f))) {
		const title = file === "CHANGELOG.md" ? titles[line - start] : fragmentTitles.get(file)![line - 1];
		for (const { test } of named.get(file)!.filter((n) => n.line === line))
			if (!changed.has(test) && !(namedBefore.has(`${title}\n${test}`) && existsSync(join(fork.root, test)))) problems.push(`${file}:${line}: says Verified by \`${test}\`, but this branch does not change that test`);
	}
	return { code: problems.length ? 1 : 0, messages: problems };
}

if (import.meta.main) {
	const { code, messages } = changelogVerified(process.cwd());
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
