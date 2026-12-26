/**
 * heavy-in-front — a session's tests and builds take a `heavy` slot by themselves (#781): each command of the bash
 * tool is rewritten by scripts/heavy-rewrite.ts before it runs. Without `heavy` on PATH, or with `pibbi.heavyInFront`
 * false in settings.json, nothing happens.
 *
 * The rewrite is the bash tool's `spawnHook` (command-cap.ts), which runs after every `tool_call` handler: whichever
 * extension rewrites first (pi-rtk-optimizer), the command ends up under `heavy`, and it reaches `isolated` subagents,
 * which load no extensions. Guards and the tool row see the command as typed, and `!` commands are not rewritten. A
 * rewritten command that hits its timeout says that the time included the wait for a slot.
 *
 * What the rewrite missed is logged, for its list to grow: a command of over 30 seconds that kept more than 2 cores
 * busy outside a `heavy` job, as one line in `$XDG_STATE_HOME/heavy/unwrapped.jsonl` with its programs and no
 * arguments (but a subcommand or script, scripts/heavy-rewrite.ts `programs`). It is measured only where command-cap.ts gives the command a scope (Linux, not inside a `heavy` job).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findHeavy } from "../scripts/lib/find-heavy.ts";
import { programs, rewrite } from "../scripts/heavy-rewrite.ts";
import { capSettings } from "./command-cap.ts";

// On globalThis: each session's extension loader has a copy of this module.
/** What is logged, and how often the CPU time is read. */
export const unwrapped: { seconds: number; cores: number; period: number } = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.heavy-in-front")] ??= {
	seconds: 30,
	cores: 2,
	period: 1000,
}) as any;

const on = (session: any) => session.settingsManager.getGlobalSettings()?.pibbi?.heavyInFront !== false && !!findHeavy(process.env.PATH);

function log(command: string, cwd: string, ms: number, cpuUs: number, session: object): void {
	const cores = cpuUs / 1000 / ms;
	if (ms <= unwrapped.seconds * 1000 || cores <= unwrapped.cores) return;
	try {
		if (!on(session)) return;
		const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "heavy");
		mkdirSync(dir, { recursive: true });
		const line = { at: new Date().toISOString(), cwd, seconds: Math.round(ms / 1000), cores: Math.round(cores * 10) / 10, programs: programs(command, cwd) };
		appendFileSync(join(dir, "unwrapped.jsonl"), `${JSON.stringify(line)}\n`);
	} catch {} // a log that cannot be written must not fail the command
}

capSettings.ran = {
	get period() {
		return unwrapped.period;
	},
	tell: log,
};

capSettings.rewrite = (command, session) => {
	try {
		return on(session) ? rewrite(command) : command;
	} catch {
		return command; // whatever goes wrong here, the command runs
	}
};

/** Nothing to register: loading it is what rewrites the sessions' commands. */
export default function () {}
