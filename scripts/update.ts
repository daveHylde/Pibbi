/**
 * `pibbi-update`: bring this machine's Pibbi to the newest with `pi update --extensions`, say what it had and has,
 * and name the running sessions that still use old code. It restarts none. Exit 1 when the update failed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installHead } from "../extensions/host-setup.ts";
import { liveSessions, records, type SessionState } from "./lib/live-sessions.ts";

type Env = NodeJS.ProcessEnv;

const PACKAGE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** `pi <command>` that is no session. */
const NOT_A_SESSION = new Set(["install", "remove", "uninstall", "update", "list", "config"]);

function version(root: string): { head: string | undefined; text: string } {
	const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
	const head = installHead(root);
	return { head, text: head ? `${version} (${head.slice(0, 7)})` : version };
}

/** Why the install is not at its upstream after `pi update` said it was done; a pinned or npm install has no upstream. */
function notNewest(root: string): string | undefined {
	// An npm install can lie inside another repository, whose upstream says nothing of Pibbi.
	if (!installHead(root)) return undefined;
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
	try {
		git("rev-parse", "--verify", "--quiet", "@{upstream}");
	} catch {
		return undefined;
	}
	try {
		git("fetch", "--quiet");
	} catch {
		return "could not fetch, so the install may not be the newest";
	}
	const behind = Number(git("rev-list", "--count", "HEAD..@{upstream}"));
	return behind > 0 ? `the install is still ${behind} commit(s) behind its upstream` : undefined;
}

/** One `/proc/<pid>` entry; undefined when it is gone or not this user's to read. */
function read<T>(get: () => T): T | undefined {
	try {
		return get();
	} catch {
		return undefined;
	}
}

/** The pids of the interactive pi processes of this user: named `pi`, on a terminal, not a print run or a command. */
function piSessions(proc: string): number[] {
	return readdirSync(proc)
		.filter((entry) => /^\d+$/.test(entry))
		.filter((entry) => {
			const at = path.join(proc, entry);
			return read(() => {
				if (statSync(at).uid !== process.getuid!() || readFileSync(path.join(at, "comm"), "utf8").trim() !== "pi") return false;
				const stat = readFileSync(path.join(at, "stat"), "utf8");
				const tty = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[4];
				const args = readFileSync(path.join(at, "cmdline"), "utf8").split("\0").slice(1);
				return tty !== "0" && !NOT_A_SESSION.has(args[0]) && !args.some((arg) => arg === "-p" || arg === "--print" || arg === "--mode");
			});
		})
		.map(Number);
}

/** Whether some process has this pid: all that can be told of a record without `/proc`. */
const alive = (pid: number) => read(() => process.kill(pid, 0)) === true;

/** A line per session of `pids` that did not load `head`, or left no record to tell by. */
function oldSessions(head: string | undefined, env: Env, proc: string, found: SessionState[], pids: number[]): string[] {
	const recorded = new Map(found.map((s) => [s.pid, s]));
	const home = env.HOME || os.homedir();
	return [...new Set([...recorded.keys(), ...pids])]
		.sort((a, b) => a - b)
		.flatMap((pid) => {
			const record = recorded.get(pid);
			if (record?.loaded && record.loaded === head) return [];
			const at = path.join(proc, String(pid));
			const cwd = read(() => readlinkSync(path.join(at, "cwd")));
			const folder = cwd === undefined ? "folder unknown" : cwd === home || cwd.startsWith(home + path.sep) ? `~${cwd.slice(home.length)}` : cwd;
			// Only this one variable is taken from the environment of a session that left no record.
			const pane = record ? record.pane : read(() => /(?:^|\0)HERDR_PANE_ID=([^\0]+)/.exec(readFileSync(path.join(at, "environ"), "utf8"))?.[1]);
			const name = [folder, pane && `pane ${pane}`, record?.name && `"${record.name}"`, `pid ${pid}`].filter(Boolean).join("  ");
			return [`  ${name}: ${record?.loaded ? `loaded ${record.loaded.slice(0, 7)}` : "unknown"}`];
		});
}

/** What to say of the sessions. Without `/proc` (macOS) only records show them, and none can be verified. */
function sessionReport(head: string | undefined, env: Env, proc: string): string[] {
	const pids = read(() => piSessions(proc));
	const found = pids ? liveSessions(env) : records(env).filter((s) => alive(s.pid));
	const old = oldSessions(head, env, proc, found, pids ?? []);
	if (pids) return old.length === 0 ? ["No running session is on old code."] : ["Sessions that may still run old code (nothing was restarted):", ...old];
	const unchecked = `Running sessions could not be checked: ${proc} cannot be read.`;
	return old.length === 0 ? [unchecked] : [`${unchecked} These left a record and may still run old code, or have ended:`, ...old];
}

export function update({
	root = PACKAGE_ROOT,
	env = process.env,
	proc = "/proc",
	log = (line: string) => console.log(line),
}: { root?: string; env?: Env; proc?: string; log?: (line: string) => void } = {}): number {
	const had = version(root);
	// From the home folder and unapproved: no project's own pi settings take part.
	const run = spawnSync("pi", ["update", "--extensions", "--no-approve"], { cwd: env.HOME || os.homedir(), env, stdio: "inherit" });
	const failure = run.error
		? `\`pi update\` did not run (${run.error.message})`
		: run.status !== 0
			? `\`pi update\` exited with ${run.status ?? run.signal}`
			: notNewest(root);
	const has = version(root);
	if (failure) log(`UPDATE FAILED: ${failure}. Pibbi was ${had.text}, now ${has.text}.`);
	else log(had.text === has.text ? `Pibbi ${has.text}: nothing newer` : `Pibbi ${had.text} -> ${has.text}`);
	for (const line of sessionReport(has.head, env, proc)) log(line);
	return failure ? 1 : 0;
}
