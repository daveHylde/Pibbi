/**
 * Import this in a test that starts processes or writes temp files. It cuts this process's environment, which every
 * child inherits, down to an allowlist, so no key of the developer's session can end up in a file; and it keeps the
 * temp directories under one 0700 root that is removed when the process exits or is signalled (SIGKILL excepted).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEEP = new Set(["PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "USER", "SHELL", "NODE_V8_COVERAGE", "NODE_TEST_CONTEXT"]);
for (const name of Object.keys(process.env)) if (!KEEP.has(name)) delete process.env[name];

export const ROOT = mkdtempSync(join(tmpdir(), "pibbi-test-"));
process.env.HOME = ROOT;

export const tmpDir = (prefix: string) => mkdtempSync(join(ROOT, prefix));

process.on("exit", () => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(signal, () => process.exit(code));
