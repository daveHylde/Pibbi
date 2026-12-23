import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";

import { changelogJoin } from "../scripts/changelog-join.ts";
import { changelogVerified } from "../scripts/changelog-verified.ts";
import { expect } from "./expect.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/changelog-join.ts", import.meta.url));

const BEFORE = `# Changelog

## [Unreleased]

### Added

- **Old added.** Text.

### Fixes

- **Old fix.** Verified by \`test/old.test.ts\`.

## [1.0.0] - 2026-01-01

### Fixes

- **Released.** Text.
`;

const FRAGMENTS = {
	"10-z.md": "### Added\n\n- **Ten.** Text.\n  - nested\n\n### Changed\n\n- **Breaking:** **Ten changed.** Text.\n",
	"9-b.md": "### Added\n\n- **Nine b.** Text.\n",
	"9-a.md": "### Added\n\n- **Nine a.** Text.\n\n",
};

const AFTER = `# Changelog

## [Unreleased]

## [1.1.0] - 2026-02-03

### Added

- **Old added.** Text.
- **Nine a.** Text.
- **Nine b.** Text.
- **Ten.** Text.
  - nested

### Fixes

- **Old fix.** Verified by \`test/old.test.ts\`.

### Changed

- **Breaking:** **Ten changed.** Text.

## [1.0.0] - 2026-01-01

### Fixes

- **Released.** Text.
`;

let root: string;

function write(path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

const read = (path: string) => readFileSync(join(root, path), "utf8");

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pibbi-changelog-join-"));
	write("CHANGELOG.md", BEFORE);
	write("changelog.d/README.md", "How to add one.\n");
	for (const [name, text] of Object.entries(FRAGMENTS)) write(`changelog.d/${name}`, text);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("changelogJoin moves Unreleased and the fragments into a release section and deletes the fragments", () => {
	expect(changelogJoin(root, "1.1.0", "2026-02-03")).toEqual({ code: 0, messages: [] });
	expect(read("CHANGELOG.md")).toBe(AFTER);
	expect(Object.keys(FRAGMENTS).filter((name) => existsSync(join(root, "changelog.d", name)))).toEqual([]);
	expect(existsSync(join(root, "changelog.d/README.md"))).toBe(true);
});

test("changelogJoin keeps text above the first heading and works without a released section or changelog.d", () => {
	write("CHANGELOG.md", "## [Unreleased]\n\nIntro.\n\n### Fixes\n\n- **A.** Text.\n");
	rmSync(join(root, "changelog.d"), { recursive: true });
	expect(changelogJoin(root, "1.0.0", "2026-02-03").code).toBe(0);
	expect(read("CHANGELOG.md")).toBe("## [Unreleased]\n\n## [1.0.0] - 2026-02-03\n\nIntro.\n\n### Fixes\n\n- **A.** Text.\n");
});

/** A refusal reports why and leaves the changelog and every fragment as they were. */
function refuses(version: string, date: string, messages: string[]) {
	const changelog = read("CHANGELOG.md");
	expect(changelogJoin(root, version, date)).toEqual({ code: 1, messages });
	expect(read("CHANGELOG.md")).toBe(changelog);
	for (const name of Object.keys(FRAGMENTS)) expect(existsSync(join(root, "changelog.d", name))).toBe(true);
}

test("changelogJoin refuses a malformed version or date", () => {
	for (const version of ["1.1", "v1.1.0", "1.1.0]"]) refuses(version, "2026-02-03", [`"${version}" is not a version like 1.2.3`]);
	refuses("1.1.0", "3 Feb", ['"3 Feb" is not a date like 2026-01-31']);
});

test("changelogJoin refuses a date the calendar lacks", () => {
	for (const date of ["2026-99-99", "2026-02-30", "2026-02-29"]) refuses("1.1.0", date, [`"${date}" is not a date like 2026-01-31`]);
});

test("changelogJoin refuses a version the changelog already has", () => {
	refuses("1.0.0", "2026-02-03", ["CHANGELOG.md already has [1.0.0]"]);
});

test("changelogJoin refuses a CHANGELOG without an Unreleased section", () => {
	write("CHANGELOG.md", "# Changelog\n");
	refuses("1.1.0", "2026-02-03", ["CHANGELOG.md has no ## [Unreleased] section"]);
});

test("changelogJoin refuses a malformed fragment and a repeated entry title", () => {
	write("changelog.d/11-bad.md", "- **Bad.** Text.\n");
	write("changelog.d/12-again.md", "### Fixes\n\n- **Old fix.** Text.\n");
	refuses("1.1.0", "2026-02-03", [
		"changelog.d/11-bad.md: no `### ` heading",
		'changelog.d/12-again.md: repeats the entry "Old fix." of CHANGELOG.md; keep the current one and delete the stale copy',
	]);
});

test("the script joins with today's date, and explains itself without a version", () => {
	const run = (...args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { cwd: root, encoding: "utf8" });
	const usage = run();
	expect(usage.status).toBe(2);
	expect(usage.stderr).toContain("changelog-join.ts <version> [YYYY-MM-DD]");
	const extra = run("1.1.0", "2026-02-03", "extra");
	expect(extra.status).toBe(2);
	expect(extra.stderr).toContain("changelog-join.ts <version> [YYYY-MM-DD]");
	expect(read("CHANGELOG.md")).toBe(BEFORE);
	expect(run("1.0.0").stderr).toContain("already has [1.0.0]");
	expect(run("1.1.0").status).toBe(0);
	expect(read("CHANGELOG.md")).toContain(`## [1.1.0] - ${new Date().toISOString().slice(0, 10)}`);
});

test("the release commit that ran the join passes the changelog check", () => {
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, stdio: "pipe" });
	write("test/old.test.ts", "old\n");
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "base");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	expect(changelogJoin(root, "1.1.0", "2026-02-03").code).toBe(0);
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
	git("add", "-A");
	git("commit", "-q", "-m", "release");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogJoin refuses when there is nothing to release", () => {
	const empty = "## [Unreleased]\n\n### Fixes\n\n## [1.0.0] - 2026-01-01\n";
	write("CHANGELOG.md", empty);
	rmSync(join(root, "changelog.d"), { recursive: true });
	expect(changelogJoin(root, "1.1.0", "2026-02-03")).toEqual({ code: 1, messages: ["nothing to release: [Unreleased] is empty and changelog.d/ has no fragment"] });
	expect(read("CHANGELOG.md")).toBe(empty);
});
