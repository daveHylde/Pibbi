/**
 * Blocks a bash call that replies to a PR review comment or resolves a review thread while the
 * branch it runs on has commits its pushed copy lacks, or was never pushed. A reply that cites a
 * fix, or a thread resolved against it, is a false claim until that fix is pushed. Jobbi #2641:
 * a `git fetch` failed, so `&&` skipped the push, and the `;` after it still ran the reply and
 * the resolve. Push in its own call, confirm it, then reply.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cdDirs } from "./shell-cd.ts";
import { blockCall } from "./usage-stats.ts";

const run = promisify(execFile);

// A `gh api` or `forge api` call (at the start of a command) that resolves a thread or replies to a review comment,
// through GraphQL or the REST reply endpoint, or `forge`'s own `pr reply` and `pr resolve`, also run by its path.
// Text that only names them (grep, commit messages) is not a call.
const REVIEW_WRITE =
	/(?:^|[;&|(\n]\s*)(?:gh\s+api\b|(?:"[^"\n]*\/forge"|(?:[^\s;&|"']*\/)?forge)\s+(?:api\b|pr\s+(?:reply|resolve)\b))(?:(?<=pr\s+(?:reply|resolve))|[^;&|]*?(?:\bresolveReviewThread\b|\baddPullRequestReviewThreadReply\b|\bpulls\/[^/\s]+\/comments\/[^/\s]+\/replies\b))/;

/** The review write's index in the command, or -1 when it makes none. */
export function reviewWriteAt(command: string): number {
	return command.search(REVIEW_WRITE);
}

/** The directory the review write runs in: the last `cd` before it, else the session cwd. */
export function reviewDir(command: string, at: number, cwd: string): string {
	return cdDirs(command.slice(0, at), cwd).at(-1) ?? cwd;
}

async function git(dir: string, args: string[]): Promise<string | undefined> {
	try {
		return (await run("git", ["-C", dir, ...args], { timeout: 10_000 })).stdout.trim();
	} catch {
		return undefined;
	}
}

/**
 * Why a review write from `dir` is refused, or undefined when the branch is pushed (or `dir` is on no branch).
 * The comparison is with the branch's push destination, else `origin/<branch>`: a branch cut from `origin/main`
 * may still track `origin/main`, which says nothing about whether it was pushed.
 */
export async function unpushedReason(dir: string): Promise<string | undefined> {
	const branch = await git(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
	if (!branch) return undefined;
	const pushed =
		(await git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{push}"])) ??
		((await git(dir, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`])) ? `origin/${branch}` : undefined);
	if (!pushed) return `branch ${branch} in ${dir} was never pushed`;
	const ahead = Number(await git(dir, ["rev-list", "--count", `${pushed}..HEAD`]));
	return ahead > 0 ? `branch ${branch} in ${dir} is ${ahead} commit(s) ahead of ${pushed}` : undefined;
}

export default function reviewPushGuard(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String((event.input as { command?: unknown }).command ?? "");
		const at = reviewWriteAt(command);
		if (at < 0) return;
		const reason = await unpushedReason(reviewDir(command, at, ctx.cwd));
		if (!reason) return;
		return blockCall(pi, "review-push-guard", `Review reply/resolve blocked: ${reason}. Push in its own call, confirm the branch is even with its pushed copy, then reply and resolve.`);
	});
}
