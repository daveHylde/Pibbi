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
 * So does a `withdraw q<n>: <reason>`, urgent or not, when the open ask_user_question card carries that id: the card
 * closes at once through its answer channel, and its result says who withdrew it and why.
 *
 * Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` and tmp/, new/, cur/. A message
 * stays in new/ until the session has received it (send-when-idle.ts) and is then removed: one refused, or in flight
 * when the session closes, is delivered later or by the next session. While in flight it is named `.seen`, not `.msg`,
 * so a withdrawal cannot cut it (mail.sh, Withdrawing); a refused one gets its name back. Headless sessions (subagents,
 * `pi -p`) share the pane of the session that started them and are left alone.
 *
 * Compaction: a compacting session is not idle, so mail waits for it too. A compaction may also drop the long skill
 * text herr-nilsson started from, so after each one, every herr-nilsson-* mailbox this pane reads gets a reminder to
 * re-read its skill and the ledger, delivered with the mail once idle and kept until received. Other mailboxes get no reminder. An idle pane
 * is otherwise woken only by mail and that reminder.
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
import { ASK_USER_ANSWER_EVENT, ASK_USER_ANSWER_RESULT_EVENT, type AskUserAnswerResultEventPayload } from "../vendor/rpiv-ask-user-question/events.ts";
import { reportedTokens } from "./context-nudge-lib.ts";
import { idleSender, trackedSend } from "./send-when-idle.ts";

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

const URGENT = /^(from [^:\n]+: )?(urgent|incident):/i;

/** The start of an item in a mail (mail.sh's `item`): herr-nilsson batches several into one. */
const ITEM = /^(?:- )?(?:from ([^:\n]+): *)?(?:(?:urgent|incident): *)?(?:(?:decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi]\d+:|decided:|instruction:|user asks:|progress:)/gim;

/** The withdrawals a mail holds, each with its sender and reason, and the whole mail when it says more. */
function withdrawals(text: string) {
	const items = [...text.matchAll(ITEM)];
	return items.flatMap((item, i) => {
		const id = /withdraw (q\d+):$/i.exec(item[0])?.[1].toLowerCase();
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

// Delivered but not removable: never sent again, also not by the instance a reload brings.
const unremoved: Set<string> = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.unremoved-mail")] ??= new Set<string>()) as Set<string>;

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	let timer: ReturnType<typeof setInterval> | undefined;
	let reminders: string[] = [];
	let watch: HandoffWatch = {};
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	const send = trackedSend(pi);
	// The handoff prompt goes through the same gate, so it cannot collide with mail in flight.
	const prompt = idleSender(pi);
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
			const taken = found.some((w) => {
				verdict = undefined;
				pi.events.emit(ASK_USER_ANSWER_EVENT, { ...w, requestId: mail.file });
				const { ok, requestId, toolCallId } = (verdict ?? {}) as Partial<AskUserAnswerResultEventPayload>;
				if (!ok || requestId !== mail.file) return false;
				carry(toolCallId!, [mail]);
				return true;
			});
			if (!taken) unclaim([mail]);
		}
	};
	pi.on("tool_result", (event, ctx) => {
		// A call made by another tool has no result of its own in the session.
		if (!ctx.hasUI || !timer || event.parentToolCallId) return;
		const taken = new Set([...carried.values()].flat().map((m) => m.file));
		const mail = undelivered().filter((m) => URGENT.test(m.text) && !taken.has(m.file)).flatMap(claim);
		if (!mail.length) return;
		carry(event.toolCallId, mail);
		const text = ["Mail that arrived while you worked:", ...mail.map((m) => m.text)].join("\n\n");
		return { content: [...event.content, { type: "text" as const, text }] };
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "toolResult") return;
		remove((carried.get(event.message.toolCallId) ?? []).map((m) => m.file));
		carried.delete(event.message.toolCallId);
	});
	pi.on("session_start", (_e, ctx) => {
		watch = {};
		if (!pane || !ctx.hasUI || timer) return;
		timer = setInterval(() => {
			closeCards();
			// Never queue in a busy session: pi puts its queue in the input field on an interrupt (#461).
			if (sending || !ctx.isIdle() || ctx.hasPendingMessages()) return;
			const mail = undelivered().flatMap(claim);
			const due = [...reminders];
			const text = [...due, ...mail.map((m) => m.text)].join("\n\n");
			if (!text) return;
			sending = true;
			send(text, undefined, (outcome) => {
				sending = false;
				if (outcome !== "received") return unclaim(mail);
				reminders = reminders.filter((r) => !due.includes(r));
				remove(mail.map((m) => m.file));
			});
		}, opts.intervalMs ?? 1000);
		timer.unref();
	});
	// restart-quit is about to quit pi: mail taken now would die with it, so it waits for the next process.
	pi.events.on("pibbi:quitting", () => clearInterval(timer));
	pi.on("session_compact", () => {
		watch = {};
		if (!pane || !timer) return;
		reminders = mailboxesFor(root, pane)
			.map((dir) => roleReminder(path.basename(dir), env))
			.filter((r): r is string => r !== undefined);
	});
	// Deferred past the other settle handlers, like context-nudge's compaction: a run they start wins.
	pi.on("agent_settled", (event, ctx) => {
		unclaim([...carried.values()].flat());
		carried.clear(); // a result the run never recorded leaves its mail for the idle delivery
		if (event.aborted || !pane || !ctx.hasUI) return;
		setTimeout(() => {
			try {
				if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
				const branch = ctx.sessionManager.getBranch();
				const tokens = reportedTokens(branch as never) ?? ctx.getContextUsage()?.tokens ?? 0;
				const due = handoffDue(watch, mailboxesFor(root, pane).map((dir) => path.basename(dir)), branch, tokens);
				if (due) prompt(ctx, due.text);
			} catch {} // session replaced meanwhile (handoff): its ctx is stale
		}, 0);
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
