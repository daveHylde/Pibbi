/**
 * Pibbi doctor.
 *
 * `/pibbi doctor` probes the machine dependencies the bundled pi-lsp and pi-dap
 * profiles need and offers to install the missing ones. Two rules shape it:
 *
 *   - Nothing is installed without explicit consent. The command always prints
 *     found/missing with a path first, then names every command it would run and
 *     asks once. A declined answer, a mode without a UI (print/json) or a
 *     machine with no known package manager installs nothing — the commands are
 *     reported instead, so the user can run them by hand.
 *   - The probe is a pure function of the environment. It resolves each program
 *     against a PATH string (plus one Python import for debugpy, which has no
 *     executable of its own) and never writes, installs or spawns a package
 *     manager. The unit test drives that PATH seam with stubbed directories.
 *
 * Installs go through `pi.exec` with the package manager the probe found on
 * PATH, one dep at a time, and the probe runs again afterwards so the report
 * says what is now found. A dependency installed somewhere not on PATH stays
 * missing until Pi restarts — the report says so rather than claiming success.
 *
 * The interfaces below mirror the host extension API this file uses so the file
 * typechecks without the host package installed.
 */

import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import * as path from "node:path";

/** A package manager takes minutes on a cold cache; a genuine hang is still a bug. */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/** The environment the probe reads — `PATH` on POSIX, `Path` on Windows. */
export interface Environment {
	PATH?: string;
	Path?: string;
}

/** One way to install a dep, offered only when its package manager is on PATH. */
export interface InstallRecipe {
	/** What the user sees: `go`, `npm`, `apt-get`, … */
	manager: string;
	/** The executable that must exist for this recipe to be runnable. */
	requires: string;
	argv: string[];
	/** Needs root, so `sudo` is prepended when it is on PATH. */
	privileged?: boolean;
}

export interface Dependency {
	id: string;
	/** The profile this dep unblocks. */
	purpose: string;
	/** The program the bundled profile runs. */
	program: string;
	/** Module deps only: the module the program must be able to import. */
	module?: string;
	recipes: InstallRecipe[];
}

/** The deps the bundled LSP/DAP profiles run on a stock machine, in report order. */
export const DEPENDENCIES: Dependency[] = [
	{
		id: "dlv",
		purpose: "Go debugging (pi-dap)",
		program: "dlv",
		recipes: [
			{ manager: "go", requires: "go", argv: ["go", "install", "github.com/go-delve/delve/cmd/dlv@latest"] },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "delve"] },
		],
	},
	{
		id: "gopls",
		purpose: "Go language server (pi-lsp)",
		program: "gopls",
		recipes: [
			{ manager: "go", requires: "go", argv: ["go", "install", "golang.org/x/tools/gopls@latest"] },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "gopls"] },
		],
	},
	{
		id: "debugpy",
		purpose: "Python debugging (pi-dap)",
		program: "python3",
		module: "debugpy",
		recipes: [
			{ manager: "pip", requires: "python3", argv: ["python3", "-m", "pip", "install", "--user", "debugpy"] },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "debugpy"] },
		],
	},
	{
		id: "lldb-dap",
		purpose: "C/C++/Rust debugging (pi-dap)",
		program: "lldb-dap",
		recipes: [
			{ manager: "apt-get", requires: "apt-get", argv: ["apt-get", "install", "-y", "lldb"], privileged: true },
			{ manager: "dnf", requires: "dnf", argv: ["dnf", "install", "-y", "lldb"], privileged: true },
			{ manager: "pacman", requires: "pacman", argv: ["pacman", "-S", "--noconfirm", "lldb"], privileged: true },
			{ manager: "zypper", requires: "zypper", argv: ["zypper", "install", "-y", "lldb"], privileged: true },
			{ manager: "apk", requires: "apk", argv: ["apk", "add", "lldb"], privileged: true },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "llvm"] },
		],
	},
	{
		id: "bash-language-server",
		purpose: "Bash language server (pi-lsp)",
		program: "bash-language-server",
		recipes: [
			{ manager: "npm", requires: "npm", argv: ["npm", "install", "-g", "bash-language-server"] },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "bash-language-server"] },
			{ manager: "pacman", requires: "pacman", argv: ["pacman", "-S", "--noconfirm", "bash-language-server"] },
		],
	},
];

/** Seams the unit test replaces; production runs every default. */
export interface ProbeOptions {
	platform?: NodeJS.Platform;
	/** Executable check. Default: the file exists and is executable. */
	isExecutable?: (file: string) => boolean;
	/** Python module check. Default: run the interpreter once. */
	hasModule?: (interpreter: string, module: string) => boolean;
}

export interface DepStatus {
	id: string;
	/** The program the profile runs (for debugpy: the interpreter). */
	program: string;
	found: boolean;
	/** Absolute path of the resolved program, or null when it is not on PATH. */
	path: string | null;
	/** Module deps: the interpreter is on PATH but the module will not import. */
	moduleMissing: boolean;
}

function isExecutableFile(file: string, platform: NodeJS.Platform): boolean {
	try {
		if (!statSync(file).isFile()) return false;
		if (platform === "win32") return true;
		accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** PATH entries for a platform; empty segments (the cwd) are dropped. */
export function pathEntries(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
	return pathValue.split(platform === "win32" ? ";" : ":").filter((dir) => dir !== "");
}

/** Absolute path of `program` on this PATH, or null. */
export function resolveExecutable(
	program: string,
	env: Environment,
	options: ProbeOptions = {},
): string | null {
	const platform = options.platform ?? process.platform;
	const isExecutable = options.isExecutable ?? ((file: string) => isExecutableFile(file, platform));
	const suffixes = platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
	for (const dir of pathEntries(env.PATH ?? env.Path ?? "", platform)) {
		for (const suffix of suffixes) {
			const candidate = path.resolve(dir, program + suffix);
			if (isExecutable(candidate)) return candidate;
		}
	}
	return null;
}

/** Ask the interpreter whether it can import the module — the only way to see a Python dep. */
function importsModule(interpreter: string, module: string): boolean {
	try {
		execFileSync(interpreter, ["-c", `import ${module}`], { stdio: "ignore", timeout: 10_000 });
		return true;
	} catch {
		return false;
	}
}

/** Found/missing plus the resolved path for every shipped dependency. No side effects. */
export function probeDependencies(env: Environment, options: ProbeOptions = {}): DepStatus[] {
	const hasModule = options.hasModule ?? importsModule;
	return DEPENDENCIES.map((dep) => {
		const resolved = resolveExecutable(dep.program, env, options);
		const moduleMissing = resolved !== null && dep.module !== undefined && !hasModule(resolved, dep.module);
		return {
			id: dep.id,
			program: dep.program,
			found: resolved !== null && !moduleMissing,
			path: resolved,
			moduleMissing,
		};
	});
}

export interface InstallStep {
	id: string;
	manager: string;
	argv: string[];
}

export interface InstallPlan {
	steps: InstallStep[];
	/** Deps no package manager on PATH can install: the user runs these by hand. */
	manual: DepStatus[];
}

/**
 * Turn the missing deps into the commands to run, preferring the first recipe
 * whose package manager is on PATH. Pure: it resolves, it does not run.
 */
export function planInstalls(missing: DepStatus[], env: Environment, options: ProbeOptions = {}): InstallPlan {
	const steps: InstallStep[] = [];
	const manual: DepStatus[] = [];
	for (const dep of DEPENDENCIES) {
		const status = missing.find((candidate) => candidate.id === dep.id);
		if (status === undefined) continue;
		const recipe = dep.recipes.find((candidate) => resolveExecutable(candidate.requires, env, options) !== null);
		if (recipe === undefined) {
			manual.push(status);
			continue;
		}
		const argv = [...recipe.argv];
		if (recipe.privileged === true && resolveExecutable("sudo", env, options) !== null) argv.unshift("sudo");
		steps.push({ id: dep.id, manager: recipe.manager, argv });
	}
	return { steps, manual };
}

export interface DoctorIO {
	/** The environment to probe. */
	env: Environment;
	/** Whether a user can be asked. Without one, nothing is ever installed. */
	hasUI: boolean;
	confirm(title: string, message: string): Promise<boolean>;
	exec(command: string, args: string[]): Promise<{ code: number; stdout?: string; stderr?: string }>;
	/** Unit-test seams; production passes nothing. */
	probe?: ProbeOptions;
	/** Progress line before each install, so a slow package manager is visible. */
	onInstall?: (step: InstallStep) => void;
}

export interface DoctorOutcome {
	report: string;
	/** Deps whose install command exited 0, as `id (manager)`. */
	installed: string[];
}

const LABEL_WIDTH = 21;
const STATUS_WIDTH = 9;

function detail(status: DepStatus): string {
	if (status.path === null) return "not on PATH";
	return status.moduleMissing ? `${status.path} (module not importable)` : status.path;
}

function render(statuses: DepStatus[], notes: string[]): string {
	const found = statuses.filter((status) => status.found).length;
	const lines = [`Pibbi doctor — ${found} of ${statuses.length} machine dependencies found`, ""];
	for (const status of statuses) {
		const state = status.found ? "found" : "missing";
		lines.push(`  ${status.id.padEnd(LABEL_WIDTH)}${state.padEnd(STATUS_WIDTH)}${detail(status)}`);
	}
	if (notes.length > 0) lines.push("", ...notes);
	return lines.join("\n");
}

/**
 * Probe, report, and — only when a UI can ask and the user says yes — install
 * the missing deps through the detected package manager, then probe again.
 */
export async function runDoctor(io: DoctorIO): Promise<DoctorOutcome> {
	const options = io.probe ?? {};
	const before = probeDependencies(io.env, options);
	const missing = before.filter((status) => !status.found);
	if (missing.length === 0) return { report: render(before, []), installed: [] };

	const plan = planInstalls(missing, io.env, options);
	const commands = plan.steps.map((step) => `${step.id}: ${step.argv.join(" ")}`);
	const declined: string[] = [];
	const manualNote =
		plan.manual.length === 0
			? undefined
			: `No package manager on PATH can install ${plan.manual.map((status) => status.id).join(", ")} — install it by hand.`;
	if (plan.steps.length === 0) {
		return { report: render(before, manualNote === undefined ? [] : [manualNote]), installed: [] };
	}
	if (!io.hasUI) {
		// Print/json mode: nothing may be installed, so report the commands instead.
		declined.push("No UI to ask for consent, so nothing was installed. Run:", ...commands.map((command) => `  ${command}`));
		declined.push("then rerun /pibbi doctor.");
		if (manualNote !== undefined) declined.push(manualNote);
		return { report: render(before, declined), installed: [] };
	}
	if (manualNote !== undefined) declined.push(manualNote);

	const ok = await io.confirm(
		"Install missing dependencies?",
		[
			`Missing: ${missing.map((status) => status.id).join(", ")}`,
			"",
			"These commands will run:",
			...plan.steps.map((step) => `  ${step.argv.join(" ")}`),
		].join("\n"),
	);
	if (!ok) {
		declined.push("Nothing installed. When you want them, run:");
		declined.push(...commands.map((command) => `  ${command}`));
		return { report: render(before, declined), installed: [] };
	}

	const installed: string[] = [];
	for (const step of plan.steps) {
		io.onInstall?.(step);
		const result = await io.exec(step.argv[0], step.argv.slice(1));
		if (result.code === 0) {
			installed.push(`${step.id} (${step.manager})`);
			continue;
		}
		const stderr = (result.stderr ?? "").trim().split("\n").slice(-1)[0] ?? "";
		declined.push(
			`${step.id} install failed (${step.manager}, exit ${result.code})${stderr === "" ? "" : `: ${stderr}`} — run: ${step.argv.join(" ")}`,
		);
	}

	const after = probeDependencies(io.env, options);
	const still = after.filter((status) => !status.found);
	const notes = [...declined];
	if (still.length > 0) {
		notes.push(
			`Still missing after installing: ${still.map((status) => status.id).join(", ")}. A dependency installed outside PATH shows up after Pi restarts.`,
		);
	}
	const lines = [render(after, notes)];
	if (installed.length > 0) lines.push("", `Installed: ${installed.join(", ")}.`);
	return { report: lines.join("\n"), installed };
}

interface CommandContext {
	hasUI?: boolean;
	ui: {
		confirm(title: string, message: string): Promise<boolean>;
		notify(message: string, level?: "info" | "warning" | "error"): void;
	};
}

interface PiLike {
	registerCommand(
		name: string,
		options: {
			description: string;
			getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
			handler: (args: string, ctx: CommandContext) => Promise<void>;
		},
	): void;
	exec(
		command: string,
		args: string[],
		options?: { timeout?: number },
	): Promise<{ code: number; stdout?: string; stderr?: string }>;
	sendMessage(message: { customType: string; content: string; display: boolean }): void;
}

const SUBCOMMANDS: Array<{ value: string; label: string }> = [{ value: "doctor", label: "doctor" }];

export default function doctorExtension(pi: PiLike): void {
	pi.registerCommand("pibbi", {
		description: "Probe and install Pibbi's machine dependencies (/pibbi doctor)",
		getArgumentCompletions: (prefix) => {
			const items = SUBCOMMANDS.filter((item) => item.value.startsWith(prefix));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const [subcommand = ""] = args.trim().split(/\s+/);
			if (subcommand !== "doctor") {
				ctx.ui.notify("Usage: /pibbi doctor — probe and install machine dependencies", "info");
				return;
			}
			const { report } = await runDoctor({
				env: process.env,
				hasUI: ctx.hasUI === true,
				confirm: (title, message) => ctx.ui.confirm(title, message),
				exec: (command, argv) => pi.exec(command, argv, { timeout: INSTALL_TIMEOUT_MS }),
				onInstall: (step) => ctx.ui.notify(`Installing ${step.id} with ${step.manager}…`, "info"),
			});
			pi.sendMessage({ customType: "pibbi-doctor", content: report, display: true });
		},
	});
}
