/**
 * What the automatic retro may do without a card (spec #603): a small text fix in documentation, and an urgent fix of a
 * clear configuration mistake or a loop or loophole using excessive resources. Both models must call a change so, and
 * the code here refuses what the change itself shows to need a yes, and a small fix whose edits it cannot verify
 * (retro-edits.ts).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { active, approvalsFile, main as approvals, readApprovals } from "./approvals.ts";
import { type Edit, editsOf, verified } from "./retro-edits.ts";
import { protectedReason } from "./retro-protected.ts";
import { primaryCheckouts } from "./retro-scope.ts";
import { readExtension, ROOT } from "./setup-inventory.ts";
import { addMark, marksFile } from "./work-order.ts";

const DAY = 24 * 3_600_000;
const URGENT_A_DAY = 2;
const SMALL_TITLE = "Retro: small text fixes";
const MAIL = fileURLToPath(new URL("../skills/pibbi/herr-nilsson/mail.sh", import.meta.url));

export type OwnKind = "small" | "urgent";
export interface OwnFix {
	/** A small fix's edits, which code has verified. */
	edits?: Edit[];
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

export const OWN_RULES = `A change may also be made without asking, and only then has "own": "small" for a text fix in documentation that changes no rule's meaning, with "edits": [{"file": "<path from the repo's root>", "kind": "link|name|repeat", "old": "<the exact text now>", "new": "<the text after>"}] (link: a dead relative link; name: a wrong path or package script; either differs in that alone, and old stands once in the file; repeat: whole lines that stand twice in the file, new empty), or "urgent" for a clear and obvious configuration mistake, or a loop or loophole using excessive resources, with "files" (every path it changes, from the repo's root). Never own: removing or switching off a part, loosening a safety check or changing a protected part, changing what the retro may do, its limits or scope, production, access, secrets, accounts or stored data, or adding a running cost.`;

const BOUNDS = `## The retro's own decision

The automatic retro decided this without asking the user (spec #603). It is limited: if the work turns out to need removing or switching off a part, loosening a safety check or changing a protected part, changing what the retro may do, its limits or scope, production, access, secrets, accounts or stored data, or a running cost, stop and ask before doing it.`;

/** Paths that are on #610's card list by their name. tingfinn is the dispatcher's daemon, a Go program no file names. */
const NEEDS_YES_FILE = /(^|\/)(\.github|\.gitea|\.env|tingfinn\/)|secret|credential|auth|settings[^/]*\.json$|migrat|deploy|retro|guard|approvals|dispatch\.sh/i;
/** Check, CI and lint configuration. */
const CHECK_FILE = /(^|\/)(package(-lock)?\.json|bun\.lockb?|tsconfig[^/]*\.json|biome\.jsonc?|\.?(eslint|prettier)[^/]*|\.editorconfig|\.golangci[^/]*|\.?ruff\.toml|lefthook[^/]*|\.pre-commit-config\.yaml)$/i;
const needsYes = (file: string) => NEEDS_YES_FILE.test(file) || CHECK_FILE.test(file);
/** Where the parts live: a file there that is no part's by its path may be any of theirs. */
const PARTS_DIR = /(^|\/)(skills|agents|prompts|roles|extensions|vendor)\//i;
/** Words an urgent fix may not use: in doubt it is a card. */
const NEEDS_YES_TEXT = new RegExp(
	[
		String.raw`\b(remov|delet|drop|disabl|uninstall|unload|skip|ignor|allow|relax|loosen|weaken|bypass|rais|lift|increas|exempt|exclud|suppress|silenc|omit)\w*`,
		String.raw`\b(switch|turn|shut)\w*\b[^.]{0,60}?\boff\b`,
		String.raw`\b(no longer|stops?|stopped) (check|requir|ask|run|block|refus|verif|review|enforc)\w*`,
		String.raw`\bwithout (a |an |the |any )?(review|ask|approv|card|confirm|check|test|gate|verif)\w*`,
		String.raw`\b(paid|pay|pays|billing|subscription|licen[sc]e|running cost|monthly|fee)\b`,
		String.raw`\b(production|secrets?|token|credentials?|password|permissions?|database|migrat\w*|accounts?|deploy\w*)\b`,
		String.raw`\b(access|auth|api|bearer|refresh)[ -](tokens?|keys?)\b`,
	].join("|"),
	"i",
);

const names = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }) : []);
const SUITES = new Set(readdirSync(join(ROOT, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));

const registered = new Map<string, string[]>();
/** The tools and guards the extension `name` of this Pibbi registers: a change to its code changes them too. */
function registeredBy(name: string): string[] {
	const known = registered.get(name);
	if (known) return known;
	const files = ["extensions", "vendor"].flatMap((top) => [
		join(ROOT, top, `${name}.ts`),
		...names(join(ROOT, top, name)).filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.includes("node_modules")).map((f) => join(ROOT, top, name, f)),
	]);
	const { tools, guards } = readExtension(files);
	const made = [...tools.map((t) => `tool:${t}`), ...guards.map((g) => `guard:${g}`)];
	registered.set(name, made);
	return made;
}

/** Every part a change to this path can change, as the setup report names them; none when it belongs to no part. */
function partsOf(repo: string, file: string): string[] {
	const path = file.toLowerCase();
	const all = (pattern: RegExp) => [...path.matchAll(pattern)];
	const parts: string[] = [];
	for (const [, name] of all(/(?<=^|\/)(?:extensions|vendor)\/([^/]+?)(?:\.ts)?(?=\/|$)/g)) parts.push(`extension:${name}`, ...registeredBy(name));
	for (const [, first, second] of all(/(?<=^|\/)skills\/([^/]+)\/(?:([^/]+)(?=\/))?/g)) {
		const name = SUITES.has(first) ? second : first;
		if (name) parts.push(`skill:${name}`);
		else if (!path.endsWith("/readme.md")) parts.push(`skill:${first}`);
	}
	for (const [, kind, name] of all(/(?<=^|\/)(agent|prompt)s\/(.+)\.md$/g)) parts.push(`${kind}:${name}`);
	if (path.endsWith(".md")) parts.push(`md:${basename(repo)}/${file}`);
	return parts;
}

/** A path that says plainly which file of the repo it is. */
const plain = (file: string) => posix.normalize(file) === file && !/^[/~]|^\.\.(\/|$)|\\/.test(file);

const checkoutOf = (repo: string) => primaryCheckouts().find((c) => c.repo.toLowerCase() === repo.toLowerCase())?.dir;

const reached = new Map<string, Set<string> | undefined>();
/**
 * The files of `dir`, lower-cased, that a protected part, the checks or the retro's own limits run, import or read,
 * directly or through each other: every file that one of those names, by its file name or as an import's last step.
 * Undefined when the files cannot be listed. Names, not resolved paths, so it takes too much rather than too little. It
 * cannot see a name built while running, a module named without a path (Python, Go packages), a directory run as a
 * whole, what only prose describes, or a part kept outside `dir` (another repo, the user's own setup).
 */
function carried(repo: string, dir: string): Set<string> | undefined {
	if (reached.has(dir)) return reached.get(dir);
	const listed = spawnSync("git", ["-C", dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	if (listed.status !== 0) return reached.set(dir, undefined).get(dir);
	const files = listed.stdout.split("\0").filter(Boolean);
	// documentation is judged as an MD file, not as something that is run
	const code = files.filter((file) => !/\.md$/i.test(file));
	const named = new Map<string, string[]>();
	const imported = new Map<string, string[]>();
	for (const file of code) {
		const name = posix.basename(file).toLowerCase();
		for (const [index, key] of [[named, name], [imported, name.replace(/\.[cm]?[jt]sx?$/, "")]] as const) index.set(key, [...(index.get(key) ?? []), file]);
	}
	const found = new Set<string>();
	const queue = files.filter((file) => {
		const parts = partsOf(repo, file).filter((part) => !part.startsWith("md:"));
		return parts.some((part) => protectedReason(part) !== undefined) || (needsYes(file) && !/\.md$|(^|\/)test\//i.test(file));
	});
	for (const file of queue) {
		const path = join(dir, file);
		// deleted and not yet committed
		if (!existsSync(path)) continue;
		const text = readFileSync(path, "utf8").toLowerCase();
		const names = (text.match(/[\w.-]+/g) ?? []).flatMap((word) => named.get(word.replace(/\.+$/, "")) ?? []);
		const modules = [...text.matchAll(/\/([\w.-]+)(?=["'`])/g)].flatMap(([, word]) => imported.get(word) ?? []);
		for (const other of [...names, ...modules]) {
			if (found.has(other.toLowerCase())) continue;
			found.add(other.toLowerCase());
			queue.push(other);
		}
	}
	return reached.set(dir, found).get(dir);
}

/** Whether a fix may not change this file without a card: in doubt, it may not. */
function barred(repo: string, file: string): boolean {
	if (!plain(file) || needsYes(file)) return true;
	const parts = partsOf(repo, file);
	if (parts.length) return parts.some((part) => protectedReason(part) !== undefined);
	if (PARTS_DIR.test(file)) return true;
	// this Pibbi's own files are read where it runs from
	const dir = basename(repo).toLowerCase() === "pibbi" ? ROOT : checkoutOf(repo);
	return !dir || (carried(repo, dir)?.has(file.toLowerCase()) ?? true);
}

/** Whether a small fix's edits still stand in the repo's checkout here. */
export const editsStand = (edits: Edit[], repo: string): boolean => verified(edits, checkoutOf(repo));

/** The proposal as a fix of the retro's own; undefined when it needs a card. */
export function ownFix(proposal: Record<string, unknown>, repo: string, fromCard: boolean): OwnFix | undefined {
	const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const kind = text(proposal.own);
	const edits = kind === "small" ? editsOf(proposal.edits) : undefined;
	const files = edits ? edits.map((e) => e.file) : Array.isArray(proposal.files) ? proposal.files.map(text).filter(Boolean) : [];
	const [what, fix] = [text(proposal.what), text(proposal.fix)];
	if ((kind !== "small" && kind !== "urgent") || fromCard || !files.length) return undefined;
	if (text(proposal.loosens) || text(proposal.cost) || text(proposal.remove)) return undefined;
	if (kind === "small" ? !edits || !editsStand(edits, repo) : NEEDS_YES_TEXT.test([proposal.title, what, proposal.cause, fix].map(text).join("\n"))) return undefined;
	return files.some((file) => barred(repo, file)) ? undefined : { kind, what, fix, files, edits };
}

/** Whether an urgent fix may not be filed: the day's two are filed, or this one was tried before. */
export function urgentBarred(ledger: Ledger, title: string, keys: string[], now: number): boolean {
	const before = ledger.urgent ?? [];
	const tried = before.some((u) => u.title.toLowerCase() === title.toLowerCase() || u.keys.some((k) => keys.includes(k)));
	return tried || before.filter((u) => now - u.at < DAY).length >= URGENT_A_DAY;
}

type Forge = (args: string[], options?: { input?: string }) => string;

/** A label that is already there is fine. */
export function createLabel(forge: Forge, repo: string, label: string): void {
	try {
		forge(["label", "create", label, "-R", repo]);
	} catch {
		// it exists; a real failure shows at the label's use
	}
}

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
export function fileOwn(ledger: Ledger, change: { title: string; repo: string; body: string }, own: OwnFix, forge: Forge, now: number): { issue: number; url: string } {
	const { repo } = change;
	const open = own.kind === "small" ? gathering(ledger, repo, forge) : undefined;
	if (open) {
		forge(["issue", "edit", String(open.issue), "-R", repo, "--body-file", "-"], { input: `${open.body}\n\n---\n\n# Also: ${change.title}\n\n${change.body}` });
		return { issue: open.issue, url: `#${open.issue} of ${repo}` };
	}
	const title = own.kind === "small" ? SMALL_TITLE : change.title;
	createLabel(forge, repo, "ready-for-agent");
	const url = forge(["issue", "create", "-R", repo, "--title", title, "--label", "ready-for-agent", "--body-file", "-"], { input: `${change.body}\n\n${BOUNDS}` });
	const issue = Number(url.split("/").pop());
	approve(repo, issue);
	if (own.kind === "urgent") addMark(marksFile(), repo, issue, new Date(now));
	return { issue, url };
}

/** Tells herr-nilsson, who tells the user. A mail that fails is only said: the fix is filed and on the next card. */
export function tellUrgent(to: string, own: OwnFix, url: string): void {
	const one = (text: string) => text.replace(/\s+/g, " ");
	const text = `from retro: urgent fix: found: ${one(own.what)} Changing, without asking: ${one(own.fix)} Undo: close ${url} before it is built, or revert the PR that closes it.`;
	const sent = spawnSync(MAIL, ["send", to, text], { encoding: "utf8", env: { ...process.env, MAIL_FROM_CODE: "1" }, timeout: 60_000 });
	if (sent.status !== 0) console.error(`retro-check: ${to} was not told of ${url}: ${sent.stderr || sent.error?.message}`);
}
