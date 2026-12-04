// Helpers for the verify gate, kept apart from pi wiring so they can be unit-tested.
import { randomUUID } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Docs, lockfiles, and pi's own per-repo runtime state (e.g. remote-pi writes .pi/remote-pi/config.json) are not code...
const NON_CODE = /\.(md|mdx|txt|rst|lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|(^|\/)\.pi\//i;
// ...except agent prompts: AGENTS.md/CLAUDE.md, skills, and subagent definitions are the product in config repos.
const PROMPT = /(^|\/)(AGENTS|CLAUDE|SKILL)\.md$|(^|\/)agents\/[^/]+\.md$/i;

export const isCode = (file: string): boolean => file !== "" && (PROMPT.test(file) || !NON_CODE.test(file));

export type Git = (args: string[], env?: Record<string, string>) => Promise<string | undefined>;

// Tree id of the whole working tree (tracked edits + untracked, minus ignored), written via a
// throwaway index so the user's real index is untouched. Copying the real index first keeps
// `add -A` fast (stat cache) instead of rehashing every file.
export async function snapshot(git: Git): Promise<string | undefined> {
	const tmp = join(tmpdir(), `verify-gate-${randomUUID()}`);
	try {
		const real = await git(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
		if (real) await copyFile(real, tmp).catch(() => {}); // no index yet (fresh repo): start empty
		const env = { GIT_INDEX_FILE: tmp };
		if ((await git(["add", "-A"], env)) === undefined) return undefined;
		return await git(["write-tree"], env);
	} finally {
		await rm(tmp, { force: true });
	}
}

const BOT = { GIT_AUTHOR_NAME: "verify-gate", GIT_AUTHOR_EMAIL: "verify-gate@localhost", GIT_COMMITTER_NAME: "verify-gate", GIT_COMMITTER_EMAIL: "verify-gate@localhost" };

// A repo's review base: working-tree snapshot, HEAD when it was taken, and the session entry after which
// the user's requests concern it (see `conversation`).
export type Base = { tree: string; head?: string; since?: string };

// Move the base over commits that arrived by fast-forward since it was taken (`git pull` of a merged PR,
// `git merge --ff-only`): they were reviewed where they were made. Walks HEAD's reflog forward from the base's
// head and stops at the first move that is not a fast-forward (own commit, rebase, reset, checkout), so the
// task's own commits stay in the diff. Uncommitted changes in the base are carried over; a conflict keeps the base.
export async function fastForwarded(git: Git, base: Base): Promise<Base> {
	if (!base.head) return base;
	const log = ((await git(["reflog", "--format=%H %gs", "HEAD"])) ?? "").split("\n").filter(Boolean);
	let head = base.head;
	for (let i = log.findIndex((l) => l.startsWith(`${base.head} `)) - 1; i >= 0 && log[i].endsWith(": Fast-forward"); i--) head = log[i].split(" ")[0];
	if (head === base.head) return base;
	const commit = await git(["commit-tree", base.tree, "-p", base.head, "-m", "verify-gate base"], BOT);
	const tree = commit && (await git(["merge-tree", "--write-tree", commit, head]))?.split("\n")[0]; // undefined on conflict
	return tree ? { ...base, tree, head } : base;
}

// Carry the base snapshot over merges made on HEAD's first-parent line since `head` (e.g. `git merge origin/main`),
// so the merged-in changes are not reviewed as the task's own. Falls back to `base` when HEAD was rewritten
// (head no longer an ancestor) or replaying a merge onto the base conflicts. Fast-forwards: `fastForwarded`.
export async function mergeAdjusted(git: Git, base: string, head: string | undefined): Promise<string> {
	if (!head || (await git(["merge-base", "--is-ancestor", head, "HEAD"])) === undefined) return base;
	const merges = ((await git(["rev-list", "--first-parent", "--merges", "--reverse", `${head}..HEAD`])) ?? "").split("\n").filter(Boolean);
	if (merges.length === 0) return base;
	let commit = await git(["commit-tree", base, "-p", head, "-m", "verify-gate base"], BOT);
	for (const m of merges) {
		const [, , ...merged] = ((await git(["rev-list", "--parents", "-n1", m])) ?? "").split(" ");
		for (const p of merged) {
			if (!commit) return base;
			const tree = (await git(["merge-tree", "--write-tree", commit, p]))?.split("\n")[0]; // undefined on conflict
			if (!tree) return base;
			commit = await git(["commit-tree", tree, "-p", commit, "-p", p, "-m", "verify-gate base"], BOT);
		}
	}
	return (commit && (await git(["rev-parse", `${commit}^{tree}`]))) || base;
}

// The automatic gate is for plan work only: true when the agent touched its todo list (rpiv-todo) since the
// user's last message and the list still has tasks, or a task is still in_progress. Otherwise use /verify.
export function planActive(entries: any[]): boolean {
	let touched = false;
	let tasks: any[] = [];
	for (const e of entries) {
		if (e?.type === "message" && e.message?.role === "user") touched = false;
		const t =
			e?.type === "custom" && e.customType === "rpiv-todo-state"
				? e.data?.tasks
				: e?.type === "message" && e.message?.role === "toolResult" && e.message.toolName === "todo"
					? e.message.details?.tasks
					: undefined;
		if (!Array.isArray(t)) continue;
		tasks = t.filter((x: any) => x?.status !== "deleted");
		touched = true;
	}
	return tasks.length > 0 && (touched || tasks.some((x) => x.status === "in_progress"));
}

// The repo's fixed gate command from `.pi/verify-gate.json`: `{"command": "pnpm test && pnpm lint"}`.
// undefined when there is no file; throws when the file exists but is unusable, so the caller fails closed.
export function gateCommand(json: string | undefined): string | undefined {
	if (json === undefined) return undefined;
	const command = JSON.parse(json)?.command;
	if (typeof command !== "string" || command.trim() === "") throw new Error('needs a non-empty string "command"');
	return command;
}

// Result of running the fixed gate command; `ok` is the exit code's verdict, not a model's.
export type Gate = { command: string; ok: boolean; code: number; output: string };

export type Judgement = { failed: boolean; verdict: string; verifierOk: boolean; gateOk: boolean; correctnessClean: boolean; specClean: boolean };

// The required final line wins over any earlier echo of the instructions; \W* skips markdown like ** or `.
const last = (t: string, label: string) => [...t.matchAll(new RegExp(`${label}:\\W*(\\w+)`, "gi"))].at(-1)?.[1]?.toUpperCase();
const clean = (t: string) => ["NONE", "0"].includes(last(t, "FINDINGS") ?? "");

// Fail closed: only an explicit PASS or UNVERIFIABLE from the Verifier lets the round pass.
// A crash, a refused spawn or a missing verdict line reads as UNKNOWN and fails.
// With a fixed gate, its exit code must also pass; it counts as part of the undismissable Verifier check.
export function judge(verifier: string, correctness: string, spec: string, gate?: Gate): Judgement {
	const verdict = last(verifier, "VERDICT") ?? "UNKNOWN";
	const correctnessClean = clean(correctness);
	const specClean = clean(spec);
	const gateOk = gate?.ok ?? true;
	const verifierOk = gateOk && (verdict === "PASS" || verdict === "UNVERIFIABLE");
	return { failed: !verifierOk || !correctnessClean || !specClean, verdict, verifierOk, gateOk, correctnessClean, specClean };
}

const text = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n")
			: "";

// Id of the entry before the latest user message: where the current task's requests start.
// undefined when that message opens the session (the whole history is the task) or there is none.
export function taskStart(entries: any[]): string | undefined {
	const i = entries.findLastIndex((e) => e?.type === "message" && e.message?.role === "user");
	return i > 0 ? entries[i - 1]?.id : undefined;
}

// The user's recent messages and their answers to clarifying questions, oldest first,
// so the spec reviewer judges against decisions made in conversation, not only one message.
// With `since` (an entry id on the branch), only entries after it count; an unknown id falls back to all.
export function conversation(entries: any[], maxChars = 6000, since?: string): string {
	const lines: string[] = [];
	const from = since === undefined ? -1 : entries.findIndex((e) => e?.id === since);
	for (const e of entries.slice(from + 1)) {
		if (e?.type !== "message") continue;
		const m = e.message;
		if (m?.role === "user") lines.push(`User: ${text(m.content).trim()}`);
		else if (m?.role === "toolResult" && m.toolName === "ask_user_question") lines.push(`Answers to clarifying questions: ${text(m.content).trim()}`);
	}
	const out: string[] = [];
	let size = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i].length > 2000 ? `${lines[i].slice(0, 2000)}…` : lines[i];
		if (size + line.length > maxChars) break;
		out.unshift(line);
		size += line.length + 1;
	}
	return out.join("\n");
}
