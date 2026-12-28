/**
 * `pibbi-update`: a real git install updated by a fake `pi` on PATH, the sessions read from records in a temporary
 * state directory and from a made-up `/proc`.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { update } from "../scripts/update.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (root: string, ...args: string[]) =>
	execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();

/** An upstream one release ahead of the install cloned from it; `pi` runs `script` with `$INSTALL` set. */
function machine(script = 'git -C "$INSTALL" pull --quiet') {
	const dir = mkdtempSync(join(tmpdir(), "pibbi-update-"));
	roots.push(dir);
	const origin = join(dir, "origin");
	const install = join(dir, "agent", "git", "pibbi");
	const release = (version: string) => {
		writeFileSync(join(origin, "package.json"), JSON.stringify({ version, type: "module" }));
		git(origin, "add", "-A");
		git(origin, "commit", "--quiet", "-m", version);
		return git(origin, "rev-parse", "--short=7", "HEAD");
	};
	mkdirSync(origin);
	git(origin, "init", "--quiet");
	const old = release("1.0.0");
	git(dir, "clone", "--quiet", origin, install);
	const next = release("1.1.0");
	const bin = join(dir, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "pi"), `#!/bin/sh\necho "$@" >>"${dir}/pi-args"\n${script}\n`, { mode: 0o755 });
	const env = { HOME: dir, XDG_STATE_HOME: join(dir, "state"), PATH: `${bin}:${process.env.PATH}`, INSTALL: install };
	const proc = join(dir, "proc");
	mkdirSync(proc);
	const out: string[] = [];
	return {
		dir,
		install,
		env,
		proc,
		old,
		next,
		out,
		run: () => update({ root: install, env, proc, log: (line) => out.push(line) }),
		/** A process as `/proc` shows it. */
		process: (pid: number, { comm = "pi", tty = 34816, args = ["pi"], pane = "", cwd = dir } = {}) => {
			const at = join(proc, String(pid));
			mkdirSync(at);
			writeFileSync(join(at, "comm"), `${comm}\n`);
			writeFileSync(join(at, "stat"), `${pid} (${comm}) S 1 ${pid} ${pid} ${tty} -1 0`);
			writeFileSync(join(at, "cmdline"), `${args.join("\0")}\0`);
			writeFileSync(join(at, "environ"), pane ? `A=1\0HERDR_PANE_ID=${pane}\0` : "A=1\0");
			symlinkSync(cwd, join(at, "cwd"));
		},
		/** The record a running session publishes: this test's own process stands in for it. */
		record: (loaded: string | null, pane: string | null) => {
			const sessions = join(env.XDG_STATE_HOME, "pibbi", "sessions");
			mkdirSync(sessions, { recursive: true });
			const started = readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
			writeFileSync(join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, started, pane, name: "fix it", loaded }));
		},
	};
}

test("updates the install with pi, and says the version it had and has", () => {
	const m = machine();
	assert.equal(m.run(), 0);
	assert.equal(readFileSync(join(m.dir, "pi-args"), "utf8"), "update --extensions --no-approve\n");
	assert.deepEqual(m.out, [`Pibbi 1.0.0 (${m.old}) -> 1.1.0 (${m.next})`, "No running session is on old code."]);
	m.out.length = 0;
	assert.equal(m.run(), 0);
	assert.equal(m.out[0], `Pibbi 1.1.0 (${m.next}): nothing newer`);
});

test("lists each running session on old code with its folder and pane, and those without a record as unknown", () => {
	const m = machine();
	const full = git(m.install, "rev-parse", "HEAD");
	m.record(full, "w1:p1");
	m.process(process.pid, { cwd: m.dir });
	m.process(900001, { pane: "w1:p2", cwd: join(m.dir, "agent") });
	m.process(900002, { cwd: "/" });
	m.process(900003, { tty: 0 }); // no terminal: a `pi -p` of a timer
	m.process(900004, { args: ["pi", "-p", "hello"] });
	m.process(900005, { args: ["pi", "update", "--extensions"] });
	m.process(900006, { comm: "bash" });
	m.process(900008, { args: ["pi", "--print", "hello"] });
	m.process(900009, { args: ["pi", "--mode", "rpc"] });
	mkdirSync(join(m.proc, "900007")); // ended meanwhile
	assert.equal(m.run(), 0);
	assert.equal(m.out[1], "Sessions that may still run old code (nothing was restarted):");
	assert.deepEqual(
		m.out.slice(2).sort(),
		[`  ~  pane w1:p1  "fix it"  pid ${process.pid}: loaded ${m.old}`, "  ~/agent  pane w1:p2  pid 900001: unknown", "  /  pid 900002: unknown"].sort(),
	);
});

test("a session that loaded the new code is not listed", () => {
	const m = machine();
	m.record(git(join(m.dir, "origin"), "rev-parse", "HEAD"), null);
	m.process(process.pid);
	assert.equal(m.run(), 0);
	assert.equal(m.out[1], "No running session is on old code.");
});

test("a pinned install has no upstream to be behind, so pi's word is taken", () => {
	const m = machine("true");
	git(m.install, "checkout", "--quiet", "--detach");
	assert.equal(m.run(), 0);
	assert.equal(m.out[0], `Pibbi 1.0.0 (${m.old}): nothing newer`);
});

test("a failing pi update is said and exits non-zero", () => {
	const m = machine("exit 3");
	assert.equal(m.run(), 1);
	assert.equal(m.out[0], `UPDATE FAILED: \`pi update\` exited with 3. Pibbi was 1.0.0 (${m.old}), now 1.0.0 (${m.old}).`);
});

test("no pi on PATH is a failed update", () => {
	const m = machine();
	rmSync(join(m.dir, "bin", "pi"));
	m.env.PATH = join(m.dir, "bin");
	assert.equal(m.run(), 1);
	assert.match(m.out[0], /^UPDATE FAILED: `pi update` did not run \(.*ENOENT/);
});

test("a pi that succeeds but leaves the install behind, or an upstream that cannot be read, is a failed update", () => {
	const behind = machine("true");
	assert.equal(behind.run(), 1);
	assert.match(behind.out[0], /^UPDATE FAILED: the install is still 1 commit\(s\) behind/);
	const offline = machine("true");
	rmSync(join(offline.dir, "origin"), { recursive: true });
	assert.equal(offline.run(), 1);
	assert.match(offline.out[0], /^UPDATE FAILED: could not fetch/);
});

test("an npm install inside another repository is not judged by that repository's upstream", () => {
	const m = machine("true");
	const root = join(m.install, "node_modules", "pibbi");
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
	assert.equal(update({ root, env: m.env, proc: m.proc, log: (line) => m.out.push(line) }), 0);
	assert.equal(m.out[0], "Pibbi 2.0.0: nothing newer");
});

test("a record whose process has no folder to read says so", () => {
	const m = machine();
	m.record(git(m.install, "rev-parse", "HEAD"), null);
	assert.equal(m.run(), 0);
	assert.equal(m.out[2], `  folder unknown  "fix it"  pid ${process.pid}: loaded ${m.old}`);
});

test("without /proc the update succeeds, lists the recorded sessions and says they could not be checked", () => {
	const m = machine();
	rmSync(m.proc, { recursive: true });
	assert.equal(m.run(), 0);
	assert.equal(m.out[1], `Running sessions could not be checked: ${m.proc} cannot be read.`);
	m.out.length = 0;
	const sessions = join(m.env.XDG_STATE_HOME, "pibbi", "sessions");
	mkdirSync(sessions, { recursive: true });
	// As a session writes it there: no start time to read. The second one's process is gone.
	for (const pid of [process.pid, 2 ** 22 + 1]) writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, pane: "w1:p1", name: null, loaded: null }));
	assert.equal(m.run(), 0);
	assert.deepEqual(m.out.slice(1), [
		`Running sessions could not be checked: ${m.proc} cannot be read. These left a record and may still run old code, or have ended:`,
		`  folder unknown  pane w1:p1  pid ${process.pid}: unknown`,
	]);
});

test("the command of this checkout reports a failed update and exits with it", () => {
	const m = machine("exit 1");
	const run = spawnSync(join(PACKAGE_ROOT, "scripts", "bin", "pibbi-update"), { encoding: "utf8", env: { ...process.env, ...m.env } });
	assert.equal(run.status, 1, run.stderr);
	assert.match(run.stdout, /^UPDATE FAILED: `pi update` exited with 1\. /);
});

test("the command runs from a link on an npm install, under node_modules, and exits with the update's result", () => {
	const m = machine("exit 0");
	const installed = join(m.dir, "node_modules", "pibbi");
	for (const dir of ["scripts", "extensions"]) cpSync(join(PACKAGE_ROOT, dir), join(installed, dir), { recursive: true });
	writeFileSync(join(installed, "package.json"), JSON.stringify({ version: "2.0.0", type: "module" }));
	const link = join(m.dir, "pibbi-update");
	symlinkSync(join(installed, "scripts", "bin", "pibbi-update"), link);
	const run = () => spawnSync(link, { encoding: "utf8", env: m.env });
	const done = run();
	assert.equal(done.status, 0, done.stderr);
	assert.match(done.stdout, /^Pibbi 2\.0\.0: nothing newer\n/);
	writeFileSync(join(m.dir, "bin", "pi"), "#!/bin/sh\nexit 1\n");
	const failed = run();
	assert.equal(failed.status, 1, failed.stderr);
	assert.match(failed.stdout, /^UPDATE FAILED: `pi update` exited with 1\. Pibbi was 2\.0\.0/);
});
