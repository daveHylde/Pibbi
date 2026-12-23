/**
 * No direct `gh` call in what ships, so that a repo on Gitea does not break quietly: the call belongs on `forge`, which
 * is `gh` in a GitHub repo. Each exception below says why it stays.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** `file` is a path, or a directory ending in `/`; `only` narrows it to the lines that contain that text. */
interface Exception {
	file: string;
	only?: string;
	why: string;
}

const EXCEPTIONS: Exception[] = [
	{ file: "scripts/forge.ts", why: "forge itself: on GitHub it runs gh" },
	{ file: "scripts/lib/forge-rest.ts", why: "forge itself: its GitHub reads" },
	{ file: "scripts/lib/forge-threads.ts", why: "forge itself: its GitHub thread commands" },
	{ file: "scripts/lib/forge-train.ts", why: "forge itself: its GitHub work-issues query" },
	{ file: "extensions/wizard/index.ts", only: "gh auth login", why: "an example of a login command for GitHub" },
	{ file: "skills/engineering/wizard/SKILL.md", only: "gh auth login", why: "an example of a login command for GitHub" },
	{ file: "extensions/wizard/index.ts", only: "gh secret set", why: "an example of a command that takes a secret; forge sets none" },
	{ file: "skills/engineering/wizard/SKILL.md", only: "gh secret set", why: "an example of a command that takes a secret; forge sets none" },
	{ file: "skills/engineering/setup-matt-pocock-skills/issue-tracker-gitea.md", only: "`gh`'s commands", why: "says what forge's commands look like" },
	{ file: "skills/engineering/setup-matt-pocock-skills/issue-tracker-gitlab.md", only: "glab", why: "compares glab's commands with gh's" },
	{ file: "scripts/patch-starship.mjs", why: "holds upstream's text that patch P4 replaces" },
	{ file: "vendor/pi-starship/skills/configure-pi-starship/references/runtime-and-security.md", why: "what the PR segment needs on GitHub and on Windows" },
	{ file: "vendor/pi-starship/skills/configure-pi-starship/references/configuration.md", only: "Gist", why: "shares a config as a gist, always on github.com" },
	{ file: "vendor/pi-starship/src/command-gist.ts", why: "shares a config as a gist, always on github.com" },
	{ file: "skills/engineering/setup-matt-pocock-skills/issue-tracker-github.md", why: "the tracker doc of a GitHub repo" },
	{ file: "skills/engineering/setup-matt-pocock-skills/SKILL.md", only: "GitHub", why: "what setup does for a GitHub tracker" },
	{ file: "vendor/pi-starship/src/gist.ts", why: "shares a config as a gist, always on github.com" },
	{ file: "vendor/pi-starship/dist/chunks/commands-E3SOHGFN.ts", why: "shares a config as a gist, always on github.com" },
	{ file: "vendor/pi-starship/src/runtime/github-pr.ts", only: '"gh.exe"', why: "Windows cannot run forge, a shell script" },
	{ file: "vendor/pi-starship/dist/chunks/github-pr-7ACDA6O4.ts", only: '"gh.exe"', why: "Windows cannot run forge, a shell script" },
	{ file: "scripts/slim-sync", why: "opens PRs on Pibbi's own repo" },
	{ file: "skills/pibbi/herr-nilsson/rollout.sh", why: "reads the CI of Pibbi's own repo" },
	{ file: "skills/pibbi/herr-nilsson/dispatch.sh", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/board-up.sh", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/priority-card.md", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/work.md", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/SKILL.md", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/start.md", why: "moved by #589" },
	{ file: "skills/pibbi/herr-nilsson/proposal-card.md", why: "moved by #589" },
	{ file: "scripts/retro-check.ts", why: "retro, moved by #589" },
	{ file: "prompts/retro.md", why: "retro, moved by #589" },
	{ file: "tingfinn/", why: "moved by #589" },
];

/** gh run by name in a shell or an instruction, or named as a program in code. */
const CALL =
	/(?<![\w./-])gh(?:\.exe)? +(?:-\S+ +(?:\S+ +)?)?(?:alias|api|auth|browse|cache|codespace|config|extension|gist|issue|label|org|pr|project|release|repo|ruleset|run|search|secret|ssh-key|status|variable|workflow)(?![\w-])|["'`]gh(?:\.exe)?["'`]|command -v gh(?![\w-])/;

/** Docs about the package, tests and records, which nothing runs or follows. */
const NOT_SHIPPED = /^(test|docs|changelog\.d|\.github|\.pi)\/|(^|\/)(README|CHANGELOG|NOTICES|PATCHES|THIRD-PARTY|GLOSSARY|AGENTS)[\w-]*\.md$|_test\.go$|\.map$/;

function shipped(): Map<string, string> {
	const listed = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, timeout: 60_000 });
	assert.equal(listed.status, 0, listed.stderr);
	const files = listed.stdout.split("\0").filter((file) => file && !NOT_SHIPPED.test(file));
	return new Map(files.filter((file) => fs.existsSync(path.join(ROOT, file))).map((file) => [file, fs.readFileSync(path.join(ROOT, file), "utf8")]));
}

/** A line of code that is only a comment calls nothing; in Markdown `#` and `*` are text an agent reads. */
const comment = (file: string, line: string) => !file.endsWith(".md") && /^\s*(\/\/|\/?\*|#)/.test(line);

/** The calls no exception covers, as `file:line: text`, and the exceptions that cover none. */
function check(files: Map<string, string>, exceptions: Exception[]) {
	const used = new Set<Exception>();
	const found: string[] = [];
	for (const [file, text] of files)
		text.split("\n").forEach((line, at) => {
			if (!CALL.test(line) || comment(file, line)) return;
			const covering = exceptions.find((e) => (e.file.endsWith("/") ? file.startsWith(e.file) : file === e.file) && line.includes(e.only ?? ""));
			if (covering) used.add(covering);
			else found.push(`${file}:${at + 1}: ${line.trim().slice(0, 160)}`);
		});
	return { found, unused: exceptions.filter((e) => !used.has(e)).map((e) => `${e.file} ${e.only ?? ""}`.trim()) };
}

test("nothing that ships calls gh directly, outside the exceptions", () => {
	const { found, unused } = check(shipped(), EXCEPTIONS);
	assert.deepEqual(found, [], "call `forge` instead, or add an exception with its reason");
	assert.deepEqual(unused, [], "exceptions that cover no call: remove them");
});

test("a new direct call is found, in every kind of file that ships", () => {
	const added: [string, string][] = [
		["skills/pibbi/shippediduda/SKILL.md", "Run `gh pr view 1` first."],
		["prompts/implement-spec.md", "check with `gh secret list`"],
		["skills/pibbi/merge-train/ready-gate.sh", "  state=$(gh -R o/r pr view 1)"],
		["skills/pibbi/merge-train/pr-lib.sh", "command -v gh >/dev/null"],
		["extensions/wizard/index.ts", 'await exec("gh", ["repo", "view"]);'],
		["scripts/work-order.ts", "spawnSync('gh', args);"],
		["extensions/wizard/step.sh", "gh secret set NAME"],
	];
	const files = shipped();
	for (const [file, line] of added) {
		assert.ok(files.has(file), file);
		const changed = new Map(files).set(file, `${files.get(file)}\n${line}\n`);
		const { found } = check(changed, EXCEPTIONS);
		assert.equal(found.filter((f) => f.startsWith(`${file}:`) && f.endsWith(line.trim())).length, 1, `${file}: ${line}`);
	}
	assert.equal(check(new Map([["extensions/new.sh", "# gh pr view\nforge pr view\nthrough gh, a tool\n"]]), []).found.length, 0);
});
