import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInteractive } from "./interactive-launch.ts";
import { tmpDir } from "./sandbox.ts";

/** Whether a process with this pid still exists (zombies included). */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

// Pi under script(1) runs in its own session, so killing script's process group misses it. A Pi left
// running saves its settings again later, over whatever the caller wrote in the meantime: the smoke's
// rewound changelog version, so the next launch drew no "Extension Updates" block.
test("runInteractive returns only once the launched program is gone, and its settings lock with it", async (t) => {
	const dir = tmpDir("interactive-launch-");
	const pidFile = join(dir, "pi.pid");
	const lock = join(dir, "settings.json.lock");
	// A stand-in Pi that ignores the hangup a closing pty sends, as a Pi saving its settings on the way out outlives it.
	const fakePi = join(dir, "pi");
	writeFileSync(fakePi, `#!/bin/sh\ntrap '' HUP TERM\necho $$ > '${pidFile}'\nmkdir '${lock}'\necho ready\nwhile :; do sleep 0.1; done\n`);
	chmodSync(fakePi, 0o755);

	const result = await runInteractive({
		pi: fakePi,
		script: "script",
		agentDir: dir,
		cwd: dir,
		done: (output) => output.includes("ready"),
		timeoutMs: 10_000,
	});
	const pid = Number(readFileSync(pidFile, "utf8"));
	t.after(() => {
		if (alive(pid)) process.kill(pid, "SIGKILL");
	});

	assert.equal(result.seen, true);
	assert.equal(alive(pid), false, `pid ${pid} still running after runInteractive returned`);
	assert.equal(existsSync(lock), false, "a lock left behind keeps the next Pi from reading its settings");
});
