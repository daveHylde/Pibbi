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
 * the machine has room for. When a pane reading a lille-gubben-* mailbox has sat idle for DRIVE_EVERY_MS (10 minutes),
 * this extension runs lille-gubben's drive-check.sh in the background (one at a time) instead of a model turn.
 * Unchanged (exit 1) restarts the idle clock and wakes no one, until the hourly heartbeat makes the check change. Any other exit wakes
 * the pane with a `drive:` message, so it runs a Drive pass: the check's output (what changed, or its error), or, when
 * it printed nothing (a crash, exit 127), that the drive check failed with its exit code and last stderr line.
 *
 * Handoff: an orchestrator mostly routes mail, so it should run small. Once a run settles (not after Esc, nothing
 * queued) in a pane reading a herr-nilsson-* or lille-gubben-* mailbox at ORCHESTRATOR_HANDOFF_AT (40k) context or
 * more, the session is told to see the ledger written and hand off to a fresh one in its pane, the ledger its brief.
 * Still past it at a later settle (the prompt ignored), the extension starts the handoff itself: `/handoff-to <ledger>`
 * with a focus naming the role (prompted again after another HANDOFF_STEP, 10k, while no ledger exists). An
 * implementation session (its branch holds lille-gubben's kickoff, `started by lille-gubben-<repo>`) is prompted past
 * WORKER_HANDOFF_AT (130k), again after each further 10k, never forced. A session whose first settle is already past
 * its point only records the size; a new session or a compaction restarts the count.
 */
import { execFile } from "node:child_process";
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
	const ledger = ledgerPath(name.slice(role.length + 1), env) ?? path.join(ledgerDir(env), "<owner_repo>.md");
	return `Compacted: re-read \`${path.join(skills, role, "SKILL.md")}\` (you are ${name}) and the ledger \`${ledger}\`, then continue.`;
}

/** The agent dir's herr-nilsson folder, holding every repo's ledger. */
function ledgerDir(env: NodeJS.ProcessEnv): string {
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

/** Context size at which an orchestrator (herr-nilsson, lille-gubben) is told to hand off. */
export const ORCHESTRATOR_HANDOFF_AT = 40_000;

/** Context size at which an implementation session lille-gubben started is told to hand off. */
export const WORKER_HANDOFF_AT = 130_000;

/** Growth since the last handoff prompt before the next one. */
const HANDOFF_STEP = 10_000;

/** The focus of orchestrator `name`'s successor: who it is and how it starts. */
export function handoffFocus(name: string, skills = SKILLS): string {
	const role = ROLES.find((r) => name.startsWith(`${r}-`))!;
	return `you are ${name}, started by a handoff: read \`${path.join(skills, role, "SKILL.md")}\` and carry on from the ledger (Start), reading only its open part`;
}

/** The prompt telling orchestrator `name` (its mailbox) at `tokens` context to hand off. */
export function handoffPrompt(name: string, tokens: number): string {
	const role = ROLES.find((r) => name.startsWith(`${r}-`));
	const ledger = role === "lille-gubben" ? "Write the ledger now" : "The ledger is lille-gubben's: mail it now whatever the ledger lacks";
	return `Context at ~${Math.round(tokens / 1000)}k, past the orchestrator's 40k handoff point. ${ledger}, then hand off to a fresh ${role} in this pane (\`auto-handoff\` skill, \`handoff_session\`) with the ledger as its brief and the focus "${handoffFocus(name)}". Still past it at your next settle, this pane hands off itself.`;
}

/** The prompt telling an implementation session `lille-gubben` (its kickoff's sender) started to hand off. */
export function workerHandoffPrompt(lilleGubben: string, tokens: number): string {
	return `Context at ~${Math.round(tokens / 1000)}k, past the implementation session's 130k handoff point. At your next natural stop, hand off to a fresh session (\`auto-handoff\` skill) with RESUME.md as its brief, keeping \`started by ${lilleGubben}\` verbatim in the brief and in the focus.`;
}

/** The text of a session entry's user message, else "". */
function userText(entry: any): string {
	const m = entry?.type === "message" ? entry.message : undefined;
	if (m?.role !== "user") return "";
	return typeof m.content === "string" ? m.content : m.content.map((p: { text?: string }) => p.text ?? "").join("\n");
}

/** The lille-gubben-<repo> whose kickoff (`started by lille-gubben-<repo>`) is on the branch: an implementation session. */
function kickoffSender(branch: unknown[]): string | undefined {
	for (const entry of branch) {
		const hit = /started by (lille-gubben-[\w.-]*\w)/.exec(userText(entry));
		if (hit) return hit[1];
	}
	return undefined;
}

/** Whether the branch shows a handoff_session call that queued the handoff. */
const handedOff = (branch: unknown[]) =>
	branch.some((e: any) => e?.type === "message" && e.message?.role === "toolResult" && e.message.toolName === "handoff_session" && e.message.details?.handedOff);

/**
 * One session's handoff watch: whether it has settled once, the context size of its last prompt (or of a first settle
 * already past the point), whether it was prompted, whether it was handed off.
 */
export type HandoffWatch = { settled?: boolean; last?: number; prompted?: boolean; forced?: boolean };

/**
 * What a settle at `tokens` context sends, in a pane reading mailboxes `names` whose session branch is `branch`; it
 * updates `watch`. An orchestrator (herr-nilsson-*, lille-gubben-*) past ORCHESTRATOR_HANDOFF_AT is prompted to hand
 * off; still past it at a later settle, its handoff starts as `/handoff-to <ledger> <focus>` (prompted again after
 * HANDOFF_STEP while no ledger exists). An implementation session (lille-gubben's kickoff on its branch) past
 * WORKER_HANDOFF_AT is prompted, again after each HANDOFF_STEP. A session's first settle already past its point only
 * records the size, so a fresh one starting big (a long ledger read) gets HANDOFF_STEP first. undefined: nothing due.
 */
export function handoffDue(
	watch: HandoffWatch,
	names: string[],
	branch: unknown[],
	tokens: number,
	env: NodeJS.ProcessEnv = process.env,
): { text: string; options?: { expandPromptTemplates: true } } | undefined {
	const name = names.find((n) => ROLES.some((r) => n.startsWith(`${r}-`)));
	const role = ROLES.find((r) => name?.startsWith(`${r}-`));
	const sender = name ? undefined : kickoffSender(branch);
	const point = name ? ORCHESTRATOR_HANDOFF_AT : sender ? WORKER_HANDOFF_AT : Infinity;
	const first = !watch.settled;
	watch.settled = true;
	if (tokens < point || watch.forced || handedOff(branch)) return undefined;
	if (first) {
		watch.last = tokens;
		return undefined;
	}
	const ledger = name && watch.prompted ? ledgerPath(name.slice(role!.length + 1), env) : undefined;
	if (ledger) {
		watch.forced = true;
		return { text: `/handoff-to ${ledger} ${handoffFocus(name!)}`, options: { expandPromptTemplates: true } };
	}
	if (tokens < (watch.last ?? 0) + HANDOFF_STEP) return undefined;
	watch.last = tokens;
	watch.prompted = true;
	return { text: name ? handoffPrompt(name, tokens) : workerHandoffPrompt(sender!, tokens) };
}

/** How long a lille-gubben pane may sit idle before its drive check runs. */
export const DRIVE_EVERY_MS = 10 * 60_000;

/** What a drive wake asks for, after the `drive:` line naming what changed. */
export const DRIVE_WAKE =
	"Run a Drive pass (lille-gubben § 3. Drive): capacity.sh, then nothing stuck, stale or idle; start what capacity allows.";

/** drive-check.sh's exit code (0 changed, 1 unchanged, 2 failed, anything else crashed), stdout and last stderr line. */
export type DriveResult = { code: number; out: string; err?: string };

/** The wake message for a drive check that did not exit 1: its stdout, else that it failed, with code and error. */
export function driveWake({ code, out, err }: DriveResult): string {
	const failed = `the drive check failed (exit ${code})${err ? `: ${err}` : "."}`;
	return `drive: ${out.trim() || failed}\n\n${DRIVE_WAKE}`;
}

/** Runs the drive check for mailbox `name`. */
export type DriveCheck = (name: string) => Promise<DriveResult>;

const DRIVE_CHECK = path.join(SKILLS, "lille-gubben", "drive-check.sh");

/** Runs `cmd name` in this process's cwd (the repo checkout) without blocking; a command that cannot start is code 2. */
export function runDriveCheck(name: string, cmd: string[] = ["bash", DRIVE_CHECK]): Promise<DriveResult & { err: string }> {
	return new Promise((resolve) => {
		execFile(cmd[0], [...cmd.slice(1), name], { cwd: process.cwd(), timeout: 5 * 60_000 }, (e, stdout, stderr) => {
			const err = stderr.split("\n").filter((l) => l.trim()).pop() ?? "";
			if (!e) return resolve({ code: 0, out: stdout, err });
			resolve(typeof e.code === "number" ? { code: e.code, out: stdout, err } : { code: 2, out: stdout, err: err || e.message });
		});
	});
}

export default function (
	pi: ExtensionAPI,
	opts: { intervalMs?: number; driveEveryMs?: number; driveCheck?: DriveCheck; env?: NodeJS.ProcessEnv } = {},
) {
	const env = opts.env ?? process.env;
	const driveEvery = opts.driveEveryMs ?? DRIVE_EVERY_MS;
	const driveCheck = opts.driveCheck ?? runDriveCheck;
	let lastBusy = Date.now();
	let checking = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let compacting = false;
	let reminders: string[] = [];
	let wakes: string[] = [];
	let watch: HandoffWatch = {};
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	pi.on("session_start", (_e, ctx) => {
		watch = {};
		if (!pane || !ctx.hasUI || timer) return;
		timer = setInterval(() => {
			if (ctx.isIdle()) compacting = false; // a compaction that ended without its event
			if (compacting) return;
			const text = [...reminders, ...wakes, collect(root, pane)].filter(Boolean).join("\n\n");
			reminders = [];
			wakes = [];
			if (text) pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
			if (text || !ctx.isIdle()) {
				lastBusy = Date.now();
				return;
			}
			if (checking || Date.now() - lastBusy < driveEvery) return;
			const box = mailboxesFor(root, pane)
				.map((dir) => path.basename(dir))
				.find((n) => n.startsWith("lille-gubben-"));
			if (!box) return;
			checking = true;
			void driveCheck(box).then((r) => {
				checking = false;
				lastBusy = Date.now();
				if (r.code !== 1) wakes.push(driveWake(r)); // delivered by the next tick, past any compaction
			});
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
				const due = handoffDue(watch, mailboxesFor(root, pane).map((dir) => path.basename(dir)), branch, tokens, env);
				if (due) pi.sendUserMessage(due.text, due.options);
			} catch {} // session replaced meanwhile (handoff): its ctx is stale
		}, 0);
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
