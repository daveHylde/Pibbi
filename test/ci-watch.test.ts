import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// herr-nilsson's ci-watch.sh against a fake gh and sleep on PATH, a temp exit-file dir and a temp mail root.
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson");
const SCRIPT = path.join(SKILLS, "ci-watch.sh");

// What gh 2.108.0 writes on stderr after `gh pr view` of an open PR when it detects an agent (cli/cli's
// pkg/cmd/event/shared/hint.go).
const HINT = `hint: if you need to wait for this pull request to be reviewed, merged, or closed before continuing, use this instead of polling:
    gh event listen --resource https://github.com/o/r/pull/7 --event com.github.pull_request.review.submitted.v1,com.github.pull_request.state.changed.v1
  - It prints the first event as a JSON line on stdout and exits; run it again to wait for the next one.
  - Add \`--timeout\` to stop waiting after a while, for example \`--timeout 30m\`; it then exits with status 8.
  - Events carry no details; read the pull request to see what changed.
  - It misses changes made before it starts, so read the pull request once it is running.
  - See \`gh event listen --help\` for other event types.`;

/**
 * A fake gh for ci-watch.sh in the temp dir $FAKE. Each file there lists what successive calls answer, one per line, the
 * last repeating: `answers` (`gh pr checks --watch`), `snapshot` (`gh pr checks` without --watch), `seen` (the PR's head
 * SHA), `tip` (its branch's head), `running` (how many of the head's runs are unfinished).
 */
const GH = `#!/usr/bin/env bash
next() {
  n=$(( $(cat "$FAKE/$1.n" 2>/dev/null || echo 0) + 1 )); echo $n >"$FAKE/$1.n"
  a=$(sed -n "\${n}p" "$FAKE/$1"); [ -n "$a" ] || a=$(tail -n 1 "$FAKE/$1"); echo "$a"
}
checks() {
  case $1 in
    none) echo "no checks reported on the 'x' branch" >&2; exit 1 ;;
    fail) echo "some check failed" >&2; exit 1 ;;
    silent|pending) exit 8 ;;
    *) exit 0 ;;
  esac
}
case "$1 $2" in
  "pr view")
    cat "$FAKE/hint" >&2
    [ ! -f "$FAKE/noHead" ] || { echo "GraphQL: Could not resolve to a PullRequest" >&2; exit 1; }
    case "$*" in *headRefName*) echo "$(next seen) feat" ;; *) next seen ;; esac ;;
  "api repos/{owner}/{repo}/git/ref/heads/feat") next tip ;;
  "run list")
    case "$*" in
      "run list --commit "*" --limit 1 --json databaseId --jq .[].databaseId")
        r=$(( $(cat "$FAKE/runs" 2>/dev/null || echo 0) + 1 )); echo $r >"$FAKE/runs"
        [ $r -gt "$(cat "$FAKE/runsAfter")" ] && echo 42 ;;
      "run list --commit "*" --limit 100 --json status --jq "*) next running ;;
      *) echo "bad run list: $*" >&2; exit 1 ;;
    esac ;;
  "pr checks")
    case "$*" in *--watch*) checks "$(next answers)" ;; *) checks "$(next snapshot)" ;; esac ;;
esac
`;

interface Opts {
	runsAfter?: number;
	noHead?: boolean;
	brokenMail?: boolean;
	hint?: boolean;
	seen?: string;
	tip?: string;
	snapshot?: string;
	running?: string;
}

/**
 * Runs ci-watch.sh 7 once. answers: what each `gh pr checks --watch` call does in turn (the last repeats): `none` (gh's
 * "no checks reported"), `fail`, `silent` (fails with no error), `ok`. opts: the other answers GH reads, space
 * separated. pane: $HERDR_PANE_ID, or none. brokenMail: the mail root cannot be made, so `mail.sh claim` fails.
 */
function run(answers: string, pane?: string, opts: Opts = {}) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-"));
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	if (opts.brokenMail) fs.writeFileSync(path.join(T, "state"), "a file, not a folder");
	fs.writeFileSync(path.join(T, "hint"), opts.hint ? `${HINT}\n` : "");
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${T}/slept"\n`, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "herdr"), `#!/usr/bin/env bash\necho "$*" >>"${T}/herdr-calls"\n`, { mode: 0o755 });
	const lists = { answers, snapshot: "ok", seen: "abc123", tip: opts.seen ?? "abc123", running: "0", ...opts };
	for (const name of ["answers", "snapshot", "seen", "tip", "running"] as const) fs.writeFileSync(path.join(T, name), lists[name].split(" ").join("\n") + "\n");
	fs.writeFileSync(path.join(T, "runsAfter"), `${opts.runsAfter ?? 0}\n`);
	if (opts.noHead) fs.writeFileSync(path.join(T, "noHead"), "");
	fs.writeFileSync(path.join(bin, "gh"), GH, { mode: 0o755 });
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(T, "state"), CI_WATCH_DIR: T, FAKE: T };
	delete env.HERDR_PANE_ID;
	if (pane) env.HERDR_PANE_ID = pane;
	const r = spawnSync("bash", [SCRIPT, "7"], { env, encoding: "utf8" });
	const read = (f: string) => (fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), "utf8") : "");
	const mailRoot = path.join(T, "state", "herr-nilsson", "mail");
	const box = (name: string) => {
		const dir = path.join(mailRoot, name, "new");
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")) : undefined;
	};
	const slept = read("slept").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0);
	return {
		status: r.status,
		exit: read("ci-7.exit").trim(),
		head: read("ci-7.head").trim(),
		err: read("ci-7.err"),
		calls: Number(read("answers.n")),
		runs: Number(read("runs")),
		herdr: read("herdr-calls"),
		slept,
		box,
		mailRoot,
	};
}

/** An env that can never reach the real mail root or this session's pane: temp state, no HERDR_PANE_ID. */
function isolated(T: string, bin: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(T, "state"), CI_WATCH_DIR: T };
	delete env.HERDR_PANE_ID;
	return env;
}

/** Runs `ci-watch.sh --wait 7 [secs]` against a CI_WATCH_DIR holding `files`, with a fake sleep. */
function checkIn(files: Record<string, string>, secs?: string) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-wait-"));
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${T}/slept"\n`, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "gh"), GH, { mode: 0o755 });
	for (const [f, text] of Object.entries({ hint: "", seen: "abc123\n", tip: "abc123\n", ...files })) fs.writeFileSync(path.join(T, f), text);
	const r = spawnSync("bash", [SCRIPT, "--wait", "7", ...(secs ? [secs] : [])], { env: { ...isolated(T, bin), FAKE: T }, encoding: "utf8" });
	const slept = fs.existsSync(path.join(T, "slept")) ? fs.readFileSync(path.join(T, "slept"), "utf8").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0) : 0;
	return { status: r.status, out: r.stdout, slept };
}

test("ci-watch.sh in a herdr pane: green writes exit 0 and mails `ci #N: green` to the box it claimed for the pane", () => {
	const r = run("ok", "w1:p3");
	assert.equal(r.status, 0);
	assert.equal(r.exit, "0");
	assert.equal(r.err, "");
	assert.equal(fs.readFileSync(path.join(r.mailRoot, "ci-w1_p3", "pane"), "utf8").trim(), "w1:p3");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: green"]);
});

test("ci-watch.sh in a herdr pane: red mails the exit code and gh's last error line", () => {
	const r = run("fail", "w1:p3");
	assert.equal(r.exit, "1");
	assert.match(r.err, /some check failed/);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: red (exit 1): some check failed"]);
});

test("ci-watch.sh in a herdr pane: a red with no error line mails just the exit code", () => {
	const r = run("silent", "w1:p3");
	assert.equal(r.exit, "8");
	assert.equal(r.err, "");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: red (exit 8)"]);
});

test("ci-watch.sh whose mailbox claim fails still writes the exit file, and sends nothing: no mail, no herdr prompt", () => {
	const r = run("ok", "w1:p3", { brokenMail: true });
	assert.equal(r.status, 0);
	assert.equal(r.exit, "0");
	assert.equal(r.herdr, "");
	assert.equal(fs.statSync(path.join(path.dirname(r.mailRoot), "..")).isFile(), true);
});

test("ci-watch.sh --wait prints the exit code and errors at once when the watch is done, else waits at most 5 minutes and exits 3, silent", () => {
	assert.deepEqual(checkIn({ "ci-7.exit": "1\n", "ci-7.err": "some check failed\n" }), { status: 0, out: "1\nsome check failed\n", slept: 0 });
	assert.deepEqual(checkIn({ "ci-7.exit": "0\n" }), { status: 0, out: "0\n", slept: 0 });
	const pending = checkIn({});
	assert.deepEqual([pending.status, pending.out], [3, ""]);
	assert.equal(pending.slept, 270, "the default check-in stays under the harness's 5-minute call limit");
	assert.deepEqual(checkIn({}, "30"), { status: 3, out: "", slept: 30 });
});

test("ci-watch.sh --wait never prints an older head's leftover result, as right after a push (Jobbi #3180)", () => {
	const left = { "ci-7.exit": "0\n", "ci-7.head": "old\n" };
	// The branch has the new head; the PR may not show it yet.
	const pushed = checkIn({ ...left, seen: "old\n", tip: "new\n" }, "30");
	assert.deepEqual(pushed, { status: 3, out: "", slept: 30 });
	assert.deepEqual(checkIn({ ...left, seen: "old\n", tip: "old\n" }), { status: 0, out: "0\n", slept: 0 });
});

test("ci-watch.sh records the head its result is for", () => {
	assert.equal(run("ok").head, "abc123");
});

test("ci-watch.sh rejects a PR argument that is not a number: usage, exit 2, no gh call, no mail", () => {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-arg-"));
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash\necho "$*" >>"${T}/gh-calls"\n`, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "sleep"), "#!/usr/bin/env bash\n", { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "timeout"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
	for (const args of [["--wat"], ["7x"], [], ["--wait", "x"], ["--wait", "7", "soon"]]) {
		// A pane is set on purpose: a bad argument must not claim or mail even inside herdr. The state dir is a temp one.
		const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...isolated(T, bin), HERDR_PANE_ID: "w1:p3" }, encoding: "utf8" });
		assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
		assert.match(r.stderr, /usage: ci-watch\.sh <pr>/);
	}
	assert.equal(fs.existsSync(path.join(T, "gh-calls")), false);
	assert.equal(fs.existsSync(path.join(T, "state")), false);
});

test("ci-watch.sh outside herdr writes only the exit and error files, no mailbox", () => {
	const r = run("ok");
	assert.equal(r.exit, "0");
	assert.equal(fs.existsSync(r.mailRoot), false);
});

test("ci-watch.sh retries 'no checks reported' for about a minute, and nothing else (Pibbi #226)", () => {
	// Checks register a little after the run: the watch rides it out and reports green, with no stale error.
	const late = run("none none ok");
	assert.deepEqual([late.exit, late.calls, late.err], ["0", 3, ""]);
	// Never registered: gives up after 30–60 s of retries and reports gh's message.
	const never = run("none");
	assert.notEqual(never.exit, "0");
	assert.match(never.err, /no checks reported/);
	assert.ok(never.slept >= 30 && never.slept <= 60, `retried for ${never.slept}s`);
	// A real failure is not retried.
	const failed = run("fail ok");
	assert.deepEqual([failed.exit, failed.calls], ["1", 1]);
	assert.match(failed.err, /some check failed/);
});

test("ci-watch.sh watches only once the PR head has a run, so it never reports the previous head's checks (Jobbi #2673)", () => {
	const late = run("ok", undefined, { runsAfter: 2 });
	assert.deepEqual([late.exit, late.runs, late.calls, late.slept], ["0", 3, 1, 30]);
	// No run within 3 minutes: it watches anyway.
	const none = run("ok", undefined, { runsAfter: 99 });
	assert.deepEqual([none.exit, none.runs, none.calls, none.slept], ["0", 18, 1, 190]);
	// No head to look up: red with gh's error, no watch.
	const gone = run("ok", "w1:p3", { noHead: true });
	assert.deepEqual([gone.exit, gone.calls], ["1", 0]);
	assert.deepEqual(gone.box("ci-w1_p3"), ["ci #7: red (exit 1): GraphQL: Could not resolve to a PullRequest"]);
});

test("ci-watch.sh keeps gh's usage hint out of the error file and the mail, and real gh errors in (Jobbi #3180)", () => {
	const green = run("ok", "w1:p3", { hint: true });
	assert.deepEqual([green.exit, green.err, green.box("ci-w1_p3")], ["0", "", ["ci #7: green"]]);
	const red = run("fail", "w1:p3", { hint: true });
	assert.deepEqual([red.err, red.box("ci-w1_p3")], ["some check failed\n", ["ci #7: red (exit 1): some check failed"]]);
	const gone = run("ok", "w1:p3", { hint: true, noHead: true });
	assert.match(gone.err, /Could not resolve to a PullRequest/);
});

test("ci-watch.sh waits for the PR to show a head just pushed to its branch, so the old head's checks never count (Jobbi #3180)", () => {
	const lag = run("ok", undefined, { seen: "old old new", tip: "new" });
	assert.deepEqual([lag.exit, lag.calls, lag.slept], ["0", 1, 30]);
	// The PR never catches up: the old head's green is not reported, and the time bound ends red.
	const stuck = run("ok", "w1:p3", { seen: "old", tip: "new" });
	assert.equal(stuck.exit, "124");
	assert.match(stuck.box("ci-w1_p3")![0], /^ci #7: red \(exit 124\): .*not settled after 30 minutes/);
});

test("ci-watch.sh starts over when the head moves during the watch, and reports the new head's result", () => {
	const red = run("ok fail", undefined, { seen: "a b" });
	assert.deepEqual([red.exit, red.calls, red.err], ["1", 2, "some check failed\n"]);
	// The old head's failure is not the new head's result.
	const green = run("fail ok", undefined, { seen: "a b" });
	assert.deepEqual([green.exit, green.calls, green.err], ["0", 2, ""]);
});

test("ci-watch.sh is green only once no check or run on the head is unfinished, late ones included", () => {
	const lateCheck = run("ok", undefined, { snapshot: "pending ok" });
	assert.deepEqual([lateCheck.exit, lateCheck.calls], ["0", 2]);
	const lateRun = run("ok", undefined, { running: "1 0" });
	assert.deepEqual([lateRun.exit, lateRun.calls], ["0", 2]);
	const lateFail = run("ok", undefined, { snapshot: "fail" });
	assert.deepEqual([lateFail.exit, lateFail.err], ["1", "some check failed\n"]);
	const never = run("ok", undefined, { running: "1" });
	assert.equal(never.exit, "124");
	assert.match(never.err, /not settled after 30 minutes/);
});

test("ci-watch.sh is executable", () => {
	assert.ok(fs.statSync(SCRIPT).mode & 0o100);
});
