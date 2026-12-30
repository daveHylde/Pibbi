/**
 * Auto-handoff — continue in a clean session in the current window.
 *
 * `/handoff-to <doc|#issue> [focus]` starts a new session (parent recorded) and kicks it off
 * with "read <doc> and continue". The `handoff_session` tool lets the handoff skill
 * trigger it: tools cannot call ctx.newSession(), so the tool ends the run and
 * agent_settled dispatches the command (pattern from examples/reload-runtime.ts).
 *
 * A repo can set `pibbi.handoff` in its `.pi/settings.json`: `path` (repo-relative, `<branch>`
 * becomes the branch with `/` → `-`) and an optional `kickoff` (`<doc>` becomes the doc path).
 * The tool then copies the doc there when it was written elsewhere, commits it on the branch and
 * kicks off with that text. Without it the doc stays where it was written (temp).
 * A note at that path with uncommitted content is committed before another doc replaces it; when
 * that commit fails nothing is overwritten and no handoff is queued.
 * On the default branch sessions share one checkout, so each gets a file of its own: `path` plus
 * the end of the session ID (`RESUME-<id>.md`). It is never committed (a commit there breaks every
 * checkout's `git pull --ff-only`): it stays untracked and the kickoff tells the new session to move it.
 *
 * With `state: "ticket"` there is no doc: the work's state is the `## State` section of its issue. The tool takes the
 * issue's number, refuses while scripts/ticket-state.ts finds the section missing or its branch not pushed, and kicks off
 * with `/handoff-to #<issue>`: read the issue and continue from that section.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import { Type } from "typebox";

import { ticketStateProblem } from "../scripts/ticket-state.ts";
import { sessionFolders } from "./session-tmp.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const handoffConfig = (root: string) => JSON.parse(readFileSync(join(root, ".pi", "settings.json"), "utf8"))?.pibbi?.handoff;

/** Whether the repo keeps the state of started work on the ticket. */
function stateOnTicket(cwd: string): boolean {
	try {
		return handoffConfig(git(cwd, "rev-parse", "--show-toplevel"))?.state === "ticket";
	} catch {
		return false; // not a git repo, no or unreadable settings
	}
}

/** Why the work cannot go on from the ticket `issue`, undefined when it can. */
const ticketProblem = async (issue: number | undefined, cwd: string) =>
	issue ? await ticketStateProblem(issue, { cwd }) : "issue is required: this repo keeps the state of started work in the ticket's `## State` section.";

/** The repo's handoff config with `path` resolved to an absolute file, or undefined when unset or unresolvable. */
function repoHandoff(cwd: string): { path: string; kickoff?: string; template: string; root: string; branch: string } | undefined {
	try {
		const root = git(cwd, "rev-parse", "--show-toplevel");
		const cfg = handoffConfig(root);
		if (typeof cfg?.path !== "string" || !cfg.path.trim()) return undefined;
		const branch = git(cwd, "branch", "--show-current");
		if (!branch && cfg.path.includes("<branch>")) return undefined; // detached HEAD
		const path = resolve(root, cfg.path.replaceAll("<branch>", branch.replaceAll("/", "-")));
		return { path, kickoff: typeof cfg.kickoff === "string" ? cfg.kickoff : undefined, template: cfg.path, root, branch };
	} catch {
		return undefined; // not a git repo, no or unreadable settings
	}
}

/** The repo's default branch: origin/HEAD's target, else `main` or `master` when no remote names one. */
function isDefaultBranch(root: string, branch: string): boolean {
	try {
		return git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").replace(/^origin\//, "") === branch;
	} catch {
		return branch === "main" || branch === "master";
	}
}

/** The end of the session ID: its start is a timestamp, shared by sessions started close together. */
const sessionPath = (path: string, sessionId: string) => {
	const { dir, name, ext } = parse(path);
	return join(dir, `${name}-${sessionId.slice(-8)}${ext}`);
};

/** Whether `doc` is some session's own file beside the configured `path` (see sessionPath). */
function isSessionPath(doc: string, path: string): boolean {
	const own = parse(resolve(doc));
	const { dir, name, ext } = parse(path);
	return own.dir === dir && own.ext === ext && own.name.startsWith(`${name}-`) && /^[\w.-]{8}$/.test(own.name.slice(name.length + 1));
}

/** Commits `path` when its content is not committed yet. */
function commit(root: string, path: string, branch: string) {
	git(root, "add", "--", path);
	if (git(root, "diff", "--cached", "--name-only", "--", path))
		git(root, "commit", "-q", "-m", `docs: handoff notes for ${branch || "HEAD"}`, "--", path);
}

const firstLine = (error: unknown) => (error as Error).message.split("\n")[0];

/** The kickoff note for a repo handoff doc left untracked on the default branch, else "". */
function untrackedNote(cwd: string, doc: string): string {
	const repo = repoHandoff(cwd);
	if (!repo || !isSessionPath(doc, repo.path) || !isDefaultBranch(repo.root, repo.branch)) return "";
	const path = resolve(doc);
	if (git(repo.root, "ls-files", "--", path)) return ""; // tracked already
	return ` ${path} is untracked: ${repo.branch} is the default branch, so the handoff did not commit it. Move it to ${repo.template} on your worktree's branch (slashes in its name as "-") and merge it into a note already there, never overwrite it. Commit it only if work continues there across sessions; if this session ships the branch, keep it uncommitted and delete it before the verify gate.`;
}

/**
 * Handoff docs, newest first. The handoff skills write them to `$TMPDIR`, else `/tmp`: a session's folder, so every
 * session's folder is looked in, besides this process's temp directory and `/tmp`.
 */
function handoffDocs(env: Record<string, string | undefined>, systemTmp: string): { path: string; mtime: number }[] {
	const docs = [...new Set([systemTmp, env.TMPDIR || systemTmp, ...sessionFolders(env)])].flatMap((dir) => {
		try {
			return readdirSync(dir)
				.filter((f) => /^handoff.*\.md$/.test(f))
				.map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }));
		} catch {
			return []; // gone meanwhile
		}
	});
	return docs.sort((a, b) => b.mtime - a.mtime);
}

const kickoff = (doc: string, focus: string, template?: string, note = "") =>
	`${/^#\d+$/.test(doc) ? `Read issue ${doc} (\`forge issue view ${doc.slice(1)}\`) and continue the work from its \`## State\` section.` : template ? template.replaceAll("<doc>", doc) : `Read the handoff document at ${doc} and continue the work it describes.`}${note}${focus ? ` Focus: ${focus}` : ""}`;

export default function (pi: ExtensionAPI, { env = process.env, systemTmp = "/tmp" }: { env?: Record<string, string | undefined>; systemTmp?: string } = {}) {
	pi.registerCommand("handoff-to", {
		description: "Continue in a clean session from a handoff doc or an issue's State section: /handoff-to <doc|#issue> [focus]",
		getArgumentCompletions: (prefix) => {
			if (/\s/.test(prefix.trim())) return null; // past the doc: free-text focus
			const items = handoffDocs(env, systemTmp)
				.filter((d) => d.path.startsWith(prefix.trim()) || basename(d.path).startsWith(prefix.trim()))
				.map((d) => ({
					value: `${d.path} `,
					label: d.path,
					description: new Date(d.mtime).toLocaleString("sv-SE").slice(0, 16),
				}));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			const [doc, ...rest] = args.trim().split(/\s+/);
			if (!doc) return ctx.ui.notify("Usage: /handoff-to <doc|#issue> [focus]", "error");
			if (stateOnTicket(ctx.cwd)) {
				const problem = await ticketProblem(Number(/^#(\d+)$/.exec(doc)?.[1]), ctx.cwd);
				if (problem) return ctx.ui.notify(`No handoff. ${problem}`, "error");
			}
			const text = kickoff(doc, rest.join(" "), repoHandoff(ctx.cwd)?.kickoff, untrackedNote(ctx.cwd, doc));
			await ctx.waitForIdle();
			await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				withSession: async (next) => {
					await next.sendUserMessage(text);
				},
			});
		},
	});

	let pending: string | undefined;

	pi.registerTool({
		name: "handoff_session",
		label: "Handoff Session",
		description:
			"Replace this session with a clean one in the same window, kicked off with the handoff document (auto-handoff). Where the repo configures a handoff doc path, the doc is copied there and committed; on the default branch it goes to this session's own file beside that path and stays untracked. path may then be omitted if it was written there (a refusal for a missing doc names the file). Where the repo keeps the state on the ticket (pibbi.handoff.state), pass issue instead: its State section is the document, and the call is refused while that is missing or names a branch that is not pushed.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "Absolute path of the handoff document" })),
			issue: Type.Optional(Type.Integer({ minimum: 1, description: "Number of the issue whose State section the next session continues from (repos with the state on the ticket)" })),
			focus: Type.Optional(Type.String({ description: "What the next session should focus on" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const onTicket = stateOnTicket(ctx.cwd);
			const repo = onTicket ? undefined : repoHandoff(ctx.cwd);
			let doc = params.path;
			let note = "";
			if (onTicket) {
				const problem = await ticketProblem(params.issue, ctx.cwd);
				if (problem) return { content: [{ type: "text", text: `No handoff queued. ${problem}` }], details: {} };
				doc = `#${params.issue}`;
			}
			if (repo) {
				const shared = isDefaultBranch(repo.root, repo.branch);
				const target = shared ? sessionPath(repo.path, ctx.sessionManager.getSessionId()) : repo.path;
				if (doc && resolve(doc) !== target && existsSync(doc)) {
					if (!shared && existsSync(target) && !readFileSync(target).equals(readFileSync(doc))) {
						try {
							commit(repo.root, target, repo.branch);
						} catch (error) {
							const text = `${target} holds uncommitted notes and committing them failed, so it was not overwritten and no handoff queued: ${firstLine(error)}`;
							return { content: [{ type: "text", text }], details: {} };
						}
					}
					mkdirSync(dirname(target), { recursive: true });
					copyFileSync(doc, target);
				}
				if (!existsSync(target))
					return { content: [{ type: "text", text: `No handoff doc: write it to ${target} (repo config), then call again.` }], details: {} };
				doc = target;
				if (shared)
					note = ` ${target} was not committed: ${repo.branch} is the default branch. The new session is told to move it into its worktree's branch.`;
				else {
					try {
						commit(repo.root, target, repo.branch);
					} catch (error) {
						note = ` Commit of ${target} failed: ${firstLine(error)}`;
					}
				}
			}
			if (!doc) return { content: [{ type: "text", text: "path is required: no repo handoff doc path is configured." }], details: {} };
			pending = `/handoff-to ${doc}${params.focus ? ` ${params.focus}` : ""}`;
			return {
				content: [{ type: "text", text: `Handoff queued. A clean session starts after this response.${note}` }],
				// usage-stats counts a handoff by this flag: refusals above are normal results too.
				details: { handedOff: true },
				terminate: true,
			};
		},
	});

	pi.on("agent_settled", () => {
		if (!pending) return;
		const cmd = pending;
		pending = undefined;
		pi.sendUserMessage(cmd, { expandPromptTemplates: true });
	});
}
