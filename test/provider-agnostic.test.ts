/**
 * Pibbi is provider-agnostic: no Pibbi-owned file names Claude.
 *
 * Third-party code is not Pibbi's to edit, so the check skips it: Matt Pocock's
 * skill snapshot (and the `prompts/` templates that repeat its descriptions),
 * the third-party trees under `vendor/` (see THIRD-PARTY.md), and history that
 * records what once shipped (CHANGELOG and its `changelog.d/` fragments, specs and work-in-progress notes).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "./expect.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "test/provider-agnostic.test.ts";

/** Skills Pibbi wrote itself, all in Pibbi's own suite; every skill under the Pocock suites is his snapshot. */
const PIBBI_SKILLS = new Set(["auto-handoff", "shippediduda", "catch", "spec-branch", "herr-nilsson", "spin-up-local", "stop-local", "merge-train"]);
const PIBBI_SUITE = "pibbi";
const POCOCK_SUITES = /^skills\/(engineering|productivity|misc|in-progress)\/([^/]+)/;
/** Vendored trees that are Pibbi's own code; the rest of `vendor/` is third-party. */
const PIBBI_VENDOR = new Set(["pi-lsp", "pi-dap"]);
/** `/account` exists to switch Claude Code's own `~/.claude-pi-<name>` profiles, so it cannot avoid the name. */
const CLAUDE_ACCOUNT = new Set(["extensions/claude-account.ts", "extensions/claude-account-lib.ts", "test/claude-account.test.ts", "README.md", "package.json"]);
const HISTORY = /^(CHANGELOG\.md$|changelog\.d\/(?!README\.md$)|docs\/(specs|wip)\/)/;

function pocockSkill(file: string): string | undefined {
	const match = POCOCK_SUITES.exec(file);
	return match?.[2];
}

function pibbiOwned(file: string, pocockSkills: Set<string>): boolean {
	if (file === SELF || HISTORY.test(file) || CLAUDE_ACCOUNT.has(file)) return false;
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

function suiteSkills(): Map<string, string[]> {
	const suites = new Map<string, string[]>();
	for (const suite of fs.readdirSync(path.join(ROOT, "skills"), { withFileTypes: true })) {
		if (!suite.isDirectory()) continue;
		const names = fs
			.readdirSync(path.join(ROOT, "skills", suite.name), { withFileTypes: true })
			.filter((dir) => dir.isDirectory() && fs.existsSync(path.join(ROOT, "skills", suite.name, dir.name, "SKILL.md")))
			.map((dir) => dir.name);
		suites.set(suite.name, names);
	}
	return suites;
}

test("hand-kept skill lists match the skills on disk and PIBBI_SKILLS", () => {
	const suites = suiteSkills();
	const all = [...suites.values()].flat();
	const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
	const thirdParty = fs.readFileSync(path.join(ROOT, "THIRD-PARTY.md"), "utf8");

	const own = /Pibbi's own skills\s*\(([^)]*)\)/.exec(thirdParty)?.[1] ?? "";
	expect([...own.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort()).toEqual([...PIBBI_SKILLS].sort());
	expect([...(suites.get(PIBBI_SUITE) ?? [])].sort()).toEqual([...PIBBI_SKILLS].sort());
	for (const [suite, names] of suites) if (suite !== PIBBI_SUITE) expect(names.filter((n) => PIBBI_SKILLS.has(n))).toEqual([]);

	expect(/(\d+) skills, MIT/.exec(readme)?.[1]).toBe(String(all.length - PIBBI_SKILLS.size));
	expect(/\((\d+) in\s+total\)/.exec(readme)?.[1]).toBe(String(all.length));
	for (const [suite, names] of suites) {
		const row = new RegExp(`^\\| \`${suite}/\` \\| (\\d+) \\| (.*)\\|$`, "m").exec(readme);
		expect(row?.[1]).toBe(String(names.length));
		for (const [, listed] of (row?.[2] ?? "").matchAll(/`([^`]+)`/g)) expect(names).toContain(listed);
		for (const name of names.filter((n) => PIBBI_SKILLS.has(n))) expect(row?.[2] ?? "").toContain(`\`${name}\``);
	}
});

test("skills/pibbi/README.md lists Pibbi's skills and Pocock's suite READMEs list none of them", () => {
	const linked = (suite: string): string[] => {
		const file = path.join(ROOT, "skills", suite, "README.md");
		if (!fs.existsSync(file)) return [];
		return [...fs.readFileSync(file, "utf8").matchAll(/\]\(\.\/([^/]+)\/SKILL\.md\)/g)].map((m) => m[1]);
	};
	expect(linked(PIBBI_SUITE).sort()).toEqual([...PIBBI_SKILLS].sort());
	for (const suite of ["engineering", "productivity", "misc", "in-progress"]) {
		expect(linked(suite).filter((name) => PIBBI_SKILLS.has(name))).toEqual([]);
	}
});

const VENDOR_BASELINE = path.join(ROOT, "test/vendor-baseline.json");

test("third-party vendor files match the baseline: a patch is recorded in THIRD-PARTY.md first", () => {
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "vendor"], { cwd: ROOT, encoding: "utf8" })
		.split("\n")
		.filter((file) => {
			const vendored = /^vendor\/([^/]+)\//.exec(file);
			return vendored !== null && !PIBBI_VENDOR.has(vendored[1]) && fs.existsSync(path.join(ROOT, file));
		})
		.sort();
	const hashes = Object.fromEntries(
		files.map((file) => [file, createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex").slice(0, 16)]),
	);
	if (process.env.UPDATE_VENDOR_BASELINE === "1") fs.writeFileSync(VENDOR_BASELINE, `${JSON.stringify(hashes, null, "\t")}\n`);
	const baseline = JSON.parse(fs.readFileSync(VENDOR_BASELINE, "utf8")) as Record<string, string>;
	const changed = [...new Set([...Object.keys(baseline), ...files])].filter((file) => baseline[file] !== hashes[file]).sort();
	// A changed file fails until its patch is recorded in THIRD-PARTY.md (and the vendored docs it makes wrong are
	// fixed); then rerun with UPDATE_VENDOR_BASELINE=1 to accept it.
	assert.deepEqual(changed, [], "vendor files changed since test/vendor-baseline.json");
});
