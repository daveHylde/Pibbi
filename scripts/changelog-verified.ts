#!/usr/bin/env -S node --experimental-strip-types
/**
 * Fails when a CHANGELOG entry this branch adds under `## [Unreleased]` says "Verified by
 * `test/….test.ts`" but the branch leaves that test unchanged: the named test then proves
 * nothing about this change. Also fails a blank line inside an Unreleased bullet list and an
 * Unreleased entry title that appears twice. Reviewers flagged all three by hand.
 *
 *   changelog-verified.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { addedLines, changedFiles, forkPoint } from "./lib/added-lines.ts";
import { blankLinesBetweenBullets, entryTitles } from "./lib/changelog.ts";

const VERIFIED = /Verified by (.*?)(?:\.\s|\.$|$)/;
const TEST_PATH = /`([^`\s]+\.test\.[cm]?[jt]s)`/g;

export function changelogVerified(cwd: string): { code: number; messages: string[] } {
	const fork = forkPoint(cwd);
	if (!fork) return { code: 0, messages: [] };
	const lines = readFileSync(join(fork.root, "CHANGELOG.md"), "utf8").split("\n");
	const start = lines.indexOf("## [Unreleased]") + 1;
	const next = lines.findIndex((l, i) => i >= start && l.startsWith("## "));
	const end = next === -1 ? lines.length : next;
	const changed = changedFiles(fork.root, fork.base);
	const problems: string[] = [];
	if (start > 0) {
		const section = lines.slice(start - 1, end).join("\n");
		for (const n of blankLinesBetweenBullets(section)) problems.push(`CHANGELOG.md:${start - 1 + n}: blank line inside a bullet list; delete it`);
		for (const titles of entryTitles(section).values())
			for (const t of new Set(titles.filter((x, i) => titles.indexOf(x) !== i)))
				problems.push(`CHANGELOG.md: [Unreleased] repeats the entry "${t}"; keep the current one and delete the stale copy`);
	}
	for (const { line, text } of addedLines(fork.root, fork.base, (f) => f === "CHANGELOG.md")) {
		if (start === 0 || line <= start || line > end) continue;
		const sentence = VERIFIED.exec(text)?.[1] ?? "";
		for (const [, test] of sentence.matchAll(TEST_PATH))
			if (!changed.has(test)) problems.push(`CHANGELOG.md:${line}: says Verified by \`${test}\`, but this branch does not change that test`);
	}
	return { code: problems.length ? 1 : 0, messages: problems };
}

if (import.meta.main) {
	const { code, messages } = changelogVerified(process.cwd());
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
