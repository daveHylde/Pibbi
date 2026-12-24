/**
 * The automatic retro's model-free look for a runaway loop: one session making the same tool call, with the same result,
 * LOOP_CALLS times within LOOP_SPAN, read from the session logs written lately. In the 30 days before 23 December 2026
 * these limits would have fired three times, 8 calls in 10 minutes nine times.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { agentDirPath } from "../extensions/settings-file.ts";
import { maskSecrets } from "../extensions/usage-stats.ts";
import type { Problem } from "./retro-check.ts";
import { coveredSessions, RETRO_SESSIONS } from "./retro-scope.ts";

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

function loopsIn(file: string, now: number): Problem[] {
	const calls = new Map<string, { name: string; args: string }>();
	const seen = new Map<string, { name: string; args: string; at: number[] }>();
	for (const line of tail(file)) {
		if (!line.includes('"toolCall')) continue;
		let entry: Entry;
		try {
			entry = JSON.parse(line) as Entry;
		} catch {
			continue;
		}
		const { message } = entry;
		const at = Date.parse(entry.timestamp ?? "");
		if (!message || !Array.isArray(message.content) || !(at > now - LOOK_BACK)) continue;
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
	return [...seen].flatMap(([key, { name, args, at }]) => {
		const looped = at.some((t, i) => i >= LOOP_CALLS - 1 && t - at[i - LOOP_CALLS + 1] <= LOOP_SPAN);
		if (!looped) return [];
		const error = `the same call gave the same result ${at.length} times within ${LOOK_BACK / 60_000} minutes`;
		return [{ key, name, what: "", error, detail: maskSecrets(args).replace(/\/(home|Users)\/[^/\s"]+/g, "~").slice(0, 300), count: at.length, sessions: 1 }];
	});
}

/** The loops of the last minutes in sessions of covered repos. */
export function loops(now: number): Problem[] {
	const root = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions");
	const found = new Map<string, Problem[]>();
	for (const dir of existsSync(root) ? readdirSync(root) : []) {
		if (dir === RETRO_SESSIONS) continue;
		for (const name of readdirSync(join(root, dir))) {
			const id = /_([^_]+)\.jsonl$/.exec(name)?.[1];
			const file = join(root, dir, name);
			if (!id || !(statSync(file, { throwIfNoEntry: false })?.mtimeMs! > now - LOOK_BACK)) continue;
			const here = loopsIn(file, now);
			if (here.length) found.set(id, here);
		}
	}
	const covered = coveredSessions(new Set(found.keys()));
	return [...found].flatMap(([id, problems]) => (covered.has(id) ? problems : []));
}
