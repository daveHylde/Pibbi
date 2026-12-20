/**
 * herr-nilsson's and lille-gubben's inboxes: mail for this pane arrives as a queued user message, never typed into the
 * editor.
 *
 * `herdr agent prompt` types a message into the target pane's input field, so a report reaching herr-nilsson while the
 * user writes there would be submitted along with their half-written text. Instead workers, the merge train, wizards,
 * tingfinn and the two of them drop messages into a mailbox with herr-nilsson's `mail.sh send`, which the receiver
 * claimed for its pane (`mail.sh claim`). Inside herdr, this extension checks every second for mailboxes whose `pane`
 * is this one, takes their messages (oldest first) and hands them to the session in one user message: a new turn when
 * idle, a follow-up when the agent is working. The editor is left alone.
 *
 * Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` and tmp/, new/, cur/; a message
 * is taken by renaming it from new/ into cur/, so a message is never delivered twice. Headless sessions (subagents,
 * `pi -p`) share the pane of the session that started them and are left alone.
 *
 * Compaction: Pi refuses any prompt, follow-ups included, while it compacts, so mail stays in its mailbox from
 * `session_before_compact` until the compaction ends (or the session is idle again). A compaction may also drop the
 * long skill text an orchestrator started from, so after each one, every herr-nilsson-* or lille-gubben-* mailbox this
 * pane reads gets a reminder to re-read its skill and the ledger, delivered with the mail.
 *
 * Drive wake: lille-gubben wakes only on a message, so a quiet org would never re-check its sessions or start work
 * the machine has room for. A pane reading a lille-gubben-* mailbox that has sat idle for DRIVE_EVERY_MS (10 minutes)
 * gets a `drive:` message, so it runs a Drive pass at least that often.
 *
 * Handoff: an orchestrator mostly routes mail, so it should run small. Once a run settles (not after Esc, nothing
 * queued) in a pane reading a herr-nilsson-* or lille-gubben-* mailbox at ORCHESTRATOR_HANDOFF_AT (40k) context or
 * more, the session is told to see the ledger written and hand off to a fresh one in its pane; again only after
 * another HANDOFF_STEP (10k) without a handoff. Workers hand off at ~130k by their prompt, not here.
 */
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

/** Take the waiting messages of one mailbox, oldest first; a message another reader took first is skipped. */
export function take(dir: string): string[] {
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
export function collect(root: string, pane: string): string | undefined {
	const msgs = mailboxesFor(root, pane).flatMap(take);
	return msgs.length ? msgs.join("\n\n") : undefined;
}

/** Pibbi's skills folder, beside this extension's. */
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi");

/** The roles whose sessions run from a long skill and keep their state in the ledger. */
const ROLES = ["herr-nilsson", "lille-gubben"];

/**
 * The after-compaction reminder for mailbox `name`: re-read the role's skill and the repo's ledger. undefined for a
 * mailbox that is no herr-nilsson-<repo> or lille-gubben-<repo>. The ledger is the agent dir's
 * herr-nilsson/<owner>_<repo>.md for that repo, else named by its pattern.
 */
export function roleReminder(name: string, env: NodeJS.ProcessEnv = process.env, skills = SKILLS): string | undefined {
	const role = ROLES.find((r) => name.startsWith(`${r}-`));
	if (!role) return undefined;
	const repo = name.slice(role.length + 1);
	const dir = path.join(env.PI_CODING_AGENT_DIR || path.join(env.HOME || os.homedir(), ".pi/agent"), "herr-nilsson");
	let ledger = path.join(dir, "<owner_repo>.md");
	try {
		const hit = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(`_${repo}.md`));
		if (hit) ledger = path.join(dir, hit);
	} catch {
		// no ledger yet: name its pattern
	}
	return `Compacted: re-read \`${path.join(skills, role, "SKILL.md")}\` (you are ${name}) and the ledger \`${ledger}\`, then continue.`;
}

/** Context size at which an orchestrator (herr-nilsson, lille-gubben) is told to hand off. */
export const ORCHESTRATOR_HANDOFF_AT = 40_000;

/** Growth since the last handoff prompt before the next one. */
const HANDOFF_STEP = 10_000;

/** The prompt telling orchestrator `name` (its mailbox) at `tokens` context to hand off. */
export function handoffPrompt(name: string, tokens: number): string {
	const role = ROLES.find((r) => name.startsWith(`${r}-`));
	const ledger = role === "lille-gubben" ? "Write the ledger now" : "The ledger is lille-gubben's: mail it now whatever the ledger lacks";
	return `Context at ~${Math.round(tokens / 1000)}k, past the orchestrator's 40k handoff point. ${ledger}, then hand off to a fresh ${role} in this pane (\`auto-handoff\` skill, \`handoff_session\`) with the ledger as its brief.`;
}

/**
 * The handoff prompt due for a pane reading mailboxes `names` at `tokens` context, last prompted at `promptedAt`;
 * undefined when the pane holds no orchestrator mailbox, is below ORCHESTRATOR_HANDOFF_AT, or has not grown
 * HANDOFF_STEP since the last prompt.
 */
export function handoffDue(names: string[], tokens: number, promptedAt?: number): string | undefined {
	const name = names.find((n) => ROLES.some((r) => n.startsWith(`${r}-`)));
	if (!name || tokens < ORCHESTRATOR_HANDOFF_AT || tokens < (promptedAt ?? 0) + HANDOFF_STEP) return undefined;
	return handoffPrompt(name, tokens);
}

/** How long a lille-gubben pane may sit idle before it is woken for a Drive pass. */
export const DRIVE_EVERY_MS = 10 * 60_000;

/** The wake message a lille-gubben pane gets after DRIVE_EVERY_MS idle. */
export const DRIVE_WAKE =
	"drive: no message for 10 minutes. Run a Drive pass (lille-gubben § 3. Drive): capacity.sh, then nothing stuck, stale or idle; start what capacity allows.";

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; driveEveryMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	const driveEvery = opts.driveEveryMs ?? DRIVE_EVERY_MS;
	let lastBusy = Date.now();
	let timer: ReturnType<typeof setInterval> | undefined;
	let compacting = false;
	let reminders: string[] = [];
	let promptedAt: number | undefined; // context size of the last handoff prompt
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	pi.on("session_start", (_e, ctx) => {
		promptedAt = undefined;
		if (!pane || !ctx.hasUI || timer) return;
		timer = setInterval(() => {
			if (ctx.isIdle()) compacting = false; // a compaction that ended without its event
			if (compacting) return;
			const text = [...reminders, collect(root, pane)].filter(Boolean).join("\n\n");
			reminders = [];
			if (text) pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
			if (text || !ctx.isIdle()) {
				lastBusy = Date.now();
			} else if (Date.now() - lastBusy >= driveEvery && mailboxesFor(root, pane).some((dir) => path.basename(dir).startsWith("lille-gubben-"))) {
				lastBusy = Date.now();
				pi.sendUserMessage(DRIVE_WAKE);
			}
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
				const tokens = reportedTokens(ctx.sessionManager.getBranch() as never) ?? ctx.getContextUsage()?.tokens ?? 0;
				const text = handoffDue(mailboxesFor(root, pane).map((dir) => path.basename(dir)), tokens, promptedAt);
				if (!text) return;
				promptedAt = tokens;
				pi.sendUserMessage(text);
			} catch {} // session replaced meanwhile (handoff): its ctx is stale
		}, 0);
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
