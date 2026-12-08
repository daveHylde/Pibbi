/**
 * Pibbi is provider-agnostic: no Pibbi-owned file names Claude.
 *
 * Third-party code is not Pibbi's to edit, so the check skips it: Matt Pocock's
 * skill snapshot (and the `prompts/` templates that repeat its descriptions),
 * the third-party trees under `vendor/` (see THIRD-PARTY.md), and history that
 * records what once shipped (CHANGELOG, specs and work-in-progress notes).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "test/provider-agnostic.test.ts";

/** Skills Pibbi wrote itself; every other skill under these suites is Pocock's snapshot. */
const PIBBI_SKILLS = new Set(["auto-handoff", "shippediduda", "catch", "spec-branch", "context7-mcp"]);
const POCOCK_SUITES = /^skills\/(engineering|productivity|misc|in-progress)\/([^/]+)/;
/** Vendored trees that are Pibbi's own code; the rest of `vendor/` is third-party. */
const PIBBI_VENDOR = new Set(["pi-lsp", "pi-dap"]);
const HISTORY = /^(CHANGELOG\.md$|docs\/(specs|wip)\/)/;

function pocockSkill(file: string): string | undefined {
	const match = POCOCK_SUITES.exec(file);
	if (!match || PIBBI_SKILLS.has(match[2])) return undefined;
	return match[2];
}

function pibbiOwned(file: string, pocockSkills: Set<string>): boolean {
	if (file === SELF || HISTORY.test(file)) return false;
	if (file === "skills/LICENSE" || pocockSkill(file) !== undefined) return false;
	const prompt = /^prompts\/([^/]+)\.md$/.exec(file);
	if (prompt && pocockSkills.has(prompt[1])) return false;
	const vendored = /^vendor\/([^/]+)\//.exec(file);
	if (vendored && !PIBBI_VENDOR.has(vendored[1])) return false;
	return true;
}

test("no Pibbi-owned file names Claude", () => {
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
		cwd: ROOT,
		encoding: "utf8",
	})
		.split("\n")
		.filter((file) => file !== "" && fs.existsSync(path.join(ROOT, file)));
	const pocockSkills = new Set(files.map(pocockSkill).filter((name): name is string => name !== undefined));
	const offenders = files
		.filter((file) => pibbiOwned(file, pocockSkills))
		.filter((file) => /claude/i.test(file) || /claude/i.test(fs.readFileSync(path.join(ROOT, file), "latin1")));
	expect(offenders).toEqual([]);
});
