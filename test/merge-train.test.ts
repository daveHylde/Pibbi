import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";

// The merge-train skill's script, driven against a fake gh and herdr; the cases are bash, in merge-train.cases.sh.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRAIN = path.resolve(HERE, "../skills/pibbi/merge-train/merge-train.sh");
const CASES = path.join(HERE, "merge-train.cases.sh");
const names = [...fs.readFileSync(CASES, "utf8").matchAll(/^(test_\w+)\(\) \{$/gm)].map((m) => m[1]);

test("merge-train cases are found", () => expect(names.length).toBe(11));

for (const name of names) {
	test(name.slice(5).replaceAll("_", " "), () => {
		const T = fs.mkdtempSync(path.join(os.tmpdir(), "merge-train-"));
		try {
			const result = spawnSync("bash", ["-c", `set -u; . "$CASES"; ${name}`], {
				env: { ...process.env, T, TRAIN, CASES },
				encoding: "utf8",
			});
			expect(result.stderr).toBe("");
			expect(result.status).toBe(0);
		} finally {
			fs.rmSync(T, { recursive: true, force: true });
		}
	});
}
