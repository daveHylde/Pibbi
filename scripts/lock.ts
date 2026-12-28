import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/**
 * Runs `run` with no other holder of `file` in between: util-linux `flock` locks our open file until we close it.
 * With `skip`, another holder means `run` is not run, and undefined at once.
 */
export function locked<T>(file: string, run: () => T, { skip = false } = {}): T {
	let lock: number;
	try {
		lock = openSync(file, "a");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
		lock = openSync(file, "r"); // flock needs no write access; another user may own the lock file
	}
	try {
		const flock = spawnSync("flock", skip ? ["-n", "3"] : ["-w", "30", "3"], { stdio: ["ignore", "ignore", "inherit", lock] });
		if (skip && flock.status === 1) return undefined as T;
		if (flock.status !== 0) throw new Error(`could not lock ${file}`);
		return run();
	} finally {
		closeSync(lock);
	}
}
