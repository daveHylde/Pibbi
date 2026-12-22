import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";

// Every bash fence in a skill passes shellcheck. SC2154 (a variable read but never set) catches a snippet that
// relies on another snippet's variable; exit-status logic stays a review matter. A <placeholder> is swapped for a
// word first, as it is not shell. Skipped where shellcheck is not installed.
const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");

function skillFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return skillFiles(full);
		return entry.name.endsWith(".md") ? [full] : [];
	});
}

function bashFences(file: string): { line: number; code: string }[] {
	const fences: { line: number; code: string }[] = [];
	let open: { line: number; lines: string[] } | undefined;
	fs.readFileSync(file, "utf8").split("\n").forEach((text, index) => {
		if (!open && /^\s*```bash\s*$/.test(text)) open = { line: index + 2, lines: [] };
		else if (open && /^\s*```\s*$/.test(text)) {
			fences.push({ line: open.line, code: open.lines.join("\n") });
			open = undefined;
		} else open?.lines.push(text);
	});
	return fences;
}

const HAS_SHELLCHECK = spawnSync("shellcheck", ["--version"]).status === 0;

test("every bash fence in a skill passes shellcheck", { skip: !HAS_SHELLCHECK && "shellcheck is not installed" }, () => {
	const failures: string[] = [];
	for (const file of skillFiles(SKILLS)) {
		for (const { line, code } of bashFences(file)) {
			const run = spawnSync("shellcheck", ["--shell=bash", "--severity=warning", "-"], { input: `#!/usr/bin/env bash\n${code.replace(/(?<!<)<[A-Za-z][^<>\n]*>/g, "placeholder")}\n`, encoding: "utf8" });
			if (run.status !== 0) failures.push(`${path.relative(SKILLS, file)}:${line}\n${run.stdout}${run.stderr}`);
		}
	}
	expect(failures.join("\n")).toBe("");
});
