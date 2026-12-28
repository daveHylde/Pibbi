/**
 * The running sessions, as each publishes itself (extensions/session-state.ts). Read by the session and by
 * scripts/update.ts, which runs outside pi and so can load none of its packages.
 */
import { readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startedAt } from "../../extensions/wizard/plan.ts";

export interface SessionState {
	pid: number;
	/** The process's start time, as a pid is used again. */
	started: string;
	pane: string | null;
	name: string | null;
	sessionFile: string | null;
	loaded: string | null;
	installed: string | null;
	/** Epoch ms; null in a turn. */
	idleSince: number | null;
	safe: boolean;
	reasons: string[];
}

export const sessionsDir = (env: NodeJS.ProcessEnv) =>
	path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state"), "pibbi", "sessions");

/** Every state file that can be read, its session running or not. */
export function records(env: NodeJS.ProcessEnv): SessionState[] {
	let files: string[];
	try {
		files = readdirSync(sessionsDir(env)).filter((file) => file.endsWith(".json"));
	} catch {
		return [];
	}
	return files.sort().flatMap((file) => {
		try {
			return [JSON.parse(readFileSync(path.join(sessionsDir(env), file), "utf8")) as SessionState];
		} catch {
			return [];
		}
	});
}

/** The state files of the sessions that still run; a crashed session's file is not one. */
export function liveSessions(env: NodeJS.ProcessEnv = process.env): SessionState[] {
	return records(env).filter((state) => state.started && startedAt(state.pid) === state.started);
}
