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
