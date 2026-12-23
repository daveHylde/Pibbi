/**
 * test/interactive-launch.ts — smoke-test only, never shipped (not in the
 * manifest's `files`). Launches Pi under script(1) so its interactive startup
 * runs, for smoke.ts's update-path check.
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** ANSI, OSC and Kitty-graphics escapes stripped, so TUI output reads as text. */
function plainText(output: string): string {
	return output
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b_G[\s\S]*?\x1b\\/g, "")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
		.replace(/\x1b[()][0-9A-B]/g, "");
}

/**
 * Launch Pi with a pty, so its interactive startup runs — the only place Pi
 * draws the "Extension Updates" block and records a package's changelog
 * version. Kills Pi once `done()` agrees or the deadline passes, and returns
 * only once it is gone: script(1) starts Pi in a session of its own, so killing
 * script leaves Pi running, and a Pi left running saves its settings again
 * later, over whatever the caller writes next.
 */
export async function runInteractive(options: {
	pi: string;
	script: string;
	agentDir: string;
	cwd: string;
	done: (output: string) => boolean | Promise<boolean>;
	timeoutMs?: number;
}): Promise<{ output: string; seen: boolean }> {
	const timeoutMs = options.timeoutMs ?? 45_000;
	let output = "";
	let seen = false;
	const pidDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-launch-"));
	const pidFile = path.join(pidDir, "pi.pid");

	// The shell records its pid first: `exec` keeps it, so it is Pi's pid and process group.
	// A big enough screen that Pi draws the whole update block (the fullscreen TUI
	// never draws a heading scrolled above the viewport), and a shell line
	// quoted for whichever `script` this host has: util-linux takes `-c`, the BSD
	// one takes the command as trailing arguments.
	const quote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
	const line = `echo $$ > ${quote(pidFile)}; stty rows 150 cols 150; exec ${quote(options.pi)} --no-session`;
	const args =
		process.platform === "darwin" ? ["-q", "/dev/null", "sh", "-c", line] : ["-q", "-c", line, "/dev/null"];

	const child = spawn(options.script, args, {
		cwd: options.cwd,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: options.agentDir,
			PI_SKIP_VERSION_CHECK: "1",
			TERM: "xterm-256color",
		},
	});
	child.stderr.resume();

	const kill = (pid: number): void => {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	};

	await new Promise<void>((resolve) => {
		const deadline = Date.now() + timeoutMs;
		const timer = setInterval(async () => {
			try {
				if (await options.done(output)) seen = true;
			} catch {
				/* the file is not there yet */
			}
			if (!seen && Date.now() < deadline) return;
			clearInterval(timer);
			resolve();
		}, 200);
		child.on("close", () => {
			clearInterval(timer);
			resolve();
		});
		child.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
	});

	const piPid = Number(await fs.readFile(pidFile, "utf8").catch(() => ""));
	if (piPid > 0) kill(-piPid);
	kill(-child.pid!);
	await fs.rm(pidDir, { recursive: true, force: true });
	const running = (): boolean => {
		try {
			process.kill(piPid, 0);
			return true;
		} catch {
			return false;
		}
	};
	for (const end = Date.now() + 10_000; piPid > 0 && running(); ) {
		if (Date.now() > end) throw new Error(`pi (pid ${piPid}) still runs 10s after SIGKILL`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}

	// A Pi killed while it saves leaves its lock, and the next Pi then starts without its settings, packages included.
	await fs.rm(path.join(options.agentDir, "settings.json.lock"), { recursive: true, force: true });

	return { output: plainText(output), seen };
}
