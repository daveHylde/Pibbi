/**
 * `/pibbi prune`: session and memory debris, dry run first.
 *
 * Three steps. `scanPrune` reads the sessions tree (one header line per
 * session file) and the memory dirs into a snapshot. `planPrune` is pure:
 * snapshot + existing worktree list + current session + clock → the deletions and
 * merges. `applyPrune` executes exactly a plan. The command scans and plans
 * every run; only `--apply` reaches the apply step, with the plan it just
 * listed. What rests on a guess, near-identical failure entries and those that
 * cite closed work, is a `Proposal`: the dry run shows its entries with an id,
 * and only `--apply <id>` drops them.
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
 * Sessions in an existing git worktree (main checkout or linked) and the
 * current session are never planned.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { onGitea } from "../scripts/lib/forge-address.ts";
import { originOf } from "../scripts/retro-scope.ts";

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
/** Entries sharing at least this part of their words are near-identical. */
const SIMILAR = 0.5;
/** Fewer different words say too little to compare. */
const MIN_WORDS = 6;
const FORGE = fileURLToPath(new URL("../scripts/bin/forge", import.meta.url));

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
 * The existing git worktrees holding `cwds`: each cwd's work-tree top, main
 * checkout or linked worktree alike. A cwd outside any work tree adds nothing.
 */
export async function liveWorktrees(cwds: string[], exec: Exec): Promise<string[]> {
	const worktrees = new Set<string>();
	for (const cwd of cwds) {
		const result = await exec("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel"]).catch(() => ({ code: 1, stdout: "" }));
		const top = (result.stdout ?? "").trim().split("\n")[0];
		if (result.code === 0 && top) worktrees.add(top);
	}
	return [...worktrees];
}

function formatSize(bytes: number): string {
	if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${Math.ceil(bytes / 1024)} KB`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The plan as the command lists it: every deletion and merge by path, file deletions grouped under their rule. */
export function describePlan(plan: PrunePlan): string[] {
	const lines: string[] = [];
	const dirs = plan.actions.filter((a) => a.kind === "delete-dir");
	if (dirs.length > 0) {
		const files = dirs.reduce((sum, a) => sum + a.files, 0);
		const size = dirs.reduce((sum, a) => sum + a.size, 0);
		lines.push(`${dirs[0].reason}: ${plural(dirs.length, "dir")} (${plural(files, "file")}, ${formatSize(size)})`);
		for (const dir of dirs) lines.push(`  ${dir.path}`);
	}
	const byReason = new Map<string, { paths: string[]; size: number }>();
	for (const action of plan.actions) {
		if (action.kind !== "delete-file") continue;
		const group = byReason.get(action.reason) ?? { paths: [], size: 0 };
		group.paths.push(action.path);
		group.size += action.size;
		byReason.set(action.reason, group);
	}
	for (const [reason, group] of byReason) {
		lines.push(`${reason}: ${plural(group.paths.length, "file")} (${formatSize(group.size)})`);
		for (const file of group.paths) lines.push(`  ${file}`);
	}
	for (const action of plan.actions) if (action.kind === "merge-duplicates") lines.push(`${action.reason}: ${action.path}`);
	return lines;
}

function planSize(plan: PrunePlan): number {
	return plan.actions.reduce((sum, a) => sum + (a.kind === "merge-duplicates" ? 0 : a.size), 0);
}

/** Entries of one failures file to drop once the user confirmed the id. */
export interface Proposal {
	/** Of the entries themselves: it names nothing else once one of them changed. */
	id: string;
	reason: string;
	path: string;
	/** The entry a near-identical group keeps. */
	keep?: string;
	drop: string[];
}

const proposal = (found: Omit<Proposal, "id">): Proposal => ({
	id: createHash("sha256").update(JSON.stringify([found.path, found.reason, found.keep, found.drop])).digest("hex").slice(0, 8),
	...found,
});

/** The words of an entry, without its `[category]`. */
const wordsOf = (entry: string) => new Set(entryKey(entry).replace(/^\[[\w-]+\]/, "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

function similar(a: Set<string>, b: Set<string>): boolean {
	let shared = 0;
	for (const word of a) if (b.has(word)) shared += 1;
	return shared / (a.size + b.size - shared) >= SIMILAR;
}

/** The project an entry's metadata names, as pi-hermes-memory writes it. */
function projectOf(entry: string): string {
	const encoded = /project64=([A-Za-z0-9_-]+)\s*-->\s*$/.exec(entry)?.[1];
	return encoded ? Buffer.from(encoded, "base64url").toString("utf8") : "";
}

const createdOn = (entry: string) => /<!--\s*created=([\d-]+)/.exec(entry)?.[1] ?? "";

/** Groups of near-identical entries of one project, each like the group's first; the newest is kept. */
function nearIdentical(file: string, entries: string[]): Proposal[] {
	let left = entries.map((entry) => ({ entry, project: projectOf(entry), words: wordsOf(entry) })).filter((e) => e.words.size >= MIN_WORDS);
	const found: Proposal[] = [];
	while (left.length > 0) {
		const [first] = left;
		const group = left.filter((e) => e === first || (e.project === first.project && similar(first.words, e.words)));
		left = left.filter((e) => !group.includes(e));
		if (group.length === 1) continue;
		const keep = group.reduce((a, b) => (createdOn(b.entry) >= createdOn(a.entry) ? b : a));
		found.push(proposal({ reason: `${group.length} near-identical failure memories`, path: file, keep: keep.entry, drop: group.filter((e) => e !== keep).map((e) => e.entry) }));
	}
	return found;
}

/** The issues and pull requests an entry cites, as `repo#number`; `origin` is the repo a bare number belongs to. */
function citations(entry: string, origin: string | undefined): string[] {
	const text = entryKey(entry);
	const host = origin && onGitea(origin) ? `${origin.split("/")[0]}/` : "";
	const found = new Set<string>();
	for (const [, at, name, number] of text.matchAll(/https?:\/\/([\w.:-]+)\/([\w./-]+?)\/(?:issues|pulls?)\/(\d+)/g)) found.add(`${at === "github.com" ? "" : `${at}/`}${name}#${number}`);
	for (const [, name, number] of text.matchAll(/(?<![\w./#&-])([\w.-]+\/[\w.-]+)?#(\d{1,6})\b/g)) if (origin) found.add(`${name ? host + name : origin}#${number}`);
	return [...found];
}

/** What `forge` says of each cited number: why its entry may go, "" when it is still open, undefined when it cannot be read. */
async function closedWork(cited: string[], exec: Exec): Promise<Map<string, string | undefined>> {
	const answers = new Map<string, string | undefined>();
	const queue = [...cited];
	const ask = async () => {
		for (let ref = queue.shift(); ref !== undefined; ref = queue.shift()) {
			const [repo, number] = ref.split("#");
			try {
				const done = await exec("env", [`GH_REPO=${onGitea(repo) ? repo : `github.com/${repo}`}`, FORGE, "api", `repos/{owner}/{repo}/issues/${number}`]);
				const issue = done.code === 0 ? JSON.parse(done.stdout ?? "") : undefined;
				if (!issue) answers.set(ref, undefined);
				else if (issue.pull_request) answers.set(ref, issue.pull_request.merged_at ? `cites merged pull request ${ref}` : "");
				else answers.set(ref, issue.state === "closed" ? `cites closed issue ${ref}` : "");
			} catch {
				answers.set(ref, undefined);
			}
		}
	};
	await Promise.all(Array.from({ length: 8 }, ask));
	return answers;
}

/** What the user may confirm in the failures files as `plan` leaves them, and the cited numbers that could not be read. */
async function propose(scan: PruneScan, plan: PrunePlan, worktrees: string[], exec: Exec): Promise<{ proposals: Proposal[]; unread: string[] }> {
	// A project is named after its repository's folder; a linked worktree may be `<repo>.<branch>`.
	const originFor = (project: string) => {
		const dir = worktrees.find((top) => path.basename(top) === project) ?? worktrees.find((top) => path.basename(top).startsWith(`${project}.`));
		return project && dir ? originOf(dir)?.repo : undefined;
	};
	const files = scan.failureFiles.map((file) => {
		const entries = contentAfter(plan, file).split(ENTRY_DELIMITER);
		const folder = path.dirname(file.path);
		const own = path.basename(path.dirname(folder)) === "projects-memory" ? path.basename(folder) : "";
		return { path: file.path, entries, cited: entries.map((entry) => citations(entry, originFor(projectOf(entry) || own))) };
	});
	const answers = await closedWork([...new Set(files.flatMap((f) => f.cited.flat()))], exec);
	const proposals = files.flatMap((file) => [
		...nearIdentical(file.path, file.entries),
		...file.entries.flatMap((entry, i) => {
			const reasons = file.cited[i].map((ref) => answers.get(ref)).filter(Boolean);
			return reasons.length > 0 ? [proposal({ reason: reasons.join(", "), path: file.path, drop: [entry] })] : [];
		}),
	]);
	return { proposals, unread: [...answers].filter(([, why]) => why === undefined).map(([ref]) => ref) };
}

/** A failures file's content once `plan` ran. */
function contentAfter(plan: PrunePlan, file: { path: string; content: string }): string {
	const merge = plan.actions.find((a) => a.kind === "merge-duplicates" && a.path === file.path);
	return merge?.kind === "merge-duplicates" ? merge.merged : file.content;
}

/** Drops the entries of the confirmed proposals, after `plan` ran; a file that changed since the scan is skipped. */
async function applyProposals(confirmed: Proposal[], scan: PruneScan, plan: PrunePlan): Promise<{ dropped: number; skipped: string[] }> {
	let dropped = 0;
	const skipped: string[] = [];
	for (const file of scan.failureFiles) {
		const drop = new Set(confirmed.filter((p) => p.path === file.path).flatMap((p) => p.drop));
		if (drop.size === 0) continue;
		const expected = contentAfter(plan, file);
		if ((await fs.readFile(file.path, "utf8").catch(() => undefined)) !== expected) {
			skipped.push(`${file.path} (changed since the scan)`);
			continue;
		}
		const entries = expected.split(ENTRY_DELIMITER);
		const kept = entries.filter((entry) => !drop.has(entry));
		await fs.writeFile(file.path, kept.join(ENTRY_DELIMITER));
		dropped += entries.length - kept.length;
	}
	return { dropped, skipped };
}

function describeProposals(proposals: Proposal[]): string[] {
	const shown = (entry: string) => entryKey(entry).replace(/\s*\n\s*/g, " ");
	return proposals.flatMap((p) => [`${p.reason} [${p.id}]: ${p.path}`, ...(p.keep === undefined ? [] : [`  keep: ${shown(p.keep)}`]), ...p.drop.map((entry) => `  drop: ${shown(entry)}`)]);
}

const USAGE =
	"Usage: /pibbi prune [--apply [<id>...]] — list session and memory debris; --apply deletes exactly what the dry run lists, and drops the failure memories shown under an id only when that id is given";

/** `/pibbi prune [--apply [<id>...]]` against `agentDir`; returns the report. */
export async function runPrune(options: {
	args: string;
	agentDir: string;
	currentSession?: string;
	exec: Exec;
	now?: number;
}): Promise<string> {
	const flags = options.args.split(/\s+/).filter(Boolean);
	const apply = flags.includes("--apply");
	const ids = flags.filter((flag) => flag !== "--apply");
	if (ids.some((id) => !apply || !/^[0-9a-f]{8}$/.test(id))) return USAGE;
	const scan = await scanPrune({
		sessionsDir: path.join(options.agentDir, "sessions"),
		memoryDirs: [path.join(options.agentDir, "pi-hermes-memory"), path.join(options.agentDir, "projects-memory")],
	});
	const cwds = new Set<string>();
	for (const dir of scan.dirs) if (dir.cwdExists) for (const s of dir.sessions) if (s.cwd) cwds.add(s.cwd);
	const worktrees = await liveWorktrees([...cwds], options.exec);
	const plan = planPrune({ scan, worktrees, currentSession: options.currentSession, now: options.now ?? Date.now() });
	// A plain --apply drops none of them, so it does not ask the forge either.
	const { proposals, unread } = apply && ids.length === 0 ? { proposals: [], unread: [] } : await propose(scan, plan, worktrees, options.exec);
	const unknown = ids.filter((id) => !proposals.some((p) => p.id === id));
	if (unknown.length > 0) return `${unknown.join(", ")}: no such failure memories now, so nothing was deleted. Run /pibbi prune again and confirm the ids it shows.`;
	const notes = unread.length > 0 ? [`${unread.join(", ")} could not be read: the entries citing only these are not listed.`] : [];
	if (plan.actions.length === 0 && proposals.length === 0) return ["Prune: nothing to delete or merge.", ...notes].join("\n");
	const summary = `${plural(plan.actions.length, "action")}, ${formatSize(planSize(plan))}`;
	if (!apply) {
		const lines = [`Prune dry run: ${summary}.`, ...describePlan(plan)];
		if (plan.actions.length > 0) lines.push("Run /pibbi prune --apply to delete and merge exactly these.");
		if (proposals.length > 0) lines.push("", "Only when you confirm them, with /pibbi prune --apply <id>...:", ...describeProposals(proposals));
		return [...lines, ...notes].join("\n");
	}
	const { done, skipped } = await applyPrune(plan);
	const lines = [`Pruned ${plural(done, "action")}, ${formatSize(planSize(plan))}.`, ...describePlan(plan)];
	if (ids.length > 0) {
		const confirmed = proposals.filter((p) => ids.includes(p.id));
		const result = await applyProposals(confirmed, scan, plan);
		lines.push(`Dropped ${result.dropped} ${result.dropped === 1 ? "entry" : "entries"} you confirmed:`, ...describeProposals(confirmed));
		for (const item of result.skipped) if (!skipped.includes(item)) skipped.push(item);
	}
	for (const item of skipped) lines.push(`Skipped: ${item}`);
	return lines.join("\n");
}
