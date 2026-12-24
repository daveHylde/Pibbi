#!/usr/bin/env -S node --experimental-strip-types
/**
 * The setup report: where the time goes and what each check catches, for the last seven days beside the seven
 * before, counted from Pi's session logs with no model. README "Setup report" says how each number is found.
 *
 *   setup-report.ts [--json]
 */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { agentDirPath } from "../extensions/settings-file.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;

type Span = [from: number, to: number];
type Weeks<T> = { current: T; previous: T };
type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
type Entry = {
	type?: string;
	id?: string;
	timestamp?: string;
	cwd?: string;
	message?: { role?: string; content?: unknown; timestamp?: number };
};

/** Every line of a file, read in chunks: a session log can be large. */
function eachLine(file: string, visit: (line: string) => void): void {
	const fd = openSync(file, "r");
	try {
		const chunk = Buffer.allocUnsafe(1 << 20);
		const decoder = new StringDecoder("utf8");
		let rest = "";
		for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) {
			const lines = (rest + decoder.write(chunk.subarray(0, n))).split("\n");
			rest = lines.pop() as string;
			lines.forEach(visit);
		}
		visit(rest + decoder.end());
	} finally {
		closeSync(fd);
	}
}

function main(argv: string[]): void {
	const now = Date.now();
	const periods: Weeks<Span> = { current: [now - WEEK, now], previous: [now - 2 * WEEK, now - WEEK] };
	const spans = new Map<string, Weeks<Span[]>>();
	const add = (category: string, from: number, to: number) => {
		for (const week of ["current", "previous"] as const) {
			const clipped: Span = [Math.max(from, periods[week][0]), Math.min(to, periods[week][1])];
			if (!(clipped[1] > clipped[0])) continue;
			let both = spans.get(category);
			if (!both) spans.set(category, (both = { current: [], previous: [] }));
			both[week].push(clipped);
		}
	};

	const root = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions");
	for (const dir of readdirSync(root))
		for (const name of readdirSync(join(root, dir))) {
			const file = join(root, dir, name);
			if (!name.endsWith(".jsonl") || statSync(file).mtimeMs < periods.previous[0]) continue;
			eachLine(file, (line) => {
				if (!line) return;
				const entry = JSON.parse(line) as Entry;
				const message = entry.message;
				if (message?.role === "assistant") add("model", Number(message.timestamp), Date.parse(entry.timestamp ?? ""));
			});
		}

	const hours = (list: Span[]) => Math.round((list.reduce((sum, [from, to]) => sum + to - from, 0) / HOUR) * 100) / 100;
	const merged = (list: Span[]) => {
		const out: Span[] = [];
		for (const [from, to] of [...list].sort((a, b) => a[0] - b[0])) {
			const last = out.at(-1);
			if (last && from <= last[1]) last[1] = Math.max(last[1], to);
			else out.push([from, to]);
		}
		return out;
	};
	const measure = (both: Weeks<Span[]>) => ({
		sum: { current: hours(both.current), previous: hours(both.previous) },
		union: { current: hours(merged(both.current)), previous: hours(merged(both.previous)) },
	});
	const all: Weeks<Span[]> = { current: [], previous: [] };
	for (const both of spans.values()) {
		for (const week of ["current", "previous"] as const) for (const span of both[week]) all[week].push(span);
	}
	const time = Object.fromEntries([...spans].map(([category, both]) => [category, measure(both)]));
	time.total = measure(all);

	if (argv.includes("--json")) console.log(JSON.stringify({ periods, time }, null, 2));
}

if (import.meta.main) main(process.argv.slice(2));
