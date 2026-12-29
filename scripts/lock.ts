import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/**
 * Runs `run` with no other holder of `file` in between: util-linux `flock` locks our open file until we close it.
 */
export function locked<T>(file: string, run: () => T): T {
	let lock: number;
	try {
		lock = openSync(file, "a");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
		lock = openSync(file, "r"); // flock needs no write access; another user may own the lock file
	}
	try {
		const flock = spawnSync("flock", ["-w", "30", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
		if (flock.status !== 0) throw new Error(`could not lock ${file}`);
		return run();
	} finally {
		closeSync(lock);
	}
}
