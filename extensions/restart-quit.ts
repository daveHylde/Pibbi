/**
 * A clean quit for herr-nilsson's `restart.sh`: it writes `pibbi/quit/<pid>.json` under the state dir, and this
 * extension in that pi takes it (removing it, so a withdrawn request cannot be taken) and, in the same synchronous
 * step, either calls ctx.shutdown() because session-state's reasons against a restart are none, or answers with
 * all of them in `<pid>.answer.json`. A turn that started just before therefore wins. An expired request, or one for another
 * process, is dropped; one for another conversation is refused. Before quitting it emits `pibbi:quitting`, on which nilsson-inbox stops
 * taking mail, so mail sent during the restart waits for the new process. Subagents share the pid and have no UI:
 * they never answer.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI, opts: { intervalMs?: number; env?: NodeJS.ProcessEnv } = {}) {
	const env = opts.env ?? process.env;
	const dir = path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state"), "pibbi/quit");
	const request = path.join(dir, `${process.pid}.json`);
	let timer: ReturnType<typeof setInterval> | undefined;

	function answer(ctx: ExtensionContext) {
		let asked: { id?: string; pid?: number; sessionFile?: string; expires?: number };
		try {
			asked = JSON.parse(fs.readFileSync(request, "utf8"));
			fs.rmSync(request);
		} catch {
			return; // no request, or withdrawn meanwhile
		}
		if (asked.pid !== process.pid || !(Date.now() < (asked.expires ?? 0))) return;
		const safety: { reasons?: string[] } = {};
		pi.events.emit("pibbi:restart-reasons", safety);
		const reason =
			asked.sessionFile !== ctx.sessionManager.getSessionFile()
				? "it is on another conversation than herdr reports"
				: safety.reasons
					? safety.reasons.join("; ") || undefined
					: "it cannot tell whether a restart is safe";
		const file = path.join(dir, `${process.pid}.answer.json`);
		fs.writeFileSync(`${file}.tmp`, JSON.stringify({ id: asked.id, ok: !reason, reason }));
		fs.renameSync(`${file}.tmp`, file);
		if (reason) return;
		pi.events.emit("pibbi:quitting", undefined);
		ctx.shutdown();
	}

	pi.on("session_start", (_e, ctx) => {
		if (!ctx.hasUI || timer) return;
		timer = setInterval(() => {
			try {
				answer(ctx);
			} catch {} // unwritable state dir or a replaced session: the command times out and says so
		}, opts.intervalMs ?? 250);
		timer.unref();
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
	});
}
