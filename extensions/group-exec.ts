/**
 * Run a command in its own process group and kill the whole group on timeout.
 * `pi.exec` signals only the direct child, so a timed-out `bash -c` leaves its
 * children running; here a timeout takes every process of the group with it.
 *
 * Not an extension: verify-gate and the doctor import it.
 */

import { spawn } from "node:child_process";

export interface GroupResult {
	code: number;
	stdout: string;
	stderr: string;
	/** Whether the timeout killed the group. */
	killed: boolean;
}

/** Output kept per stream: the tail, which is what callers report. */
const OUTPUT_CAP = 64 * 1024;

export function execGroup(
	command: string,
	args: string[],
	options: { cwd?: string; timeout: number; env?: NodeJS.ProcessEnv },
): Promise<GroupResult> {
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let killed = false;
		const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		const timer = setTimeout(() => {
			killed = true;
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				// The group is already gone.
			}
		}, options.timeout);
		child.stdout.on("data", (d: Buffer) => (stdout = (stdout + d.toString()).slice(-OUTPUT_CAP)));
		child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-OUTPUT_CAP)));
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ code: 1, stdout, stderr: `${stderr}${String(error)}`, killed });
		});
		// `close` waits for the pipes, so a child still holding them keeps the timeout armed.
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code: code ?? 1, stdout, stderr, killed });
		});
	});
}
