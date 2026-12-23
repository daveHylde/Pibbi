/**
 * scripts/slim-sync against a throwaway Pibbi checkout and a local bare remote, with `pi`, `gh`
 * and `wt` stubbed on PATH: a drift fix lands on a `slim-sync/*` branch and a PR, never on main;
 * a plain install only reports; an open sync PR is not duplicated.
 */
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

const GH_STUB = `#!/usr/bin/env bash
echo "gh $*" >> "$T/calls.log"
if [[ $1 == pr && $2 == list ]]; then cat "$T/open-prs.json" 2>/dev/null || echo '[]'; exit 0; fi
if [[ $1 == pr && $2 == create ]]; then echo "https://github.com/acme/pibbi/pull/7"; exit 0; fi
exit 1
`;

// The worktree tool's create path, without its hooks: a sibling worktree on a new branch.
const WT_STUB = `#!/usr/bin/env bash
echo "wt $*" >> "$T/calls.log"
branch= base=
while [[ $# -gt 0 ]]; do case $1 in switch|--no-cd|--yes|-y) ;; --create|-c) ;; --base|-b) base=$2; shift ;; *) branch=$1 ;; esac; shift; done
git worktree add -q -b "$branch" "$PWD.\${branch//\\//-}" "$base"
`;

function sh(cwd: string, ...args: string[]) {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture(options: { git: boolean }) {
	const t = tmpDir("slim-sync-");
	const bin = join(t, "bin");
	mkdirSync(bin);
	for (const [name, body] of [["pi", PI_STUB], ["gh", GH_STUB], ["wt", WT_STUB], ["go", "#!/bin/sh\n"]]) {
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
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fx", scripts: { test: "node -e 0", typecheck: "node -e 0", "test:go": `echo test:go >> "${join(t, "calls.log")}"` } }));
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
	const env = {
		...process.env,
		T: t,
		PATH: `${bin}:${process.env.PATH}`,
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
	const run = () => spawnSync(join(root, "scripts", "slim-sync"), [], { env, encoding: "utf8", timeout: 120_000 });
	const calls = () => (existsSync(join(t, "calls.log")) ? readFileSync(join(t, "calls.log"), "utf8") : "");
	const log = () => readFileSync(join(t, "state", "slim-sync.log"), "utf8");
	return { t, root, run, calls, log };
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
	expect(calls).toMatch(/gh pr create .*--base main .*--head slim-sync\/9\.9\.9/);
	// Both the check and the fix run on the session's own model.
	const runs = calls.split("\n").filter((l) => l.startsWith("pi -p"));
	expect(runs.length).toBeGreaterThanOrEqual(3);
	for (const line of runs) expect(line).toMatch(/--provider prov --model mod/);
	// None of them may start a nested slim-sync from slim's session-start auto-sync.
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
