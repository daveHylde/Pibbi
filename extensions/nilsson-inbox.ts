/**
 * Any herdr agent session's inbox: mail for this pane arrives as a user message, never in the input field.
 *
 * `herdr agent prompt` types a message into the target pane's input field, so a report reaching a session while the
 * user writes there would be submitted along with their half-written text. Instead code (the merge train,
 * tingfinn), herr-nilsson and other sessions drop messages into a mailbox with herr-nilsson's `mail.sh send`, which the
 * receiver claimed for its pane (`mail.sh claim <name>`, any herdr agent name). Inside herdr, this extension checks
 * every second for mailboxes whose `pane` is this one, and once the session is idle with nothing queued, hands it
 * their messages (oldest first) in one user message. Mail for a busy session waits in its mailbox: pi puts what it has
 * queued in the input field on an interrupt or the dequeue key. Only a message starting `urgent:` or `incident:`
 * (after any `from <name>: `) reaches a working session: it is added to the next tool result, which queues nothing.
 * So does a `withdraw q<n>: <reason>`, urgent or not, when an open ask_user_question card carries that id: every card
 * the mail names closes at once through its answer channel, each result says who withdrew its question and why, and the
 * first also carries the rest of the mail. A `withdraw all: <reason>` (from code, mail.sh) closes every open card the
 * same way, with any id or none.
 *
 * Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` and tmp/, new/, cur/, read/ (the last two are mail.sh's). A message
 * stays in new/ until the session has received it (send-when-idle.ts) and is then removed: one refused, or in flight
 * when the session closes, is delivered later or by the next session. While in flight it is named `.seen`, not `.msg`,
 * so a withdrawal cannot cut it (mail.sh, Withdrawing); a refused one gets its name back. Headless sessions (subagents,
 * `pi -p`) share the pane of the session that started them and are left alone.
 *
 * Compaction: a compacting session is not idle, so mail waits for it too. A compaction may also drop the long skill or
 * prompt text a session started from, so after each one, every herr-nilsson-* mailbox this pane reads gets a reminder
 * to re-read its skill and the ledger. In any other pane, an implementation session (its branch holds a kickoff naming
 * herr-nilsson, `started by [the dispatcher for] herr-nilsson-<repo>`) gets one short reminder to re-read what its
 * kickoff names and its worktree's RESUME.md; every other session gets none. Reminders are delivered with the mail once
 * idle and kept until received: a session starting with no reminder received since its last compaction sets them again. An
 * idle pane is otherwise woken only by mail and that reminder.
 *
 * No handoff at a context size: every session compacts (context-nudge.ts).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ASK_USER_ANSWER_EVENT, ASK_USER_ANSWER_RESULT_EVENT, type AskUserAnswerEventPayload, type AskUserAnswerResultEventPayload } from "../vendor/rpiv-ask-user-question/events.ts";
import { trackedSend } from "./send-when-idle.ts";
import { recordGuard } from "./usage-stats.ts";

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

/** The waiting messages of one mailbox, oldest first, left where they are; `mail.sh take` may remove one meanwhile. */
export function waiting(dir: string): { file: string; text: string }[] {
	let files: string[];
	try {
		files = fs.readdirSync(path.join(dir, "new")).sort();
	} catch {
		return [];
	}
	return files.flatMap((f) => {
		const file = path.join(dir, "new", f);
		try {
			return [{ file, text: fs.readFileSync(file, "utf8") }];
		} catch {
			return [];
		}
	});
}

/**
 * Take a waiting message for delivery: rename it to `.seen`, so a withdrawal (mail.sh, which cuts only `.msg` files)
 * cannot remove it any more and is sent after it instead. None when another reader or a withdrawal holds it. `fresh`:
 * this call renamed it, so only its caller may give it back (after a reload the old instance may still hold it).
 */
function claim(mail: { file: string; text: string }): { file: string; text: string; fresh?: boolean }[] {
	const file = mail.file.replace(/\.msg$/, ".seen");
	try {
		fs.renameSync(mail.file, file);
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : [mail];
	}
	try {
		return [{ file, text: fs.readFileSync(file, "utf8"), fresh: file !== mail.file }];
	} catch {
		return [];
	}
}

/** Give back messages the session did not receive: unread again, so a withdrawal can remove them. */
function unclaim(mail: { file: string; fresh?: boolean }[]) {
	for (const { file, fresh } of mail) {
		if (!fresh) continue;
		try {
			fs.renameSync(file, file.replace(/\.seen$/, ".msg"));
		} catch {} // taken or gone meanwhile
	}
}

/** How every after-compaction reminder starts: a user message starting with it shows one arrived. */
const REREAD = "Compacted: re-read";

const URGENT = /^(from [^:\n]+: )?(urgent|incident):/i;

/** The start of an item in a mail (mail.sh's `item`): herr-nilsson batches several into one. */
const ITEM = /^(?:- )?(?:from ([^:\n]+): *)?(?:(?:urgent|incident): *)?(?:(?:decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi]\d+:|withdraw all:|(?:decide|stuck|waiting|ask the user|decided|instruction|user asks|progress):)/gim;

/** The withdrawals a mail holds, each with its sender and reason, and the whole mail when it says more. */
function withdrawals(text: string) {
	const items = [...text.matchAll(ITEM)];
	return items.flatMap((item, i) => {
		const id = /withdraw (q\d+|all):$/i.exec(item[0])?.[1].toLowerCase();
		if (!id) return [];
		const by = item[1] ?? /^from ([^:\n]+):/i.exec(text)?.[1] ?? "its sender";
		const reason = text.slice(item.index + item[0].length, items[i + 1]?.index).trim().replace(/\s+/g, " ");
		const more = items.length > 1 || item.index > 0;
		return [{ id, withdrawn: { by, reason, ...(more ? { mail: text } : {}) } }];
	});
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
	const reminder = `${REREAD} \`${path.join(skills, role, "SKILL.md")}\` (you are ${name}), the standing orders \`${ledger.replace(/\.md$/, ".orders.md")}\` and the ledger \`${ledger}\`, then continue.`;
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

/** The text of a session entry's user message, else "". */
function userText(entry: any): string {
	const m = entry?.type === "message" ? entry.message : undefined;
	if (m?.role !== "user") return "";
	return typeof m.content === "string" ? m.content : m.content.map((p: { text?: string }) => p.text ?? "").join("\n");
}

const WORKER_REMINDER = `${REREAD} the skill or prompt your kickoff names, its standing orders and your worktree's RESUME.md, then continue.`;

/** Whether the branch holds a kickoff's `started by [the dispatcher for] herr-nilsson-<repo>`: an implementation session. */
const isImplementation = (branch: unknown[]) =>
	branch.some((e) => /started by (?:the dispatcher for )?herr-nilsson-[\w.-]*\w/.test(userText(e)));

// Delivered but not removable: never sent again, also not by the instance a reload brings.
const unremoved: Set<string> = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.unremoved-mail")] ??= new Set<string>()) as Set<string>;

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	let timer: ReturnType<typeof setInterval> | undefined;
	let reminders: string[] = [];
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	const send = trackedSend(pi);
	let sending = false;
	// Urgent mail and a card's withdrawal in a tool result, by call id, until the session has that result.
	const carried = new Map<string, { file: string; fresh?: boolean }[]>();
	const undelivered = () => (pane ? mailboxesFor(root, pane).flatMap(waiting).filter((m) => !unremoved.has(m.file)) : []);
	const remove = (files: string[]) => {
		for (const file of files) {
			try {
				fs.rmSync(file, { force: true });
			} catch {
				unremoved.add(file);
			}
		}
	};
	// What a listener (the wizard) says about a withdrawal no card took, by mail: delivered with it.
	const notes = new Map<string, string>();
	const stem = (file: string) => file.replace(/\.(msg|seen)$/, "");
	const body = (m: { file: string; text: string }) => [m.text, notes.get(stem(m.file))].filter(Boolean).join("\n\n");
	let verdict: AskUserAnswerResultEventPayload | undefined;
	pi.events.on(ASK_USER_ANSWER_RESULT_EVENT, (v) => {
		verdict = v as AskUserAnswerResultEventPayload;
	});
	const carry = (callId: string, mail: { file: string; fresh?: boolean }[]) => carried.set(callId, [...(carried.get(callId) ?? []), ...mail]);
	// An open card keeps the session busy, so a withdrawal goes to the card with its id at once, as that card's result.
	// One no card takes (another id, none, answered meanwhile) stays unread, delivered like any mail.
	const closeCards = () => {
		for (const unread of undelivered()) {
			if (!unread.file.endsWith(".msg")) continue;
			const found = withdrawals(unread.text);
			if (!found.length) continue;
			const [mail] = claim(unread);
			if (!mail) continue;
			// Every card it names closes. The first carries the mail and its file, so the rest reaches the session once.
			let taken = false;
			for (const { id, withdrawn: { mail: rest, ...who } } of found) {
				// `all` is emitted until refused: each event closes one card.
				let closed: boolean;
				do {
					verdict = undefined;
					const event: AskUserAnswerEventPayload = { id, withdrawn: taken ? who : { ...who, mail: rest }, requestId: mail.file };
					pi.events.emit(ASK_USER_ANSWER_EVENT, event);
					const { ok, requestId, toolCallId } = (verdict ?? {}) as Partial<AskUserAnswerResultEventPayload>;
					closed = !!ok && requestId === mail.file;
					if (!closed) {
						if (event.note) notes.set(stem(mail.file), event.note);
						break;
					}
					if (!taken) {
						carry(toolCallId!, [mail]);
						recordGuard(pi, "nilsson-mail");
					}
					taken = true;
				} while (id === "all");
			}
			if (!taken) unclaim([mail]);
		}
	};
	pi.on("tool_result", (event, ctx) => {
		// A call made by another tool has no result of its own in the session.
		if (!ctx.hasUI || !timer || event.parentToolCallId) return;
		closeCards(); // an urgent withdrawal is announced before it is read
		// What goes with a mail this card's result already holds.
		const noted = (carried.get(event.toolCallId) ?? []).flatMap((m) => notes.get(stem(m.file)) ?? []);
		const taken = new Set([...carried.values()].flat().map((m) => m.file));
		const mail = undelivered().filter((m) => URGENT.test(m.text) && !taken.has(m.file)).flatMap(claim);
		if (!mail.length && !noted.length) return;
		carry(event.toolCallId, mail);
		const text = [...noted, ...(mail.length ? ["Mail that arrived while you worked:", ...mail.map(body)] : [])].join("\n\n");
		recordGuard(pi, "nilsson-mail");
		return { content: [...event.content, { type: "text" as const, text }] };
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "toolResult") return;
		remove((carried.get(event.message.toolCallId) ?? []).map((m) => m.file));
		carried.delete(event.message.toolCallId);
	});
	const remind = (branch: unknown[]) => {
		if (!pane) return;
		reminders = mailboxesFor(root, pane)
			.map((dir) => roleReminder(path.basename(dir), env))
			.filter((r): r is string => r !== undefined);
		if (!reminders.length && isImplementation(branch)) reminders = [WORKER_REMINDER];
	};
	pi.on("session_start", (_e, ctx) => {
		if (!pane || !ctx.hasUI || timer) return;
		// A restart loses a reminder not yet received: only a user message starting with one, after the last compaction, shows
		// it arrived. Another, such as the user's own prompt, can be appended before the reminder is sent.
		const branch: any[] = ctx.sessionManager.getBranch();
		const compacted = branch.findLastIndex((e) => e.type === "compaction");
		if (compacted >= 0 && !branch.slice(compacted + 1).some((e) => userText(e).startsWith(REREAD))) remind(branch);
		timer = setInterval(() => {
			closeCards();
			// Never queue in a busy session: pi puts its queue in the input field on an interrupt (#461).
			if (sending || !ctx.isIdle() || ctx.hasPendingMessages()) return;
			const mail = undelivered().flatMap(claim);
			const due = [...reminders];
			const text = [...due, ...mail.map(body)].join("\n\n");
			if (!text) return;
			sending = true;
			send(text, undefined, (outcome) => {
				sending = false;
				if (outcome !== "received") return unclaim(mail);
				reminders = reminders.filter((r) => !due.includes(r));
				if (mail.length) recordGuard(pi, "nilsson-mail");
				if (due.length) recordGuard(pi, "reread-reminder");
				remove(mail.map((m) => m.file));
			});
		}, opts.intervalMs ?? 1000);
		timer.unref();
	});
	// restart-quit is about to quit pi: mail taken now would die with it, so it waits for the next process.
	pi.events.on("pibbi:quitting", () => clearInterval(timer));
	pi.on("session_compact", (_e, ctx) => {
		if (timer) remind(ctx.sessionManager.getBranch());
	});
	pi.on("agent_settled", () => {
		unclaim([...carried.values()].flat());
		carried.clear(); // a result the run never recorded leaves its mail for the idle delivery
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
