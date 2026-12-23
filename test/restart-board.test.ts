import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's restart-board.sh with herdr and go faked on PATH: the "tingfinn" in the fake pane is a real process
// (bash, copied to the path tingfinn/build.sh builds to) that answers the quit request as tingfinn does
// (tingfinn/internal/dash/rollout_test.go tests tingfinn's side). And the stop the merge train and the dispatcher
// give tingfinn: SIGUSR1 ends each after its round.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = path.resolve(HERE, "../skills/pibbi");
const SCRIPT = path.join(SKILLS, "herr-nilsson/restart-board.sh");
const PANE = "w1:p2";

const FAKE_TINGFINN = `
root=$XDG_STATE_HOME/pibbi
req=$root/quit/$$.json
[ -f "$FAKE/typed" ] && [ -f "$FAKE/ends" ] && { sleep 0.5; exit 1; }
while [ -d "$FAKE" ] && kill -0 "$TEST_PID" 2>/dev/null; do
  mode=$(cat "$FAKE/mode" 2>/dev/null)
  if [ -f "$req" ] && [ "$mode" != old ]; then
    id=$(jq -r .id "$req")
    rm "$req"
    [ "$mode" = crash ] && exit 1
    case $mode in
      draft) reply='false, "reason": "unsent text in the board'\\''s input field"' ;;
      *) reply=true ;;
    esac
    echo "{\\"id\\": \\"$id\\", \\"ok\\": $reply}" >"$root/quit/$$.answer.json"
    [ "$reply" = true ] && exit 0
  fi
  sleep 0.1
done
`;

// herdr's pane: the pid in $FAKE/pid is what runs in it; \`pane run\` types into a shell, as herdr does.
const FAKE_HERDR = `#!/bin/bash
echo "$*" >>"$FAKE/herdr-calls"
case "$1 $2" in
  "pane list") cat "$FAKE/panes" ;;
  "pane process-info")
    pid=$(cat "$FAKE/pid")
    if [ -r /proc/$pid/comm ] && [ "$(awk '{print $3}' /proc/$pid/stat)" != Z ]; then
      echo "{\\"result\\":{\\"process_info\\":{\\"foreground_processes\\":[{\\"name\\":\\"$(cat /proc/$pid/comm)\\",\\"pid\\":$pid}]}}}"
    else echo '{"result":{"process_info":{"foreground_processes":[]}}}'; fi ;;
  "pane run")
    [ -f "$FAKE/dead" ] && exit 0
    [ -f "$FAKE/no-run" ] && exit 1
    [ -f "$FAKE/other-args" ] && set -- "$1" "$2" "$3" "$4 --extra"
    printf '%s\\n' "$4" >>"$FAKE/typed"
    cd / && setsid bash -c "\${4%% && *} && { echo \\\$BASHPID >'$FAKE/pid'; exec \${4#* && }; }" >/dev/null 2>&1 </dev/null 9>&- & ;;
esac
`;

const FAKE_GO = `#!/bin/bash
[ -f "$FAKE/broken" ] && { echo "main.go:1: syntax error" >&2; exit 1; }
cp "$(command -v bash)" "$3" && chmod +x "$3"
`;

function board(t: TestContext) {
	const T = tmpDir("restart-board-");
	const F = path.join(T, "fake");
	const cwd = path.join(T, "my repo");
	for (const d of [path.join(T, "bin"), F, cwd, path.join(T, "cache/tingfinn")]) fs.mkdirSync(d, { recursive: true });
	for (const [name, body] of Object.entries({ herdr: FAKE_HERDR, go: FAKE_GO })) fs.writeFileSync(path.join(T, "bin", name), body, { mode: 0o755 });
	const env = { ...process.env, FAKE: F, TEST_PID: String(process.pid), XDG_STATE_HOME: path.join(T, "state"), XDG_CACHE_HOME: path.join(T, "cache"), PATH: `${path.join(T, "bin")}:${process.env.PATH}`, PIBBI_BOARD_TAKE_WAIT: "2", PIBBI_BOARD_START_WAIT: "3", PIBBI_BOARD_SETTLE: "1" };
	// The running tingfinn was built from this checkout.
	const bin = path.join(T, "cache/tingfinn/tingfinn");
	execFileSync("bash", [path.resolve(HERE, "../tingfinn/build.sh")], { env });
	const script = path.join(T, "tingfinn.sh");
	fs.writeFileSync(script, FAKE_TINGFINN);
	const args = [script, "--decisions", "a b;$(touch pwned)", "--train", "it's.sh", ""];
	// Under a shell, as in a pane: it reaps tingfinn although this process is blocked while the script runs.
	execFileSync("bash", ["-c", '"$0" "$@" >/dev/null 2>&1 & echo $! >"$FAKE/pid"', bin, ...args], { cwd, env, stdio: "ignore" });
	const pid = () => Number(fs.readFileSync(path.join(F, "pid"), "utf8"));
	const first = pid();
	// Empty while the exec is under way.
	while (!fs.readFileSync(`/proc/${first}/cmdline`, "utf8").startsWith(bin)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
	fs.writeFileSync(path.join(F, "panes"), JSON.stringify({ result: { panes: [{ pane_id: PANE, label: "tingfinn" }, { pane_id: "w1:p1", label: "herr-nilsson-x" }] } }));
	t.after(() => {
		// The fake pane's process ends once its directory is gone; kill what this test started anyway.
		for (const p of [first, pid()]) {
			try {
				process.kill(p, "SIGKILL");
			} catch {}
		}
		fs.rmSync(T, { recursive: true, force: true });
	});
	const argvOf = (p: number) => fs.readFileSync(`/proc/${p}/cmdline`, "utf8");
	return {
		F, cwd, bin, args, first, pid, argvOf,
		set: (name: string, content = "") => fs.writeFileSync(path.join(F, name), content),
		typed: () => fs.existsSync(path.join(F, "typed")),
		alive: () => fs.existsSync(`/proc/${first}/cmdline`) && argvOf(first) !== "",
		run: () => {
			const r = spawnSync("bash", [SCRIPT, "--wait", "5"], { env, encoding: "utf8", timeout: 40_000 });
			return { code: r.status, out: r.stdout, err: r.stderr };
		},
		stale: () => fs.rmSync(path.join(T, "cache/tingfinn/source")),
		request: () => fs.readdirSync(path.join(T, "state/pibbi/quit")),
	};
}

test("restart-board.sh quits tingfinn when it agrees and runs the same argv in the same pane and directory", (t) => {
	const b = board(t);
	const argv = b.argvOf(b.first);
	const r = b.run();
	assert.equal(r.err, "");
	assert.equal(r.code, 0);
	assert.notEqual(b.pid(), b.first);
	assert.equal(b.argvOf(b.pid()), argv);
	assert.equal(fs.readlinkSync(`/proc/${b.pid()}/cwd`), b.cwd);
	assert.equal(fs.existsSync(path.join(b.cwd, "pwned")), false);
	assert.match(fs.readFileSync(path.join(b.F, "herdr-calls"), "utf8"), new RegExp(`^pane send-keys ${PANE} ctrl\\+u\npane run ${PANE} `, "m"));
	assert.deepEqual(b.request(), []);
});

test("restart-board.sh leaves the running tingfinn when the build fails, and says so", (t) => {
	const b = board(t);
	b.stale();
	b.set("broken");
	const r = b.run();
	assert.equal(r.code, 3);
	assert.match(r.err, /main\.go:1: syntax error/);
	assert.match(r.err, /restart-board\.sh: the build of tingfinn failed; the running one stays/);
	assert.ok(b.alive());
	assert.equal(b.typed(), false);
});

test("restart-board.sh leaves a tingfinn with unsent text, with its reason", (t) => {
	const b = board(t);
	b.set("mode", "draft");
	const r = b.run();
	assert.equal(r.code, 1);
	assert.match(r.err, /restart-board\.sh: not restarted: unsent text in the board's input field \(pane w1:p2\)/);
	assert.ok(b.alive());
	assert.equal(b.typed(), false);
});

test("restart-board.sh leaves a tingfinn too old to be asked, and withdraws the request", (t) => {
	const b = board(t);
	b.set("mode", "old");
	const r = b.run();
	assert.equal(r.code, 2);
	assert.match(r.err, /too old to be asked to quit/);
	assert.ok(b.alive());
	assert.deepEqual(b.request(), []);
});

test("restart-board.sh says how to start a tingfinn that does not come back", (t) => {
	const b = board(t);
	b.set("dead");
	const r = b.run();
	assert.equal(r.code, 3);
	assert.match(r.err, /did not come back in pane w1:p2; resume by hand: cd -- .*my\\ repo && .*tingfinn/);
});

for (const [how, code, says] of [
	["no-run", 3, /herdr pane run failed in pane w1:p2; resume by hand: cd -- /],
	["ends", 3, /came back in pane w1:p2 and ended again; resume by hand: cd -- /],
	["other-args", 3, /runs with other arguments in pane w1:p2 than before/],
] as const) {
	test(`restart-board.sh fails when the new tingfinn is not the old one again: ${how}`, (t) => {
		const b = board(t);
		b.set(how);
		const r = b.run();
		assert.equal(r.code, code, r.err);
		assert.match(r.err, says);
	});
}

test("restart-board.sh starts nothing when tingfinn ends without an answer, or another restart holds the lock", async (t) => {
	const b = board(t);
	const lock = path.join(b.F, "../state/pibbi/restart-board.lock");
	fs.mkdirSync(path.dirname(lock), { recursive: true });
	const holder = spawn("flock", [lock, "-c", "echo held; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
	t.after(() => process.kill(-holder.pid!, "SIGKILL"));
	await new Promise((r) => holder.stdout!.once("data", r));
	const locked = b.run();
	assert.equal(locked.code, 1);
	assert.match(locked.err, /another restart of tingfinn runs/);
	assert.ok(b.alive());

	const c = board(t);
	c.set("mode", "crash");
	const r = c.run();
	assert.equal(r.code, 1);
	assert.match(r.err, /ended without an answer/);
	assert.equal(c.typed(), false);
});

// A script run as tingfinn runs it (in its rounds, no --once), stopped by SIGUSR1.
async function stopped(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, busy: string | null): Promise<{ code: number | null; ms: number }> {
	const child: ChildProcess = spawn("bash", [script, ...args], { cwd, env, stdio: "ignore", detached: true });
	const ended = new Promise<number | null>((done) => child.on("exit", done));
	const until = async (ok: () => boolean) => {
		for (const end = Date.now() + 10_000; !ok(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, "timed out");
	};
	try {
		await until(() => fs.existsSync(path.join(env.FAKE!, busy ?? "rounded")));
		if (!busy) await new Promise((r) => setTimeout(r, 500)); // in the wait between rounds
		const at = Date.now();
		child.kill("SIGUSR1");
		const code = await Promise.race([ended, new Promise<never>((_, no) => setTimeout(() => no(new Error("still running")), 8_000).unref())]);
		return { code, ms: Date.now() - at };
	} finally {
		try {
			process.kill(-child.pid!, "SIGKILL");
		} catch {}
	}
}

function fakes(t: TestContext, scripts: Record<string, string>) {
	const T = tmpDir("rounds-");
	t.after(() => fs.rmSync(T, { recursive: true, force: true }));
	fs.mkdirSync(path.join(T, "bin"));
	fs.mkdirSync(path.join(T, "fake"));
	for (const [name, body] of Object.entries(scripts)) fs.writeFileSync(path.join(T, "bin", name), `#!/bin/bash\n${body}`, { mode: 0o755 });
	const env = { ...process.env, HOME: T, PI_CODING_AGENT_DIR: path.join(T, "agent"), XDG_STATE_HOME: path.join(T, "state"), FAKE: path.join(T, "fake"), PATH: `${path.join(T, "bin")}:${process.env.PATH}` };
	return { T, env, file: (name: string) => path.join(T, "fake", name) };
}

const TRAIN_GH = `
. "${path.join(path.dirname(fileURLToPath(import.meta.url)), "gh-rest.sh")}"
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"o/r"}' ;;
  "pr list") echo '[{"number":7,"title":"t","autoMergeRequest":{},"mergeStateStatus":"BEHIND","headRefOid":"abc","headRefName":"f","labels":[]}]'; touch "$FAKE/rounded" ;;
  "pr view") echo '{"number":7,"mergeable":"MERGEABLE","mergeStateStatus":"BEHIND","headRefOid":"abc","headRefName":"f","autoMergeRequest":{}}' ;;
  "pr update-branch") touch "$FAKE/merging"; sleep 1; echo "$3" >>"$FAKE/merged" ;;
esac
`;

test("merge-train.sh asked to stop finishes the merge in progress, then ends", async (t) => {
	const f = fakes(t, { gh: TRAIN_GH });
	const r = await stopped(path.join(SKILLS, "merge-train/merge-train.sh"), ["--interval", "600"], f.T, f.env, "merging");
	assert.equal(r.code, 0);
	assert.equal(fs.readFileSync(f.file("merged"), "utf8"), "7\n");
});

test("merge-train.sh asked to stop between rounds ends at once", async (t) => {
	const f = fakes(t, { gh: TRAIN_GH });
	const r = await stopped(path.join(SKILLS, "merge-train/merge-train.sh"), ["--interval", "600"], f.T, f.env, null);
	assert.equal(r.code, 0);
	assert.ok(r.ms < 3000, `${r.ms}ms`);
});

for (const [when, busy] of [["during a round finishes it first", "busy"], ["between rounds ends at once", null]] as const) {
	test(`dispatch.sh asked to stop ${when}`, async (t) => {
		const f = fakes(t, {
			gh: `exit 1\n`,
			herdr: `touch "$FAKE/busy"; sleep 1; echo done >>"$FAKE/calls"; touch "$FAKE/rounded"; exit 1\n`,
		});
		fs.writeFileSync(path.join(f.T, "d.json"), '{"version":1,"repo":"o/r"}');
		const args = ["--notify", "herr-nilsson-r", "--decisions", path.join(f.T, "d.json"), "--sessions", path.join(f.T, "s.json"), "--interval", "600"];
		const r = await stopped(path.join(SKILLS, "herr-nilsson/dispatch.sh"), args, f.T, f.env, busy);
		assert.equal(r.code, 0);
		assert.match(fs.readFileSync(f.file("calls"), "utf8"), /^done\n/);
	});
}
