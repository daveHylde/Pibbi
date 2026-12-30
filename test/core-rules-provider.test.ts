/**
 * test/core-rules-provider.test.ts — integration test for the #804 per-request
 * guarantee. Spawns a real pi with the Pibbi package and a custom provider
 * (test/self-prompt-provider.ts) whose streamSimple builds its OWN system
 * prompt — dropping every Pibbi section and the skill list — and calls
 * options.onPayload, which fires the before_provider_request hook. The provider
 * captures the payload before and after onPayload to a JSONL file; the test
 * asserts the hook restored the enabled core rules and the skill list, and
 * warned, on the first request, after a provider switch, and after a real
 * compaction. Project settings retain only one recent token so the RPC compact
 * command has enough history; the extension supplies the summary to keep the
 * test deterministic and offline.
 *
 *   node --experimental-strip-types --test test/core-rules-provider.test.ts
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { accessSync, constants } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { expect } from "./expect.ts";
import { CORE_RULES } from "../extensions/core-rules.ts";

const PKG_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SELF_PROMPT_EXTENSION = path.join(PKG_ROOT, "test", "self-prompt-provider.ts");
const TIMEOUT_MS = 60_000;

function resolvePi(): string {
	const bin = process.env.PI_BIN ?? "pi";
	if (bin.includes("/")) return path.resolve(bin);
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const candidate = path.join(dir, bin);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			/* keep looking */
		}
	}
	return bin;
}

interface CaptureEntry {
	phase: "before_onPayload" | "after_onPayload" | "error";
	model: string;
	provider: string;
	payload?: Record<string, unknown>;
	error?: string;
}

interface RunResult {
	captures: CaptureEntry[];
	notifications: string[];
	stderr: string;
	compactions: number;
}

/** Extract the system text from a captured payload, across serialized shapes. */
function systemTextOf(payload: Record<string, unknown>): string {
	const texts: string[] = [];
	const collect = (content: unknown): void => {
		if (typeof content === "string") texts.push(content);
		else if (Array.isArray(content))
			for (const block of content) {
				if (block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string")
					texts.push((block as { text: string }).text);
			}
	};
	collect(payload.system);
	const messages = (payload.messages ?? payload.input) as unknown[] | undefined;
	if (Array.isArray(messages))
		for (const message of messages) {
			if (!message || typeof message !== "object") continue;
			const role = (message as { role?: unknown }).role;
			if (role !== "system" && role !== "developer") continue;
			collect((message as { content?: unknown }).content);
		}
	return texts.join("\n");
}

/**
 * Run a real pi against the Pibbi package and the self-prompt provider, drive
 * a first request, a request after a model switch, and a request after real
 * compaction, and return the provider before/after-onPayload captures plus the
 * UI notifications.
 */
async function runSelfPromptSession(): Promise<RunResult> {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-self-prompt-"));
	const agentDir = path.join(root, "agent");
	const cwd = path.join(root, "cwd");
	const captureFile = path.join(root, "captures.jsonl");
	const childTmp = path.join(root, "tmp");
	await fs.mkdir(agentDir, { recursive: true });
	await fs.mkdir(cwd, { recursive: true });
	await fs.mkdir(childTmp, { recursive: true });
	await fs.mkdir(path.join(cwd, ".pi"), { recursive: true });
	await fs.writeFile(
		path.join(cwd, ".pi", "settings.json"),
		JSON.stringify({ compaction: { keepRecentTokens: 1 } }),
	);

	const pi = resolvePi();
	let stderr = "";
	const notifications: string[] = [];
	let compactions = 0;

	const child = spawn(
		pi,
		["-e", PKG_ROOT, "-e", SELF_PROMPT_EXTENSION, "--mode", "rpc", "--no-session", "--approve"],
		{
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				// jiti compiles the extensions itself: its offsets would spoil the suite's coverage.
				NODE_V8_COVERAGE: undefined,
				PI_CODING_AGENT_DIR: agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				// No slim drift run may start from a test: it outlives this pi and can open a PR.
				SLIM_SYNC_RUN: "1",
				PIBBI_SELF_PROMPT_CAPTURE: captureFile,
				TMPDIR: childTmp,
			},
		},
	);

	try {
		await new Promise<void>((resolve, reject) => {
			let buffer = "";
			// Steps: 0=set self-1, 1=prompt(first), 2=set self-2, 3=prompt(switch),
			// 4=compact, 5=prompt(after compaction), 6=done.
			let step = 0;
			let settleWait = false;
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(new Error("pi did not finish within " + TIMEOUT_MS / 1000 + "s at step " + step + ". stderr:\n" + stderr));
			}, TIMEOUT_MS);

			const finish = (error?: Error): void => {
				clearTimeout(timer);
				if (error) reject(error);
				else resolve();
			};

			const advance = (): void => {
				if (step === 0) {
					step = 1;
					send({ type: "set_model", provider: "self-prompt", modelId: "self-1" });
				} else if (step === 1) {
					step = 2;
					settleWait = true;
					send({ type: "prompt", message: "first request" });
				} else if (step === 2) {
					step = 3;
					send({ type: "set_model", provider: "self-prompt", modelId: "self-2" });
				} else if (step === 3) {
					step = 4;
					settleWait = true;
					send({ type: "prompt", message: "after switch" });
				} else if (step === 4) {
					step = 5;
					send({ type: "compact" });
				} else if (step === 5) {
					step = 6;
					settleWait = true;
					send({ type: "prompt", message: "after compaction" });
				} else if (step === 6) {
					finish();
				}
			};

			child.stderr.on("data", (data: Buffer) => {
				stderr += data.toString();
			});
			child.on("error", (error) => finish(error));
			child.on("close", (code) => {
				if (step < 6) finish(new Error("pi exited (code " + code + ") at step " + step + ". stderr:\n" + stderr));
			});

			const send = (cmd: Record<string, unknown>): void => {
				child.stdin.write(JSON.stringify(cmd) + "\n");
			};

			child.stdout.on("data", (data: Buffer) => {
				buffer += data.toString();
				const lines = buffer.split("\n");
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					if (line.trim() === "") continue;
					let record: Record<string, unknown>;
					try {
						record = JSON.parse(line) as Record<string, unknown>;
					} catch {
						continue;
					}

					if (record.type === "extension_ui_request") {
						if (record.method === "notify" && typeof record.message === "string")
							notifications.push(record.message);
						continue;
					}

					if (record.type === "agent_settled") {
						if (settleWait) {
							settleWait = false;
							advance();
						}
						continue;
					}

					if (record.type !== "response") continue;
					const command = record.command as string;
					if (record.success !== true) {
						finish(new Error(command + " failed: " + JSON.stringify(record.error ?? record)));
						return;
					}

					if (command === "set_model" || command === "compact") {
						if (command === "compact") compactions += 1;
						advance();
					}
				}
			});

			advance();
		});
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			await new Promise<void>((resolve) => {
				const force = setTimeout(() => child.kill("SIGKILL"), 5000);
				child.once("close", () => {
					clearTimeout(force);
					resolve();
				});
				child.kill("SIGTERM");
			});
		}
	}

	let captures: CaptureEntry[] = [];
	try {
		const raw = await fs.readFile(captureFile, "utf8");
		captures = raw
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as CaptureEntry);
	} catch {
		/* missing capture file: the assertions below fail with a clear message */
	}

	await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
	return { captures, notifications, stderr, compactions };
}

/** The enabled (non-opt-in) core rules that must be present in the outbound text. */
const ENABLED_RULES = CORE_RULES.filter((rule) => !rule.optIn);

/** Whether the sent text carries the rule: its section tag or its body text. */
function carries(sent: string, rule: (typeof CORE_RULES)[number]): boolean {
	const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
	const text = norm(sent);
	if (text.includes(norm("<" + rule.tag + ">"))) return true;
	return text.includes(norm(rule.body));
}

test("self-prompt provider: core rules and skill list are restored on first request, after a provider switch, and after compaction", async () => {
	const { captures, notifications, compactions } = await runSelfPromptSession();

	const afters = captures.filter((c) => c.phase === "after_onPayload");
	const befores = captures.filter((c) => c.phase === "before_onPayload");
	const errors = captures.filter((c) => c.phase === "error");

	expect(errors.length).toBe(0);
	expect(compactions).toBe(1);
	expect(befores.length).toBe(3);
	expect(afters.length).toBe(3);
	expect(JSON.stringify(befores[2].payload)).toContain("after compaction");

	// The provider built its own system prompt: no Pibbi sections, no skill list.
	for (const before of befores) {
		const sent = systemTextOf(before.payload!);
		expect(sent).toContain("self-prompt provider");
		for (const rule of ENABLED_RULES) expect(carries(sent, rule)).toBe(false);
		expect(sent).not.toContain("<available_skills>");
	}

	// After the hook: every enabled rule and the skill list are present, each time.
	for (const after of afters) {
		const sent = systemTextOf(after.payload!);
		for (const rule of ENABLED_RULES) expect(carries(sent, rule)).toBe(true);
		expect(sent).toContain("<available_skills>");
	}

	// The warning fired on each request, naming rules and the skill list,
	// never prompt contents.
	const warnings = notifications.filter((n) => n.includes("core-rules:"));
	expect(warnings.length).toBe(3);
	for (const warning of warnings) {
		expect(warning).toContain("core rule(s) re-added:");
		expect(warning).toContain("skill list");
		expect(warning).not.toContain("self-prompt provider");
		expect(warning).not.toContain("<available_skills>");
	}
});
