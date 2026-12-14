/**
 * Blocks a bash call that replies to a PR review comment or resolves a review thread while the
 * branch it runs in has commits its upstream lacks, or no upstream at all. A reply that cites a
 * fix, or a thread resolved against it, is a false claim until that fix is pushed. Jobbi #2641:
 * a `git fetch` failed, so `&&` skipped the push, and the `;` after it still ran the reply and
 * the resolve. Push in its own call, confirm it, then reply.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// GraphQL resolve/reply mutations and the REST reply endpoint (`gh api …/pulls/<n>/comments/<id>/replies`).
const REVIEW_WRITE = /\bresolveReviewThread\b|\baddPullRequestReviewThreadReply\b|\bpulls\/[^/\s]+\/comments\/[^/\s]+\/replies\b/;

// `cd <dir>` or `git -C <dir>` before the review write decides where it runs.
const DIR = /(?:^|[;&|(]\s*|\s)(?:cd|git\s+-C)\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g;

/** The review write's index in the command, or -1 when it makes none. */
export function reviewWriteAt(command: string): number {
	return command.search(REVIEW_WRITE);
}

/** The directory the review write runs in: the last `cd`/`git -C` before it, else the session cwd. */
export function reviewDir(command: string, at: number, cwd: string): string {
	let dir = cwd;
	for (const match of command.slice(0, at).matchAll(DIR)) {
		const raw = match[1].replace(/^["']|["']$/g, "");
		const path = raw === "~" ? homedir() : raw.startsWith("~/") ? homedir() + raw.slice(1) : raw;
		dir = isAbsolute(path) ? path : resolve(dir, path);
	}
	return dir;
}

async function git(dir: string, args: string[]): Promise<string | undefined> {
	try {
		return (await run("git", ["-C", dir, ...args], { timeout: 10_000 })).stdout.trim();
	} catch {
		return undefined;
	}
}

/** Why a review write from `dir` is refused, or undefined when the branch is pushed (or `dir` is no branch). */
export async function unpushedReason(dir: string): Promise<string | undefined> {
	const branch = await git(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
	if (!branch) return undefined;
	const upstream = await git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
	if (!upstream) return `branch ${branch} in ${dir} has no upstream`;
	const ahead = Number(await git(dir, ["rev-list", "--count", "@{u}..HEAD"]));
	return ahead > 0 ? `branch ${branch} in ${dir} is ${ahead} commit(s) ahead of ${upstream}` : undefined;
}

export default function reviewPushGuard(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String((event.input as { command?: unknown }).command ?? "");
		const at = reviewWriteAt(command);
		if (at < 0) return;
		const reason = await unpushedReason(reviewDir(command, at, ctx.cwd));
		if (!reason) return;
		return {
			block: true,
			reason: `Review reply/resolve blocked: ${reason}. Push in its own call, confirm the branch is even with its upstream, then reply and resolve.`,
		};
	});
}
