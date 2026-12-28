/**
 * Import this in a test that starts processes or writes temp files. It cuts this process's environment, which every
 * child inherits, down to an allowlist, so no key of the developer's session can end up in a file; and it keeps the
 * temp directories under one 0700 root that is removed when the process exits or is signalled (SIGKILL excepted).
 * What the test left running in the background is killed first (Linux), so that it cannot bring the root back.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanCoverage } from "./coverage.ts";

// RUNNER_TRACKING_ID: the CI runner finds (and names, then ends) the processes a job left over by it.
const KEEP = new Set(["PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "USER", "SHELL", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT", "CI", "DOCKER_HOST", "DOCKER_CONTEXT", "HEAVY_SLOT", "RUNNER_TRACKING_ID"]);
for (const name of Object.keys(process.env)) if (!KEEP.has(name)) delete process.env[name];

export const ROOT = mkdtempSync(join(tmpdir(), "pibbi-test-"));
process.env.HOME = ROOT;

export const tmpDir = (prefix: string) => mkdtempSync(join(ROOT, prefix));

/** Every other process that was given a path under ROOT, as its HOME or in another variable. */
function stop(): void {
	let pids: string[] = [];
	try {
		pids = readdirSync("/proc").filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid);
	} catch {} // coverage-ignore: no /proc (macOS)
	const killed: number[] = [];
	for (const pid of pids) {
		try {
			if (readFileSync(`/proc/${pid}/environ`, "utf8").includes(`=${ROOT}`)) {
				process.kill(Number(pid), "SIGKILL");
				killed.push(Number(pid));
			}
		} catch {} // gone meanwhile, or another user's
	}
	for (const pid of killed) cleanCoverage(pid);
}

process.on("exit", () => {
	stop();
	rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});
for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(signal, () => process.exit(code));
