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
const AGENT_DIR = path.join(os.tmpdir(), "pibbi-smoke-agent");
const TIMEOUT_MS = 120_000;

let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!ok) failures++;
}

function resolvePi(): string {
	// spawn resolves bare names via PATH but needs an absolute path for
	// slash-prefixed entries like ./node_modules/.bin/pi (what CI passes).
	return process.env.PI_BIN ? path.resolve(process.env.PI_BIN) : "pi";
}

async function runSmoke(): Promise<void> {
	const pi = resolvePi();

	await fs.rm(AGENT_DIR, { recursive: true, force: true });
	await fs.mkdir(AGENT_DIR, { recursive: true });

	const result = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
		const child = spawn(pi, ["-e", PKG_ROOT, "--mode", "rpc"], {
			cwd: os.tmpdir(),
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PI_CODING_AGENT_DIR: AGENT_DIR, PI_SKIP_VERSION_CHECK: "1" },
		});
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`pi did not exit within ${TIMEOUT_MS / 1000}s`));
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
	check("no manifest errors", !/manifest/i.test(result.stderr));

	await fs.rm(AGENT_DIR, { recursive: true, force: true });

	console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
	process.exit(failures === 0 ? 0 : 1);
}

runSmoke().catch((e) => {
	console.error("smoke crashed:", e);
	process.exit(1);
});
