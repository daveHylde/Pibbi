/**
 * smoke.ts — package-load smoke for Pibbi. Runs pi against this package in an
 * isolated agent dir and asserts it loads cleanly, that the vendored skills are
 * discoverable, that the core-rules extension actually reaches the model's
 * system prompt, that the gallery manifest is complete, and that an update
 * shows the new changelog entry without touching the user's settings. No model involved: a local HTTP stub answers as an
 * OpenAI-compatible provider (test/stub-provider) so a real pi run builds its
 * prompt and exits.
 *
 *   node --experimental-strip-types smoke.ts          # uses `pi` from PATH
 *   PI_BIN=./node_modules/.bin/pi node --experimental-strip-types smoke.ts
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { accessSync, constants } from "node:fs";
import { createServer, type Server } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PKG_ROOT = path.dirname(fileURLToPath(import.meta.url));
const STUB_EXTENSION = path.join(PKG_ROOT, "test", "stub-provider.ts");
const TIMEOUT_MS = 120_000;

/** Section tags the core-rules extension injects, with text each must carry. */
const EXPECTED_SECTIONS: Record<string, string> = {
	pibbi_worktree_changes: "Change repos only in a worktree on its own branch",
	pibbi_process_waits: "Wait only on processes you started",
	pibbi_user_input: "Put everything needing the user's input",
	pibbi_output_style: "Sitrep style for every message",
	pibbi_subagent_dispatch: "Dispatch subagents without a model override",
	pibbi_main_thread_writes: "Main owns decisions and writes the code",
	pibbi_one_slice: "Scope a session to one ticket or vertical slice",
	pibbi_human_steps: "becomes a `ready-for-human` issue",
	pibbi_smallest_change: "No abstraction, option or \"for later\" code",
};

/**
 * Skills Matt Pocock's flow needs end to end (grill → to-spec → to-tickets →
 * implement → code-review → retro). Most of them declare
 * `disable-model-invocation`, so they are reachable as `/skill:<name>` rather
 * than through the model's prompt — the command list is where they show up.
 */
const FLOW_SKILLS = ["grilling", "to-spec", "to-tickets", "implement", "code-review", "retro"];

/** Lower bound on the vendored snapshot, so a wiped skills/ dir fails the smoke. */
const MIN_VENDORED_SKILLS = 40;

/** The two Pi packages vendored inside Pibbi, as [slash command, vendor dir]. */
const BUNDLED_PACKAGES = [
	["lsp", "pi-lsp"],
	["dbg", "pi-dap"],
] as const;

/** Tools each bundled package registers; a model request must advertise them. */
const BUNDLED_TOOLS: Record<string, string[]> = {
	"pi-lsp": ["lsp_diagnostics", "lsp_definition", "lsp_references", "lsp_hover", "lsp_symbols", "lsp_rename"],
	"pi-dap": ["dbg_start", "dbg_break", "dbg_clear", "dbg_continue", "dbg_step", "dbg_stack", "dbg_vars", "dbg_eval", "dbg_output", "dbg_stop"],
};

let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!ok) failures++;
}

/** A check this host cannot make: reported, never counted as a failure. */
function skip(name: string, detail = ""): void {
	console.log(`SKIP  ${name}${detail ? `  — ${detail}` : ""}`);
	skipped++;
}

/** Pick an agent dir's sticky role, as `/role <name>` would. */
async function writeRoleState(agentDir: string, role: string): Promise<void> {
	await fs.writeFile(path.join(agentDir, "role-state.json"), `${JSON.stringify({ role }, null, 2)}\n`);
}

/** The sticky role in an agent dir's `role-state.json`, if any. */
async function readRoleState(agentDir: string): Promise<string | undefined> {
	try {
		const state = JSON.parse(await fs.readFile(path.join(agentDir, "role-state.json"), "utf8")) as { role?: unknown };
		return typeof state.role === "string" ? state.role : undefined;
	} catch {
		return undefined;
	}
}

/** A user's `designer.md` replacing the preset: the shipped rules and extensions, plus the engineering skills. */
const EDITED_DESIGNER = [
	"---",
	"description: My designer, with the engineering skills too.",
	"skills: suite:engineering, suite:productivity, suite:misc, suite:in-progress",
	"rules: user-input, output-style",
	"extensions: icons",
	"---",
	"",
].join("\n");

function resolveOnPath(bin: string): string {
	// spawn resolves bare names via PATH but needs an absolute path for
	// slash-prefixed entries like ./node_modules/.bin/pi (what CI passes).
	if (bin.includes("/")) return path.resolve(bin);

	// Resolve a bare name now, so runs that strip PATH (the missing-deps probe)
	// can still start pi itself.
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		const candidate = path.join(dir, bin);
		if (!dir) continue;
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			/* not executable here — keep looking */
		}
	}
	return bin;
}

function resolvePi(): string {
	return resolveOnPath(process.env.PI_BIN ?? "pi");
}

/** Local OpenAI-compatible endpoint: answers any request with a canned SSE reply. */
async function startStubProvider(): Promise<{ port: number; close: () => Promise<void> }> {
	const server: Server = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: unknown) =>
				res.write(
					`data: ${JSON.stringify({
						id: "pibbi-smoke",
						object: "chat.completion.chunk",
						created: 0,
						model: "stub",
						choices: [{ index: 0, delta, finish_reason: null }],
					})}\n\n`,
				);
			chunk({ role: "assistant", content: "ok" });
			res.write(
				`data: ${JSON.stringify({
					id: "pibbi-smoke",
					object: "chat.completion.chunk",
					created: 0,
					model: "stub",
					choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("stub provider failed to bind a port");
	return {
		port: address.port,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

interface PromptCapture {
	/** System-prompt sections of the first model request, keyed by section tag. */
	sections: Record<string, string>;
	/** The whole built system prompt: every section's text, joined. */
	prompt: string;
	stderr: string;
}

interface CaptureOptions {
	agentDir: string;
	cwd: string;
	stubPort: number;
}

/**
 * Start pi against this package, run one prompt, and capture the built system
 * prompt from the RPC event stream (`message_start` for the system message
 * carries the sections Pi is sending). Pi is killed as soon as it is captured;
 * the run never reaches a real provider.
 */
async function captureSystemPrompt(options: CaptureOptions): Promise<PromptCapture> {
	const pi = resolvePi();
	let stderr = "";

	const child = spawn(
		pi,
		[
			"-e",
			PKG_ROOT,
			"-e",
			STUB_EXTENSION,
			"--mode",
			"rpc",
			"--no-session",
			"--no-extensions",
			"--approve",
		],
		{
			cwd: options.cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				PI_CODING_AGENT_DIR: options.agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				PIBBI_SMOKE_PORT: String(options.stubPort),
			},
		},
	);

	return await new Promise<PromptCapture>((resolve, reject) => {
		let captured: Record<string, string> | undefined;
		let buffer = "";
		let modelReady = false;

		const finish = (error?: Error): void => {
			clearTimeout(timer);
			child.kill("SIGKILL");
			if (error) reject(error);
			else if (!captured) reject(new Error(`no system prompt captured. stderr:\n${stderr}`));
			else
				resolve({
					sections: captured,
					prompt: Object.values(captured).join("\n\n"),
					stderr,
				});
		};

		const timer = setTimeout(
			() => finish(new Error(`pi did not build a system prompt within ${TIMEOUT_MS / 1000}s. stderr:\n${stderr}`)),
			TIMEOUT_MS,
		);

		child.stderr.on("data", (data: Buffer) => {
			stderr += data.toString();
		});
		child.on("error", (error) => finish(error));

		child.stdout.on("data", (data: Buffer) => {
			buffer += data.toString();
			// Strict JSONL framing: split on LF only (U+2028/2029 are valid inside strings).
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

				if (record.type === "response" && record.command === "set_model") {
					if (record.success === true) {
						modelReady = true;
						child.stdin.write(`${JSON.stringify({ type: "prompt", message: "smoke" })}\n`);
					} else {
						finish(new Error(`set_model failed: ${JSON.stringify(record.error ?? record)}`));
					}
				}

				if (record.type === "response" && record.command === "prompt" && record.success !== true && modelReady) {
					finish(new Error(`prompt rejected: ${JSON.stringify(record.error ?? record)}`));
				}

				const message = record.message as { role?: string; sections?: Record<string, string> } | undefined;
				if (record.type === "message_start" && message?.role === "system" && message.sections) {
					// Keep reading until the message completes: sections are final
					// on the event that carries them, so capture immediately.
					captured = message.sections;
					finish();
				}
			}
		});

		child.on("close", (code) => {
			if (captured) return;
			finish(new Error(`pi exited (code ${code}) before building a system prompt. stderr:\n${stderr}`));
		});

		child.stdin.write(`${JSON.stringify({ type: "set_model", provider: "pibbi-smoke", modelId: "stub" })}\n`);
	});
}

/** A command pi advertises: `source` is `skill` for skills, `prompt` for templates. */
interface PiCommand {
	name: string;
	source: string;
	sourceInfo?: { path?: string };
}

/** Skill names vendored in this package, read from the `name:` field of each SKILL.md. */
async function listVendoredSkills(): Promise<string[]> {
	const names: string[] = [];

	const walk = async (dir: string): Promise<void> => {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(full);
			} else if (entry.name === "SKILL.md") {
				const text = await fs.readFile(full, "utf8");
				const name = /^name:\s*(.+)$/m.exec(text)?.[1]?.trim();
				if (name) names.push(name);
			}
		}
	};

	await walk(path.join(PKG_ROOT, "skills"));
	return names.sort();
}

/** Ask a running pi for its discoverable commands (extension commands, prompts, skills). */
async function listCommands(
	agentDir: string,
	cwd: string,
	env: Record<string, string> = {},
): Promise<{ commands: PiCommand[]; stderr: string }> {
	const pi = resolvePi();
	let stderr = "";

	const child = spawn(pi, ["-e", PKG_ROOT, "--mode", "rpc", "--no-session"], {
		cwd,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env, ...env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1" },
	});

	return await new Promise<{ commands: PiCommand[]; stderr: string }>((resolve, reject) => {
		let buffer = "";
		let settled = false;

		const finish = (commands?: PiCommand[], error?: Error): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.kill("SIGKILL");
			if (commands) resolve({ commands, stderr });
			else reject(error ?? new Error(`pi never answered get_commands. stderr:\n${stderr}`));
		};

		const timer = setTimeout(
			() => finish(undefined, new Error(`get_commands timed out after ${TIMEOUT_MS / 1000}s. stderr:\n${stderr}`)),
			TIMEOUT_MS,
		);

		child.stderr.on("data", (data: Buffer) => {
			stderr += data.toString();
		});
		child.on("error", (error) => finish(undefined, error));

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
				if (record.type === "response" && record.command === "get_commands") {
					const data = record.data as { commands?: PiCommand[] } | undefined;
					finish(data?.commands ?? []);
					return;
				}
			}
		});

		child.on("close", (code) => {
			finish(undefined, new Error(`pi exited (code ${code}) before answering get_commands. stderr:\n${stderr}`));
		});

		child.stdin.write(`${JSON.stringify({ type: "get_commands" })}\n`);
	});
}

/** Every vendored skill is discoverable and resolves inside this package; none comes from upstream's deprecated/ suite. */
async function checkSkills(agentDir: string, cwd: string): Promise<void> {
	const vendored = await listVendoredSkills();
	check(
		`the vendored snapshot is complete (${MIN_VENDORED_SKILLS}+ skills)`,
		vendored.length >= MIN_VENDORED_SKILLS,
		`${vendored.length} found`,
	);

	const { commands, stderr } = await listCommands(agentDir, cwd);
	check("no extension load errors while listing commands", !/failed to load extension/i.test(stderr), stderr.trim());

	const skills = commands.filter((command) => command.source === "skill");
	const paths = new Map(skills.map((skill) => [skill.name.replace(/^skill:/, ""), skill.sourceInfo?.path ?? ""]));

	const missing = vendored.filter((name) => !paths.has(name));
	check(
		"pi discovers every vendored skill",
		missing.length === 0,
		missing.length === 0 ? `${vendored.length} skills` : `missing: ${missing.join(", ")}`,
	);

	const outside = vendored.filter((name) => !paths.get(name)?.startsWith(path.join(PKG_ROOT, "skills") + path.sep));
	check(
		"every vendored skill resolves inside the package's skills/ dir",
		outside.length === 0,
		outside.length === 0 ? "" : `outside: ${outside.join(", ")}`,
	);

	const missingFlow = FLOW_SKILLS.filter((name) => !paths.has(name));
	check(
		"Matt Pocock's flow skills are all discoverable",
		missingFlow.length === 0,
		missingFlow.length === 0 ? FLOW_SKILLS.join(" → ") : `missing: ${missingFlow.join(", ")}`,
	);

	const deprecated = skills.filter((skill) => skill.sourceInfo?.path?.includes(`${path.sep}deprecated${path.sep}`));
	check("no skill from the upstream deprecated/ suite is loaded", deprecated.length === 0, deprecated.map((s) => s.name).join(", "));

	const prompts = commands.filter((command) => command.source === "prompt");
	const promptPaths = new Map(prompts.map((prompt) => [prompt.name.replace(/^\//, ""), prompt.sourceInfo?.path ?? ""]));
	// skill-commands.ts registers bare names only in the TUI; here it is enough that no other command holds one.
	const heldElsewhere = new Set(commands.filter((command) => command.source === "extension").map((command) => command.name));
	const clashing = vendored.filter((name) => heldElsewhere.has(name));
	check(
		"no extension command holds a vendored skill's bare /<name>",
		clashing.length === 0,
		clashing.length === 0 ? `${vendored.length} names free` : `held: ${clashing.join(", ")}`,
	);

	// A chain template (one naming `prompts/<step>.md` or `<step>/SKILL.md`, see test/prompts.test.ts) is backed by the skills it runs.
	const chainSteps = async (file: string) => [
		...new Set(
			[...(await fs.readFile(file, "utf8").catch(() => "")).matchAll(/`(?:prompts\/([\w-]+)\.md|([\w-]+)\/SKILL\.md)`/g)].map(
				(match) => match[1] ?? match[2],
			),
		),
	];
	const strayPrompt: string[] = [];
	for (const [name, file] of promptPaths) {
		const steps = await chainSteps(file);
		if (!(steps.length > 0 ? steps : [name]).every((step) => vendored.includes(step))) strayPrompt.push(name);
	}
	check(
		"every prompt template is backed by a vendored skill",
		strayPrompt.length === 0,
		strayPrompt.length === 0 ? "" : `stray: ${strayPrompt.join(", ")}`,
	);

	const outsidePrompts = [...promptPaths].filter(([, file]) => !file.startsWith(path.join(PKG_ROOT, "prompts") + path.sep));
	check(
		"every prompt template resolves inside the package's prompts/ dir",
		outsidePrompts.length === 0,
		outsidePrompts.length === 0 ? "" : `outside: ${outsidePrompts.map(([name]) => name).join(", ")}`,
	);
}

/** Every file on disk under the packaged resource dirs, relative to the package root. */
async function packagedFiles(): Promise<string[]> {
	const files: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await fs.readdir(path.join(PKG_ROOT, dir), { withFileTypes: true })) {
			const rel = path.posix.join(dir, entry.name);
			if (entry.isDirectory()) await walk(rel);
			else files.push(rel);
		}
	};
	for (const dir of ["extensions", "vendor", "skills", "prompts", "themes"]) await walk(dir);
	return files;
}

/** The files `npm pack` would publish, i.e. what a `pi install` actually receives. */
async function tarballFiles(): Promise<string[]> {
	let stdout = "";
	let stderr = "";
	const code = await new Promise<number>((resolve) => {
		const child = spawn("npm", ["pack", "--dry-run", "--json"], { cwd: PKG_ROOT, stdio: ["ignore", "pipe", "pipe"] });
		child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
		child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
		child.on("error", () => resolve(-1));
		child.on("close", (exit) => resolve(exit ?? -1));
	});
	if (code !== 0) throw new Error(`npm pack --dry-run failed (code ${code}): ${stderr.trim()}`);
	const [packed] = JSON.parse(stdout) as Array<{ files?: Array<{ path?: string }> }>;
	return (packed?.files ?? []).map((file) => file.path ?? "").filter(Boolean);
}

/**
 * Both bundles reach a user's install: the tarball that `pi install` unpacks
 * must carry every packaged file, entry points and peer manifests included.
 */
async function checkPublished(): Promise<void> {
	let published: string[];
	try {
		published = await tarballFiles();
	} catch (e) {
		check("npm pack lists the published files", false, String(e instanceof Error ? e.message : e));
		return;
	}

	const missing = (await packagedFiles()).filter((file) => !published.includes(file));
	check(
		"the tarball publishes every file in extensions/, vendor/, skills/, prompts/ and themes/",
		missing.length === 0,
		missing.length === 0 ? `${published.length} files` : `unpublished: ${missing.slice(0, 5).join(", ")}`,
	);
	for (const bundle of ["pi-lsp", "pi-dap"]) {
		check(
			`vendor/${bundle}/ ships in the tarball`,
			published.includes(`vendor/${bundle}/index.ts`) && published.includes(`vendor/${bundle}/package.json`),
			`vendor/${bundle}/index.ts, vendor/${bundle}/package.json`,
		);
	}
	// The footer is pi-starship's whole published tree: entry point, manifest, licence, notices and its skill.
	check(
		"vendor/pi-starship/ ships in the tarball",
		["package.json", "LICENSE", "NOTICES.md", "dist/index.ts", "skills/configure-pi-starship/SKILL.md"].every((file) =>
			published.includes(`vendor/pi-starship/${file}`),
		),
		`${published.filter((file) => file.startsWith("vendor/pi-starship/")).length} files from the vendored footer`,
	);
	// The ask-user card is a forked package: entry point, manifest, licence and the
	// patched marker module all have to travel together.
	check(
		"vendor/rpiv-ask-user-question/ ships in the tarball",
		["index.ts", "package.json", "LICENSE", "view/option-marker.ts"].every((file) =>
			published.includes(`vendor/rpiv-ask-user-question/${file}`),
		),
		`${published.filter((file) => file.startsWith("vendor/rpiv-ask-user-question/")).length} files from the vendored card`,
	);
	// The key-rotation fork ships its built dist, manifest, licence and patch log together.
	check(
		"vendor/pi-opencode-go-rotation/ ships in the tarball",
		["package.json", "LICENSE", "PATCHES.md", "dist/index.js", "dist/config-store.js"].every((file) =>
			published.includes(`vendor/pi-opencode-go-rotation/${file}`),
		),
		`${published.filter((file) => file.startsWith("vendor/pi-opencode-go-rotation/")).length} files from the vendored rotation`,
	);
	// remote-pi's dist reads its skill and service templates relative to itself.
	check(
		"vendor/remote-pi/ ships in the tarball",
		["package.json", "LICENSE", "dist/index.js", "skills/agent-network/SKILL.md", "service-templates/systemd.service.template"].every((file) =>
			published.includes(`vendor/remote-pi/${file}`),
		),
		`${published.filter((file) => file.startsWith("vendor/remote-pi/")).length} files from the vendored remote-pi`,
	);
}

/**
 * Both bundled packages are vendored inside the package and load through its
 * manifest: each registers its slash command from `vendor/<dir>/index.ts` and
 * advertises its tools to the model.
 */
async function checkBundled(agentDir: string, cwd: string): Promise<void> {
	const { commands, stderr } = await listCommands(agentDir, cwd);
	check("no extension load errors while listing bundled commands", !/failed to load extension/i.test(stderr), stderr.trim());

	// One finished turn on the normal PATH: the tools the model is offered.
	const run = await probeRun({ agentDir, cwd, steps: [] });
	check("a turn completes with the bundles loaded", run.tools.length > 0 && !run.timedOut, run.timedOut ? "timed out" : run.stderr.trim());

	for (const [command, dir] of BUNDLED_PACKAGES) {
		const entry = commands.find((c) => c.name === command && c.source === "extension");
		const expected = path.join(PKG_ROOT, "vendor", dir, "index.ts");
		check(`bundled ${dir} registers /${command}`, entry !== undefined, entry?.sourceInfo?.path ?? "not found");
		check(
			`/${command} loads from vendor/${dir}/ inside the package`,
			entry?.sourceInfo?.path === expected,
			entry?.sourceInfo?.path ?? "not found",
		);

		const missing = BUNDLED_TOOLS[dir].filter((name) => !run.tools.includes(name));
		check(
			`bundled ${dir} tools reach the model`,
			missing.length === 0,
			missing.length === 0 ? `${BUNDLED_TOOLS[dir].length} tools` : `missing: ${missing.join(", ")}`,
		);
	}

	// The vendored ask-user card is no command and no built-in: assert the tool it owns
	// reaches the model, so a fork that fails to load cannot pass quietly.
	check(
		"the vendored ask-user card offers ask_user_question",
		run.tools.includes("ask_user_question"),
		run.tools.includes("ask_user_question") ? "ask_user_question" : "not offered",
	);

	// pi-web-access loads through extensions/web-access.ts: search stays, its fetcher and source checker are gone.
	const webTools = run.tools.filter((name) => name.startsWith("web_") || ["fetch_content", "source_check"].includes(name));
	check(
		"pi-web-access offers search but not fetch_content or source_check",
		webTools.some((name) => name === "web_enable" || name === "web_search") && !webTools.some((name) => name === "fetch_content" || name === "source_check"),
		webTools.join(", ") || "no web tools",
	);

	// The vendored key-rotation fork registers /opencode once, from inside the package.
	const opencode = commands.filter((c) => c.name === "opencode" && c.source === "extension");
	const opencodeEntry = path.join(PKG_ROOT, "vendor", "pi-opencode-go-rotation", "dist", "index.js");
	check(
		"vendored pi-opencode-go-rotation registers /opencode once, from vendor/",
		opencode.length === 1 && opencode[0].sourceInfo?.path === opencodeEntry,
		opencode.map((c) => c.sourceInfo?.path).join(", ") || "not found",
	);

	// The patched remote-pi registers /remote-pi once, from inside the package (not a node_modules copy).
	const remotePi = commands.filter((c) => c.name === "remote-pi" && c.source === "extension");
	const remotePiEntry = path.join(PKG_ROOT, "vendor", "remote-pi", "dist", "index.js");
	check(
		"vendored remote-pi registers /remote-pi once, from vendor/",
		remotePi.length === 1 && remotePi[0].sourceInfo?.path === remotePiEntry,
		remotePi.map((c) => c.sourceInfo?.path).join(", ") || "not found",
	);
}

/** One scripted tool call: what the stub asks for, and what its answer must say. */
interface ProbeStep {
	tool: string;
	args: Record<string, unknown>;
	/** Substrings the tool's result must carry — the profile's own clear error. */
	expect: string[];
}

/**
 * Each bundled package driven once on a machine with no language server or
 * debug adapter on PATH. Both must answer with the profile's documented error
 * naming the missing program, and Pi must survive the failure.
 */
const DEGRADED_STEPS: ProbeStep[] = [
	{ tool: "lsp_diagnostics", args: { path: "main.go" }, expect: ["gopls", "failed to start"] },
	{ tool: "dbg_start", args: { language: "c", program: "main.c" }, expect: ["lldb-dap"] },
];

function messageText(message: unknown): string {
	const content = (message as { content?: unknown } | undefined)?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "string" ? part : typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "",
		)
		.join("\n");
}

interface ProbeRun {
	/** Tool results Pi fed back, in call order. */
	results: string[];
	/** Tools the model was offered on this run — the bundled packages' integration point. */
	tools: string[];
	/** Each tool's JSON schema, as the model received it, keyed by tool name. */
	schemas: Record<string, unknown>;
	/** Names listed twice in one request body: two extensions claiming one tool. */
	duplicateTools: string[];
	/** Pi was still running when the probe ended (no crash from the failure). */
	alive: boolean;
	/** The probe hit its timeout instead of answering every step. */
	timedOut: boolean;
	stderr: string;
}

/**
 * Run Pi against the package with a scripted stub model: the stub answers each
 * request with the next step's tool call and records the tool results Pi sends
 * back on the following request. With no steps it just records the advertised
 * tools from one finished turn. `path` overrides PATH for the run.
 */
async function probeRun(options: { agentDir: string; cwd: string; path?: string; steps: ProbeStep[] }): Promise<ProbeRun> {
	const results: string[] = [];
	const tools = new Set<string>();
	const schemas: Record<string, unknown> = {};
	const duplicates = new Set<string>();
	let settled = false;
	let timedOut = false;

	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			let messages: unknown[] = [];
			try {
				const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
					messages?: unknown[];
					tools?: Array<{ function?: { name?: string; parameters?: unknown } }>;
				};
				messages = body.messages ?? [];
				// The chat body lists what every loaded extension registered, with the
				// schema the model sees; a name listed twice in one body is two
				// extensions claiming one tool.
				const named = new Set<string>();
				for (const tool of body.tools ?? []) {
					const name = tool.function?.name;
					if (!name) continue;
					tools.add(name);
					schemas[name] = tool.function?.parameters;
					if (named.has(name)) duplicates.add(name);
					named.add(name);
				}
			} catch {
				/* ignore an unparsable body */
			}
			const answers = messages.filter((m) => (m as { role?: string })?.role === "tool").map(messageText);
			if (answers.length > results.length) {
				results.length = 0;
				results.push(...answers);
			}
			if (results.length >= options.steps.length && !settled) {
				settled = true;
				setTimeout(() => finish(), 250);
			}

			res.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: unknown, finishReason: string | null = null) =>
				res.write(
					`data: ${JSON.stringify({
						id: "pibbi-smoke",
						object: "chat.completion.chunk",
						created: 0,
						model: "stub",
						choices: [{ index: 0, delta, finish_reason: finishReason }],
					})}\n\n`,
				);
			const step = options.steps[results.length];
			if (step) {
				chunk({ role: "assistant", content: null });
				chunk({ tool_calls: [{ index: 0, id: `call_${results.length}`, type: "function", function: { name: step.tool, arguments: "" } }] });
				chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(step.args) } }] });
				chunk({}, "tool_calls");
			} else {
				chunk({ role: "assistant", content: "probe done" });
				chunk({}, "stop");
			}
			res.write("data: [DONE]\n\n");
			res.end();
		});
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("degraded probe failed to bind a port");

	let stderr = "";
	const child = spawn(
		resolvePi(),
		["-e", PKG_ROOT, "-e", STUB_EXTENSION, "--mode", "rpc", "--no-session", "--no-extensions", "--approve"],
		{
			cwd: options.cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				...(options.path ? { PATH: options.path } : {}),
				PI_CODING_AGENT_DIR: options.agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				PIBBI_SMOKE_PORT: String(address.port),
			},
		},
	);

	let timer: NodeJS.Timeout | undefined;
	let finish = (): void => undefined;
	const done = new Promise<void>((resolve) => {
		finish = () => {
			clearTimeout(timer);
			resolve();
		};
	});
	timer = setTimeout(() => {
		timedOut = true;
		finish();
	}, TIMEOUT_MS);

	child.stdout.resume(); // drain: an undrained pipe stalls pi mid-turn
	child.stderr.on("data", (data: Buffer) => {
		stderr += data.toString();
	});
	child.stdin.on("error", () => finish()); // pi died before our writes landed
	child.on("error", () => finish());
	child.on("close", () => finish());
	child.stdin.write(`${JSON.stringify({ type: "set_model", provider: "pibbi-smoke", modelId: "stub" })}\n`);
	child.stdin.write(`${JSON.stringify({ type: "prompt", message: "probe" })}\n`);

	await done;
	const alive = child.exitCode === null;
	child.kill("SIGKILL");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return { results, tools: [...tools].sort(), schemas, duplicateTools: [...duplicates].sort(), alive, timedOut, stderr };
}

/** Missing machine deps degrade into clear errors, and never crash Pi or the load. */
async function checkDegradedTools(agentDir: string, cwd: string, minimalPath: string): Promise<void> {
	const { commands, stderr } = await listCommands(agentDir, cwd, { PATH: minimalPath });
	check("pi loads the package with no language server on PATH", !/failed to load extension/i.test(stderr), stderr.trim());
	for (const [command] of BUNDLED_PACKAGES) {
		check(`/${command} still registers without its machine deps`, commands.some((c) => c.name === command && c.source === "extension"));
	}

	const probe = await probeRun({ agentDir, cwd, path: minimalPath, steps: DEGRADED_STEPS });
	for (const [index, step] of DEGRADED_STEPS.entries()) {
		const text = probe.results[index] ?? "";
		const missing = step.expect.filter((needle) => !text.includes(needle));
		check(
			`${step.tool} names the missing dep instead of crashing`,
			text !== "" && missing.length === 0,
			missing.length === 0 ? text.split("\n")[0].slice(0, 120) : `missing ${missing.join(", ")} in: ${text.slice(0, 160) || "(no result)"}`,
		);
	}
	check(
		"pi survives both failures",
		probe.alive && !probe.timedOut && !/uncaught|TypeError|panic/i.test(probe.stderr),
		probe.timedOut ? "probe timed out" : probe.alive ? probe.stderr.trim() : `pi exited early: ${probe.stderr.trim()}`,
	);
}

/** Stable JSON for comparing a settings subtree across launches. */
function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, item]) => item !== undefined)
			.sort(([a], [b]) => a.localeCompare(b));
		return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

/** ANSI, OSC and Kitty-graphics escapes stripped, so TUI output reads as text. */
function plainText(output: string): string {
	return output
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b_G[\s\S]*?\x1b\\/g, "")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
		.replace(/\x1b[()][0-9A-B]/g, "");
}

/**
 * Launch Pi with a pty, so its interactive startup runs — the only place Pi
 * draws the "Extension Updates" block and records a package's changelog
 * version. Kills the child once `done()` agrees or the deadline passes.
 */
async function runInteractive(options: {
	pi: string;
	script: string;
	agentDir: string;
	cwd: string;
	done: (output: string) => boolean | Promise<boolean>;
	timeoutMs?: number;
}): Promise<{ output: string; seen: boolean }> {
	const timeoutMs = options.timeoutMs ?? 45_000;
	let output = "";
	let seen = false;

	// A big enough screen that Pi draws the whole update block (the fullscreen TUI
	// never draws a heading scrolled above the viewport), and a shell line
	// quoted for whichever `script` this host has: util-linux takes `-c`, the BSD
	// one takes the command as trailing arguments.
	const line = `stty rows 150 cols 150; exec '${options.pi.replace(/'/g, "'\\''")}' --no-session`;
	const args =
		process.platform === "darwin" ? ["-q", "/dev/null", "sh", "-c", line] : ["-q", "-c", line, "/dev/null"];

	const child = spawn(options.script, args, {
		cwd: options.cwd,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: options.agentDir,
			PI_SKIP_VERSION_CHECK: "1",
			TERM: "xterm-256color",
		},
	});
	child.stderr.resume();

	const stop = (): void => {
		try {
			process.kill(-child.pid!, "SIGKILL");
		} catch {
			/* already gone */
		}
	};

	await new Promise<void>((resolve) => {
		const deadline = Date.now() + timeoutMs;
		const timer = setInterval(async () => {
			try {
				if (await options.done(output)) seen = true;
			} catch {
				/* the file is not there yet */
			}
			if (!seen && Date.now() < deadline) return;
			clearInterval(timer);
			stop();
			resolve();
		}, 200);
		child.on("close", () => {
			clearInterval(timer);
			resolve();
		});
		child.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
	});

	return { output: plainText(output), seen };
}

/** The gallery card: the manifest gate, the preview URL, and the asset behind it. */
async function checkGallery(): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		keywords?: string[];
		pi?: { image?: string };
	};
	const keywords = manifest.keywords ?? [];
	check('the manifest carries the "pi-package" keyword', keywords.includes("pi-package"), keywords.join(", ") || "none");

	const image = manifest.pi?.image ?? "";
	const raw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/main\/(.+\.(?:png|jpe?g|gif|webp))$/.exec(image);
	check("pi.image is a raw GitHub URL on main", raw !== null, image || "unset");
	if (!raw) return;

	const rel = raw[1];
	const bytes = await fs.readFile(path.join(PKG_ROOT, rel)).catch(() => undefined);
	check(`the asset behind pi.image ships in the repo (${rel})`, bytes !== undefined, rel);
	if (!bytes) return;

	const isPng = bytes[0] === 0x89 && bytes.subarray(1, 4).toString("latin1") === "PNG";
	check("the preview asset is a PNG", isPng, `${bytes.length} bytes`);
	if (!isPng) return;
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	check("the preview is card-sized (at least 1200x675)", width >= 1200 && height >= 675, `${width}x${height}`);
}

/**
 * The update path a v1.0 install takes: Pi records the package's changelog
 * version on the first launch, shows the newer entries after a version bump,
 * and never rewrites the settings the user edited.
 */
async function checkUpdatePath(pi: string, root: string): Promise<void> {
	let script: string;
	try {
		script = resolveOnPath("script");
	} catch {
		check("the update path can be exercised (script(1) available)", false, "no script(1) on PATH");
		return;
	}

	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		name?: string;
		version?: string;
	};
	const version = manifest.version ?? "";
	const name = manifest.name ?? "pibbi";
	const changelog = await fs.readFile(path.join(PKG_ROOT, "CHANGELOG.md"), "utf8");
	const headings = [...changelog.matchAll(/^##\s+\[(\d+\.\d+\.\d+)\]/gm)].map((match) => match[1]);
	const previous = headings[1] ?? "0.0.0";
	check("the changelog's newest entry is the manifest version", headings[0] === version, `${headings[0] ?? "none"} vs ${version}`);
	check("the changelog carries the release before it, for comparison", headings.length >= 2, headings.slice(0, 3).join(" > "));

	const agentDir = path.join(root, "agent-update");
	const cwd = path.join(root, "cwd-update");
	await fs.mkdir(agentDir, { recursive: true });
	await fs.mkdir(cwd, { recursive: true });
	const settingsPath = path.join(agentDir, "settings.json");
	// An existing install carries edits: a retired `pibbi.role` and a disabled rule section.
	const userSettings = { packages: [PKG_ROOT], pibbi: { role: "designer", coreRules: { disabled: ["output-style"] } } };
	await fs.writeFile(settingsPath, JSON.stringify(userSettings, null, 2));
	// Session start moves `pibbi.role` into role-state.json. Dropping the key from settings is
	// best-effort: Pi may write its in-memory settings back over it, and the key is ignored once
	// role-state.json exists. The rest of the user's Pibbi settings stays.
	const keptPibbi = { coreRules: userSettings.pibbi.coreRules };

	const readSettings = async (): Promise<Record<string, unknown>> =>
		JSON.parse(await fs.readFile(settingsPath, "utf8")) as Record<string, unknown>;
	const recordedFor = (settings: Record<string, unknown>): [string, string] | undefined => {
		const versions = (settings.extensionChangelogVersions ?? {}) as Record<string, string>;
		const key = Object.keys(versions).find((candidate) => candidate.includes(PKG_ROOT));
		return key === undefined ? undefined : [key, versions[key]];
	};

	// Launch one: a fresh install records the version without showing anything, and Pibbi's
	// session start moves the role; wait for both.
	const first = await runInteractive({
		pi,
		script,
		agentDir,
		cwd,
		done: async () => {
			const settings = await readSettings();
			const migrated = (await readRoleState(agentDir)) !== undefined;
			return recordedFor(settings) !== undefined && migrated;
		},
	});
	const afterFirst = await readSettings();
	const recorded = recordedFor(afterFirst);
	check(
		"a fresh launch records the package's changelog version",
		recorded?.[1] === version,
		recorded ? recorded[1] : "nothing recorded",
	);
	check(
		"the first launch keeps the user's other Pibbi settings",
		stableJson({ ...(afterFirst.pibbi as object), role: undefined }) === stableJson(keptPibbi),
		stableJson(afterFirst.pibbi),
	);
	const state = await readRoleState(agentDir);
	check("the first launch moves pibbi.role into role-state.json", state === "designer", state ?? "missing");
	if (!recorded || !first.seen) {
		check("the update path can be exercised (interactive launch ran)", false, first.output.slice(-300) || "no output");
		return;
	}

	// An existing install on the previous release: rewind what Pi last saw. Pibbi's defaults collapse the
	// changelog to one "Updated <pkg>" line (no heading, no entry), so expand it for this check.
	const [key] = recorded;
	await fs.writeFile(
		settingsPath,
		JSON.stringify(
			{
				...afterFirst,
				collapseChangelog: false,
				extensionChangelogVersions: { ...(afterFirst.extensionChangelogVersions as object), [key]: previous },
			},
			null,
			2,
		),
	);

	// Launch two: the update. Pi must draw the new entry and record the version.
	const second = await runInteractive({
		pi,
		script,
		agentDir,
		cwd,
		done: (output) => output.includes("Extension Updates"),
	});
	check('the next launch shows the "Extension Updates" block', second.seen, second.output.slice(-400) || "no output");
	check(
		`the update block carries the v${version} entry`,
		second.output.includes(`${name} [${version}]`),
		second.output.includes(`[${version}]`) ? "entry rendered" : second.output.slice(-400),
	);

	const afterSecond = await readSettings();
	check(
		"the update keeps the user's Pibbi settings",
		stableJson({ ...(afterSecond.pibbi as object), role: undefined }) === stableJson(keptPibbi),
		stableJson(afterSecond.pibbi),
	);
	check("the update records the new version", recordedFor(afterSecond)?.[1] === version, recordedFor(afterSecond)?.[1] ?? "nothing recorded");
	check(
		"the update keeps the user's package declaration untouched",
		stableJson(afterSecond.packages) === stableJson(userSettings.packages),
		stableJson(afterSecond.packages),
	);
}

async function runSmoke(): Promise<void> {
	const pi = resolvePi();
	const stub = await startStubProvider();
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-smoke-"));
	const defaultAgentDir = path.join(root, "agent-default");
	const toggledAgentDir = path.join(root, "agent-toggled");
	const userAgentDir = path.join(root, "agent-user");
	const plainCwd = path.join(root, "cwd-plain");
	const userCwd = path.join(root, "cwd-user");
	const degradedAgentDir = path.join(root, "agent-degraded");
	const degradedCwd = path.join(root, "cwd-degraded");
	const designerAgentDir = path.join(root, "agent-designer");
	const reviewerAgentDir = path.join(root, "agent-reviewer");
	const switchedAgentDir = path.join(root, "agent-switched");
	const profileAgentDir = path.join(root, "agent-profile");
	// A PATH for the doctor probe: two deps on it, the rest deliberately absent.
	const doctorPath = path.join(root, "doctor-path");
	// A PATH with node (so pi itself starts) and nothing else: no language
	// server or debug adapter is findable.
	const minimalPath = path.join(root, "minimal-path");

	try {
		for (const dir of [defaultAgentDir, toggledAgentDir, userAgentDir, plainCwd, userCwd, degradedAgentDir, degradedCwd, minimalPath, doctorPath, designerAgentDir, reviewerAgentDir, switchedAgentDir, profileAgentDir]) {
			await fs.mkdir(dir, { recursive: true });
		}
		await fs.writeFile(path.join(degradedCwd, "main.go"), "package main\n\nfunc main() {}\n");
		await fs.writeFile(path.join(degradedCwd, "main.c"), "int main(void) { return 0; }\n");
		await fs.symlink(process.execPath, path.join(minimalPath, "node"));
		// Pi runs `env bash` at startup, so the shell stays reachable on this
		// PATH: only language servers and debug adapters are meant to be missing.
		const bash = resolveOnPath("bash");
		try {
			accessSync(bash, constants.X_OK);
			await fs.symlink(bash, path.join(minimalPath, "bash"));
		} catch {
			/* no bash here — the degraded run reports it */
		}
		for (const program of ["dlv", "gopls"]) {
			const file = path.join(doctorPath, program);
			await fs.writeFile(file, "#!/bin/sh\nexit 0\n");
			await fs.chmod(file, 0o755);
		}

		await runStartupCheck(pi, defaultAgentDir, plainCwd);
		await checkSkills(defaultAgentDir, plainCwd);
		await checkPublished();
		await checkGallery();

		// A run under user settings: two sections disabled, one by tag and one by id.
		await fs.writeFile(
			path.join(toggledAgentDir, "settings.json"),
			JSON.stringify({ pibbi: { coreRules: { disabled: ["pibbi_output_style", "subagent-dispatch"] } } }, null, 2),
		);

		// The shipped designer preset: icons and light skills, engineering chain off.
		await writeRoleState(designerAgentDir, "designer");

		// A role file the user writes: one suite, one rule section, icons only (no LSP/DAP/jev tools).
		await fs.mkdir(path.join(reviewerAgentDir, "roles"), { recursive: true });
		await fs.writeFile(
			path.join(reviewerAgentDir, "roles", "reviewer.md"),
			"---\ndescription: Reviews only.\nskills: suite:engineering\nrules: output-style\nextensions: icons\n---\n",
		);
		await writeRoleState(reviewerAgentDir, "reviewer");

		// A designer preset the user overrode with their own file, for the switch run below.
		await fs.mkdir(path.join(switchedAgentDir, "roles"), { recursive: true });
		await fs.writeFile(path.join(switchedAgentDir, "roles", "designer.md"), EDITED_DESIGNER);
		await writeRoleState(switchedAgentDir, "developer");

		// A run under a user AGENTS.md that already carries one shipped rule.
		const userRule = "## Processes\n\nWait only on processes you started: track the PID, never pgrep -f a pattern.\n";
		await fs.writeFile(path.join(userCwd, "AGENTS.md"), `# My rules\n\n${userRule}`);

		const [plain, toggled, deduped, designer, reviewer] = await Promise.all([
			captureSystemPrompt({ agentDir: defaultAgentDir, cwd: plainCwd, stubPort: stub.port }),
			captureSystemPrompt({ agentDir: toggledAgentDir, cwd: plainCwd, stubPort: stub.port }),
			captureSystemPrompt({ agentDir: userAgentDir, cwd: userCwd, stubPort: stub.port }),
			captureSystemPrompt({ agentDir: designerAgentDir, cwd: plainCwd, stubPort: stub.port }),
			captureSystemPrompt({ agentDir: reviewerAgentDir, cwd: plainCwd, stubPort: stub.port }),
		]);

		await checkSections(plain);
		await checkSectionToggle(toggled);
		await checkUserOverlap(deduped, userRule);
		await checkDegradedTools(degradedAgentDir, degradedCwd, minimalPath);
		await checkBundled(defaultAgentDir, plainCwd);
		await checkStatusIcons(defaultAgentDir, plainCwd);
		await checkCopyLast(defaultAgentDir, plainCwd);
		await checkResumePicker(defaultAgentDir, plainCwd);
		await checkContextNudge(defaultAgentDir, plainCwd);
		await checkToolRows(defaultAgentDir, plainCwd);
		await checkRolePresets(designer, reviewer, designerAgentDir, reviewerAgentDir, plainCwd);
		await checkRoleSwitch(switchedAgentDir, plainCwd, stub.port);
		await checkProfile(profileAgentDir, plainCwd, stub.port);
		await checkDoctor(defaultAgentDir, plainCwd, doctorPath);
		await checkJev(defaultAgentDir, plainCwd);
		await checkModelNames(defaultAgentDir, plainCwd);
		await checkStarship(defaultAgentDir, plainCwd);
		await checkSubagentPayload(root, plainCwd);
		await checkBareSkill(root, plainCwd);
		await checkUpdatePath(pi, root);
	} finally {
		await stub.close();
		// Detached helpers a session started can still write into an agent dir here (ENOTEMPTY): retry.
		await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
	}

	console.log(
		failures === 0
			? `\nALL PASS${skipped > 0 ? ` (${skipped} skipped on this host)` : ""}`
			: `\n${failures} FAILURE(S)`,
	);
	// Set the code and let the event loop drain: process.exit() can truncate
	// pending stdout writes when stdout is a pipe (what CI uses).
	process.exitCode = failures === 0 ? 0 : 1;
}

/**
 * The system prompt a subagent's first request carries. Subagents load only settings-discovered
 * packages, not `-e` ones, so Pibbi is installed through `packages` here; the stub model answers
 * the main session with one Agent call and the child's request is recorded.
 */
async function subagentPrompt(root: string, cwd: string, agent: string): Promise<string | undefined> {
	const agentDir = await fs.mkdtemp(path.join(root, `agent-sub-${agent}-`));
	await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [PKG_ROOT] }));
	let prompt: string | undefined;
	let calls = 0;
	let finish = (): void => undefined;
	const done = new Promise<void>((resolve) => (finish = resolve));
	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			let system = "";
			try {
				system = messageText((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: unknown[] }).messages?.[0]);
			} catch {
				/* ignore an unparsable body */
			}
			const child = system.includes("<active_agent name=");
			if (child && prompt === undefined) {
				prompt = system;
				setTimeout(finish, 250);
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: unknown, finishReason: string | null = null) =>
				res.write(`data: ${JSON.stringify({ id: "pibbi-smoke", object: "chat.completion.chunk", created: 0, model: "stub", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
			if (!child && calls++ === 0) {
				const args = { subagent_type: agent, description: "probe", prompt: "say ok", run_in_background: false };
				chunk({ role: "assistant", content: null });
				chunk({ tool_calls: [{ index: 0, id: "call_0", type: "function", function: { name: "Agent", arguments: JSON.stringify(args) } }] });
				chunk({}, "tool_calls");
			} else {
				chunk({ role: "assistant", content: "ok" });
				chunk({}, "stop");
			}
			res.write("data: [DONE]\n\n");
			res.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("subagent probe failed to bind a port");
	const child = spawn(resolvePi(), ["-e", STUB_EXTENSION, "--mode", "rpc", "--no-session", "--approve"], {
		cwd,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1", PIBBI_SMOKE_PORT: String(address.port) },
	});
	const timer = setTimeout(finish, TIMEOUT_MS);
	child.stdout.resume();
	child.stderr.resume();
	child.stdin.on("error", finish);
	child.on("close", finish);
	child.stdin.write(`${JSON.stringify({ type: "set_model", provider: "pibbi-smoke", modelId: "stub" })}\n`);
	child.stdin.write(`${JSON.stringify({ type: "prompt", message: "probe" })}\n`);
	await done;
	clearTimeout(timer);
	child.kill("SIGKILL");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return prompt;
}

/** The last user message a stub model receives for `message`, sent over RPC with the package loaded. */
async function userMessageFor(root: string, cwd: string, message: string): Promise<string | undefined> {
	const agentDir = await fs.mkdtemp(path.join(root, "agent-bare-"));
	await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [PKG_ROOT] }));
	let received: string | undefined;
	let finish = (): void => undefined;
	const done = new Promise<void>((resolve) => (finish = resolve));
	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			try {
				const messages = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: Array<{ role?: string }> }).messages ?? [];
				received ??= messageText(messages.filter((entry) => entry.role === "user").at(-1));
			} catch {
				/* ignore an unparsable body */
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(`data: ${JSON.stringify({ id: "pibbi-smoke", object: "chat.completion.chunk", created: 0, model: "stub", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\n`);
			res.write("data: [DONE]\n\n");
			res.end();
			setTimeout(finish, 250);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("bare-skill probe failed to bind a port");
	const child = spawn(resolvePi(), ["-e", STUB_EXTENSION, "--mode", "rpc", "--no-session", "--approve"], {
		cwd,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1", PIBBI_SMOKE_PORT: String(address.port) },
	});
	const timer = setTimeout(finish, TIMEOUT_MS);
	child.stdout.resume();
	child.stderr.resume();
	child.stdin.on("error", finish);
	child.on("close", finish);
	child.stdin.write(`${JSON.stringify({ type: "set_model", provider: "pibbi-smoke", modelId: "stub" })}\n`);
	child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`);
	await done;
	clearTimeout(timer);
	child.kill("SIGKILL");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return received;
}

/** A bare `/<skill> args` reaches the model as the expanded skill with its arguments (skill-commands.ts). */
async function checkBareSkill(root: string, cwd: string): Promise<void> {
	const text = await userMessageFor(root, cwd, "/tdd smoke-arg");
	check(
		"a bare /tdd expands to the tdd skill with its arguments",
		text !== undefined && text.startsWith('<skill name="tdd"') && text.endsWith("smoke-arg"),
		(text ?? "no request").slice(0, 80),
	);
}

/** Subagents get minimal context: no skill index for a skill-less agent, no orchestration rules, docs or memory policy (#58). */
async function checkSubagentPayload(root: string, cwd: string): Promise<void> {
	const [explore, general] = await Promise.all([subagentPrompt(root, cwd, "Explore"), subagentPrompt(root, cwd, "general-purpose")]);
	check("an Explore subagent's first request was captured", explore !== undefined);
	check("an Explore subagent carries no skill index", explore !== undefined && !explore.includes("<available_skills>"));
	check("a general-purpose subagent's first request was captured", general !== undefined);
	if (general === undefined) return;
	const kept = ["pibbi_worktree_changes", "pibbi_process_waits", "pibbi_user_input", "pibbi_smallest_change"];
	const dropped = ["pibbi_output_style", "pibbi_subagent_dispatch", "pibbi_main_thread_writes", "pibbi_one_slice", "pibbi_human_steps"];
	check("a subagent keeps the core rules about doing the work", kept.every((tag) => general.includes(`<${tag}>`)), kept.filter((tag) => !general.includes(`<${tag}>`)).join(", "));
	check("a subagent drops the orchestration core rules", dropped.every((tag) => !general.includes(`<${tag}>`)), dropped.filter((tag) => general.includes(`<${tag}>`)).join(", "));
	check("a subagent gets neither pi's docs nor the memory policy", !general.includes("<docs>") && !general.includes("<memory-policy>"));
}

/** pi starts, loads the package (or a single extension file) and exits cleanly — no model, no prompt. */
async function runStartupCheck(
	pi: string,
	agentDir: string,
	cwd: string,
	options: { entry?: string; label?: string; env?: Record<string, string | undefined> } = {},
): Promise<void> {
	const entry = options.entry ?? PKG_ROOT;
	const label = options.label ?? "the package";
	let stderr = "";
	const result = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
		const child = spawn(pi, ["-e", entry, "--mode", "rpc", "--no-session"], {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, ...options.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1" },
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

	check(`pi loads ${label} (${pi} -e, rpc mode)`, result.code === 0, result.stderr.trim());
	check(`no extension load errors from ${label}`, !/failed to load extension/i.test(result.stderr));
	check(`no extension warnings from ${label}`, !/extension warning/i.test(result.stderr));
}

/**
 * jev ships in the manifest and Pi loads it both ways: without `REQUESTY_API_KEY` it registers
 * nothing (the doctor's "disabled"), with one it registers the tool. Its gate and request shape are
 * unit-tested in `test/jev.test.ts`; this is the host loader's verdict on the shipped file.
 */
async function checkJev(agentDir: string, cwd: string): Promise<void> {
	const entry = "./extensions/jev.ts";
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as { pi?: { extensions?: string[] } };
	check(`the manifest loads ${entry}`, (manifest.pi?.extensions ?? []).includes(entry));
	await runStartupCheck(resolvePi(), agentDir, cwd, { entry: path.join(PKG_ROOT, entry), label: "extensions/jev.ts without a key", env: { REQUESTY_API_KEY: "" } });
	await runStartupCheck(resolvePi(), agentDir, cwd, { entry: path.join(PKG_ROOT, entry), label: "extensions/jev.ts with a key", env: { REQUESTY_API_KEY: "smoke-key" } });
}

/** Default run: the extension registers and every shipped rule reaches the prompt. */
async function checkSections(capture: PromptCapture): Promise<void> {
	check("no extension load errors on a full run", !/failed to load extension/i.test(capture.stderr));
	check("no extension warnings on a full run", !/extension warning/i.test(capture.stderr));

	for (const [tag, text] of Object.entries(EXPECTED_SECTIONS)) {
		check(`core rule section "${tag}" is in the system prompt`, tag in capture.sections);
		check(`"${tag}" carries its rule text`, capture.sections[tag]?.includes(text) === true);
	}

	// Model-invocable skills (the ones without disable-model-invocation) are
	// advertised to the model in the prompt's skills section.
	const advertised = ["code-review", "grilling", "tdd"];
	const absent = advertised.filter((name) => !capture.prompt.includes(`<name>${name}</name>`));
	check(
		"model-invocable vendored skills are advertised in the system prompt",
		absent.length === 0,
		absent.length === 0 ? advertised.join(", ") : `absent: ${absent.join(", ")}`,
	);
}

/**
 * The status-icons extension ships in the package's extension list, Pi loads
 * that file on its own without complaint, and the registered transformer turns
 * each status mark into its colored Nerd Font icon and one plain space — no
 * terminal-specific configuration.
 */
async function checkStatusIcons(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/status-icons.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);

	// The host loader's verdict on the very file the manifest names: a syntax
	// error, a missing export or a bad registration would surface here.
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/status-icons.ts",
	});

	const module_ = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		default?: (pi: unknown) => void;
	};
	let transform: ((markdown: string) => string) | undefined;
	let messageTypes: string[] | undefined;
	if (typeof module_.default === "function") {
		module_.default({
			registerMarkdownTransformer: (transformer: (markdown: string) => string, options?: { messageTypes?: string[] }) => {
				transform = transformer;
				messageTypes = options?.messageTypes;
			},
		});
	}
	const render = transform ?? ((markdown: string) => markdown);
	check("the status-icons extension registers a markdown transformer", transform !== undefined);
	check(
		"the transformer runs on assistant replies only",
		JSON.stringify(messageTypes) === '["assistant"]',
		JSON.stringify(messageTypes),
	);

	// One line per status mark: green check, yellow info, red cross, blue arrow —
	// each the outlined-circle Nerd Font icon in a single cell plus a space and a no-break space,
	// so the icon fills tool-rows' 3-cell icon column.
	const EXPECTED_ICONS: Array<[string, string]> = [
		["\u2714", "\x1b[32m\u{f05e0}\x1b[39m"],
		["\u2139", "\x1b[33m\u{f02fc}\x1b[39m"],
		["\u2718", "\x1b[31m\u{f0159}\x1b[39m"],
		["\u279c", "\x1b[34m\u{f0056}\x1b[39m"],
	];
	for (const [mark, icon] of EXPECTED_ICONS) {
		const rendered = render(`${mark} status line\n`);
		check(`"${mark}" renders its Nerd Font icon`, rendered === `${icon} \u00a0**status line**\n`, JSON.stringify(rendered));
		check(`"${mark}" is replaced, not kept`, !rendered.includes(mark), JSON.stringify(rendered));
	}

	const allMarks = EXPECTED_ICONS.map(([mark, icon]) => `${mark} ${icon}`).join(" | ");
	const block = render(EXPECTED_ICONS.map(([mark]) => `${mark} one`).join("\n"));
	check(
		"four consecutive status lines all render",
		EXPECTED_ICONS.every(([, icon]) => block.includes(icon)),
		allMarks,
	);
	check(
		"a mark opens a bulleted line and the icon takes the mark's cell",
		render("- \u279c next\n") === "- \x1b[34m\u{f0056}\x1b[39m \u00a0**next**\n",
		JSON.stringify(render("- \u279c next\n")),
	);
	check("a mark inside a sentence is not a mark: the reply gets the note icon", render("Use \u2714 freely.\n") === "\x1b[34m\u{f02fc}\x1b[39m \u00a0Use \u2714 freely.\n");
	check("markdown without status marks gets the note icon on its first prose line", render("# Title\n\nplain text\n") === "# Title\n\n\x1b[34m\u{f02fc}\x1b[39m \u00a0plain text\n");
}

/** Whether the built prompt's skills section offers a model-invocable skill. */
function advertises(capture: PromptCapture, name: string): boolean {
	return capture.prompt.includes(`<name>${name}</name>`);
}

/** The bundled tool names the model was offered on a run. */
function bundledTools(tools: string[]): string[] {
	return tools.filter((name) => BUNDLED_TOOLS["pi-lsp"].includes(name) || BUNDLED_TOOLS["pi-dap"].includes(name));
}

/** The built-in tools tool-rows re-registers with a required `reasoning` argument. */
const ROW_TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls"];

/** What the model receives for `reasoning`: a required string that says what to write. */
const REASONING_HINTS = ["Goal of this call", "not its target"];

/**
 * tool-rows ships in the manifest, Pi loads it without complaint, the built-in
 * tools it re-registers still reach the model — each with a required
 * `reasoning` string that says what to write — and the bundled LSP/DAP tools
 * register beside them. Pi treats a duplicate tool registration as fatal for the
 * second extension, so a name listed twice in one request body fails here.
 */
async function checkToolRows(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/tool-rows.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);

	// This file imports host values (`ToolExecutionComponent`, `createBashTool`,
	// `Container`, …) and so sits outside tsc; the host loader's verdict is its
	// typecheck — an export a newer Pi renamed surfaces here, not in a session.
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/tool-rows.ts",
	});

	const run = await probeRun({ agentDir, cwd, steps: [] });
	const absent = ROW_TOOLS.filter((name) => !run.tools.includes(name));
	check("the built-in tools still reach the model as rows", absent.length === 0, absent.join(", ") || ROW_TOOLS.join(", "));

	const noReasoning = ROW_TOOLS.filter((name) => {
		const required = (run.schemas[name] as { required?: unknown } | undefined)?.required;
		return !Array.isArray(required) || !required.includes("reasoning");
	});
	check(
		"each row tool requires a `reasoning` argument",
		noReasoning.length === 0,
		noReasoning.join(", ") || `${ROW_TOOLS.length} tools`,
	);

	const vague = ROW_TOOLS.filter((name) => {
		const properties = (run.schemas[name] as { properties?: Record<string, { description?: string }> } | undefined)?.properties;
		const description = properties?.reasoning?.description ?? "";
		return !REASONING_HINTS.every((hint) => description.includes(hint));
	});
	check("the reasoning argument says what to write", vague.length === 0, vague.join(", ") || `all ${ROW_TOOLS.length}`);

	check("no tool name is registered twice", run.duplicateTools.length === 0, run.duplicateTools.join(", ") || `${run.tools.length} tools, one each`);

	const bundled = new Set([...BUNDLED_TOOLS["pi-lsp"], ...BUNDLED_TOOLS["pi-dap"]]);
	const lost = [...bundled].filter((name) => !run.tools.includes(name));
	check(
		"the bundled LSP/DAP tools still register beside the rows",
		lost.length === 0,
		lost.join(", ") || `${bundled.size} tools`,
	);
}

/**
 * A role narrows what Pi already loaded: `designer` keeps the light skills and
 * the two light rule sections and offers no LSP/DAP tools, and a user role file
 * in `<agent-dir>/roles/` selects exactly the suite, rule section and
 * extensions it declares. User skills are never filtered — only the package's own.
 */
/** Context-nudge: the manifest loads it, Pi starts with it, and /marathon registers. */
async function checkContextNudge(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/context-nudge.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/context-nudge.ts",
	});
	const module_ = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		default?: (pi: unknown) => void;
	};
	const commands: string[] = [];
	module_.default?.({
		on: () => undefined,
		events: { on: () => undefined },
		getCommands: () => [],
		registerCommand: (name: string) => commands.push(name),
	});
	check("context-nudge registers /marathon", commands.join(", ") === "marathon", commands.join(", ") || "(none)");
}

/** Resume picker: the manifest loads it, the host accepts it, and it registers /sessions. */
async function checkResumePicker(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/resume-picker/index.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/resume-picker/index.ts",
	});
	const module_ = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		default?: (pi: unknown) => void;
	};
	const commands: string[] = [];
	module_.default?.({
		registerCommand: (name: string) => {
			commands.push(name);
		},
	});
	check("resume-picker registers /sessions", commands.join(", ") === "sessions", commands.join(", ") || "(none)");
}

/** Copy-last: commands and shortcuts register, and what they copy is the last answer. */
async function checkCopyLast(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/copy-last.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);

	// The host loader's verdict on the file the manifest names: a syntax error,
	// a missing export or a bad registration would surface here.
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/copy-last.ts",
	});

	const module_ = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		default?: (pi: unknown) => void;
	};

	// One mount, recorded: registrations plus the capture hook the commands read.
	const commands: Array<{ name: string; description: string; handler: (args: string, ctx: unknown) => unknown }> = [];
	const shortcuts: Array<{ description: string; handler: (ctx: unknown) => unknown }> = [];
	let handler: ((event: { message?: unknown }) => unknown) | undefined;
	if (typeof module_.default === "function") {
		module_.default({
			on: (_event: string, fn: (event: { message?: unknown }) => unknown) => {
				handler = fn;
			},
			registerCommand: (name: string, options: { description: string; handler: (args: string, ctx: unknown) => unknown }) => {
				commands.push({ name, ...options });
			},
			registerShortcut: (_shortcut: string, options: { description: string; handler: (ctx: unknown) => unknown }) => {
				shortcuts.push(options);
			},
		});
	}
	check(
		"copy-last registers /copy-last and /edit-last",
		commands.map((command) => command.name).join(", ") === "copy-last, edit-last",
		commands.map((command) => command.name).join(", ") || "(none)",
	);
	check("copy-last binds two shortcuts", shortcuts.length === 2, `${shortcuts.length} registered`);
	check(
		"every copy-last entry is described (the shortcut list shows it)",
		[...commands, ...shortcuts].every((entry_) => entry_.description.length > 0),
	);

	// Nothing captured yet: the command answers instead of reaching a clipboard.
	const notices: string[] = [];
	const ui = {
		notify: (message: string) => notices.push(message),
		editor: async (_title: string, text: string) => {
			notices.push(`editor:${text}`);
			return undefined;
		},
	};
	await commands.find((command) => command.name === "copy-last")?.handler("", { ui });
	check("copy-last with nothing captured says so", notices[0] === "No output yet.", notices[0] ?? "(no notice)");

	// A captured answer reaches the editor; cancelling it copies nothing.
	notices.length = 0;
	await handler?.({ message: { role: "assistant", content: "the last answer" } });
	await commands.find((command) => command.name === "edit-last")?.handler("", { ui });
	check("edit-last opens the last assistant answer", notices[0] === "editor:the last answer", notices[0] ?? "(editor never opened)");
	check("a cancelled edit copies nothing", notices.length === 1, notices.slice(1).join(" | ") || "(quiet)");
}

async function checkRolePresets(
	designer: PromptCapture,
	reviewer: PromptCapture,
	designerAgentDir: string,
	reviewerAgentDir: string,
	cwd: string,
): Promise<void> {
	const [designerRun, reviewerRun] = await Promise.all([
		probeRun({ agentDir: designerAgentDir, cwd, steps: [] }),
		probeRun({ agentDir: reviewerAgentDir, cwd, steps: [] }),
	]);

	check(
		"the designer role keeps the light skills",
		advertises(designer, "grilling"),
		advertises(designer, "grilling") ? "grilling" : "grilling absent",
	);
	check(
		"the designer role drops the engineering chain",
		!advertises(designer, "code-review") && !advertises(designer, "tdd"),
		["code-review", "tdd"].filter((name) => advertises(designer, name)).join(", ") || "both gone",
	);
	const engineeringRules = ["pibbi_worktree_changes", "pibbi_process_waits", "pibbi_subagent_dispatch"];
	check(
		"the designer role drops the engineering rule sections",
		engineeringRules.every((tag) => !(tag in designer.sections)),
		engineeringRules.filter((tag) => tag in designer.sections).join(", ") || "all dropped",
	);
	const lightRules = ["pibbi_user_input", "pibbi_output_style"];
	check(
		"the designer role keeps the light rule sections",
		lightRules.every((tag) => tag in designer.sections),
		lightRules.filter((tag) => !(tag in designer.sections)).join(", ") || "both present",
	);
	check(
		"the designer role offers no bundled LSP/DAP tools",
		bundledTools(designerRun.tools).length === 0,
		bundledTools(designerRun.tools).join(", ") || "none offered",
	);

	check(
		"a user role file selects the suite it declares",
		advertises(reviewer, "code-review"),
		advertises(reviewer, "code-review") ? "code-review" : "code-review absent",
	);
	check(
		"a user role file excludes the suites it does not declare",
		!advertises(reviewer, "grilling"),
		advertises(reviewer, "grilling") ? "grilling still offered" : "grilling gone",
	);
	check(
		"a user role file injects only its rule section",
		"pibbi_output_style" in reviewer.sections &&
			!Object.keys(EXPECTED_SECTIONS)
				.filter((tag) => tag !== "pibbi_output_style")
				.some((tag) => tag in reviewer.sections),
		Object.keys(reviewer.sections).filter((tag) => tag.startsWith("pibbi_")).join(", "),
	);
	check(
		"a user role file offers no bundled LSP/DAP tools",
		bundledTools(reviewerRun.tools).length === 0,
		bundledTools(reviewerRun.tools).join(", ") || "none offered",
	);
}

/**
 * `/role designer` persists the role in role-state.json, leaves the user's own
 * designer.md untouched, and applies at once.
 */
async function checkRoleSwitch(agentDir: string, cwd: string, stubPort: number): Promise<void> {
	const { commands } = await listCommands(agentDir, cwd);
	const missing = ["role", "role-session"].filter((name) => !commands.some((c) => c.name === name && c.source === "extension"));
	check("the role extension registers /role and /role-session", missing.length === 0, missing.join(", ") || "both registered");

	const userFile = path.join(agentDir, "roles", "designer.md");
	const run = await switchRole(agentDir, cwd, stubPort);
	check("`/role designer` is handled without a model run", run.disposition === "handled", run.disposition);

	let written: string | undefined;
	for (let attempt = 0; attempt < 20 && written !== "designer"; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		written = await readRoleState(agentDir);
	}
	check("the switch persists the role in role-state.json", written === "designer", written ?? "missing");
	const fileAfter = await fs.readFile(userFile, "utf8").catch(() => "(missing)");
	check("the switch leaves the user's designer.md untouched", fileAfter === EDITED_DESIGNER, fileAfter === EDITED_DESIGNER ? "unchanged" : fileAfter);

	// The user's file replaces the preset: designer now offers engineering
	// skills too, while its light rule subset still applies.
	const after = await captureSystemPrompt({ agentDir, cwd, stubPort });
	check(
		"the edited preset survives a role switch",
		advertises(after, "code-review") && advertises(after, "grilling"),
		["code-review", "grilling"].filter((name) => advertises(after, name)).join(", ") || "neither offered",
	);
	check(
		"a switched role applies its rule subset",
		"pibbi_user_input" in after.sections && !("pibbi_worktree_changes" in after.sections),
		Object.keys(after.sections).filter((tag) => tag.startsWith("pibbi_")).join(", "),
	);
}

/**
 * Drive `/role designer` through the RPC command path: the stub model is
 * selected only so Pi starts, and the command is answered by the extension
 * before any provider request.
 */
async function switchRole(agentDir: string, cwd: string, stubPort: number): Promise<{ disposition: string; stderr: string }> {
	const pi = resolvePi();
	let stderr = "";
	const child = spawn(
		pi,
		["-e", PKG_ROOT, "-e", STUB_EXTENSION, "--mode", "rpc", "--no-session", "--no-extensions", "--approve"],
		{
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				PI_CODING_AGENT_DIR: agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				PIBBI_SMOKE_PORT: String(stubPort),
			},
		},
	);

	return await new Promise((resolve, reject) => {
		let buffer = "";
		let settled = false;
		const finish = (result?: { disposition: string; stderr: string }, error?: Error): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.kill("SIGKILL");
			if (error) reject(error);
			else if (result) resolve(result);
		};
		const timer = setTimeout(
			() => finish(undefined, new Error(`/role did not answer within ${TIMEOUT_MS / 1000}s. stderr:\n${stderr}`)),
			TIMEOUT_MS,
		);
		child.stderr.on("data", (data: Buffer) => {
			stderr += data.toString();
		});
		child.on("error", (error) => finish(undefined, error));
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
				if (record.type === "response" && record.command === "set_model") {
					if (record.success === true) {
						child.stdin.write(`${JSON.stringify({ type: "prompt", message: "/role designer" })}\n`);
					} else {
						finish(undefined, new Error(`set_model failed: ${JSON.stringify(record.error ?? record)}`));
					}
				}
				if (record.type === "response" && record.command === "prompt") {
					const data = record.data as { disposition?: string } | undefined;
					finish({ disposition: data?.disposition ?? "", stderr });
				}
			}
		});
		child.on("close", (code) => finish(undefined, new Error(`pi exited (code ${code}) before answering. stderr:\n${stderr}`)));
		child.stdin.write(`${JSON.stringify({ type: "set_model", provider: "pibbi-smoke", modelId: "stub" })}\n`);
	});
}

/**
 * One RPC process driven request by request: write a command, await the
 * `response` record that carries its name. Used for the profile checks, which
 * need several round trips through the same session.
 */
async function openRpc(
	agentDir: string,
	cwd: string,
	stubPort: number,
): Promise<{ request: (command: Record<string, unknown>) => Promise<Record<string, unknown>>; close: () => void }> {
	const child = spawn(
		resolvePi(),
		["-e", PKG_ROOT, "-e", STUB_EXTENSION, "--mode", "rpc", "--no-session", "--no-extensions", "--approve"],
		{
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				PI_CODING_AGENT_DIR: agentDir,
				PI_SKIP_VERSION_CHECK: "1",
				PIBBI_SMOKE_PORT: String(stubPort),
			},
		},
	);

	interface Waiter {
		resolve(record: Record<string, unknown>): void;
		reject(error: Error): void;
	}
	const waiters = new Map<string, Waiter[]>();
	let buffer = "";
	let stderr = "";

	const failAll = (message: string): void => {
		for (const queue of waiters.values()) for (const waiter of queue) waiter.reject(new Error(message));
		waiters.clear();
	};

	child.stderr.on("data", (data: Buffer) => {
		stderr += data.toString();
	});
	child.on("error", (error) => failAll(`${error.message}\n${stderr}`));
	child.on("close", (code) => failAll(`pi exited (code ${code}) before answering. stderr:\n${stderr}`));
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
			if (record.type !== "response" || typeof record.command !== "string") continue;
			waiters.get(record.command)?.shift()?.resolve(record);
		}
	});

	const request = (command: Record<string, unknown>): Promise<Record<string, unknown>> => {
		const name = String(command.type);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error(`${name} did not answer within ${TIMEOUT_MS / 1000}s. stderr:\n${stderr}`));
				child.kill("SIGKILL");
			}, TIMEOUT_MS);
			const queue = waiters.get(name) ?? [];
			waiters.set(name, queue);
			queue.push({
				resolve: (record) => {
					clearTimeout(timer);
					resolve(record);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			child.stdin.write(`${JSON.stringify(command)}\n`);
		});
	};

	return { request, close: () => child.kill("SIGKILL") };
}

/** The model layer a `get_state` response reports. */
function stateModel(record: Record<string, unknown>): { provider?: string; id?: string; thinkingLevel?: string } {
	const data = record.data as { model?: { provider?: string; id?: string }; thinkingLevel?: string } | undefined;
	return { provider: data?.model?.provider, id: data?.model?.id, thinkingLevel: data?.thinkingLevel };
}

/**
 * A profile applies at startup, `/pibbi profile` shows it without a model run,
 * `/pibbi profile <name>` switches the running session and persists the choice.
 * Both profiles point at the stub provider, so no real model is called.
 */
async function checkProfile(agentDir: string, cwd: string, stubPort: number): Promise<void> {
	const settingsFile = path.join(agentDir, "settings.json");
	const profiles = {
		"stub-a": {
			provider: "pibbi-smoke",
			model: "stub-2",
			thinkingLevel: "low",
			tiers: { cheap: { thinkingLevel: "off" } },
		},
		"stub-b": { provider: "pibbi-smoke", model: "stub", thinkingLevel: "high" },
	};
	await fs.writeFile(settingsFile, JSON.stringify({ pibbi: { profile: "stub-a", profiles } }, null, 2));

	const rpc = await openRpc(agentDir, cwd, stubPort);
	try {
		const startup = stateModel(await rpc.request({ type: "get_state" }));
		check(
			"the profile active at startup supplies the session's model",
			startup.provider === "pibbi-smoke" && startup.id === "stub-2",
			`${startup.provider}/${startup.id}`,
		);
		check(
			"the profile active at startup supplies the thinking level",
			startup.thinkingLevel === "low",
			startup.thinkingLevel ?? "none reported",
		);

		const view = await rpc.request({ type: "prompt", message: "/pibbi profile" });
		const viewData = view.data as { disposition?: string } | undefined;
		check("/pibbi profile is handled without a model run", viewData?.disposition === "handled", viewData?.disposition ?? "");

		const switched = await rpc.request({ type: "prompt", message: "/pibbi profile stub-b" });
		const switchData = switched.data as { disposition?: string } | undefined;
		check(
			"/pibbi profile <name> is handled without a model run",
			switchData?.disposition === "handled",
			switchData?.disposition ?? "",
		);

		const after = stateModel(await rpc.request({ type: "get_state" }));
		check(
			"a profile switch applies to the running session",
			after.provider === "pibbi-smoke" && after.id === "stub",
			`${after.provider}/${after.id}`,
		);

		const written = JSON.parse(await fs.readFile(settingsFile, "utf8")) as {
			pibbi?: { profile?: string; profiles?: unknown };
		};
		check("the switch persists pibbi.profile", written.pibbi?.profile === "stub-b", written.pibbi?.profile ?? "missing");
		check(
			"the switch keeps the profile definitions and their tiers",
			JSON.stringify(written.pibbi?.profiles) === JSON.stringify(profiles),
			JSON.stringify(written.pibbi?.profiles),
		);

		const beforeOnboard = await fs.readFile(settingsFile, "utf8");
		const onboard = await rpc.request({ type: "prompt", message: "/pibbi onboard --check" });
		const onboardData = onboard.data as { disposition?: string } | undefined;
		check(
			"/pibbi onboard --check is handled without a model run",
			onboardData?.disposition === "handled",
			onboardData?.disposition ?? "",
		);
		check(
			"/pibbi onboard --check writes nothing",
			(await fs.readFile(settingsFile, "utf8")) === beforeOnboard,
			"settings.json changed",
		);
	} finally {
		rpc.close();
	}
}

/**
 * The `/pibbi` command ships in the package's extension list, Pi loads that file
 * on its own without complaint, the command offers both subcommands, and the
 * doctor resolves deps against a PATH: two on the stub, three off it, nothing
 * installed.
 */
/** Model names: pure derivation, no load cost, and the subcommand reports the derived name or, on request, writes pi-starship's table. */
async function checkModelNames(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/model-names.ts";
	check(
		"model names adds no extension to the manifest (no load cost)",
		!(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);

	const names = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		modelDisplayName?: (model: { provider: string; id: string; name?: string }, overrides?: Record<string, string>) => string;
		nameOverrides?: (settings: Record<string, unknown>) => Record<string, string>;
		rewriteAliasTable?: (config: string, aliases: Array<[string, string]>) => string;
	};
	check("model names exports the pure derivation", typeof names.modelDisplayName === "function");
	check(
		"the derivation follows the registry name, the id, then an override",
		names.modelDisplayName?.({ provider: "p", id: "gemini-pro-5-5", name: "Gemini Pro 5.5 (latest)" }) ===
			"Gemini Pro 5.5" &&
			names.modelDisplayName?.({ provider: "p", id: "minimax-m3" }) === "MiniMax M3" &&
			names.modelDisplayName?.({ provider: "p", id: "gemini-pro-5-5" }, { "p/gemini-pro-5-5": "Pro 5.5" }) ===
				"Pro 5.5",
	);

	// Mounting /pibbi derives nothing: the name is computed when it is rendered.
	let settingsReads = 0;
	let sent = "";
	let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
	const pibbi = (await import(pathToFileURL(path.join(PKG_ROOT, "./extensions/pibbi.ts")).href)) as {
		default?: (pi: unknown) => void;
	};
	pibbi.default?.({
		registerCommand: (_name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			handler = options.handler;
		},
		getSettings: () => {
			settingsReads += 1;
			return { pibbi: { modelNames: { overrides: { "openai/gpt-5.6-luna": "Luna" } } } };
		},
		sendMessage: (message: { content: string }) => {
			sent = message.content;
		},
	});
	check("mounting /pibbi derives no model name (no startup cost)", settingsReads === 0, `${settingsReads} settings read(s)`);

	const notices: string[] = [];
	await handler?.("model-names", {
		model: { provider: "openai", id: "gpt-5.6-luna" },
		modelRegistry: { find: () => ({ provider: "openai", id: "gpt-5.6-luna", name: "GPT 5.6 Luna (latest)" }) },
		ui: { notify: (message: string) => notices.push(message) },
	});
	check(
		"model-names reports the derived name for the current model",
		sent.startsWith("openai/gpt-5.6-luna → Luna") && sent.includes("Overrides in effect: openai/gpt-5.6-luna"),
		sent.replace("\n", " | ") || notices[0] || "(nothing)",
	);

	// --write/--check against a fixture config: the alias table is the only thing
	// that may change, and a missing config is refused rather than created.
	const configFile = path.join(agentDir, "pi-starship.toml");
	const fixture = [
		'format = "$model"',
		"",
		"[model]",
		"shorten_model = false",
		"",
		"[model.model_aliases]",
		'"stale-id" = "Stale"',
		"",
		"[directory]",
		'format = "$directory"',
		"",
	].join("\n");
	const expected = names.rewriteAliasTable?.(fixture, [
		["gpt-5.6-luna", "Luna"],
	]) ?? "";

	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const registry = {
			find: () => ({ provider: "openai", id: "gpt-5.6-luna", name: "GPT 5.6 Luna (latest)" }),
			getAvailable: () => [{ provider: "opencode-go", id: "glm-5.3-flash", name: "GLM 5.3 Flash", type: "chat" }],
		};
		const call = async (args: string): Promise<string> => {
			const lines: string[] = [];
			await handler?.(args, {
				model: { provider: "openai", id: "gpt-5.6-luna" },
				modelRegistry: registry,
				ui: { notify: (message: string) => lines.push(message) },
			});
			return lines.join(" ");
		};

		await fs.writeFile(configFile, fixture);
		const drifted = await call("model-names --check");
		check(
			"model-names --check reports drift and writes nothing",
			drifted.includes("drifted") && (await fs.readFile(configFile, "utf8")) === fixture,
			drifted || "(no notice)",
		);

		const wrote = await call("model-names --write");
		const afterWrite = await fs.readFile(configFile, "utf8");
		check(
			"model-names --write rewrites only the alias table",
			afterWrite === expected && wrote.includes("Wrote 1 model names"),
			wrote || "(no notice)",
		);

		const again = await call("model-names --write");
		check(
			"a second --write is a no-op",
			again.includes("already current") && (await fs.readFile(configFile, "utf8")) === afterWrite,
			again || "(no notice)",
		);

		const current = await call("model-names --check");
		check("model-names --check is quiet once the table is current", current.includes("already current"), current || "(no notice)");

		const allWrite = await call("model-names --write --all");
		const allContent = await fs.readFile(configFile, "utf8");
		check(
			"model-names --all covers every available chat model",
			allContent.includes('"glm-5.3-flash" = "GLM 5.3 Flash"') && allContent.includes('"gpt-5.6-luna" = "Luna"'),
			allWrite || "(no notice)",
		);

		await fs.rm(configFile);
		const missing = await call("model-names --write");
		let created = true;
		try {
			await fs.access(configFile);
		} catch {
			created = false;
		}
		check(
			"model-names --write refuses to create a missing starship config",
			!created && missing.includes("nothing written"),
			missing || "(no notice)",
		);
	} finally {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	}
}

async function checkDoctor(agentDir: string, cwd: string, stubBin: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[] };
	};
	const entry = "./extensions/pibbi.ts";
	check(
		`the manifest loads ${entry}`,
		(manifest.pi?.extensions ?? []).includes(entry),
		(manifest.pi?.extensions ?? []).join(", "),
	);

	// The host loader's verdict on the very file the manifest names.
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "extensions/pibbi.ts",
	});

	interface CommandOptions {
		description?: string;
		getArgumentCompletions?: (prefix: string) => Array<{ value: string }> | null;
		handler?: (args: string, ctx: unknown) => Promise<void>;
	}
	interface Status {
		id: string;
		found: boolean;
		path: string | null;
	}
	const module_ = (await import(pathToFileURL(path.join(PKG_ROOT, entry)).href)) as {
		default?: (pi: unknown) => void;
	};
	// The probe itself stays in doctor.ts; the command surface just dispatches to it.
	const doctor = (await import(pathToFileURL(path.join(PKG_ROOT, "./extensions/doctor.ts")).href)) as {
		probeDependencies?: (env: { PATH?: string }, options?: { hasModule?: () => boolean }) => Status[];
	};
	let registered: { name: string; options: CommandOptions } | undefined;
	let executions = 0;
	module_.default?.({
		registerCommand: (name: string, options: CommandOptions) => {
			registered = { name, options };
		},
		exec: async () => {
			executions += 1;
			return { code: 0 };
		},
		sendMessage: () => undefined,
	});
	check("the command extension registers /pibbi", registered?.name === "pibbi", registered?.name ?? "not registered");
	const subcommands = registered?.options.getArgumentCompletions?.("")?.map((item) => item.value) ?? [];
	check(
		"/pibbi offers the doctor, onboard, profile and model-names subcommands",
		["doctor", "onboard", "profile", "model-names"].every((value) => subcommands.includes(value)),
		subcommands.join(", ") || "none",
	);
	check(
		"/pibbi no longer offers a role subcommand (roles moved to /role)",
		!subcommands.includes("role"),
		subcommands.join(", ") || "none",
	);

	const statuses = doctor.probeDependencies?.({ PATH: stubBin }, { hasModule: () => true }) ?? [];
	check("the probe reports all five deps", statuses.length === 5, `${statuses.length} reported`);
	const dlv = statuses.find((status) => status.id === "dlv");
	check(
		"a dep on the stubbed PATH is found with its path",
		dlv?.found === true && dlv.path === path.join(stubBin, "dlv"),
		dlv?.path ?? "not found",
	);
	const lldb = statuses.find((status) => status.id === "lldb-dap");
	check("a dep absent from the stubbed PATH is missing", lldb?.found === false && lldb.path === null, lldb?.path ?? "");
	check("probing runs no installer", executions === 0, `${executions} install(s)`);

	// The duplicate that has no directory: the npm pi-starship Pibbi now ships
	// itself. The command reads it from the settings it already has, never at load.
	let report = "";
	module_.default?.({
		registerCommand: (name: string, options: CommandOptions) => {
			registered = { name, options };
		},
		exec: async () => {
			executions += 1;
			return { code: 0 };
		},
		sendMessage: (message: { content?: string }) => {
			report = message.content ?? "";
		},
		getSettings: () => ({ packages: ["npm:@narumitw/pi-starship", "git:github.com/daveHylde/Pibbi"] }),
	});
	await registered?.options.handler?.("doctor", { hasUI: false, ui: { notify: () => {}, confirm: async () => false } });
	// The host's own extensions dir may add twins of its own (a local jev.ts or slim.ts); pick the package one.
	const twinLine = report.split("\n").find((line) => line.startsWith("Twin: npm:")) ?? "";
	check(
		"the doctor reports the duplicate npm install",
		/npm:@narumitw\/pi-starship/.test(twinLine) && /pi remove npm:@narumitw\/pi-starship/.test(twinLine),
		twinLine === "" ? report.slice(0, 120) : twinLine,
	);
	check("reporting the duplicate installs nothing", executions === 0, `${executions} install(s)`);
}

/**
 * The vendored footer: Pibbi's bar is what a machine with no pi-starship.toml
 * renders, the model card shows the registry's own name (P1), and every recorded
 * patch is on disk — a refresh that lost one fails here instead of on a
 * user's statusline. The render itself is read from the vendored module rather
 * than from a TUI: the footer only draws in TUI mode, and what a footer shows
 * is its config plus the model card's values.
 */
async function checkStarship(agentDir: string, cwd: string): Promise<void> {
	const manifest = JSON.parse(await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf8")) as {
		pi?: { extensions?: string[]; skills?: string[] };
	};
	const entry = "./vendor/pi-starship/dist/index.ts";
	check(
		"the manifest loads the vendored pi-starship entry",
		(manifest.pi?.extensions ?? []).filter((item) => item === entry).length === 1,
		(manifest.pi?.extensions ?? []).join(", "),
	);
	check(
		"the manifest keeps pi-starship's configuration skill out of the index",
		!(manifest.pi?.skills ?? []).includes("./vendor/pi-starship/skills"),
		(manifest.pi?.skills ?? []).join(", "),
	);

	// The host loader's verdict on the very file the manifest names.
	await runStartupCheck(resolvePi(), agentDir, cwd, {
		entry: path.join(PKG_ROOT, entry),
		label: "vendor/pi-starship/dist/index.ts",
	});

	const { commands, stderr } = await listCommands(agentDir, cwd);
	check("no extension load errors while listing /starship", !/failed to load extension/i.test(stderr), stderr.trim());
	const starship = commands.filter((command) => command.name === "starship");
	check("/starship is registered exactly once", starship.length === 1, `${starship.length} registration(s)`);
	check(
		"/starship loads from vendor/pi-starship/ inside the package",
		starship[0]?.sourceInfo?.path === path.join(PKG_ROOT, entry),
		starship[0]?.sourceInfo?.path ?? "not found",
	);
	const skills = commands.filter((command) => command.source === "skill").map((command) => command.name);
	const removed = ["kickoff", "pibbi-setup", "workflow-authoring", "configure-pi-starship"].filter((name) => skills.includes(`skill:${name}`));
	check("the removed skills stay out of the index", removed.length === 0, removed.join(", ") || "none");
	const btw = skills.filter((name) => name === "skill:btw").length;
	check("exactly one btw skill loads", btw === 1, `${btw} btw skill(s)`);

	// The patches, checked by the script that applies them: one source of truth.
	const patcher = (await import(pathToFileURL(path.join(PKG_ROOT, "scripts/patch-starship.mjs")).href)) as {
		checkPatches: (root?: string) => string[];
		PATCHES: Array<{ id: string; what: string }>;
	};
	let missing: string[] = [];
	let patchError = "";
	try {
		missing = patcher.checkPatches(path.join(PKG_ROOT, "vendor/pi-starship"));
	} catch (error) {
		patchError = error instanceof Error ? error.message : String(error);
	}
	check(
		`every patch is in the vendored tree (${patcher.PATCHES.map((patch) => patch.id).join(", ")})`,
		missing.length === 0 && patchError === "",
		patchError === "" ? missing.join(", ") : patchError,
	);

	// The built-in config is Pibbi's bar — the tree just checked is what a session
	// with no pi-starship.toml loads.
	const starshipModule = (await import(pathToFileURL(await starshipChunk("var BUILT_IN_CONFIG = {")).href)) as {
		loadStarshipConfig: (settingsPath: string) => { source: string; config: { format: string } };
		MODULE_DEFINITIONS: StarshipModuleDefinition[];
	};
	const loaded = starshipModule.loadStarshipConfig(path.join(agentDir, "pi-starship.toml"));
	check(
		"the default footer is Pibbi's bar, with no pi-starship.toml",
		loaded.source === "built-in" && loaded.config.format === STARSHIP_BAR,
		`${loaded.source}: ${loaded.config.format}`,
	);

	// P1: the model card reads the registry's name, then falls back to the id, and
	// an explicit alias still wins. The names are the smoke stub provider's own
	// models (`test/stub-provider.ts`): `stub-2` is registered as `Stub 2`.
	const model = starshipModule.MODULE_DEFINITIONS.find((definition) => definition.name === "model");
	const options = Object.fromEntries(Object.entries(model?.options ?? {}).map(([key, schema]) => [key, schema.default]));
	const modelName = (runtime: unknown, overrides: Record<string, unknown> = {}): string | undefined =>
		model?.values?.({ runtime, options: { ...options, ...overrides } })?.model;
	check(
		"the model card shows the registry name, not the id (P1)",
		modelName({ model: { provider: "pibbi-smoke", id: "stub-2", name: "Stub 2" } }) === "Stub 2",
		String(modelName({ model: { provider: "pibbi-smoke", id: "stub-2", name: "Stub 2" } })),
	);
	check(
		"an explicit model alias still wins over the registry name (P1)",
		modelName({ model: { provider: "pibbi-smoke", id: "stub-2", name: "Stub 2" } }, { model_aliases: { "stub-2": "Alias" } }) ===
			"Alias",
	);
	check(
		"a model with no registry name falls back to its id (P1)",
		modelName({ model: { provider: "pibbi-smoke", id: "stub-2" } }) === "stub-2",
	);
}

/** One footer module as the vendored catalog exports it: name, option schemas, values. */
interface StarshipModuleDefinition {
	name: string;
	options?: Record<string, { default?: unknown }>;
	values?: (context: { runtime: unknown; options: Record<string, unknown> }) => Record<string, string> | undefined;
}

/** Pibbi's bar, as the README documents it. */
const STARSHIP_BAR =
	"$provider$model$thinking$context$extension_status$fill$directory$git_branch";

/**
 * The one generated chunk holding a named declaration. Upstream's build hashes
 * chunk filenames, so the name changes on every release and only content is
 * stable.
 */
async function starshipChunk(marker: string): Promise<string> {
	const dir = path.join(PKG_ROOT, "vendor/pi-starship/dist/chunks");
	for (const name of await fs.readdir(dir)) {
		if (!name.endsWith(".ts")) continue;
		if ((await fs.readFile(path.join(dir, name), "utf8")).includes(marker)) return path.join(dir, name);
	}
	throw new Error(`no chunk in vendor/pi-starship/dist/chunks carries ${marker}`);
}

/** `pibbi.coreRules.disabled` drops the named sections (by tag or id) and leaves the rest intact. */
async function checkSectionToggle(capture: PromptCapture): Promise<void> {
	const dropped = ["pibbi_output_style", "pibbi_subagent_dispatch"];
	check(
		"disabled sections are absent",
		dropped.every((tag) => !(tag in capture.sections)),
		dropped.filter((tag) => tag in capture.sections).join(", ") || "both dropped",
	);
	const remaining = Object.keys(EXPECTED_SECTIONS).filter((tag) => !dropped.includes(tag));
	check(
		'the other rule sections survive a disabled section',
		remaining.every((tag) => tag in capture.sections),
		remaining.filter((tag) => !(tag in capture.sections)).join(", ") || "all present",
	);
}

/** A user AGENTS.md that already carries a rule suppresses that shipped section. */
async function checkUserOverlap(capture: PromptCapture, userRule: string): Promise<void> {
	const overlaps = /wait only on processes you started/i;
	check('overlapping rule section "pibbi_process_waits" is not injected', !("pibbi_process_waits" in capture.sections));
	check(
		"the user's own copy of the rule is the only occurrence",
		capture.prompt.match(overlaps)?.length === 1,
		`${capture.prompt.match(overlaps)?.length ?? 0} occurrence(s)`,
	);
	check("the user's AGENTS.md text is still in the prompt", capture.prompt.includes(userRule.trim().split("\n")[0]));
	const unaffected = Object.keys(EXPECTED_SECTIONS).filter((tag) => tag !== "pibbi_process_waits");
	check(
		"unrelated rule sections still ship",
		unaffected.every((tag) => tag in capture.sections),
		unaffected.filter((tag) => !(tag in capture.sections)).join(", ") || "all present",
	);
}

runSmoke().catch((e) => {
	console.error("smoke crashed:", e);
	process.exitCode = 1;
});
