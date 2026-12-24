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
 * This file is the doctor's engine, not an extension: the `/pibbi` command that
 * drives it (and `/pibbi profile`) lives in `pibbi.ts`, so the subcommands share
 * one command surface.
 *
 * The report also names twins: a second copy, beside Pibbi, of something a
 * Pibbi extension already owns — `tool-rows/` today, and pi-starship whether it
 * sits in `extensions/` or in `settings.packages` as the npm package. Pi treats
 * a second registration of the same tool as an error for the second extension,
 * suffixes duplicate command names, and keeps whichever footer was set last, so
 * one of the two has to go — the check is what keeps the duplicate from
 * happening unnoticed.
 */

import { execFile, execFileSync } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	statSync,
} from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { execGroup } from "./group-exec.ts";

/** A package manager takes minutes on a cold cache; a genuine hang is still a bug. */
export const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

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
	{
		id: "agent-browser",
		purpose: "wizard sign-in and hidden browser",
		program: "agent-browser",
		recipes: [
			{ manager: "npm", requires: "npm", argv: ["npm", "install", "-g", "agent-browser"] },
			{ manager: "brew", requires: "brew", argv: ["brew", "install", "agent-browser"] },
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

/** A copy of what a Pibbi extension already owns: an installed extension, or a package that ships one. */
export interface Twin {
	/** Where the stray copy sits: an extension path, or the settings entry that installed it. */
	path: string;
	/** What both register. */
	owns: string;
	/** What it costs and what to do about it. Per case, because a directory is deleted and a package is removed. */
	note: string;
}

/** What a Pibbi extension registers, keyed by the name the twin is installed under. */
export const TWINS: Record<string, { owns: string; hazard: string }> = {
	"tool-rows": {
		owns: "the built-in tools (read, write, edit, bash, grep, find, ls)",
		hazard: "Pi keeps one registration per tool and fails the second extension",
	},
	slim: {
		owns: "the enable_tools tool and the /slim-sync command",
		hazard: "Pi keeps one registration per tool and fails the second extension, and two copies trim each request twice",
	},
	"pi-starship": {
		owns: "Pi's footer and the /starship command",
		hazard:
			"Pi keeps whichever footer was set last and renames the second /starship to /starship:1, so the bar is unpredictable",
	},
	"rpiv-ask-user-question": {
		owns: "the ask_user_question tool and its card",
		hazard:
			"Pi keeps the first extension's tool, so the npm package's card wins over Pibbi's vendored one and the icon-column band never shows",
	},
	jev: {
		owns: "the jev tool",
		hazard: "Pi keeps one registration per tool and fails the second extension",
	},
	"pi-opencode-go-rotation": {
		owns: "OpenCode Go key rotation and the /opencode command",
		hazard:
			"both copies rotate the key on the same 429 and Pi renames the second /opencode to /opencode:1, so keys skip and the command is unpredictable",
	},
	...bundled({
		"pi-subagents": "the Agent tool, the subagent fleet and /agents",
		"rpiv-todo": "the todo tool",
		"pi-vcc": "compaction and the vcc_recall tool",
		"pi-hermes-memory": "the memory tools",
		"pi-mcp-adapter": "the mcp tool",
		"pi-btw": "the /btw command",
		"pi-chrome": "the chrome_* tools",
		"pi-web-access": "the web_search and web_enable tools",
	}),
};

/** A package Pibbi bundles as a dependency: installed beside it, every registration loads twice. */
function bundled(owns: Record<string, string>): Record<string, { owns: string; hazard: string }> {
	const hazard = "Pibbi bundles this package, so it loads twice and Pi fails each second registration of its tools and commands";
	return Object.fromEntries(Object.entries(owns).map(([name, what]) => [name, { owns: what, hazard }]));
}

/** The npm install name of a package source, or null for a non-npm source. */
export function packageInstallName(source: string): string | null {
	const match = /^npm:((?:@[^/@]+\/)?[^@/]+)(?:@.+)?$/.exec(source);
	return match === null ? null : (match[1].split("/").pop() ?? null);
}

/** The directory name of a local path source (absolute, `~/` or relative, bare `vendor/x` too), or null for a remote one. */
function localPackageName(source: string): string | null {
	if (/^[a-z][a-z0-9+.-]*:|^git@/i.test(source)) return null;
	return path.basename(source.replace(/\/+$/, "")) || null;
}

/**
 * Find the extensions in `extensionsDir` whose install name is one Pibbi owns —
 * `tool-rows/`, `tool-rows.ts` and its `.js` build all count. A name check, not
 * a code scan: the duplicate is what Pi fails, so the name is the hazard. An
 * entry that is not an extension Pi would load (a directory left behind with
 * only helper files in it) is not a twin, and neither is one installed under a
 * different name — Pi reports that collision itself; this report names the
 * common one before it happens. An unreadable directory simply has no twins.
 */
export function findTwins(
	extensionsDir: string,
	options: { list?: (dir: string) => string[]; isExtension?: (file: string) => boolean } = {},
): Twin[] {
	const list = options.list ?? ((dir: string) => readdirSync(dir));
	const isExtension = options.isExtension ?? isExtensionEntry;
	let entries: string[];
	try {
		entries = list(extensionsDir);
	} catch {
		return [];
	}
	return entries
		.map((entry) => ({ entry, file: path.join(extensionsDir, entry), stem: entry.replace(/\.(?:ts|js|mjs)$/, "") }))
		.filter(({ stem, file }) => Object.hasOwn(TWINS, stem) && isExtension(file))
		.map(({ file, stem }) => ({
			path: file,
			owns: TWINS[stem].owns,
			note: `${TWINS[stem].hazard} — delete the stray copy; Pibbi ships it.`,
		}));
}

/**
 * The installed packages that also ship an extension Pibbi owns. The npm
 * pi-starship is the case this exists for: it and Pibbi's vendored copy both set
 * the footer at session start and both register `/starship`. Read from the
 * settings the command already has in hand, never at load. A local path package
 * counts by its directory name (the patched rotation fork lived in one before
 * Pibbi vendored it). Any other source, or an entry that switches its own
 * extensions off, is not reported.
 */
export function findPackageTwins(settings: Record<string, unknown> | undefined): Twin[] {
	const settingsPackages = settings?.packages;
	if (!Array.isArray(settingsPackages)) return [];
	const twins: Twin[] = [];
	for (const entry of settingsPackages) {
		const source = typeof entry === "string" ? entry : isSettingsRecord(entry) ? entry.source : undefined;
		if (typeof source !== "string") continue;
		if (isSettingsRecord(entry) && Array.isArray(entry.extensions) && entry.extensions.length === 0) continue;
		const name = packageInstallName(source) ?? localPackageName(source);
		if (name === null || !Object.hasOwn(TWINS, name)) continue;
		const { owns, hazard } = TWINS[name];
		twins.push({
			path: source,
			owns,
			note: `${hazard} — remove it with: pi remove ${source}; Pibbi ships the same piece.`,
		});
	}
	return twins;
}

/**
 * Skill-name collisions across `roots` and dangling symlinks inside them, as
 * report lines. Walks each root the way Pi discovers skills: a directory with a
 * `SKILL.md` is a skill (named by its frontmatter `name`, else the directory)
 * and is not descended; dot directories and `node_modules` are skipped;
 * symlinks are followed. Roots may overlap or link to each other: one skill
 * reached twice (same real path) is not a collision. Pi loads one skill of a
 * name and drops the rest, so the report lists every copy in root order. A
 * missing or unreadable root contributes nothing.
 */
export function findSkillIssues(roots: string[]): string[] {
	const byName = new Map<string, Map<string, string>>();
	const broken: string[] = [];
	const walk = (dir: string, seen: Set<string>) => {
		let real: string;
		let entries: string[];
		try {
			real = realpathSync(dir);
			entries = readdirSync(dir);
		} catch {
			return;
		}
		if (seen.has(real)) return;
		seen.add(real);
		if (entries.includes("SKILL.md")) {
			const name = skillName(path.join(dir, "SKILL.md")) ?? path.basename(dir);
			const copies = byName.get(name) ?? new Map<string, string>();
			if (!copies.has(real)) copies.set(real, dir);
			byName.set(name, copies);
			return;
		}
		for (const entry of entries.sort()) {
			if (entry.startsWith(".") || entry === "node_modules") continue;
			const full = path.join(dir, entry);
			try {
				if (lstatSync(full).isSymbolicLink() && !existsSync(full)) {
					broken.push(`Broken skill link: ${full} -> ${readlinkSync(full)} — remove it or restore its target.`);
					continue;
				}
				if (statSync(full).isDirectory()) walk(full, seen);
			} catch {
				// Vanished or unreadable mid-walk: nothing to report about it.
			}
		}
	};
	for (const root of roots) walk(root, new Set());
	const collisions = [...byName]
		.filter(([, copies]) => copies.size > 1)
		.map(([name, copies]) => `Skill collision: "${name}" in ${[...copies.values()].join(", ")} — Pi loads only one; remove the others.`);
	return [...collisions, ...new Set(broken)];
}

/** The frontmatter `name` of a SKILL.md, or undefined when it has none or cannot be read. */
function skillName(file: string): string | undefined {
	try {
		const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
		return /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(front)?.[1];
	} catch {
		return undefined;
	}
}

function isSettingsRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `file` is an extension Pi loads: a script, or a directory with an entry point. */
function isExtensionEntry(file: string): boolean {
	try {
		if (!statSync(file).isDirectory()) return /\.(?:ts|js|mjs)$/.test(file);
		return ["index.ts", "index.js", "index.mjs"].some((name) => existsSync(path.join(file, name)));
	} catch {
		return false;
	}
}

/** What a twin costs the session, and what to do about it. */
function twinNote(twin: Twin): string {
	return `Twin: ${twin.path} also registers ${twin.owns}. ${twin.note}`;
}

/** The pi versions Pibbi is tested against (`^min`: same major, at least min); raise it when a release verifies a new pi. */
export const TESTED_PI_MIN = "1.7.0";
export const TESTED_PI_RANGE = `^${TESTED_PI_MIN}`;

function versionParts(version: string): number[] | undefined {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	return match === null ? undefined : match.slice(1, 4).map(Number);
}

/** The doctor notes for a pi outside the tested range; nothing when the version is unknown. */
export function piVersionNotes(version: string | undefined): string[] {
	const parts = version === undefined ? undefined : versionParts(version);
	const min = versionParts(TESTED_PI_MIN) ?? [];
	if (parts === undefined) return [];
	const first = parts.findIndex((part, i) => part !== min[i]);
	if (parts[0] === min[0] && (first === -1 || parts[first] > min[first])) return [];
	return [`Pi version: pi ${version} is outside Pibbi's tested range ${TESTED_PI_RANGE} — expect breakage until Pibbi catches up.`];
}

/** Failed user systemd units named `pi-*`; none where systemctl is missing or fails. */
export async function failedPiUnits(): Promise<string[]> {
	try {
		const stdout = await new Promise<string>((resolve, reject) =>
			execFile(
				"systemctl",
				["--user", "list-units", "--failed", "--plain", "--no-legend", "--no-pager", "pi-*"],
				{ timeout: 5_000 },
				(error, out) => (error ? reject(error) : resolve(out)),
			),
		);
		return stdout.split("\n").map((line) => line.trim().split(/\s+/)[0]).filter((unit) => unit.startsWith("pi-"));
	} catch {
		return [];
	}
}

/** A pi that takes longer to list its extensions is hung; the check then reports nothing. */
const EXTENSION_CHECK_TIMEOUT_MS = 30_000;

/** The pi to ask: this process when it is the pi binary, else `pi` on PATH. */
function piExecutable(): string {
	return path.basename(process.execPath) === "pi" ? process.execPath : "pi";
}

/**
 * The global extensions (agent dir `extensions/`, `settings.extensions` and
 * packages) that fail to load, as `path: error`. pi exposes no load errors to
 * extensions, so a separate pi process (`--list-models`, offline, no session)
 * loads them the way a start does and its error lines are the verdict. The
 * extensions' code runs in that child, never beside the live runtime, and its
 * whole process group dies at the timeout. It runs from the agent dir, so no
 * project's extensions load. No pi, a timeout or a crash reports nothing.
 */
export async function extensionLoadErrors(agentDir: string): Promise<string[]> {
	const r = await execGroup(piExecutable(), ["--offline", "--no-session", "--list-models", "pibbi-doctor-no-such-model"], {
		cwd: agentDir,
		timeout: EXTENSION_CHECK_TIMEOUT_MS,
		env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
	});
	if (r.killed) return [];
	return [...r.stderr.matchAll(/^Error: Failed to load extension "(.+)": (?:Failed to load extension: )?(.*)$/gm)].map(
		(m) => `${m[1]}: ${m[2].trim()}`,
	);
}

/** Seams of the startup check; production probes the machine, tests stub each one. */
export interface StartupCheckIO {
	/** Where the day's result is kept (under the agent dir). */
	cacheFile: string;
	/** Local date, `YYYY-MM-DD`: the cache holds for one day. */
	today: string;
	/** Failed user systemd units named `pi-*`. */
	failedUnits(): Promise<string[]>;
	/** Extensions that fail to load, as paths. */
	extensionErrors(): Promise<string[]>;
	/** The skill scan `/pibbi doctor` reports: collisions and broken links. */
	skillIssues(): string[];
	/** Disabled core rules the global AGENTS.md does not state. */
	ruleGaps(): string[];
	piVersion(): Promise<string | undefined>;
}

function count(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** What the startup check probes; `/pibbi doctor` gathers the same. */
export interface StartupFindings {
	units: string[];
	extensions: string[];
	skills: string[];
	rules: string[];
	version: string | undefined;
}

/** The one warning line for `findings`, or undefined when all is well. */
export function startupWarning(findings: StartupFindings): string | undefined {
	const { units, extensions, skills, rules, version } = findings;
	const problems = [
		...(units.length > 0 ? [`${count(units.length, "failed pi-* unit", "failed pi-* units")} (${units.join(", ")})`] : []),
		...(extensions.length > 0 ? [count(extensions.length, "extension failed to load", "extensions failed to load")] : []),
		...(skills.length > 0 ? [count(skills.length, "skill issue", "skill issues")] : []),
		...(rules.length > 0 ? [`${count(rules.length, "disabled core rule", "disabled core rules")} missing from AGENTS.md`] : []),
		...(piVersionNotes(version).length > 0 ? [`pi ${version} is outside Pibbi's tested range ${TESTED_PI_RANGE}`] : []),
	];
	return problems.length === 0 ? undefined : `Pibbi doctor: ${problems.join("; ")} — run /pibbi doctor.`;
}

/** Keep `warning` as the day's startup result; `/pibbi doctor` calls it too, so a fixed problem stops warning. */
export async function saveStartupCheck(cacheFile: string, today: string, warning: string | undefined): Promise<void> {
	try {
		await mkdir(path.dirname(cacheFile), { recursive: true });
		await writeFile(cacheFile, `${JSON.stringify({ date: today, warning: warning ?? null })}\n`);
	} catch {
		// Read-only agent dir: tomorrow's start probes again, nothing else changes.
	}
}

/**
 * The cheap check pi startup runs: one warning line naming what `/pibbi doctor`
 * would report about failed `pi-*` units, extensions that fail to load, skill
 * issues, disabled core rules the global AGENTS.md lacks and the pi version, or undefined when all is well. A result is cached
 * per day, so a second start the same day probes nothing. A cache that cannot
 * be read or written just means probing again.
 */
export async function startupCheck(io: StartupCheckIO): Promise<string | undefined> {
	try {
		const cached = JSON.parse(await readFile(io.cacheFile, "utf8")) as { date?: unknown; warning?: unknown };
		if (cached.date === io.today) return typeof cached.warning === "string" ? cached.warning : undefined;
	} catch {
		// No cache yet, or unreadable: probe.
	}
	const [units, extensions, version] = await Promise.all([io.failedUnits(), io.extensionErrors(), io.piVersion()]);
	const warning = startupWarning({ units, extensions, skills: io.skillIssues(), rules: io.ruleGaps(), version });
	await saveStartupCheck(io.cacheFile, io.today, warning);
	return warning;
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
	/** Extensions found beside Pibbi that register what Pibbi already owns. */
	twins?: Twin[];
	/** Package/config/settings findings prepared by the caller (version drift, loose local resources). */
	checks?: string[];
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
	// Twins are reported with the deps: both are "this machine already has a copy" findings.
	const withTwins = (notes: string[] = []): string[] => [...notes, ...(io.checks ?? []), ...(io.twins ?? []).map(twinNote)];
	const before = probeDependencies(io.env, options);
	const missing = before.filter((status) => !status.found);
	if (missing.length === 0) return { report: render(before, withTwins()), installed: [] };

	const plan = planInstalls(missing, io.env, options);
	const commands = plan.steps.map((step) => `${step.id}: ${step.argv.join(" ")}`);
	const declined: string[] = [];
	const manualNote =
		plan.manual.length === 0
			? undefined
			: `No package manager on PATH can install ${plan.manual.map((status) => status.id).join(", ")} — install it by hand.`;
	if (plan.steps.length === 0) {
		return { report: render(before, withTwins(manualNote === undefined ? [] : [manualNote])), installed: [] };
	}
	if (!io.hasUI) {
		// Print/json mode: nothing may be installed, so report the commands instead.
		declined.push("No UI to ask for consent, so nothing was installed. Run:", ...commands.map((command) => `  ${command}`));
		declined.push("then rerun /pibbi doctor.");
		if (manualNote !== undefined) declined.push(manualNote);
		return { report: render(before, withTwins(declined)), installed: [] };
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
		return { report: render(before, withTwins(declined)), installed: [] };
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
	const lines = [render(after, withTwins(notes))];
	if (installed.length > 0) lines.push("", `Installed: ${installed.join(", ")}.`);
	return { report: lines.join("\n"), installed };
}
