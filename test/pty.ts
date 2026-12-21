/** A command on a real pty (util-linux `script`), driven by the test: what it shows is `screen()`, `send` types into it. */
import { spawn } from "node:child_process";

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function pty(command: string, env: NodeJS.ProcessEnv = process.env) {
	const child = spawn("script", ["-qefc", command, "/dev/null"], { stdio: ["pipe", "pipe", "pipe"], env });
	let screen = "";
	child.stdout.on("data", (d) => (screen += d));
	child.stderr.on("data", (d) => (screen += d));
	const done = new Promise<number | null>((resolve) => child.on("close", resolve));
	const kill = setTimeout(() => child.kill("SIGKILL"), 15000);
	void done.then(() => clearTimeout(kill));
	return {
		screen: () => screen,
		send: (s: string) => child.stdin.write(s),
		kill: () => child.kill("SIGKILL"),
		done,
		/** Waits until the screen matches `re`; throws with what it showed otherwise. */
		async waitFor(re: RegExp) {
			for (const end = Date.now() + 10000; !re.test(screen); await new Promise((r) => setTimeout(r, 20)))
				if (Date.now() > end || child.exitCode !== null) throw new Error(`no ${re} on screen:\n${screen}`);
		},
	};
}
