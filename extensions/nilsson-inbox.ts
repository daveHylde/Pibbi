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
 * Unchanged (exit 1) restarts the idle clock and wakes no one, however long the org stays quiet. Any other exit wakes
 * the pane with a `drive:` message, so it runs a Drive pass: the check's output (what changed, or its error), or, when
 * it printed nothing (a crash, exit 127), that the drive check failed with its exit code and last stderr line.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
	const pane = env.HERDR_PANE_ID;
	const root = mailRoot(env);
	pi.on("session_start", (_e, ctx) => {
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
		if (!pane || !timer) return;
		reminders = mailboxesFor(root, pane)
			.map((dir) => roleReminder(path.basename(dir), env))
			.filter((r): r is string => r !== undefined);
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
