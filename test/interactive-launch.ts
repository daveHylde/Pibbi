/**
 * test/interactive-launch.ts — smoke-test only, never shipped (not in the
 * manifest's `files`). Launches Pi under script(1) so its interactive startup
 * runs, for smoke.ts's update-path check.
 */

import { spawn } from "node:child_process";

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
 * version. Kills the child once `done()` agrees or the deadline passes.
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

	// A big enough screen that Pi draws the whole update block (the fullscreen TUI
	// never draws a heading scrolled above the viewport), and a shell line
	// quoted for whichever `script` this host has: util-linux takes `-c`, the BSD
	// one takes the command as trailing arguments.
	const line = `stty rows 150 cols 150; exec '${options.pi.replace(/'/g, "'\\''")}' --no-session`;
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

	const stop = (): void => {
		try {
			process.kill(-child.pid!, "SIGKILL");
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
			stop();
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

	return { output: plainText(output), seen };
}
