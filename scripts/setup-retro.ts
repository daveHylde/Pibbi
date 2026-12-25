/**
 * The automatic retro as a part of the setup report. Each of its model runs (retro-check.ts) leaves one session log
 * under `sessions/retro-runs`; they are counted whatever `--repo` says, since one retro serves the machine.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { agentDirPath } from "../extensions/settings-file.ts";
import { RETRO_SESSIONS } from "./retro-scope.ts";
import type { Part, Weeks } from "./setup-parts.ts";

type Span = [from: number, to: number];
type Pair = (both: Weeks<number>) => Part["sessions"];
type Line = { timestamp?: string; message?: { usage?: { input?: number; cacheRead?: number; cacheWrite?: number } } };

const none = (): Weeks<number> => ({ current: 0, previous: 0 });

/** Nothing when the retro has never run here. */
export function retroPart(periods: Weeks<Span>, pair: Pair): Part | undefined {
	const dir = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions", RETRO_SESSIONS);
	const logs = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : [];
	if (!logs.length) return undefined;
	const [runs, hours, cached, fresh] = [none(), none(), none(), none()];
	let lastUsed = 0;
	for (const log of logs) {
		const lines = readFileSync(join(dir, log), "utf8").split("\n").flatMap((text): Line[] => {
			try {
				return [JSON.parse(text) as Line];
			} catch {
				return []; // a torn or empty line
			}
		});
		const times = lines.map((line) => Date.parse(line.timestamp ?? "")).filter((at) => !Number.isNaN(at));
		if (!times.length) continue;
		const [start, end] = [Math.min(...times), Math.max(...times)];
		lastUsed = Math.max(lastUsed, end);
		for (const week of ["current", "previous"] as const) {
			const [from, to] = periods[week];
			const within = (at: number) => at >= from && at < to;
			if (within(start)) runs[week]++;
			hours[week] += Math.max(0, Math.min(end, to) - Math.max(start, from)) / 3_600_000;
			for (const { timestamp, message } of lines) {
				if (!message?.usage || !within(Date.parse(timestamp ?? ""))) continue;
				cached[week] += message.usage.cacheRead ?? 0;
				fresh[week] += (message.usage.input ?? 0) + (message.usage.cacheWrite ?? 0);
			}
		}
	}
	return {
		id: "retro:automatic",
		area: "workflow",
		kind: "retro",
		name: "automatic",
		size: null,
		sessions: pair(runs),
		tokens: { cached: pair(cached), new: pair(fresh) },
		hours: pair(hours),
		measured: true,
		uses: pair(runs),
		lastUsed: lastUsed ? new Date(lastUsed).toISOString() : null,
	};
}
