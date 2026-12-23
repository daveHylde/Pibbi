#!/usr/bin/env -S node --experimental-strip-types
/**
 * Fails when a line this branch adds under CHANGELOG's `## [Unreleased]` says "Verified by
 * `test/….test.ts`" but the branch leaves that test unchanged: the named test then proves
 * nothing about this change. A name the entry of the same title already gave at the fork point
 * passes while that test file still exists, so correcting an older entry keeps its true
 * references. Also fails a blank line inside an Unreleased bullet list and an Unreleased entry
 * title that appears twice. Reviewers flagged all three by hand.
 *
 *   changelog-verified.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { addedLines, changedFiles, fileAt, filesAt, forkPoint } from "./lib/added-lines.ts";
import { blankLinesBetweenBullets, FRAGMENT_DIR, fragmentProblems, fragmentsIn, isFragment, repeatedTitles, sortFragments, titleOfEachLine } from "./lib/changelog.ts";

const VERIFIED = /Verified by (.*?)(?:\.\s|\.$|$)/;
const TEST_PATH = /`([^`\s]+\.test\.[cm]?[jt]s)`/g;

const namedTests = (text: string) => [...(VERIFIED.exec(text)?.[1] ?? "").matchAll(TEST_PATH)].map(([, test]) => test);

/** The `## [Unreleased]` section from its heading on, and the 1-based line of that heading (0 without one). */
function unreleased(changelog: string): { start: number; section: string[] } {
	const lines = changelog.split("\n");
	const start = lines.indexOf("## [Unreleased]") + 1;
	const next = lines.findIndex((l, i) => i >= start && l.startsWith("## "));
	return { start, section: start ? lines.slice(start - 1, next === -1 ? lines.length : next) : [] };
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
			return lines.flatMap((text, i) => (beforeTitles[i] ? namedTests(text).map((test) => `${beforeTitles[i]}\n${test}`) : []));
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
	for (const { file, line, text } of addedLines(fork.root, fork.base, (f) => f === "CHANGELOG.md" || isFragment(f))) {
		let title: string | undefined;
		if (file !== "CHANGELOG.md") title = fragmentTitles.get(file)![line - 1];
		else if (start === 0 || line <= start || line >= start + section.length) continue;
		else title = titles[line - start];
		for (const test of namedTests(text))
			if (!changed.has(test) && !(namedBefore.has(`${title}\n${test}`) && existsSync(join(fork.root, test)))) problems.push(`${file}:${line}: says Verified by \`${test}\`, but this branch does not change that test`);
	}
	return { code: problems.length ? 1 : 0, messages: problems };
}

if (import.meta.main) {
	const { code, messages } = changelogVerified(process.cwd());
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
