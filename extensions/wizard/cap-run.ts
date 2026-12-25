/**
 * `node cap-run.ts <log or ""> <command> [args…]`: step.sh runs what a wizard step runs through this, under the cap a
 * bash command has (command-cap.ts). It is a process of its own outside the command's scope, so the watch lives with the
 * step, which outlives the session that started it. At the cap it says why on its output and in <log>, and exits 137;
 * else it exits as the command did. A step that was interrupted also ends what left the command's process group, once
 * the command has ended. `--probe`: loads, and exits 0.
 */
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeSync } from "node:fs";
import { registerHooks } from "node:module";
import { constants } from "node:os";
import type { Readable } from "node:stream";

// command-cap.ts also wraps Pi's sessions. There is no Pi to import here: an installed package has none beside it.
const NO_PI = "data:text/javascript,export const AgentSession={prototype:{}},createBashToolDefinition=0,createLocalBashOperations=0,getAgentDir=0";
registerHooks({ resolve: (specifier, context, next) => (specifier === "@earendil-works/pi-coding-agent" ? { url: NO_PI, shortCircuit: true } : next(specifier, context)) });
const { scopedSpawn } = await import("../command-cap.ts");

const [log, command, ...args] = process.argv.slice(2);
// A signalled command is left to end, or to clean up first. In a pane the signal reaches it too. Under `script` this
// process leads a pty session of its own and gets `script`'s TERM alone, and a SIGKILL 2 s later.
let signalled = false;

function leadsSession(): boolean {
	try {
		return Number(readFileSync("/proc/self/stat", "utf8").split(") ").pop()!.split(" ")[3]) === process.pid;
	} catch {
		return false; // coverage-ignore: no /proc, so not Linux
	} // coverage-ignore: end of that catch
}

function say(message: string): void {
	try {
		writeSync(1, `\n${message}\n`);
	} catch {} // coverage-ignore: the pane is gone
	if (log) appendFileSync(log, `\n${message}\n`);
}

function run(scope: ReturnType<typeof scopedSpawn>): void {
	const child = spawn(scope?.file ?? command, scope?.args ?? args, { env: scope?.env, stdio: ["inherit", "inherit", "inherit", ...(scope ? ["pipe" as const] : [])] });
	if (scope) (child.stdio[3] as Readable).on("data", scope.mark);
	if (leadsSession())
		process.once("SIGTERM", () => {
			child.kill("SIGTERM");
			setTimeout(() => {
				scope?.kill();
				child.kill("SIGKILL");
			}, 1000).unref();
		});
	child.on("close", async (code, signal) => {
		// No scope could be made, so nothing ran: once more, as it is.
		if (scope && !scope.ran && !signalled && code !== null) return run(undefined);
		const stopped = await scope?.stopped(code === 137 || signal === "SIGKILL");
		if (stopped) say(stopped);
		if (signalled) scope?.kill();
		process.exit(stopped ? 137 : signal ? 128 + constants.signals[signal] : (code ?? 1));
	});
}

if (log !== "--probe") {
	for (const signal of ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const) process.on(signal, () => (signalled = true));
	run(scopedSpawn(command, args, 3));
}
