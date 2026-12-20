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

/**
 * Runs ci-watch.sh 7 once. answers: what each `gh pr checks` call does in turn (the last repeats): `none` (gh's
 * "no checks reported"), `fail`, `silent` (fails with no error), `ok`. pane: $HERDR_PANE_ID, or none. brokenMail: the
 * mail root cannot be made, so `mail.sh claim` fails.
 */
function run(answers: string, pane?: string, opts: { runsAfter?: number; noHead?: boolean; brokenMail?: boolean } = {}) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "ci-watch-"));
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	if (opts.brokenMail) fs.writeFileSync(path.join(T, "state"), "a file, not a folder");
	fs.writeFileSync(path.join(T, "answers"), answers.split(" ").join("\n") + "\n");
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${T}/slept"\n`, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "herdr"), `#!/usr/bin/env bash\necho "$*" >>"${T}/herdr-calls"\n`, { mode: 0o755 });
	fs.writeFileSync(
		path.join(bin, "gh"),
		`#!/usr/bin/env bash
case "$1 $2" in
  "pr view") ${opts.noHead ? 'echo "GraphQL: Could not resolve to a PullRequest" >&2; exit 1' : "echo abc123"} ;;
  "run list")
    [ "$*" = "run list --commit abc123 --limit 1 --json databaseId --jq .[].databaseId" ] || { echo "bad run list: $*" >&2; exit 1; }
    r=$(( $(cat "${T}/runs" 2>/dev/null || echo 0) + 1 )); echo $r >"${T}/runs"
    [ $r -gt ${opts.runsAfter ?? 0} ] && echo 42 ;;
  "pr checks")
    n=$(( $(cat "${T}/calls" 2>/dev/null || echo 0) + 1 )); echo $n >"${T}/calls"
    answer=$(sed -n "\${n}p" "${T}/answers"); [ -n "$answer" ] || answer=$(tail -1 "${T}/answers")
    case $answer in
      none) echo "no checks reported on the 'x' branch" >&2; exit 1 ;;
      fail) echo "some check failed" >&2; exit 1 ;;
      silent) exit 8 ;;
      *) exit 0 ;;
    esac ;;
esac
`,
		{ mode: 0o755 },
	);
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(T, "state"), CI_WATCH_DIR: T };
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
		err: read("ci-7.err"),
		calls: Number(read("calls")),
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
	for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(T, f), text);
	const r = spawnSync("bash", [SCRIPT, "--wait", "7", ...(secs ? [secs] : [])], { env: isolated(T, bin), encoding: "utf8" });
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
	assert.deepEqual([late.exit, late.runs, late.calls, late.slept], ["0", 3, 1, 20]);
	// No run within 3 minutes: it watches anyway.
	const none = run("ok", undefined, { runsAfter: 99 });
	assert.deepEqual([none.exit, none.runs, none.calls, none.slept], ["0", 18, 1, 180]);
	// No head to look up: red with gh's error, no watch.
	const gone = run("ok", "w1:p3", { noHead: true });
	assert.deepEqual([gone.exit, gone.calls], ["1", 0]);
	assert.deepEqual(gone.box("ci-w1_p3"), ["ci #7: red (exit 1): GraphQL: Could not resolve to a PullRequest"]);
});

test("ci-watch.sh is executable", () => {
	assert.ok(fs.statSync(SCRIPT).mode & 0o100);
});
