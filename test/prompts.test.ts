/**
 * Skills and prompt templates load, their links and script paths lead to files, and the shell
 * snippets in shippediduda's skill do what they must when run. Nothing here checks wording: a
 * rewritten sentence breaks no test.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The `key: value` lines of a Markdown file's frontmatter, unquoted. */
function frontmatter(file: string): Record<string, string> {
	const text = fs.readFileSync(file, "utf8");
	const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
	assert.ok(match, `${file} has no frontmatter`);
	const fields: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const colon = line.indexOf(":");
		if (colon === -1) continue;
		fields[line.slice(0, colon).trim()] = line
			.slice(colon + 1)
			.trim()
			.replace(/^"(.*)"$/, "$1");
	}
	return fields;
}

/** Every shipped skill: its directory name, its declared name and its description. */
function skills(): Array<{ name: string; description: string }> {
	const found: Array<{ name: string; description: string }> = [];
	for (const suite of fs.readdirSync(path.join(PACKAGE_ROOT, "skills"))) {
		const suiteDir = path.join(PACKAGE_ROOT, "skills", suite);
		if (!fs.statSync(suiteDir).isDirectory()) continue;
		for (const dir of fs.readdirSync(suiteDir)) {
			const file = path.join(suiteDir, dir, "SKILL.md");
			if (!fs.existsSync(file)) continue;
			const fields = frontmatter(file);
			assert.equal(fields.name, dir, `${file} declares "${fields.name}"`);
			found.push({ name: dir, description: fields.description });
		}
	}
	return found;
}

/** Every prompt template shipped in `prompts/`, by command name. */
function prompts(): Map<string, { description: string; body: string }> {
	const dir = path.join(PACKAGE_ROOT, "prompts");
	const found = new Map<string, { description: string; body: string }>();
	for (const file of fs.readdirSync(dir)) {
		if (!file.endsWith(".md")) continue;
		const fields = frontmatter(path.join(dir, file));
		found.set(path.basename(file, ".md"), {
			description: fields.description,
			body: fs.readFileSync(path.join(dir, file), "utf8"),
		});
	}
	return found;
}

/** Longest skill description the index carries; Matt Pocock's longest upstream one is ~435 characters. */
const DESCRIPTION_MAX = 500;

test("no shipped skill description runs past 500 characters", () => {
	const long = skills()
		.filter((skill) => skill.description.length > DESCRIPTION_MAX)
		.map((skill) => `${skill.name}: ${skill.description.length} chars`);
	assert.deepEqual(long, [], `descriptions over ${DESCRIPTION_MAX} characters`);
});

/** Every Markdown file an agent is given: skills with the files beside them, prompt templates and agents. */
function shippedMarkdown(): string[] {
	return ["skills", "prompts", "agents"].flatMap((dir) =>
		(fs.readdirSync(path.join(PACKAGE_ROOT, dir), { recursive: true }) as string[]).filter((file) => file.endsWith(".md")).map((file) => path.join(dir, file)),
	);
}

test("every relative link and every script path under a skill's folder leads to a file, and a shell script can be run", () => {
	const skillDirs = new Map(
		(fs.readdirSync(path.join(PACKAGE_ROOT, "skills"), { recursive: true }) as string[])
			.filter((file) => path.basename(file) === "SKILL.md")
			.map((file) => [path.basename(path.dirname(file)), path.join(PACKAGE_ROOT, "skills", path.dirname(file))]),
	);
	const broken: string[] = [];
	let seen = 0;
	const check = (file: string, target: string, written: string) => {
		seen++;
		if (!fs.existsSync(target)) broken.push(`${file}: ${written} does not exist`);
		else if (target.endsWith(".sh") && !(fs.statSync(target).mode & 0o100)) broken.push(`${file}: ${written} is not executable`);
	};
	for (const file of shippedMarkdown()) {
		const text = fs.readFileSync(path.join(PACKAGE_ROOT, file), "utf8");
		const own = path.dirname(path.join(PACKAGE_ROOT, file));
		// `./src/...` is an example link for the user's own repo.
		for (const [written, target] of text.matchAll(/\]\((?!\.\/src\/)(\.{1,2}\/[^)#\s]+)(?:#[^)]*)?\)/g)) check(file, path.resolve(own, target), written);
		// `<skill dir>/x.sh` is the naming skill's own folder, `<merge-train skill dir>/x.sh` another skill's.
		for (const [written, skill, target] of text.matchAll(/<(?:([\w-]+) )?skill dir>\/([\w./-]*\.(?:sh|ts|md))\b/g)) {
			const dir = skill ? skillDirs.get(skill) : own;
			if (dir) check(file, path.resolve(dir, target), written);
			else broken.push(`${file}: ${written} names no shipped skill`);
		}
	}
	assert.deepEqual(broken, []);
	assert.ok(seen > 20, "the links and paths are found");
});

/**
 * The steps a chain template runs, in order: every `prompts/<name>.md` (a template) and
 * `<name>/SKILL.md` (a skill as written) its body names. Empty for a skill wrapper.
 */
function chainSteps(body: string): string[] {
	return [...new Set([...body.matchAll(/`(?:prompts\/([\w-]+)\.md|([\w-]+)\/SKILL\.md)`/g)].map((match) => match[1] ?? match[2]))];
}

test("every prompt template routes to a shipped skill of the same name", () => {
	const byName = new Map(skills().map((skill) => [skill.name, skill]));
	for (const [name, prompt] of prompts()) {
		if (chainSteps(prompt.body).length > 0) continue;
		const skill = byName.get(name);
		assert.ok(skill, `prompts/${name}.md has no skill`);
		assert.equal(prompt.description, skill.description, `prompts/${name}.md description drifted`);
		assert.match(prompt.body, /\$ARGUMENTS/, `prompts/${name}.md drops the arguments`);
	}
});

test("every chain template runs shipped templates and skills, and has one arguments slot", () => {
	const shipped = prompts();
	const skillNames = new Set(skills().map((skill) => skill.name));
	for (const [name, prompt] of shipped) {
		const steps = chainSteps(prompt.body);
		if (steps.length === 0) continue;
		// Pi substitutes every $ARGUMENTS in the body, so a second mention would arrive as the user's text.
		assert.equal(prompt.body.split("$ARGUMENTS").length - 1, 1, `prompts/${name}.md needs exactly one $ARGUMENTS`);
		for (const step of steps) {
			assert.ok(skillNames.has(step), `prompts/${name}.md runs ${step}, which no shipped skill backs`);
			if (!prompt.body.includes("`prompts/" + step + ".md`")) continue;
			const own = shipped.get(step)?.body;
			assert.ok(own, `prompts/${name}.md runs missing prompts/${step}.md`);
		}
	}
});

const shipFile = (name: string) => fs.readFileSync(new URL(`../skills/pibbi/shippediduda/${name}`, import.meta.url), "utf8");

/** The one inline-code snippet in shippediduda's SKILL.md that contains `marker`. */
const shipSnippet = (marker: string) => {
	const found = [...shipFile("SKILL.md").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((code) => code.includes(marker));
	assert.equal(found.length, 1, `exactly one snippet contains ${marker}`);
	return found[0];
};

/** The environment with a throwaway git identity, so a skill snippet's own `git merge` or `git commit` can run. */
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

const sh = (cwd: string, command: string, env: NodeJS.ProcessEnv = gitEnv) =>
	spawnSync("bash", ["-c", command], { cwd, env, encoding: "utf8" });

test("every shippediduda snippet sets each shell variable it reads: agents run snippets in separate shells (retro of Pibbi #229)", () => {
	for (const file of ["SKILL.md", "FAILURES.md", "CLEANUP.md"]) {
		for (const [, code] of shipFile(file).matchAll(/`([^`\n]+)`/g)) {
			const set = new Set([...code.matchAll(/(?:^|[\s;(&|{])([A-Za-z_]\w*)=|\bfor ([A-Za-z_]\w*) in\b/g)].map((m) => m[1] ?? m[2]));
			for (const [, name] of code.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
				assert.ok(set.has(name), `${file}: \`${code}\` reads $${name}, set in another snippet's shell`);
			}
		}
	}
});

/** Runs git in `cwd` with a throwaway identity, failing the test on a non-zero exit; returns stdout trimmed. */
const gitIn = (cwd: string, args: string) => {
	const r = sh(cwd, `git ${args}`);
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
};

/** A scratch dir whose bin/ shadows `sleep` (records the seconds and returns at once) and, once written, `gh`. */
const scratch = (prefix: string) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const bin = path.join(root, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${root}/slept"\n`, { mode: 0o755 });
	const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : "");
	return {
		root,
		env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
		forge: (body: string) => fs.writeFileSync(path.join(bin, "forge"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 }),
		read,
		slept: () => read("slept").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0),
		reset: (...files: string[]) => files.forEach((f) => fs.rmSync(path.join(root, f), { force: true })),
		done: () => fs.rmSync(root, { recursive: true, force: true }),
	};
};

test("shippediduda's step 7 push cannot run when <default> touched the branch's files, and only the user overrides it (Pibbi #226)", () => {
	const push = shipSnippet("merge-tree --write-tree HEAD origin/<default>");
	assert.match(push, /&& git push\b/);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-push-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const commit = (dir: string, file: string, text: string) => {
			fs.writeFileSync(path.join(dir, file), text);
			gitIn(dir, `add ${file}`);
			gitIn(dir, `commit -q -m ${file}`);
		};
		commit(work, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		commit(work, "a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
		const moveMain = (file: string, text: string) => {
			gitIn(other, "pull -q origin main");
			commit(other, file, text);
			gitIn(other, "push -q origin HEAD:main");
		};
		const run = () => sh(work, push.replaceAll("<default>", "main"));
		const pushed = () => sh(work, "git ls-remote --heads origin feature").stdout.trim() !== "";
		moveMain("b.txt", "elsewhere\n");
		assert.equal(run().status, 0, "main moved outside the branch's files: no merge needed");
		assert.equal(pushed(), true);
		gitIn(work, "push -q origin --delete feature");
		moveMain("a.txt", "one\ntwo\nthree\nfour\nFIVE\n");
		assert.notEqual(run().status, 0, "main touched the branch's own file");
		assert.equal(pushed(), false, "nothing is pushed");
		gitIn(work, "merge -q --no-edit origin/main");
		assert.equal(run().status, 0, "the gated push succeeds once main is merged");
		assert.equal(pushed(), true);
		gitIn(work, "push -q origin --delete feature");
		// A conflict with no file name in common: a file where the branch made a directory.
		fs.mkdirSync(path.join(work, "d"));
		commit(work, "d/x", "x\n");
		moveMain("d", "a file\n");
		assert.notEqual(run().status, 0, "a conflict blocks the push");
		assert.equal(pushed(), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's push gate retries a fetch that fails with 'cannot lock ref' and gives up on any other error (Pibbi #324)", () => {
	const push = shipSnippet("merge-tree --write-tree HEAD origin/<default>").replaceAll("<default>", "main");
	const s = scratch("ship-lock-");
	try {
		const real = sh(s.root, "command -v git").stdout.trim();
		// A git shim whose fetch fails with `$ERR` until `$FAILS` calls have been made, then runs the real git.
		fs.writeFileSync(
			path.join(s.root, "bin", "git"),
			`#!/usr/bin/env bash\nif [ "$1" = fetch ]; then n=$(( $(cat "${s.root}/fetches" 2>/dev/null || echo 0) + 1 )); echo $n >"${s.root}/fetches"; if [ $n -le "$FAILS" ]; then echo "$ERR" >&2; exit 1; fi; fi\nexec ${real} "$@"\n`,
			{ mode: 0o755 },
		);
		gitIn(s.root, "init -q --bare -b main origin.git");
		gitIn(s.root, "clone -q origin.git work");
		const work = path.join(s.root, "work");
		gitIn(work, "commit -q --allow-empty -m base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		const lock = "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def";
		const once = (fails: number, err: string) => {
			s.reset("fetches", "slept");
			const r = sh(work, push, { ...s.env, FAILS: String(fails), ERR: err });
			const pushed = sh(work, "git ls-remote --heads origin feature").stdout.trim() !== "";
			gitIn(work, "push -q origin --delete feature || true");
			return [r.status === 0, Number(s.read("fetches")), s.slept(), pushed];
		};
		assert.deepEqual(once(0, lock), [true, 1, 0, true], "[ok, fetches, seconds slept, pushed]: no failure, no wait");
		assert.deepEqual(once(2, lock), [true, 3, 6, true], "two lock races are retried with a growing backoff");
		assert.deepEqual(once(99, lock), [false, 4, 20, false], "four tries, then the gate fails and pushes nothing");
		assert.deepEqual(once(99, "fatal: unable to access origin"), [false, 1, 0, false], "any other fetch error is not retried");
	} finally {
		s.done();
	}
});

test("shippediduda's step 7 reruns the check only when merging <default> touched the PR's own files (Pibbi #229)", () => {
	const merge = shipSnippet("git fetch origin <default> && git merge origin/<default>").replaceAll("<default>", "main");
	const overlaps = shipSnippet("git diff --name-only HEAD^1 HEAD").replaceAll("<default>", "main");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-remerge-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const write = (cwd: string, file: string, text: string) => fs.writeFileSync(path.join(cwd, file), text);
		write(work, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
		write(work, "b.txt", "b\n");
		gitIn(work, "add -A");
		gitIn(work, "commit -q -m base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		write(work, "a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
		gitIn(work, "commit -q -am feature");
		gitIn(other, "pull -q origin main");
		const moveMain = (file: string, text: string) => {
			write(other, file, text);
			gitIn(other, `commit -q -am ${file}`);
			gitIn(other, "push -q origin HEAD:main");
		};
		// The agent runs the merge and the check in separate shells, as it does across tool calls.
		const mergeMain = () => sh(work, merge).status;
		const check = () => sh(work, overlaps).status;
		assert.notEqual(check(), 0, "no merge commit on HEAD: nothing to check");
		moveMain("b.txt", "b changed\n");
		assert.equal(mergeMain(), 0);
		assert.notEqual(check(), 0, "main changed only b.txt, which the PR leaves alone: no rerun");
		moveMain("a.txt", "one\ntwo\nthree\nfour\nFIVE\n");
		assert.equal(mergeMain(), 0);
		assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "ONE\ntwo\nthree\nfour\nFIVE\n", "the merge went through");
		assert.equal(check(), 0, "main changed a.txt, which the PR changed too: rerun the check");
		// A conflict resolved to main's side: the PR's post-merge diff no longer lists a.txt, yet the merge rewrote it.
		moveMain("a.txt", "uno\ntwo\nthree\nfour\nFIVE\n");
		assert.notEqual(mergeMain(), 0, "the merge conflicts");
		gitIn(work, "checkout --theirs a.txt");
		gitIn(work, "add a.txt");
		gitIn(work, "commit -q --no-edit");
		assert.equal(sh(work, "git diff --name-only origin/main...HEAD").stdout.trim(), "", "a.txt left the PR's diff");
		assert.equal(check(), 0, "a conflict on the PR's file, resolved in other calls: rerun the check");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's reachability loop exits zero once the forge answers and non-zero after the sixth miss", () => {
	const loop = shipSnippet("forge api zen");
	const s = scratch("ship-zen-");
	try {
		s.forge(`n=$(( $(cat "${s.root}/calls" 2>/dev/null || echo 0) + 1 )); echo $n >"${s.root}/calls"; [ $n -ge "$(cat "${s.root}/answer-at")" ]`);
		const once = (answerAt: number) => {
			s.reset("calls", "slept");
			fs.writeFileSync(path.join(s.root, "answer-at"), String(answerAt));
			return [sh(s.root, loop, s.env).status, Number(s.read("calls")), s.slept()];
		};
		assert.deepEqual(once(3), [0, 3, 60], "[exit, forge calls, seconds slept] when the third try answers");
		assert.deepEqual(once(99), [1, 6, 150], "six tries, no sleep after the last, and a non-zero exit");
	} finally {
		s.done();
	}
});

test("shippediduda's overlap check finds its fork point and distinguishes a merged PR already in the branch", () => {
	const counts = shipSnippet("<mergeCommit.oid> \"$(git rev-list").replaceAll("<default>", "main");
	const inBranch = shipSnippet("git merge-base --is-ancestor <mergeCommit.oid> HEAD");
	const fork = counts.match(/"(\$\(git rev-list[^"]+)"/)?.[1];
	assert.ok(fork, "the check computes the fork point itself");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-fork-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const commit = (cwd: string, msg: string) => (gitIn(cwd, `commit -q --allow-empty -m ${msg}`), gitIn(cwd, "rev-parse HEAD"));
		const before = commit(work, "merged-before-fork");
		const base = commit(work, "base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		commit(work, "feature-1");
		gitIn(other, "pull -q origin main");
		const after = commit(other, "merged-after-fork");
		gitIn(other, "push -q origin HEAD:main");
		gitIn(work, "fetch -q origin");
		gitIn(work, "merge -q --no-edit origin/main");
		commit(work, "feature-2");
		assert.equal(sh(work, `git rev-parse "${fork}"`).stdout.trim(), base, "the fork is the base, not the merged-in main");
		const isDuplicate = (oid: string) => sh(work, counts.replace("<mergeCommit.oid>", oid)).status !== 0;
		assert.equal(isDuplicate(after), true, "a PR merged after the fork counts");
		assert.equal(isDuplicate(before), false, "a PR merged before the fork is work the branch builds on");
		const alreadyInBranch = (oid: string) => sh(work, inBranch.replace("<mergeCommit.oid>", oid)).status === 0;
		assert.equal(alreadyInBranch(after), true, "the merged PR is in the branch after <default> was merged");
		const unmerged = commit(other, "merged-elsewhere");
		gitIn(other, "push -q origin HEAD:main");
		gitIn(work, "fetch -q origin");
		assert.equal(alreadyInBranch(unmerged), false, "a PR not merged into this branch is not in it");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("every Pibbi skill's frontmatter is valid YAML, so pi loads the skill", async () => {
	// A Pibbi skill's description once held a bare `: `, so pi dropped the skill and the CI load smoke caught it.
	const { parse } = await import("yaml");
	const dir = path.join(PACKAGE_ROOT, "skills", "pibbi");
	for (const name of fs.readdirSync(dir)) {
		const file = path.join(dir, name, "SKILL.md");
		if (!fs.existsSync(file)) continue;
		const head = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, "utf8"))?.[1] ?? "";
		const fm = parse(head) as { name?: string; description?: string };
		assert.equal(fm.name, name, `${name}: name`);
		assert.ok(fm.description, `${name}: description`);
	}
});

test("shippediduda reads a repo's risky kinds of change from <default>, and fails when they cannot be read (Pibbi #788)", () => {
	const block = [...shipFile("SKILL.md").matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((code) => code.includes("riskyChanges"));
	assert.equal(block.length, 1);
	const read = block[0].replaceAll("<default>", "main");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-risk-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		const work = path.join(root, "work");
		const push = (settings?: string) => {
			if (settings !== undefined) {
				fs.mkdirSync(path.join(work, ".pi"), { recursive: true });
				fs.writeFileSync(path.join(work, ".pi", "settings.json"), settings);
				gitIn(work, "add .pi");
			}
			gitIn(work, "commit -q --allow-empty -m s");
			gitIn(work, "push -q origin HEAD:main");
		};
		const run = () => sh(work, read);
		push();
		assert.deepEqual([run().status, run().stdout], [0, ""], "no settings file: no list");
		push('{"pibbi":{}}');
		assert.deepEqual([run().status, run().stdout], [0, ""], "no list");
		push('{"pibbi":{"riskyChanges":["production","data deletion"]}}');
		// The branch's own copy does not count.
		fs.writeFileSync(path.join(work, ".pi", "settings.json"), "{}");
		assert.deepEqual([run().status, run().stdout], [0, "production\ndata deletion\n"]);
		push("not json");
		assert.notEqual(run().status, 0, "unreadable settings are not an empty list");
		gitIn(work, "remote set-url origin ../gone.git");
		assert.notEqual(run().status, 0, "a failed fetch is not an empty list");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's overlap check sees ticket branches and conflict resolutions, not what <default> brought (Pibbi #788)", () => {
	const files = shipSnippet("--remerge-diff --name-only").replaceAll("<default>", "main");
	const hunks = shipSnippet("--remerge-diff -U0").replaceAll("<default>", "main");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-own-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const commit = (cwd: string, file: string, text: string) => {
			fs.writeFileSync(path.join(cwd, file), text);
			gitIn(cwd, `add ${file}`);
			gitIn(cwd, `commit -q -m ${file}`);
		};
		const lines = (first: string) => `${first}\ntwo\nthree\n`;
		commit(work, "clash.txt", lines("one"));
		commit(work, "same.txt", lines("one"));
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b spec");
		commit(work, "clash.txt", lines("spec"));
		commit(work, "same.txt", lines("identical"));
		gitIn(work, "checkout -q -b ticket");
		commit(work, "ticket.txt", "ticket\n");
		gitIn(work, "checkout -q spec");
		gitIn(work, "merge -q --no-ff --no-edit ticket");
		gitIn(other, "pull -q origin main");
		commit(other, "clash.txt", lines("main"));
		commit(other, "same.txt", lines("identical"));
		commit(other, "theirs.txt", "theirs\n");
		gitIn(other, "push -q origin HEAD:main");
		gitIn(work, "fetch -q origin");
		assert.notEqual(sh(work, "git merge --no-edit origin/main").status, 0, "clash.txt conflicts");
		commit(work, "clash.txt", lines("resolved"));
		assert.deepEqual(sh(work, files).stdout.trim().split("\n"), ["clash.txt", "same.txt", "ticket.txt"]);
		const of = (file: string) => sh(work, hunks.replace("<file>", file)).stdout;
		assert.match(of("clash.txt"), /^\+resolved$/m, "the conflict resolution is own work");
		assert.match(of("same.txt"), /^\+identical$/m, "a change <default> also has stays visible");
		assert.match(of("ticket.txt"), /^\+ticket$/m, "a merged ticket branch is own work");
		assert.doesNotMatch(of("theirs.txt"), /^diff /m, "what <default> brought is not");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's cleanup fetch tells a branch the forge deleted from a fetch that failed (Pibbi #788)", () => {
	const block = [...shipFile("CLEANUP.md").matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
	assert.equal(block.length, 1);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-clean-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		const work = path.join(root, "work");
		gitIn(work, "commit -q --allow-empty -m base");
		gitIn(work, "push -q origin HEAD:main HEAD:feature");
		const run = (branch = "feature") => sh(work, block[0].replace("<headRefName>", branch));
		assert.deepEqual([run().status, run().stdout], [0, "present\n"]);
		gitIn(work, "push -q origin --delete feature");
		assert.deepEqual([run().status, run().stdout], [0, "deleted\n"]);
		gitIn(work, "remote set-url origin ../gone.git");
		assert.notEqual(run().status, 0);
		assert.equal(run().stdout, "", "any other fetch error is neither");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
