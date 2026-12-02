/**
 * smoke.ts — package-load smoke for Pibbi. Runs pi against this package in an
 * isolated agent dir and asserts it loads cleanly. No model involved.
 *
 *   node --experimental-strip-types smoke.ts          # uses `pi` from PATH
 *   PI_BIN=./node_modules/.bin/pi node --experimental-strip-types smoke.ts
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const PKG_ROOT = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 120_000;

let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!ok) failures++;
}

function resolvePi(): string {
	// spawn resolves bare names via PATH but needs an absolute path for
	// slash-prefixed entries like ./node_modules/.bin/pi (what CI passes).
	const bin = process.env.PI_BIN ?? "pi";
	return bin.includes("/") ? path.resolve(bin) : bin;
}

async function runSmoke(): Promise<void> {
	const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-smoke-agent-"));
	try {
		await runChecks(agentDir);
	} finally {
		await fs.rm(agentDir, { recursive: true, force: true });
	}

	console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
	// Set the code and let the event loop drain: process.exit() can truncate
	// pending stdout writes when stdout is a pipe (what CI uses).
	process.exitCode = failures === 0 ? 0 : 1;
}

async function runChecks(agentDir: string): Promise<void> {
	const pi = resolvePi();
	let stderr = "";
	const result = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
		const child = spawn(pi, ["-e", PKG_ROOT, "--mode", "rpc"], {
			cwd: os.tmpdir(),
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1" },
		});
		child.stdout.resume(); // drain: an undrained pipe can deadlock pi
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			// Surface what pi printed so a hang (the case the "latest" matrix
			// entry exists to catch) still yields diagnostics.
			reject(new Error(`pi did not exit within ${TIMEOUT_MS / 1000}s. stderr so far:\n${stderr}`));
		}, TIMEOUT_MS);
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code: code ?? -1, stderr });
		});
	});

	check(`pi loads the package (${pi} -e, rpc mode)`, result.code === 0, result.stderr.trim());
	check("no extension load errors", !/failed to load extension/i.test(result.stderr));
	check("no extension warnings", !/extension warning/i.test(result.stderr));
}

runSmoke().catch((e) => {
	console.error("smoke crashed:", e);
	process.exitCode = 1;
});
