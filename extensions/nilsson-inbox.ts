/**
 * Any herdr agent session's inbox: mail for this pane arrives as a queued user message, never typed into the editor.
 *
 * `herdr agent prompt` types a message into the target pane's input field, so a report reaching a session while the
 * user writes there would be submitted along with their half-written text. Instead code (the merge train,
 * tingfinn), herr-nilsson and other sessions drop messages into a mailbox with herr-nilsson's `mail.sh send`, which the
 * receiver claimed for its pane (`mail.sh claim <name>`, any herdr agent name). Inside herdr, this extension checks
 * every second for mailboxes whose `pane` is this one, takes their messages (oldest first) and hands them to the
 * session in one user message: a new turn when idle. While the agent works, mail stays in the mailbox until its turn
 * ends; only a message starting `urgent:` or `incident:` (after any `from <name>: `) arrives at once, as a steer. The
 * editor is left alone.
 *
 * Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` and tmp/, new/, cur/; a message
 * is taken by renaming it from new/ into cur/, so a message is never delivered twice. Headless sessions (subagents,
 * `pi -p`) share the pane of the session that started them and are left alone.
 *
 * Compaction: Pi refuses any prompt, follow-ups included, while it compacts, so mail stays in its mailbox from
 * `session_before_compact` until the compaction ends (or the session is idle again). A compaction may also drop the
 * long skill text herr-nilsson started from, so after each one, every herr-nilsson-* mailbox this pane reads gets a
 * reminder to re-read its skill and the ledger, delivered with the mail. Other mailboxes get no reminder. An idle pane
 * is never woken: only mail starts a turn.
 *
 * Handoff: herr-nilsson has no handoff threshold: it relies on compaction and the reminder above, and a pane reading
 * a herr-nilsson-* mailbox is never prompted. An implementation session (its branch holds a kickoff naming
 * herr-nilsson, `started by [the dispatcher for] herr-nilsson-<repo>`) is prompted once a run settles (not after Esc,
 * nothing queued) past WORKER_HANDOFF_AT (130k), again after each further HANDOFF_STEP (10k), never forced. A session
 * whose first settle is already past its point only records the size; a new session or a compaction restarts the count.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { reportedTokens } from "./context-nudge-lib.ts";

/** The folder holding every mailbox. */
export function mailRoot(env: NodeJS.ProcessEnv = process.env): string {
	const state = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state");
	return path.join(state, "herr-nilsson", "mail");
}

/** The mailboxes under root whose reader is pane. */
export function mailboxesFor(root: string, pane: string): string[] {
	let names: string[];
	try {
		names = fs.readdirSync(root);
	} catch {
		return [];
	}
	return names
		.map((n) => path.join(root, n))
		.filter((dir) => {
			try {
				return fs.readFileSync(path.join(dir, "pane"), "utf8").trim() === pane;
			} catch {
				return false;
			}
		});
}

/** Whether this pane reads a herr-nilsson-<repo> mailbox, i.e. is herr-nilsson. */
export function readsNilssonMail(env: NodeJS.ProcessEnv = process.env): boolean {
	const pane = env.HERDR_PANE_ID;
	return !!pane && mailboxesFor(mailRoot(env), pane).some((dir) => path.basename(dir).startsWith("herr-nilsson-"));
}

const URGENT = /^(from [^:\n]+: )?(urgent|incident):/i;

/** Take the waiting messages of one mailbox, oldest first, all or only the urgent; a message another reader took first is skipped. */
export function take(dir: string, urgentOnly = false): string[] {
	let files: string[];
	try {
		files = fs.readdirSync(path.join(dir, "new")).sort();
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const f of files) {
		const cur = path.join(dir, "cur", f);
		try {
			if (urgentOnly && !URGENT.test(fs.readFileSync(path.join(dir, "new", f), "utf8"))) continue;
			fs.renameSync(path.join(dir, "new", f), cur);
		} catch {
			continue;
		}
		out.push(fs.readFileSync(cur, "utf8"));
		fs.rmSync(cur, { force: true });
	}
	return out;
}

/** All mail waiting for pane, as one message (blank line between messages), or undefined when there is none. */
export function collect(root: string, pane: string, urgentOnly = false): string | undefined {
	const msgs = mailboxesFor(root, pane).flatMap((dir) => take(dir, urgentOnly));
	return msgs.length ? msgs.join("\n\n") : undefined;
}

/** Pibbi's skills folder, beside this extension's. */
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi");

/**
 * The after-compaction reminder for mailbox `name`: re-read herr-nilsson's skill, the standing orders and the repo's
 * ledger. undefined for a mailbox that is no herr-nilsson-<repo>. The ledger is the agent dir's
 * herr-nilsson/<owner>_<repo>.md for that repo, else named by its pattern; the orders are <owner>_<repo>.orders.md beside it.
 * What pages.sh finds wrong with either (over its limit, a rule past its end date) comes with it.
 */
export function roleReminder(name: string, env: NodeJS.ProcessEnv = process.env, skills = SKILLS): string | undefined {
	const role = "herr-nilsson";
	if (!name.startsWith(`${role}-`)) return undefined;
	const found = ledgerPath(name.slice(role.length + 1), env);
	const ledger = found ?? path.join(ledgerDir(env), "<owner_repo>.md");
	const problems = found && pageProblems(found.replace(/\.md$/, ""));
	const reminder = `Compacted: re-read \`${path.join(skills, role, "SKILL.md")}\` (you are ${name}), the standing orders \`${ledger.replace(/\.md$/, ".orders.md")}\` and the ledger \`${ledger}\`, then continue.`;
	return problems ? `${reminder}\n\n${problems}` : reminder;
}

/** What pages.sh finds wrong with the ledger and standing orders at `base` (their path without `.md`), else undefined. */
export function pageProblems(base: string): string | undefined {
	const run = spawnSync("bash", [path.join(SKILLS, "herr-nilsson/pages.sh"), "check", base], { encoding: "utf8", timeout: 10_000 });
	if (run.status === 0) return undefined;
	const found = (run.stdout || run.stderr || String(run.error ?? "no output")).trim();
	return `pages.sh check (put it right now, herr-nilsson's orders.md, Short pages):\n${found}`;
}

/** The agent dir's herr-nilsson folder, holding every repo's ledger. */
export function ledgerDir(env: NodeJS.ProcessEnv): string {
	return path.join(env.PI_CODING_AGENT_DIR || path.join(env.HOME || os.homedir(), ".pi/agent"), "herr-nilsson");
}

/** The ledger of `repo` (lowercased, as in a mailbox name), or undefined when it has none yet. */
export function ledgerPath(repo: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	const dir = ledgerDir(env);
	try {
		const hit = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(`_${repo}.md`));
		return hit && path.join(dir, hit);
	} catch {
		return undefined;
	}
}

/** Context size at which an implementation session reporting to herr-nilsson is told to hand off. */
export const WORKER_HANDOFF_AT = 130_000;

/** Growth since the last handoff prompt before the next one. */
const HANDOFF_STEP = 10_000;

/** The prompt telling an implementation session whose kickoff says `started` (`started by … herr-nilsson-<repo>`) to hand off. */
export function workerHandoffPrompt(started: string, tokens: number): string {
	return `Context at ~${Math.round(tokens / 1000)}k, past the implementation session's 130k handoff point. At your next natural stop, hand off to a fresh session (\`auto-handoff\` skill) with RESUME.md as its brief, keeping the kickoff line verbatim in the brief and \`${started}\` in the focus.`;
}

/** The text of a session entry's user message, else "". */
function userText(entry: any): string {
	const m = entry?.type === "message" ? entry.message : undefined;
	if (m?.role !== "user") return "";
	return typeof m.content === "string" ? m.content : m.content.map((p: { text?: string }) => p.text ?? "").join("\n");
}

/** The kickoff's `started by [the dispatcher for] herr-nilsson-<repo>` on the branch: an implementation session. */
function kickoffSender(branch: unknown[]): string | undefined {
	for (const entry of branch) {
		const hit = /started by (?:the dispatcher for )?herr-nilsson-[\w.-]*\w/.exec(userText(entry));
		if (hit) return hit[0];
	}
	return undefined;
}

/** Whether the branch shows a handoff_session call that queued the handoff. */
const handedOff = (branch: unknown[]) =>
	branch.some((e: any) => e?.type === "message" && e.message?.role === "toolResult" && e.message.toolName === "handoff_session" && e.message.details?.handedOff);

/**
 * One session's handoff watch: whether it has settled once, and the context size of its last prompt (or of a first
 * settle already past the point).
 */
export type HandoffWatch = { settled?: boolean; last?: number };

/**
 * What a settle at `tokens` context sends, in a pane reading mailboxes `names` whose session branch is `branch`; it
 * updates `watch`. An implementation session (a kickoff naming herr-nilsson on its branch) past WORKER_HANDOFF_AT is
 * prompted, again after each HANDOFF_STEP; a herr-nilsson pane never is (no handoff threshold: compaction). A session's
 * first settle already past its point only records the size, so a fresh one starting big gets HANDOFF_STEP first.
 * undefined: nothing due.
 */
export function handoffDue(
	watch: HandoffWatch,
	names: string[],
	branch: unknown[],
	tokens: number,
): { text: string } | undefined {
	const sender = names.some((n) => n.startsWith("herr-nilsson-")) ? undefined : kickoffSender(branch);
	const first = !watch.settled;
	watch.settled = true;
	if (!sender || tokens < WORKER_HANDOFF_AT || handedOff(branch)) return undefined;
	if (first) {
		watch.last = tokens;
		return undefined;
	}
	if (tokens < (watch.last ?? 0) + HANDOFF_STEP) return undefined;
	watch.last = tokens;
	return { text: workerHandoffPrompt(sender, tokens) };
}

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	let timer: ReturnType<typeof setInterval> | undefined;
	let compacting = false;
	let reminders: string[] = [];
	let watch: HandoffWatch = {};
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	pi.on("session_start", (_e, ctx) => {
		watch = {};
		if (!pane || !ctx.hasUI || timer) return;
		timer = setInterval(() => {
			if (ctx.isIdle()) compacting = false; // a compaction that ended without its event
			if (compacting) return;
			const idle = ctx.isIdle();
			const mail = collect(root, pane, !idle);
			const text = [...reminders, idle ? mail : undefined].filter(Boolean).join("\n\n");
			reminders = [];
			if (text) pi.sendUserMessage(text, idle ? undefined : { deliverAs: "followUp" });
			if (mail && !idle) pi.sendUserMessage(mail, { deliverAs: "steer" });
		}, opts.intervalMs ?? 1000);
		timer.unref();
	});
	pi.on("session_before_compact", () => {
		compacting = true;
	});
	pi.on("session_compact_failed", () => {
		compacting = false;
	});
	pi.on("session_compact", () => {
		compacting = false;
		watch = {};
		if (!pane || !timer) return;
		reminders = mailboxesFor(root, pane)
			.map((dir) => roleReminder(path.basename(dir), env))
			.filter((r): r is string => r !== undefined);
	});
	// Deferred past the other settle handlers, like context-nudge's compaction: a run they start wins.
	pi.on("agent_settled", (event, ctx) => {
		if (event.aborted || !pane || !ctx.hasUI) return;
		setTimeout(() => {
			try {
				if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
				const branch = ctx.sessionManager.getBranch();
				const tokens = reportedTokens(branch as never) ?? ctx.getContextUsage()?.tokens ?? 0;
				const due = handoffDue(watch, mailboxesFor(root, pane).map((dir) => path.basename(dir)), branch, tokens);
				if (due) pi.sendUserMessage(due.text);
			} catch {} // session replaced meanwhile (handoff): its ctx is stale
		}, 0);
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
