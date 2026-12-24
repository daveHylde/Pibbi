/** The setup report's command line, run with a temporary home: written session logs, statistics and heavy log, and a fake `gh`. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "setup-report.ts");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
/** A time `days` days and `hours` hours before now. */
const ago = (days: number, hours = 0) => NOW - days * DAY - hours * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Entry = Record<string, unknown>;
let ids = 0;

/** A model request from `from` to `to`, asking for `calls`. */
const model = (from: number, to: number, ...calls: Entry[]): Entry => ({
	type: "message",
	id: `e${++ids}`,
	timestamp: iso(to),
	message: { role: "assistant", timestamp: from, content: calls },
});
const call = (id: string, name: string, args: Entry = {}): Entry => ({ type: "toolCall", id, name, arguments: args });
const result = (id: string, name: string, from: number, to: number, isError = false): Entry => ({
	type: "message",
	id: `e${++ids}`,
	timestamp: iso(to),
	message: { role: "toolResult", toolCallId: id, toolName: name, content: [], isError, durationMs: to - from, timestamp: to },
});
/** One tool call that ran from `from` to `to`: the request for it and its result. */
const ran = (name: string, args: Entry, from: number, to: number, isError = false): Entry[] => {
	const id = `c${++ids}`;
	return [model(from, from, call(id, name, args)), result(id, name, from, to, isError)];
};
const bash = (command: string, from: number, to: number, isError = false) => ran("bash", { command }, from, to, isError);

function fixture() {
	const home = mkdtempSync(join(tmpdir(), "setup-report-"));
	dirs.push(home);
	const agent = join(home, ".pi", "agent");
	const bin = join(home, "bin");
	for (const dir of [agent, bin]) mkdirSync(dir, { recursive: true });
	const gh = (script: string) => {
		writeFileSync(join(bin, "gh"), `#!/usr/bin/env node\n${script}`);
		chmodSync(join(bin, "gh"), 0o755);
	};
	gh('console.error("gh: offline"); process.exit(1);');
	/** A checkout under the home, with an `origin` on GitHub. */
	const repo = (name: string, origin: string | null = `https://github.com/me/${name}.git`) => {
		const dir = join(home, "repos", name);
		mkdirSync(dir, { recursive: true });
		execFileSync("git", ["init", "-q", dir]);
		if (origin) execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
		return dir;
	};
	const session = (id: string, cwd: string, entries: Array<Entry | string>, parentSession?: string) => {
		const dir = join(agent, "sessions", cwd.replaceAll("/", "-"));
		mkdirSync(dir, { recursive: true });
		const first = entries.find((entry) => typeof entry !== "string") as Entry | undefined;
		const started = String(first?.timestamp ?? iso(NOW));
		const header = { type: "session", id, timestamp: started, cwd, ...(parentSession && { parentSession }) };
		const lines = [header, ...entries].map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)));
		writeFileSync(join(dir, `${started.replace(/[:.]/g, "-")}_${id}.jsonl`), lines.join("\n"));
	};
	const stats = (lines: Array<{ at: number; session: string; kind: string; name: string; findings?: unknown[] } | string>) =>
		writeFileSync(
			join(agent, "pibbi-stats.jsonl"),
			lines.map((line) => (typeof line === "string" ? line : JSON.stringify({ ts: iso(line.at), ...line, at: undefined }))).join("\n"),
		);
	/** Heavy jobs: `start` is when the job began, after `waited` seconds in line. */
	const heavy = (jobs: Array<{ start: number; run: number; waited?: number; exit?: number; repo?: string; cwd: string; cmd: string[] } | string>) => {
		mkdirSync(join(home, ".local", "state", "heavy"), { recursive: true });
		writeFileSync(
			join(home, ".local", "state", "heavy", "runs.jsonl"),
			jobs
				.map((job) =>
					typeof job === "string"
						? job
						: JSON.stringify({ start: iso(job.start), run_s: job.run, waited_s: job.waited ?? 0, exit: job.exit ?? 0, repo: job.repo ?? null, cwd: job.cwd, cmd: job.cmd }),
				)
				.join("\n"),
		);
	};
	const run = (...args: string[]) => {
		const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
		const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { env, encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		return r.stdout;
	};
	const report = (...args: string[]) => JSON.parse(run("--json", ...args));
	return { home, agent, repo, session, stats, heavy, gh, run, report };
}

test("given two sessions working at the same time, when the report runs, then it gives summed and overlap-free hours", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(1, 5), ago(1, 3))]);
	f.session("b", cwd, [model(ago(1, 4), ago(1, 2))]);
	f.session("c", cwd, [model(ago(8, 2), ago(8, 1))]);

	const { time } = f.report();

	assert.deepEqual(time.model, { sum: { current: 4, previous: 1 }, union: { current: 3, previous: 1 } });
	assert.deepEqual(time.total, { sum: { current: 4, previous: 1 }, union: { current: 3, previous: 1 } });
});
