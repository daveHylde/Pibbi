/**
 * A backticked repo path in Pibbi's prose must exist, so a moved or deleted file can't leave a stale claim behind.
 *
 * Covers only the mechanical part (paths); stale meaning stays with the reviewers and AGENTS.md's Stale claims rule.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Prose scanned. Excluded by omission, each for one reason:
 * - Matt Pocock's suite folders (`skills/engineering|productivity|misc|in-progress`): upstream's text (THIRD-PARTY.md lists the patched files), not Pibbi's to edit.
 * - CHANGELOG.md: history; it names paths as they were when each entry shipped.
 * - `docs/specs/`, `docs/wip/`: history and scratch, not current claims.
 */
const SCANNED = /^(README\.md|THIRD-PARTY\.md|AGENTS\.md|docs\/(?!specs\/|wip\/).+\.md|skills\/pibbi\/.+|prompts\/[^/]+\.md)$/;
/** Placeholder or glob characters: such a span is a pattern, not a path. */
const PLACEHOLDER = /[<>*{$…]/;
/** Top-level folders whose paths in prose name another repo's files: `.pi/` is any project's pi config (the user's
 * `.pi/settings.json`, the legacy `.pi/verify-gate.json`), not this checkout's. */
const OTHER_REPO_DIRS = new Set([".pi"]);
/** Spans that name a file in the user's repo, not Pibbi's, as `file: span`. */
const OTHER_REPO_SPANS = new Set([
	// spin-up-local's example of where a target repo keeps its local-dev doc.
	"skills/pibbi/spin-up-local/SKILL.md: docs/dev/local-dev.md",
	// Where setup-matt-pocock-skills writes the user's repo's triage-label mapping.
	"skills/pibbi/herr-nilsson/SKILL.md: docs/agents/triage-labels.md",
	"prompts/to-spec.md: docs/agents/triage-labels.md",
	// Where it writes the user's repo's issue-tracker doc, which may declare a Priority field.
	"skills/pibbi/herr-nilsson/SKILL.md: docs/agents/issue-tracker.md",
]);
/** `docs/wip/` holds per-branch scratch (RESUME.md) that is deleted before merge, so it exists only mid-branch. */
const SCRATCH = /^docs\/wip\//;

/** Backticked spans in `text` that name a path under one of `topDirs`, with any `:line` suffix stripped. */
function repoPaths(text: string, topDirs: Set<string>): string[] {
	const paths: string[] = [];
	for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) {
		const top = /^([^/\s]+)\//.exec(span)?.[1];
		// A span with whitespace is a command or a phrase, not a bare path.
		if (top === undefined || !topDirs.has(top) || OTHER_REPO_DIRS.has(top) || PLACEHOLDER.test(span) || SCRATCH.test(span) || /\s/.test(span)) continue;
		paths.push(span.replace(/(:\d+)+$/, ""));
	}
	return paths;
}

/** `file: path` for every backticked repo path in the scanned files of `root` that doesn't exist. */
function stalePaths(root: string): string[] {
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
		.split("\n")
		.filter((file) => file !== "" && fs.existsSync(path.join(root, file)));
	const topDirs = new Set(files.filter((file) => file.includes("/")).map((file) => file.split("/")[0]));
	const stale: string[] = [];
	for (const file of files.filter((f) => SCANNED.test(f))) {
		for (const p of repoPaths(fs.readFileSync(path.join(root, file), "utf8"), topDirs)) {
			const flag = `${file}: ${p}`;
			if (!fs.existsSync(path.join(root, p)) && !OTHER_REPO_SPANS.has(flag)) stale.push(flag);
		}
	}
	return stale;
}

test("every backticked repo path in Pibbi's prose exists", () => {
	expect(stalePaths(ROOT)).toEqual([]);
});

/** #342's one-time takeover of a run from the old org names the retired orchestrator, as `file: the text allowed`;
 * drop both when the takeover goes. */
const TAKEOVER: Record<string, RegExp> = {
	"skills/pibbi/herr-nilsson/SKILL.md": /^ {3}- \*\*Old org\.\*\* .*$/m,
	"skills/pibbi/herr-nilsson/takeover.sh": /[^]*/,
};

/** `text` without the takeover's allowed text in `file`. */
const withoutTakeover = (file: string, text: string): string => (TAKEOVER[file] ? text.replace(TAKEOVER[file], "") : text);

// #341: herr-nilsson is the only orchestrator. The one it replaced, and its 10-minute drive wake, survive only in
// CHANGELOG history and old specs.
test("no skill, prompt, role, README, doc, extension or tingfinn source names the retired orchestrator", () => {
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
		.split("\n")
		.filter((file) => (SCANNED.test(file) || /^(roles\/.+\.md|extensions\/.+\.ts|tingfinn\/.+\.(go|md))$/.test(file)) && fs.existsSync(path.join(ROOT, file)));
	expect(files.length > 50).toBe(true);
	const named = files.filter((file) => /lille[-_ ]gubben|Drive pass|drive-check|`drive:/i.test(withoutTakeover(file, fs.readFileSync(path.join(ROOT, file), "utf8"))));
	expect(named).toEqual([]);
	// The takeover must name it, and does, in herr-nilsson's Start only.
	expect(files.filter((file) => /lille-gubben/.test(fs.readFileSync(path.join(ROOT, file), "utf8"))).sort()).toEqual(Object.keys(TAKEOVER).sort());
});

test("a planted backticked path to a missing file is flagged; excluded and placeholder spans are not", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "stale-paths-"));
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		const write = (file: string, text: string): void => {
			fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			fs.writeFileSync(path.join(root, file), text);
		};
		write("scripts/real.ts", "");
		write(".pi/settings.json", "{}");
		write(
			"README.md",
			"See `scripts/real.ts:12`, `scripts/` and `scripts/gone.ts`; patterns `scripts/*.ts`, `scripts/<name>.ts` and `nowhere/x.ts` are skipped, as is the user repo's `.pi/verify-gate.json`.",
		);
		write("CHANGELOG.md", "Moved `scripts/old.ts`.");
		write("docs/specs/1.md", "Was `scripts/old.ts`.");
		write("skills/engineering/tdd/SKILL.md", "Upstream `scripts/upstream.ts`.");
		write("docs/guide.md", "Run `scripts/missing.ts:3`; notes go in `docs/wip/<branch>/RESUME.md` under `docs/wip/`.");
		expect(stalePaths(root).sort()).toEqual(["README.md: scripts/gone.ts", "docs/guide.md: scripts/missing.ts"]);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
