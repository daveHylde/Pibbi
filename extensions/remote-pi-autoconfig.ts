// Ensures every pi session's cwd has a remote-pi local config so remote-pi
// auto-joins the agent mesh on session_start (remote-pi only auto-starts when
// `.pi/remote-pi/config.json` already exists; it never shows the wizard there).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export default function (pi: any) {
	pi.on("session_start", (_event: any, ctx: any) => {
		const cwd: string | undefined = ctx?.cwd;
		if (!cwd || process.env.REMOTE_PI_DAEMON === "1") return;
		if (process.env.REMOTE_PI_DIRECT_CONFIG) return;
		const dir = join(cwd, ".pi", "remote-pi");
		const file = join(dir, "config.json");
		if (existsSync(file)) return;
		try {
			mkdirSync(dir, { recursive: true });
			writeFileSync(
				file,
				JSON.stringify({ agent_name: basename(cwd) || "agent", auto_start_relay: true }, null, 2) + "\n",
			);
		} catch {
			// Read-only directory: leave remote-pi idle, as before.
		}
	});
}
