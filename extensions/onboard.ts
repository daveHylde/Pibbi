/**
 * `/pibbi onboard`: the consent-gated first-run wizard.
 *
 * The first question is the role: who this machine is for, since it decides
 * what Pibbi loads. The model profile follows. It configures the machine, never
 * the repo. `detect` reads what is already
 * there (the persisted profile, the key names in pi's `auth.json`, which known
 * key variables are set) and never a
 * secret's value; `buildPlan` turns that into what to offer, pure, so every
 * step is unit-tested without a host. The command asks one question per
 * offered step, names the write in it, and ends with a report of what was set,
 * what was skipped and what to run by hand. `--check` and a run without a UI
 * print the plan and write nothing; a step declined with "never ask again" is
 * kept under `pibbi.onboard.declined` until `--again`.
 *
 * The role step writes the sticky role (`role-state.json`, as `/role <name>`
 * does) and the model step writes only through `/pibbi profile`. The statusline
 * ships with Pibbi (vendored pi-starship), so that step reports duplicates; deps
 * are `/pibbi doctor`'s, so that step points there.
 */

import { readFileSync } from "node:fs";
import * as path from "node:path";

import { findPackageTwins, type Twin } from "./doctor.ts";
import { profileDefinitions, resolveProfile } from "./profile-config.ts";
import { runProfileCommand, type ApplyContext, type ProfileCommandApi } from "./profiles.ts";
import { DEFAULT_ROLE, defaultRole, loadRoles, readStickyRole, statePath, switchRole, writeStickyRole, type Role } from "./role-config.ts";
import { agentDirPath, isRecord, pibbiSettings, settingsFilePath, writeSettings } from "./settings-file.ts";

type Env = Record<string, string | undefined>;

/** The key variables a shipped profile's provider reads, by provider. */
const PROVIDER_ENV: Record<string, string> = {
	openai: "OPENAI_API_KEY",
};

const MODEL_STEP = "model";
const ROLE_STEP = "role";

export interface Detection {
	/**
	 * The role chosen for this person (`role-state.json`, or a `pibbi.role` the
	 * roles extension has not migrated yet), if any. The default is not a set role.
	 */
	role?: string;
	/** The profile persisted in settings, if any. A session-only switch does not count. */
	profile?: string;
	/** Steps the user declined with "never ask again". */
	declined: string[];
	/** Provider names pi holds credentials for in `auth.json` — names only. */
	authProviders: string[];
	/** Pi's model store lists models for `vibe`: pi-vibe-acp is installed and has reached Vibe. It has no static list. */
	vibeModels: boolean;
	/** Known key variables that are set — names only. */
	envKeys: string[];
	/** Installed packages that duplicate an extension Pibbi ships. */
	twins: Twin[];
}

export interface ProfileOption {
	name: string;
	ready: boolean;
	/** What was detected for it, one clause. */
	why: string;
	/** What to run by hand before it works, when it is not ready. */
	todo?: string;
}

export interface RoleOption {
	name: string;
	description: string;
	/** Whether picking nothing leaves this role active. */
	default: boolean;
}

export interface Plan {
	role: {
		status: "set" | "declined" | "offer";
		/** The role actually in effect, whatever the status. */
		role: string;
		options: RoleOption[];
		/** Said in the report when the persisted name does not name a role. */
		note?: string;
	};
	model: {
		status: "set" | "declined" | "offer";
		profile?: string;
		options: ProfileOption[];
		recommended?: string;
	};
	statusline: string[];
	deps: string;
	/** One line: the compaction-reserve state and what to do about it. */
	compaction: string;
}

/** A JSON file's top-level object, or undefined when it is missing or not an object. */
function readJsonObject(file: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** Provider names only: the credential values are never kept. */
function readAuthProviders(agentDir: string): string[] {
	return Object.keys(readJsonObject(path.join(agentDir, "auth.json")) ?? {});
}

/** Vibe signs in outside Pi, so `auth.json` never names it; the models its bridge discovered do. */
function hasVibeModels(agentDir: string): boolean {
	const vibe = readJsonObject(path.join(agentDir, "models-store.json"))?.vibe;
	return isRecord(vibe) && Array.isArray(vibe.models) && vibe.models.length > 0;
}

/** What the machine already has. Reads local files only; no network, no secret values. */
export function detect(input: {
	env: Env;
	agentDir?: string;
	settings: Record<string, unknown> | undefined;
}): Detection {
	const onboard = pibbiSettings(input.settings).onboard;
	const declined = isRecord(onboard) && Array.isArray(onboard.declined)
		? onboard.declined.filter((step): step is string => typeof step === "string")
		: [];
	const rawRole = pibbiSettings(input.settings).role;
	const legacy = typeof rawRole === "string" && rawRole.trim() !== "" ? rawRole.trim() : undefined;
	return {
		role: readStickyRole(input.agentDir) ?? legacy,
		profile: resolveProfile(input.settings).name || undefined,
		declined,
		authProviders: readAuthProviders(agentDirPath(input.agentDir)),
		vibeModels: hasVibeModels(agentDirPath(input.agentDir)),
		envKeys: Object.values(PROVIDER_ENV).filter((key) => (input.env[key] ?? "").trim() !== ""),
		twins: findPackageTwins(input.settings),
	};
}

function profileOption(name: string, provider: string | undefined, found: Detection): ProfileOption {
	if (provider === "vibe") {
		if (found.vibeModels) return { name, ready: true, why: "pi lists Vibe's models" };
		return {
			name,
			ready: false,
			why: "pi lists no Vibe models",
			todo: "install pi-vibe-acp, sign in with `vibe --setup`, then restart pi",
		};
	}
	const envKey = provider === undefined ? undefined : PROVIDER_ENV[provider];
	if (provider !== undefined && found.authProviders.includes(provider)) {
		return { name, ready: true, why: `pi has ${provider} credentials` };
	}
	if (envKey !== undefined && found.envKeys.includes(envKey)) return { name, ready: true, why: `${envKey} is set` };
	const login = provider === undefined ? "configure its provider" : `run \`/login ${provider}\``;
	return {
		name,
		ready: false,
		why: provider === undefined ? "no provider configured" : `no ${provider} credentials`,
		todo: envKey === undefined ? login : `${login} or set ${envKey}`,
	};
}

/** What to offer, from what was detected. `again` re-offers declined steps. */
export function buildPlan(
	found: Detection,
	options: { again?: boolean; settings?: Record<string, unknown>; roles?: readonly Role[] },
): Plan {
	const roles = options.roles ?? loadRoles(process.cwd());
	const fallback = defaultRole(roles)?.name ?? DEFAULT_ROLE;
	// The default first: picking nothing leaves it active.
	const roleOptions = roles
		.map((role) => ({ name: role.name, description: role.description, default: role.name === fallback }))
		.sort((a, b) => Number(b.default) - Number(a.default));
	// A persisted name that no longer names a role cannot stand in for one: the
	// effective role is the default, and the question is offered again.
	const knownRole = found.role !== undefined && roleOptions.some((option) => option.name === found.role);
	const roleNote = found.role !== undefined && !knownRole
		? `settings name "${found.role}", which is not a role`
		: undefined;
	const roleStatus = knownRole
		? "set"
		: found.role !== undefined
			? "offer"
			: found.declined.includes(ROLE_STEP) && !options.again
				? "declined"
				: "offer";
	const profileOptions = profileDefinitions(options.settings).map((profile) =>
		profileOption(profile.name, profile.provider, found),
	);
	const status = found.profile !== undefined
		? "set"
		: found.declined.includes(MODEL_STEP) && !options.again
			? "declined"
			: "offer";
	const statusline = ["pi-starship footer ships with Pibbi — nothing to install."];
	for (const twin of found.twins) statusline.push(`Duplicate: ${twin.path} also ships ${twin.owns} — ${twin.note}`);
	return {
		role: {
			status: roleStatus,
			role: knownRole ? found.role! : fallback,
			options: roleOptions,
			note: roleNote,
		},
		model: {
			status,
			profile: found.profile,
			options: profileOptions,
			recommended: profileOptions.find((option) => option.ready)?.name,
		},
		statusline,
		deps: "run `/pibbi doctor` — it probes language servers and debuggers and asks before each install.",
		compaction: compactionPinned(options.settings)
			? "reserve pinned — pi compacts mid-run on its own; nothing to do."
			: 'to compact mid-run at ~150k, set compaction.modelOverrides["provider/modelId"].reserveTokens to contextWindow − 150000 in settings.json (850000 on a 1M-window model).',
	};
}

/**
 * Store a declined step under `pibbi.onboard.declined`, merging into the global
 * file's own list — not the merged settings pi hands the command — so a step
 * declined moments earlier survives the second write of one run.
 */
async function declineStep(file: string, step: string): Promise<void> {
	const onboard = pibbiSettings(readJsonObject(file)).onboard;
	const existing = isRecord(onboard) && Array.isArray(onboard.declined)
		? onboard.declined.filter((entry): entry is string => typeof entry === "string")
		: [];
	const declined = [...new Set([...existing, step])];
	await writeSettings(file, { onboard: { ...(isRecord(onboard) ? onboard : {}), declined } });
}

/** Whether the host pinned a compaction reserve: a global value or a per-model override. */
export function compactionPinned(settings: Record<string, unknown> | undefined): boolean {
	const compaction = isRecord(settings?.compaction) ? settings?.compaction : {};
	if (typeof compaction.reserveTokens === "number") return true;
	const overrides = isRecord(compaction.modelOverrides) ? compaction.modelOverrides : {};
	return Object.values(overrides).some((override) => isRecord(override) && typeof override.reserveTokens === "number");
}

/** The plan, plus what this run did, as the closing report. */
export function renderReport(plan: Plan, done: string[] = []): string {
	const lines = ["Pibbi onboard", ""];
	const { role, model } = plan;
	if (role.status === "set") lines.push(`Role: already set — ${role.role}.`);
	else if (role.status === "declined") lines.push("Role: declined earlier — re-offer with /pibbi onboard --again.");
	else lines.push(`Role: not chosen yet${role.note ? ` — ${role.note}` : ""} — the default, ${role.role}, stays active.`);
	for (const option of role.options) {
		lines.push(`  ${option.name}${option.default ? " (default)" : ""} — ${option.description}`);
	}
	lines.push("");
	if (model.status === "set") lines.push(`Model: already set — profile ${model.profile}.`);
	else if (model.status === "declined") lines.push("Model: declined earlier — re-offer with /pibbi onboard --again.");
	else lines.push(`Model: no profile set${model.recommended ? `; recommended ${model.recommended}` : ""}.`);
	for (const option of model.options) {
		lines.push(`  ${option.name}: ${option.ready ? "ready" : "not ready"} — ${option.why}${option.todo ? `; ${option.todo}` : ""}`);
	}
	if (model.status === "offer" && model.recommended === undefined) {
		lines.push("  No provider is ready: do one of the steps above, then run /pibbi onboard again.");
	}
	lines.push(`Statusline: ${plan.statusline.join(" ")}`);
	lines.push(`Compaction: ${plan.compaction}`);
	lines.push(`Deps: ${plan.deps}`);
	lines.push("", done.length === 0 ? "Wrote nothing." : done.join("\n"));
	return lines.join("\n");
}

const USAGE =
	"Usage: /pibbi onboard [--check | --again] — pick the role and the model profile, report what else to do; --check prints the plan and writes nothing, --again re-offers declined steps";

interface OnboardContext extends ApplyContext {
	hasUI?: boolean;
	ui: {
		notify(message: string, level?: "info" | "warning" | "error"): void;
		select?(title: string, items: string[]): Promise<string | undefined>;
	};
}

/** `/pibbi onboard [--check | --again]`. */
export async function runOnboard(args: string, ctx: OnboardContext & { cwd?: string }, pi: ProfileCommandApi): Promise<void> {
	const flags = new Set(args.split(/\s+/).filter(Boolean));
	const check = flags.delete("--check");
	const again = flags.delete("--again");
	if (flags.size > 0 || (check && again)) {
		ctx.ui.notify(USAGE, "info");
		return;
	}
	const settings = pi.getSettings();
	const found = detect({ env: process.env, agentDir: process.env.PI_CODING_AGENT_DIR, settings });
	const plan = buildPlan(found, { again, settings, roles: loadRoles(ctx.cwd ?? process.cwd()) });
	const send = (content: string): void => pi.sendMessage({ customType: "pibbi-onboard", content, display: true });

	// Only a ready profile is offered: picking one switches the session at once, and a provider without credentials would fail the next turn.
	const ready = plan.model.options.filter((option) => option.ready);
	const select = ctx.hasUI === true ? ctx.ui.select : undefined;
	const roleOffered = plan.role.status === "offer";
	if (check || select === undefined || (plan.model.status !== "offer" || ready.length === 0) && !roleOffered) {
		const note = !check && select === undefined && (plan.model.status === "offer" && ready.length > 0 || roleOffered)
			? ["No UI: run /pibbi onboard in interactive pi to apply."]
			: [];
		send(renderReport(plan, note));
		return;
	}

	const file = settingsFilePath(process.env.PI_CODING_AGENT_DIR);
	const done: string[] = [];

	// The role is the first question: it decides what this machine loads.
	if (roleOffered) {
		const items = plan.role.options.map((option) => `${option.name}${option.default ? " (default)" : ""} — ${option.description}`);
		const skip = "Skip for now — writes nothing";
		const never = `Skip, never ask again — writes pibbi.onboard.declined to ${file}`;
		const state = statePath(process.env.PI_CODING_AGENT_DIR);
		const answer = await select.call(
			ctx.ui,
			`Role — switches this session and saves it in ${state}, like /role <name>`,
			[...items, skip, never],
		);
		const chosen = answer === undefined ? undefined : plan.role.options[items.indexOf(answer)];
		if (chosen !== undefined) {
			// Saved first, so the result is known; the switch (when the roles extension runs) saves the same name again.
			const saved = writeStickyRole(chosen.name);
			switchRole(chosen.name);
			done.push(
				saved
					? `Set role ${chosen.name} (${state}).`
					: `Switched to role ${chosen.name} for this session only; could not save ${state}.`,
			);
			plan.role = { ...plan.role, status: "set", role: chosen.name };
		} else if (answer === never) {
			await declineStep(file, ROLE_STEP);
			done.push(`Declined the role step for good (pibbi.onboard.declined in ${file}).`);
			plan.role = { ...plan.role, status: "declined" };
		} else {
			done.push("Skipped the role step for now; wrote nothing.");
		}
	}

	if (plan.model.status !== "offer" || ready.length === 0) {
		send(renderReport(plan, done));
		return;
	}

	const items = ready.map((option) => `${option.name}${option.name === plan.model.recommended ? " (recommended)" : ""} — ${option.why}`);
	const skip = "Skip for now — writes nothing";
	const never = `Skip, never ask again — writes pibbi.onboard.declined to ${file}`;
	const answer = await select.call(
		ctx.ui,
		`Model profile — switches this session and saves pibbi.profile in ${file} via /pibbi profile`,
		[...items, skip, never],
	);

	const chosen = answer === undefined ? undefined : ready[items.indexOf(answer)];
	if (chosen !== undefined) {
		const saved = await runProfileCommand(chosen.name, ctx, pi);
		done.push(
			saved
				? `Set profile ${chosen.name} (pibbi.profile in ${file}).`
				: `Switched to profile ${chosen.name} for this session only; could not save ${file}.`,
		);
		plan.model = { ...plan.model, status: "set", profile: chosen.name };
	} else if (answer === never) {
		await declineStep(file, MODEL_STEP);
		done.push(`Declined the model step for good (pibbi.onboard.declined in ${file}).`);
		plan.model = { ...plan.model, status: "declined" };
	} else {
		done.push("Skipped the model step for now; wrote nothing.");
	}
	send(renderReport(plan, done));
}
