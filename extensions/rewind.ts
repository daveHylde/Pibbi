/**
 * rewind.ts — checkpoints & /rewind for pi.
 *
 * Snapshots the worktree at the start of every turn (and on demand via
 * `/checkpoint`), then lets you restore code and/or conversation to any
 * checkpoint with `/rewind`.
 *
 * How snapshots work:
 *   - Full worktree trees written into the repo's own object store via a
 *     temporary GIT_INDEX_FILE (`read-tree HEAD` + `add -A` + `write-tree`),
 *     so untracked-but-not-ignored files are included, ignored files
 *     (node_modules, .env) are not, and unchanged blobs cost zero bytes.
 *   - Each snapshot tree is pinned with `update-ref refs/pi-checkpoints/…`
 *     so `git gc` cannot prune it.
 *
 * How restore works:
 *   - A safety snapshot of the CURRENT state is taken first and kept for
 *     `/rewind undo`.
 *   - Changed paths are computed with `git diff --name-status` between the
 *     target tree and the current tree; files are written back with
 *     `git cat-file blob` (binary-safe, handles exec bits and symlinks) and
 *     surplus files are deleted. The real git index is NEVER touched.
 *
 * Conversation rewind uses pi's own session tree (`ctx.navigateTree`), which
 * preserves the abandoned branch — plus a branch summary when available.
 *
 * Commands:
 *   /rewind            pick a checkpoint (restore code + conversation / one of)
 *   /rewind undo       restore the pre-rewind state (code + conversation)
 *   /rewind last       rewind to the most recent checkpoint
 *   /rewind #<n>       rewind to checkpoint number n
 *   /checkpoint [lbl]  create a checkpoint now
 *
 * Requires a git worktree (cwd inside a repo). Loaded from the conventional
 * user extensions directory: ~/.pi/agent/extensions/.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const STORE_ROOT = path.join(os.homedir(), ".pi", "agent", "pi-checkpoints");
const MAX_CHECKPOINTS = 60;
const MAX_SAFETY = 10;

interface Checkpoint {
	seq: number;
	entryId: string;
	tree: string;
	ref: string;
	createdAt: number;
	label: string;
	/** false while the captured leaf is a pre-prompt custom entry (run start);
	 *  resolved to the user-message entry as soon as it is persisted. */
	anchored?: boolean;
}

interface SafetySnapshot {
	tree: string;
	ref: string;
	createdAt: number;
}

interface SessionMeta {
	checkpoints: Checkpoint[];
	safety: SafetySnapshot[];
	lastRewind: { tree: string; ref: string; entryId: string; createdAt: number } | null;
}

type DiffRow = { status: "A" | "D" | "M"; path: string };

function emptyMeta(): SessionMeta {
	return { checkpoints: [], safety: [], lastRewind: null };
}

function metaPath(sessionId: string): string {
	return path.join(STORE_ROOT, sessionId, "checkpoints.json");
}

function refName(sessionId: string, name: string): string {
	const sid = sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
	return `refs/pi-checkpoints/${sid}/${name}`;
}

function truncate(s: string, max: number): string {
	return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function ago(ts: number): string {
	const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86400)}d ago`;
}

interface RunResult {
	code: number;
	stdout: Buffer;
	stderr: string;
}

/** git wrapper: never throws, binary-safe stdout. */
async function git(root: string, args: string[], env?: Record<string, string>): Promise<RunResult> {
	try {
		const res = await new Promise<{ stdout: Buffer; stderr: Buffer; exit: number }>((resolve, reject) => {
			execFile(
				"git",
				args,
				{ cwd: root, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, encoding: "buffer" },
				(err, stdout, stderr) => {
					if (err && (err as NodeJS.ErrnoException).code === "ENOENT") reject(err);
					else {
						const exit = err ? ((err as NodeJS.ErrnoException).code as unknown) : 0;
						resolve({ stdout: stdout as Buffer, stderr: stderr as Buffer, exit: typeof exit === "number" ? exit : 1 });
					}
				},
			);
		});
		const text = res.stderr.toString("utf8");
		// execFile reports non-zero exits via err; treated as code below through the catch.
		return { code: res.exit, stdout: res.stdout, stderr: text };
	} catch (e) {
		const err = e as { code?: number | string; stdout?: Buffer; stderr?: Buffer; message?: string };
		return {
			code: typeof err.code === "number" ? err.code : 1,
			stdout: err.stdout ?? Buffer.alloc(0),
			stderr: err.stderr ? err.stderr.toString("utf8") : String(err.message ?? ""),
		};
	}
}

async function gitRoot(cwd: string): Promise<string | undefined> {
	const r = await git(cwd, ["rev-parse", "--show-toplevel"]);
	if (r.code !== 0) return undefined;
	const root = r.stdout.toString("utf8").trim();
	return root || undefined;
}

/**
 * Snapshot the worktree as a tree object. When `pin` is given the tree is
 * protected from gc with a ref under refs/pi-checkpoints/.
 */
async function snapshotTree(
	root: string,
	pin?: { sessionId: string; name: string },
): Promise<string | undefined> {
	const idx = path.join(os.tmpdir(), `pi-rewind-${process.pid}-${Math.random().toString(36).slice(2)}`);
	const env = { GIT_INDEX_FILE: idx, GIT_TERMINAL_PROMPT: "0" };
	try {
		// Start from a copy of the real index: its stat cache lets `add -A` skip unchanged files,
		// where a `read-tree HEAD` index would re-hash every tracked file on every turn.
		const real = await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
		let copied = real.code === 0 && (await fs.copyFile(real.stdout.toString("utf8").trim(), idx).then(() => true, () => false));
		// assume-unchanged (lowercase tag) and skip-worktree (S) entries are skipped by `add -A`,
		// so their edits would miss the snapshot: start from HEAD instead, which carries no flags.
		if (copied) {
			const flags = await git(root, ["ls-files", "-v"], env);
			if (flags.code !== 0 || /^(?:[a-z]|S) /m.test(flags.stdout.toString("utf8"))) copied = false;
		}
		if (!copied) {
			const head = await git(root, ["read-tree", "HEAD"], env);
			if (head.code !== 0) await git(root, ["read-tree", "--empty"], env); // unborn HEAD
		}
		let r = await git(root, ["add", "-A"], env);
		if (r.code !== 0) return undefined;
		r = await git(root, ["write-tree"], env);
		if (r.code !== 0) return undefined;
		const tree = r.stdout.toString("utf8").trim();
		if (!tree) return undefined;
		if (pin) await git(root, ["update-ref", refName(pin.sessionId, pin.name), tree]);
		return tree;
	} finally {
		await fs.rm(idx, { force: true }).catch(() => undefined);
	}
}

/** `git diff --name-status a b`, statuses relative to a → b. */
async function diffTrees(root: string, a: string, b: string): Promise<DiffRow[]> {
	const r = await git(root, ["diff", "--name-status", "--no-renames", "-z", a, b]);
	if (r.code !== 0) return [];
	const parts = r.stdout.toString("utf8").split("\0");
	const rows: DiffRow[] = [];
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const status = parts[i][0];
		if (status === "A" || status === "D" || status === "M") rows.push({ status, path: parts[i + 1] });
	}
	return rows;
}

/**
 * Make the worktree match `targetTree`.
 * A = in current but not in target → delete. D/M = restore content from target.
 * Writes go through fs after cat-file extraction; the git index is untouched.
 */
async function restoreTree(
	root: string,
	sessionId: string,
	targetTree: string,
): Promise<{ changes: DiffRow[]; safetyTree: string; safetyRef: string; failed: string[] } | { error: string }> {
	const safetyName = `safety-${Date.now()}`;
	const safetyTree = await snapshotTree(root, { sessionId, name: safetyName });
	if (!safetyTree) return { error: "could not snapshot current state" };
	const safetyRef = refName(sessionId, safetyName);
	const rows = await diffTrees(root, targetTree, safetyTree);
	// Removals first, so a directory that is a file in the checkpoint (or the reverse) is cleared before
	// the write. A row that still fails is reported, never thrown: the safety snapshot must get recorded.
	const ordered = [...rows.filter((r) => r.status === "A"), ...rows.filter((r) => r.status !== "A")];
	const failed: string[] = [];
	for (const row of ordered) {
		const abs = path.resolve(root, row.path);
		if (abs !== root && !abs.startsWith(root + path.sep)) continue; // path safety
		try {
			if (row.status === "A") {
				await fs.rm(abs, { force: true, recursive: false }).catch(() => undefined);
				continue;
			}
			const ls = await git(root, ["ls-tree", targetTree, "--", row.path]);
			const line = ls.stdout.toString("utf8").trim();
			if (!line) continue;
			const metaPart = line.split("\t")[0];
			const [mode, type, sha] = metaPart.split(" ");
			if (type !== "blob" || !sha) continue;
			const blob = await git(root, ["cat-file", "blob", sha]);
			if (blob.code !== 0) throw new Error("unreadable blob");
			await fs.mkdir(path.dirname(abs), { recursive: true }).catch(() => undefined);
			// A directory in the way goes only if no file is left in it (ignored files are not in any snapshot).
			if ((await fs.lstat(abs).catch(() => undefined))?.isDirectory() && (await holdsNoFiles(abs))) await fs.rm(abs, { recursive: true });
			await fs.rm(abs, { force: true }).catch(() => undefined); // never write through a symlink
			if (mode === "120000") {
				await fs.symlink(blob.stdout.toString("utf8"), abs);
			} else {
				await fs.writeFile(abs, blob.stdout);
				await fs.chmod(abs, mode === "100755" ? 0o755 : 0o644).catch(() => undefined);
			}
		} catch {
			failed.push(row.path);
		}
	}
	return { changes: rows, safetyTree, safetyRef, failed };
}

async function holdsNoFiles(dir: string): Promise<boolean> {
	for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
		if (!entry.isDirectory() || !(await holdsNoFiles(path.join(dir, entry.name)))) return false;
	}
	return true;
}

const failedNote = (failed: string[]) =>
	failed.length ? ` — could not restore ${failed.length}: ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? ", …" : ""}` : "";

/** First text of a user message entry, flattened to one line. */
function entryLabel(entry: unknown): string | undefined {
	const e = entry as { type?: string; message?: { role?: string; content?: unknown } };
	if (e?.type !== "message" || e.message?.role !== "user") return undefined;
	const content = e.message.content;
	let text = "";
	if (typeof content === "string") text = content;
	else if (Array.isArray(content))
		text = content
			.filter((c): c is { type: string; text: string } => (c as { type?: string })?.type === "text")
			.map((c) => c.text)
			.join(" ");
	text = text.replace(/\s+/g, " ").trim();
	return text ? truncate(text, 80) : undefined;
}

export default function rewindExtension(pi: ExtensionAPI) {
	const metaCache = new Map<string, SessionMeta>();
	const warnedNoGit = new Set<string>();

	async function getMeta(sessionId: string): Promise<SessionMeta> {
		const cached = metaCache.get(sessionId);
		if (cached) return cached;
		let meta = emptyMeta();
		try {
			const raw = await fs.readFile(metaPath(sessionId), "utf8");
			const parsed = JSON.parse(raw) as Partial<SessionMeta>;
			meta = {
				checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
				safety: Array.isArray(parsed.safety) ? parsed.safety : [],
				lastRewind: parsed.lastRewind ?? null,
			};
		} catch {
			/* first use */
		}
		metaCache.set(sessionId, meta);
		return meta;
	}

	async function saveMeta(sessionId: string, meta: SessionMeta): Promise<void> {
		await fs.mkdir(path.dirname(metaPath(sessionId)), { recursive: true }).catch(() => undefined);
		await fs.writeFile(metaPath(sessionId), JSON.stringify(meta, null, 2)).catch(() => undefined);
	}

	function nearestUserLabel(ctx: ExtensionContext): string | undefined {
		const entry = findNewestUserEntry(ctx);
		return entry ? entryLabel(entry) : undefined;
	}

	function findNewestUserEntry(ctx: ExtensionContext): { id: string } | undefined {
		try {
			const branch = ctx.sessionManager.getBranch();
			for (let i = branch.length - 1; i >= 0; i--) {
				const e = branch[i] as { id: string; type?: string; message?: { role?: string } };
				if (e?.type === "message" && e.message?.role === "user") return e;
			}
		} catch {
			/* ignore */
		}
		return undefined;
	}

	/** Run-start checkpoints capture a pre-prompt leaf (e.g. a masking custom
	 * entry). Re-anchor them to the user message once it exists so conversation
	 * rewind never drops the user's own prompt. */
	async function resolvePendingAnchors(ctx: ExtensionContext): Promise<void> {
		try {
			const sessionId = ctx.sessionManager.getSessionId();
			const meta = metaCache.get(sessionId);
			if (!meta) return;
			const pending = meta.checkpoints.filter((c) => !c.anchored);
			if (!pending.length) return;
			const userEntry = findNewestUserEntry(ctx);
			if (!userEntry) return;
			for (const c of pending) {
				c.entryId = userEntry.id;
				c.label = entryLabel(userEntry) ?? c.label;
				c.anchored = true;
			}
			await saveMeta(sessionId, meta);
		} catch {
			/* ignore */
		}
	}

	async function createCheckpoint(ctx: ExtensionContext, label?: string, runStart = false): Promise<Checkpoint | undefined> {
		const sessionId = ctx.sessionManager.getSessionId();
		const root = await gitRoot(ctx.cwd);
		if (!root) {
			if (!warnedNoGit.has(sessionId)) {
				warnedNoGit.add(sessionId);
				ctx.ui.notify("rewind: not inside a git worktree — checkpoints disabled for this session", "warning");
			}
			return undefined;
		}
		const leaf = ctx.sessionManager.getLeafEntry();
		if (!leaf) return undefined;
		const leafEntry = leaf as { type?: string; message?: { role?: string } };
		// A message leaf is the true conversation position, and so is any leaf mid-run; a custom leaf at
		// run start (prompt not persisted yet) is provisional until resolvePendingAnchors.
		const anchored = !runStart || (leafEntry.type === "message" && leafEntry.message?.role !== "system");
		const meta = await getMeta(sessionId);
		const seq = (meta.checkpoints[meta.checkpoints.length - 1]?.seq ?? 0) + 1;
		const tree = await snapshotTree(root, { sessionId, name: `c${seq}` });
		if (!tree) return undefined;
		const cp: Checkpoint = {
			seq,
			entryId: leaf.id,
			tree,
			ref: refName(sessionId, `c${seq}`),
			createdAt: Date.now(),
			label: label ?? nearestUserLabel(ctx) ?? "(no message)",
			anchored,
		};
		meta.checkpoints.push(cp);
		while (meta.checkpoints.length > MAX_CHECKPOINTS) {
			const old = meta.checkpoints.shift();
			if (old) await git(root, ["update-ref", "-d", old.ref]);
		}
		await saveMeta(sessionId, meta);
		return cp;
	}

	async function dropOldSafety(root: string, sessionId: string, meta: SessionMeta): Promise<void> {
		while (meta.safety.length > MAX_SAFETY) {
			const old = meta.safety.shift();
			// The snapshot /rewind undo restores from keeps its ref (gc would otherwise drop it).
			if (old && old.ref !== meta.lastRewind?.ref) await git(root, ["update-ref", "-d", old.ref]);
		}
	}

	// ── automatic checkpoint before every model turn ────────────────────────────
	let runStart = false;
	pi.on("agent_start", () => {
		runStart = true;
	});
	pi.on("turn_start", async (_event, ctx) => {
		const first = runStart;
		runStart = false;
		try {
			await createCheckpoint(ctx, undefined, first);
		} catch {
			/* never disturb the turn */
		}
	});

	// Resolve provisional run-start anchors once the prompt is saved: by turn_end it is (on its own
	// message_start it is not yet, so the newest user entry there is the previous prompt).
	pi.on("turn_end", async (_event, ctx) => {
		await resolvePendingAnchors(ctx);
	});

	// ── /fork offers the matching code state ────────────────────────────────────
	pi.on("session_before_fork", async (event, ctx) => {
		try {
			if (!ctx.hasUI) return;
			const sessionId = ctx.sessionManager.getSessionId();
			const meta = await getMeta(sessionId);
			const cp = meta.checkpoints.find((c) => c.entryId === event.entryId);
			if (!cp) return;
			const root = await gitRoot(ctx.cwd);
			if (!root) return;
			const ok = await ctx.ui.confirm(
				"Restore code state?",
				`Checkpoint #${cp.seq} · ${cp.label}\nRestore the worktree to match the fork point?`,
			);
			if (!ok) return;
			const result = await restoreTree(root, sessionId, cp.tree);
			if ("error" in result) ctx.ui.notify(`Restore failed: ${result.error}`, "warning");
			else {
				meta.safety.push({ tree: result.safetyTree, ref: result.safetyRef, createdAt: Date.now() });
				await dropOldSafety(root, sessionId, meta);
				await saveMeta(sessionId, meta);
				ctx.ui.notify(`Code restored to checkpoint #${cp.seq}${failedNote(result.failed)}`, result.failed.length ? "warning" : "info");
			}
		} catch {
			/* never block a fork */
		}
	});

	// ── /checkpoint ────────────────────────────────────────────────────────────
	pi.registerCommand("checkpoint", {
		description: "Create a code checkpoint now (restore later with /rewind)",
		handler: async (args, ctx) => {
			try {
				const cp = await createCheckpoint(ctx, args.trim() || undefined);
				if (cp) ctx.ui.notify(`Checkpoint #${cp.seq} saved · ${cp.tree.slice(0, 8)}`, "info");
				else ctx.ui.notify("Checkpoint failed (is this a git worktree?)", "warning");
			} catch (e) {
				ctx.ui.notify(`Checkpoint failed: ${String(e)}`, "error");
			}
		},
	});

	// ── /rewind ────────────────────────────────────────────────────────────────
	pi.registerCommand("rewind", {
		description: "Restore code and/or conversation to an earlier checkpoint",
		getArgumentCompletions: (prefix) => {
			const opts = [
				["last", "restore the most recent checkpoint"],
				["undo", "revert the previous rewind"],
			];
			const filtered = opts.filter(([o]) => o.startsWith(prefix));
			return filtered.length ? filtered.map(([v, d]) => ({ value: v, label: v, description: d })) : null;
		},
		handler: async (args, ctx) => {
			try {
				const sessionId = ctx.sessionManager.getSessionId();
				const meta = await getMeta(sessionId);
				const root = await gitRoot(ctx.cwd);
				if (!root) {
					ctx.ui.notify("rewind requires a git worktree", "warning");
					return;
				}
				const arg = args.trim();

				// ── undo the previous rewind ────────────────────────────────────
				if (arg === "undo") {
					const lr = meta.lastRewind;
					if (!lr) {
						ctx.ui.notify("Nothing to undo", "info");
						return;
					}
					const result = await restoreTree(root, sessionId, lr.tree);
					if ("error" in result) {
						ctx.ui.notify(`Undo failed: ${result.error}`, "error");
						return;
					}
					meta.safety.push({ tree: result.safetyTree, ref: result.safetyRef, createdAt: Date.now() });
					await dropOldSafety(root, sessionId, meta);
					meta.lastRewind = null;
					await saveMeta(sessionId, meta);
					const nav = await ctx.navigateTree(lr.entryId, { summarize: true, label: "rewind-undo" });
					ctx.ui.notify(
						`${nav.cancelled ? "Code restored; conversation restore cancelled" : "Restored pre-rewind state"}${failedNote(result.failed)}`,
						result.failed.length ? "warning" : "info",
					);
					return;
				}

				// ── pick a checkpoint ──────────────────────────────────────────
				let cp: Checkpoint | undefined;
				if (arg === "last") cp = meta.checkpoints[meta.checkpoints.length - 1];
				else if (arg) {
					const key = arg.replace(/^#/, "");
					cp =
						meta.checkpoints.find((c) => String(c.seq) === key) ??
						meta.checkpoints.find((c) => c.entryId.startsWith(key));
				} else {
					const current = await snapshotTree(root);
					const items: string[] = [];
					const byLabel = new Map<string, Checkpoint>();
					for (const c of [...meta.checkpoints].reverse()) {
						const delta = current ? (await diffTrees(root, c.tree, current)).length : 0;
						const line = `#${c.seq} · ${ago(c.createdAt)} · ${truncate(c.label, 48)} · Δ${delta} file${delta === 1 ? "" : "s"}`;
						items.push(line);
						byLabel.set(line, c);
					}
					if (!items.length) {
						ctx.ui.notify("No checkpoints yet — they are created automatically before each turn.", "info");
						return;
					}
					const picked = await ctx.ui.select("Rewind to checkpoint", items);
					if (!picked) return;
					cp = byLabel.get(picked);
				}
				if (!cp) {
					ctx.ui.notify("No matching checkpoint", "warning");
					return;
				}

				// ── scope + preview ────────────────────────────────────────────
				const scope = await ctx.ui.select(`Checkpoint #${cp.seq} · ${truncate(cp.label, 60)}`, [
					"Code + conversation",
					"Code only",
					"Conversation only",
				]);
				if (!scope) return;
				const current = await snapshotTree(root);
				const rows = current ? await diffTrees(root, cp.tree, current) : [];
				const lines = rows.slice(0, 15).map((r) => `  ${r.status === "A" ? "delete" : r.status === "D" ? "add   " : "update"} ${r.path}`);
				const more = rows.length > 15 ? `\n  … and ${rows.length - 15} more` : "";
				const ok = await ctx.ui.confirm(
					"Restore checkpoint?",
					`${scope} → checkpoint #${cp.seq}\n${rows.length} file(s) differ from now:\n${lines.join("\n")}${more}`,
				);
				if (!ok) return;

				// ── code restore (with safety snapshot) ────────────────────────
				if (scope !== "Conversation only") {
					const leaf = ctx.sessionManager.getLeafEntry();
					const result = await restoreTree(root, sessionId, cp.tree);
					if ("error" in result) {
						ctx.ui.notify(`Restore failed: ${result.error}`, "error");
						return;
					}
					meta.safety.push({ tree: result.safetyTree, ref: result.safetyRef, createdAt: Date.now() });
					await dropOldSafety(root, sessionId, meta);
					meta.lastRewind = { tree: result.safetyTree, ref: result.safetyRef, entryId: leaf?.id ?? cp.entryId, createdAt: Date.now() };
					await saveMeta(sessionId, meta);
					ctx.ui.notify(
						`Code restored (${result.changes.length} file${result.changes.length === 1 ? "" : "s"})${failedNote(result.failed)}`,
						result.failed.length ? "warning" : "info",
					);
				}

				// ── conversation rewind (abandoned branch stays in the tree) ───
				if (scope !== "Code only") {
					const nav = await ctx.navigateTree(cp.entryId, { summarize: true, label: "rewound" });
					ctx.ui.notify(nav.cancelled ? "Conversation restore cancelled" : "Conversation rewound", "info");
				}
			} catch (e) {
				ctx.ui.notify(`rewind failed: ${String(e)}`, "error");
			}
		},
	});
}
