/** The message a squash merge gets, the same on both forges. */

const SKIPS = /[ \t]*(?:\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks:[ \t]*true)/gi;

/** `text` without what makes a forge skip CI for the commit that says it. */
export function withoutSkips(text: string): string {
	// Again until nothing is left: taking one out can join the halves of another.
	for (let before = ""; before !== text; ) {
		before = text;
		text = text.replace(SKIPS, "");
	}
	return text;
}

/**
 * The subject, an empty line and the commits' messages. The forge's own default quotes the commits as they are, so one
 * `[skip ci]` among them skips CI on the base branch. The body is never empty: that could ask for the default.
 */
export function squashMessage(pr: { number: number; title: string }, commits: { message: string; parents: unknown[] }[]): string {
	const own = commits.filter((c) => c.parents.length < 2).map((c) => withoutSkips(c.message).trim());
	const body = own.filter(Boolean).map((message) => `* ${message}`);
	return `${withoutSkips(pr.title).trim()} (#${pr.number})\n\n${body.join("\n\n") || `Pull request #${pr.number}`}`;
}
