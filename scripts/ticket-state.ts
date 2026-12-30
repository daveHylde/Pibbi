#!/usr/bin/env -S node --experimental-strip-types
/**
 * Whether another session could go on from the ticket alone:
 *
 *   ticket-state.ts check <issue> [-R <repo>]     silent and 0, else 1 and the reason
 *
 * The issue needs a `## State` section with something in it. A branch the section names (`**Branch:** \`name\``) has to be
 * on the checkout's `origin`, with every commit this clone's copy has. Without `-R` the issue is the checkout's repository's.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const FORGE = fileURLToPath(new URL("./bin/forge", import.meta.url));
const run = promisify(execFile);

/** The text under `## State`, up to the next heading of its level; "" without one. */
function stateSection(body: string): string {
	const found: string[] = [];
	let fenced = false;
	let inside = false;
	for (const line of body.split(/\r?\n/)) {
		if (/^ {0,3}(```|~~~)/.test(line)) fenced = !fenced;
		if (!fenced && /^##? /.test(line)) {
			if (inside) break;
			inside = /^## State\s*$/.test(line);
		} else if (inside) found.push(line);
	}
	return found.join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
}

/** Why nobody could go on from this ticket, or undefined. */
export async function ticketStateProblem(issue: number, { repo, cwd = process.cwd() }: { repo?: string; cwd?: string } = {}): Promise<string | undefined> {
	const options = { cwd, encoding: "utf8" as const, timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
	const git = async (...args: string[]) => (await run("git", args, options)).stdout.trim();
	const why = (error: any) => (error.stderr || error.message).trim();

	let body: string;
	try {
		const { stdout } = await run(FORGE, ["issue", "view", String(issue), ...(repo ? ["-R", repo] : []), "--json", "body"], options);
		body = JSON.parse(stdout).body ?? "";
	} catch (error) {
		return `#${issue} could not be read: ${why(error)}`;
	}
	const state = stateSection(body);
	if (!state) return `#${issue} has no text under a \`## State\` heading: write there where the work stands and what is next.`;

	for (const [, branch] of state.matchAll(/\*\*Branch:\*\*\s*`([^`\n]+)`/g)) {
		const ref = `refs/heads/${branch}`;
		try {
			const remote = (await git("ls-remote", "origin", ref)).split(/\s/)[0];
			if (!remote) return `#${issue} names the branch \`${branch}\`, which is not on the remote: push it.`;
			const local = await git("rev-parse", "-q", "--verify", ref).catch(() => "");
			if (!local || local === remote) continue;
			// Without a refmap no tracking ref is written, which sessions sharing the clone would race for.
			await git("fetch", "-q", "--refmap=", "origin", ref);
			const ahead = Number(await git("rev-list", "--count", local, `^${remote}`));
			if (ahead) return `#${issue} names the branch \`${branch}\`, which has ${ahead} commit${ahead === 1 ? "" : "s"} here not pushed: push it.`;
		} catch (error) {
			return `#${issue} names the branch \`${branch}\`, and origin could not be read: ${why(error)}`;
		}
	}
}

async function main(args: string[]): Promise<string | undefined> {
	const usage = "usage: ticket-state.ts check <issue> [-R <repo>]";
	try {
		const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { repo: { type: "string", short: "R" } } });
		const issue = Number(/^#?([1-9]\d*)$/.exec(positionals[1] ?? "")?.[1]);
		if (positionals[0] !== "check" || positionals.length !== 2 || !issue) return usage;
		return await ticketStateProblem(issue, { repo: values.repo });
	} catch (error) {
		return `${(error as Error).message}\n${usage}`;
	}
}

if (import.meta.main) {
	const problem = await main(process.argv.slice(2));
	if (problem) {
		console.error(`ticket-state: ${problem}`);
		process.exitCode = 1;
	}
}
