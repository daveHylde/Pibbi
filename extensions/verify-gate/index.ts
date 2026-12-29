import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	type Base,
	carried,
	CHECK_KEY,
	CHECK_ROUNDS,
	CHECK_TAIL,
	CHECK_TIMEOUT_MS,
	type CheckConfig,
	type CheckKind,
	type CheckResult,
	checkConfig,
	conversation,
	describeCheck,
	diffStat,
	type Disk,
	fastForwarded,
	findingsOf,
	followUpLines,
	fullTmp,
	type Gate,
	gateSettings,
	hasVerdict,
	isCode,
	judge,
	mergeAdjusted,
	nextStep,
	overall,
	PROVE_KEY,
	provePrompt,
	publishedSpec,
	REREVIEW_LINES,
	retryable,
	repoReport,
	reviewTimeoutMs,
	type Reviewer,
	reviewersFor,
	touchesWorkflow,
	reviewPrompts,
	snapshot,
	staleAgent,
	strictAnswer,
	strictPath,
	taskStart,
	type Verdict,
} from "./lib.ts";
import { findHeavy } from "../../scripts/lib/find-heavy.ts";
import { execGroup } from "../group-exec.ts";
import { dispatchTier } from "../profiles.ts";
import { cdDirs } from "../shell-cd.ts";
import { recordGuard, USAGE_EVENT } from "../usage-stats.ts";

/** The bus event that says whether a gate round runs: `{ running }`. */
export const VERIFY_GATE_RUNNING = "pibbi:verify-gate";

// Verify/review gate. It runs automatically when the agent calls `task_done` and the task left a diff, with or
// without a todo plan; no diff skips it silently. A task_done round runs a check only: reviewers run when the
// whole ticket or spec is done (`verify_gate` at ship) or on demand (`/verify`), and then on each fix.
// The checks: the full check (`pibbi.verifyGate.check` in `.pi/settings.json`) and, optionally, the targeted check
// (`pibbi.verifyGate.targetedCheck`), both captured from the working tree when the repo's base is taken, and by
// verify_gate as committed at the branch's fork point, so the agent cannot weaken them. Which runs when is `planCheck`'s
// alone. Without a targeted check (or with an invalid one, noted in the report), every round runs the full check first,
// with the changed code files as `"$@"`. With one: verify_gate runs the targeted check, then the reviewers, and the full
// check in the same call only when the round would pass (no finding open, no verdict missing, nothing else unverified,
// the working tree still the snapshot they read, which a rewrite by the targeted check also changes); task_done runs the
// targeted check, or the full one on the default branch or a detached HEAD, where no ship follows; /verify runs the full
// check every time. A branch in the strict group (production, databases, login and access, secrets, deletion of data)
// gets the full check instead of the targeted one in every round, before the reviewers: it is strict once a changed path
// (`strictPath`, plus `pibbi.verifyGate.strictPaths` read at the fork point) is, the paths cannot be read, or a reviewer
// that started does not answer `STRICT: no`; the reason is kept per branch in `pibbi-strict` in the worktree's git dir and named in the
// report. An invalid `strictPaths` gives the full check in every round too. The targeted check's
// `"$@"` are the code files changed since the branch's last recorded full pass (else its fork point), the default
// branch's commits left out; it is not repeated on a state it passed on in this session. A full pass is recorded per branch in
// `pibbi-full-pass` in the worktree's git dir (missing or unreadable: none); where a targeted check is named, task_done
// and verify_gate run no check on exactly that state again. A full check that fails there (not a timeout or a full temp
// directory) drops the record.
// Before it runs a check, targeted or full, verify_gate (never task_done or /verify) asks CI through `forge` (`ciPassed`),
// where `pibbi.verifyGate.ciChecks` names the check runs that together are the full check (and cover the targeted one):
// all of them green on HEAD, with nothing uncommitted and no workflow file changed on the branch, passes that check and
// runs nothing. In place of the full check it counts as a full pass; in place of the targeted one it records none.
// On an open PR verify_gate leaves that last full check to CI (`openPr`, looked up after the reviewers): only with a
// recorded full pass on the branch, not on a strict one (this round's reviewers included), and not while its last full check or proof did not pass (`pibbi-full-owed`).
// With `pibbi.verifyGate.fullCheckInCi` it does so without a full pass or a PR too, unless the branch changes a workflow
// file or the repo has a prove-it-works stage and no full pass yet. A failing
// check, targeted or full, goes straight back to the agent, nothing launched after it, and cannot be dismissed (an unchanged call runs it again, below); only its tail goes in the
// report (CHECK_TAIL characters), the full output to a log file named there, and a passing check posts no output
// at all, so checks do not fill the agent's context. A timed-out one or none
// configured leaves the round not verified (a docs-only diff runs no check and that is no gap; one whose code changes
// are all deletions runs it with no arguments). With an executable `heavy` on PATH the check runs through it, waiting
// in line for one of the machine's slots; the wait has no cap, and the check's cap starts when the slot is granted
// (at once for a command `heavy` runs without a slot because it queues by itself: its own wait counts). A check that
// fails on a full temp directory (`fullTmp`) is not verified either: the report says `NOT VERIFIED: the temp directory is full`, and the round counts neither way. So is a `heavy` that ends
// without starting the check: the report says so and shows its output.
// The check is cancelled by an abort of verify_gate's signal or a session shutdown: not verified the same way; after a
// shutdown the round posts nothing.
// `pibbi.verifyGate.mode` is on (default; `light` reads as on) or off (task_done skips the gate, /verify still runs); verify_gate reads it at the branch's fork point.
// The diff's size picks the reviewers (`reviewersFor`): under 50 changed lines in at most 2 code files, one
// CombinedReviewer; anything larger or touching `.github/workflows/` or `.gitea/workflows/`, StandardsReviewer and SpecReviewer in parallel, their reports posted side by
// side, unmerged. Mode `full` (read as on) and `/verify full` force the two. A branch gets one review round per repo,
// ship included: main fixes or dismisses the findings, and later rounds review only what changed since (below). The task keeps it in
// `reviewed`; the branch keeps it in a `pibbi-reviewed` file in the worktree's git dir (one line per reviewed branch), so a later
// task or session (a ship agent fixing CI review comments) on that branch does the same. Both keep the reviewed
// state (tree snapshot and fork point): a later reviewing round (verify_gate, /verify) whose diff since it changed anything reviewable (tests and docs too) re-reviews that diff alone, and the report says so:
// one CombinedReviewer, or, over `pibbi.verifyGate.rereviewLines` (REREVIEW_LINES) lines of non-test code, reviewers sized
// over it. Without such a change (nothing, or only lockfiles or `.pi` runtime state) it runs the checks only; the default branch merged in or
// rebased onto since is carried over (`carried`), not counted; where that conflicts with the reviewed state the resolution is
// reviewed too, or the whole branch when git cannot carry it over, has pruned the reviewed tree, or the marker line is from
// before it kept the state. A round that cannot read the follow-up is not verified, nor is a
// /verify or task_done round that cannot read the diff itself (verify_gate answers NOT VERIFIED then).
// A verify_gate round whose check did not fail states what the reviewers got beside the whole
// branch (`coverage`; only the branch's count when nothing is new since the review), and is not verified when git cannot count that. A detached HEAD or
// the default branch gets no marker (once per task there); `/verify` ignores the marker but still writes it, unless the
// branch has earlier commits no reviewer read (`coversBranch`). A not verified
// round keeps it spent once its reviewers all gave a `FINDINGS:` verdict, so a repo without a
// check does not get its whole branch reviewed again. A verdict is `NONE` or a number alone with its
// `FINDINGS:` label on the last line holding one (`hasVerdict`). A round with a reviewer that gave none (crashed, timed out, refused, cut off)
// records no review and claims none, and the next verify_gate or /verify launches the reviewers again, unchanged or not. A failing check loops back until it passes
// or CHECK_ROUNDS rounds have failed it in that repo (review-only rounds do not count; each repo counts its own), then goes to the user.
// The legacy `quickTest` and `.pi/verify-gate.json` still serve as the check, with a deprecation note.
// Prove it works: `pibbi.verifyGate.proveItWorks` names a skill (captured with the check). On verify_gate only, once
// the full check passed (never after a targeted check alone), one agent (PROVER) follows that skill against the real
// build, beside the reviewers, or after the full check where that one comes last, and
// ends with its evidence and `VERDICT: PASS` or `VERDICT: FAIL`. Anything but PASS counts as a failing check; a
// timeout is not verified. It runs on every verify_gate round with a full pass. Unset, the stage is skipped silently.
// Every round ends in one verdict (passed, problems found, not verified), posted through `conclude`. Each reviewer
// finding (its `<file>:<line> — <short text>` line, `findingsOf`) also goes to usage stats as a `findings` event per
// repo, which /retro flush reads to propose checks for repeats. /shippediduda calls the blocking `verify_gate` tool before pushing: it
// reviews the whole branch (from its fork point off the default branch, sized over that diff) in the given repo and returns the findings as
// the tool result, so the agent fixes and calls it again inside the same turn. A ship (`shipping`) is part of the task: it
// reviews only if neither /verify nor an earlier ship has spent the branch's review round, and its later rounds review only what changed since. For every git repo touched during the task
// (session cwd, edit/write targets, `cd` targets in bash — so `wt` worktrees count; pi's own package installs under
// `<agent dir>/git` and `<project>/.pi/git` excepted, since `pi update` moves them), diff a
// snapshot of the working tree (the repo's base) against one taken now. The base is taken when the repo is
// first seen, moves to the reviewed state when the repo passes a round (checkpoint), and is carried over the default
// branch's commits fast-forwarded or merged in since, so `git pull` / `git merge origin/main` is not reviewed as the
// task's work. Commits not on the default branch (a ticket landed on its spec branch) stay in the diff.
// That catches uncommitted work and commits made during the task (across prompts), but not changes
// that were already lying around before it. Failures/findings go back to the main agent, which fixes and calls
// task_done again (verify_gate again; after a /verify round with a missing verdict, the user runs /verify again, never
// task_done). A reviewer without a verdict after its one retry, or a check that timed out, makes the round not
// verified: reported to the user, nothing to fix, and the repo stays unchecked so a later /verify reviews it. Findings
// beside a missing verdict go back to be fixed once per ship (`sentBack`); the next reviewing verify_gate round without
// every verdict is not verified, findings in the report (a failed prove-it-works stage goes back first, under its cap). Such a round still logs its findings line, each never-reporting reviewer marked with its timeout report,
// so usage stats keep the run's history. So does an agent type pi-subagents no
// longer knows (Pibbi updated under the session), reported as "restart pi" rather than as findings.
// The spec the SpecReviewer and CombinedReviewer judge against: the user's requests since the repo's base was taken or
// checkpointed (for verify_gate all of the session's, as it reviews the whole branch), plus, on a `<n>-<slug>` or `spec/<n>-<slug>` branch, issue n and its sub-issues with their comments
// (the published spec and tickets and the decisions posted on them), read through `forge` and bounded per issue; without
// `gh` (in a Gitea repo, `tea`), on another branch, when issue n's title does not fit the branch's slug (`issueFits`) or when the read fails, the
// user's requests alone.
// A round whose check failed does not mark its state checked, so the next call runs the check again, unchanged or not (a
// flaky test or a loaded machine fails from outside the branch), as it does in another repo's round. A prove-it-works
// FAIL stays checked, since only verify_gate runs that stage: an unchanged verify_gate runs check and prove-it-works
// again, while an unchanged task_done or /verify ends NOT VERIFIED (below), also after a re-run that never proved. Such a
// re-run is a round like any other: a failure counts toward CHECK_ROUNDS, a pass goes on as any pass does. A check
// without a result (timed out, cancelled, never started, full temp directory) keeps the failure and its count.
// The task (and its snapshots) ends when a round passes or task_done finds nothing new to check. A repo whose last
// reviewing round lacked a verdict (`silentRounds`) keeps its base whichever way the task ends (its check is read again
// then, as for a new base), and a passed check does not mark its state checked, until a round's reviewers all give a
// verdict or a /verify or verify_gate round on it passes.
// Reviewer findings can be dismissed by an unchanged call (unless a reviewer gave no verdict, above); a check or prove-it-works failure cannot — a call
// that gets no new result for one (its changes reverted, the gate switched off, a prove-it-works agent that timed out, an
// unchanged task_done or /verify after a prove-it-works FAIL) ends the task with a warning to the user, not a silent close
// (a check without a result keeps the task open instead). After CHECK_ROUNDS rounds with a
// failing check the gate also ends the task and hands the failures to the user. Either way state is reset, never stuck.
// shortcut: work never verified (no gate run passed) keeps its snapshots, so the next gate run or /verify reviews it too; add a reset command if that bites.
// What `heavy` runs: the signal on fd 3 that the slot is ours, then the check ("$@": its `bash -c` arguments), which
// does not get fd 3.
const HEAVY_START = 'echo >&3; exec bash -c "$@" 3>&-';

// The prove-it-works agent: it must load skills and run the app, so the general agent, told to modify no files.
const PROVER = "general-purpose";

// `code`: any code file changed (deletions too), so the check runs. `tests`: the changed code files that still exist, the
// check's arguments.
// `full`: Standards + Spec forced (`/verify full` or mode full), for a re-review's reviewers too.
// `unread`: git could not read the diff, so the round is not verified and nothing is run or reviewed.
type Change = { unread?: boolean; gap?: string; root: string; base: string; files: string[]; lines: number; code: boolean; tests: string[]; reviewers: Reviewer[]; full: boolean; check: CheckConfig; state: string; baseHead?: string; head?: string; since?: string };
// A spent review round's reviewed state: the tree snapshot reviewed and the branch's fork point then (empty when
// unknown: a marker line written before it kept them). `partial`: the branch had earlier unreviewed commits that review did not see
// (`coversBranch`), so it is spent for the task's /verify but not for the branch: no marker, and verify_gate goes by the marker there is.
// `branch`: where it was reviewed; it says nothing about another branch checked out in the same worktree.
type Reviewed = { tree: string; fork: string; branch?: string; partial?: boolean };

// `exec` runs the check in its own process group, `disk` reads how full a file system is, `heavy` finds the slot
// command the check goes through (tests stub all three).
export default function verifyGate(pi: ExtensionAPI, exec = execGroup, disk: (path: string) => Promise<Disk> = statfs, heavy = () => findHeavy(process.env.PATH)) {
	const rounds = new Map<string, number>(); // repo root -> gate rounds this task
	const failedRounds = new Map<string, number>(); // repo root -> rounds whose check or prove-it-works stage failed there: the CHECK_ROUNDS cap counts these
	let prompt = "";
	let running = false;
	let done = false; // set by task_done when the gate should auto-run, consumed when the agent settles
	const bases = new Map<string, Base>(); // repo root -> working-tree snapshot (and HEAD) when first seen or last passed
	const checked = new Map<string, string>(); // repo root -> snapshot the gate last ran on and is done with (not after a failed check or an unverified round)
	const failing = new Set<string>(); // repo roots whose last check or prove-it-works run did not pass
	const proveFailed = new Map<string, string>(); // repo root -> snapshot prove-it-works last failed on, until it passes there or the task ends
	const silentRounds = new Set<string>(); // repo roots still owed a reviewer's verdict: they keep their base however the task ends
	const targetedPassed = new Map<string, string>(); // repo root -> the snapshot its targeted check last passed on
	const sentBack = new Set<string>(); // repo roots whose ship already sent findings beside a missing verdict back to be fixed
	const reviewed = new Map<string, Reviewed>(); // repo root -> its reviewed state, once its review round this task (ship included) is spent: later rounds review only what changed since
	const shipping = new Map<string, string | undefined>(); // repo roots with a verify_gate ship under way -> the snapshot its last round ran on
	// Aborted when the session shuts down: a check still waiting or running is cancelled, so no job stays in line, and the
	// round touches pi and ctx no more (they are stale by then).
	const closing = new AbortController();
	const CLOSED = "verify-gate: NOT VERIFIED — cancelled: the session shut down before the round ended. Do not push or merge.";
	pi.on("session_shutdown", () => closing.abort());

	// pi.exec has no env option, so env vars go through `env`.
	const git = async (cwd: string, args: string[], env: Record<string, string> = {}, ok = 0) => {
		const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
		const r = await pi.exec("env", [...vars, "git", ...args], { cwd, timeout: 60_000 }).catch(() => undefined);
		return r && r.code <= ok ? r.stdout.trim() : undefined;
	};
	const snap = (root: string) => snapshot((args, env) => git(root, args, env)).catch(() => undefined);
	// What the gate keeps per branch, in the worktree's own git dir so it outlives the task and the session (a ship
	// subagent on the same branch): the review marker (`pibbi-reviewed`) and the last full pass (`pibbi-full-pass`), one
	// line per branch, so switching branches in one checkout keeps each. None for a detached HEAD or the default branch.
	const upstreamOf = async (root: string) => (await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])) ?? "origin/main";
	const forkPoint = async (root: string) => (await git(root, ["merge-base", "HEAD", await upstreamOf(root)])) ?? "";
	const marker = async (root: string, name = "pibbi-reviewed") => {
		const branch = await branchOf(root);
		const upstream = await upstreamOf(root);
		const dir = await git(root, ["rev-parse", "--absolute-git-dir"]);
		return branch && dir && branch !== upstream.replace(/^origin\//, "") ? { branch, file: join(dir, name) } : undefined;
	};
	// Each line: `<branch>\t<reviewed tree>\t<fork point>`; an older line holds the branch alone.
	const markerLines = async (file: string) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
	const branchOf = (root: string) => git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
	// The branch's line in `name`: the tree and the branch's fork point then. `state` undefined drops it.
	const readLine = async (root: string, name?: string): Promise<Reviewed | undefined> => {
		const m = await marker(root, name);
		const line = m && (await markerLines(m.file)).findLast((l) => l.split("\t")[0] === m.branch);
		if (!line) return undefined;
		const [, tree = "", fork = ""] = line.split("\t");
		return { tree, fork };
	};
	const writeLine = async (root: string, state: Reviewed | undefined, name?: string) => {
		const m = await marker(root, name);
		if (!m) return;
		const others = (await markerLines(m.file)).filter((l) => l.split("\t")[0] !== m.branch);
		await writeFile(m.file, [...others, ...(state ? [`${m.branch}\t${state.tree}\t${state.fork}`] : []), ""].join("\n")).catch(() => notify(`verify-gate: could not write ${m.file}`));
	};
	const branchReviewed = (root: string) => readLine(root);
	const markReviewed = (root: string, state: Reviewed) => writeLine(root, state);
	const FULL_PASS = "pibbi-full-pass";
	// Set while the branch's last full check or proof did not pass: an open PR must not leave the next one to CI.
	const FULL_OWED = "pibbi-full-owed";
	// The debt of a proof without a PASS, in the line's fork field: only a PASS pays it, not a full check that passes.
	const PROOF = "proof";
	const proofOwed = async (root: string) => (await readLine(root, FULL_OWED))?.fork === PROOF;
	// The strict mark: a line's one field is why the branch is in the strict group.
	const STRICT = "pibbi-strict";
	const markStrict = (root: string, why: string) => writeLine(root, { tree: why.replace(/[\t\n]/g, " "), fork: "" }, STRICT);
	// Why `c`'s branch is in the strict group, else undefined: kept from an earlier round, or else a strict path changed
	// anywhere on the branch (or that cannot be read). Once it holds, it is kept.
	const strictness = async (c: Change): Promise<string | undefined> => {
		const kept = (await readLine(c.root, STRICT))?.tree;
		if (kept) return kept;
		const fork = await forkPoint(c.root);
		const names = fork ? await git(c.root, ["diff", "--name-only", "-z", "--no-renames", fork, c.state]) : undefined;
		const path = names === undefined ? undefined : strictPath(names.split("\0"), c.check.strictPaths);
		const why = names === undefined ? "the changed paths could not be read" : path && `\`${path}\` is a strict path`;
		if (why) await markStrict(c.root, why);
		return why;
	};
	// Whether nothing reviewable changed between two trees; false when that is unknown (a tree missing, git failing).
	const nothingToReview = async (root: string, from?: string, to?: string) => {
		const numstat = from && to ? await git(root, ["diff", "--numstat", "-z", "--no-renames", from, to]) : undefined;
		return numstat !== undefined && reviewersFor(diffStat(numstat)).length === 0;
	};
	// The follow-up since a spent review round: its diff from the reviewed state (carried over the default branch's
	// changes merged in or rebased onto since) to `c.state`, that diff's non-test code lines, and whether it has anything
	// a reviewer reads (`reviewable`). undefined when the diff cannot be read. `whole`: why there is nothing to compare with (the marker kept no reviewed state, git pruned the
	// reviewed tree, or cannot carry it over: from the tree itself the default branch's changes would count), so it is the
	// whole branch's diff.
	const followUp = async (c: Change, prior: Reviewed) => {
		const pruned = !prior.tree || (await git(c.root, ["cat-file", "-e", prior.tree])) === undefined;
		const fork = await forkPoint(c.root);
		const moves = !!prior.fork && !!fork && fork !== prior.fork;
		const moved = moves && !pruned ? await carried((args, env, ok) => git(c.root, args, env, ok), prior.tree, prior.fork, fork, true) : undefined;
		const whole = !prior.tree ? "the last review kept no reviewed state" : pruned ? "git no longer has the reviewed state" : moves && !moved ? "the default branch brought in since conflicts with the reviewed state" : undefined;
		const base = whole ? fork || c.base : (moved ?? prior.tree);
		const numstat = await git(c.root, ["diff", "--numstat", "-z", "--no-renames", base, c.state]);
		if (numstat === undefined) return undefined;
		const diff = diffStat(numstat);
		return { base, diff, lines: followUpLines(diff), reviewable: reviewersFor(diff).length > 0, whole };
	};
	// Whether the review of `c` left nothing of the branch unreviewed: before `c.base`, no reviewable change since the
	// branch's fork point, or since its last recorded review. /verify sees only the task's own work, so on a branch with earlier
	// unreviewed commits it must not spend the branch's review. True without a fork point (nothing to compare with).
	const coversBranch = async (c: Change) => {
		const fork = await forkPoint(c.root);
		if (!fork) return true;
		// what the default branch gained since the base (a rebase, a branch made off a newer main) is not the branch's work
		const from = c.baseHead && (await git(c.root, ["merge-base", c.baseHead, fork]));
		const base = from && from !== fork ? await carried((args, env) => git(c.root, args, env), c.base, from, fork) : c.base;
		if (await nothingToReview(c.root, fork, base)) return true;
		const last = await branchReviewed(c.root);
		const since = last && base ? await followUp({ ...c, state: base }, last) : undefined;
		return !!since && !since.reviewable;
	};
	// What a verify_gate round's reviewers were given beside the whole branch, both diffed to the same snapshot (`note`),
	// or why it cannot pass (`gap`). `since`: the follow-up to the recorded review, which covers what they did not get.
	const coverage = async (c: Change, given: string, since: Awaited<ReturnType<typeof followUp>>, reviewing: boolean): Promise<{ note?: string; gap?: string }> => {
		const fork = await forkPoint(c.root);
		const stat = async (from: string) => (from ? git(c.root, ["diff", "--shortstat", from, c.state]) : undefined);
		const [got, all, unread] = await Promise.all([stat(given), stat(fork), since && stat(since.base)]);
		if (got === undefined || all === undefined || (since && unread === undefined)) return { gap: "git could not count the diff" };
		// no recorded review: only reviewers who got the whole branch cover it
		if (!since && got !== all) return { gap: "part of the branch has no recorded review" };
		if (reviewing && (!since || since.whole)) return { note: `reviewers got the whole branch: ${all}` };
		if (reviewing) return { note: `reviewers got ${got}; whole branch: ${all}; the rest was reviewed earlier` };
		return { note: since?.diff.length ? `no reviewer read ${unread}; whole branch: ${all}; the rest was reviewed earlier` : `whole branch: ${all}` };
	};
	// `forge`'s output, or undefined when it cannot run, fails or takes too long.
	const forge = async (root: string, args: string[]) => {
		const r = await pi.exec("forge", args, { cwd: root, timeout: 30_000 }).catch(() => undefined);
		return r?.code === 0 && !r.killed ? r.stdout : undefined;
	};
	// The number of the branch's open PR that is not a draft, whose CI runs the full check. undefined in doubt: no
	// answer or an unclear one, no PR, any draft among them, or only another repo's branch of the same name (a fork).
	const openPr = async (root: string): Promise<number | undefined> => {
		const branch = await branchOf(root);
		if (!branch) return undefined;
		const out = await forge(root, ["api", `repos/{owner}/{repo}/pulls?state=open&head={owner}:${encodeURIComponent(branch)}`]);
		try {
			const pulls = JSON.parse(out ?? "").filter((p: any) => p.head.ref === branch && p.head.repo?.full_name === p.base.repo.full_name);
			return pulls.every((p: any) => p.draft === false && typeof p.number === "number") ? pulls[0]?.number : undefined;
		} catch {
			return undefined;
		}
	};
	// No workflow file changed since the fork point: a branch must not weaken its own check. false in doubt.
	const workflowsUntouched = async (c: Change, to: string): Promise<boolean> => {
		const fork = await forkPoint(c.root);
		const numstat = fork ? await git(c.root, ["diff", "--numstat", "-z", "--no-renames", fork, to]) : undefined;
		return numstat !== undefined && !touchesWorkflow(diffStat(numstat));
	};
	// The commit CI passed the full check on (`ciChecks`), when it stands for the tree as it is now: HEAD, with nothing
	// uncommitted and no workflow file changed on the branch, and every run of every name completed with success there.
	// undefined in doubt.
	const ciPassed = async (c: Change): Promise<string | undefined> => {
		const names = c.check.ciChecks;
		if (!names) return undefined;
		const head = await git(c.root, ["rev-parse", "HEAD"]);
		if (!head || (await snap(c.root)) !== c.state || (await git(c.root, ["rev-parse", `${head}^{tree}`])) !== c.state) return undefined;
		if (!(await workflowsUntouched(c, head))) return undefined;
		for (const name of names) {
			const out = await forge(c.root, ["api", `repos/{owner}/{repo}/commits/${head}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100`]);
			try {
				const { total_count, check_runs } = JSON.parse(out ?? "");
				const green = check_runs.every((r: any) => r.name === name && r.status === "completed" && r.conclusion === "success" && r.head_sha === head);
				if (!check_runs.length || !(total_count <= check_runs.length) || !green) return undefined;
			} catch {
				return undefined;
			}
		}
		return head;
	};
	// The spec reviewer's published spec (`publishedSpec`), read through `forge` in the repo.
	const issueSpec = async (root: string): Promise<string> => {
		const branch = await branchOf(root);
		if (branch === undefined) return "";
		return publishedSpec(branch, (args) => forge(root, args));
	};
	// A name that stays the same across worktrees and clones: the origin remote's repo name, else the main worktree's folder.
	const repoName = async (root: string) => {
		const url = await git(root, ["remote", "get-url", "origin"]);
		const common = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
		return basename(url ? url.replace(/\.git$/, "") : common ? dirname(common) : root);
	};
	// A file under the repo's .pi/ as it is now in the working tree or, with `rev`, as committed there.
	const readPi = (root: string, f: string, rev?: string) => (rev ? git(root, ["show", `${rev}:.pi/${f}`]) : readFile(join(root, ".pi", f), "utf8").catch(() => undefined));
	// The repo's check config as it is now in the working tree, taken with each new base; with `rev`, as committed
	// there, and undefined when `rev` configures neither a check nor a prove-it-works skill.
	const readCheck = async (root: string, rev?: string): Promise<CheckConfig | undefined> => {
		const settings = await readPi(root, "settings.json", rev);
		const gateFile = await readPi(root, "verify-gate.json", rev);
		const cfg = checkConfig(settings, gateFile);
		return rev && !cfg.command && !cfg.error && !cfg.prove ? undefined : cfg;
	};

	// A pi package checkout (`<agent dir>/git/...` or a project's `.pi/git/...`): pi installs and updates it, so it is
	// never the task's work. Real paths, since git reports the resolved root and the agent dir may be a symlink (stowed
	// dotfiles); `getAgentDir` resolves the agent dir as pi does (`PI_CODING_AGENT_DIR` with `~` expanded).
	const isPackageInstall = async (root: string) => {
		if (`${root}/`.includes("/.pi/git/")) return true;
		const packages = await realpath(join(getAgentDir(), "git")).catch(() => undefined);
		return packages !== undefined && `${root}/`.startsWith(`${packages}/`);
	};

	// Record the repo containing `dir` (if any) with its working-tree snapshot, once per prompt.
	let notify = (_msg: string) => {};
	async function track(dir: string, ctx: ExtensionContext) {
		const root = await git(dir, ["rev-parse", "--show-toplevel"]);
		if (!root || bases.has(root) || (await isPackageInstall(root))) return;
		const tree = await snap(root);
		if (tree) bases.set(root, { tree, head: await git(root, ["rev-parse", "HEAD"]), since: taskStart(ctx.sessionManager.getBranch()), check: await readCheck(root) });
		else notify(`verify-gate: could not snapshot ${root}; changes there will not be checked`);
	}

	// `full` (`/verify full`) forces Standards + Spec; `manual` (/verify) ignores `off`. `off` lists repos skipped as off.
	async function changes(manual: boolean, only?: string, full = false, off: string[] = []): Promise<Change[]> {
		const out: Change[] = [];
		for (const [root, stored] of bases) {
			if (only && root !== only) continue;
			// verify_gate (`only`; its base is the fork point) reads the mode there, so a branch cannot switch off its own review.
			const mode = gateSettings(await readPi(root, "settings.json", only ? stored.head : undefined)).mode;
			if (mode === "off" && !manual) {
				off.push(root);
				continue;
			}
			const g = (args: string[], env?: Record<string, string>) => git(root, args, env);
			const upstream = await upstreamOf(root);
			const b = await fastForwarded(g, stored, upstream);
			bases.set(root, b);
			const state = await snap(root);
			if (!state) {
				const tempFull = await fullTemp("");
				const gap = `git could not snapshot the working tree${tempFull ? `: the temp directory is full (${tempFull})` : ""}`;
				notify(`verify-gate: ${gap} (${root})`);
				out.push({ unread: true, gap, root, base: b.tree, files: [], lines: 0, code: false, tests: [], reviewers: [], full: full || mode === "full", check: b.check ?? {}, state: b.tree, baseHead: b.head, head: await git(root, ["rev-parse", "HEAD"]), since: b.since });
				continue;
			}
			if (state === b.tree || checked.get(root) === state) continue;
			const base = await mergeAdjusted(g, b.tree, b.head, upstream);
			const numstat = await git(root, ["diff", "--numstat", "-z", "--no-renames", base, state]);
			const diff = diffStat(numstat ?? "");
			const changed = diff.map((d) => d.file);
			const reviewers = reviewersFor(diff, full || mode === "full");
			const code = changed.filter(isCode);
			const kept = ((await git(root, ["diff", "--name-only", "-z", "--diff-filter=d", base, state])) ?? "").split("\0").filter(Boolean);
			const tests = kept.filter(isCode);
			// verify_gate (`only`) says so itself, on the empty result.
			const unread = numstat === undefined && !only;
			if (reviewers.length > 0 || unread) out.push({ unread, root, base, files: changed, lines: diff.reduce((n, d) => n + d.lines, 0), code: code.length > 0, tests, reviewers, full: full || mode === "full", check: b.check ?? {}, state, baseHead: b.head, head: await git(root, ["rev-parse", "HEAD"]), since: b.since });
		}
		return out;
	}

	// Spawn one subagent through pi-subagents' cross-extension RPC and await its final text.
	function runAgent(type: string, task: string, cwd: string, timeoutMs: number, on?: ReturnType<typeof dispatchTier>): Promise<string> {
		return new Promise((resolveText) => {
			let id: string | undefined;
			const early = new Map<string, any>();
			const offs: Array<() => void> = [];
			let finished = false;
			const done = (text: string) => {
				if (finished) return;
				finished = true;
				clearTimeout(timer);
				for (const off of offs) off();
				resolveText(text);
			};
			const timer = setTimeout(() => {
				// Report the timeout before stopping: the stop's own failed event would otherwise win as "no output".
				done(`(${type} timed out after ${timeoutMs / 60_000} minutes)`);
				if (id !== undefined) pi.events.emit("subagents:rpc:stop", { requestId: randomUUID(), agentId: id });
			}, timeoutMs);
			const settle = (d: any) => {
				// Claim the result so pi-subagents does not also notify the main agent.
				pi.events.emit("subagents:rpc:consume", { requestId: randomUUID(), agentId: d.id });
				done(d.result || `(${type} ${d.status ?? "failed"}: ${d.error ?? "no output"})`);
			};
			const onEnd = (d: any) => {
				if (id === undefined) early.set(d.id, d); // finished before the spawn reply arrived
				else if (d.id === id) settle(d);
			};
			offs.push(pi.events.on("subagents:completed", onEnd), pi.events.on("subagents:failed", onEnd));
			const requestId = randomUUID();
			offs.push(
				pi.events.on(`subagents:rpc:spawn:reply:${requestId}`, (r: any) => {
					if (!r.success) return done(`(${type} could not start: ${r.error})`);
					id = r.data.id;
					if (early.has(id!)) settle({ ...early.get(id!), id });
				}),
			);
			pi.events.emit("subagents:rpc:spawn", {
				requestId,
				type,
				prompt: task,
				options: { description: `verify-gate ${type}`, cwd, maxTurns: 40, ...on },
			});
		});
	}

	// `<dir>: <use>` of the full temp directory a failed check is put down to (`fullTmp`): the check's own, or /tmp,
	// which a check may name itself. A check whose `output` says so is put down to its own.
	async function fullTemp(out: string): Promise<string | undefined> {
		let said: string | undefined;
		for (const dir of new Set([tmpdir(), "/tmp"])) {
			const use = await disk(dir).catch(() => undefined);
			const full = fullTmp(use, "");
			if (full) return `${dir}: ${full}`;
			const told = dir === tmpdir() && fullTmp(use, out);
			if (told) said = `${dir}: ${told}`;
		}
		return said;
	}

	// The code files that changed since `prior`, the default branch's commits since left out; from the branch's fork
	// point without a usable `prior` (`followUp`). `files`: those still there; `deleted`: whether any is gone.
	// undefined when git cannot tell.
	async function changedSince(c: Change, prior: Reviewed): Promise<{ files: string[]; deleted: boolean } | undefined> {
		const since = await followUp(c, prior);
		if (!since) return undefined;
		const code = async (filter: string) =>
			(await git(c.root, ["diff", "--name-only", "-z", "--no-renames", `--diff-filter=${filter}`, since.base, c.state]))?.split("\0").filter(isCode);
		const [files, gone] = [await code("d"), await code("D")];
		return files && gone && { files, deleted: gone.length > 0 };
	}

	// The one place a round picks its checks: the plan's check runs before the reviewers, on `files` (`recorded`: it
	// already passed on this state and is not run again); `thenFull`: the full check follows in the same call once no
	// finding is open. A repo that names no targeted check runs its full check first, in every round (a plan without
	// a `kind`).
	// `strict`: why the branch is in the strict group.
	type Plan = { kind?: CheckKind; why?: string; files: string[]; recorded?: boolean; thenFull?: boolean; strict?: string };
	async function planCheck(c: Change, round: "task_done" | "/verify" | "verify_gate"): Promise<Plan> {
		const { targeted, command, error } = c.check;
		if (!targeted || command === undefined || error) return { files: c.tests };
		const strict = await strictness(c);
		const full = (why: string): Plan => ({ kind: "full", why, files: c.tests, strict });
		if (round === "/verify") return full("/verify");
		if (round === "task_done" && !(await marker(c.root))) return full("no ship follows on the default branch or a detached HEAD");
		const passed = await readLine(c.root, FULL_PASS);
		if (passed?.tree === c.state) return { kind: "full", why: "already passed on this exact state", files: [], recorded: true, strict };
		// the strict group gets the full check in every round, before the review
		if (strict) return full("strict branch");
		if (c.check.strictInvalid) return full("invalid strictPaths");
		const thenFull = round === "verify_gate";
		// a dismissal, or a failed full check run again: the targeted check has nothing new to read
		if (targetedPassed.get(c.root) === c.state) return { kind: "targeted", why: "passed on this state in an earlier round", files: [], recorded: true, thenFull };
		const since = await changedSince(c, passed ?? { tree: "", fork: "" });
		// not after a merge or rebase: the default branch's own changes are left out of `since`, and no check ran on the two together
		const merged = (await forkPoint(c.root)) !== passed?.fork;
		if (since && !merged && !since.files.length && !since.deleted) return { kind: "targeted", why: "only docs changed since the last full pass", files: [], recorded: true, thenFull };
		return since ? { kind: "targeted", files: since.files, thenFull } : full("git could not read what changed since the last full pass");
	}

	// One of the repo's checks, with the changed code files that still exist as its arguments (`"$@"`; none when the code
	// changes are all deletions). No code changed (docs only): undefined, nothing runs.
	// None configured: "unconfigured". A broken legacy config fails closed as a failed check.
	// `signal` cancels it, waiting in line or running. `ci` (verify_gate): a check of either kind is not run when CI passed
	// the full one on HEAD (the targeted check is part of what CI runs). Only the full check records a full pass from it.
	async function runCheck(c: Change, plan: Plan, signal: AbortSignal, ci: boolean): Promise<CheckResult> {
		if (!c.code) return undefined;
		const { error } = c.check;
		const { kind, why } = plan;
		const command = kind === "targeted" ? c.check.targeted : c.check.command;
		if (error) return { command: command ?? "check", ok: false, code: 1, output: error };
		if (command === undefined) return "unconfigured";
		if (plan.recorded) return { command, ok: true, code: 0, output: "", kind, why };
		const cap = c.check.timeoutMs ?? CHECK_TIMEOUT_MS;
		// what a full pass or failure speaks for: the tree now, which a targeted check may have rewritten since `c.state`
		const tree = kind === "targeted" ? undefined : ((await snap(c.root)) ?? c.state);
		// a tree that changed since it passed (waiting for its slot, running, or during the CI lookup) is not the one it passed on
		const recordPass = async (passed: string) => {
			if ((await snap(c.root)) !== passed) return true;
			await writeLine(c.root, { tree: passed, fork: await forkPoint(c.root) }, FULL_PASS);
			if (!(await proofOwed(c.root))) await writeLine(c.root, undefined, FULL_OWED);
			return false;
		};
		const sha = ci ? await ciPassed(c) : undefined;
		if (sha && !signal.aborted) {
			const on = `this commit, ${sha.slice(0, 7)}`;
			if (tree) return { command, ok: true, code: 0, output: "", moved: await recordPass(c.state), kind, why: `CI passed it on ${on}` };
			targetedPassed.set(c.root, c.state);
			return { command, ok: true, code: 0, output: "", kind, why: `CI passed the full check on ${on}` };
		}
		const args = [command, "check", ...plan.files];
		const slots = heavy();
		// Capped as a bash command is. A `heavy` job has a scope and caps of its own: in the command's is only its wait in line.
		const r = slots
			? await exec(slots, ["bash", "-c", HEAVY_START, "bash", ...args], { cwd: c.root, timeout: cap, startSignal: true, signal, capped: true })
			: await exec("bash", ["-c", ...args], { cwd: c.root, timeout: cap, signal, capped: true });
		if (r.aborted) return { command, ok: false, code: r.code, output: "", cancelled: true };
		const out = `${r.stdout}\n${r.stderr}`.trim();
		// Stopped: at the command's cap or for filling /tmp, or at the `heavy` job's cap, which heavy says on stderr.
		const byHeavy = r.code === 137 ? /^heavy: stopped: (.*)$/m.exec(r.stderr)?.[1] : undefined;
		const stopped = r.stopped ?? (byHeavy && `Stopped: ${byHeavy}`);
		// `heavy` gave up before running it: not the check's failure.
		const unstarted = !stopped && r.started === false;
		const ok = !r.killed && !stopped && !unstarted && r.code === 0;
		// Read right after the check, before the gate writes anything there itself.
		const tmpFull = ok || unstarted || stopped ? undefined : await fullTemp(out);
		// Failing output past the tail goes to a log file the report names; a passing check's output is never shown.
		let tail = out;
		if (!ok && out.length > CHECK_TAIL) {
			const log = join(tmpdir(), "pibbi-verify-gate", `${basename(c.root)}-${Date.now()}.log`);
			const saved = await mkdir(dirname(log), { recursive: true })
				.then(() => writeFile(log, out))
				.then(() => true, () => false);
			tail = `…${out.slice(-CHECK_TAIL)}${saved ? `\n(full output: ${log})` : ""}`;
		}
		const output = (r.killed ? `(killed after ${cap / 60_000} minutes)\n` : "") + (stopped ? `(${stopped})\n` : "") + tail;
		let moved = false;
		if (!tree) {
			if (ok) targetedPassed.set(c.root, c.state);
		} else if (ok) moved = await recordPass(tree);
		// a timeout, a stop at a cap, a full temp directory or a check `heavy` never started disproves nothing
		else if (!r.killed && !stopped && !tmpFull && !unstarted) {
			if (!(await proofOwed(c.root))) await writeLine(c.root, { tree, fork: "" }, FULL_OWED);
			if ((await readLine(c.root, FULL_PASS))?.tree === tree) await writeLine(c.root, undefined, FULL_PASS);
		}
		return { command, ok, code: r.code, output, killed: r.killed, stopped, tmpFull, unstarted, moved, kind, why };
	}

	// Collapsed: the short summary (or the content itself when it is already short). Expanded: everything the agent got.
	pi.registerMessageRenderer("verify-gate", (message, { expanded }, theme) => {
		const summary = (message.details as { summary?: string } | undefined)?.summary;
		const full = typeof message.content === "string" ? message.content : "";
		const text = expanded || !summary ? full : `${summary}\n${theme.fg("dim", "(expand for the full reports)")}`;
		const box = new Box(1, 1, (t) => theme.bg("customMessageBg", t));
		box.addChild(new Text(text, 0, 0));
		return box;
	});

	pi.registerTool({
		name: "task_done",
		label: "Task done",
		description:
			"Declare the current coding task completely finished: call it once, at the end of the turn, when every requested change is made and nothing is left to ask the user; never for read-only answers, partial progress, or when stopping to ask. If the task left a diff, the verify gate runs the repo's targeted check on it once this turn ends (the full check where the repo names no targeted one, the change is in the strict group, or on the default branch or a detached HEAD; no diff: skipped); after fixing a failing check, call it again. Reviewers run only once the whole ticket or spec is done (verify_gate at ship, or /verify). Repos can turn the gate off.",
		promptSnippet: "Declare a coding task finished (the verify gate then runs the repo's checks on any diff it left)",
		parameters: Type.Object({}),
		async execute() {
			done = true;
			return { content: [{ type: "text", text: "Noted. The verify gate checks any diff when this turn ends." }], details: undefined };
		},
	});

	pi.registerCommand("verify", {
		description: "Run the verify gate (the repo's full check, then reviewers sized by the diff; `full`: StandardsReviewer and SpecReviewer) on the changes not yet verified, even with the gate off",
		handler: async (args, ctx) => {
			await ctx.waitForIdle();
			if (running) return ctx.ui.notify("verify-gate: already running", "warning");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
			await gate(ctx, true, undefined, args.trim() === "full");
		},
	});

	pi.on("before_agent_start", async (event: any, ctx) => {
		if (event.messageType === "custom") return; // our own feedback turn
		done = false;
		prompt = String(event.prompt ?? "").slice(0, 4000);
		if (ctx.hasUI) {
			notify = (msg) => ctx.ui.notify(msg, "warning");
			await track(ctx.cwd, ctx);
		}
	});

	pi.on("tool_call", async (event: any, ctx) => {
		if (!ctx.hasUI) return;
		const input = event.input ?? {};
		const dirs: string[] = [];
		if ((event.toolName === "edit" || event.toolName === "write") && typeof input.path === "string") {
			dirs.push(dirname(resolve(ctx.cwd, input.path)));
		} else if (event.toolName === "bash" && typeof input.command === "string") {
			dirs.push(...cdDirs(input.command, ctx.cwd));
		}
		for (const d of dirs) await track(d, ctx);
	});

	pi.on("agent_settled", async (event: any, ctx) => {
		if (event.aborted || running || !ctx.hasUI || !ctx.isIdle() || ctx.hasPendingMessages() || !done) return;
		done = false;
		await gate(ctx, false);
	});

	pi.registerTool({
		name: "verify_gate",
		label: "Verify gate",
		description:
			"Run the verify gate on everything the current branch of a repo changed since it forked from the default branch, and wait for the result: the repo's targeted check, reviewers sized by the diff, then, with no finding open, its full check (neither check is run when CI already passed the full one on HEAD, where pibbi.verifyGate.ciChecks names its checks; the full one is left to CI when the branch has passed it before and has an open PR that is not a draft, or from the first push on where pibbi.verifyGate.fullCheckInCi is set; a repo with no targeted check, or a branch in the strict group: the full check, then the reviewers), and its prove-it-works skill if configured. Used by /shippediduda before pushing.",
		promptSnippet: "Run the verify gate on a branch and wait for the result (/shippediduda calls it before pushing)",
		parameters: Type.Object({ path: Type.String({ description: "Any path inside the repo/worktree being shipped" }) }),
		// pi then runs the whole batch in order: the gate sees edits and commits sent before it, and later ones wait for it.
		executionMode: "sequential",
		async execute(_id, params, signal, _onUpdate, ctx) {
			const text = (s: string) => ({ content: [{ type: "text" as const, text: s }], details: undefined });
			if (running) return text("verify-gate: already running; wait for it and call verify_gate again.");
			notify = (msg) => ctx.ui.notify(msg, "warning");
			const root = await git(resolve(ctx.cwd, params.path), ["rev-parse", "--show-toplevel"]);
			if (!root) return text(`verify-gate: ${params.path} is not inside a git repo.`);
			// A ship under way that ran a round and finds nothing new (findings dismissed unchanged) reuses that round's checks.
			const since = shipping.has(root) ? rounds.get(root) : undefined;
			// Every round covers the whole branch from its fork point as it is now (a rebase or a merge of the default branch
			// moves it).
			const upstream = await upstreamOf(root);
			const fork = await git(root, ["merge-base", "HEAD", upstream]);
			const tree = fork && (await git(root, ["rev-parse", `${fork}^{tree}`]));
			if (!tree) return text(`verify-gate: could not find where ${root} forked from ${upstream}.`);
			const shipped = shipping.has(root) ? bases.get(root) : undefined;
			if (shipped) bases.set(root, { tree, head: fork, check: shipped.check });
			else {
				// A new ship. It is part of the task, so a review round /verify already spent stays spent and its round counters
				// carry on; later rounds of the ship review only what changed since.
				// The check as committed at the fork point, so the branch cannot weaken it; a fork point without one falls
				// back to the config captured at task start, else the working tree, keeping the fork point's skill if it has one.
				const atFork = await readCheck(root, fork);
				const fallback = atFork?.command || atFork?.error ? undefined : (bases.get(root)?.check ?? (await readCheck(root)));
				const check = fallback ? { ...fallback, ...(atFork?.prove ? { prove: atFork.prove } : {}) } : atFork;
				bases.set(root, { tree, head: fork, check });
				checked.delete(root);
				shipping.set(root, undefined);
			}
			// Only the ship's own rounds count as done: a task_done round in between ran no reviewer. A failed repo is never done
			// here: only this call runs prove-it-works again.
			const last = shipping.get(root);
			if (checked.get(root) !== last || failing.has(root)) checked.delete(root);
			// Not so after a round with a failed check or prove-it-works stage, without a reviewer's verdict or not verified: its state is to be run again.
			const settled = checked.has(root);
			const result = await gate(ctx, false, root, false, signal);
			if (result !== undefined) return text(result);
			// Nothing ran: a pass only when nothing changed since the ship's last round, or the branch really is empty
			// against its fork point.
			const state = await snap(root);
			if (since && settled && state && state === last) return text(`verify-gate: no new changes since round ${since}; checks reused — passed.`);
			if (state === tree) return text("verify-gate: no changes on this branch to verify — passed.");
			if (gateSettings(await readPi(root, "settings.json", fork)).mode === "off") return text("verify-gate: the gate is off in this repo (pibbi.verifyGate.mode); nothing was checked or reviewed.");
			if (await nothingToReview(root, tree, state)) return text("verify-gate: this branch changes only lockfiles or .pi runtime state, which the gate does not check or review — passed.");
			return text("verify-gate: NOT VERIFIED — this branch has changes, but the gate could not read its diff. Do not push or merge; stop and report this to the user.");
		},
	});

	// One gate round over every tracked repo with unchecked changes. `manual` (/verify) only changes the empty case.
	// With `only` (verify_gate), it checks just that repo and returns the result instead of posting it as a message.
	// `full` forces Standards + Spec. `signal` (verify_gate's) cancels the check, as a session shutdown does.
	async function gate(ctx: ExtensionContext, manual: boolean, only?: string, full = false, signal?: AbortSignal): Promise<string | undefined> {
		const cancel = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
		running = true;
		pi.events.emit(VERIFY_GATE_RUNNING, { running: true });
		let result: string | undefined;
		const post = (content: string, details?: { summary: string }, trigger = false) => {
			if (only) result = content;
			else pi.sendMessage({ customType: "verify-gate", content, display: true, details }, trigger ? { triggerTurn: true, deliverAs: "followUp" } : undefined);
		};
		// A round started by task_done (not /verify, not verify_gate) also reports the task_done outcome to usage stats.
		const usage = (kind: string, name: string) => pi.events.emit(USAGE_EVENT, { kind, name });
		const fromTask = !manual && !only;
		// The one place a gate verdict leaves the gate.
		const conclude = (verdict: Verdict, content: string, details?: { summary: string }, trigger = false) => {
			usage("verdict", verdict);
			if (fromTask) usage("task_done", verdict);
			// a posted report that is not a pass tells the model to fix or stop; verify_gate's is its own result
			if (!only && verdict !== "passed") recordGuard(pi, "verify-gate");
			post(content, details, trigger);
		};
		// verify_gate (`only`) settles just its repo; other repos' pending reviews and failures stay.
		const endTask = async () => {
			// A repo still owed a verdict keeps its base, for a later /verify, but reads its check again as a new base would:
			// one outdated by the work (a script renamed) would fail every later round and launch no reviewer.
			for (const root of only ? [only] : [...bases.keys()]) {
				const base = bases.get(root);
				if (base && silentRounds.has(root)) bases.set(root, { ...base, check: await readCheck(root) });
				else bases.delete(root);
			}
			for (const s of [checked, failing, proveFailed, reviewed, shipping, sentBack, rounds, failedRounds]) only ? s.delete(only) : s.clear();
		};
		const failingHere = () => (only ? [...failing].filter((r) => r === only) : [...failing]);
		// A failure no later run passed and this call got no new result for. No turn is triggered, so the agent cannot talk
		// its way past it.
		const stillFailing = async () => {
			const repos = failingHere().join(", ");
			await endTask();
			conclude(
				"problems found",
				only
					? `verify-gate: NOT VERIFIED — the checks failed in ${repos} (the repo's check command or the prove-it-works skill) and have not passed since; this call got no new result for that failure, so that is the last run's. Do not push or merge; stop and report this to the user as a blocker.`
					: `verify-gate: task closed NOT VERIFIED — the checks failed in ${repos} (the repo's check command or the prove-it-works skill) and have not passed since; this call got no new result for that failure, so that is the last run's. The agent closed it without fixing that; check it yourself.`,
			);
		};
		try {
			const off: string[] = [];
			const todo = await changes(manual, only, full, off);
			if (todo.length === 0) {
				if (manual) ctx.ui.notify("verify-gate: no unverified changes", "info");
				if (failingHere().length > 0) await stillFailing();
				else {
					if (fromTask) usage("task_done", off.length > 0 ? "gate off" : "no diff");
					// A repo with the gate off keeps its base, so a later `/verify` reviews the task's work.
					if (off.length === 0) await endTask();
				}
				return result;
			}
			for (const c of todo) rounds.set(c.root, (rounds.get(c.root) ?? 0) + 1);
			const round = Math.max(...todo.map((c) => rounds.get(c.root) ?? 0));
			ctx.ui.setStatus("verify-gate", `verify-gate: round ${round} on ${todo.length} repo(s)…`);

			const branch = ctx.sessionManager.getBranch();
			const settled = await Promise.all(
				todo.map(async (c) => {
					if (c.unread) {
						const gap = c.gap ?? "git could not read the diff";
						return { root: c.root, verdict: "not verified" as const, checkFailed: false, reviewedNow: false, silent: false, partial: false, gap, unconfigured: false, stale: false, stalled: false, noVerdict: false, noStart: [], proveMissing: false, line: `${c.root}: ${gap}`, text: `### ${c.root}\n${gap}` };
					}
					checked.set(c.root, c.state);
					if (only) shipping.set(c.root, c.state);
					// The first check runs before any reviewer; one that did not pass launches none. A spent review round, or a
					// task_done round (review waits for the finished ticket or spec): checks only. A spent round with a follow-up
					// since the review re-reviews that follow-up alone: one reviewer up to the threshold of non-test code, over it as many as its size asks for.
					const plan = await planCheck(c, fromTask ? "task_done" : manual ? "/verify" : "verify_gate");
					let check = await runCheck(c, plan, cancel, !!only);
					if (closing.signal.aborted) return undefined;
					let ran = typeof check === "object" ? check : undefined;
					const here = await branchOf(c.root);
					const spentRound = reviewed.get(c.root);
					const inTask = spentRound?.branch === here ? spentRound : undefined;
					const prior = inTask && !(only && inTask.partial) ? inTask : !manual && !fromTask ? await branchReviewed(c.root) : undefined;
					const limit = c.check.rereviewLines ?? REREVIEW_LINES;
					const failed = !!ran && !ran.ok;
					const sized = prior && !fromTask && !failed ? await followUp(c, prior) : undefined;
					const unreadable = prior && !fromTask && !failed && !sized ? "git could not read the diff since the last review" : undefined;
					// with no state to compare with (`whole`), this is the whole branch's diff
					const rereview = !!sized?.reviewable;
					const spent = !!prior && !rereview;
					const why =
						!sized || !rereview
							? undefined
							: sized.whole
								? `re-reviewed the whole branch (${sized.whole})`
								: sized.lines === 0
									? "re-reviewed (only tests or docs changed since the last review)"
									: `re-reviewed (${sized.lines} lines changed since the last review${sized.lines > limit ? `, over ${limit}` : ""})`;
					const sizeUp = !!sized && (!!sized.whole || sized.lines > limit || c.full || touchesWorkflow(sized.diff));
					const scope = sized && rereview ? { ...c, base: sized.base, files: sized.diff.map((d) => d.file), lines: sized.diff.reduce((n, d) => n + d.lines, 0), reviewers: sizeUp ? reviewersFor(sized.diff, c.full) : ["CombinedReviewer" as const], rereview: !sized.whole } : c;
					const reviewers = failed || spent || fromTask ? [] : scope.reviewers;
					// verify_gate only, every round whose full check passed: like the check, it re-proves the current state. After a
					// targeted check it waits for the full one.
					const skill = only ? c.check.prove : undefined;
					const prove = () => runAgent(PROVER, provePrompt(skill!, c), c.root, c.check.timeoutMs ?? CHECK_TIMEOUT_MS);
					const issues = reviewers.length > 0 ? await issueSpec(c.root) : "";
					const prompts = reviewPrompts(scope, prompt, conversation(branch, 6000, c.since), describeCheck(check).note, issues);
					// Why a reviewer never started on its tier: it was asked nothing.
					const noStart = new Map<Reviewer, string>();
					// One retry with a fresh budget: a reviewer without a verdict (timed out and throttled ones too) gets a second
					// chance (an unknown agent type is gone for good, and a start refused on the strong tier is not asked again);
					// the retry's report is the one judged.
					const refused = (r: Reviewer, text: string) => text.startsWith(`(${r} could not start: `);
					const runReviewer = async (r: Reviewer) => {
						let strong: ReturnType<typeof dispatchTier>;
						try {
							strong = dispatchTier(pi.getSettings() as unknown as Record<string, unknown>, ctx.modelRegistry, "strong", r);
						} catch (error) {
							noStart.set(r, (error as Error).message);
							return `(${(error as Error).message})`;
						}
						const run = () => runAgent(r, prompts[r], c.root, reviewTimeoutMs(scope.lines), strong);
						const text = await run();
						if (strong && !staleAgent(text) && refused(r, text)) {
							noStart.set(r, text.slice(1, -1));
							return text;
						}
						return !hasVerdict(text) && !staleAgent(text) ? run() : text;
					};
					const reviewing = Promise.all(reviewers.map(runReviewer));
					const proving = skill && ran?.ok && ran.kind !== "targeted" ? prove() : undefined;
					let [texts, proveReport] = await Promise.all([reviewing, proving]);
					const reports = Object.fromEntries(reviewers.map((r, i) => [r, texts[i]])) as Partial<Record<Reviewer, string>>;
					let j = judge(reports, check, proveReport);
					// A reviewer that does not say the change is not strict makes the branch strict. Without a targeted check the
					// mark is only kept, for when one is named: every round runs the full check anyway, so the report omits it.
					let strict = plan.strict;
					const asked = reviewers.filter((r) => !noStart.has(r) && !refused(r, reports[r]!));
					const says = strict ? undefined : (asked.find((r) => strictAnswer(reports[r]!) === "YES") ?? asked.find((r) => strictAnswer(reports[r]!) !== "NO"));
					if (says) {
						const why = strictAnswer(reports[says]!) === "YES" ? `${says} says the change is strict` : `${says} gave no clear \`STRICT:\` line`;
						if (plan.kind) strict = why;
						await markStrict(c.root, why);
					}
					// A reviewer without a verdict reviewed nothing: the round records no review and claims none.
					const silent = reviewers.some((r) => !hasVerdict(reports[r] ?? ""));
					// Coverage is verify_gate's only; a failed check launched no reviewer and already fails the round.
					const covered: { note?: string; gap?: string } = unreadable ? { gap: unreadable } : only && !failed ? await coverage(c, scope.base, sized, reviewers.length > 0) : {};
					if (silent) delete covered.note;
					// The full check comes last: only on a round that would pass, so no finding is open and no verdict is missing.
					let targeted: Gate | undefined;
					let held: string | undefined;
					if (ran?.kind === "targeted") {
						if (plan.thenFull && ran.ok && j.verdict === "passed" && !covered.gap && (await snap(c.root)) !== c.state) {
							// a rewrite by the targeted check too: the reviewers read `c.state`
							covered.gap = "the working tree changed after the snapshot the reviewers read";
							j.verdict = "not verified";
						}
						if (!plan.thenFull) held = "task_done; it runs at ship";
						else if (!ran.ok) held = "the targeted check comes first";
						else if (reviewers.some((r) => j.status[r] === "issues")) held = "it runs once no finding is open";
						else if (j.verdict !== "passed" || covered.gap) held = "this round is not verified";
						else {
							// Looked up now, after the reviewers: the PR may have changed during the round. A rewrite by the
							// targeted check is a state no reviewer read, so it is not left to CI.
							const may = !strict && !(await readLine(c.root, FULL_OWED)) && (await snap(c.root)) === c.state;
							const passed = may && !!(await readLine(c.root, FULL_PASS));
							const pr = passed ? await openPr(c.root) : undefined;
							if (pr !== undefined) held = `left to CI on the open PR #${pr}`;
							// CI does not prove it works, so a repo with that stage needs a full pass first. Without a branch marker
							// (detached HEAD, default branch) no failed full check or strict answer is kept, so it runs here.
							else if (may && c.check.fullInCi && (await marker(c.root)) && (!skill || passed) && (await workflowsUntouched(c, c.state))) held = "left to CI (fullCheckInCi)";
						}
						if (held === undefined) {
							targeted = ran;
							check = await runCheck(c, { kind: "full", why: "no finding is open", files: c.tests }, cancel, !!only);
							if (closing.signal.aborted) return undefined;
							ran = typeof check === "object" ? check : undefined;
							if (skill && ran?.ok) proveReport = await prove();
							j = judge(reports, check, proveReport);
						}
					}
					if (plan.kind && ran?.moved) covered.gap ??= "the working tree changed during the full check";
					if (covered.gap && j.verdict === "passed") j.verdict = "not verified";
					// CI does not prove it works: without a PASS the next fix gets the full check and the proof again.
					if (j.prove) await writeLine(c.root, j.prove === "PASS" ? undefined : { tree: c.state, fork: PROOF }, FULL_OWED);
					// Findings beside a missing verdict go back once per ship; after that the round is not verified. A failed
					// prove-it-works stage goes back first, under its own cap.
					if (only && silent && reviewers.some((r) => j.status[r] === "issues")) {
						if (sentBack.has(c.root) && j.checksOk !== false) j.verdict = "not verified";
						sentBack.add(c.root);
					}
					// Every reviewer finding goes to usage stats, so /retro flush can spot repeats and propose a check for them. A
					// reviewer that never reported marks the line with its timeout report instead, so the round keeps its history;
					// a refused spawn (a package update) marks nothing — it is not the repo's review history. A report cut off before its
					// verdict still logs the findings it lists.
					const found = reviewers.flatMap((r) => {
						const report = reports[r] ?? "";
						if (j.status[r] === "clean" || staleAgent(report)) return [];
						if (retryable(report, "FINDINGS")) return [{ reviewer: r, text: report }];
						return findingsOf(report).map((text) => ({ reviewer: r, text }));
					});
					if (found.length > 0) pi.events.emit(USAGE_EVENT, { kind: "findings", name: await repoName(c.root), findings: found });
					// The review round is spent once its reviewers all gave a verdict (none crashed, timed out or was refused): for the task, and
					// through the marker for the branch, unless it left earlier commits unreviewed (`partial`, see `coversBranch`).
					if (reviewers.length > 0 && !silent && reviewers.every((r) => j.status[r] !== "not verified")) {
						const partial = sized?.whole ? false : prior ? !!prior.partial : !(await coversBranch(c));
						const state = { tree: c.state, fork: await forkPoint(c.root), branch: here, partial };
						reviewed.set(c.root, state);
						if (!partial) await markReviewed(c.root, state);
					}
					if (silent) silentRounds.add(c.root);
					// cleared by every verdict given, or a passed /verify or verify_gate round; a task_done round read nothing
					else if (reviewers.length > 0 || (!fromTask && j.verdict === "passed")) silentRounds.delete(c.root);
					// Checkpoint: the next round reviews only what changes after this passed state, against later requests. Not
					// while a reviewer's verdict is still owed (a passed task_done round read nothing).
					if (j.verdict === "passed" && !silentRounds.has(c.root)) bases.set(c.root, { tree: c.state, head: c.head, since: branch.at(-1)?.id, check: c.check });
					// Not verified: a later /verify checks the same state again. A review round its reviewers did complete stays
					// spent, so without a check the later rounds review only what changed since. Without every verdict, too, an
					// unchanged state is not done: the next call launches the reviewers again.
					// Nor is a state owed a verdict, or one whose check, targeted or full, failed: the next call runs it again. A
					// prove-it-works FAIL stays: only verify_gate can run that stage again, and it drops `checked` itself.
					// Nor is one still waiting for its full check: the next call, a dismissal too, goes on to it.
					if (j.verdict === "not verified" || silent || (silentRounds.has(c.root) && j.checksOk !== false) || (ran && !ran.ok) || (only && held)) checked.delete(c.root);
					if (j.prove === "PASS") proveFailed.delete(c.root);
					else if (j.prove && j.prove !== "not verified") proveFailed.set(c.root, c.state);
					// A passed check alone does not clear a prove-it-works FAIL of the same state.
					if (j.checksOk === true && proveFailed.get(c.root) !== c.state) failing.delete(c.root);
					else if (j.checksOk === false) {
						failing.add(c.root);
						failedRounds.set(c.root, (failedRounds.get(c.root) ?? 0) + 1);
					}
					const { line, text } = repoReport({ root: c.root, check, targeted, held, strict, reviewers, reports, judgement: j, spent: spent && !fromTask && !failed && !unreadable, why: silent ? undefined : why, coverage: covered.gap ?? covered.note, deprecated: c.check.deprecated, warning: c.check.warning, skill, proveReport });
					return {
						root: c.root,
						verdict: j.verdict,
						checkFailed: j.checksOk === false,
						// a full check that failed after the reviewers leaves no finding to fix or dismiss
						reviewedNow: reviewers.length > 0 && !(targeted && !ran?.ok),
						silent,
						partial: !!reviewed.get(c.root)?.partial,
						gap: covered.gap,
						unconfigured: check === "unconfigured",
						stale: reviewers.some((r) => j.status[r] === "not verified" && staleAgent(reports[r] ?? "")) || (j.prove === "not verified" && staleAgent(proveReport ?? "")),
						tmpFull: ran?.tmpFull,
						unstarted: !!ran?.unstarted,
						cancelled: !!ran?.cancelled,
						timedOut: !!ran?.killed,
						stopped: ran?.stopped,
						stalled: (!!ran?.killed && !ran.tmpFull) || reviewers.some((r) => retryable(reports[r] ?? "", "FINDINGS")),
						// for the one-line reason: a refusal can list the allowed models on further lines
						noStart: [...noStart].map(([r, why]) => why.split("\n")[0].replace(r, "a reviewer").replace(/\.$/, "")),
						noVerdict: reviewers.some((r) => !noStart.has(r) && !hasVerdict(reports[r] ?? "") && !staleAgent(reports[r] ?? "") && !retryable(reports[r] ?? "", "FINDINGS")),
						proveMissing: j.prove === "not verified" && !staleAgent(proveReport ?? ""),
						line,
						text,
					};
				}),
			);
			if (closing.signal.aborted) return CLOSED;
			const reports = settled.filter((r) => r !== undefined);

			const verdict = overall(reports.map((r) => r.verdict));
			const body = reports.map((r) => r.text).join("\n\n");
			const header = `verify-gate round ${round}: ${verdict}`;
			// Shown collapsed in the terminal; the full reports stay in `content` for the agent and the expanded view.
			const summary = (head: string) => [head, ...reports.map((r) => `  ${r.line}`)].join("\n");
			const checkFailed = reports.some((r) => r.checkFailed);
			// The cap goes by the repo of this round that has failed most often; each repo keeps its own count.
			const failed = Math.max(...todo.map((c) => failedRounds.get(c.root) ?? 0));
			const step = nextStep(verdict, failed, checkFailed);
			// A full temp directory, a check `heavy` never started, a cancelled or a timed-out one gave no result: the failures
			// and fix rounds counted so far stay as they are.
			const tmpFull = reports.find((r) => r.tmpFull)?.tmpFull;
			const unstarted = reports.some((r) => r.unstarted);
			const cancelled = reports.some((r) => r.cancelled);
			const spared = !!tmpFull || unstarted || cancelled || reports.some((r) => r.timedOut || r.stopped);
			if ((step === "done" || (step === "not verified" && !spared)) && failingHere().length > 0) {
				await stillFailing(); // an earlier check or prove-it-works failure is unresolved
				return result;
			}
			if (step === "done") {
				await endTask();
				conclude(verdict, only ? `${summary(header)}\nPassed: go ahead and push.` : summary(header));
				return result;
			}
			if (step === "not verified") {
				// Nothing to fix, so no turn; the unverified repos keep their base for a later /verify, which checks them again
				// and reviews what no review has read yet.
				for (const c of todo) {
					rounds.delete(c.root);
					if (!spared) failedRounds.delete(c.root);
					shipping.delete(c.root); // the ship stopped: the next verify_gate starts a new one
					sentBack.delete(c.root);
				}
				const reasons = [
					...(tmpFull ? [`NOT VERIFIED: the temp directory is full (${tmpFull}): the failed check says nothing about your code, so do not look for a fault there, and this round counts as no fix round`] : []),
					...(unstarted ? ["NOT VERIFIED: heavy did not start the check: its output says why, it says nothing about your code, and this round counts as no fix round"] : []),
					...(cancelled ? ["NOT VERIFIED: the check was cancelled: it says nothing about your code, and this round counts as no fix round"] : []),
					...(reports.some((r) => r.stopped) ? ["NOT VERIFIED: a check was stopped before it finished, its output says why, and this round counts as no fix round"] : []),
					...(reports.some((r) => r.stale) ? ["Pibbi was updated under this session; restart pi (an agent type the gate launches is unknown now)"] : []),
					...(reports.some((r) => r.unconfigured) ? [`no checks configured (set ${CHECK_KEY} in .pi/settings.json)`] : []),
					...(reports.some((r) => r.stalled) ? ["a check or reviewer timed out or was throttled"] : []),
					...new Set(reports.flatMap((r) => r.noStart)),
					...(reports.some((r) => r.noVerdict) ? ["a reviewer gave no `FINDINGS:` verdict"] : []),
					...(reports.some((r) => r.proveMissing) ? [`the prove-it-works stage (${PROVE_KEY}) timed out or was throttled`] : []),
					...reports.flatMap((r) => r.gap ?? []),
				];
				const why = `${reasons.join("; ")}, so this work is not verified`;
				const tail = only ? `${why}. Do not push or merge; stop and report this to the user.` : `${why}; run /verify later.`;
				conclude(verdict, `${header} — ${tail}\n\n${body}`, { summary: summary(`${header} — ${tail}`) });
				return result;
			}
			if (step === "stop") {
				const after = `stopping after ${failed} rounds with failing checks`;
				await endTask(); // handing over: the user decides; a later task starts fresh
				const stop = only ? `${after}; do not push or merge, stop and report the failing checks to the user as a blocker` : `${after}; over to you`;
				conclude(verdict, `${header} — ${stop}.\n\n${body}`, { summary: summary(`${header} — ${stop}.`) });
				return result;
			}
			const silent = reports.filter((r) => r.silent).map((r) => r.root).join(", ");
			// task_done reads nothing, so after a /verify round without a verdict only another /verify will do.
			const again = only ? "call verify_gate again" : manual && silent ? "ask the user to run `/verify` again" : "call task_done again";
			const spentNote = `${reports.some((r) => r.partial) ? "this task's review round is spent (it did not see the branch's earlier unreviewed commits: verify_gate sizes them against the branch's last recorded review, or reviews the whole branch without one)" : "this branch's review round is spent"}, so later rounds re-run the checks, and verify_gate or /verify also reviews just what changed after this review, tests and docs included (task_done does not). To dismiss them all, say why and ${again} without changing anything.`;
			const silentNote = `A reviewer gave no \`FINDINGS:\` verdict in ${silent}, so no review is recorded there: verify_gate or /verify launches its reviewers again, even on unchanged work (task_done does not).`;
			const findingsNote = reports.some((r) => r.reviewedNow) ? ` Fix or dismiss each reviewer finding, giving the reason for a dismissal; ${silent ? silentNote : spentNote}` : "";
			const rerunNote = checkFailed ? ` If it failed for a reason outside the branch (a flaky test, a loaded machine), ${again} without changing anything to run it again; that too counts toward the ${CHECK_ROUNDS} failed rounds.` : "";
			const instruction = `Fix the real problems below, then ${again}.${findingsNote} A failing check or prove-it-works FAIL cannot be dismissed — fix it, or stop and tell the user why it cannot be fixed.${rerunNote}`;
			conclude(verdict, `${header}\n\n${instruction}\n\n${body}`, { summary: summary(header) }, true);
			return result;
		} finally {
			running = false;
			if (!closing.signal.aborted) {
				pi.events.emit(VERIFY_GATE_RUNNING, { running: false });
				ctx.ui.setStatus("verify-gate", undefined);
			}
		}
	}
}
