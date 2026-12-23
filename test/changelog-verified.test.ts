import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";

import { changelogVerified } from "../scripts/changelog-verified.ts";
import { expect } from "./expect.ts";

let root: string;

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, stdio: "pipe" });

function write(path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

const changelog = (unreleased: string[], released: string[] = []) =>
	["# Changelog", "", "## [Unreleased]", "", "### Fixes", "", ...unreleased, "", "## [1.0.0]", "", "### Fixes", "", ...released, ""].join("\n");

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pibbi-changelog-verified-"));
	git("init", "-q", "-b", "main");
	write("CHANGELOG.md", changelog(["- **Fix.** Stub.", "- **A.** Stub.", "- **B.** Stub."], ["- **Old.** Verified by `test/old.test.ts`."]));
	write("test/old.test.ts", "old\n");
	write("test/x.test.ts", "x\n");
	git("add", ".");
	git("commit", "-q", "-m", "base");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function commitBase(unreleased: string[], released: string[] = []) {
	write("CHANGELOG.md", changelog(unreleased, released));
	git("commit", "-q", "-a", "-m", "entries");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
}

test("changelogVerified fails an added entry naming a test the branch leaves unchanged", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Text. Verified by `test/x.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	const result = changelogVerified(root);
	expect(result.code).toBe(1);
	expect(result.messages[0]).toBe("CHANGELOG.md:7: says Verified by `test/x.test.ts`, but this branch does not change that test");
});

test("changelogVerified passes when the branch changes the named test", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	write("test/x.test.ts", "x\ny\n");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified passes when the branch adds the named test untracked", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/new.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	write("test/new.test.ts", "new\n");
	expect(changelogVerified(root).code).toBe(0);
});

test("changelogVerified checks every test one Verified by line names", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts` and `test/old.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	write("test/x.test.ts", "x\ny\n");
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:7: says Verified by `test/old.test.ts`, but this branch does not change that test"]);
});

test("changelogVerified ignores a test named outside a Verified by sentence", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** `test/x.test.ts` was slow. Verified by a two-peer repro."], ["- **Old.** Verified by `test/old.test.ts`."]));
	expect(changelogVerified(root).code).toBe(0);
});

test("changelogVerified ignores lines added outside the Unreleased section", () => {
	write("CHANGELOG.md", changelog([], ["- **Old.** Verified by `test/old.test.ts` (reworded)."]));
	expect(changelogVerified(root).code).toBe(0);
});

test("changelogVerified passes a CHANGELOG without an Unreleased section", () => {
	write("CHANGELOG.md", "# Changelog\n\n- **Fix.** Verified by `test/x.test.ts`.\n");
	expect(changelogVerified(root).code).toBe(0);
});

test("changelogVerified passes without origin/main", () => {
	git("update-ref", "-d", "refs/remotes/origin/main");
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("the script prints each problem to stderr and exits 1", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	const script = fileURLToPath(new URL("../scripts/changelog-verified.ts", import.meta.url));
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script], { cwd: root, encoding: "utf8" });
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("CHANGELOG.md:7: says Verified by `test/x.test.ts`");
});

test("changelogVerified passes a corrected entry keeping a test its base version names", () => {
	commitBase(["- **Fix.** Wrong. Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- **Fix.** Right. Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified fails only the name a corrected entry gains for an unchanged test", () => {
	commitBase(["- **Fix.** Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts` and `test/old.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:7: says Verified by `test/old.test.ts`, but this branch does not change that test"]);
});

test("changelogVerified fails a new entry naming a test only another base entry names", () => {
	commitBase(["- **A.** Verified by `test/x.test.ts`.", "- **B.** Stub."]);
	write("CHANGELOG.md", changelog(["- **A.** Verified by `test/x.test.ts`.", "- **B.** Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:8: says Verified by `test/x.test.ts`, but this branch does not change that test"]);
});

test("changelogVerified matches a tagged entry's continuation lines by its title", () => {
	commitBase(["- **Breaking:** **Fix.** Wrong.", "  Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- **Breaking:** **Fix.** Right.", "  Still verified. Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified ignores names of a same-titled released entry", () => {
	commitBase(["- **Fix.** Stub."], ["- **Fix.** Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts`."], ["- **Fix.** Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root).code).toBe(1);
});

test("changelogVerified checks every name when the base has no CHANGELOG", () => {
	git("rm", "-q", "CHANGELOG.md");
	git("commit", "-q", "-m", "no changelog");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual([
		'CHANGELOG.md:7: add the new entry "Fix." as a fragment under changelog.d/ (changelog.d/README.md), not to [Unreleased]',
		"CHANGELOG.md:7: says Verified by `test/x.test.ts`, but this branch does not change that test",
	]);
});

test("changelogVerified fails a blank line inside the Unreleased bullet list", () => {
	write("CHANGELOG.md", changelog(["- **A.** Text.", "", "- **B.** Text."], ["- **Old.** Verified by `test/old.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:8: blank line inside a bullet list; delete it"]);
});

test("changelogVerified fails an Unreleased entry title that appears twice", () => {
	write("CHANGELOG.md", changelog(["- **A.** Old text.", "- **A.** New text."], ["- **Old.** Verified by `test/old.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md: [Unreleased] repeats the entry \"A.\"; keep the current one and delete the stale copy"]);
});

test("changelogVerified fails a corrected entry keeping a test the branch deletes", () => {
	commitBase(["- **Fix.** Wrong. Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- **Fix.** Right. Verified by `test/x.test.ts`."]));
	rmSync(join(root, "test/x.test.ts"));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:7: says Verified by `test/x.test.ts`, but this branch does not change that test"]);
});

test("changelogVerified does not share names between untitled entries", () => {
	commitBase(["- Plain. Verified by `test/x.test.ts`."]);
	write("CHANGELOG.md", changelog(["- Plain. Verified by `test/x.test.ts`.", "- Other. Verified by `test/x.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(["CHANGELOG.md:8: says Verified by `test/x.test.ts`, but this branch does not change that test"]);
});

const fragment = (name: string, ...bullets: string[]) => write(`changelog.d/${name}`, ["### Fixed", "", ...bullets, ""].join("\n"));

function commitFragment(name: string, ...bullets: string[]) {
	fragment(name, ...bullets);
	git("add", "changelog.d");
	git("commit", "-q", "-m", "fragment");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
}

test("changelogVerified fails a new fragment naming a test the branch leaves unchanged", () => {
	fragment("1-a.md", "- **Frag.** Verified by `test/x.test.ts`.");
	expect(changelogVerified(root).messages).toEqual(["changelog.d/1-a.md:3: says Verified by `test/x.test.ts`, but this branch does not change that test"]);
});

test("changelogVerified passes a fragment naming a test the branch changes, and ignores changelog.d/README.md", () => {
	fragment("1-a.md", "- **Frag.** Verified by `test/x.test.ts`.");
	write("changelog.d/README.md", "Example: Verified by `test/old.test.ts`.\n");
	write("test/x.test.ts", "x\ny\n");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified passes an unchanged fragment from the fork point", () => {
	commitFragment("1-a.md", "- **Frag.** Verified by `test/x.test.ts`.");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified passes an unchanged entry whose test the branch deletes", () => {
	commitFragment("1-a.md", "- **Frag.** Verified by `test/x.test.ts`.");
	rmSync(join(root, "test/x.test.ts"));
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified passes a corrected fragment keeping a test its base version names", () => {
	commitFragment("1-a.md", "- **Frag.** Wrong. Verified by `test/x.test.ts`.");
	fragment("1-a.md", "- **Frag.** Right. Verified by `test/x.test.ts`.");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified fails a malformed fragment, naming file and line", () => {
	write("changelog.d/1-empty.md", "- **E.** Text.\n");
	write("changelog.d/2-preamble.md", "\nIntro.\n\n### Fixed\n\n- **F.** Text.\n");
	write("changelog.d/3-untitled.md", "### Fixed\n\n- Plain text.\n");
	write("changelog.d/4-section.md", "### Fixed\n\n- **G.** Text.\n\n## [2.0.0]\n");
	expect(changelogVerified(root).messages).toEqual([
		"changelog.d/1-empty.md: no `### ` heading",
		"changelog.d/2-preamble.md:2: text before the first `### ` heading",
		"changelog.d/3-untitled.md:3: bullet without a bold title",
		"changelog.d/4-section.md:5: only `### ` headings belong in a fragment",
	]);
});

test("changelogVerified fails each top-level bullet of a fragment without a bold title", () => {
	fragment("1-a.md", "- **E.** Text.", "  - nested, untitled", "- Plain.", "* Starred.");
	expect(changelogVerified(root).messages).toEqual(["changelog.d/1-a.md:5: bullet without a bold title", "changelog.d/1-a.md:6: bullet without a bold title"]);
});

test("changelogVerified fails a blank line inside a fragment's bullet list", () => {
	fragment("1-a.md", "- **E.** Text.", "", "- **F.** Text.");
	expect(changelogVerified(root).messages).toEqual(["changelog.d/1-a.md:4: blank line inside a bullet list; delete it"]);
});

test("changelogVerified fails a title repeated in a fragment, between fragments or with Unreleased", () => {
	commitBase(["- **A.** Text."]);
	fragment("1-a.md", "- **A.** Text.", "- **B.** Text.", "- **B.** Again.");
	fragment("2-b.md", "- **Breaking:** **B.** Text.");
	expect(changelogVerified(root).messages).toEqual([
		'changelog.d/1-a.md: repeats the entry "A." of CHANGELOG.md; keep the current one and delete the stale copy',
		'changelog.d/1-a.md: repeats the entry "B." of changelog.d/1-a.md; keep the current one and delete the stale copy',
		'changelog.d/2-b.md: repeats the entry "B." of changelog.d/1-a.md; keep the current one and delete the stale copy',
	]);
});

test("changelogVerified fails a new entry title added straight to Unreleased, naming changelog.d", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Stub.", "- **Breaking:** **New.** Text."], ["- **Old.** Verified by `test/old.test.ts`."]));
	expect(changelogVerified(root).messages).toEqual(['CHANGELOG.md:8: add the new entry "New." as a fragment under changelog.d/ (changelog.d/README.md), not to [Unreleased]']);
});

test("changelogVerified allows correcting an entry already under Unreleased", () => {
	write("CHANGELOG.md", changelog(["- **Fix.** Corrected text."], ["- **Old.** Verified by `test/old.test.ts`."]));
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

const unchanged = (at: string, test: string) => `${at}: says Verified by \`${test}\`, but this branch does not change that test`;

test("changelogVerified checks a Verified by sentence that wraps onto continuation lines", () => {
	write("test/x.test.ts", "x\ny\n");
	write("CHANGELOG.md", changelog(["- **Fix.** Verified by `test/x.test.ts` and", "  `test/old.test.ts`."], ["- **Old.** Verified by `test/old.test.ts`."]));
	fragment("1-a.md", "- **Frag.** Verified", "  by `test/x.test.ts`,", "  `test/old.test.ts`.");
	expect(changelogVerified(root).messages).toEqual([unchanged("CHANGELOG.md:8", "test/old.test.ts"), unchanged("changelog.d/1-a.md:5", "test/old.test.ts")]);
});

test("changelogVerified ends a Verified by sentence at its full stop, the next bullet or a blank line", () => {
	fragment(
		"1-a.md",
		"- **C.** Verified by a repro",
		"- **D.** `test/x.test.ts` was slow. Verified by",
		"  hand. `test/x.test.ts` stays.",
		"  - Verified by a repro",
		"",
		"  `test/x.test.ts`",
	);
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified judges only the names on lines the branch added to a wrapped sentence", () => {
	commitFragment("1-a.md", "- **Frag.** Verified by `test/old.test.ts` and", "  a repro.");
	fragment("1-a.md", "- **Frag.** Verified by `test/old.test.ts` and", "  `test/x.test.ts`.");
	expect(changelogVerified(root).messages).toEqual([unchanged("changelog.d/1-a.md:4", "test/x.test.ts")]);
});

test("changelogVerified passes a kept name the base version had on a continuation line", () => {
	commitFragment("1-a.md", "- **Frag.** Wrong. Verified by", "  `test/x.test.ts`.");
	fragment("1-a.md", "- **Frag.** Right. Verified by `test/x.test.ts`.");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified checks every Verified by on one line", () => {
	fragment("1-a.md", "- **Frag.** Verified by a repro. Verified by `test/x.test.ts`.");
	expect(changelogVerified(root).messages).toEqual([unchanged("changelog.d/1-a.md:3", "test/x.test.ts")]);
});

test("changelogVerified reads a continuation line starting with an issue reference as part of the sentence", () => {
	fragment("1-a.md", "- **Frag.** Verified by the repro of", "  #463 and `test/x.test.ts`.");
	expect(changelogVerified(root).messages).toEqual([unchanged("changelog.d/1-a.md:4", "test/x.test.ts")]);
});

test("changelogVerified ends a Verified by sentence at a heading", () => {
	fragment("1-a.md", "- **Frag.** Verified by a repro", "### `test/x.test.ts`", "", "- **G.** Text.");
	expect(changelogVerified(root)).toEqual({ code: 0, messages: [] });
});

test("changelogVerified fails a fragment with a heading but no bullets", () => {
	fragment("1-a.md");
	expect(changelogVerified(root).messages).toEqual(["changelog.d/1-a.md: no bullet with a bold title"]);
});
