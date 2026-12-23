/**
 * The applied records the board reads (tingfinn/internal/nilsson/applied.go): `<owner_repo>.applied.jsonl` beside the
 * repo's decisions file, one JSON object per line, only ever appended. The wizard writes one when an applying step's
 * verify has passed (index.ts).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Apply {
	issue: number;
	/** `staging` or `prod` (plan.ts refuses any other). */
	stage: string;
}

/**
 * Appends one record per apply of `repo` (owner/name) in the folder `dir`, unless `source` has recorded it; returns the file.
 * Throws, writing nothing, when `dir` has no decisions file for the repo: the board is on another machine.
 */
export function record(dir: string, repo: string, applies: Apply[], source: string): string {
	const file = join(dir, `${repo.replace(/\//g, "_")}.applied.jsonl`);
	const board = join(dir, `${repo.replace(/\//g, "_")}.decisions.json`);
	if (!existsSync(board)) throw new Error(`no board of ${repo} on this machine (${board} does not exist)`);
	let had: string[] = [];
	try {
		had = readFileSync(file, "utf8").split("\n");
	} catch (e) {
		if ((e as { code?: string }).code !== "ENOENT") throw e;
	}
	const key = (r: { issue?: number; stage?: string; source?: string }) => JSON.stringify([r.issue, r.stage, r.source]);
	const known = new Set(
		had.map((line) => {
			try {
				return key(JSON.parse(line));
			} catch {
				return ""; // the board skips it too
			}
		}),
	);
	const time = new Date().toISOString().replace(/\.\d+Z$/, "Z");
	for (const { issue, stage } of applies) {
		if (known.has(key({ issue, stage, source }))) continue;
		// one whole line in one write, so two writers at once keep both
		appendFileSync(file, `${JSON.stringify({ issue, stage, time, source })}\n`);
	}
	return file;
}
