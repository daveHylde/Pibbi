/**
 * Auto-handoff — continue in a clean session in the current window.
 *
 * `/handoff-to <doc> [focus]` starts a new session (parent recorded) and kicks it off
 * with "read <doc> and continue". The `handoff_session` tool lets the handoff skill
 * trigger it: tools cannot call ctx.newSession(), so the tool ends the run and
 * agent_settled dispatches the command (pattern from examples/reload-runtime.ts).
 *
 * A repo can set `pibbi.handoff` in its `.pi/settings.json`: `path` (repo-relative, `<branch>`
 * becomes the branch with `/` → `-`) and an optional `kickoff` (`<doc>` becomes the doc path).
 * The tool then copies the doc there when it was written elsewhere, commits it on the branch and
 * kicks off with that text. Without it the doc stays where it was written (temp).
 * On the default branch the doc is never committed (a commit there breaks every checkout's
 * `git pull --ff-only`): it stays untracked and the kickoff tells the new session to move it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Type } from "typebox";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The repo's handoff config with `path` resolved to an absolute file, or undefined when unset or unresolvable. */
function repoHandoff(cwd: string): { path: string; kickoff?: string; root: string; branch: string } | undefined {
	try {
		const root = git(cwd, "rev-parse", "--show-toplevel");
		const cfg = JSON.parse(readFileSync(join(root, ".pi", "settings.json"), "utf8"))?.pibbi?.handoff;
		if (typeof cfg?.path !== "string" || !cfg.path.trim()) return undefined;
		const branch = git(cwd, "branch", "--show-current");
		if (!branch && cfg.path.includes("<branch>")) return undefined; // detached HEAD
		const path = resolve(root, cfg.path.replaceAll("<branch>", branch.replaceAll("/", "-")));
		return { path, kickoff: typeof cfg.kickoff === "string" ? cfg.kickoff : undefined, root, branch };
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

/** The kickoff note for a repo handoff doc left untracked on the default branch, else "". */
function untrackedNote(cwd: string, doc: string): string {
	const repo = repoHandoff(cwd);
	if (!repo || resolve(doc) !== repo.path || !isDefaultBranch(repo.root, repo.branch)) return "";
	if (git(repo.root, "ls-files", "--", repo.path)) return ""; // tracked already (committed before this guard)
	return ` ${repo.path} is untracked: ${repo.branch} is the default branch, so the handoff did not commit it. Move it into your worktree's branch and commit it there.`;
}

/** Handoff docs in /tmp, newest first (the handoff skill writes /tmp/handoff-<topic>.md). */
function handoffDocs(): { path: string; mtime: number }[] {
	try {
		return readdirSync("/tmp")
			.filter((f) => /^handoff.*\.md$/.test(f))
			.map((f) => ({ path: `/tmp/${f}`, mtime: statSync(`/tmp/${f}`).mtimeMs }))
			.sort((a, b) => b.mtime - a.mtime);
	} catch {
		return [];
	}
}

const kickoff = (doc: string, focus: string, template?: string, note = "") =>
	`${template ? template.replaceAll("<doc>", doc) : `Read the handoff document at ${doc} and continue the work it describes.`}${note}${focus ? ` Focus: ${focus}` : ""}`;

export default function (pi: ExtensionAPI) {
	pi.registerCommand("handoff-to", {
		description: "Continue in a clean session from a handoff doc: /handoff-to <doc> [focus]",
		getArgumentCompletions: (prefix) => {
			if (/\s/.test(prefix.trim())) return null; // past the doc: free-text focus
			const items = handoffDocs()
				.filter((d) => d.path.startsWith(prefix.trim()) || d.path.slice(5).startsWith(prefix.trim()))
				.map((d) => ({
					value: `${d.path} `,
					label: d.path,
					description: new Date(d.mtime).toLocaleString("sv-SE").slice(0, 16),
				}));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			const [doc, ...rest] = args.trim().split(/\s+/);
			if (!doc) return ctx.ui.notify("Usage: /handoff-to <doc> [focus]", "error");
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
			"Replace this session with a clean one in the same window, kicked off with the handoff document (auto-handoff). Where the repo configures a handoff doc path, the doc is moved there and committed (left untracked on the default branch); path may then be omitted if it was written there.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "Absolute path of the handoff document" })),
			focus: Type.Optional(Type.String({ description: "What the next session should focus on" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const repo = repoHandoff(ctx.cwd);
			let doc = params.path;
			let note = "";
			if (repo) {
				if (doc && resolve(doc) !== repo.path && existsSync(doc)) {
					mkdirSync(dirname(repo.path), { recursive: true });
					copyFileSync(doc, repo.path);
				}
				if (!existsSync(repo.path))
					return { content: [{ type: "text", text: `No handoff doc: write it to ${repo.path} (repo config), then call again.` }], details: {} };
				doc = repo.path;
				if (isDefaultBranch(repo.root, repo.branch))
					note = ` ${repo.path} was not committed: ${repo.branch} is the default branch. The new session is told to move it into its worktree's branch.`;
				else {
					try {
						git(repo.root, "add", "--", repo.path);
						if (git(repo.root, "diff", "--cached", "--name-only", "--", repo.path))
							git(repo.root, "commit", "-q", "-m", `docs: handoff notes for ${repo.branch || "HEAD"}`, "--", repo.path);
					} catch (error) {
						note = ` Commit of ${repo.path} failed: ${(error as Error).message.split("\n")[0]}`;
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
