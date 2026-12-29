// Helpers for the verify gate, kept apart from pi wiring so they can be unit-tested.
import { randomUUID } from "node:crypto";
import { copyFile, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLimitError } from "../auto-continue/lib.ts";

// The repo's gate mode: on (the diff's size picks the reviewers), full (on, with Standards + Spec forced) or off.
export type Mode = "on" | "full" | "off";
// A reviewer that never reports back within its budget is not verified instead of wedging the gate. The budget is
// REVIEW_TIMEOUT_MS plus REVIEW_EXTRA_MS per REVIEW_LINES_STEP changed lines (every file counted), up to REVIEW_MAX_MS:
// two 10-minute budgets ran out on large diffs.
export const REVIEW_TIMEOUT_MS = 10 * 60_000;
export const REVIEW_EXTRA_MS = 60_000;
export const REVIEW_LINES_STEP = 100;
export const REVIEW_MAX_MS = 30 * 60_000;
export const reviewTimeoutMs = (lines: number): number => Math.min(REVIEW_MAX_MS, REVIEW_TIMEOUT_MS + Math.floor(lines / REVIEW_LINES_STEP) * REVIEW_EXTRA_MS);
// The repo's check: still running after its cap (CHECK_TIMEOUT_MS unless `pibbi.verifyGate.checkTimeoutMinutes` sets
// one; through `heavy` it counts from the slot, not the gate's wait in line, or from the start for a command `heavy` runs
// without a slot because it queues by itself) it is killed (not verified); a failing one goes back to the agent for
// fixing until CHECK_ROUNDS rounds have failed it, in any mode, unless the temp directory was full (`fullTmp`), `heavy`
// never started it or the round was cancelled (not verified). The prove-it-works agent gets the same cap.
export const CHECK_TIMEOUT_MS = 20 * 60_000;
export const CHECK_ROUNDS = 3;
// The characters of a failing check's output kept in the report; the rest goes to a log file.
export const CHECK_TAIL = 1500;

// Lockfiles and what pi and its packages write under .pi/ at runtime alone start no review. The rest of .pi/ does:
// repos commit extensions, prompts and the gate's own check command (settings.json) there, so a path not listed counts...
const LOCKFILE = /\.lock$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i;
const PI_RUNTIME = /(^|\/)\.pi\/(agent-memory-local|chrome-screenshots|git|mcp-traces|npm|remote|remote-pi|subagent-schedules|tasks)\//;
const IGNORED = new RegExp(`${LOCKFILE.source}|${PI_RUNTIME.source}`, "i");
// ...docs do not count toward a diff's size or run the check, but the reviewers read them...
const DOCS = /\.(md|mdx|txt|rst)$/i;
// ...except agent prompts: AGENTS.md, skills, and subagent definitions are the product in config repos.
const PROMPT = /(^|\/)(AGENTS|SKILL)\.md$|(^|\/)agents\/[^/]+\.md$/i;

export const isCode = (file: string): boolean => file !== "" && (PROMPT.test(file) || !(IGNORED.test(file) || DOCS.test(file)));
const isDocs = (file: string): boolean => file !== "" && !isCode(file) && !IGNORED.test(file);

export type Reviewer = "CombinedReviewer" | "StandardsReviewer" | "SpecReviewer";

// One changed file and its changed lines (added + deleted; 0 for a binary file).
export type FileChange = { file: string; lines: number };

// `git diff --numstat -z` output (`<added>\t<deleted>\t<path>\0` per file, `-` for binary) as FileChanges.
export function diffStat(numstat: string): FileChange[] {
	return numstat
		.split("\0")
		.filter(Boolean)
		.map((entry) => {
			const [added, deleted, ...path] = entry.split("\t");
			return { file: path.join("\t"), lines: (Number(added) || 0) + (Number(deleted) || 0) };
		});
}

// Who reviews a diff. Under SMALL.lines changed lines in at most SMALL.files code files (docs and lockfiles not
// counted): one CombinedReviewer. Anything larger, `full`, or any GitHub Actions workflow change: StandardsReviewer
// and SpecReviewer in parallel. Nothing reviewable (no diff, only lockfiles or .pi runtime state) → none.
const SMALL = { lines: 50, files: 2 };
// A few workflow lines carry secrets, permissions and failure modes the combined pass missed (Jobbi PR #2606).
const WORKFLOW = /(^|\/)\.(github|gitea)\/workflows\//;
export const touchesWorkflow = (diff: FileChange[]): boolean => diff.some(({ file }) => WORKFLOW.test(file));
export function reviewersFor(diff: FileChange[], full = false): Reviewer[] {
	if (!diff.some(({ file }) => isCode(file) || isDocs(file))) return [];
	const code = diff.filter(({ file }) => isCode(file));
	const lines = code.reduce((n, c) => n + c.lines, 0);
	const small = lines < SMALL.lines && code.length <= SMALL.files && !touchesWorkflow(code);
	return !full && small ? ["CombinedReviewer"] : ["StandardsReviewer", "SpecReviewer"];
}

// The strict group (production, databases, login and access, secrets, deletion of data) gets the full check in every
// round. These are its built-in paths; package manifests and lockfiles are not among them.
export const STRICT_GLOBS = [
	"*[Mm]igrat*",
	".github/*", ".gitlab-ci.yml", ".circleci/*", ".buildkite/*", "*azure-pipelines*", "*Jenkinsfile",
	"*infra/*", "*deploy*", "*Deploy*", "*terraform/*", "*.tf", "*.tfvars", "*.bicep", "*k8s/*", "*helm/*", "*charts/*", "*Dockerfile*", "*docker-compose*", "*compose.yml", "*compose.yaml",
	"*[Aa]uth*", "*[Ss]ecret*", "*[Cc]redential*", "*[Pp]assword*", "*.env", "*.env.*", "*.pem", "*.key",
];
// A glob over a whole repo-relative path: `*` crosses `/`; `**/` also matches no
// directory and `{a,b}` either of them. Throws on a glob that is no pattern.
function globRegExp(glob: string): RegExp {
	const source = (g: string): string =>
		g.replace(/\*\*\/|\*+|\?|\[!?[^\]]+\]|\{([^{}]*)\}|[\\.+^$()|{}[\]]/g, (m, either?: string) => {
			if (m === "**/") return "(?:.*/)?";
			if (m[0] === "*") return ".*";
			if (m === "?") return ".";
			if (either !== undefined) return `(?:${either.split(",").map(source).join("|")})`;
			return m.length > 1 ? m.replace(/^\[!/, "[^") : `\\${m}`;
		});
	return new RegExp(`^${source(glob)}$`, "s");
}
const BUILT_IN = STRICT_GLOBS.map(globRegExp);
// The first of `files` (a rename listed by both its names) that puts its branch in the strict group: a built-in path or
// one of the repo's own globs. Docs do not count; agent prompts do.
export function strictPath(files: string[], own: string[] = []): string | undefined {
	const patterns = [...BUILT_IN, ...own.map(globRegExp)];
	return files.find((f) => f !== "" && !isDocs(f) && patterns.some((p) => p.test(f)));
}

export const STRICT_KEY = "pibbi.verifyGate.strictPaths";
export const CHECK_KEY = "pibbi.verifyGate.check";
export const PROVE_KEY = "pibbi.verifyGate.proveItWorks";
export const TARGETED_KEY = "pibbi.verifyGate.targetedCheck";
export const TIMEOUT_KEY = "pibbi.verifyGate.checkTimeoutMinutes";
export const REREVIEW_KEY = "pibbi.verifyGate.rereviewLines";
export const CI_KEY = "pibbi.verifyGate.ciChecks";
export const FULL_IN_CI_KEY = "pibbi.verifyGate.fullCheckInCi";
// A branch's review round is spent once reviewed; a later reviewing round re-reviews the diff since that review
// when it changed anything reviewable: one reviewer up to this many lines of non-test code (`followUpLines`), over it sized like a first review. Picked from pibbi-stats (session logs to
// 2026-12-16): after 275 review rounds the main session's later edits to non-test code had median 0, p90 102, p95 177
// lines; over 150 were about 6% of them (16 of 275).
export const REREVIEW_LINES = 150;

// Test files: their lines do not count toward the re-review threshold. C#'s `FooTests.cs`/`FooTest.cs` by their capital T
// (case-sensitive), so `Latest.cs` or `Contest.cs` stay code.
const TEST = /(^|\/)(tests?|__tests__)\/|\.tests?\/|[._-](test|spec)\.\w+$/i;
const CS_TEST = /Tests?\.cs$/;
// The changed lines of code files that are not tests: what a follow-up diff is held against the threshold by. A file git counts no lines for
// (binary, mode change, new empty file) counts as one. A workflow is never a test, whatever its name (`e2e-test.yml`).
export const followUpLines = (diff: FileChange[]): number =>
	diff.filter(({ file }) => isCode(file) && (WORKFLOW.test(file) || (!TEST.test(file) && !CS_TEST.test(file)))).reduce((n, c) => n + Math.max(c.lines, 1), 0);

const verifyGateConfig = (json: string | undefined): any => {
	try {
		return json === undefined ? undefined : JSON.parse(json)?.pibbi?.verifyGate;
	} catch {}
};
const nonEmpty = (s: unknown): string | undefined => (typeof s === "string" && s.trim() !== "" ? s : undefined);

// The repo's `pibbi.verifyGate.mode` from its `.pi/settings.json`: `on` (default) or `off`. The old `light` reads as
// on and `full` as on with Standards + Spec forced. Unreadable or unknown values fall back to on.
export function gateSettings(json: string | undefined): { mode: Mode } {
	const mode = verifyGateConfig(json)?.mode;
	return { mode: mode === "full" || mode === "off" ? mode : "on" };
}

// The repo's check command (the full check), with the changed code files as its arguments (`"$@"`).
// `targeted`: `pibbi.verifyGate.targetedCheck`, the shorter command a round runs first; unset, every round runs the
// full check, as it does for a value that is no command, which also adds a `warning`.
// `pibbi.verifyGate.check` wins; the legacy `quickTest` (files appended) and `.pi/verify-gate.json` `{command}` still
// work and name themselves in `deprecated`. A broken legacy file sets `error`, so the caller fails closed.
// `strictPaths`: `pibbi.verifyGate.strictPaths`, globs a repo adds to the strict group's built-in paths. A value that is
// no list of globs sets `strictInvalid` (every round runs the full check) and adds a `warning`.
// `prove`: the skill named by `pibbi.verifyGate.proveItWorks`, which verify_gate has one agent follow once the check
// passes; unset or empty, that stage is skipped.
// `timeoutMs`: the check's and prove-it-works agent's cap from `pibbi.verifyGate.checkTimeoutMinutes`; unset, they
// get CHECK_TIMEOUT_MS. A value that is not a positive number up to MAX_TIMEOUT_MINUTES keeps the default and sets
// `warning`: past that, Node's setTimeout (2^31-1 ms) fires at once and would kill the check immediately.
// `rereviewLines`: `pibbi.verifyGate.rereviewLines`, captured with the check so the branch cannot raise it; unset, the
// gate uses REREVIEW_LINES. A value that is not a whole number of 0 or more keeps the default and adds a `warning`.
// `ciChecks`: `pibbi.verifyGate.ciChecks`, the CI check-run names that together are the full check and cover the targeted
// one; a value that is no non-empty list of names is ignored and adds a `warning`.
// `fullInCi`: `pibbi.verifyGate.fullCheckInCi`, verify_gate leaves the full check to CI from the first push on; a value
// that is not a boolean is ignored and adds a `warning`.
export type CheckConfig = { command?: string; targeted?: string; strictPaths?: string[]; strictInvalid?: boolean; deprecated?: string; error?: string; prove?: string; timeoutMs?: number; rereviewLines?: number; ciChecks?: string[]; fullInCi?: boolean; warning?: string };
export function checkConfig(settings: string | undefined, gateFile: string | undefined): CheckConfig {
	const cfg = verifyGateConfig(settings);
	const prove = nonEmpty(cfg?.proveItWorks)?.trim();
	const check = checkCommand(cfg, gateFile);
	const timeout = checkTimeout(cfg?.checkTimeoutMinutes);
	const rereview = rereviewLines(cfg?.rereviewLines);
	const targeted = nonEmpty(cfg?.targetedCheck);
	const invalid = cfg?.targetedCheck !== undefined && !targeted ? `${TARGETED_KEY} must be a command; running the full check in every round` : undefined;
	const strict = strictPaths(cfg?.strictPaths);
	const ci = ciChecks(cfg?.ciChecks);
	const inCi = fullInCi(cfg?.fullCheckInCi);
	const warning = [timeout.warning, rereview.warning, invalid, strict.warning, ci.warning, inCi.warning].filter(Boolean).join("; ");
	return { ...check, ...(targeted ? { targeted } : {}), ...(prove ? { prove } : {}), ...timeout, ...rereview, ...strict, ...ci, ...inCi, ...(warning ? { warning } : {}) };
}
function strictPaths(globs: unknown): Pick<CheckConfig, "strictPaths" | "strictInvalid" | "warning"> {
	if (globs === undefined) return {};
	try {
		if (Array.isArray(globs) && globs.every(nonEmpty)) return globs.map(globRegExp), { strictPaths: globs as string[] };
	} catch {}
	return { strictInvalid: true, warning: `${STRICT_KEY} must be a list of path globs; running the full check in every round` };
}
function ciChecks(names: unknown): Pick<CheckConfig, "ciChecks" | "warning"> {
	if (names === undefined) return {};
	if (Array.isArray(names) && names.length > 0 && names.every(nonEmpty)) return { ciChecks: names as string[] };
	return { warning: `${CI_KEY} must be a list of CI check names; ignoring it` };
}
function fullInCi(value: unknown): Pick<CheckConfig, "fullInCi" | "warning"> {
	if (value === undefined || value === false) return {};
	if (value === true) return { fullInCi: true };
	return { warning: `${FULL_IN_CI_KEY} must be true or false; ignoring it` };
}
function rereviewLines(lines: unknown): Pick<CheckConfig, "rereviewLines" | "warning"> {
	if (lines === undefined) return {};
	if (Number.isInteger(lines) && (lines as number) >= 0) return { rereviewLines: lines as number };
	return { warning: `${REREVIEW_KEY} must be a whole number of lines, 0 or more; using ${REREVIEW_LINES}` };
}
export const MAX_TIMEOUT_MINUTES = Math.floor((2 ** 31 - 1) / 60_000);
function checkTimeout(minutes: unknown): Pick<CheckConfig, "timeoutMs" | "warning"> {
	if (minutes === undefined) return {};
	if (typeof minutes === "number" && minutes > 0 && minutes <= MAX_TIMEOUT_MINUTES) return { timeoutMs: minutes * 60_000 };
	return { warning: `${TIMEOUT_KEY} must be a positive number of minutes, at most ${MAX_TIMEOUT_MINUTES}; using ${CHECK_TIMEOUT_MS / 60_000}` };
}
function checkCommand(cfg: any, gateFile: string | undefined): CheckConfig {
	const check = nonEmpty(cfg?.check);
	if (check) return { command: check };
	const quickTest = nonEmpty(cfg?.quickTest);
	if (quickTest) return { command: `${quickTest} "$@"`, deprecated: "quickTest" };
	if (gateFile === undefined) return {};
	try {
		return { command: gateCommand(gateFile), deprecated: ".pi/verify-gate.json" };
	} catch (e) {
		return { command: ".pi/verify-gate.json", deprecated: ".pi/verify-gate.json", error: `invalid config: ${(e as Error).message}` };
	}
}

// git's output, or undefined when it exits above `ok` (default 0).
export type Git = (args: string[], env?: Record<string, string>, ok?: number) => Promise<string | undefined>;

// Tree id of the whole working tree (tracked edits + untracked, minus ignored), written via a
// throwaway index so the user's real index is untouched. Copying the real index first keeps
// `add -A` fast (stat cache) instead of rehashing every file. The copy keeps the real index's mtime: git rehashes
// entries modified in the same second the index was written only when it can compare against that mtime (racy git).
export async function snapshot(git: Git): Promise<string | undefined> {
	const tmp = join(tmpdir(), `verify-gate-${randomUUID()}`);
	try {
		const real = await git(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
		if (real) {
			// stat before copying: an index rewritten in between then only makes the copy look older (more rehashing)
			await stat(real)
				.then(async ({ atime, mtime }) => {
					await copyFile(real, tmp);
					await utimes(tmp, atime, mtime);
				})
				.catch(() => rm(tmp, { force: true })); // no index yet (fresh repo): start empty
		}
		const env = { GIT_INDEX_FILE: tmp };
		if ((await git(["add", "-A"], env)) === undefined) return undefined;
		return await git(["write-tree"], env);
	} finally {
		await rm(tmp, { force: true });
	}
}

const BOT = { GIT_AUTHOR_NAME: "verify-gate", GIT_AUTHOR_EMAIL: "verify-gate@localhost", GIT_COMMITTER_NAME: "verify-gate", GIT_COMMITTER_EMAIL: "verify-gate@localhost" };

// A repo's review base: working-tree snapshot, HEAD when it was taken, the session entry after which
// the user's requests concern it (see `conversation`), and the check command configured when the task started.
export type Base = { tree: string; head?: string; since?: string; check?: CheckConfig };

// The default branch's part of `commit`: its fork point off `upstream` (the commit itself once `upstream` has it). Only
// that part counts as reviewed where it was made: a ticket landed on its spec branch, or a colleague's push to a shared
// branch, was not (Jobbi #3309). undefined without `upstream`, so nothing is skipped.
const mainPart = (git: Git, commit: string, upstream: string) => git(["merge-base", commit, upstream]);

// Move the base over the default branch's commits that arrived by fast-forward since it was taken (`git pull` of a
// merged PR); other fast-forwarded commits (a ticket landed with `git merge --ff-only`) stay in the diff. Walks HEAD's
// reflog forward from the base's head and stops at the first move that is not a fast-forward (own commit, rebase,
// reset, checkout). Uncommitted changes in the base are carried over; a conflict keeps the base.
export async function fastForwarded(git: Git, base: Base, upstream: string): Promise<Base> {
	if (!base.head) return base;
	const log = ((await git(["reflog", "--format=%H %gs", "HEAD"])) ?? "").split("\n").filter(Boolean);
	let landed = base.head;
	for (let i = log.findIndex((l) => l.startsWith(`${base.head} `)) - 1; i >= 0 && log[i].endsWith(": Fast-forward"); i--) landed = log[i].split(" ")[0];
	if (landed === base.head) return base;
	// only what HEAD contains: the default branch may have been pulled in this checkout before switching back
	const held = await git(["merge-base", landed, "HEAD"]);
	const head = held && (await mainPart(git, held, upstream));
	if (!head || head === base.head || (await git(["merge-base", "--is-ancestor", base.head, head])) === undefined) return base;
	const commit = await git(["commit-tree", base.tree, "-p", base.head, "-m", "verify-gate base"], BOT);
	const tree = commit && (await git(["merge-tree", "--write-tree", commit, head]))?.split("\n")[0]; // undefined on conflict
	return tree ? { ...base, tree, head } : base;
}

// A reviewed `tree` of a branch that forked at `from`, carried onto its fork point `to` now (the default branch merged
// in or rebased onto since), so the default branch's changes are not counted as follow-up work. undefined on a conflict.
// With `conflicts` the conflicting lines stay in the tree between git's conflict markers, both sides of them, so a diff
// from it shows what the resolution dropped of either; undefined then only when a conflicted file has no markers (deleted
// on one side, binary).
export async function carried(git: Git, tree: string, from: string, to: string, conflicts = false): Promise<string | undefined> {
	const commit = await git(["commit-tree", tree, "-p", from, "-m", "verify-gate reviewed"], BOT);
	if (!commit) return undefined;
	const clean = await git(["merge-tree", "--write-tree", commit, to]);
	if (clean || !conflicts) return clean?.split("\n")[0];
	const [merged, ...files] = ((await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", commit, to], {}, 1)) ?? "").split("\0").filter(Boolean);
	if (!merged || files.length === 0) return undefined;
	const marked = await git(["--literal-pathspecs", "grep", "-lzI", "-e", "^<<<<<<< ", merged, "--", ...files]);
	return marked?.split("\0").filter(Boolean).length === files.length ? merged : undefined;
}

// Carry the base snapshot over the default branch's commits merged in on HEAD's first-parent line since `head` (e.g.
// `git merge origin/main`), so they are not reviewed as the task's own. Another branch merged in (a ticket landed with
// `--no-ff`) stays in the diff, apart from the part of the default branch it brought along. Falls back to `base` when HEAD was rewritten
// (head no longer an ancestor) or replaying a merge onto the base conflicts. Fast-forwards: `fastForwarded`.
export async function mergeAdjusted(git: Git, base: string, head: string | undefined, upstream: string): Promise<string> {
	if (!head || (await git(["merge-base", "--is-ancestor", head, "HEAD"])) === undefined) return base;
	const merges = ((await git(["rev-list", "--first-parent", "--merges", "--reverse", `${head}..HEAD`])) ?? "").split("\n").filter(Boolean);
	if (merges.length === 0) return base;
	let commit = await git(["commit-tree", base, "-p", head, "-m", "verify-gate base"], BOT);
	for (const m of merges) {
		const [, , ...merged] = ((await git(["rev-list", "--parents", "-n1", m])) ?? "").split(" ");
		for (const parent of merged) {
			if (!commit) return base;
			const p = await mainPart(git, parent, upstream);
			if (!p) continue;
			const tree = (await git(["merge-tree", "--write-tree", commit, p]))?.split("\n")[0]; // undefined on conflict
			if (!tree) return base;
			commit = await git(["commit-tree", tree, "-p", commit, "-p", p, "-m", "verify-gate base"], BOT);
		}
	}
	return (commit && (await git(["rev-parse", `${commit}^{tree}`]))) || base;
}

// The legacy check command from `.pi/verify-gate.json`: `{"command": "pnpm test && pnpm lint"}`.
// undefined when there is no file; throws when the file exists but is unusable, so the caller fails closed.
export function gateCommand(json: string | undefined): string | undefined {
	if (json === undefined) return undefined;
	const command = JSON.parse(json)?.command;
	if (typeof command !== "string" || command.trim() === "") throw new Error('needs a non-empty string "command"');
	return command;
}

// Result of running the repo's check; `ok` is the exit code's verdict, not a model's. `killed`: it ran past its time cap.
// `tmpFull`: it failed because the temp directory is full (`fullTmp`), so it says nothing about the code. `unstarted`:
// `heavy` ended without running it, so `code` and `output` are heavy's and say nothing about the code either.
// `cancelled`: the round was cancelled while it waited or ran. `moved`: the full check passed, but the working tree
// changed while it waited or ran, so no state has the pass.
// `stopped`: why it was stopped: its cap on processes and memory (the command's, or its `heavy` job's), or filling /tmp.
// `kind`: which of the two it is, unset where the repo names no targeted check. `why`: why that one ran, or did not
// run again (a pass on this exact state).
export type CheckKind = "targeted" | "full";
export type Gate = { command: string; ok: boolean; code: number; output: string; killed?: boolean; stopped?: string; tmpFull?: string; unstarted?: boolean; cancelled?: boolean; moved?: boolean; kind?: CheckKind; why?: string };
export const checkName = (kind: CheckKind | undefined): string => (kind === "targeted" ? "Targeted check" : kind === "full" ? "Full check" : "Checks");

// The temp directory's file system, as `statfs` gives it.
export type Disk = { blocks: number; bfree: number; bavail: number; files: number; ffree: number };
// From this share of its inodes or its space used, a failed check is the full temp directory's fault.
export const TMP_FULL = 0.98;
// What a write says on a full file system (ENOSPC) and past the user's quota on it (EDQUOT).
const NO_SPACE = /no space left on (the )?device|disk quota exceeded/i;
// Why a failed check is put down to a full temp directory: how much of it is used, when that is TMP_FULL or more of
// either right after the check, or when the check's `output` says no space is left or the disk quota is exceeded. Else undefined. `disk` undefined:
// it could not be read, and the output alone tells. Space as `df` counts it; some file systems count no inodes.
export function fullTmp(disk: Disk | undefined, output: string): string | undefined {
	const share = (used: number, free: number) => (used + free > 0 ? used / (used + free) : 0);
	const inodes = disk && share(disk.files - disk.ffree, disk.ffree);
	const space = disk && share(disk.blocks - disk.bfree, disk.bavail);
	if (!NO_SPACE.test(output) && !(inodes! >= TMP_FULL || space! >= TMP_FULL)) return undefined;
	const percent = (n: number) => Math.floor(n * 100);
	return disk ? `inodes ${percent(inodes!)}% used, space ${percent(space!)}% used` : "its use could not be read";
}

export type Verdict = "passed" | "problems found" | "not verified";

// checksOk: false when the check or the prove-it-works stage failed (undismissable); undefined when the prove-it-works
// stage was not verified, the temp directory was full, `heavy` never started the check or it was cancelled, so an
// earlier failure neither clears nor sticks.
// status: per launched reviewer, `clean`/`issues` or `not verified`. prove: the prove-it-works verdict word or
// `not verified`, when it ran.
export type Judgement = { verdict: Verdict; checksOk?: boolean; status: Partial<Record<Reviewer, string>>; prove?: string };

// The required final line wins over any earlier echo of the instructions; \W* skips markdown like ** or `.
const last = (t: string, label: string) => [...t.matchAll(new RegExp(`${label}:\\W*(\\w+)`, "gi"))].at(-1)?.[1]?.toUpperCase();
// pi-subagents refused the spawn as an unknown agent type: it re-reads `agents/*.md` before each launch, but this
// extension's reviewer names were loaded at session start, so Pibbi was updated under the session.
export const staleAgent = (t: string) => /could not start: Unknown or disabled agent type/i.test(t);
// A reviewer's answer on a labelled line: the last line holding the `<label>:` holds only that label and one of
// `values` (markdown and punctuation aside). No earlier line counts, so a quoted or echoed label in prose is no answer.
const answer = (t: string, label: string, values: string) => {
	const line = t.split("\n").findLast((l) => new RegExp(`${label}:`, "i").test(l));
	return line === undefined ? undefined : new RegExp(`^\\W*${label}:\\W*(${values})\\W*$`, "i").exec(line)?.[1].toUpperCase();
};
const findingsVerdict = (t: string) => answer(t, "findings", "none|\\d+");
// A reviewer's `STRICT:` line: whether the change is in the strict group; undefined when missing or unclear.
export const strictAnswer = (report: string) => answer(report, "strict", "yes|no");
// Timed out or throttled with no report at all: worth one retry with a fresh budget. A real report ends in its verdict
// line, so one that merely mentions rate limits or timeouts is still judged on that line, and a refused spawn (a type
// the update removed) is gone for good — neither is retried.
export const retryable = (t: string, label: string) => (label === "FINDINGS" ? findingsVerdict(t) : last(t, label)) === undefined && (/timed out after/i.test(t) || isLimitError(t));
const unavailable = (t: string, label: string) => retryable(t, label) || staleAgent(t);
// A reviewer report that reached a `FINDINGS:` verdict; one without (a crash, a timeout, cut off) reviewed nothing.
export const hasVerdict = (report: string) => findingsVerdict(report) !== undefined;

// A reviewer report's findings as short texts, for usage stats: its top-level list items (`-`, `*` or `1.`) in the
// requested `<file>:<line> — <short text>` form, or every top-level item when none has that form. Indented lines
// (the "why it matters") are skipped.
export function findingsOf(report: string): string[] {
	const items = [...report.matchAll(/^(?:[-*]|\d+[.)])\s+(.+)$/gm)].map((m) => m[1].trim());
	const located = items.filter((t) => /^\S+:\d+/.test(t));
	return located.length > 0 ? located : items;
}

// Judge the reviewers that were launched, the repo's check and the prove-it-works report. Fail closed: a reviewer
// passes only with FINDINGS: NONE or 0, the prove-it-works agent only with an explicit VERDICT: PASS. A reviewer
// without a verdict (a crash, a refused spawn, a timeout, `hasVerdict`) is `not verified`, never a pass. A
// prove-it-works report without one finds problems (it reads UNKNOWN), unless the agent timed out, was throttled or
// was refused as unknown: then it is `not verified`. The check must pass too: its failure, like a prove-it-works failure, is an
// undismissable problem; its timeout or cancellation, its absence (`unconfigured`), a `heavy` that never started
// it or a failure on a full temp directory leaves the round not verified. No check at all
// (no code files changed) is no gap. Problems found beat not verified: there is something to fix.
export function judge(reports: Partial<Record<Reviewer, string>>, check?: CheckResult, proveReport?: string): Judgement {
	const status: Partial<Record<Reviewer, string>> = {};
	let problems = false;
	let missing = false;
	let checksOk: boolean | undefined = true;
	for (const [who, text] of Object.entries(reports) as [Reviewer, string][]) {
		if (!hasVerdict(text) || staleAgent(text)) {
			status[who] = "not verified";
			missing = true;
		} else {
			const clean = ["NONE", "0"].includes(findingsVerdict(text)!);
			status[who] = clean ? "clean" : "issues";
			problems ||= !clean;
		}
	}
	let prove: string | undefined;
	if (proveReport !== undefined) {
		if (unavailable(proveReport, "VERDICT")) {
			prove = "not verified";
			missing = true;
			checksOk = undefined;
		} else {
			prove = last(proveReport, "VERDICT") ?? "UNKNOWN";
			if (prove !== "PASS") checksOk = false;
		}
	}
	if (typeof check === "object" && (check.tmpFull || check.unstarted || check.cancelled)) {
		missing = true;
		checksOk = undefined;
	} else if (check === "unconfigured") missing = true;
	else if (check?.killed || check?.stopped) {
		missing = true;
		checksOk = undefined;
	} else if (check && !check.ok) checksOk = false;
	problems ||= checksOk === false;
	return { verdict: problems ? "problems found" : missing ? "not verified" : "passed", checksOk, status, ...(prove && { prove }) };
}

// What came of the repo's check: its result, "unconfigured" (none set), or undefined (no code changed, none ran).
export type CheckResult = Gate | "unconfigured" | undefined;

// The check's result said once: the note the reviewers get and the round's status entry (none when no check ran).
export function describeCheck(check: CheckResult): { note: string; status?: string } {
	if (check === "unconfigured") return { note: "No checks are configured; run none.", status: "Checks not verified (none configured)" };
	if (!check) return { note: "No tests ran; do not run any." };
	const named = check.kind ? `${checkName(check.kind).toLowerCase()} \`${check.command}\`` : `checks \`${check.command}\``;
	const note = check.ok ? `The repo's ${named} already ran on the changed files and passed; do not rerun ${check.kind ? "it" : "them"}.` : `The repo's ${named} did not pass.`;
	if (check.cancelled) return { note, status: "NOT VERIFIED: the check was cancelled" };
	if (check.tmpFull) return { note, status: `NOT VERIFIED: the temp directory is full (${check.tmpFull})` };
	if (check.unstarted) return { note, status: `NOT VERIFIED: heavy did not start the check (exit ${check.code})` };
	const result = check.killed
		? "not verified (timed out)"
		: check.stopped
			? `not verified (${check.stopped.replace(/^S/, "s")})`
			: check.ok
				? "pass"
				: `FAIL (exit ${check.code})`;
	return { note, status: `${checkName(check.kind)} ${result}${check.why ? ` (${check.why})` : ""}` };
}

// What a round reviews in one repo: `git diff <base> <state>` over `files`. `rereview`: the base is the branch's last
// reviewed state, and only the follow-up work since is reviewed.
export type ReviewScope = { root: string; base: string; state: string; files: string[]; rereview?: boolean };
// Every changed file is named, so the list never looks smaller than the diff (Jobbi PR #3320: two runbooks were missing
// from it, and a reviewer left them unreviewed). `.pi/` files count as changed: repos commit extensions and settings there.
const fileList = (files: string[]): string => {
	const locks = files.filter((f) => LOCKFILE.test(f));
	const rest = files.filter((f) => !LOCKFILE.test(f));
	return `Changed files: ${rest.join(", ")}.` + (locks.length > 0 ? ` Also changed, no review needed: ${locks.join(", ")}.` : "");
};
const scopeText = (s: ReviewScope) =>
	`Repo ${s.root}. The change is \`git diff ${s.base} ${s.state}\` (two tree snapshots: before this task or its last passed review, and now; the working tree matches the second). Ignore other uncommitted changes — they predate the task. ${fileList(s.files)}` +
	(s.rereview ? " This round re-reviews only the changes made since the branch's earlier review: judge just them, and do not report a spec item as missing that this diff leaves untouched. Report only defects worth another round, no nits: each fix is reviewed again. Conflict markers in the first tree are from merging the default branch into the reviewed state: judge whether the resolution lost anything of either side." : "");
const FINDINGS = "List each finding on its own line as `- <file>:<line> — <short text>`, then why it matters. Then one line `STRICT: yes` or `STRICT: no`: yes when the change touches production, databases, login and access, secrets or deletion of data. End with exactly one line: `FINDINGS: NONE` or `FINDINGS: <count>`.";
const TOOLING = "Skip anything tooling enforces (type-check, lint, format, tests).";

// Each reviewer's task. `request`: the user's prompt; `history`: their messages since the change began (`conversation`);
// `checkNote`: `describeCheck`'s note, so reviewers read the check's result instead of running tests themselves;
// `issues`: the spec and ticket issues the branch is named after (`issuesText`), empty when there are none.
export function reviewPrompts(s: ReviewScope, request: string, history: string, checkNote: string, issues = ""): Record<Reviewer, string> {
	const scope = scopeText(s);
	const published = issues
		? `\nThe published spec and tickets this branch implements (GitHub issues) and the decisions recorded on them as comments, also part of the spec:\n"""\n${issues}\n"""`
		: "";
	const spec = `Spec — the user's request:\n"""\n${request}\n"""\nThe user's messages since this change began, oldest first. Decisions the user made here (including answers to clarifying questions) are part of the spec:\n"""\n${history}\n"""${published}\nThese requests may concern other repos: judge only what belongs in this repo, and never report a request as missing when the change it asks for belongs to another repo.`;
	return {
		CombinedReviewer: `${scope}\nReview standards (bugs, callers, the repo's coding standards) and spec in one pass. ${TOOLING} Report only real problems.\n${checkNote}\n${spec}\nQuote the spec line behind each spec finding.\n${FINDINGS}`,
		StandardsReviewer: `${scope}\nReview bugs, callers of changed code and the repo's coding standards; not the spec. ${TOOLING} Report only real problems.\n${checkNote}\n${FINDINGS}`,
		SpecReviewer: `${scope}\n${spec}\nCheck the spec only. Quote the spec line behind each finding.\n${FINDINGS}`,
	};
}

// The prove-it-works agent's task: follow `skill` against the real build and end with a verdict line.
export const provePrompt = (skill: string, s: ReviewScope): string =>
	`Read and follow the \`${skill}\` skill (load its SKILL.md) to prove that the change works against the real build of this repo. ${scopeText(s)}\nModify no files. Report the commands you ran with their output, and the paths of any screenshots. End with exactly one line: \`VERDICT: PASS\` or \`VERDICT: FAIL\`.`;

// One repo's part of a round: `line` for the collapsed summary, `text` with a failing check's output and each report verbatim
// under its own heading, never merged or reranked. `spent`: the review round went earlier, so this one ran checks only.
// `why`: why this round re-reviewed, in place of "reviewed earlier".
// `coverage`: what the reviewers were given beside the whole branch, or why that is unknown.
// `deprecated`: the legacy config key in use, named on the line too, since a passed round posts only the summary.
export function repoReport(r: {
	root: string;
	check: CheckResult;
	// the targeted check, when `check` is the full one that followed it
	targeted?: Gate;
	// why the full check did not follow the targeted one
	held?: string;
	// why the branch is in the strict group
	strict?: string;
	reviewers: readonly Reviewer[];
	reports: Partial<Record<Reviewer, string>>;
	judgement: Judgement;
	spent: boolean;
	why?: string;
	coverage?: string;
	deprecated?: string;
	warning?: string;
	skill?: string;
	proveReport?: string;
}): { line: string; text: string } {
	const { status: checkStatus } = describeCheck(r.check);
	const status = [
		...(r.targeted ? [describeCheck(r.targeted).status] : []),
		...(checkStatus ? [checkStatus] : []),
		...(r.held ? [`Full check not run: ${r.held}`] : []),
		...r.reviewers.map((who) => `${who} ${r.judgement.status[who]}`),
		...(r.judgement.prove ? [`Prove-it-works ${r.judgement.prove}`] : []),
		...(r.strict ? [`Strict branch: ${r.strict}`] : []),
		...(r.why ? [r.why] : r.spent ? ["reviewed earlier"] : []),
		...(r.coverage ? [r.coverage] : []),
	].join(" · ");
	const notes =
		(r.deprecated ? ` (\`${r.deprecated}\` is deprecated; set ${CHECK_KEY} in .pi/settings.json, files arrive as "$@")` : "") +
		(r.warning ? ` (${r.warning})` : "");
	const ran = typeof r.check === "object" ? r.check : undefined;
	const heading = ran?.unstarted ? `heavy (exit ${ran.code}), ${checkName(ran.kind).toLowerCase()} \`${ran.command}\` not run` : `${checkName(ran?.kind)} \`${ran?.command}\` (exit ${ran?.code})`;
	const checkText = ran && !ran.ok && !ran.cancelled ? `#### ${heading}\n\`\`\`\n${ran.output}\n\`\`\`\n\n` : "";
	const sections = r.reviewers.map((who) => `#### ${who}\n${r.reports[who]}`).join("\n\n");
	const proveText = r.proveReport === undefined ? "" : `\n\n#### Prove-it-works (\`${r.skill}\` skill)\n${r.proveReport}`;
	return { line: `${r.root}: ${status}${notes}`, text: `### ${r.root}\n${status}${notes}\n\n${checkText}${sections}${proveText}` };
}

// One verdict for a round over several repos.
export const overall = (verdicts: Verdict[]): Verdict =>
	verdicts.includes("problems found") ? "problems found" : verdicts.includes("not verified") ? "not verified" : "passed";

// What follows a round: done, back to the agent to fix, stop at the round cap, or report what could not be verified.
// Reviewer findings always go back once (a task gets one review round; later rounds review only what changed since); a failing
// check loops back until it passes or CHECK_ROUNDS rounds have failed it, then the gate hands over to the user.
// `failedRounds`: the rounds whose check or prove-it-works stage failed, this one included.
export function nextStep(verdict: Verdict, failedRounds: number, checkFailed = false): "done" | "fix" | "stop" | "not verified" {
	if (verdict === "passed") return "done";
	if (verdict === "not verified") return "not verified";
	return checkFailed && failedRounds >= CHECK_ROUNDS ? "stop" : "fix";
}

const text = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n")
			: "";

// The issue a branch named `<n>-<slug>` or `spec/<n>-<slug>` (the /implement and /implement-spec conventions) implements.
export function branchIssue(branch: string | undefined): number | undefined {
	const m = branch?.match(/^(?:spec\/)?(\d+)-./);
	return m ? Number(m[1]) : undefined;
}

// Whether the issue (`forge issue view --json title` output) is the one the branch's `<n>-<slug>` names, not an unrelated
// issue n of a branch like `2-column-layout`: the slug is ≤5 words of the issue's title, possibly abridged, so at least
// half its words must start (first 4 letters, or the whole shorter word) like a word of the title.
export function issueFits(branch: string, raw: string): boolean {
	let title: unknown;
	try {
		title = JSON.parse(raw)?.title;
	} catch {}
	if (typeof title !== "string") return false;
	const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w.slice(0, 4));
	const slug = words(branch.replace(/^(?:spec\/)?\d+-/, ""));
	const inTitle = new Set(words(title));
	return slug.length > 0 && slug.filter((w) => inTitle.has(w)).length * 2 >= slug.length;
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// Issues as the spec reviewer reads them, from `forge issue view --json number,title,body,comments` output: title, body,
// then the comments oldest first. Each issue fits `perIssue` characters (body cut to half, then the newest comments
// that fit), all of them `total`; issues past it, and output that is not such JSON, are dropped.
export function issuesText(raw: string[], perIssue = 3000, total = 20000): string {
	const out: string[] = [];
	let size = 0;
	for (const r of raw) {
		let issue: any;
		try {
			issue = JSON.parse(r);
		} catch {
			continue;
		}
		if (typeof issue?.number !== "number") continue;
		const head = cut(`#${issue.number} ${issue.title ?? ""}\n${String(issue.body ?? "").trim()}`, Math.floor(perIssue / 2));
		const label = "\nComments, oldest first:";
		const comments: string[] = [];
		let used = head.length + label.length;
		for (const c of [...(Array.isArray(issue.comments) ? issue.comments : [])].reverse()) {
			const line = `\n${cut(`${c?.author?.login ?? "?"}: ${String(c?.body ?? "").trim()}`, 1000)}`;
			if (used + line.length > perIssue) break;
			comments.unshift(line);
			used += line.length;
		}
		const text = head + (comments.length > 0 ? label + comments.join("") : "");
		if (size + text.length + 2 > total) break;
		out.push(text);
		size += text.length + 2;
	}
	return out.join("\n\n");
}

// The published spec of a `<n>-<slug>` or `spec/<n>-<slug>` branch: issue n of the repo's origin and its sub-issues,
// with their comments. `forge` runs the command in the repo and gives its output, undefined when it fails. Empty on any
// other branch, when issue n's title does not fit the branch's slug (`issueFits`), or when the read fails.
export async function publishedSpec(branch: string, forge: (args: string[]) => Promise<string | undefined>): Promise<string> {
	const n = branchIssue(branch);
	if (n === undefined) return "";
	const view = (i: number) => forge(["issue", "view", String(i), "--json", "number,title,body,comments"]);
	const spec = await view(n);
	if (spec === undefined || !issueFits(branch, spec)) return "";
	const subs = ((await forge(["issue", "view", String(n), "--json", "subIssues", "--jq", ".subIssues.nodes[].number"])) ?? "").split("\n").filter((s) => /^\d+$/.test(s));
	const tickets = await Promise.all(subs.map((s) => view(Number(s))));
	return issuesText([spec, ...tickets.filter((t) => t !== undefined)]);
}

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
