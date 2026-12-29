/**
 * scripts/slim-sync against a throwaway Pibbi checkout and a local bare remote, with `pi`, `gh`
 * and `wt` stubbed on PATH: a drift fix lands on a `slim-sync/*` branch and a PR, never on main;
 * a plain install only reports; an open sync PR is not duplicated.
 */
import { test } from "node:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "./expect.ts";
import { tmpDir } from "./sandbox.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/slim-sync", import.meta.url));

const PI_STUB = `#!/usr/bin/env bash
echo "pi $* SLIM_ACCEPT=\${SLIM_ACCEPT:-} SLIM_BASELINE=\${SLIM_BASELINE:-} SLIM_SYNC_RUN=\${SLIM_SYNC_RUN:-}" >> "$T/calls.log"
[[ $1 == --version ]] && { echo "9.9.9"; exit 0; }
drift=\${PI_CODING_AGENT_DIR}/slim-drift.json
if [[ \${*: -1} == "reply ok" ]]; then
	# The installed slim's regex flags a stale block even after the worktree fixes it.
	if [[ -f $T/stale ]]; then echo '{"changed":{},"stale":["<x>"]}' > "$drift"
	elif [[ \${SLIM_ACCEPT:-} == 1 ]]; then echo '{"desc:Agent":"new"}' > "$SLIM_BASELINE"; rm -f "$drift"
	elif [[ -f $T/fixed ]]; then rm -f "$drift"
	else echo '{"changed":{"desc:Agent":"x"},"stale":[]}' > "$drift"; fi
	exit 0
fi
echo "// fixed" >> extensions/slim.ts
touch "$T/fixed"
echo "SLIM-SYNC: OK"
`;

// The machine's job slots: note the job, then run it.
const HEAVY_STUB = `#!/usr/bin/env bash
echo "heavy $*" >> "$T/calls.log"
FAKE_HEAVY=1 exec "$@"
`;

// Says whether a test run came through heavy.
const TEST_SCRIPT = (calls: string) => `echo "tests heavy=$FAKE_HEAVY" >> "${calls}"`;

// PATH without the machine's own heavy, so no test depends on it.
const PATH_WITHOUT_HEAVY = (process.env.PATH ?? "").split(delimiter).filter((dir) => !existsSync(join(dir, "heavy"))).join(delimiter);

// Everything scripts/slim-sync and its stubs run. A fixture without wt gets a PATH of symlinks to these,
// wt left out: on this machine wt lives beside them in /usr/bin, so no directory filter can hide it.
const RUN_TOOLS = ["bash", "sh", "readlink", "dirname", "mkdir", "flock", "date", "jq", "git", "awk", "tr", "head", "cat", "cp", "rm", "touch", "tail", "timeout", "grep", "node", "npm"];
function runToolPaths(tools: string[]): string[] {
	return execFileSync("sh", ["-c", 'for tool in "$@"; do command -v "$tool" || { echo "slim-sync test: missing tool: $tool" >&2; exit 1; }; done', "sh", ...tools], { encoding: "utf8" }).trim().split("\n");
}

const GH_STUB = `#!/usr/bin/env bash
echo "gh $*" >> "$T/calls.log"
if [[ $1 == pr && $2 == list ]]; then cat "$T/open-prs.json" 2>/dev/null || echo '[]'; exit 0; fi
if [[ $1 == pr && $2 == create ]]; then echo "https://github.com/acme/pibbi/pull/7"; exit 0; fi
exit 1
`;

// The worktree tool's create path: a sibling worktree on a new branch. Without --no-hooks its pre-switch
// hook runs first and fast-forwards the checkout it was started from.
const WT_STUB = `#!/usr/bin/env bash
echo "wt $*" >> "$T/calls.log"
branch= base=
if [[ $1 == remove ]]; then
  shift
  while [[ $# -gt 0 ]]; do case $1 in --foreground|-D|-f|--force) ;; *) branch=$1 ;; esac; shift; done
  path=$(git worktree list --porcelain | awk -v ref="branch refs/heads/$branch" '/^worktree /{p=substr($0, 10)} $0 == ref {print p}')
  git worktree remove --force "$path"
  git branch -D "$branch"
  exit
fi
[[ " $* " == *" --no-hooks "* ]] || git merge -q --ff-only origin/main
while [[ $# -gt 0 ]]; do case $1 in switch|--no-cd|--no-hooks|--yes|-y) ;; --create|-c) ;; --base|-b) base=$2; shift ;; *) branch=$1 ;; esac; shift; done
git worktree add -q -b "$branch" "$PWD.\${branch//\\//-}" "$base"
`;

function sh(cwd: string, ...args: string[]) {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture(options: { git: boolean; heavy?: boolean; wt?: boolean }) {
	const t = tmpDir("slim-sync-");
	const bin = join(t, "bin");
	mkdirSync(bin);
	for (const [name, body] of [["pi", PI_STUB], ["gh", GH_STUB], ...(options.wt === false ? [] : [["wt", WT_STUB]]), ["go", "#!/bin/sh\n"], ...(options.heavy ? [["heavy", HEAVY_STUB]] : [])]) {
		writeFileSync(join(bin, name), body);
		chmodSync(join(bin, name), 0o755);
	}
	const root = join(t, "pibbi");
	mkdirSync(join(root, "scripts"), { recursive: true });
	mkdirSync(join(root, "extensions"));
	mkdirSync(join(root, "config"));
	cpSync(SCRIPT, join(root, "scripts", "slim-sync"));
	writeFileSync(join(root, "extensions", "slim.ts"), "// slim\n");
	writeFileSync(join(root, "config", "slim-baseline.json"), "{}\n");
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fx", scripts: { test: TEST_SCRIPT(join(t, "calls.log")), typecheck: "node -e 0", "test:go": `echo test:go >> "${join(t, "calls.log")}"` } }));
	writeFileSync(join(root, "package-lock.json"), JSON.stringify({ name: "fx", lockfileVersion: 3, requires: true, packages: { "": { name: "fx" } } }));
	writeFileSync(join(root, ".gitignore"), "node_modules\n");
	if (options.git) {
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(t, "remote.git")]);
		sh(root, "init", "-q", "-b", "main");
		sh(root, "config", "user.email", "t@t");
		sh(root, "config", "user.name", "t");
		sh(root, "add", "-A");
		sh(root, "commit", "-q", "-m", "init");
		sh(root, "remote", "add", "origin", join(t, "remote.git"));
		sh(root, "push", "-q", "-u", "origin", "main");
	}
	let path = `${bin}:${PATH_WITHOUT_HEAVY}`;
	if (options.wt === false) {
		const tools = join(t, "tools");
		mkdirSync(tools);
		const paths = runToolPaths(RUN_TOOLS);
		RUN_TOOLS.forEach((name, i) => symlinkSync(paths[i], join(tools, name)));
		path = `${bin}:${tools}`;
	}
	const env = {
		...process.env,
		T: t,
		PATH: path,
		PI_CODING_AGENT_DIR: join(t, "agent"),
		XDG_STATE_HOME: join(t, "state"),
		XDG_RUNTIME_DIR: t,
		PI_PROVIDER: "prov",
		PI_MODEL: "mod",
		GIT_AUTHOR_NAME: "t",
		GIT_AUTHOR_EMAIL: "t@example.com",
		GIT_COMMITTER_NAME: "t",
		GIT_COMMITTER_EMAIL: "t@example.com",
	};
	mkdirSync(env.PI_CODING_AGENT_DIR);
	const run = (...args: string[]) => spawnSync(join(root, "scripts", "slim-sync"), args, { env, encoding: "utf8", timeout: 120_000 });
	const calls = () => (existsSync(join(t, "calls.log")) ? readFileSync(join(t, "calls.log"), "utf8") : "");
	const log = () => readFileSync(join(t, "state", "slim-sync.log"), "utf8");
	return { t, bin, root, env, run, calls, log };
}

test("drift in a dev checkout becomes a PR on a slim-sync/* branch; main is never committed to", () => {
	const fx = fixture({ git: true });
	const mainBefore = sh(fx.root, "rev-parse", "main");
	const result = fx.run();
	expect(`${result.status} ${result.stderr}`).toBe("0 ");

	expect(sh(fx.root, "rev-parse", "main")).toBe(mainBefore);
	expect(sh(fx.root, "rev-parse", "origin/main")).toBe(mainBefore);
	expect(sh(fx.root, "branch", "--show-current")).toBe("main");
	expect(sh(fx.root, "status", "--porcelain")).toBe("");

	const remote = join(fx.t, "remote.git");
	expect(sh(remote, "rev-parse", "main")).toBe(mainBefore);
	const changed = sh(remote, "diff", "--name-only", "main", "slim-sync/9.9.9").split("\n").sort();
	expect(changed).toEqual(["config/slim-baseline.json", "extensions/slim.ts"]);

	const calls = fx.calls();
	expect(calls).toMatch(/^test:go$/m); // `npm test` leaves the Go tests out
	expect(calls).toMatch(/gh pr create --draft .*--base main .*--head slim-sync\/9\.9\.9/);
	// Both the check and the fix run on the session's own model.
	const runs = calls.split("\n").filter((l) => l.startsWith("pi -p"));
	expect(runs.length).toBeGreaterThanOrEqual(3);
	for (const line of runs) expect(line).toMatch(/--provider prov --model mod/);
	// None of them may start a nested slim-sync from slim's auto-sync at a main session's first prompt.
	expect(calls).not.toMatch(/SLIM_SYNC_RUN=(?!1)/);
	expect(calls.match(/SLIM_SYNC_RUN=1/g)?.length).toBeGreaterThanOrEqual(runs.length);
	expect(fx.log()).toMatch(/OK: opened https:\/\/github\.com\/acme\/pibbi\/pull\/7/);
});

test("a plain install reports the drift and skips the fix", () => {
	const fx = fixture({ git: false });
	const result = fx.run();
	expect(result.status).toBe(0);
	expect(fx.log()).toMatch(/SKIP: .*not a git checkout/);
	expect(fx.calls()).not.toMatch(/gh pr create/);
	expect(fx.calls()).not.toMatch(/wt switch/);
});

test("an open slim-sync PR is not duplicated", () => {
	const fx = fixture({ git: true });
	writeFileSync(join(fx.t, "open-prs.json"), JSON.stringify([{ headRefName: "slim-sync/9.9.8", url: "https://github.com/acme/pibbi/pull/6" }]));
	const result = fx.run();
	expect(result.status).toBe(0);
	expect(fx.log()).toMatch(/SKIP: .*pull\/6/);
	expect(fx.calls()).not.toMatch(/gh pr create/);
	expect(fx.calls()).not.toMatch(/wt switch/);
});

test("a stale block the installed slim still flags after the fix still becomes a PR", () => {
	const fx = fixture({ git: true });
	writeFileSync(join(fx.t, "stale"), "");
	const result = fx.run();
	expect(`${result.status} ${result.stderr}`).toBe("0 ");
	expect(fx.calls()).toMatch(/gh pr create/);
	expect(fx.log()).toMatch(/stale blocks still flagged/);
});

/** Holds slim-sync's lock, as a running copy does, until the returned function is called. */
async function holdLock(t: string) {
	const holder = spawn("flock", [join(t, "slim-sync.lock"), "sh", "-c", "echo held; read _"], { stdio: ["pipe", "pipe", "inherit"] });
	await new Promise((resolve) => holder.stdout.once("data", resolve));
	return () => void holder.stdin.end();
}

test("with the lock held, a second slim-sync exits at once and runs no pi, worktree or tests", async () => {
	const fx = fixture({ git: true });
	const release = await holdLock(fx.t);
	try {
		const before = Date.now();
		const result = fx.run();
		expect(Date.now() - before).toBeLessThanOrEqual(10_000);
		expect(result.status).toBe(2);
		// The line /slim-sync shows: the log's last OK:/SKIP:/no drift one.
		expect(fx.log()).toMatch(/^SKIP: another slim-sync run is active$/m);
		expect(result.stderr).toMatch(/another slim-sync run is active/);

		// A run that did not happen is not a success, and a check says neither "no drift" nor "drift" (exit 0 and 1).
		const check = fx.run("--check-only");
		expect(check.status).toBe(2);
		expect(check.stderr).toMatch(/another slim-sync run is active/);
		expect(`${check.stdout}${check.stderr}`).not.toMatch(/no drift/);
		expect(fx.calls()).toBe("");
	} finally {
		release();
	}
});

test("with a heavy on PATH, the typecheck and tests go through it", () => {
	const fx = fixture({ git: true, heavy: true });
	const result = fx.run();
	expect(`${result.status} ${result.stderr}`).toBe("0 ");
	expect(fx.calls()).toMatch(/^heavy timeout 1800 bash -c .*npm test/m);
	expect(fx.calls()).toMatch(/^tests heavy=1$/m);
	expect(fx.calls()).toMatch(/^test:go$/m);
});

test("without heavy, the tests run directly", () => {
	const fx = fixture({ git: true });
	const result = fx.run();
	expect(`${result.status} ${result.stderr}`).toBe("0 ");
	expect(fx.calls()).toMatch(/^tests heavy=$/m);
	expect(fx.calls()).not.toMatch(/^heavy /m);
});

// coreutils timeout, except that the typecheck-and-tests job has run out of time: 124, at once.
const TIMED_OUT_STUB = `#!/usr/bin/env bash
echo "timeout $1 $2" >> "$T/calls.log"
[[ $2 == bash ]] && exit 124
exec "${execFileSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).trim()}" "$@"
`;

for (const heavy of [true, false])
	test(`a typecheck and test run past its 30 minutes fails as timed out, ${heavy ? "with" : "without"} heavy`, () => {
		const fx = fixture({ git: true, heavy });
		writeFileSync(join(fx.bin, "timeout"), TIMED_OUT_STUB, { mode: 0o755 });
		const result = fx.run();
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(/typecheck or tests timed out/);
		expect(fx.log()).toMatch(/^FAIL: typecheck or tests timed out/m);
		expect(fx.calls()).toMatch(/^timeout 1800 bash$/m);
		expect(fx.calls()).not.toMatch(/gh pr create/);
		expect(spawnSync("git", ["-C", fx.root, "show-ref", "--verify", "--quiet", "refs/heads/slim-sync/9.9.9"]).status).not.toBe(0);
		expect(sh(fx.root, "worktree", "list", "--porcelain")).not.toMatch(/refs\/heads\/slim-sync\//);
		expect(fx.log()).toMatch(/cleaning up failed run/);
	});

test("the checkout slim-sync runs from does not move, and the worktree gets its dependencies", () => {
	const fx = fixture({ git: true });
	// npm, noting where it installs.
	writeFileSync(join(fx.bin, "npm"), `#!/bin/sh\nif [ "$1" = ci ]; then echo "npm ci $PWD" >> "$T/calls.log"; mkdir node_modules; exit; fi\nPATH="\${PATH#*:}" exec npm "$@"\n`, { mode: 0o755 });
	// origin/main is ahead of the checkout.
	const other = join(fx.t, "other");
	sh(fx.t, "clone", "-q", join(fx.t, "remote.git"), other);
	writeFileSync(join(other, "new"), "");
	sh(other, "add", "new");
	sh(other, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "ahead");
	sh(other, "push", "-q");
	const head = sh(fx.root, "rev-parse", "HEAD");

	const result = fx.run();
	expect(`${result.status} ${result.stderr}`).toBe("0 ");
	expect(sh(fx.root, "rev-parse", "HEAD")).toBe(head);
	expect(fx.calls()).toMatch(/^npm ci .*pibbi\.slim-sync-9\.9\.9$/m);
});

// Real git except one worktree subcommand: `list` prints nothing, so slim-sync finds no worktree
// path; `remove` fails, so the cleanup cannot remove the worktree. Everything else delegates.
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const GIT_STUB = (subcommand: string, status: number) =>
	`#!/usr/bin/env bash\nif [[ " $* " == *" worktree ${subcommand} "* ]]; then exit ${status}; fi\nexec "${REAL_GIT}" "$@"\n`;

// npm ci only makes the worktree's node_modules, so a run does not wait on the network.
const NPM_CI_STUB = `#!/bin/sh\nif [ "$1" = ci ]; then mkdir node_modules; exit; fi\nPATH="\${PATH#*:}" exec npm "$@"\n`;

test("the no-wt fixture names a missing tool", () => {
	expect(() => runToolPaths(["pibbi-tool-that-does-not-exist"])).toThrow(/slim-sync test: missing tool: pibbi-tool-that-does-not-exist/);
});

test("without wt, a failed run removes its worktree and branch with git", () => {
	const fx = fixture({ git: true, wt: false });
	expect(spawnSync("sh", ["-c", "command -v wt"], { env: fx.env }).status).not.toBe(0);
	writeFileSync(join(fx.bin, "npm"), NPM_CI_STUB, { mode: 0o755 });
	writeFileSync(join(fx.bin, "timeout"), TIMED_OUT_STUB, { mode: 0o755 });
	const result = fx.run();
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/typecheck or tests timed out/);
	expect(fx.log()).toMatch(/cleaning up failed run: .*slim-sync-9\.9\.9 \(slim-sync\/9\.9\.9\)/);
	expect(fx.calls()).not.toMatch(/^wt /m);
	expect(spawnSync("git", ["-C", fx.root, "show-ref", "--verify", "--quiet", "refs/heads/slim-sync/9.9.9"]).status).not.toBe(0);
	expect(sh(fx.root, "worktree", "list", "--porcelain")).not.toMatch(/refs\/heads\/slim-sync\//);
	expect(existsSync(`${fx.root}.slim-sync-9.9.9`)).toBe(false);
});

test("without wt, a failed run with no worktree path found cleans the derived path", () => {
	const fx = fixture({ git: true, wt: false });
	writeFileSync(join(fx.bin, "git"), GIT_STUB("list", 0), { mode: 0o755 });
	const result = fx.run();
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/no worktree found for slim-sync\/9\.9\.9/);
	expect(result.stderr).not.toMatch(/could not remove/);
	// WT was empty at cleanup, so the echo names the branch and the derived path guess removed the worktree.
	expect(fx.log()).toMatch(/cleaning up failed run: slim-sync\/9\.9\.9 \(slim-sync\/9\.9\.9\)/);
	expect(spawnSync("git", ["-C", fx.root, "show-ref", "--verify", "--quiet", "refs/heads/slim-sync/9.9.9"]).status).not.toBe(0);
	expect(sh(fx.root, "worktree", "list", "--porcelain")).not.toMatch(/refs\/heads\/slim-sync\//);
	expect(existsSync(`${fx.root}.slim-sync-9.9.9`)).toBe(false);
});

test("without wt, a cleanup that cannot remove the worktree says so and leaves it and the branch", () => {
	const fx = fixture({ git: true, wt: false });
	writeFileSync(join(fx.bin, "npm"), NPM_CI_STUB, { mode: 0o755 });
	writeFileSync(join(fx.bin, "timeout"), TIMED_OUT_STUB, { mode: 0o755 });
	writeFileSync(join(fx.bin, "git"), GIT_STUB("remove", 1), { mode: 0o755 });
	const result = fx.run();
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/could not remove slim-sync\/9\.9\.9; remove its worktree and branch manually/);
	expect(fx.log()).toMatch(/cleaning up failed run/);
	expect(existsSync(`${fx.root}.slim-sync-9.9.9`)).toBe(true);
	expect(spawnSync("git", ["-C", fx.root, "show-ref", "--verify", "--quiet", "refs/heads/slim-sync/9.9.9"]).status).toBe(0);
	expect(sh(fx.root, "worktree", "list", "--porcelain")).toMatch(/refs\/heads\/slim-sync\/9\.9\.9/);
});
