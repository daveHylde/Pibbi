/**
 * `/pibbi prune`: session and memory debris, dry run first.
 *
 * Three steps. `scanPrune` reads the sessions tree (one header line per
 * session file) and the memory dirs into a snapshot. `planPrune` is pure:
 * snapshot + live worktree list + current session + clock → the deletions and
 * merges. `applyPrune` executes exactly a plan. The command scans and plans
 * every run; only `--apply` reaches the apply step, with the plan it just
 * listed.
 *
 * Rules:
 * - a session dir whose cwd no longer exists and whose newest session is 14+
 *   days old goes whole;
 * - child sessions (header `parentSession`: subagent, batch, handoff, fork)
 *   go after 30 days, root sessions after 90;
 * - memory recovery snapshots (`.<file>.recovery-*`, `.<file>.retired-*`) go
 *   once a day old;
 * - exact-duplicate failure-memory entries (equal apart from the metadata
 *   comment) merge into the first.
 * Sessions under a live worktree and the current session are never planned.
 */

import { promises as fs } from "node:fs";
import * as path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
const GONE_CWD_AGE = 14 * DAY;
const CHILD_AGE = 30 * DAY;
const ROOT_AGE = 90 * DAY;
/** A younger snapshot may belong to a memory write in flight. */
const RECOVERY_AGE = DAY;
/** pi-hermes-memory's entry delimiter. */
const ENTRY_DELIMITER = "\n§\n";
const RECOVERY_FILE = /^\..+\.(recovery|retired)-\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILURES_FILE = "failures.md";

export interface SessionEntry {
	path: string;
	/** Header `cwd`; undefined when the header is unreadable. */
	cwd?: string;
	child: boolean;
	mtimeMs: number;
	size: number;
}

export interface SessionDir {
	path: string;
	sessions: SessionEntry[];
	/** Whether the sessions' cwd still exists on disk. */
	cwdExists: boolean;
}

export interface PruneScan {
	dirs: SessionDir[];
	recoveryFiles: Array<{ path: string; mtimeMs: number; size: number }>;
	failureFiles: Array<{ path: string; content: string }>;
}

export type PruneAction =
	| { kind: "delete-dir"; reason: string; path: string; files: number; size: number }
	| { kind: "delete-file"; reason: string; path: string; size: number }
	| { kind: "merge-duplicates"; reason: string; path: string; original: string; merged: string };

export interface PrunePlan {
	actions: PruneAction[];
}

async function readHeader(file: string): Promise<{ cwd?: string; child: boolean }> {
	const handle = await fs.open(file, "r");
	try {
		const buffer = Buffer.alloc(8192);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		const first = buffer.subarray(0, bytesRead).toString("utf8").split("\n", 1)[0];
		const header = JSON.parse(first) as { cwd?: unknown; parentSession?: unknown };
		return {
			cwd: typeof header.cwd === "string" ? header.cwd : undefined,
			child: typeof header.parentSession === "string" && header.parentSession !== "",
		};
	} catch {
		return { child: false };
	} finally {
		await handle.close();
	}
}

async function exists(file: string): Promise<boolean> {
	try {
		await fs.stat(file);
		return true;
	} catch {
		return false;
	}
}

async function listDir(dir: string): Promise<import("node:fs").Dirent[]> {
	try {
		return await fs.readdir(dir, { withFileTypes: true });
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return [];
		throw error;
	}
}

/** Reads the sessions tree (`<sessionsDir>/<encoded-cwd>/*.jsonl`) and memory dirs (two levels deep). */
export async function scanPrune(options: { sessionsDir: string; memoryDirs: string[] }): Promise<PruneScan> {
	const dirs: SessionDir[] = [];
	for (const entry of await listDir(options.sessionsDir)) {
		if (!entry.isDirectory()) continue;
		const dir = path.join(options.sessionsDir, entry.name);
		const sessions: SessionEntry[] = [];
		for (const file of await listDir(dir)) {
			if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
			const full = path.join(dir, file.name);
			const stat = await fs.stat(full);
			sessions.push({ path: full, ...(await readHeader(full)), mtimeMs: stat.mtimeMs, size: stat.size });
		}
		const cwd = sessions.find((s) => s.cwd !== undefined)?.cwd;
		dirs.push({ path: dir, sessions, cwdExists: cwd === undefined || (await exists(cwd)) });
	}

	const recoveryFiles: PruneScan["recoveryFiles"] = [];
	const failureFiles: PruneScan["failureFiles"] = [];
	const visit = async (dir: string, depth: number) => {
		for (const entry of await listDir(dir)) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (depth > 0) await visit(full, depth - 1);
			} else if (entry.isFile() && RECOVERY_FILE.test(entry.name)) {
				const stat = await fs.stat(full);
				recoveryFiles.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size });
			} else if (entry.isFile() && entry.name === FAILURES_FILE) {
				failureFiles.push({ path: full, content: await fs.readFile(full, "utf8") });
			}
		}
	};
	for (const dir of options.memoryDirs) await visit(dir, 1);
	return { dirs, recoveryFiles, failureFiles };
}

/** An entry's identity: its text without the trailing metadata comment. */
function entryKey(entry: string): string {
	return entry.trim().replace(/\s*<!--[\s\S]*?-->\s*$/, "").trim();
}

function mergeDuplicates(content: string): { merged: string; removed: number } {
	const seen = new Set<string>();
	const kept: string[] = [];
	const entries = content.split(ENTRY_DELIMITER);
	for (const entry of entries) {
		const key = entryKey(entry);
		if (key !== "" && seen.has(key)) continue;
		seen.add(key);
		kept.push(entry);
	}
	return { merged: kept.join(ENTRY_DELIMITER), removed: entries.length - kept.length };
}

function underAny(cwd: string | undefined, roots: string[]): boolean {
	if (cwd === undefined) return false;
	return roots.some((root) => cwd === root || cwd.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
}

/** Pure: what prune would delete or merge at `now`. */
export function planPrune(input: { scan: PruneScan; worktrees: string[]; currentSession?: string; now: number }): PrunePlan {
	const { scan, worktrees, currentSession, now } = input;
	const actions: PruneAction[] = [];
	for (const dir of scan.dirs) {
		const live = (s: SessionEntry) => s.path === currentSession || underAny(s.cwd, worktrees);
		const newest = Math.max(0, ...dir.sessions.map((s) => s.mtimeMs));
		// A live session pins its dir: the dir never goes whole.
		if (!dir.cwdExists && dir.sessions.length > 0 && !dir.sessions.some(live) && now - newest >= GONE_CWD_AGE) {
			actions.push({
				kind: "delete-dir",
				reason: "cwd gone 14+ days",
				path: dir.path,
				files: dir.sessions.length,
				size: dir.sessions.reduce((sum, s) => sum + s.size, 0),
			});
			continue;
		}
		for (const s of dir.sessions) {
			if (live(s)) continue;
			const age = now - s.mtimeMs;
			if (s.child ? age >= CHILD_AGE : age >= ROOT_AGE) {
				actions.push({
					kind: "delete-file",
					reason: s.child ? "child session 30+ days" : "root session 90+ days",
					path: s.path,
					size: s.size,
				});
			}
		}
	}
	for (const file of scan.recoveryFiles) {
		if (now - file.mtimeMs >= RECOVERY_AGE) {
			actions.push({ kind: "delete-file", reason: "memory recovery file", path: file.path, size: file.size });
		}
	}
	for (const file of scan.failureFiles) {
		const { merged, removed } = mergeDuplicates(file.content);
		if (removed > 0) {
			actions.push({
				kind: "merge-duplicates",
				reason: `${removed} duplicate failure memory`,
				path: file.path,
				original: file.content,
				merged,
			});
		}
	}
	return { actions };
}

/**
 * Executes exactly `plan`. A failures file that changed since the scan is
 * skipped rather than overwritten.
 */
export async function applyPrune(plan: PrunePlan): Promise<{ done: number; skipped: string[] }> {
	let done = 0;
	const skipped: string[] = [];
	for (const action of plan.actions) {
		if (action.kind === "delete-dir") {
			await fs.rm(action.path, { recursive: true, force: true });
		} else if (action.kind === "delete-file") {
			await fs.rm(action.path, { force: true });
		} else {
			const current = await fs.readFile(action.path, "utf8").catch(() => undefined);
			if (current !== action.original) {
				skipped.push(`${action.path} (changed since the scan)`);
				continue;
			}
			await fs.writeFile(action.path, action.merged);
		}
		done += 1;
	}
	return { done, skipped };
}

type Exec = (command: string, args: string[]) => Promise<{ code: number; stdout?: string }>;

/**
 * The live linked worktrees among `cwds`: a cwd whose git dir differs from its
 * common dir sits in a linked worktree. Main checkouts are not protected; their
 * sessions age out like any other.
 */
export async function liveWorktrees(cwds: string[], exec: Exec): Promise<string[]> {
	const worktrees = new Set<string>();
	for (const cwd of cwds) {
		const result = await exec("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]).catch(
			() => ({ code: 1, stdout: "" }),
		);
		const [top, gitDir, commonDir] = (result.stdout ?? "").trim().split("\n");
		if (result.code === 0 && top && gitDir && commonDir && gitDir !== commonDir) worktrees.add(top);
	}
	return [...worktrees];
}

function formatSize(bytes: number): string {
	if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${Math.ceil(bytes / 1024)} KB`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The plan as the command lists it: gone dirs and merges by path, file deletions counted per rule. */
export function describePlan(plan: PrunePlan): string[] {
	const lines: string[] = [];
	const dirs = plan.actions.filter((a) => a.kind === "delete-dir");
	if (dirs.length > 0) {
		const files = dirs.reduce((sum, a) => sum + a.files, 0);
		const size = dirs.reduce((sum, a) => sum + a.size, 0);
		lines.push(`${dirs[0].reason}: ${plural(dirs.length, "dir")} (${plural(files, "file")}, ${formatSize(size)})`);
		for (const dir of dirs) lines.push(`  ${dir.path}`);
	}
	const byReason = new Map<string, { count: number; size: number }>();
	for (const action of plan.actions) {
		if (action.kind !== "delete-file") continue;
		const group = byReason.get(action.reason) ?? { count: 0, size: 0 };
		group.count += 1;
		group.size += action.size;
		byReason.set(action.reason, group);
	}
	for (const [reason, group] of byReason) lines.push(`${reason}: ${plural(group.count, "file")} (${formatSize(group.size)})`);
	for (const action of plan.actions) if (action.kind === "merge-duplicates") lines.push(`${action.reason}: ${action.path}`);
	return lines;
}

function planSize(plan: PrunePlan): number {
	return plan.actions.reduce((sum, a) => sum + (a.kind === "merge-duplicates" ? 0 : a.size), 0);
}

/** `/pibbi prune [--apply]` against `agentDir`; returns the report. */
export async function runPrune(options: {
	args: string;
	agentDir: string;
	currentSession?: string;
	exec: Exec;
	now?: number;
}): Promise<string> {
	const flags = options.args.split(/\s+/).filter(Boolean);
	const apply = flags.includes("--apply");
	if (flags.some((flag) => flag !== "--apply")) return "Usage: /pibbi prune [--apply] — list session and memory debris; --apply deletes exactly what the dry run lists";
	const scan = await scanPrune({
		sessionsDir: path.join(options.agentDir, "sessions"),
		memoryDirs: [path.join(options.agentDir, "pi-hermes-memory"), path.join(options.agentDir, "projects-memory")],
	});
	const cwds = new Set<string>();
	for (const dir of scan.dirs) if (dir.cwdExists) for (const s of dir.sessions) if (s.cwd) cwds.add(s.cwd);
	const worktrees = await liveWorktrees([...cwds], options.exec);
	const plan = planPrune({ scan, worktrees, currentSession: options.currentSession, now: options.now ?? Date.now() });
	if (plan.actions.length === 0) return "Prune: nothing to delete or merge.";
	const summary = `${plural(plan.actions.length, "action")}, ${formatSize(planSize(plan))}`;
	if (!apply) {
		return [`Prune dry run: ${summary}.`, ...describePlan(plan), "Run /pibbi prune --apply to delete and merge exactly these."].join("\n");
	}
	const { done, skipped } = await applyPrune(plan);
	const lines = [`Pruned ${plural(done, "action")}, ${formatSize(planSize(plan))}.`, ...describePlan(plan)];
	for (const item of skipped) lines.push(`Skipped: ${item}`);
	return lines.join("\n");
}
