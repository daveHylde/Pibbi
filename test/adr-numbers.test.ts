/**
 * No two files in one ADR directory share a number, which domain-modeling's ADR-FORMAT.md
 * § Numbering asks a repo with ADRs to check: parallel specs took the same one (#358).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The groups of files in one `adr/` directory whose leading numbers are equal. */
function sharedNumbers(files: string[]): string[][] {
	const byNumber = new Map<string, string[]>();
	for (const file of files) {
		const adr = /^((?:.*\/)?adr)\/(\d+)-[^/]*\.md$/.exec(file);
		if (!adr) continue;
		const key = `${adr[1]}/${Number(adr[2])}`;
		byNumber.set(key, [...(byNumber.get(key) ?? []), file]);
	}
	return [...byNumber.values()].filter((group) => group.length > 1);
}

test("sharedNumbers finds a clash within one ADR directory, not across two", () => {
	const files = ["docs/adr/0001-a.md", "docs/adr/0002-b.md", "docs/adr/002-c.md", "src/billing/docs/adr/0001-d.md"];
	assert.deepEqual(sharedNumbers(files), [["docs/adr/0002-b.md", "docs/adr/002-c.md"]]);
});

test("no two ADRs in one directory share a number", () => {
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
		.split("\n")
		.filter((file) => existsSync(path.join(ROOT, file))); // an ADR renamed but not staged is still listed under its old name
	assert.ok(files.some((file) => file.startsWith("docs/adr/")), "docs/adr/ is listed");
	assert.deepEqual(sharedNumbers(files), []);
});
