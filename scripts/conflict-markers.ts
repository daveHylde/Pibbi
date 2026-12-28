import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Tracked working-tree lines that open or close a git conflict, as git grep's file:line: text. */
export function conflictMarkers(cwd = process.cwd()): string {
	const r = spawnSync("git", ["grep", "-nI", "-E", "^(<<<<<<< |>>>>>>> )", "--", "."], { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
	if (r.status === 1) return "";
	if (r.status !== 0) throw new Error(r.stderr.trim() || r.error?.message || "git grep exited " + r.status);
	return r.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	try {
		const markers = conflictMarkers();
		if (markers) {
			console.error(markers.trimEnd());
			process.exitCode = 1;
		}
	} catch (e) {
		console.error("conflict-markers: " + (e as Error).message);
		process.exitCode = 2;
	}
}
