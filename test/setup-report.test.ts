/** The setup report's command line, run with a temporary home: written session logs, statistics and heavy log, and a fake `gh`. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { inventory, mdName } from "../scripts/setup-inventory.ts";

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

/** The system message that loads prompt sections and tools. */
const loads = (at: number, sections: Record<string, string>, ...tools: string[]): Entry => ({
	type: "message",
	id: `e${++ids}`,
	timestamp: iso(at),
	message: { role: "system", content: "", sections, toolsAdded: tools.map((name) => ({ name, description: "d".repeat(400), parameters: {} })), timestamp: at },
});
/** A model request with the usage its provider reported. */
const used = (entry: Entry, usage: Record<string, number>): Entry => {
	Object.assign(entry.message as Entry, { usage });
	return entry;
};
/** The part with `id` in a report. */
const part = (report: any, id: string) => report.parts.find((one: any) => one.id === id);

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
		const file = join(dir, `${started.replace(/[:.]/g, "-")}_${id}.jsonl`);
		writeFileSync(file, lines.join("\n"));
		return file;
	};
	/** A file under the home. */
	const write = (path: string, text: string) => {
		const file = join(home, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		return file;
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
	/** Added to the report's environment. */
	const extra: Record<string, string> = {};
	const spawn = (...args: string[]) =>
		spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, ...extra }, encoding: "utf8" });
	const run = (...args: string[]) => {
		const r = spawn(...args);
		assert.equal(r.status, 0, r.stderr);
		return r.stdout;
	};
	const report = (...args: string[]) => JSON.parse(run("--json", ...args));
	return { home, agent, write, repo, session, stats, heavy, gh, extra, spawn, run, report };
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

test("given each kind of tool call, when the report runs, then its hours land in one category", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const day = ago(1);
	const at = (from: number, to: number) => [day + from * HOUR, day + to * HOUR] as const;
	f.session("a", cwd, [
		...ran("ask_user_question", { questions: [] }, ...at(0, 1)),
		...ran("verify_gate", { path: cwd }, ...at(1, 3)),
		...bash("gh pr checks 12 --watch", ...at(3, 6)),
		...bash("while ! gh api repos/me/app/commits/abc/check-runs | grep -q completed; do sleep 60; done", ...at(6, 7)),
		...bash("bash ~/skills/merge-train/merge-train.sh 12", ...at(7, 11)),
		...bash("cd /tmp && FOO=1 timeout 600 heavy node --test test/a.test.ts 2>&1 | tail -5", ...at(11, 16)),
		...bash("bun run typecheck", ...at(16, 16.5)),
		...bash('grep -rn "bun test" docs && sleep 1', ...at(17, 18)),
		...ran("mcp__custom-tools__bash", { command: "ls" }, ...at(18, 19)),
		// Not a command and not a question: in no category.
		...ran("Agent", { prompt: "go" }, ...at(19, 23)),
	]);
	// Said "no" by the gate at the end of a turn: the gate ran from the turn's end to the verdict.
	f.session("b", cwd, [model(ago(2, 3), ago(2, 2))]);
	f.stats([{ at: ago(2, 0.5), session: "b", kind: "verdict", name: "passed" }]);
	// A queued job: 0.25 h in line before it ran, inside the typecheck call.
	f.heavy([{ start: day + 16.25 * HOUR, run: 900, waited: 900, cwd, cmd: ["bun", "run", "typecheck"] }]);

	const { time } = f.report();

	const current = (name: string) => time[name].sum.current;
	assert.deepEqual(
		Object.fromEntries(["questions", "gate", "ci", "mergeTrain", "checks", "heavyQueue", "other"].map((name) => [name, current(name)])),
		{ questions: 1, gate: 3.5, ci: 4, mergeTrain: 4, checks: 5.25, heavyQueue: 0.25, other: 2 },
	);
});

test("given a check that passed and ran again, when the report runs, then the repeat and what it caught are counted", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const at = (hours: number) => ago(1) + hours * HOUR;
	const unit = "heavy node --test test/a.test.ts";
	f.session("main", cwd, [
		...bash(unit, at(0), at(1), true),
		...bash(unit, at(2), at(3)),
		// Another file is another run of the check, not a repeat of this one.
		...bash("heavy node --test test/b.test.ts", at(3), at(4)),
		// The pipe hides the exit code from the call; the heavy log has it.
		...bash(`${unit} | tail -3`, at(9), at(10)),
		...ran("verify_gate", { path: cwd }, at(11), at(12)),
		...ran("verify_gate", { path: cwd }, at(13), at(14)),
	]);
	// The subagent repeats it after the main session's pass, in the same checkout.
	f.session("sub", cwd, [...bash(unit, at(5), at(6), true)], "main.jsonl");
	// Run in the background: in no call, so only the heavy log knows it.
	f.heavy([
		{ start: at(9), run: 3600, exit: 1, cwd, cmd: ["node", "--test", "test/a.test.ts"] },
		{ start: at(20), run: 1800, cwd, cmd: ["bun", "run", "typecheck"] },
	]);
	f.stats([
		{ at: at(12), session: "main", kind: "verdict", name: "passed" },
		{ at: at(14), session: "main", kind: "verdict", name: "problems found" },
		{ at: at(14), session: "main", kind: "findings", name: "app", findings: [{ reviewer: "Bugs", text: "x" }, { reviewer: "Bugs", text: "y" }] },
		{ at: ago(9), session: "old", kind: "findings", name: "app", findings: [{ reviewer: "Spec", text: "z" }] },
	]);

	const { checks, reviewers } = f.report();

	const current = (name: string) => Object.fromEntries(Object.entries(checks[name]).map(([key, value]: [string, any]) => [key, value.current]));
	assert.deepEqual(current("node --test"), { runs: 5, hours: 5, failures: 3, repeats: 2, caught: 2 });
	assert.deepEqual(current("bun run typecheck"), { runs: 1, hours: 0.5, failures: 0, repeats: 0, caught: 0 });
	assert.deepEqual(current("gate"), { runs: 2, hours: 2, failures: 1, repeats: 1, caught: 1 });
	assert.deepEqual(reviewers, { Bugs: { current: 2, previous: 0 }, Spec: { current: 0, previous: 1 } });
});

test("given a torn or unknown log line, when the report runs, then the rest is still counted", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const [asked, answered] = bash("go test ./...", ago(1, 2), ago(1, 1));
	const unknown = ["null", "[1]", '"text"', "7", JSON.stringify({ type: "from_the_future", message: { role: "oracle" } }), JSON.stringify({ type: "message", message: { role: "assistant", content: "text" } })];
	f.session("a", cwd, [...unknown, asked, answered, '{"type":"message","mess']);
	f.stats(['{"ts":', "null", { at: ago(1), session: "a", kind: "findings", name: "app", findings: [{ reviewer: "Bugs" }] }, { at: ago(1), session: "a", kind: "from_the_future", name: "x" }]);
	f.heavy(["{", JSON.stringify({ start: "never" }), { start: ago(2), run: 3600, waited: 3600, cwd, cmd: ["cargo", "test"] }]);

	const { time, checks, reviewers } = f.report();

	assert.equal(time.checks.sum.current, 2);
	assert.equal(time.heavyQueue.sum.current, 1);
	assert.equal(checks["go test"].runs.current, 1);
	assert.equal(checks["cargo test"].runs.current, 1);
	assert.equal(reviewers.Bugs.current, 1);
});

test("given a source that is missing or starts this week, when the report runs, then its numbers are not available and never 0", () => {
	const none = fixture().report();
	assert.deepEqual(none.time.model.sum, { current: null, previous: null });
	assert.deepEqual(none.time.heavyQueue.sum, { current: null, previous: null });
	assert.equal(none.reviewers, null);
	assert.deepEqual(none.checks, {});

	const f = fixture();
	const cwd = f.repo("app");
	// Session logs cover both weeks, the statistics only this one, and there is no heavy log.
	f.session("old", cwd, [model(ago(20), ago(20) + HOUR)]);
	f.session("a", cwd, [model(ago(1, 2), ago(1, 1)), ...ran("verify_gate", {}, ago(1, 1), ago(1))]);
	f.stats([{ at: ago(1), session: "a", kind: "verdict", name: "passed" }]);

	const { time, checks, reviewers, notes } = f.report();

	assert.deepEqual(time.model.sum, { current: 1, previous: 0 });
	assert.deepEqual(time.heavyQueue.sum, { current: null, previous: null });
	assert.deepEqual(checks.gate.runs, { current: 1, previous: null });
	assert.deepEqual(reviewers, {});
	assert.ok(notes.some((note: string) => /heavy/i.test(note)));
	assert.ok(notes.some((note: string) => /week before/i.test(note)));
});

/** Two repos, with a session each in the main checkout or a removed worktree of it, and what each left in the logs. */
function twoRepos() {
	const f = fixture();
	const app = f.repo("app");
	const lib = f.repo("lib");
	f.session("a", app, [...bash("go test", ago(1, 1), ago(1))]);
	f.session("w", `${app}.12-gone`, [model(ago(2, 1), ago(2))]);
	f.session("b", lib, [...bash("cargo test", ago(1, 4), ago(1, 1))]);
	f.heavy([
		{ start: ago(3), run: 3600, waited: 3600, repo: "me/app", cwd: app, cmd: ["true"] },
		{ start: ago(3), run: 3600, waited: 7200, repo: "me/lib", cwd: lib, cmd: ["true"] },
	]);
	f.stats([
		{ at: ago(1), session: "a", kind: "verdict", name: "passed" },
		{ at: ago(1), session: "b", kind: "verdict", name: "passed" },
		{ at: ago(1), session: "a", kind: "findings", name: "app", findings: [{ reviewer: "Bugs" }] },
		{ at: ago(1), session: "b", kind: "findings", name: "lib", findings: [{ reviewer: "Spec" }] },
	]);
	return f;
}

test("given named repos, when the report runs, then only their logs are counted", () => {
	const f = twoRepos();

	const only = f.report("--repo", "app");
	assert.equal(only.time.model.sum.current > 0, true);
	assert.equal(only.time.heavyQueue.sum.current, 1);
	assert.equal(only.checks["go test"].runs.current, 1);
	assert.equal(only.checks["cargo test"], undefined);
	assert.equal(only.checks.gate.runs.current, 1);
	assert.deepEqual(Object.keys(only.reviewers), ["Bugs"]);
	assert.deepEqual(only.repos, ["app"]);

	const both = f.report("--repo", "me/app", "--repo", "lib");
	assert.equal(both.checks["cargo test"].runs.current, 1);
	assert.equal(f.report().checks["cargo test"].runs.current, 1);
});

test("given no flag, when the report runs, then it prints each number beside the week before", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(8, 2), ago(8)), model(ago(1, 3), ago(1)), ...bash("go test", ago(1), ago(1) + HOUR / 2)]);

	const text = f.run();

	assert.match(text, /^model +3 h \(2 h\) +3 h \(2 h\)$/m);
	assert.match(text, /^heavy queue +n\/a \(n\/a\) +n\/a \(n\/a\)$/m);
	assert.match(text, /^go test +1 \(0\) +0\.5 h \(0 h\) +0 \(0\) +0 \(0\) +0 \(0\)$/m);
});

/** A `gh` that answers the two lists with `pulls` and CI `runs`, and notes each call in `gh.log`. */
const answering = (pulls: unknown[], runs: unknown[]) => `
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.HOME + "/gh.log", args.join(" ") + "\\n");
const page = Number(/[?&]page=(\\d+)/.exec(args[1])?.[1] ?? 1);
if (args[1].includes("/pulls?")) console.log(JSON.stringify(page === 1 ? ${JSON.stringify(pulls)} : []));
else if (args[1].includes("/actions/runs?")) {
	const [from, to] = /created=([^&]+)/.exec(args[1])[1].split("..").map((day) => Date.parse(day));
	const within = ${JSON.stringify(runs)}.filter((r) => Date.parse(r.created_at) >= from && Date.parse(r.created_at) <= to);
	console.log(JSON.stringify({ total_count: within.length, workflow_runs: page === 1 ? within : [] }));
} else process.exit(1);
`;

test("given pull requests and CI runs on GitHub, when the report runs, then it counts them over REST", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(1, 1), ago(1))]);
	const pull = (created: number, merged: number | null) => ({ created_at: iso(created), merged_at: merged && iso(merged), updated_at: iso(merged ?? created) });
	const ci = (at: number, conclusion: string, head_branch = "feat") => ({
		name: "smoke", head_branch, conclusion, created_at: iso(at), run_started_at: iso(at), updated_at: iso(at + HOUR / 2),
	});
	f.gh(answering([pull(ago(3), ago(1)), pull(ago(2), null), pull(ago(10), ago(9))], [ci(ago(3), "success"), ci(ago(2), "failure"), ci(ago(2), "cancelled"), ci(ago(10), "success", "other")]));

	// A covered repo on Gitea is named with its host: GitHub is never asked about it, and without a login the report says so.
	const { pullRequests, checks, notes } = f.report("--repo", "app", "--repo", "me/app", "--repo", "git.example.com/me/tool");

	assert.deepEqual(f.report("--repo", "github.com/me/app").pullRequests, pullRequests, "a repo named with its host counts once");
	assert.deepEqual(pullRequests, { merged: { current: 1, previous: 1 }, hoursToMerge: { current: 48, previous: 24 } });
	assert.deepEqual(checks["CI smoke"], {
		runs: { current: 2, previous: 1 },
		hours: { current: 1, previous: 0.5 },
		failures: { current: 1, previous: 0 },
		repeats: { current: 1, previous: 0 },
		caught: { current: 1, previous: 0 },
	});
	for (const line of readFileSync(join(f.home, "gh.log"), "utf8").trim().split("\n")) assert.match(line, /^api repos\/me\/app\//);
	assert.match(notes.join("\n"), /could not be read for git\.example\.com\/me\/tool/);
});

/** A `tea` signed in to git.example.com, whose Gitea lists `pulls` and `runs` in pages of 50, and notes each request in `tea.log`. */
const signedIn = (pulls: unknown[], runs: unknown[]) => `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "login") {
	console.log(JSON.stringify([{ name: "example", url: "https://git.example.com", ssh_host: "git.example.com", default: "true" }]));
	process.exit(0);
}
const url = new URL(args.at(-1), "https://git.example.com");
require("node:fs").appendFileSync(process.env.HOME + "/tea.log", url.pathname + url.search + "\\n");
const at = (Number(url.searchParams.get("page")) - 1) * 50;
const answers = {
	"/repos/me/tool/pulls": () => ${JSON.stringify(pulls)}.slice(at, at + 50),
	"/repos/me/tool/actions/runs": () => ({ total_count: ${runs.length}, workflow_runs: ${JSON.stringify(runs)}.slice(at, at + 50) }),
	"/repos/me/tool/actions/workflows": () => ({ workflows: [{ id: "smoke.yml", name: "smoke" }] }),
};
const answer = answers[url.pathname];
console.error("HTTP/1.1 " + (answer ? "200 OK" : "404 Not Found"));
console.log(JSON.stringify(answer ? answer() : {}));
`;

test("given pull requests and CI runs on a Gitea with a login, when the report runs, then it counts them too", () => {
	const f = fixture();
	const cwd = f.repo("tool", "ssh://git@git.example.com/me/tool.git");
	f.session("a", cwd, [model(ago(1, 1), ago(1))]);
	const pull = (number: number, created: number, merged: number | null) => ({
		number, created_at: iso(created), merged_at: merged && iso(merged), updated_at: iso(merged ?? created), head: { label: `feat-${number}` },
	});
	const ci = (id: number, at: number, conclusion: string, number: number) => ({
		id, path: `smoke.yml@refs/pull/${number}/head`, event: "pull_request", status: "completed", conclusion, created_at: iso(at), started_at: iso(at), completed_at: iso(at + HOUR / 2),
	});
	// 60 runs of the week before: more than one of Gitea's pages.
	const before = Array.from({ length: 60 }, (_, i) => ci(100 - i, ago(9, i / 60), "success", 200 + i));
	const pulls = [pull(3, ago(3), ago(1)), pull(2, ago(2), null), ...before.map((_, i) => pull(200 + i, ago(10), ago(9))), pull(1, ago(90), ago(80))];
	writeFileSync(join(f.home, "bin", "tea"), signedIn(pulls, [ci(203, ago(2), "failure", 3), ci(202, ago(2, 1), "cancelled", 3), ci(201, ago(3), "success", 3), ...before, ci(1, ago(80), "success", 1)]));
	chmodSync(join(f.home, "bin", "tea"), 0o755);

	const { pullRequests, checks, notes } = f.report();

	assert.deepEqual(pullRequests, { merged: { current: 1, previous: 60 }, hoursToMerge: { current: 48, previous: 24 } });
	assert.deepEqual(checks["CI smoke"], {
		runs: { current: 2, previous: 60 },
		hours: { current: 1, previous: 30 },
		failures: { current: 1, previous: 0 },
		repeats: { current: 1, previous: 0 },
		caught: { current: 1, previous: 0 },
	});
	assert.doesNotMatch(notes.join("\n"), /pull request/);
	// The branches come with the list of pull requests, not one by one.
	assert.doesNotMatch(readFileSync(join(f.home, "tea.log"), "utf8"), /pulls\/\d/);

	// The store's name for the same repo is not a second one.
	assert.deepEqual(f.report("--repo", "git.example.com/me/tool").pullRequests, pullRequests);
});

test("given a repo on a Gitea and a tea that fails, when the report runs, then it leaves that repo out and still answers", () => {
	const f = fixture();
	f.session("a", f.repo("tool", "ssh://git@git.example.com/me/tool.git"), [model(ago(1, 1), ago(1))]);
	writeFileSync(join(f.home, "bin", "tea"), "#!/bin/sh\nexit 1\n");
	chmodSync(join(f.home, "bin", "tea"), 0o755);
	assert.match(f.report().notes.join("\n"), /No repo on GitHub, or on a Gitea with a tea login/);
});

test("given GitHub down, when the report runs, then only its numbers are left out, and it says so", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(1, 1), ago(1)), ...bash("go test", ago(1), ago(1) + HOUR)]);

	const report = f.report();

	assert.equal(report.pullRequests, null);
	assert.equal(report.time.model.sum.current, 1);
	assert.equal(report.checks["go test"].runs.current, 1);
	assert.ok(report.notes.some((note: string) => /GitHub/.test(note) && /offline/.test(note)));
	assert.match(f.run(), /GitHub/);
});

test("given a loop that waits for a pull request to merge, when the report runs, then it counts as merge train", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [
		...bash('until [ "$(gh api repos/me/app/pulls/7 --jq .merged)" = true ]; do sleep 60; done', ago(1, 3), ago(1, 1)),
		// Reading a pull request once waits for nothing.
		...bash("gh api repos/me/app/pulls/7 --jq .merged", ago(1, 1), ago(1)),
	]);

	const { time } = f.report();

	assert.equal(time.mergeTrain.sum.current, 2);
	assert.equal(time.other.sum.current, 1);
});

test("given heavy jobs from before the structured log, when the report runs, then the plain job log gives them", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("old", cwd, [model(ago(20), ago(20) + HOUR)]);
	const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ");
	/** A line of `jobs.log`: written when the job ends. */
	const line = (end: number) => `${local(end)} slot=1 others=0 waited=1800s ran=3600s exit=1 cwd=${cwd} cmd=go test ./...`;
	f.heavy([{ start: ago(2), run: 3600, waited: 3600, cwd, cmd: ["go", "test"] }]);
	// The second job is in both logs, and is counted once.
	writeFileSync(join(f.home, ".local", "state", "heavy", "jobs.log"), [line(ago(9)), line(ago(2) + HOUR), "a torn li"].join("\n"));

	const { time, checks } = f.report();

	assert.deepEqual(time.heavyQueue.sum, { current: 1, previous: 0.5 });
	assert.deepEqual(checks["go test"].runs, { current: 1, previous: 1 });
	assert.deepEqual(checks["go test"].failures, { current: 0, previous: 1 });
});

test("given a wait through forge, ci-watch.sh or land.sh, when the report runs, then it counts as waiting for CI", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [...bash("forge pr checks 7 --watch", ago(1, 3), ago(1, 2)), ...bash("bash ~/skills/shippediduda/ci-watch.sh --wait 7", ago(1, 2), ago(1)), ...bash("~/skills/shippediduda/land.sh --review bot 7", ago(1), ago(1, -1))]);

	assert.equal(f.report().time.ci.sum.current, 4);
});

test("given a session and its subagent, when the report runs, then a tool only the subagent used counts as used", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const day = ago(1);
	f.session("main", cwd, [loads(day, {}, "web_search", "todo"), used(model(day, day + 1000), { input: 100, cacheRead: 0 }), used(model(day + 2000, day + 3000), { input: 10, cacheRead: 5000 })]);
	f.session("sub", cwd, [loads(day, {}, "web_search"), ...ran("mcp__custom-tools__web_search", {}, day, day + 1000)], "main.jsonl");
	// Older than both weeks: it only says when the tool was last used.
	const old = f.session("old", cwd, [...ran("todo", {}, ago(30), ago(30) + 1000)]);
	utimesSync(old, new Date(ago(30)), new Date(ago(30)));

	const report = f.report();

	const search = part(report, "tool:web_search");
	assert.equal(search.area, "tools");
	assert.deepEqual(search.uses, { current: 1, previous: 0 });
	assert.deepEqual(search.sessions, { current: 2, previous: 0 });
	assert.equal(search.size > 100, true);
	const todo = part(report, "tool:todo");
	assert.deepEqual(todo.uses, { current: 0, previous: 0 });
	assert.equal(todo.lastUsed.slice(0, 10), iso(ago(30)).slice(0, 10));
	// Sent with both requests: new with the first, from the cache with the second.
	assert.equal(todo.tokens.new.current, todo.size);
	assert.equal(todo.tokens.cached.current, todo.size);
});

test("given a part whose use leaves no trace, when the report runs, then it says not measured", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [loads(ago(1), { pibbi_live: "Check before a live change." }), used(model(ago(1), ago(1) + 1000), { input: 100 })]);
	f.stats([{ at: ago(1), session: "a", kind: "guard", name: "read-limit" }]);

	const report = f.report();

	const rule = part(report, "rule:pibbi_live");
	assert.equal(rule.area, "rules and system prompts");
	assert.equal(rule.measured, false);
	assert.equal(rule.uses, null);
	assert.deepEqual(part(report, "guard:read-limit").uses, { current: 1, previous: null });
	// A guard with no event yet may only never have been recorded.
	assert.equal(part(report, "guard:review-push-guard").uses, null);
	assert.match(f.run(), /not measured/);
});

/** A user message with `text`. */
const says = (at: number, text: string): Entry => ({ type: "message", id: `e${++ids}`, timestamp: iso(at), message: { role: "user", content: [{ type: "text", text }], timestamp: at } });

test("given skills, MD files, prompts, agent types and extensions, when the report runs, then each use is counted its own way", () => {
	const f = fixture();
	const cwd = f.repo("app");
	for (const name of ["AGENTS.md", "docs/GUIDE.md", "docs/LOGGED.md", "docs/UNREAD.md"]) f.write(`repos/app/${name}`, "word ".repeat(200));
	execFileSync("git", ["-C", cwd, "add", "-A"]);
	const mine = f.write(".agents/skills/mine/SKILL.md", "---\nname: mine\n---\nDo it.");
	f.write(".agents/skills/scripted/SKILL.md", "Run run.sh.");
	f.write(".agents/skills/other/SKILL.md", "Never read.");
	f.write(".pi/agent/prompts/ship.md", "---\ndescription: x\n---\nShip the branch that is checked out: $ARGUMENTS\n");
	f.write(".pi/agent/agents/Helper.md", "---\nname: Helper\n---\nYou help.");
	f.write(".pi/agent/agents/Idle.md", "You wait.");
	f.write(".pi/agent/extensions/lonely.ts", 'export default (pi) => pi.registerTool({ name: "lonely_tool" });');
	f.write(".pi/agent/extensions/hooky.ts", 'export default (pi) => pi.on("input", () => {});');
	const day = ago(1);
	const catalog = `<available_skills>\n  <skill>\n    <name>mine</name>\n    <description>${"d".repeat(400)}</description>\n    <location>${mine}</location>\n  </skill>\n</available_skills>`;
	f.session("a", cwd, [
		loads(day, { project_context: `<project_instructions path="${cwd}/AGENTS.md">\n${"r".repeat(400)}\n</project_instructions>`, skills: catalog }, "read"),
		says(day, "Ship the branch that is checked out: now"),
		used(model(day, day + 1000), { input: 10 }),
		...ran("read", { path: mine }, day, day + 1000),
		...ran("read", { path: `${cwd}.7-gone/docs/GUIDE.md` }, day, day + 1000),
		...bash("cd docs && head -20 LOGGED.md; bash ~/.agents/skills/scripted/run.sh", day, day + 1000),
		// Working on a skill is no use of it.
		...bash("git diff --stat -- skills/other/SKILL.md skills/other/", day, day + 1000),
		...ran("Agent", { subagent_type: "Helper" }, day, day + 1000),
	]);
	f.session("sub", cwd, [loads(day, { preamble: '<active_agent name="Explore"/>\n' }), used(model(day, day + 1000), { input: 10 })], "a.jsonl");
	f.stats([{ at: day, session: "a", kind: "command", name: "grill-me" }]);

	const report = f.report();

	const uses = (id: string) => part(report, id)?.uses?.current;
	assert.deepEqual(
		Object.fromEntries(["skill:mine", "skill:scripted", "skill:other", "skill:grill-me", "md:app/docs/GUIDE.md", "md:app/docs/LOGGED.md", "md:app/docs/UNREAD.md", "md:app/AGENTS.md", "prompt:ship", "agent:Helper", "agent:Idle", "agent:Explore", "extension:lonely"].map((id) => [id, uses(id)])),
		{ "skill:mine": 1, "skill:scripted": 1, "skill:other": 0, "skill:grill-me": 1, "md:app/docs/GUIDE.md": 1, "md:app/docs/LOGGED.md": 1, "md:app/docs/UNREAD.md": 0, "md:app/AGENTS.md": 1, "prompt:ship": 1, "agent:Helper": 1, "agent:Idle": 0, "agent:Explore": 1, "extension:lonely": 0 },
	);
	assert.equal(part(report, "extension:hooky").measured, false);
	assert.equal(part(report, "md:app/AGENTS.md").area, "MD files");
	assert.equal(part(report, "md:app/AGENTS.md").sessions.current, 1);
	assert.equal(part(report, "skill:mine").tokens.new.current > 100, true);
});

test("given settings with secrets in them, when the report runs, then it lists each setting and prints no secret", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(1, 1), ago(1))]);
	const secrets = ["sk-live-0001", "ghp_0002abcdef", "hunter2-0003", "tok-0004", "swordfish-0005", "pw-0006", "1234567"];
	f.write(
		".pi/agent/settings.json",
		JSON.stringify({
			theme: "dark",
			compaction: { enabled: false },
			apiKey: secrets[0],
			defaultModel: secrets[1],
			sessionPin: Number(secrets[6]),
			packages: [`https://user:${secrets[5]}@host/x`],
			env: { SOME_TOKEN: secrets[3] },
			pibbi: { retroNotes: true, nobodyReadsThis: { deeper: { password: secrets[2] } }, [`https://x:${secrets[4]}@h`]: 1 },
		}),
	);
	f.write("repos/app/.pi/settings.json", JSON.stringify({ pibbi: { verifyGate: { check: `curl -H 'X: ${secrets[3]}'`, mode: "off" } } }));

	const json = f.run("--json");
	const text = f.run();

	for (const secret of secrets) assert.equal(json.includes(secret) || text.includes(secret), false, secret);
	const report = JSON.parse(json);
	const setting = (id: string) => {
		const { area, value, default: preset, read, uses } = part(report, id) ?? {};
		return { area, value, default: preset, read, uses };
	};
	assert.deepEqual(setting("setting:theme"), { area: "settings", value: "dark", default: "system", read: true, uses: null });
	assert.deepEqual(setting("setting:compaction.enabled"), { area: "settings", value: false, default: true, read: true, uses: null });
	assert.deepEqual(setting("setting:pibbi.retroNotes"), { area: "settings", value: true, default: false, read: true, uses: null });
	assert.equal(part(report, "setting:pibbi.nobodyReadsThis").read, false);
	assert.equal(part(report, "setting:app:pibbi.verifyGate.mode").read, true);
});

test("given the usage the provider reported, when the report runs, then it shows how far its estimate is from it", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [loads(ago(1), { preamble: "p".repeat(4000) }), used(model(ago(1), ago(1) + 1000), { input: 500, cacheRead: 1500 })]);

	const { tokens } = f.report();

	assert.deepEqual(
		Object.fromEntries(Object.entries(tokens).map(([name, pair]: [string, any]) => [name, pair.current])),
		{ estimated: 1000, reported: 2000, cached: 1500, new: 500, gapPercent: -50 },
	);
});

test("given unused parts, when the report runs, then the text shows the most expensive first and the list sorts by cost or use", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const lib = f.repo("lib");
	const tool = (name: string, size: number) => ({ name, description: "d".repeat(size), parameters: {} });
	const load = loads(ago(1), {});
	(load.message as Entry).toolsAdded = [tool("small_unused", 400), tool("big_unused", 8000), tool("busy", 40), tool("elsewhere", 80_000)];
	f.session("a", cwd, [load, used(model(ago(1), ago(1) + 1000), { input: 100 }), ...ran("busy", {}, ago(1), ago(1) + 1000)]);
	f.session("b", lib, [...ran("elsewhere", {}, ago(1), ago(1) + 1000)]);

	const text = f.run("--repo", "app");

	const unused = text.slice(text.indexOf("unused"), text.indexOf("\n\n", text.indexOf("unused")));
	assert.ok(unused.indexOf("tool:big_unused") < unused.indexOf("tool:small_unused"), unused);
	// Another repo's session used it this week.
	assert.doesNotMatch(unused, /tool:elsewhere|tool:busy/);
	assert.ok(text.indexOf("tool:big_unused") < text.indexOf("tests and checks"));
	const ids = (...args: string[]) => f.report("--repo", "app", ...args).parts.map((one: any) => one.id).filter((id: string) => /^tool:(busy|big_unused|small_unused)$/.test(id));
	assert.deepEqual(ids(), ["tool:big_unused", "tool:small_unused", "tool:busy"]);
	assert.equal(ids("--sort", "use")[0], "tool:busy");
});

test("given the automatic retro's model runs, when the report runs, then the retro is a part of its own, this week beside the week before", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const lib = f.repo("lib");
	/** One model run of the retro: `hours` long, its log where retro-check.ts keeps them. */
	const retroRun = (id: string, from: number, hours: number, usage: Record<string, number>) => {
		const entries = [used(model(from, from + hours * HOUR), usage)];
		const header = { type: "session", id, timestamp: iso(from), cwd };
		f.write(`.pi/agent/sessions/retro-runs/${iso(from).replace(/[:.]/g, "-")}_${id}.jsonl`, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + '\n{"timestamp":');
	};
	f.session("work", cwd, [used(model(ago(10), ago(10) + 1000), { input: 5 })]);
	retroRun("proposer", ago(1), 1, { input: 100, cacheWrite: 20, cacheRead: 1000 });
	retroRun("challenger", ago(1) + 2 * HOUR, 0.5, { input: 10, cacheRead: 200 });
	retroRun("older", ago(9), 2, { input: 7, cacheRead: 70 });

	const report = f.report("--repo", "lib");
	const retro = part(report, "retro:automatic");

	assert.equal(retro.area, "workflow");
	assert.deepEqual(retro.uses, { current: 2, previous: 1 });
	assert.deepEqual(retro.sessions, { current: 2, previous: 1 });
	assert.deepEqual(retro.hours, { current: 1.5, previous: 2 });
	assert.deepEqual(retro.tokens, { cached: { current: 1200, previous: 70 }, new: { current: 130, previous: 7 } });
	assert.equal(retro.lastUsed, iso(ago(1) + 2.5 * HOUR));
	assert.match(f.run("--repo", "lib"), /^Automatic retro: .*2 \(1\).*1\.5 h \(2 h\)/m);
});

test("given shell syntax around a test run, when the report runs, then only the commands that are run count as checks", () => {
	const f = fixture();
	// No repository here: the directory names it.
	const cwd = join(f.home, "plain");
	mkdirSync(cwd);
	const commands = [
		"go \\\n test ./...",
		"ls # ; cargo test",
		"cat <<END > notes\ndotnet test\nEND\nmake test",
		'cat << "$X"',
		"bash -lc 'npm run lint'",
	];
	f.session("a", cwd, commands.flatMap((command, i) => bash(command, ago(1, 10 - i), ago(1, 9 - i))));

	const { checks } = f.report();

	assert.deepEqual(Object.keys(checks).sort(), ["go test", "make test", "npm run lint"]);
	const bad = f.spawn("--sort", "name");
	assert.equal(bad.status, 2);
	assert.match(bad.stderr, /^usage: /);
});

test("given more CI runs than GitHub lists for one query, when the report runs, then it halves the time and counts them all", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.session("a", cwd, [model(ago(1, 1), ago(1))]);
	const ci = (at: number) => ({ name: "smoke", head_branch: "feat", conclusion: "success", created_at: iso(at), run_started_at: iso(at), updated_at: iso(at + HOUR) });
	// A query longer than ten days claims too many runs to list.
	f.gh(answering([], [ci(ago(12)), ci(ago(2))]).replace("total_count: within.length", "total_count: to - from > 10 * 86_400_000 ? 1001 : within.length"));

	const { checks } = f.report();

	assert.deepEqual(checks["CI smoke"].runs, { current: 1, previous: 1 });
});

test("given a compaction, when the report runs, then later requests send what it loads and its summary", () => {
	const f = fixture();
	const cwd = f.repo("app");
	const at = ago(1);
	const tool = (name: string) => ({ name, description: "d".repeat(400), parameters: {} });
	const compaction = (when: number, fields: Entry): Entry => ({ type: "compaction", id: `e${++ids}`, timestamp: iso(when), summary: "s".repeat(4000), ...fields });
	f.session("a", cwd, [
		loads(at, {}, "dropped"),
		compaction(at + 1000, { systemMessage: { toolsAdded: [tool("kept")] } }),
		compaction(at + 2000, {}),
		used(model(at + 3000, at + 4000), { input: 100 }),
	]);

	const report = f.report();

	assert.equal(part(report, "tool:kept").tokens.new.current > 100, true);
	assert.equal(part(report, "tool:dropped")?.tokens.new.current ?? 0, 0);
	assert.equal(report.tokens.estimated.current > 1000, true);
});

test("given an old session and typed commands, when the report runs, then each part keeps its last use", () => {
	const f = fixture();
	const cwd = f.repo("app");
	f.write(".agents/skills/once/SKILL.md", "Do it once.");
	f.write(".pi/agent/agents/Helper.md", "You help.");
	const doc = f.write("repos/app/OLD.md", "Old.");
	execFileSync("git", ["-C", cwd, "add", "-A"]);
	const system = loads(ago(30), { project_context: `<project_instructions path="${doc}">\nOld.\n</project_instructions>`, preamble: '<active_agent name="Helper"/>' });
	const old = f.session("old", cwd, [system, says(ago(30), '<skill name="once" location="x">'), '{"type":"message","role":"user"']);
	utimesSync(old, new Date(ago(30)), new Date(ago(30)));
	f.session("a", cwd, [model(ago(1, 1), ago(1))]);
	f.stats([
		{ at: ago(1), session: "a", kind: "tool", name: "named_tool" },
		{ at: ago(1), session: "a", kind: "command", name: "mystery" },
	]);

	const report = f.report();

	for (const id of ["skill:once", "md:app/OLD.md", "agent:Helper"]) assert.equal(part(report, id).lastUsed, iso(ago(30)), id);
	assert.equal(part(report, "tool:named_tool").lastUsed, iso(ago(1)));
});

test("given a broken skill link and an extension with an unreadable directory, when the report runs, then it lists the rest", (t) => {
	const f = fixture();
	f.write(".agents/skills/fine/SKILL.md", "Fine.");
	symlinkSync(join(f.home, "gone"), join(f.home, ".agents", "skills", "broken"));
	f.write(".pi/agent/extensions/shut/index.ts", 'export default (pi) => pi.registerTool({ name: "shut_tool" });');
	const locked = join(f.agent, "extensions", "shut", "locked");
	mkdirSync(locked, { mode: 0 });
	t.after(() => chmodSync(locked, 0o700));

	const report = f.report();

	assert.ok(part(report, "skill:fine"));
	assert.equal(part(report, "skill:broken"), undefined);
});

test("given a copy that cannot find Pi, when the report runs, then it does not say a setting of Pi's is unread", () => {
	const f = fixture();
	const hooks = f.write("no-pi.mjs", 'export const resolve = (name, context, next) => { if (name === "@earendil-works/pi-coding-agent") throw new Error("not installed"); return next(name, context); };');
	const preload = f.write("preload.mjs", `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(hooks).href)});`);
	f.extra.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`;
	f.write(".pi/agent/settings.json", JSON.stringify({ nobodyReadsThisEither: true }));

	const setting = part(f.report(), "setting:nobodyReadsThisEither");

	assert.equal(setting.read, null);
});

test("inventory includes skills shipped through the package manifest", () => {
	assert.ok(inventory([]).skills.has("context-retrieval"));
});

test("given a doc of a checkout outside ~/repos, when it is named, then it takes the name of the deepest repo holding it", () => {
	assert.equal(mdName("/srv/app/docs/A.md", ["/srv/app"]), "app/docs/A.md");
	assert.equal(mdName("/srv/app/sub/A.md", ["/srv/app", "/srv/app/sub"]), "sub/A.md");
});
