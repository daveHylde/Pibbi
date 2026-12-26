/**
 * What the merge train and the ready gate ask that no `forge` command covers: on Gitea a pull request's files, in
 * GitHub's shape (forge-api.ts routes to it).
 */
import type { Api } from "./forge-gitea.ts";

/**
 * A pull request's files with what GitHub's REST API says of each and Gitea's does not: the hunks, and the blob for a
 * file without any. Both come from the diff, which lists the files in the same order.
 */
export function files(api: Api, repo: string, number: string): unknown[] {
	const listed = [...api.all(`/repos/${repo}/pulls/${number}/files`)];
	const sections = api.text(`/repos/${repo}/pulls/${number}.diff`).split(/^(?=diff --git )/m).filter(Boolean);
	if (sections.length !== listed.length) throw new Error(`#${number}: its diff has ${sections.length} files, its file list ${listed.length}`); // coverage-ignore: one diff gives both; a mismatch would give a file another's hunks
	return listed.map((f, i) => {
		const hunks = sections[i].search(/^@@/m);
		return {
			filename: f.filename,
			previous_filename: f.previous_filename || undefined,
			status: f.status,
			sha: /^index [0-9a-f]+\.\.([0-9a-f]+)/m.exec(sections[i])?.[1] ?? "",
			...(hunks >= 0 && { patch: sections[i].slice(hunks).replace(/\n$/, "") }),
		};
	});
}
