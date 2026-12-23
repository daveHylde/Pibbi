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
import { blankLinesBetweenBullets, entryTitles, FRAGMENT_DIR, fragmentsIn, isFragment, sortFragments, titleOfEachLine } from "./lib/changelog.ts";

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
	const fragments = new Map(fragmentsIn(fork.root).map((file) => [file, titleOfEachLine(readFileSync(join(fork.root, file), "utf8").split("\n"))]));
	const changed = changedFiles(fork.root, fork.base);
	const problems: string[] = [];
	if (start > 0) {
		const text = section.join("\n");
		for (const n of blankLinesBetweenBullets(text)) problems.push(`CHANGELOG.md:${start - 1 + n}: blank line inside a bullet list; delete it`);
		for (const found of entryTitles(text).values())
			for (const t of new Set(found.filter((x, i) => found.indexOf(x) !== i)))
				problems.push(`CHANGELOG.md: [Unreleased] repeats the entry "${t}"; keep the current one and delete the stale copy`);
	}
	for (const { file, line, text } of addedLines(fork.root, fork.base, (f) => f === "CHANGELOG.md" || isFragment(f))) {
		let title: string | undefined;
		if (file !== "CHANGELOG.md") title = fragments.get(file)![line - 1];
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
