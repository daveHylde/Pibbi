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

/** A top-level bullet's title: its first bold run, after a `**Breaking:**` tag. */
const entryTitle = (line: string) => line.replace(/^- \*\*Breaking:\*\* /, "- ").match(/^- \*\*(.+?)\*\*/)?.[1];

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
