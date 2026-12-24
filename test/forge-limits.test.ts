import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// A wait without a limit hangs a whole CI run without saying where. The Gitea helper and the forge tests have none.
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Each call of `names` in `source`, up to its closing parenthesis. */
function calls(source: string, names: RegExp): string[] {
	return [...source.matchAll(names)].map((match) => {
		let depth = 0;
		for (let i = match.index + match[0].length - 1; ; i++) {
			if (source[i] === "(") depth++;
			else if (source[i] === ")" && --depth === 0) return source.slice(match.index, i + 1);
		}
	});
}

test("every process and request the Gitea helper and the forge tests wait for has a time limit", () => {
	const files = fs.readdirSync(HERE).filter((f) => /^(gitea\.ts|forge.*\.test\.ts)$/.test(f) && f !== "forge-limits.test.ts");
	const unlimited = files.flatMap((file) =>
		calls(fs.readFileSync(path.join(HERE, file), "utf8"), /\b(spawnSync|execFileSync|fetch)\(/g)
			.filter((call) => !/\btimeout\b|AbortSignal\.timeout/.test(call))
			.map((call) => `${file}: ${call.split("\n")[0]}`),
	);
	assert.deepEqual(unlimited, []);
});
