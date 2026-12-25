/**
 * The automatic retro's model-free look for a runaway loop: one session making the same tool call, with the same result,
 * LOOP_CALLS times within LOOP_SPAN, read from the session logs written lately, and from the transcripts of subagents,
 * which are the only log of one that keeps no session (a nested one). In the 30 days before 24 December 2026
 * these limits would have fired three times across all repos, none in a covered one; transcripts from before 23 December
 * were gone. Before subagents were counted, 8 calls in 10 minutes would have fired nine times.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { agentDirPath } from "../extensions/settings-file.ts";
import { maskSecrets } from "../extensions/usage-stats.ts";
import type { Problem } from "./retro-check.ts";
import { coveredCwd, RETRO_SESSIONS } from "./retro-scope.ts";

export const LOOP_CALLS = 20;
export const LOOP_SPAN = 15 * 60_000;
/** A dispatcher round longer than the span, so that no loop falls between two looks. */
const LOOK_BACK = LOOP_SPAN + 5 * 60_000;
const TAIL = 1024 * 1024;

function tail(file: string): string[] {
	const fd = openSync(file, "r");
	try {
		const size = fstatSync(fd).size;
		const chunk = Buffer.alloc(Math.min(size, TAIL));
		return chunk.subarray(0, readSync(fd, chunk, 0, chunk.length, size - chunk.length)).toString("utf8").split("\n");
	} finally {
		closeSync(fd);
	}
}

type Block = { type?: string; id?: string; name?: string; text?: string; arguments?: Record<string, unknown> };
type Entry = { timestamp?: string; message?: { role?: string; toolCallId?: string; content?: Block[] } };

/** The loops among a log's lines after `after`: the calls repeated past the limit, with every time each was made. */
export function repeats(lines: Iterable<string>, after: number): { key: string; name: string; args: string; at: number[] }[] {
	const calls = new Map<string, { name: string; args: string }>();
	const seen = new Map<string, { name: string; args: string; at: number[] }>();
	for (const line of lines) {
		if (!line.includes('"toolCall')) continue;
		let entry: Entry;
		try {
			entry = JSON.parse(line) as Entry;
		} catch {
			continue;
		}
		const { message } = entry;
		const at = Date.parse(entry.timestamp ?? "");
		if (!message || !Array.isArray(message.content) || !(at > after)) continue;
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type !== "toolCall" || !block.id) continue;
				// the reason given for a call differs each time
				const { reasoning: _, ...args } = block.arguments ?? {};
				calls.set(block.id, { name: block.name ?? "", args: JSON.stringify(args) });
			}
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId ?? "");
			if (!call) continue;
			const result = message.content.map((b) => b.text ?? "").join("");
			const key = `loop|${createHash("sha1").update(`${call.name}\0${call.args}\0${result}`).digest("hex").slice(0, 12)}`;
			const found = seen.get(key) ?? { ...call, at: [] };
			found.at.push(at);
			seen.set(key, found);
		}
	}
	return [...seen].flatMap(([key, found]) => (found.at.some((t, i) => i >= LOOP_CALLS - 1 && t - found.at[i - LOOP_CALLS + 1] <= LOOP_SPAN) ? [{ key, ...found }] : []));
}

function loopsIn(file: string, now: number): Problem[] {
	return repeats(tail(file), now - LOOK_BACK).map(({ key, name, args, at }) => {
		const error = `the same call gave the same result ${at.length} times within ${LOOK_BACK / 60_000} minutes`;
		return { key, name, what: "", error, detail: maskSecrets(args).replace(/\/(home|Users)\/[^/\s"]+/g, "~").slice(0, 300), count: at.length, sessions: 1 };
	});
}

const entries = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

/** Every session log and subagent transcript. A subagent that keeps a session has both. */
export function logs(): string[] {
	const sessions = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions");
	// where pi-subagents writes them: <temp>/pi-subagents-<uid>/<cwd>/<parent session>/tasks/<agent>.output
	const transcripts = join(tmpdir(), `pi-subagents-${process.getuid?.() ?? 0}`);
	const logged = entries(sessions)
		.filter((dir) => dir !== RETRO_SESSIONS)
		.flatMap((dir) => entries(join(sessions, dir)).filter((name) => name.endsWith(".jsonl")).map((name) => join(sessions, dir, name)));
	const kept = entries(transcripts).flatMap((cwd) =>
		entries(join(transcripts, cwd)).flatMap((parent) => {
			const tasks = join(transcripts, cwd, parent, "tasks");
			return entries(tasks).filter((name) => name.endsWith(".output")).map((name) => join(tasks, name));
		}),
	);
	return [...logged, ...kept];
}

/** The working directory a log's first line names. */
export function cwdOf(file: string): string {
	const fd = openSync(file, "r");
	try {
		// a transcript's first line holds the whole prompt
		const head = Buffer.alloc(TAIL);
		const first = head.subarray(0, readSync(fd, head, 0, head.length, 0)).toString("utf8").split("\n")[0];
		return String((JSON.parse(first) as { cwd?: unknown }).cwd ?? "");
	} catch {
		return "";
	} finally {
		closeSync(fd);
	}
}

/** The loops of the last minutes in sessions and subagents of covered repos, each once. */
export function loops(now: number): Problem[] {
	const covered = coveredCwd();
	const found = new Map<string, Problem>();
	for (const file of logs()) {
		if (!(statSync(file, { throwIfNoEntry: false })?.mtimeMs! > now - LOOK_BACK)) continue;
		const here = loopsIn(file, now);
		if (here.length && covered(cwdOf(file))) for (const problem of here) found.set(problem.key, problem);
	}
	return [...found.values()];
}
