import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** One changelog fragment per change, `<issue>-<slug>.md`, joined into CHANGELOG.md at release. */
export const FRAGMENT_DIR = "changelog.d";

/** Whether the repo path is a fragment; the directory's README is not one. */
export const isFragment = (path: string) => /^changelog\.d\/[^/]+\.md$/.test(path) && path !== `${FRAGMENT_DIR}/README.md`;

const issueOf = (path: string) => Number(/^changelog\.d\/(\d+)/.exec(path)?.[1] ?? Infinity);

/** Fragment paths in the order a release takes them: by issue number, then file name. */
export const sortFragments = (paths: string[]) => paths.filter(isFragment).sort((a, b) => issueOf(a) - issueOf(b) || (a < b ? -1 : 1));

export function fragmentsIn(root: string): string[] {
	const dir = join(root, FRAGMENT_DIR);
	return existsSync(dir) ? sortFragments(readdirSync(dir).map((name) => `${FRAGMENT_DIR}/${name}`)) : [];
}

/** The `## [Unreleased]` section from its heading on, and the 1-based line of that heading (0 without one). */
export function unreleased(changelog: string): { start: number; section: string[] } {
	const lines = changelog.split("\n");
	const start = lines.indexOf("## [Unreleased]") + 1;
	const next = lines.findIndex((l, i) => i >= start && l.startsWith("## "));
	return { start, section: start ? lines.slice(start - 1, next === -1 ? lines.length : next) : [] };
}

/** A top-level bullet's title: its first bold run, after a `**Breaking:**` tag. */
export const entryTitle = (line: string) => line.replace(/^- \*\*Breaking:\*\* /, "- ").match(/^- \*\*(.+?)\*\*/)?.[1];

/** For each line, the title of the entry it sits in: its bullet and the indented or blank lines under it. */
export function titleOfEachLine(lines: string[]): (string | undefined)[] {
	let title: string | undefined;
	return lines.map((line) => {
		if (/^\S/.test(line)) title = entryTitle(line);
		return title;
	});
}

/** Entry titles per `## ` section. */
export function entryTitles(changelog: string): Map<string, string[]> {
	const sections = new Map<string, string[]>();
	let titles: string[] | undefined;
	for (const line of changelog.split("\n")) {
		if (line.startsWith("## ")) sections.set(line, (titles = []));
		const title = entryTitle(line);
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

/** Why `text` is no fragment, as `file[:line]: reason`; none when it is one. */
export function fragmentProblems(file: string, text: string): string[] {
	const lines = text.split("\n");
	const heading = lines.findIndex((l) => l.startsWith("### "));
	if (heading === -1) return [`${file}: no \`### \` heading`];
	const preamble = lines.findIndex((l, i) => i < heading && l.trim() !== "");
	const problems = preamble === -1 ? [] : [`${file}:${preamble + 1}: text before the first \`### \` heading`];
	lines.forEach((l, i) => {
		if (i > heading && /^##? /.test(l)) problems.push(`${file}:${i + 1}: only \`### \` headings belong in a fragment`);
	});
	const untitled = lines.flatMap((l, i) => (/^[-*+] /.test(l) && !entryTitle(l) ? [`${file}:${i + 1}: bullet without a bold title`] : []));
	problems.push(...untitled);
	if (!untitled.length && !lines.some(entryTitle)) problems.push(`${file}: no bullet with a bold title`);
	return problems;
}

/** Entry titles met a second time across `[file, text]` sources: the `[Unreleased]` section of CHANGELOG.md, then the fragments. */
export function repeatedTitles(sources: [string, string][]): string[] {
	const seen = new Map<string, string>();
	const problems = new Set<string>();
	for (const [file, text] of sources) {
		for (const title of text.split("\n").map(entryTitle)) {
			if (!title) continue;
			const other = seen.get(title);
			if (other === undefined) seen.set(title, file);
			else problems.add(`${file}: ${file === "CHANGELOG.md" ? `[Unreleased] repeats the entry "${title}"` : `repeats the entry "${title}" of ${other}`}; keep the current one and delete the stale copy`);
		}
	}
	return [...problems];
}
