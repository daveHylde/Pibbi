/**
 * Pibbi's command surface: `/pibbi doctor`, `/pibbi onboard`, `/pibbi profile`,
 * `/pibbi prune` and `/pibbi stats`. Roles have their own `/role` (`roles.ts`).
 *
 * One command, one registrar. Two extensions registering `pibbi` would surface as
 * `/pibbi:1` and `/pibbi:2` (Pi keeps duplicated command names with numeric
 * suffixes), so the subcommands live here and the engines stay in their own
 * files: `doctor.ts` probes and installs machine dependencies, `profiles.ts` applies and switches the
 * active profile, `onboard.ts` runs the first-run wizard, `prune.ts` plans and
 * applies session and memory clean-up, `usage-stats.ts` records and reports usage.
 *
 * The interfaces below mirror the host extension API this file uses so the file
 * typechecks without the host package installed.
 */

import { existsSync, promises as fs, readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
	INSTALL_TIMEOUT_MS,
	extensionLoadErrors,
	failedPiUnits,
	findPackageTwins,
	findSkillIssues,
	findTwins,
	piVersionNotes,
	runDoctor,
	saveStartupCheck,
	startupCheck,
	startupWarning,
} from "./doctor.ts";
import { disabledRuleGaps } from "./core-rules.ts";
import { installStaleness, looseResources, pinDrift, staleSessionWatch } from "./host-setup.ts";
import { jevDoctorNotes } from "./jev.ts";
import { baselineDriftNotes } from "./slim-lib/lib.ts";
import {
	modelDisplayName,
	nameOverrides,
	resolveAliases,
	rewriteAliasTable,
	starshipFilePath,
	type ModelRef,
} from "./model-names.ts";
import { runOnboard } from "./onboard.ts";
import { runProfileCommand } from "./profiles.ts";
import { runPrune } from "./prune.ts";
import { agentDirPath } from "./settings-file.ts";
import { runStats, statsFilePath } from "./usage-stats.ts";

interface CommandContext {
	hasUI?: boolean;
	model?: { provider?: string; id?: string };
	thinkingLevel?: string;
	sessionManager?: { getSessionFile(): string | undefined };
	modelRegistry?: {
		find(provider: string, modelId: string): unknown | undefined;
		getAvailable?(): unknown[];
	};
	scopedModels?: Array<{ model?: unknown }>;
	cwd?: string;
	getSystemPromptOptions?(): { skills?: Array<{ name?: string; baseDir?: string }> };
	ui: {
		confirm(title: string, message: string): Promise<boolean>;
		select?(title: string, items: string[]): Promise<string | undefined>;
		notify(message: string, level?: "info" | "warning" | "error"): void;
	};
}

interface PiLike {
	getSettings(): Record<string, unknown>;
	sendMessage(message: { customType: string; content: string; display: boolean }): void;
	on?(event: "session_start" | "turn_start", handler: (event: { reason?: string }, ctx: CommandContext) => void): void;
	setModel(model: unknown): Promise<boolean>;
	setThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"): void;
	getAllTools?(): Array<{ name: string }>;
	getCommands?(): Array<{ name: string; source: string }>;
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
}

const SUBCOMMANDS: Array<{ value: string; label: string }> = [
	{ value: "doctor", label: "doctor" },
	{ value: "onboard", label: "onboard" },
	{ value: "model-names", label: "model-names" },
	{ value: "profile", label: "profile" },
	{ value: "prune", label: "prune" },
	{ value: "stats", label: "stats" },
];

const USAGE =
	"Usage: /pibbi doctor — probe and install machine dependencies; /pibbi onboard [--check | --again] — first-run setup: pick the role, then a model profile, report what else to do; /pibbi profile [name] — show or switch the active model profile; /pibbi prune [--apply] — list, or delete, old sessions and memory debris; /pibbi stats [days] — usage over the last days (default 60), report only; /pibbi model-names [--write | --check] [--all] — show, or write to pi-starship, a model's derived display name";

const MODEL_NAMES_USAGE =
	"Usage: /pibbi model-names [--write | --check] [--all] — show the current model's display name; --write rewrites pi-starship's alias table for the current, default and scoped models, --check reports drift without writing, --all covers every available chat model";

/** The model fields a registry lookup returns that name derivation reads. */
function asModelRef(value: unknown): ModelRef | undefined {
	const model = value as { provider?: unknown; id?: unknown; name?: unknown; type?: unknown } | undefined;
	if (!model || typeof model.provider !== "string" || typeof model.id !== "string") return undefined;
	if (model.type !== undefined && model.type !== "chat") return undefined;
	return { provider: model.provider, id: model.id, name: typeof model.name === "string" ? model.name : undefined };
}

/**
 * The models to name: the current one, the settings' default, every model this
 * session has scoped in (`ctx.scopedModels` — pi resolves `enabledModels`
 * patterns and `--models` into it, so a glob or a `:high` suffix never reaches
 * this table as a row) and, with `--all`, every available chat model. A model
 * the registry cannot resolve is named from its id alone, so an entry never
 * drops out of the table.
 */
function modelsToName(ctx: CommandContext, settings: Record<string, unknown>, all: boolean): ModelRef[] {
	const wanted = new Map<string, ModelRef>();
	const add = (value: unknown) => {
		const model = asModelRef(value);
		if (model) wanted.set(`${model.provider}/${model.id}`, model);
	};
	if (ctx.model?.provider && ctx.model.id) add({ ...ctx.model });
	const { defaultProvider, defaultModel } = settings as { defaultProvider?: unknown; defaultModel?: unknown };
	if (typeof defaultProvider === "string" && typeof defaultModel === "string") {
		add(ctx.modelRegistry?.find(defaultProvider, defaultModel) ?? { provider: defaultProvider, id: defaultModel });
	}
	for (const scoped of ctx.scopedModels ?? []) add(scoped?.model);
	if (all) for (const model of ctx.modelRegistry?.getAvailable?.() ?? []) add(model);
	return [...wanted.values()];
}

/**
 * `/pibbi model-names`: the display name the current model would carry on a
 * statusline, derived by `model-names.ts` from the registry name or the id.
 * A statusline card cannot ask Pibbi for it yet (see the README), so the bare
 * command shows the derivation and which overrides are in effect, `--write`
 * hands pi-starship the alias table it reads instead, and `--check` reports
 * whether that table has drifted without touching the file.
 */
async function runModelNames(args: string, ctx: CommandContext, pi: PiLike): Promise<void> {
	const flags = new Set(args.split(/\s+/).filter(Boolean));
	const all = flags.delete("--all");
	const write = flags.delete("--write");
	const check = flags.delete("--check");
	if (flags.size > 0 || (write && check) || (all && !write && !check)) {
		ctx.ui.notify(MODEL_NAMES_USAGE, "info");
		return;
	}
	const settings = pi.getSettings();
	const overrides = nameOverrides(settings);
	if (!write && !check) {
		const model = ctx.model?.provider && ctx.model.id ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
		if (!model) {
			ctx.ui.notify("No model selected yet.", "warning");
			return;
		}
		const registryName = (ctx.modelRegistry?.find(model.provider, model.id) as { name?: string } | undefined)?.name;
		const lines = [`${model.provider}/${model.id} → ${modelDisplayName({ ...model, name: registryName }, overrides)}`];
		const applied = Object.keys(overrides).join(", ");
		if (applied) lines.push(`Overrides in effect: ${applied}`);
		pi.sendMessage({ customType: "pibbi-model-names", content: lines.join("\n"), display: true });
		return;
	}
	const models = modelsToName(ctx, settings, all);
	if (models.length === 0) {
		ctx.ui.notify("No models found to name.", "warning");
		return;
	}
	const aliases = resolveAliases(models, overrides);
	const file = starshipFilePath(process.env.PI_CODING_AGENT_DIR);
	let config: string;
	try {
		config = await fs.readFile(file, "utf8");
	} catch (error) {
		if ((error as { code?: string }).code !== "ENOENT") throw error;
		ctx.ui.notify(`No pi-starship config at ${file} — nothing written.` + " Install pi-starship there first.", "warning");
		return;
	}
	const next = rewriteAliasTable(config, aliases);
	if (next === config) {
		ctx.ui.notify(`Model names already current (${aliases.length}) in ${file}.`, "info");
		return;
	}
	if (check) {
		ctx.ui.notify(`Model names drifted: ${aliases.length} expected in ${file}. Run /pibbi model-names --write.`, "warning");
		return;
	}
	await fs.writeFile(file, next);
	ctx.ui.notify(`Wrote ${aliases.length} model names to ${file}.`, "info");
}

const PACKAGE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every directory Pi reads skills from, for the doctor's collision scan: the user and Agent
 * Skills roots, the project roots from `cwd` up to its repository root, `settings.skills`,
 * Pibbi's own manifest, and the directory holding each loaded skill (which covers other
 * packages; a package whose every skill lost a collision is not seen).
 */
function skillRoots(ctx: CommandContext, settings: Record<string, unknown>): string[] {
	const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
	const home = os.homedir();
	const expand = (entry: string, base: string) => path.resolve(base, entry.replace(/^~(?=$|\/)/, home));
	const roots = [path.join(agentDir, "skills"), path.join(home, ".agents", "skills")];
	for (let dir = path.resolve(ctx.cwd ?? process.cwd()); ; dir = path.dirname(dir)) {
		roots.push(path.join(dir, ".agents", "skills"));
		if (existsSync(path.join(dir, ".git")) || path.dirname(dir) === dir) break;
	}
	roots.push(path.join(path.resolve(ctx.cwd ?? process.cwd()), ".pi", "skills"));
	const listed = Array.isArray(settings.skills) ? settings.skills.filter((s): s is string => typeof s === "string") : [];
	roots.push(...listed.map((entry) => expand(entry, agentDir)));
	try {
		const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as { pi?: { skills?: string[] } };
		roots.push(...(manifest.pi?.skills ?? []).map((entry) => path.resolve(PACKAGE_ROOT, entry)));
	} catch {
		// No readable manifest: the loaded skills below still cover Pibbi's winners.
	}
	for (const skill of ctx.getSystemPromptOptions?.().skills ?? []) {
		if (typeof skill.baseDir === "string") roots.push(path.dirname(skill.baseDir));
	}
	return [...new Set(roots)];
}

/** The running pi's version, from the host package; undefined when it cannot say. */
async function hostPiVersion(): Promise<string | undefined> {
	try {
		const { VERSION } = (await import("@earendil-works/pi-coding-agent")) as { VERSION?: unknown };
		return typeof VERSION === "string" ? VERSION : undefined;
	} catch {
		return undefined;
	}
}

/** Where the startup check keeps the day's result. */
const startupCacheFile = (agentDir: string) => path.join(agentDir, "pibbi-startup-check.json");
/** Local date, `YYYY-MM-DD`. */
const today = () => new Date().toLocaleDateString("sv-SE");

/** Disabled core rules the agent dir's AGENTS.md (pi's global context file) does not state. */
function ruleGaps(agentDir: string, settings: Record<string, unknown>): string[] {
	let agentsMd = "";
	try {
		agentsMd = readFileSync(path.join(agentDir, "AGENTS.md"), "utf8");
	} catch {
		// No global AGENTS.md: a disabled rule is stated nowhere.
	}
	return disabledRuleGaps(settings, agentsMd);
}

export default function pibbiExtension(pi: PiLike): void {
	// A live session keeps the extensions it loaded: after `pi update` it says so once, on the next turn.
	let turnUi: CommandContext["ui"] | undefined;
	const checkStale = staleSessionWatch((note) => turnUi?.notify(note, "warning"), PACKAGE_ROOT);
	pi.on?.("turn_start", (_event, ctx) => {
		if (ctx.hasUI !== true) return;
		turnUi = ctx.ui;
		checkStale();
	});
	// The doctor's cheap startup check: interactive startups only, detached from the
	// session start so it never delays it, and cached for the day under the agent dir.
	pi.on?.("session_start", (event, ctx) => {
		if (event.reason !== "startup" || ctx.hasUI !== true) return;
		const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
		setTimeout(() => {
			startupCheck({
				cacheFile: startupCacheFile(agentDir),
				today: today(),
				failedUnits: failedPiUnits,
				extensionErrors: () => extensionLoadErrors(agentDir),
				skillIssues: () => findSkillIssues(skillRoots(ctx, pi.getSettings())),
				ruleGaps: () => ruleGaps(agentDir, pi.getSettings()),
				piVersion: hostPiVersion,
			})
				.then((warning) => {
					if (warning !== undefined) ctx.ui.notify(warning, "warning");
				})
				.catch(() => undefined);
		}, 0);
	});

	pi.registerCommand("pibbi", {
		description: "Set up Pibbi on a new machine, probe and install its machine dependencies, show or switch the active profile, prune old sessions and memory debris, report usage stats, and show or write a model's derived display name",
		getArgumentCompletions: (prefix) => {
			const items = SUBCOMMANDS.filter((item) => item.value.startsWith(prefix));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const [subcommand = "", ...rest] = args.trim().split(/\s+/);
			if (subcommand === "profile") {
				await runProfileCommand(rest.join(" "), ctx, pi);
				return;
			}
			if (subcommand === "onboard") {
				await runOnboard(rest.join(" "), ctx, pi);
				return;
			}
			if (subcommand === "prune") {
				const report = await runPrune({
					args: rest.join(" "),
					agentDir: agentDirPath(process.env.PI_CODING_AGENT_DIR),
					currentSession: ctx.sessionManager?.getSessionFile(),
					exec: (command, argv) => pi.exec(command, argv, { timeout: 10_000 }),
				});
				pi.sendMessage({ customType: "pibbi-prune", content: report, display: true });
				return;
			}
			if (subcommand === "stats") {
				const report = runStats({
					args: rest.join(" "),
					file: statsFilePath(process.env.PI_CODING_AGENT_DIR),
					inventory: {
						skills: (ctx.getSystemPromptOptions?.().skills ?? []).flatMap((s) => (typeof s.name === "string" ? [s.name] : [])),
						tools: (pi.getAllTools?.() ?? []).map((t) => t.name),
						commands: (pi.getCommands?.() ?? []).filter((c) => c.source !== "skill").map((c) => c.name),
					},
				});
				pi.sendMessage({ customType: "pibbi-stats", content: report, display: true });
				return;
			}
			if (subcommand === "model-names") {
				await runModelNames(rest.join(" "), ctx, pi);
				return;
			}
			if (subcommand !== "doctor") {
				ctx.ui.notify(USAGE, "info");
				return;
			}
			const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
			const [units, extensionErrors, piVersion] = await Promise.all([failedPiUnits(), extensionLoadErrors(agentDir), hostPiVersion()]);
			const skillIssues = findSkillIssues(skillRoots(ctx, pi.getSettings()));
			const rules = ruleGaps(agentDir, pi.getSettings());
			// The same findings refresh the startup check's day, so a fixed problem stops warning at the next start.
			await saveStartupCheck(
				startupCacheFile(agentDir),
				today(),
				startupWarning({ units, extensions: extensionErrors, skills: skillIssues, rules, version: piVersion }),
			);
			const { report } = await runDoctor({
				env: process.env,
				hasUI: ctx.hasUI === true,
				confirm: (title, message) => ctx.ui.confirm(title, message),
				exec: (command, argv) => pi.exec(command, argv, { timeout: INSTALL_TIMEOUT_MS }),
				onInstall: (step) => ctx.ui.notify(`Installing ${step.id} with ${step.manager}…`, "info"),
				// Both duplicates probe the machine the command is running on: an extension
				// installed beside Pibbi, and a package Pibbi already ships.
				twins: [
					...findTwins(path.join(agentDir, "extensions")),
					...findPackageTwins(pi.getSettings()),
				],
				checks: [
					...installStaleness(),
					...pinDrift().map((note) => `Pin drift: ${note}`),
					...looseResources().map((file) => `Loose local resource: ${file} — no installed package ships it.`),
					...jevDoctorNotes(),
					...baselineDriftNotes(path.join(agentDir, "slim-drift.json")),
					...skillIssues,
					...rules,
					...units.map((unit) => `Failed unit: ${unit} — see: systemctl --user status ${unit}`),
					...extensionErrors.map((error) => `Extension failed to load: ${error}`),
					...piVersionNotes(piVersion),
				],
			});
			pi.sendMessage({ customType: "pibbi-doctor", content: report, display: true });
		},
	});
}
