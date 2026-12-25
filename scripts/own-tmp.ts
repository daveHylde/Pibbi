/**
 * Runs a test command with a temp directory of its own (#514, spec #354) and fails when something is left there,
 * so that a leak is caught in the change that makes it. package.json's scripts that run tests (`test`,
 * `check:diff`, and `test:shard` and `test:go`, which CI runs) and scripts/targeted-check.ts run the node and the Go
 * tests through it.
 *
 *   node --experimental-strip-types scripts/own-tmp.ts <command> [args...]
 *
 * Where there is a `heavy` and not in CI, it refuses to run outside a heavy slot (#747): the whole run takes one slot,
 * where each Gitea test would otherwise queue a job of its own.
 *
 * The directory is removed afterwards. What a killed run left is removed by a later run, once neither its
 * process nor any process still pointed at its directory is alive. Nothing else in the temp directory is touched.
 */
import { spawn } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { findHeavy } from "./lib/find-heavy.ts";

const PREFIX = "pibbi-test-run-";
const RUN_DIR = new RegExp(`^${PREFIX}(\\d+)-[A-Za-z0-9]{6}$`);
// Made by Node itself and by the verify gate's tests of its own logs; neither grows with the number of runs
// once the directory goes with the run.
const EXPECTED = new Set(["node-compile-cache", "pibbi-verify-gate"]);

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** Whether a process (a killed run's orphaned tests) still has `dir` as its temp directory. Linux only. */
function inUse(dir: string): boolean {
	let pids: string[];
	try {
		pids = readdirSync("/proc").filter((p) => /^\d+$/.test(p));
	} catch {
		return false; // coverage-ignore: no /proc (macOS), where the run's own process is all there is to ask
	} // coverage-ignore: the end of the branch above
	return pids.some((pid) => {
		try {
			return readFileSync(`/proc/${pid}/environ`, "utf8")
				.split("\0")
				.some((v) => v === `TMPDIR=${dir}` || v.startsWith(`TMPDIR=${dir}/`));
		} catch {
			return false; // gone meanwhile, or another user's, who cannot have run in a directory of ours
		}
	});
}

function remove(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	} catch (e) {
		console.error(`own-tmp: could not remove ${dir}: ${(e as Error).message}`); // coverage-ignore: needs a directory a test made unreadable
	} // coverage-ignore: the end of the branch above
}

function removeKilledRuns(): void {
	for (const name of readdirSync(tmpdir())) {
		const owner = RUN_DIR.exec(name)?.[1];
		if (!owner || alive(Number(owner))) continue;
		const dir = join(tmpdir(), name);
		const stat = lstatSync(dir, { throwIfNoEntry: false });
		if (stat?.isDirectory() && stat.uid === process.getuid?.() && !inUse(dir)) remove(dir);
	}
}

/** What the command left, a directory with the first names in it to tell which test made it. */
function leftovers(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true })
		.filter((e) => !EXPECTED.has(e.name))
		.map((e) => {
			if (!e.isDirectory()) return e.name;
			const inside = readdirSync(join(dir, e.name));
			return `${e.name}/${inside.length ? ` (${inside.slice(0, 5).join(", ")}${inside.length > 5 ? ", …" : ""})` : ""}`;
		});
}

const [command, ...args] = process.argv.slice(2);
// Refused rather than started under `heavy`: the wait in line would be cut by the caller's own timeout.
if (!process.env.HEAVY_SLOT && !process.env.CI && findHeavy(process.env.PATH)) {
	console.error("own-tmp: not run: tests take one heavy slot, else each Gitea test queues a job of its own. Put `heavy` in front of the whole command, e.g. `heavy npm run check:diff`.");
	process.exit(1);
}
removeKilledRuns();
// The pid in the name is how a later run knows whose directory it is.
const dir = mkdtempSync(join(tmpdir(), `${PREFIX}${process.pid}-`));
const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, TMPDIR: dir } });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
child.on("error", (e) => console.error(`own-tmp: ${e.message}`));
child.on("close", (code, signal) => {
	const left = leftovers(dir);
	if (left.length) console.error(`\nown-tmp: the run left these in its temp directory; a test must remove what it makes:\n  ${left.join("\n  ")}`);
	remove(dir);
	// A command that could not start closes with a negative errno.
	const status = signal ? 128 + constants.signals[signal] : code! < 0 ? 1 : code!;
	process.exitCode = status || (left.length ? 1 : 0);
});
