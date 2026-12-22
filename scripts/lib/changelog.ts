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
