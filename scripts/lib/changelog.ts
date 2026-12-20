/** Entry titles per `## ` section: the first bold run of a top-level bullet, after a `**Breaking:**` tag. */
export function entryTitles(changelog: string): Map<string, string[]> {
	const sections = new Map<string, string[]>();
	let titles: string[] | undefined;
	for (const line of changelog.split("\n")) {
		if (line.startsWith("## ")) sections.set(line, (titles = []));
		const title = line.replace(/^- \*\*Breaking:\*\* /, "- ").match(/^- \*\*(.+?)\*\*/)?.[1];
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
