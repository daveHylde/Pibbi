#!/usr/bin/env -S node --experimental-strip-types
/**
 * Release step: moves CHANGELOG's `## [Unreleased]` entries and every `changelog.d/` fragment
 * into a new `## [<version>]` section, grouped by their `### ` headings, leaves an empty
 * `## [Unreleased]` and deletes the fragments. Refuses, changing nothing, a malformed version, a malformed or impossible
 * date, a version already there, a malformed fragment, a repeated entry title and a release
 * with nothing in it.
 *
 *   changelog-join.ts <version> [YYYY-MM-DD]     from the repo root; the date defaults to today (UTC)
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fragmentProblems, fragmentsIn, repeatedTitles, unreleased } from "./lib/changelog.ts";

/** The `### ` blocks of `texts` as one, identical headings merged in the order first met. */
function grouped(texts: string[]): string {
	const groups = new Map<string, string[]>();
	for (const block of texts.flatMap((text) => text.split(/^(?=### )/m))) {
		const [first, ...rest] = block.split("\n");
		const heading = first.startsWith("### ") ? first.trimEnd() : "";
		const body = (heading ? rest.join("\n") : block).replace(/^(\s*\n)+/, "").trimEnd();
		if (body) groups.set(heading, [...(groups.get(heading) ?? []), body]);
	}
	return [...groups].map(([heading, bodies]) => (heading ? `${heading}\n\n` : "") + bodies.join("\n")).join("\n\n");
}

export function changelogJoin(root: string, version: string, date: string): { code: number; messages: string[] } {
	const refuse = (...messages: string[]) => ({ code: 1, messages });
	if (!/^\d+\.\d+\.\d+$/.test(version)) return refuse(`"${version}" is not a version like 1.2.3`);
	// Date.parse rolls 02-30 over to March: only a real date prints back as it was written.
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(Date.parse(date) || 0).toISOString().slice(0, 10) !== date) return refuse(`"${date}" is not a date like 2026-01-31`);
	const path = join(root, "CHANGELOG.md");
	const lines = readFileSync(path, "utf8").split("\n");
	const { start, section } = unreleased(lines.join("\n"));
	if (!start) return refuse("CHANGELOG.md has no ## [Unreleased] section");
	if (lines.some((l) => l.startsWith(`## [${version}]`))) return refuse(`CHANGELOG.md already has [${version}]`);
	const fragments: [string, string][] = fragmentsIn(root).map((file) => [file, readFileSync(join(root, file), "utf8")]);
	const problems = [...fragments.flatMap(([file, text]) => fragmentProblems(file, text)), ...repeatedTitles([["CHANGELOG.md", section.join("\n")], ...fragments])];
	if (problems.length) return refuse(...problems);
	const entries = grouped([section.slice(1).join("\n"), ...fragments.map(([, text]) => text)]);
	if (!entries) return refuse("nothing to release: [Unreleased] is empty and changelog.d/ has no fragment");
	const released = lines.slice(start - 1 + section.length);
	const head = [...lines.slice(0, start), "", `## [${version}] - ${date}`, "", entries];
	writeFileSync(path, [...head, ...(released.length ? ["", ...released] : [""])].join("\n"));
	for (const [file] of fragments) rmSync(join(root, file));
	return { code: 0, messages: [] };
}

if (import.meta.main) {
	const [version, date = new Date().toISOString().slice(0, 10), ...extra] = process.argv.slice(2);
	const { code, messages } =
		version && !extra.length ? changelogJoin(process.cwd(), version, date) : { code: 2, messages: ["Usage: changelog-join.ts <version> [YYYY-MM-DD]"] };
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
