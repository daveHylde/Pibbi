/**
 * Run a command in its own process group and kill the whole group on timeout or abort.
 * `pi.exec` signals only the direct child, so a timed-out `bash -c` leaves its
 * children running; here a timeout takes every process of the group with it.
 * The timeout counts from spawn, or with `startSignal` from the command's signal,
 * so that a wait in line before the work starts has no cap; `signal` cancels it then, or at any later point.
 *
 * Not an extension: verify-gate and the doctor import it.
 */

import { spawn } from "node:child_process";
import type { Readable } from "node:stream";

export interface GroupResult {
	code: number;
	stdout: string;
	stderr: string;
	/** Whether the timeout killed the group. */
	killed: boolean;
	/** With `startSignal`: whether the command sent its signal. */
	started?: boolean;
	/** Set when `signal` aborted: the group was killed, or nothing was spawned. */
	aborted?: boolean;
}

/** Output kept per stream: the tail, which is what callers report. */
const OUTPUT_CAP = 64 * 1024;

export function execGroup(
	command: string,
	args: string[],
	// `startSignal`: the command gets a pipe on fd 3 and the timeout starts at its first write there, not at spawn.
	options: { cwd?: string; timeout: number; env?: NodeJS.ProcessEnv; startSignal?: boolean; signal?: AbortSignal },
): Promise<GroupResult> {
	const cancel = options.signal;
	if (cancel?.aborted) return Promise.resolve({ code: 1, stdout: "", stderr: "", killed: false, aborted: true, ...(options.startSignal && { started: false }) });
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let killed = false;
		let started = false;
		const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe", ...(options.startSignal ? ["pipe" as const] : [])] });
		let timer: NodeJS.Timeout | undefined;
		let aborted = false;
		const killGroup = () => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch { // coverage-ignore: the group is already gone
			} // coverage-ignore: end of that catch
		};
		const startTimer = () => {
			timer = setTimeout(() => {
				killed = true;
				killGroup();
			}, options.timeout);
		};
		const abort = () => {
			aborted = true;
			clearTimeout(timer);
			killGroup();
		};
		cancel?.addEventListener("abort", abort);
		const start = options.startSignal ? (child.stdio[3] as Readable) : undefined;
		if (!start) startTimer();
		// Our end is dropped at once: a background child holding fd 3 must not keep `close` waiting.
		start?.once("data", () => {
			started = true;
			if (!aborted) startTimer();
			start.destroy();
		});
		child.stdout!.on("data", (d: Buffer) => (stdout = (stdout + d.toString()).slice(-OUTPUT_CAP)));
		child.stderr!.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-OUTPUT_CAP)));
		const end = (code: number, errors = stderr) => {
			clearTimeout(timer);
			cancel?.removeEventListener("abort", abort);
			resolve({ code, stdout, stderr: errors, killed, ...(start && { started }), ...(aborted && { aborted }) });
		};
		child.on("error", (error) => {
			end(1, `${stderr}${String(error)}`);
		});
		// `close` waits for the pipes, so a child still holding them keeps the timeout armed.
		child.on("close", (code) => {
			end(code ?? 1);
		});
	});
}
