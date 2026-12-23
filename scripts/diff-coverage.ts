#!/usr/bin/env -S node --experimental-strip-types
/**
 * Fails when a line this branch adds under extensions/, scripts/, tingfinn/ (Go) or vendor/ never
 * ran in the test suite, so a guard no test reaches is caught before review. `npm run check:diff`
 * runs the tests with `--experimental-test-coverage --test-reporter=lcov` and, when Go is installed,
 * `go test -coverprofile` in tingfinn/, and passes both files:
 *
 *   diff-coverage.ts <lcov.info> [go.cover]
 *
 * Without the Go profile tingfinn/ lines are not judged. A vendor/ file is judged only when the
 * tests load it (a patch in a file no test loads cannot be told from untouched upstream code).
 * Node's coverage follows the node processes a test spawns, so a script a test runs counts too.
 * It counts blocks, so an untaken `if` body is caught; an untaken ternary arm or `&&` operand is
 * not (a coding-standards item). A changed file no test loads fails as a whole. Tests are not judged.
 * Go 1.24 and 1.27 bound a block differently (1.24 at its braces, 1.27 at its statements), so for
 * both a `{` or `case x:` that ends its line (a `//` comment aside) is not part of the block, and an
 * added Go line that holds no statement (only brackets, commas and semicolons, or `} else {`, with or
 * without a `//` comment) is not judged.
 * Opt out per line with a trailing `// coverage-ignore: <reason>` (the reason is required).
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { addedLines, forkPoint } from "./lib/added-lines.ts";

const JUDGED = /^((extensions|scripts|vendor)\/.*\.(m?[jt]s|cjs)|tingfinn\/.*\.go)$/;
const NOT_JUDGED = /\.test\.[cm]?[jt]s$|_test\.go$|^(extensions|scripts)\/(.*\/)?(vendor|dist)\//;
const IGNORE = /\/\/\s*coverage-ignore:\s*\S/;
const GO_NO_STATEMENT = /^\s*([{}()[\],;\s]*|\}\s*else\s*\{)\s*(\/\/.*)?$/;

export function diffCoverage(args: string[], cwd: string): { code: number; messages: string[] } {
	if (args.length < 1 || args.length > 2) return { code: 2, messages: ["Usage: diff-coverage.ts <lcov.info> [go.cover]"] };
	const fork = forkPoint(cwd);
	if (!fork) return { code: 0, messages: [] };
	let report: string;
	try {
		report = readFileSync(args[0], "utf8");
	} catch {
		return { code: 1, messages: [`diff-coverage: cannot read ${args[0]}; run the tests with coverage first`] };
	}
	const hits = parseLcov(report, fork.root);
	const goProfile = args[1] && existsSync(args[1]) ? readFileSync(args[1], "utf8") : null;
	if (goProfile) parseGoCover(goProfile, fork.root, hits);
	const byFile = new Map<string, { line: number; text: string }[]>();
	const keep = (f: string) => JUDGED.test(f) && !NOT_JUDGED.test(f) && (!f.endsWith(".go") || goProfile !== null);
	for (const { file, line, text } of addedLines(fork.root, fork.base, keep))
		if (text.trim() && !IGNORE.test(text) && !(file.endsWith(".go") && GO_NO_STATEMENT.test(text))) byFile.set(file, [...(byFile.get(file) ?? []), { line, text }]);

	const problems: string[] = [];
	for (const [file, lines] of byFile) {
		const counts = hits.get(file);
		if (!counts && file.startsWith("vendor/")) continue;
		if (!counts) {
			problems.push(`${file}:${lines[0].line}: no test imports or runs this file (${lines.length} added lines)`);
			continue;
		}
		for (const { line, text } of lines) if (counts.get(line) === 0) problems.push(`${file}:${line}: no test reaches this line: ${text.trim()}`);
	}
	if (problems.length)
		problems.push(
			`${problems.length} added line(s) under extensions/, scripts/, tingfinn/ or vendor/ that no test runs. Add a test that reaches each, or end the line with "// coverage-ignore: <reason>" (scripts/diff-coverage.ts).`,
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

/**
 * Adds a `go test -coverprofile` file (`<module>/<path>.go:<l>.<c>,<l>.<c> <stmts> <count>`) to
 * `hits`: every line of a block takes the block's count, the highest where blocks share a line.
 * A block starting at a `{` or after a `case x:` that ends its line counts from the next line. The module path
 * maps to tingfinn/ in the repo.
 */
function parseGoCover(profile: string, root: string, hits: Map<string, Map<number, number>>) {
	const module = /^module\s+(\S+)/m.exec(readFileSync(join(root, "tingfinn/go.mod"), "utf8"))?.[1] ?? "";
	const sources = new Map<string, string[]>();
	for (const entry of profile.split("\n")) {
		const m = /^(.+\.go):(\d+)\.(\d+),(\d+)\.\d+ \d+ (\d+)$/.exec(entry);
		if (!m || !m[1].startsWith(`${module}/`)) continue;
		const file = `tingfinn/${m[1].slice(module.length + 1)}`;
		const counts = hits.get(file) ?? hits.set(file, new Map()).get(file)!;
		const source = sources.get(file) ?? sources.set(file, readFileSync(join(root, file), "utf8").split("\n")).get(file)!;
		const [start, column, end, count] = m.slice(2).map(Number);
		// The profile's columns count bytes.
		const opening = /^\{?\s*(\/\/.*)?$/.test(Buffer.from(source[start - 1]).subarray(column - 1).toString());
		for (let line = opening ? start + 1 : start; line <= end; line++) counts.set(line, Math.max(counts.get(line) ?? 0, count));
	}
}

if (import.meta.main) {
	const { code, messages } = diffCoverage(process.argv.slice(2), process.cwd());
	for (const message of messages) console.error(message);
	process.exitCode = code;
}
