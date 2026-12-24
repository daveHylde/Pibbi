import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import { inParts } from "./parts.ts";

const test = inParts(4); // also run by ci-watch.part*.test.ts

// herr-nilsson's ci-watch.sh against a fake gh on PATH, fake sleep, date and timeout, a temp exit-file dir and a temp mail root.
const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson");
const SCRIPT = path.join(SKILLS, "ci-watch.sh");
const GH_REST = path.join(path.dirname(fileURLToPath(import.meta.url)), "gh-rest.sh");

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
 * SHA, `err` a failed `gh pr view`, `mute` one with no error), `tip` (its branch's head, `err` a failed ref lookup), `running` (how many of the
 * head's runs are unfinished). `restarts`: a new watch drops the old result during the head lookup. `state` and `fork` go through the script's own --jq. Each call takes `takes` seconds of
 * the fake clock, cut off at the limit the fake timeout set.
 */
const GH = `#!/bin/bash
. "$GH_REST"
read_or() { if [ -f "$1" ]; then echo "$(<"$1")"; else echo "$2"; fi; }
next() {
  local n lines
  n=$(( $(read_or "$FAKE/$1.n" 0) + 1 )); echo $n >"$FAKE/$1.n"
  mapfile -t lines <"$FAKE/$1"; echo "\${lines[n-1]:-\${lines[-1]}}"
}
pass() { echo $(( $(<"$FAKE/clock") + $1 )) >"$FAKE/clock"; }
takes=$(read_or "$FAKE/takes" 0)
if [ -n "\${LIMIT:-}" ] && [ "$takes" -gt "$LIMIT" ]; then pass "$LIMIT"; exit 124; fi
pass "$takes"
checks() {
  case $1 in
    none) pass "$(cat "$FAKE/noneTakes")"; echo "no checks reported on the 'x' branch" >&2; exit 1 ;;
    fail) echo '[{"bucket":"fail"}]' ;;
    error) echo "HTTP 403: API rate limit exceeded" >&2; exit 1 ;;
    silent) exit 1 ;;
    pending) echo '[{"bucket":"pending"}]' ;;
    cancel) echo '[{"bucket":"pass"},{"bucket":"cancel"}]' ;;
    named) echo '[{"bucket":"pass"},{"bucket":"fail"},{"bucket":"cancel"}]' ;;
    hang) pass "$LIMIT"; exit 124 ;;
    slow) [ "$LIMIT" -ge 1700 ] || { pass "$LIMIT"; exit 124; }; pass 1700; exit 0 ;;
    newer) HERDR_PANE_ID=$(cat "$FAKE/newerPane") LIMIT= bash "$SCRIPT" 7 >/dev/null; echo '[{"bucket":"fail"}]' ;;
    *) exit 0 ;;
  esac
}
case "$1 $2" in
  "pr view")
    cat "$FAKE/hint" >&2
    [ ! -f "$FAKE/restarts" ] || rm -f "$FAKE/ci-7.exit" "$FAKE/ci-7.head"
    [ ! -f "$FAKE/noHead" ] || { echo "GraphQL: Could not resolve to a PullRequest" >&2; exit 1; }
    sha=$(next seen)
    [ "$sha" != mute ] || exit 1
    [ "$sha" != err ] || { echo "error connecting to api.github.com" >&2; exit 1; }
    case "$*" in
      *headRefName*)
        jq -nr --arg sha "$sha" --arg state "$(read_or "$FAKE/state-pr" OPEN)" --argjson fork "$(read_or "$FAKE/fork" false)" \\
          '{headRefOid: $sha, headRefName: "feat", state: $state, isCrossRepository: $fork}' | jq -r "\${@: -1}" ;;
      *) echo "$sha" ;;
    esac ;;
  "api repos/{owner}/{repo}/git/ref/heads/feat")
    sha=$(next tip)
    [ "$sha" != err ] || { echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    echo "$sha" ;;
  "run list")
    case "$*" in
      "run list --commit "*" --limit 1 --json databaseId --jq .[].databaseId")
        r=$(( $(read_or "$FAKE/runs" 0) + 1 )); echo $r >"$FAKE/runs"
        [ $r -gt "$(<"$FAKE/runsAfter")" ] && echo 42 ;;
      "run list --commit "*" --limit 100 --json status --jq "*)
        n=$(next running)
        case $n in
          err) echo "HTTP 502" >&2; exit 1 ;;
          hang) pass "$LIMIT"; exit 124 ;;
          *) echo "$n" ;;
        esac ;;
      "run list --commit "*" --json databaseId,workflowName,status,conclusion,createdAt")
        [ "$(read_or "$FAKE/latest" "")" != unreadable ] || { echo "gh: HTTP 502" >&2; exit 1; }
        echo '[{"databaseId":1,"workflowName":"ci","status":"completed","conclusion":"cancelled","createdAt":"2026-12-20T09:00:00Z"}]' |
          jq -c --arg c "$(read_or "$FAKE/latest" cancelled)" '. + [.[0] | .databaseId = 2 | .conclusion = $c | .createdAt = "2026-12-20T10:00:00Z"]' ;;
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
	state?: string;
	fork?: boolean;
	takes?: number;
	noneTakes?: number;
	newerPane?: string;
	noTemp?: boolean;
	noOwner?: boolean;
	/** forge as on Gitea: red on a cancelled check, watched or not, with no error. */
	gitea?: boolean;
	files?: Record<string, string>;
}

/**
 * A temp dir with fake gh and herdr on PATH, and fake sleep, date and timeout as functions every bash reads from $BASH_ENV:
 * only sleep and gh move the fake clock `date` reads. Functions, so that a watch's hundreds of looks start no process
 * for them.
 */
function fakes(prefix: string) {
	const T = tmpDir(prefix);
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	const tool = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
	fs.writeFileSync(
		path.join(T, "bash_env"),
		`sleep() { echo "$1" >>"${T}/slept"; echo $(( $(<"${T}/clock") + $1 )) >"${T}/clock"; }
date() { echo "$(<"${T}/clock")"; }
timeout() {
	local -x LIMIT=$1; shift
	# A hung look: killed at its limit with nothing on stderr.
	case $1 in */ci-green.sh) [ ! -f "${T}/hungLook" ] || { echo $(( $(<"${T}/clock") + LIMIT )) >"${T}/clock"; return 124; } ;; esac
	command "$@"
}
`,
	);
	tool("herdr", `echo "$*" >>"${T}/herdr-calls"`);
	fs.writeFileSync(path.join(bin, "gh"), GH, { mode: 0o755 });
	fs.writeFileSync(path.join(T, "clock"), "1000\n");
	const read = (f: string) => (fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), "utf8") : "");
	const slept = () => read("slept").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0);
	const elapsed = () => Number(read("clock")) - 1000;
	return { T, bin, read, slept, elapsed };
}

/**
 * Runs ci-watch.sh 7 once. answers: what each `gh pr checks --watch` call does in turn (the last repeats): `none` (gh's
 * "no checks reported"), `fail` (a failed check), `error` (a failed call), `silent` (a failed call with no error), `hang` (outlives its timeout), `slow` (green after 1700 s,
 * if its timeout allows), `newer` (a second watch, pane w1:p4, runs to its end meanwhile; this call then fails), `ok`.
 * opts: the other answers GH reads, space separated. pane: $HERDR_PANE_ID, or none. brokenMail: the mail root cannot be
 * made, so `mail.sh claim` fails.
 */
function run(answers: string, pane?: string, opts: Opts = {}) {
	const { T, bin, read, slept, elapsed } = fakes("ci-watch-");
	if (opts.brokenMail) fs.writeFileSync(path.join(T, "state"), "a file, not a folder");
	fs.writeFileSync(path.join(T, "hint"), opts.hint ? `${HINT}\n` : "");
	const lists = { answers, snapshot: "ok", seen: "abc123", tip: opts.seen ?? "abc123", running: "0", ...opts };
	for (const name of ["answers", "snapshot", "seen", "tip", "running"] as const) fs.writeFileSync(path.join(T, name), lists[name].split(" ").join("\n") + "\n");
	fs.writeFileSync(path.join(T, "runsAfter"), `${opts.runsAfter ?? 0}\n`);
	fs.writeFileSync(path.join(T, "noneTakes"), `${opts.noneTakes ?? 0}\n`);
	fs.writeFileSync(path.join(T, "takes"), `${opts.takes ?? 0}\n`);
	if (opts.state) fs.writeFileSync(path.join(T, "state-pr"), opts.state);
	if (opts.fork) fs.writeFileSync(path.join(T, "fork"), "true");
	if (opts.noHead) fs.writeFileSync(path.join(T, "noHead"), "");
	fs.writeFileSync(path.join(T, "newerPane"), opts.newerPane ?? "w1:p4");
	if (opts.noTemp) fs.writeFileSync(path.join(bin, "mktemp"), "#!/usr/bin/env bash\necho 'No space left on device' >&2; exit 1\n", { mode: 0o755 });
	if (opts.noOwner) fs.mkdirSync(path.join(T, "ci-7.pid"));
	for (const [f, text] of Object.entries(opts.files ?? {})) fs.writeFileSync(path.join(T, f), text);
	let script = SCRIPT;
	if (opts.gitea) {
		const copy = path.join(T, "copy");
		fs.cpSync(path.dirname(SKILLS), path.join(copy, "skills/pibbi"), { recursive: true });
		fs.mkdirSync(path.join(copy, "scripts/bin"), { recursive: true });
		const real = path.resolve(SKILLS, "../../../scripts/bin/forge");
		fs.writeFileSync(path.join(copy, "scripts/bin/forge"), `#!/usr/bin/env bash\n[ "$1 $2" = "pr checks" ] || exec "${real}" "$@"\nout=$("${real}" "$@"); rc=$?; [ -z "$out" ] || echo "$out"\n[ $rc != 0 ] || ! grep -q cancel <<<"$out" || exit 1\nexit $rc\n`, { mode: 0o755 });
		script = path.join(copy, "skills/pibbi/herr-nilsson/ci-watch.sh");
	}
	const env: NodeJS.ProcessEnv = { ...isolated(T, bin), FAKE: T, SCRIPT, GH_REST };
	if (pane) env.HERDR_PANE_ID = pane;
	const r = spawnSync("bash", [script, "7"], { env, encoding: "utf8" });
	const mailRoot = path.join(T, "state", "herr-nilsson", "mail");
	const box = (name: string) => {
		const dir = path.join(mailRoot, name, "new");
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")) : undefined;
	};
	return {
		status: r.status,
		exit: read("ci-7.exit").trim(),
		head: read("ci-7.head").trim(),
		err: read("ci-7.err"),
		calls: Number(read("answers.n")),
		runs: Number(read("runs")),
		herdr: read("herdr-calls"),
		files: fs.readdirSync(T).filter((f) => f.startsWith("ci-7.")).sort(),
		slept: slept(),
		elapsed: elapsed(),
		box,
		mailRoot,
	};
}

/** An env that can never reach the real mail root or this session's pane: temp state, no HERDR_PANE_ID. */
function isolated(T: string, bin: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(T, "state"), CI_WATCH_DIR: T, BASH_ENV: path.join(T, "bash_env") };
	delete env.HERDR_PANE_ID;
	delete env.LIMIT;
	return env;
}

/** Runs `ci-watch.sh --wait 7 [secs]` against a CI_WATCH_DIR holding `files`. */
function checkIn(files: Record<string, string>, secs?: string) {
	const { T, bin, slept, elapsed } = fakes("ci-watch-wait-");
	for (const [f, text] of Object.entries({ hint: "", seen: "abc123\n", tip: "abc123\n", ...files })) fs.writeFileSync(path.join(T, f), text);
	const r = spawnSync("bash", [SCRIPT, "--wait", "7", ...(secs ? [secs] : [])], { env: { ...isolated(T, bin), FAKE: T, GH_REST }, encoding: "utf8" });
	return { status: r.status, out: r.stdout, errOut: r.stderr, slept: slept(), elapsed: elapsed() };
}

test("ci-watch.sh in a herdr pane: green writes exit 0 and mails `ci #N: green` to the box it claimed for the pane", () => {
	const r = run("ok", "w1:p3");
	assert.equal(r.status, 0);
	assert.equal(r.exit, "0");
	assert.equal(r.err, "");
	assert.equal(fs.readFileSync(path.join(r.mailRoot, "ci-w1_p3", "pane"), "utf8").trim(), "w1:p3");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: green"]);
});

test("ci-watch.sh in a herdr pane: red mails the exit code and the failed check", () => {
	const r = run("fail", "w1:p3");
	assert.equal(r.exit, "1");
	assert.equal(r.err, "failed: check 0\n");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: red (exit 1): failed: check 0"]);
});

test("ci-watch.sh in a herdr pane: a failed call with no error line mails just the exit code", () => {
	const r = run("silent", "w1:p3");
	assert.equal(r.exit, "75");
	assert.equal(r.err, "");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75)"]);
});

test("ci-watch.sh whose mailbox claim fails still writes the exit file, and sends nothing: no mail, no herdr prompt", () => {
	const r = run("ok", "w1:p3", { brokenMail: true });
	assert.equal(r.status, 0);
	assert.equal(r.exit, "0");
	assert.equal(r.herdr, "");
	assert.equal(fs.statSync(path.join(path.dirname(r.mailRoot), "..")).isFile(), true);
});

/** The outcome of a check-in that the older tests compare whole. */
const brief = ({ status, out, slept }: ReturnType<typeof checkIn>) => ({ status, out, slept });

test("ci-watch.sh --wait prints the exit code and errors at once when the watch is done, else waits at most 5 minutes and exits 3, silent", () => {
	assert.deepEqual(brief(checkIn({ "ci-7.exit": "1\n", "ci-7.err": "failed: check 0\n" })), { status: 0, out: "1\nfailed: check 0\n", slept: 0 });
	assert.deepEqual(brief(checkIn({ "ci-7.exit": "0\n", "ci-7.head": "abc123\n" })), { status: 0, out: "0\n", slept: 0 });
	const pending = checkIn({});
	assert.deepEqual([pending.status, pending.out, pending.errOut], [3, "", ""]);
	assert.ok(pending.slept >= 240 && pending.slept <= 270, `the default check-in stays under the harness's 5-minute call limit: ${pending.slept}s`);
	assert.deepEqual(brief(checkIn({}, "30")), { status: 3, out: "", slept: 30 });
});

test("ci-watch.sh --wait never prints an older head's leftover result, as right after a push (Jobbi #3180)", () => {
	const left = { "ci-7.exit": "0\n", "ci-7.head": "old\n" };
	// The branch has the new head; the PR may not show it yet.
	const pushed = checkIn({ ...left, seen: "old\n", tip: "new\n" }, "30");
	assert.deepEqual(brief(pushed), { status: 3, out: "", slept: 30 });
	assert.equal(pushed.errOut, "ci-watch: the result is for head old but the branch is at new; start a new watch if none is running\n");
	assert.deepEqual(brief(checkIn({ ...left, seen: "old\n", tip: "old\n" })), { status: 0, out: "0\n", slept: 0 });
});

test("ci-watch.sh --wait never accepts a green result with no head: nothing says which head passed", () => {
	const r = checkIn({ "ci-7.exit": "0\n" }, "30");
	assert.deepEqual([r.status, r.out], [3, ""]);
	assert.equal(r.errOut, "ci-watch: the green result names no head; start a new watch if none is running\n");
});

test("ci-watch.sh --wait drops a result a new watch clears while the head is looked up, the same head's too", () => {
	const lefts: Record<string, string>[] = [{ "ci-7.exit": "0\n", "ci-7.head": "abc123\n" }, { "ci-7.exit": "1\n", "ci-7.head": "abc123\n" }, { "ci-7.exit": "1\n" }];
	for (const files of lefts) {
		const r = checkIn({ ...files, restarts: "" }, "30");
		assert.deepEqual([r.status, r.out, r.errOut], [3, "", ""], JSON.stringify(files));
	}
});

test("ci-watch.sh --wait prints an unknown with no head though the lookup fails: a failed lookup is what made it", () => {
	assert.deepEqual(brief(checkIn({ "ci-7.exit": "75\n", seen: "err\n" })), { status: 0, out: "75\n", slept: 0 });
});

test("ci-watch.sh that cannot list the head's runs says why when its time is up, and only then", () => {
	const r = run("ok", "w1:p3", { running: "err" });
	assert.equal(r.exit, "75");
	assert.match(r.err, /had not settled after 30 minutes\nHTTP 502\n$/);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75): HTTP 502"]);
	assert.equal(run("ok", undefined, { running: "err 0" }).err, "");
});

test("ci-watch.sh that cannot record itself as the owner exits 2 and keeps the old result", () => {
	const r = run("ok", undefined, { noOwner: true, files: { "ci-7.exit": "1\n", "ci-7.head": "abc123\n" } });
	assert.deepEqual([r.status, r.exit, r.head, r.calls], [2, "1", "abc123", 0]);
});

test("ci-watch.sh --wait never accepts a result while the head lookup fails, and says why at the deadline", () => {
	const left = { "ci-7.exit": "0\n", "ci-7.head": "abc123\n" };
	for (const [files, error] of [
		[{ tip: "err\n" }, /HTTP 404/],
		[{ seen: "err\n" }, /error connecting to api\.github\.com/],
		[{ seen: "mute\n" }, /^ci-watch: the head lookup failed\n$/],
	] as const) {
		const r = checkIn({ ...left, ...files }, "30");
		assert.deepEqual(brief(r), { status: 3, out: "", slept: 30 });
		assert.match(r.errOut, error);
	}
});

test("ci-watch.sh --wait takes a closed or fork PR's head from the PR view, with no branch lookup", () => {
	const unbranched: Record<string, string>[] = [{ "state-pr": "CLOSED" }, { "state-pr": "MERGED" }, { fork: "true" }];
	for (const files of unbranched) {
		const r = checkIn({ "ci-7.exit": "0\n", "ci-7.head": "abc123\n", tip: "err\n", ...files });
		assert.deepEqual(brief(r), { status: 0, out: "0\n", slept: 0 }, JSON.stringify(files));
	}
});

test("ci-watch.sh records the head its result is for", () => {
	assert.equal(run("ok").head, "abc123");
});

test("ci-watch.sh rejects a PR argument that is not a number: usage, exit 2, no gh call, no mail", () => {
	const T = tmpDir("ci-watch-arg-");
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

test("ci-watch.sh retries 'no checks reported' for about a minute, but never a failed check (Pibbi #226)", () => {
	// Checks register a little after the run: the watch rides it out and reports green, with no stale error.
	const late = run("none none ok");
	assert.deepEqual([late.exit, late.calls, late.err], ["0", 3, ""]);
	// Never registered: gives up after 30–60 s of retries and reports gh's message.
	const never = run("none");
	assert.equal(never.exit, "75");
	assert.match(never.err, /no checks reported/);
	assert.ok(never.slept >= 30 && never.slept <= 60, `retried for ${never.slept}s`);
	// A real failure is not retried.
	const failed = run("fail ok");
	assert.deepEqual([failed.exit, failed.calls], ["1", 1]);
	assert.match(failed.err, /failed: check 0/);
});

test("ci-watch.sh retries a failed watch call, then mails unknown with its error", () => {
	const late = run("error error ok");
	assert.deepEqual([late.exit, late.calls, late.err], ["0", 3, ""]);
	const never = run("error", "w1:p3");
	assert.deepEqual([never.exit, never.calls, never.slept], ["75", 7, 60]);
	assert.deepEqual(never.box("ci-w1_p3"), ["ci #7: unknown (exit 75): HTTP 403: API rate limit exceeded"]);
});

test("ci-watch.sh goes round again when the second look fails, and is unknown, not red, if it fails until the time is up", () => {
	const once = run("ok", undefined, { snapshot: "error ok" });
	assert.deepEqual([once.exit, once.calls, once.err], ["0", 2, ""]);
	for (const snapshot of ["error", "hang"]) {
		const r = run("ok", "w1:p3", { snapshot });
		const error = snapshot === "error" ? "HTTP 403: API rate limit exceeded" : "ci-watch: forge pr checks timed out";
		assert.deepEqual([r.exit, r.box("ci-w1_p3")], ["75", [`ci #7: unknown (exit 75): ${error}`]], snapshot);
	}
});

test("ci-watch.sh reads checks still unfinished at the time limit as a timeout, though a call failed in an earlier round", () => {
	for (const opts of [{ snapshot: "error pending" }, { snapshot: "pending", running: "err 0" }]) {
		const r = run("ok", "w1:p3", opts);
		assert.deepEqual([r.exit, r.box("ci-w1_p3")], ["124", [`ci #7: unknown (exit 124): ${LATE}`]], JSON.stringify(opts));
	}
});

test("ci-watch.sh --wait tells a failed call from a failed check by the exit code", () => {
	for (const [answers, out] of [
		["fail", "1\nfailed: check 0\n"],
		["error", "75\nHTTP 403: API rate limit exceeded\n"],
	] as const) {
		const r = run(answers);
		const files = { "ci-7.exit": `${r.exit}\n`, "ci-7.head": `${r.head}\n`, "ci-7.err": r.err };
		assert.equal(checkIn(files).out, out);
	}
});

test("ci-watch.sh watches only once the PR head has a run, so it never reports the previous head's checks (Jobbi #2673)", () => {
	const late = run("ok", undefined, { runsAfter: 2 });
	assert.deepEqual([late.exit, late.runs, late.calls, late.slept], ["0", 3, 1, 30]);
	// No run within 3 minutes: it watches anyway.
	const none = run("ok", undefined, { runsAfter: 99 });
	assert.deepEqual([none.exit, none.runs, none.calls, none.slept], ["0", 18, 1, 190]);
	// No head to look up: unknown with gh's error, no watch.
	const gone = run("ok", "w1:p3", { noHead: true });
	assert.deepEqual([gone.exit, gone.calls], ["75", 0]);
	assert.deepEqual(gone.box("ci-w1_p3"), ["ci #7: unknown (exit 75): GraphQL: Could not resolve to a PullRequest"]);
});

test("ci-watch.sh keeps gh's usage hint out of the error file and the mail, and real gh errors in (Jobbi #3180)", () => {
	const green = run("ok", "w1:p3", { hint: true });
	assert.deepEqual([green.exit, green.err, green.box("ci-w1_p3")], ["0", "", ["ci #7: green"]]);
	const red = run("fail", "w1:p3", { hint: true });
	assert.deepEqual([red.err, red.box("ci-w1_p3")], ["failed: check 0\n", ["ci #7: red (exit 1): failed: check 0"]]);
	const gone = run("ok", "w1:p3", { hint: true, noHead: true });
	assert.match(gone.err, /Could not resolve to a PullRequest/);
});

test("ci-watch.sh waits for the PR to show a head just pushed to its branch, so the old head's checks never count (Jobbi #3180)", () => {
	const lag = run("ok", undefined, { seen: "old old new", tip: "new" });
	assert.deepEqual([lag.exit, lag.calls, lag.slept], ["0", 1, 30]);
	// The PR never catches up: the old head's green is not reported, and the time bound ends unknown.
	const stuck = run("ok", "w1:p3", { seen: "old", tip: "new" });
	assert.equal(stuck.exit, "124");
	assert.match(stuck.box("ci-w1_p3")![0], /^ci #7: unknown \(exit 124\): .*not settled after 30 minutes/);
});

test("ci-watch.sh starts over when the head moves during the watch, and reports the new head's result", () => {
	const red = run("ok fail", undefined, { seen: "a b" });
	assert.deepEqual([red.exit, red.calls, red.err], ["1", 2, "failed: check 0\n"]);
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
	assert.deepEqual([lateFail.exit, lateFail.err], ["1", "failed: check 0\n"]);
	const never = run("ok", undefined, { running: "1" });
	assert.equal(never.exit, "124");
	assert.match(never.err, /not settled after 30 minutes/);
});

test("ci-watch.sh never takes the seen head for a branch head it could not look up, and gives up unknown with gh's error", () => {
	const r = run("ok", "w1:p3", { tip: "err" });
	assert.deepEqual([r.exit, r.calls, r.head, r.slept], ["75", 0, "", 60]);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75): gh: Not Found (HTTP 404)"]);
});

test("ci-watch.sh rides out a lookup that fails for a while, leaving no error behind", () => {
	const early = run("ok", undefined, { tip: "err err abc123" });
	assert.deepEqual([early.exit, early.err, early.slept], ["0", "", 30]);
	const view = run("ok", undefined, { seen: "abc123 err abc123", tip: "abc123" });
	assert.deepEqual([view.exit, view.err, view.calls], ["0", "", 1]);
});

test("ci-watch.sh whose lookup keeps failing mid-watch ends unknown with gh's error, for the head it watched", () => {
	const r = run("ok", "w1:p3", { tip: "abc123 err" });
	assert.deepEqual([r.exit, r.calls, r.head, r.slept], ["75", 1, "abc123", 60]);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75): gh: Not Found (HTTP 404)"]);
});

test("ci-watch.sh takes a closed or fork PR's head from the PR view, with no branch lookup", () => {
	for (const opts of [{ state: "CLOSED" }, { fork: true }]) {
		const r = run("ok", undefined, { ...opts, tip: "err" });
		assert.deepEqual([r.exit, r.head, r.err], ["0", "abc123", ""], JSON.stringify(opts));
	}
});

const LATE = "ci-watch: the checks on the PR's current head had not settled after 30 minutes";

test("ci-watch.sh says the checks had not settled when timeout kills the watch at the limit, in .err and the mail", () => {
	const r = run("hang", "w1:p3");
	assert.deepEqual([r.exit, r.calls, r.err, r.elapsed], ["124", 1, `${LATE}\n`, 1800]);
	assert.deepEqual(r.box("ci-w1_p3"), [`ci #7: unknown (exit 124): ${LATE}`]);
});

test("ci-watch.sh is red when a check was cancelled, which forge does not count as failed", () => {
	const r = run("ok", undefined, { snapshot: "cancel" });
	assert.equal(r.exit, "1");
	assert.match(r.err, /cancelled: check 1$/m);
});

test("ci-watch.sh judges a cancelled check only once no run is unfinished", () => {
	const r = run("ok", undefined, { snapshot: "cancel ok", running: "1 0" });
	assert.deepEqual([r.exit, r.err], ["0", ""]);
});

test("ci-watch.sh is green when a later run of its workflow replaced the cancelled one", () => {
	const r = run("ok", undefined, { snapshot: "cancel", files: { latest: "success" } });
	assert.deepEqual([r.exit, r.err], ["0", ""]);
});

test("ci-watch.sh on Gitea waits for the run that replaces a cancelled one", () => {
	const r = run("cancel ok", undefined, { gitea: true, snapshot: "cancel ok", running: "1 0" });
	assert.deepEqual([r.exit, r.err], ["0", ""]);
	const replaced = run("cancel", undefined, { gitea: true, snapshot: "cancel", files: { latest: "success" } });
	assert.deepEqual([replaced.exit, replaced.err], ["0", ""]);
});

test("ci-watch.sh on Gitea looks on when the cancelled check was replaced right after the watch", () => {
	const r = run("cancel ok", undefined, { gitea: true, snapshot: "ok" });
	assert.deepEqual([r.exit, r.err], ["0", ""]);
});

test("ci-watch.sh on Gitea names a cancelled check nothing replaced, also one that shows up in the second look", () => {
	for (const answers of ["cancel", "ok"]) {
		const r = run(answers, "w1:p3", { gitea: true, snapshot: "cancel" });
		assert.deepEqual([r.exit, r.box("ci-w1_p3")], ["1", ["ci #7: red (exit 1): cancelled: check 1"]]);
	}
});

test("ci-watch.sh is not green while the latest run of a cancelled check cannot be read, and mails why", () => {
	const unread: [Record<string, string>, string][] = [
		[{ latest: "unreadable" }, "gh: HTTP 502"],
		[{ hungLook: "" }, "ci-watch: ci-green.sh --look timed out"],
	];
	for (const [files, error] of unread) {
		const r = run("ok", "w1:p3", { snapshot: "cancel", files });
		assert.deepEqual([r.exit, r.box("ci-w1_p3")], ["75", [`ci #7: unknown (exit 75): ${error}`]], error);
	}
});

test("ci-watch.sh names the failed and cancelled checks of a red watch", () => {
	const r = run("named", "w1:p3", { snapshot: "named" });
	assert.equal(r.exit, "1");
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: red (exit 1): failed: check 1, cancelled: check 2"]);
});

test("ci-watch.sh starts no further watch once the 30 minutes are up", () => {
	const r = run("none", "w1:p3", { noneTakes: 1000 });
	// The last call failed, so its error is the result.
	assert.deepEqual([r.exit, r.calls], ["75", 2]);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75): no checks reported on the 'x' branch"]);
});

test("ci-watch.sh gives a head that moved its own 30 minutes", () => {
	// The first head's watch takes 1700 of its 1800 s; the new head's needs as long again.
	const moved = run("slow", undefined, { seen: "a b" });
	assert.deepEqual([moved.exit, moved.head, moved.calls], ["0", "b", 2]);
	// Also when the old head's watch ran out of time.
	const late = run("hang ok", undefined, { seen: "a b" });
	assert.deepEqual([late.exit, late.head, late.err], ["0", "b", ""]);
});

test("ci-watch.sh --wait counts its gh calls in the time it waits, hung ones included", () => {
	const left = { "ci-7.exit": "0\n", "ci-7.head": "old\n" };
	const slow = checkIn({ ...left, takes: "4" });
	assert.equal(slow.status, 3);
	assert.ok(slow.elapsed <= 270, `took ${slow.elapsed}s`);
	const hung = checkIn({ ...left, takes: "1000" });
	assert.equal(hung.status, 3);
	assert.ok(hung.elapsed <= 270, `took ${hung.elapsed}s`);
	assert.match(hung.errOut, /forge pr view timed out/);
	const short = checkIn({ ...left, takes: "4" }, "30");
	assert.ok(short.elapsed <= 40, `took ${short.elapsed}s`);
});

test("ci-watch.sh superseded by a newer watch of the PR writes no result, and mails its own pane its own result", () => {
	const r = run("newer ok", "w1:p3");
	assert.deepEqual([r.status, r.exit, r.head, r.err], [0, "0", "abc123", ""]);
	assert.deepEqual(r.box("ci-w1_p4"), ["ci #7: green"]);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: red (exit 1): failed: check 0"]);
	// No scratch file of either is left behind.
	assert.deepEqual(r.files, ["ci-7.err", "ci-7.exit", "ci-7.head", "ci-7.pid"]);
});

test("ci-watch.sh superseded by a watch that mails the same box sends nothing", () => {
	const r = run("newer ok", "w1:p3", { newerPane: "w1:p3" });
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: green"]);
});

test("ci-watch.sh cuts a hung gh call off after a minute, and gives up unknown with that as the error", () => {
	const r = run("ok", "w1:p3", { takes: 1000 });
	assert.deepEqual([r.exit, r.calls, r.elapsed], ["75", 0, 480]);
	assert.deepEqual(r.box("ci-w1_p3"), ["ci #7: unknown (exit 75): ci-watch: forge pr view timed out"]);
});

test("ci-watch.sh never counts a hung look at the settled checks or runs as green or red", () => {
	for (const opts of [{ snapshot: "hang ok" }, { running: "hang 0" }]) {
		const r = run("ok", undefined, opts);
		assert.deepEqual([r.exit, r.calls, r.err], ["0", 2, ""], JSON.stringify(opts));
	}
});

test("ci-watch.sh goes round again when the runs cannot be listed at the settle look, never counting that as none running", () => {
	const r = run("ok", undefined, { running: "err 0" });
	assert.deepEqual([r.exit, r.calls], ["0", 2]);
});

test("ci-watch.sh looks at the head again after the settle, and watches one that moved meanwhile", () => {
	const r = run("ok fail", undefined, { seen: "a a b" });
	assert.deepEqual([r.exit, r.head, r.calls], ["1", "b", 2]);
});

test("ci-watch.sh that cannot make its scratch files leaves the previous result alone", () => {
	const files = { "ci-7.exit": "0\n", "ci-7.head": "old\n", "ci-7.err": "earlier\n", "ci-7.pid": "1 \n" };
	const r = run("ok", "w1:p3", { noTemp: true, files });
	assert.deepEqual([r.status, r.exit, r.head, r.err, r.calls], [2, "0", "old", "earlier\n", 0]);
});

test("ci-watch.sh is executable", () => {
	assert.ok(fs.statSync(SCRIPT).mode & 0o100);
});
