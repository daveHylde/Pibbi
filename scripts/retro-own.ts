/**
 * What the automatic retro may do without a card (spec #603): a small text fix in documentation, and an urgent fix of a
 * clear configuration mistake or a loop or loophole using excessive resources. Both models must call a change so, and
 * the code here refuses what the change itself shows to need a yes.
 */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import { active, approvalsFile, main as approvals, readApprovals } from "./approvals.ts";
import { protectedReason } from "./retro-protected.ts";
import { addMark, marksFile } from "./work-order.ts";

const DAY = 24 * 3_600_000;
const URGENT_A_DAY = 2;
const SMALL_TITLE = "Retro: small text fixes";
const MAIL = fileURLToPath(new URL("../skills/pibbi/herr-nilsson/mail.sh", import.meta.url));

export type OwnKind = "small" | "urgent";
export interface OwnFix {
	kind: OwnKind;
	what: string;
	fix: string;
	files: string[];
}
/** The state's part about these fixes: those no card has listed yet, the urgent ones ever filed, the gathering issues. */
export interface Ledger {
	own?: { at: number; repo: string; issue: number; kind: OwnKind; what: string }[];
	urgent?: { at: number; title: string; keys: string[] }[];
	small?: { repo: string; issue: number }[];
}

export const OWN_RULES = `A change may also be made without asking, and only then has "own" and "files" (every path it changes, from the repo's root): "own": "small" for a text fix in documentation that changes no rule's meaning (a dead link, a wrong file or command name, an exact repeat), or "urgent" for a clear and obvious configuration mistake, or a loop or loophole using excessive resources. Never own: removing or switching off a part, loosening a safety check or changing a protected part, changing what the retro may do, its limits or scope, production, access, secrets, accounts or stored data, or adding a running cost.`;

const BOUNDS = `## The retro's own decision

The automatic retro decided this without asking the user (spec #603). It is limited: if the work turns out to need removing or switching off a part, loosening a safety check or changing a protected part, changing what the retro may do, its limits or scope, production, access, secrets, accounts or stored data, or a running cost, stop and ask before doing it.`;

const NEEDS_YES_FILE = /(^|\/)(\.github|\.gitea|\.env)|secret|credential|auth|settings[^/]*\.json$|migrat|deploy|retro|guard|approvals|dispatch\.sh/i;
const NEEDS_YES_TEXT = /\b(remov\w*|delet\w*|disabl\w*|switch\w* off|turn\w* off|bypass\w*|loosen\w*|production|secret|token|credential\w*|password|permissions?|database|migration|billing|subscription)\b/i;

/** The part a path belongs to, as the setup report names it. */
function partOf(repo: string, file: string): string | undefined {
	const extension = /(?:^|\/)extensions\/([^/]+?)(?:\.ts)?(?:\/|$)/.exec(file)?.[1];
	if (extension) return `extension:${extension}`;
	if (file.endsWith(".md")) {
		const prompt = /(?:^|\/)prompts\/([^/]+)\.md$/.exec(file)?.[1];
		return prompt ? `prompt:${prompt}` : `md:${basename(repo)}/${file}`;
	}
	const skill = /(?:^|\/)skills\/(?:.*\/)?([^/]+)\/[^/]+$/.exec(file)?.[1];
	return skill ? `skill:${skill}` : undefined;
}

/** The proposal as a fix of the retro's own; undefined when it needs a card. */
export function ownFix(proposal: Record<string, unknown>, repo: string, fromCard: boolean): OwnFix | undefined {
	const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const kind = text(proposal.own);
	const files = Array.isArray(proposal.files) ? proposal.files.map(text).filter(Boolean) : [];
	const [what, fix] = [text(proposal.what), text(proposal.fix)];
	if ((kind !== "small" && kind !== "urgent") || fromCard || !files.length) return undefined;
	if (text(proposal.loosens) || text(proposal.cost) || text(proposal.remove)) return undefined;
	if (kind === "small" ? !files.every((f) => f.endsWith(".md")) : NEEDS_YES_TEXT.test(`${what} ${fix}`)) return undefined;
	const barred = (file: string) => {
		const part = partOf(repo, file);
		return NEEDS_YES_FILE.test(file) || file.includes("..") || (part !== undefined && protectedReason(part) !== undefined);
	};
	return files.some(barred) ? undefined : { kind, what, fix, files };
}

/** Whether an urgent fix may not be filed: the day's two are filed, or this one was tried before. */
export function urgentBarred(ledger: Ledger, title: string, keys: string[], now: number): boolean {
	const before = ledger.urgent ?? [];
	const tried = before.some((u) => u.title.toLowerCase() === title.toLowerCase() || u.keys.some((k) => keys.includes(k)));
	return tried || before.filter((u) => now - u.at < DAY).length >= URGENT_A_DAY;
}

type Forge = (args: string[], options?: { input?: string }) => string;

/** Lets the dispatcher start it: the user's decision approves these fixes. A repo with no approval record gets none. */
function approve(repo: string, issue: number): void {
	try {
		if (readApprovals(approvalsFile(repo)) === undefined) return;
		approvals(["approve", "--repo", repo, "--how", "the retro's own decision (spec #603)", String(issue)]);
	} catch (error) {
		console.error(`retro-check: #${issue} of ${repo} is not approved: ${(error as Error).message}`);
	}
}

/** The open issue gathering this repo's small fixes that no session has started on, with its body. */
function gathering(ledger: Ledger, repo: string, forge: Forge): { issue: number; body: string } | undefined {
	const known = ledger.small?.find((s) => s.repo === repo);
	if (!known) return undefined;
	const file = approvalsFile(repo);
	const entries = readApprovals(file) ?? [];
	if (entries.some((e) => e.issue === known.issue && (e.started || !active(entries).has(e.issue)))) return undefined;
	const { state, body } = JSON.parse(forge(["issue", "view", String(known.issue), "-R", repo, "--json", "state,body"])) as { state: string; body: string };
	return state === "OPEN" ? { issue: known.issue, body } : undefined;
}

/** Files the fix, or adds a small one to its repo's issue, approves it and marks an urgent one next. */
export function fileOwn(ledger: Ledger, change: { title: string; repo: string; body: string }, own: OwnFix, forge: Forge, now: number): { issue: number; url: string; created: boolean } {
	const { repo } = change;
	const open = own.kind === "small" ? gathering(ledger, repo, forge) : undefined;
	if (open) {
		forge(["issue", "edit", String(open.issue), "-R", repo, "--body-file", "-"], { input: `${open.body}\n\n---\n\n# Also: ${change.title}\n\n${change.body}` });
		return { issue: open.issue, url: `#${open.issue} of ${repo}`, created: false };
	}
	const title = own.kind === "small" ? SMALL_TITLE : change.title;
	const url = forge(["issue", "create", "-R", repo, "--title", title, "--label", "ready-for-agent", "--body-file", "-"], { input: `${change.body}\n\n${BOUNDS}` });
	const issue = Number(url.split("/").pop());
	approve(repo, issue);
	if (own.kind === "urgent") addMark(marksFile(), repo, issue, new Date(now));
	return { issue, url, created: true };
}

/** Tells herr-nilsson, who tells the user. A mail that fails is only said: the fix is filed and on the next card. */
export function tellUrgent(to: string, own: OwnFix, url: string): void {
	const one = (text: string) => text.replace(/\s+/g, " ");
	const text = `from retro: urgent fix: found: ${one(own.what)} Changing, without asking: ${one(own.fix)} Undo: close ${url} before it is built, or revert the PR that closes it.`;
	const sent = spawnSync(MAIL, ["send", to, text], { encoding: "utf8", env: { ...process.env, MAIL_FROM_CODE: "1" }, timeout: 60_000 });
	if (sent.status !== 0) console.error(`retro-check: ${to} was not told of ${url}: ${sent.stderr || sent.error?.message}`);
}
