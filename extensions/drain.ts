/**
 * A drain, asked for by herr-nilsson's `restart.sh --drain` in `pibbi/drain/<name>.json` under the state dir
 * (`{name, pid, sessionFile, since, expires, carryOn}`, epoch ms; past `expires` it counts as absent). While the
 * mark names this process, the session starts no new subagent or workflow: the call is refused with what to do.
 * Subagents run without a UI, so theirs are not refused. `carryOn` is set here when the session was in a turn, had
 * subagents running or was refused one, when or after the drain was asked. The process that resumes the conversation
 * after the restart takes the mark and, if it says so, sends one message to carry on, once idle.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { idleSender } from "./send-when-idle.ts";
import { blockCall, recordGuard } from "./usage-stats.ts";
import { startedAt } from "./wizard/plan.ts";

export const REFUSAL =
	"Refused: Pibbi was updated and this session is about to be restarted, so it starts no new subagents now. Do not try again: finish what you can without one and end your turn. " +
	"Results of subagents already running still reach you first, and after the restart you carry on by yourself.";
export const CARRY_ON = "Pibbi was updated and this session restarted. Carry on with what you were doing; a subagent you were refused can be started now.";

interface Mark {
	name: string;
	pid: number;
	sessionFile: string;
	since: number;
	expires: number;
	carryOn: boolean;
}

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	const dir = path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state"), "pibbi/drain");
	let ctx: ExtensionContext | undefined; // set only in a session with a user: a subagent is never drained
	let timer: ReturnType<typeof setInterval> | undefined;
	let lastWork = 0; // when a turn or a subagent was last seen at work
	let owed: number | undefined; // the `since` of the drain it has to carry on after: restart.sh may overwrite what we noted
	let resumed = false;
	const send = idleSender(pi);

	const marks = (): Array<{ file: string; mark: Mark }> => {
		try {
			return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => {
				try {
					const file = path.join(dir, f);
					return [{ file, mark: JSON.parse(fs.readFileSync(file, "utf8")) as Mark }];
				} catch {
					return [];
				}
			});
		} catch {
			return [];
		}
	};

	/** Whether this session is drained now; notes in the mark that it has to carry on. */
	const drained = (refused = false): boolean => {
		if (!ctx) return false;
		const file = ctx.sessionManager.getSessionFile();
		const found = marks().find((m) => m.mark.pid === process.pid && m.mark.sessionFile === file && Date.now() < m.mark.expires);
		if (!found) return false;
		const manager = (globalThis as Record<symbol, unknown>)[Symbol.for("pi-subagents:manager")] as { hasRunning(): boolean } | undefined;
		if (refused || lastWork >= found.mark.since || !ctx.isIdle() || manager?.hasRunning()) owed = found.mark.since;
		if (!found.mark.carryOn && owed === found.mark.since) {
			try {
				// In place and never created, so a mark called off meanwhile stays gone. One write and no truncation, so it is never
				// empty, but a write in place is not atomic for readers: a torn read makes the mark look absent for one look, and the
				// next look sees it. The new content is at most one character shorter, so only the old final newline is left.
				const fd = fs.openSync(found.file, "r+");
				try {
					fs.writeSync(fd, `${JSON.stringify({ ...found.mark, carryOn: true })}\n`, 0);
				} finally {
					fs.closeSync(fd);
				}
			} catch {} // the next look writes it again
		}
		return true;
	};

	const resume = () => {
		const file = ctx!.sessionManager.getSessionFile();
		for (const { file: markFile, mark } of marks()) {
			if (mark.sessionFile !== file || mark.pid === process.pid || startedAt(mark.pid) !== undefined) continue;
			// Removed before the message is sent: a crash in between loses the wake-up, but it is never sent twice.
			try {
				fs.rmSync(markFile);
			} catch {
				continue;
			}
			if (mark.carryOn && Date.now() < mark.expires) {
				recordGuard(pi, "drain-carry-on");
				send(ctx!, CARRY_ON);
			}
		}
	};

	const worked = () => {
		lastWork = Date.now();
		drained();
	};
	const offs = [
		pi.events.on("subagents:completed", worked),
		pi.events.on("subagents:failed", worked),
		// restart-quit emits this right before it quits: the last word on whether the new process carries on.
		pi.events.on("pibbi:quitting", () => void drained()),
	];
	pi.on("agent_start", worked);
	pi.on("agent_settled", worked);
	pi.on("tool_call", (event, context) => {
		if (!context.hasUI || (event.toolName !== "Agent" && event.toolName !== "SubagentWorkflow")) return;
		if (drained(true)) return blockCall(pi, "drain", REFUSAL);
	});
	pi.on("session_start", (_event, context) => {
		if (!context.hasUI) return;
		ctx = context;
		clearInterval(timer);
		timer = setInterval(() => {
			try {
				if (!resumed) {
					resumed = true;
					resume();
				}
				drained();
			} catch {} // a replaced session: its ctx is stale
		}, opts.intervalMs ?? 250);
		timer.unref();
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		for (const off of offs) off?.();
		ctx = undefined;
	});
}
