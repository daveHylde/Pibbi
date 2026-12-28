import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The `heavy` slot command on `path`: the first executable file of that name in an absolute entry. */
export function findHeavy(path: string | undefined): string | undefined {
	for (const dir of (path ?? "").split(":").filter(isAbsolute)) {
		const file = join(dir, "heavy");
		try {
			accessSync(file, constants.X_OK);
			if (statSync(file).isFile()) return file;
		} catch {
			// Not here, or not executable.
		}
	}
	return undefined;
}

export const HEAVY_REFUSAL = "not run: tests take one heavy slot, else each Gitea test queues a job of its own. Put `heavy` in front of the whole command, e.g. `heavy npm run check:diff`.";

/** Whether this test run must be put under `heavy` before it starts any job. */
export const outsideHeavy = (env: NodeJS.ProcessEnv = process.env): boolean => !env.HEAVY_SLOT && !env.CI && findHeavy(env.PATH) !== undefined;
