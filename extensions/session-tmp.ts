/**
 * Session temp folder: each session gets a temp folder of its own on disk as `TMPDIR`, which pi's bash tool, the
 * verify gate's check and subagents (same process) take from this process's environment, and all sessions share one
 * place for tool caches. Where the folders are and what they record: `docs/session-temp-folders.md`, which other
 * programs read; change them together.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { startedAt } from "./wizard/plan.ts";

type Env = Record<string, string | undefined>;
type Owner = { session: string; pid: number; started: string };

const RECORD = ".owner.json";
// One per process: `owner` is the instance whose session the process's TMPDIR belongs to.
const HOLDER = Symbol.for("pibbi:session-tmp");
type Holder = { owner?: object; warned?: boolean };
const holder = (): Holder => ((globalThis as { [HOLDER]?: Holder })[HOLDER] ??= {});

function pibbiCache(env: Env): string {
	const xdg = env.XDG_CACHE_HOME;
	return join(xdg && isAbsolute(xdg) ? xdg : join(env.HOME || homedir(), ".cache"), "pibbi");
}

/** Every session folder there is, of this session and of the others. */
export function sessionFolders(env: Env): string[] {
	const root = join(pibbiCache(env), "tmp");
	try {
		return readdirSync(root).map((name) => join(root, name));
	} catch {
		return [];
	}
}

function owner(dir: string): Owner | undefined {
	try {
		return JSON.parse(readFileSync(join(dir, RECORD), "utf8"));
	} catch {
		return undefined;
	}
}

/** The folder `session` had before, unless another running process has it. */
function earlier(env: Env, session: string): string | undefined {
	return sessionFolders(env).find((dir) => {
		const had = owner(dir);
		return had?.session === session && (had.pid === process.pid || startedAt(had.pid) !== had.started);
	});
}

/** This session's folder, made or taken back, with the record saying that this process has it. */
function claim(env: Env, session: string): string {
	const started = startedAt(process.pid);
	if (!started) throw new Error("no start time of this process in /proc");
	const root = join(pibbiCache(env), "tmp");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const dir = earlier(env, session) ?? mkdtempSync(`${root}/`);
	const file = join(dir, RECORD);
	writeFileSync(`${file}.tmp`, `${JSON.stringify({ session, pid: process.pid, started } satisfies Owner)}\n`);
	renameSync(`${file}.tmp`, file);
	return dir;
}

/** Points the tools that keep a cache under the temp directory at one place for all sessions. */
function shareCaches(env: Env, dir: string): void {
	const shared = join(pibbiCache(env), "shared");
	const jiti = join(shared, "jiti");
	mkdirSync(jiti, { recursive: true, mode: 0o700 });
	// jiti takes no directory from the environment: it uses `<temp directory>/jiti`.
	try {
		symlinkSync(jiti, join(dir, "jiti"));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; // coverage-ignore: needs a folder made unwritable between two calls
	}
	env.NODE_COMPILE_CACHE ||= join(shared, "node-compile-cache");
	env.NX_NATIVE_FILE_CACHE_DIRECTORY ||= join(shared, "nx-native-cache");
}

export default function sessionTmp(pi: ExtensionAPI, { env = process.env }: { env?: Env } = {}) {
	const self = {};
	pi.on("session_start", (_event, ctx) => {
		const held = holder();
		if (held.owner && held.owner !== self) return; // a subagent: it runs with its parent's folder
		held.owner = self;
		const root = join(pibbiCache(env), "tmp");
		// Ours to replace: none, the system's, or a session's folder (an earlier one here, or the parent process's). Any
		// other was chosen by someone, such as a test run's own, and is kept.
		const given = env.TMPDIR && resolve(env.TMPDIR);
		if (given && given !== "/tmp" && dirname(given) !== root) return;
		try {
			const dir = claim(env, ctx.sessionManager.getSessionId());
			shareCaches(env, dir);
			env.TMPDIR = dir;
		} catch (e) {
			delete env.TMPDIR;
			if (held.warned) return;
			held.warned = true;
			const text = `No temp folder of its own for this session, so it works with /tmp as before: ${(e as Error).message}`;
			if (ctx.hasUI) ctx.ui.notify(text, "warning");
			else console.error(text); // coverage-ignore: the same line without a UI
		}
	});
	pi.on("session_shutdown", () => {
		const held = holder();
		if (held.owner === self) held.owner = undefined;
	});
}
