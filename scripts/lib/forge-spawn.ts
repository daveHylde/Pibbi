/** `gh` as `forge` starts it where it waits for it: a signal to `forge` reaches `gh`, which would otherwise go on alone. */
import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";

export function spawnGh(args: string[], options: SpawnOptions, done: (code: number) => void): ChildProcess {
	const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
	const forward = (signal: NodeJS.Signals) => child.kill(signal);
	// Before gh starts: a signal without a handler ends forge at once and would leave gh running.
	for (const signal of signals) process.on(signal, forward);
	const child = spawn("gh", args, options);
	child.on("error", (error: NodeJS.ErrnoException) => {
		console.error(error.code === "ENOENT" ? "forge: gh is not installed: https://cli.github.com" : `forge: ${error.message}`);
		process.exitCode = 1;
	});
	// "close", not "exit": all that gh wrote has been read by then.
	child.on("close", (code, signal) => {
		for (const s of signals) process.off(s, forward);
		if (signal) process.kill(process.pid, signal);
		else if (child.pid !== undefined) done(code ?? 1);
	});
	return child;
}
