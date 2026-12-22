/**
 * With `pibbi.rollout` set to true in settings.json, every interactive session starts herr-nilsson's `rollout.sh` at
 * a low interval, detached so that the rollout outlives the session; the script itself lets one look per machine
 * through. The setting is read at each look. A failure that reached no herr-nilsson is left as `notice` in
 * pibbi/rollout.json: each session shows it once.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentDirPath, pibbiSettings, settingsFilePath } from "./settings-file.ts";

const PACKAGE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOOK_MS = 5 * 60_000;

export default function (pi: ExtensionAPI, { env = process.env, root = PACKAGE_ROOT, intervalMs = LOOK_MS }: { env?: NodeJS.ProcessEnv; root?: string; intervalMs?: number } = {}) {
	let timer: ReturnType<typeof setInterval> | undefined;
	let notify: (note: string) => void = () => {};
	let shown: string | undefined;

	const look = () => {
		try {
			if (pibbiSettings(JSON.parse(readFileSync(settingsFilePath(env.PI_CODING_AGENT_DIR), "utf8"))).rollout !== true) return;
			// A checkout loaded with -e is somebody's work, not an install to update.
			if (!root.startsWith(path.join(agentDirPath(env.PI_CODING_AGENT_DIR), "git") + path.sep)) return;
			tell();
			// Run as `bash <file under the install>`, so session-state does not take it for a job that dies with pi.
			const child = spawn("bash", [path.join(root, "skills/pibbi/herr-nilsson/rollout.sh")], {
				cwd: env.HOME || os.homedir(),
				env,
				detached: true,
				stdio: "ignore",
			});
			child.on("error", () => {});
			child.unref();
		} catch {} // no or unreadable settings: off
	};

	const tell = () => {
		try {
			const state = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state");
			const { notice } = JSON.parse(readFileSync(path.join(state, "pibbi", "rollout.json"), "utf8")) as { notice?: string | null };
			if (!notice || notice === shown) return;
			shown = notice;
			notify(notice);
		} catch {} // no rollout yet
	};

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		notify = (note) => ctx.ui.notify(note, "error");
		clearInterval(timer);
		timer = setInterval(look, intervalMs);
		timer.unref();
	});
	pi.on("session_shutdown", () => clearInterval(timer));
}
