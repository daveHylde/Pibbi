/**
 * No two files in one ADR directory share a number, which domain-modeling's ADR-FORMAT.md
 * § Numbering asks a repo with ADRs to check: parallel specs took the same one (#358).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

/** The files git sees in `root`, less those gone from disk: an ADR renamed but not staged is still listed under its old name. */
function repoFiles(root: string): string[] {
	return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
		.split("\n")
		.filter((file) => file && existsSync(path.join(root, file)));
}

test("an ADR renamed but not staged counts once, under its new name", () => {
	const root = mkdtempSync(path.join(tmpdir(), "pibbi-adr-"));
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		mkdirSync(path.join(root, "docs/adr"), { recursive: true });
		writeFileSync(path.join(root, "docs/adr/0001-a.md"), "");
		execFileSync("git", ["add", "-A"], { cwd: root });
		renameSync(path.join(root, "docs/adr/0001-a.md"), path.join(root, "docs/adr/0001-b.md"));
		assert.deepEqual(repoFiles(root), ["docs/adr/0001-b.md"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("no two ADRs in one directory share a number", () => {
	const files = repoFiles(ROOT);
	assert.ok(files.some((file) => file.startsWith("docs/adr/")), "docs/adr/ is listed");
	assert.deepEqual(sharedNumbers(files), []);
});
