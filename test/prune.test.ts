/**
 * `/pibbi prune`: the planner and the apply step, driven by a fake agent dir
 * (sessions tree + memory dirs) on disk with fixed mtimes and a fixed clock.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";

import pibbiExtension from "../extensions/pibbi.ts";
import { applyPrune, describePlan, liveWorktrees, planPrune, runPrune, scanPrune, type PrunePlan } from "../extensions/prune.ts";

const DAY = 24 * 60 * 60 * 1000;
/** The fixed clock the planner gets; fixture mtimes are relative to it, so the command (real clock) agrees. */
const NOW = Date.now();
const UUID = "01a230f3-8727-4093-907d-3eedf9ecb32e";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function touch(path: string, content: string, ageDays: number): string {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, content);
	const at = (NOW - ageDays * DAY) / 1000;
	utimesSync(path, at, at);
	return path;
}

/** A session file in `sessions/<dir>/`: header line with `cwd`, child when `parent` is set. */
function session(root: string, dir: string, file: string, cwd: string, ageDays: number, parent?: string): string {
	const header = { type: "session", version: 3, id: file, timestamp: "t", cwd, ...(parent ? { parentSession: parent } : {}) };
	return touch(join(root, "sessions", dir, `${file}.jsonl`), `${JSON.stringify(header)}\n`, ageDays);
}

/**
 * The fake machine:
 * - `gone-old`: cwd deleted, last activity 20 days ago → whole dir planned.
 * - `gone-new`: cwd deleted, last activity 5 days ago → dir kept, its 40-day child planned.
 * - `home`: cwd exists, old child (40d), young child (10d), old root (100d), young root (60d).
 * - `live-wt`: cwd is an existing git worktree, very old root and child → never planned.
 * - memory: two recovery files, one retired file, one fresh recovery file (kept),
 *   a failures.md with an exact duplicate (metadata comment differs).
 */
function fakeMachine() {
	const root = mkdtempSync(join(tmpdir(), "pibbi-prune-"));
	roots.push(root);
	const home = join(root, "home");
	const liveWt = join(root, "repo.feature");
	mkdirSync(home);
	mkdirSync(liveWt);
	const gone = join(root, "repo.deleted");
	const goneNew = join(root, "repo.deleted-recently");

	session(root, "gone-old", "a", gone, 25);
	session(root, "gone-old", "b", gone, 20, "x");
	session(root, "gone-new", "a", goneNew, 40, "x");
	session(root, "gone-new", "b", goneNew, 5);
	const homeMain = session(root, "home", "root-young", home, 60);
	session(root, "home", "root-old", home, 100);
	session(root, "home", "child-old", home, 40, homeMain);
	session(root, "home", "child-young", home, 10, homeMain);
	const current = session(root, "home", "current-old-child", home, 45, homeMain);
	session(root, "live-wt", "root", liveWt, 400);
	session(root, "live-wt", "child", liveWt, 400, "x");

	const mem = join(root, "pi-hermes-memory");
	const proj = join(root, "projects-memory", "work");
	touch(join(mem, `.failures.md.recovery-1764000000000-${UUID}`), "old", 3);
	touch(join(proj, `.MEMORY.md.recovery-1764000000001-${UUID}`), "old", 2);
	touch(join(proj, `.MEMORY.md.retired-1764000000002-${UUID}`), "old", 2);
	touch(join(proj, `.MEMORY.md.recovery-1764000000003-${UUID}`), "fresh", 0.1);
	touch(join(proj, "MEMORY.md"), "[fact] keep", 0);
	const failures = [
		"[failure] a <!-- created=2026-11-01, last=2026-11-01 -->",
		"[insight] b <!-- created=2026-11-02 -->",
		"[failure] a <!-- created=2026-11-03, last=2026-11-04 -->",
	].join("\n§\n");
	touch(join(mem, "failures.md"), failures, 0);

	return { root, home, liveWt, current };
}

function scanOf(m: ReturnType<typeof fakeMachine>) {
	return scanPrune({
		sessionsDir: join(m.root, "sessions"),
		memoryDirs: [join(m.root, "pi-hermes-memory"), join(m.root, "projects-memory")],
	});
}

/** The plan as `kind reason relative-path` lines, sorted, for literal comparison. */
function lines(plan: PrunePlan, root: string): string[] {
	return plan.actions.map((a) => `${a.kind} ${a.reason} ${relative(root, a.path)}`).sort();
}

test("a fake tree with a fixed clock yields the expected dry-run plan", async () => {
	const m = fakeMachine();
	const plan = planPrune({ scan: await scanOf(m), worktrees: [m.liveWt], currentSession: m.current, now: NOW });
	assert.deepEqual(lines(plan, m.root), [
		"delete-dir cwd gone 14+ days sessions/gone-old",
		"delete-file child session 30+ days sessions/gone-new/a.jsonl",
		"delete-file child session 30+ days sessions/home/child-old.jsonl",
		"delete-file memory recovery file pi-hermes-memory/.failures.md.recovery-1764000000000-" + UUID,
		"delete-file memory recovery file projects-memory/work/.MEMORY.md.recovery-1764000000001-" + UUID,
		"delete-file memory recovery file projects-memory/work/.MEMORY.md.retired-1764000000002-" + UUID,
		"delete-file root session 90+ days sessions/home/root-old.jsonl",
		"merge-duplicates 1 duplicate failure memory pi-hermes-memory/failures.md",
	]);
});

/** Every file under `dir`, relative to `root`. */
function filesUnder(dir: string, root: string): string[] {
	const out: string[] = [];
	const walk = (d: string) => {
		for (const name of readdirSync(d, { withFileTypes: true })) {
			const full = join(d, name.name);
			if (name.isDirectory()) walk(full);
			else out.push(relative(root, full));
		}
	};
	walk(dir);
	return out.sort();
}

test("--apply deletes exactly the planned items and merges duplicate failure memories", async () => {
	const m = fakeMachine();
	const before = filesUnder(m.root, m.root);
	const plan = planPrune({ scan: await scanOf(m), worktrees: [m.liveWt], currentSession: m.current, now: NOW });
	const result = await applyPrune(plan);

	assert.equal(result.done, plan.actions.length);
	assert.deepEqual(result.skipped, []);
	const deleted = before.filter((file) => !existsSync(join(m.root, file)));
	assert.deepEqual(deleted, [
		`pi-hermes-memory/.failures.md.recovery-1764000000000-${UUID}`,
		`projects-memory/work/.MEMORY.md.recovery-1764000000001-${UUID}`,
		`projects-memory/work/.MEMORY.md.retired-1764000000002-${UUID}`,
		"sessions/gone-new/a.jsonl",
		"sessions/gone-old/a.jsonl",
		"sessions/gone-old/b.jsonl",
		"sessions/home/child-old.jsonl",
		"sessions/home/root-old.jsonl",
	]);
	assert.equal(existsSync(join(m.root, "sessions", "gone-old")), false);
	assert.equal(
		readFileSync(join(m.root, "pi-hermes-memory", "failures.md"), "utf8"),
		"[failure] a <!-- created=2026-11-01, last=2026-11-01 -->\n§\n[insight] b <!-- created=2026-11-02 -->",
	);
});

test("--apply leaves a failures file alone when it changed after the scan", async () => {
	const m = fakeMachine();
	const plan = planPrune({ scan: await scanOf(m), worktrees: [m.liveWt], currentSession: m.current, now: NOW });
	const failures = join(m.root, "pi-hermes-memory", "failures.md");
	writeFileSync(failures, "[failure] new");
	const result = await applyPrune(plan);
	assert.deepEqual(result.skipped, [`${failures} (changed since the scan)`]);
	assert.equal(readFileSync(failures, "utf8"), "[failure] new");
});

test("existing worktree sessions and the current session are never planned", async () => {
	const m = fakeMachine();
	// The current session sits in a dir whose cwd is gone: the dir must not go whole.
	const gone = join(m.root, "repo.gone-but-current");
	session(m.root, "gone-current", "old-root", gone, 200);
	const current = session(m.root, "gone-current", "current", gone, 50, "x");
	// A session in a subdir of the live worktree counts as the worktree's.
	session(m.root, "live-wt-sub", "root", join(m.liveWt, "packages", "api"), 400);

	const plan = planPrune({ scan: await scanOf(m), worktrees: [m.liveWt], currentSession: current, now: NOW });
	const planned = lines(plan, m.root).filter((line) => /sessions\/(live-wt|gone-current)/.test(line));
	assert.deepEqual(planned, ["delete-file root session 90+ days sessions/gone-current/old-root.jsonl"]);
});

/** Drives `/pibbi prune` through the registered command with the fake agent dir. */
async function runCommand(m: ReturnType<typeof fakeMachine>, args: string): Promise<{ sent: string; gitCwds: string[] }> {
	let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
	let sent = "";
	const gitCwds: string[] = [];
	pibbiExtension({
		registerCommand: (_name, options) => {
			handler = options.handler;
		},
		// `git rev-parse --show-toplevel` per existing cwd: only the worktree is inside a git work tree.
		exec: async (_command, argv) => {
			const cwd = argv[1];
			gitCwds.push(cwd);
			if (cwd !== m.liveWt) return { code: 128, stdout: "", stderr: "not a git repository" };
			return { code: 0, stdout: `${m.liveWt}\n` };
		},
		sendMessage: (message) => {
			sent = message.content;
		},
		getSettings: () => ({}),
		setModel: async () => true,
		setThinkingLevel: () => undefined,
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = m.root;
	try {
		await handler?.(args, {
			hasUI: false,
			sessionManager: { getSessionFile: () => m.current },
			ui: { confirm: async () => true, notify: () => undefined },
		});
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
	return { sent, gitCwds };
}

test("/pibbi prune lists the plan and deletes nothing; --apply executes it", async () => {
	const m = fakeMachine();
	const before = filesUnder(m.root, m.root);
	const dry = await runCommand(m, "prune");
	assert.deepEqual(filesUnder(m.root, m.root), before);
	assert.match(dry.sent, /^Prune dry run: 8 actions/);
	assert.match(dry.sent, new RegExp(`cwd gone 14\\+ days.*\\n.*${join(m.root, "sessions", "gone-old")}`));
	assert.match(dry.sent, /child session 30\+ days: 2 files/);
	for (const file of ["sessions/gone-new/a.jsonl", "sessions/home/child-old.jsonl", "sessions/home/root-old.jsonl"]) {
		assert.ok(dry.sent.includes(`  ${join(m.root, file)}`), `${file} listed by path`);
	}
	assert.match(dry.sent, /\/pibbi prune --apply/);
	assert.ok(dry.gitCwds.includes(m.liveWt), "the live worktree is asked about");

	const applied = await runCommand(m, "prune --apply");
	assert.match(applied.sent, /^Pruned 8 actions/);
	assert.equal(existsSync(join(m.root, "sessions", "gone-old")), false);
	assert.equal(existsSync(join(m.root, "sessions", "live-wt", "root.jsonl")), true);
	assert.equal(existsSync(m.current), true);
});

test("describePlan lists every file deletion by path under its rule", () => {
	const plan: PrunePlan = {
		actions: [
			{ kind: "delete-file", reason: "child session 30+ days", path: "/s/a.jsonl", size: 1024 },
			{ kind: "delete-file", reason: "memory recovery file", path: "/m/.x.recovery", size: 1024 },
			{ kind: "delete-file", reason: "child session 30+ days", path: "/s/b.jsonl", size: 1024 },
		],
	};
	assert.deepEqual(describePlan(plan), [
		"child session 30+ days: 2 files (2 KB)",
		"  /s/a.jsonl",
		"  /s/b.jsonl",
		"memory recovery file: 1 file (1 KB)",
		"  /m/.x.recovery",
	]);
});

test("liveWorktrees protects main checkouts and linked worktrees alike, not plain dirs", async () => {
	const answers: Record<string, { code: number; stdout: string }> = {
		"/repo/sub": { code: 0, stdout: "/repo\n" },
		"/repo.feature": { code: 0, stdout: "/repo.feature\n" },
		"/plain": { code: 128, stdout: "" },
	};
	const live = await liveWorktrees(Object.keys(answers), async (_command, argv) => answers[argv[1]]);
	assert.deepEqual(live.sort(), ["/repo", "/repo.feature"]);
});

const LOCK = "[failure] The install fails when the lock file is stale: delete the lock file and run the install again";
const LOCK_AGAIN = "[tool-quirk] When the lock file is stale the install fails; delete that lock file, then run install again";
const OTHER = "[insight] Screenshots of the settings page need the dark theme switched on before the browser starts";
const at = (text: string, created: string, project?: string) =>
	`${text} <!-- created=${created}, last=${created}${project ? `, project64=${Buffer.from(project).toString("base64url")}` : ""} -->`;

/** An agent dir with one failures file, a checkout of `o/tool` its sessions ran in, and a forge that knows `issues`. */
function failureMachine(entries: string[], issues: Record<string, object | string> = {}, onAsk = () => {}) {
	const root = mkdtempSync(join(tmpdir(), "pibbi-prune-"));
	roots.push(root);
	const checkout = join(root, "tool");
	mkdirSync(checkout);
	for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/o/tool.git"]]) assert.equal(spawnSync("git", args, { cwd: checkout }).status, 0);
	session(root, "tool", "now", checkout, 0);
	const file = touch(join(root, "pi-hermes-memory", "failures.md"), entries.join("\n§\n"), 0);
	const asked: string[] = [];
	const run = (args: string) =>
		runPrune({
			args,
			agentDir: root,
			now: NOW,
			exec: async (command, argv) => {
				if (command === "git") return { code: 0, stdout: `${checkout}\n` };
				const name = `${argv[0].replace("GH_REPO=", "")} ${argv.at(-1)}`;
				asked.push(name);
				onAsk();
				const issue = issues[name];
				return issue ? { code: 0, stdout: typeof issue === "string" ? issue : JSON.stringify(issue) } : { code: 1, stdout: "" };
			},
		});
	return { run, asked, entries: () => readFileSync(file, "utf8").split("\n§\n"), file };
}
const idOf = (report: string, heading: RegExp) => new RegExp(`${heading.source}.*\\[([0-9a-f]{8})\\]`).exec(report)?.[1] ?? assert.fail(`no ${heading} in ${report}`);

test("near-identical failure entries are shown as a group, and merged only once their id is confirmed", async () => {
	const all = [at(LOCK, "2026-11-01"), at(OTHER, "2026-11-02"), at(LOCK_AGAIN, "2026-11-03")];
	const m = failureMachine(all);
	const dry = await m.run("");
	const id = idOf(dry, /near-identical/);
	assert.ok(dry.includes(`  keep: ${LOCK_AGAIN}`), dry);
	assert.ok(dry.includes(`  drop: ${LOCK}`), dry);
	assert.ok(!dry.includes(OTHER));
	assert.deepEqual(m.entries(), all);

	assert.doesNotMatch(await m.run("--apply"), /Dropped/);
	assert.deepEqual(m.entries(), all, "a plain --apply merges nothing by similarity");

	assert.match(await m.run("--apply 00000000"), /00000000.*nothing/i);
	assert.match(await m.run(id), /^Usage/);
	assert.deepEqual(m.entries(), all);

	assert.match(await m.run(`--apply ${id}`), /Dropped 1 entry/);
	assert.deepEqual(m.entries(), all.slice(1));
});

test("an id is of the entries shown: once one of them changed it confirms nothing", async () => {
	const m = failureMachine([at(LOCK, "2026-11-01"), at(LOCK_AGAIN, "2026-11-03")]);
	const id = idOf(await m.run(""), /near-identical/);
	const changed = [at(`${LOCK} twice`, "2026-11-01"), at(LOCK_AGAIN, "2026-11-03")];
	writeFileSync(m.file, changed.join("\n§\n"));
	assert.match(await m.run(`--apply ${id}`), /nothing/i);
	assert.deepEqual(m.entries(), changed);
});

test("entries of two projects, short ones and a chain of small differences are not one group", async () => {
	const words = (from: number) => `[failure] ${Array.from({ length: 12 }, (_, i) => `word${from + i}`).join(" ")}`;
	const m = failureMachine([
		at(LOCK, "2026-11-01", "one"), at(LOCK_AGAIN, "2026-11-02", "two"),
		at("[failure] run it again", "2026-11-01"), at("[failure] run it again now", "2026-11-01"),
		at(words(0), "2026-11-01"), at(words(3), "2026-11-01"), at(words(6), "2026-11-01"),
	]);
	const dry = await m.run("");
	assert.equal(dry.match(/near-identical/g)?.length, 1, dry);
	assert.ok(!dry.includes(words(6)) && !dry.includes(LOCK) && !dry.includes("run it again"), dry);
});

test("entries citing a closed issue or a merged pull request are shown, and removed only once confirmed", async () => {
	const url = "https://git.example.com/me/app/pulls/9";
	const closed = at("[tool-quirk] Pass --force until #12 is fixed", "2026-11-01", "tool");
	const merged = at(`[failure] The upload needs two tries, see ${url}`, "2026-11-02");
	const kept = [
		at("[failure] The cache is cold after a restart (#13)", "2026-11-03", "tool"),
		at("[failure] Closed without a merge: o/tool#14", "2026-11-04", "tool"),
		at("[failure] No project says whose #12 this is", "2026-11-05"),
		at("[failure] Could not be read: #15", "2026-11-06", "tool"),
	];
	const m = failureMachine([closed, merged, ...kept], {
		"github.com/o/tool repos/{owner}/{repo}/issues/12": { state: "closed" },
		"github.com/o/tool repos/{owner}/{repo}/issues/13": { state: "open" },
		"github.com/o/tool repos/{owner}/{repo}/issues/14": { state: "closed", pull_request: { merged_at: null } },
		"git.example.com/me/app repos/{owner}/{repo}/issues/9": { state: "closed", pull_request: { merged_at: "2026-11-09T00:00:00Z" } },
	});
	const dry = await m.run("");
	const id = idOf(dry, /cites closed issue o\/tool#12/);
	assert.match(dry, /cites merged pull request git\.example\.com\/me\/app#9/);
	assert.ok(dry.includes("  drop: [tool-quirk] Pass --force until #12 is fixed"), dry);
	assert.equal(dry.match(/^cites/gm)?.length, 2, dry);
	assert.match(dry, /o\/tool#15 could not be read/);
	assert.equal(new Set(m.asked).size, m.asked.length, "each is asked once");

	m.asked.length = 0;
	await m.run("--apply");
	assert.deepEqual(m.asked, []);
	assert.equal(m.entries().length, 6);

	assert.match(await m.run(`--apply ${id}`), /Dropped 1 entry/);
	assert.deepEqual(m.entries(), [merged, ...kept]);
});

test("a failures file another session writes while the forge is asked is left alone", async () => {
	const closed = at("[failure] Until #12 is fixed", "2026-11-01", "tool");
	const added = at(OTHER, "2026-11-02");
	let write = false;
	const m = failureMachine([closed], { "github.com/o/tool repos/{owner}/{repo}/issues/12": { state: "closed" } }, () => {
		if (write) writeFileSync(m.file, [closed, added].join("\n§\n"));
	});
	const id = idOf(await m.run(""), /cites closed issue/);
	write = true;
	const report = await m.run(`--apply ${id}`);
	assert.match(report, /Dropped 0 entries/);
	assert.match(report, /Skipped: .*failures\.md \(changed since the scan\)/);
	assert.deepEqual(m.entries(), [closed, added]);
});

test("an answer of the forge that is no JSON leaves the entry unlisted", async () => {
	const m = failureMachine([at("[failure] Until #12 is fixed", "2026-11-01", "tool")], { "github.com/o/tool repos/{owner}/{repo}/issues/12": "<html>" });
	assert.match(await m.run(""), /o\/tool#12 could not be read/);
});

test("a project's own failures file says whose issue a bare number is", async () => {
	const m = failureMachine([], { "github.com/o/tool repos/{owner}/{repo}/issues/12": { state: "closed" } });
	touch(join(m.file, "../../projects-memory/tool/failures.md"), at("[failure] Until #12 is fixed", "2026-11-01"), 0);
	assert.match(await m.run(""), /cites closed issue o\/tool#12/);
});
