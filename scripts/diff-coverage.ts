#!/usr/bin/env -S node --experimental-strip-types
/**
 * Fails when a line this branch adds under extensions/ or scripts/ never ran in the test suite,
 * so a guard no test reaches is caught before review. `npm run check:diff` runs the tests with
 * `--experimental-test-coverage --test-reporter=lcov` and passes the lcov file:
 *
 *   diff-coverage.ts <lcov.info>
 *
 * Node's coverage follows the node processes a test spawns, so a script a test runs counts too.
 * It counts blocks, so an untaken `if` body is caught; an untaken ternary arm or `&&` operand is
 * not. A changed file no test loads fails as a whole. Tests and vendored code are not judged.
 * Opt out per line with a trailing `// coverage-ignore: <reason>` (the reason is required).
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { addedLines, forkPoint } from "./lib/added-lines.ts";

const JUDGED = /^(extensions|scripts)\/.*\.(m?[jt]s|cjs)$/;
const NOT_JUDGED = /\.test\.[cm]?[jt]s$|(^|\/)(vendor|dist)\//;
const IGNORE = /\/\/\s*coverage-ignore:\s*\S/;

export function diffCoverage(args: string[], cwd: string): { code: number; messages: string[] } {
	if (args.length !== 1) return { code: 2, messages: ["Usage: diff-coverage.ts <lcov.info>"] };
	const fork = forkPoint(cwd);
	if (!fork) return { code: 0, messages: [] };
	let report: string;
	try {
		report = readFileSync(args[0], "utf8");
	} catch {
		return { code: 1, messages: [`diff-coverage: cannot read ${args[0]}; run the tests with coverage first`] };
	}
	const hits = parseLcov(report, fork.root);
	const byFile = new Map<string, { line: number; text: string }[]>();
	for (const { file, line, text } of addedLines(fork.root, fork.base, (f) => JUDGED.test(f) && !NOT_JUDGED.test(f)))
		if (text.trim() && !IGNORE.test(text)) byFile.set(file, [...(byFile.get(file) ?? []), { line, text }]);

	const problems: string[] = [];
	for (const [file, lines] of byFile) {
		const counts = hits.get(file);
		if (!counts) {
			problems.push(`${file}:${lines[0].line}: no test imports or runs this file (${lines.length} added lines)`);
			continue;
		}
		for (const { line, text } of lines) if (counts.get(line) === 0) problems.push(`${file}:${line}: no test reaches this line: ${text.trim()}`);
	}
	if (problems.length)
		problems.push(
			`${problems.length} added line(s) under extensions/ or scripts/ that no test runs. Add a test that reaches each, or end the line with "// coverage-ignore: <reason>" (scripts/diff-coverage.ts).`,
		);
	return { code: problems.length ? 1 : 0, messages: problems };
}

/** `file → (line → hit count)`, lcov's SF paths made relative to the repo root. */
function parseLcov(report: string, root: string) {
	const hits = new Map<string, Map<number, number>>();
	let counts = new Map<number, number>();
	for (const entry of report.split("\n")) {
		if (entry.startsWith("SF:")) hits.set(relative(root, resolve(root, entry.slice(3))), (counts = new Map()));
		else if (entry.startsWith("DA:")) {
			const [line, count] = entry.slice(3).split(",").map(Number);
			counts.set(line, count);
		}
	}
	return hits;
}

if (import.meta.main) {
	const { code, messages } = diffCoverage(process.argv.slice(2), process.cwd());
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
