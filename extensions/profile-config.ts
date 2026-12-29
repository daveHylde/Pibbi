/**
 * Pibbi profiles: the model layer a session runs on.
 *
 * A profile is a named model choice — provider, model id and thinking level —
 * plus optional per-tier overrides for subagent dispatch. It is orthogonal to
 * the role: the role picks the flow, the profile picks the model, and both are
 * read from the same settings object.
 *
 *   {
 *     "pibbi": {
 *       "profile": "openai",
 *       "profiles": {
 *         "openai": { "thinkingLevel": "high" },
 *         "work": {
 *           "provider": "openrouter",
 *           "model": "z-ai/glm-4.6",
 *           "thinkingLevel": "medium",
 *           "tiers": {
 *             "cheap": { "model": "z-ai/glm-4.6" },
 *             "strong": { "provider": "openai", "model": "gpt-5.4" }
 *           }
 *         }
 *       }
 *     }
 *   }
 *
 * Dispatch tiers (`cheap`, `standard`, `strong`) are capability names, never
 * provider names: every tier inherits the active profile's choice and diverges
 * only in the fields it declares, so an unconfigured tier always runs the
 * profile's model. Subagents then follow the session, and nothing here touches
 * agent definitions; `profiles.ts` puts an `Implementer` dispatch on the
 * standard tier, and the verify gate its reviewers on the strong one.
 *
 * Shipped defaults stay thin: model ids and thinking levels, with no keys or
 * rotation. `mistral` runs through Vibe and declares only a cheap-tier override.
 * A user entry with a shipped name edits that profile field by field; a new name
 * is a new profile, and its omitted fields declare nothing. An entry that moves a
 * shipped profile to another provider drops the shipped tiers.
 *
 * Everything here is a pure function of the settings object (plus the shared
 * settings write), so the resolution rules are unit-tested without Pi.
 */

import { isRecord, pibbiSettings, writeSettings } from "./settings-file.ts";

/** Pi's thinking levels, least to most. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** The dispatch tiers a profile maps to models, least capable first. */
export const DISPATCH_TIERS = ["cheap", "standard", "strong"] as const;
export type DispatchTier = (typeof DISPATCH_TIERS)[number];

/** A model choice: which provider, which model, at which thinking level. */
export interface ModelChoice {
	provider: string;
	model: string;
	/** Undefined: keep the thinking level in effect rather than pin one. */
	thinkingLevel?: ThinkingLevel;
}

export interface ProfileDefinition {
	name: string;
	description: string;
	provider?: string;
	model?: string;
	thinkingLevel?: ThinkingLevel;
	/** Per-tier overrides; an omitted field inherits the profile's own choice. */
	tiers: Partial<Record<DispatchTier, Partial<ModelChoice>>>;
	/** Settings carry an entry for this name, so the preset is edited or the profile is new. */
	edited: boolean;
}

export interface ResolvedProfile {
	/** The profile actually in effect; empty when Pi's own model stands. */
	name: string;
	profile?: ProfileDefinition;
	/** Set when settings asked for a name that is not a known profile. */
	missing?: string;
}

/** The defaults Pibbi ships. Thin on purpose: model ids and thinking levels. */
export const SHIPPED_PROFILES: ProfileDefinition[] = [
	{
		name: "openai",
		description: "OpenAI directly; thinking at a middle level.",
		edited: false,
		provider: "openai",
		model: "gpt-5.4",
		thinkingLevel: "medium",
		tiers: {},
	},
	{
		name: "mistral",
		description: "Mistral through Vibe; thinking at a high level.",
		edited: false,
		provider: "vibe",
		model: "mistral-5-0-flash",
		thinkingLevel: "high",
		tiers: { cheap: { model: "mistral-5-0-nano" } },
	},
];

/** A settings value as written: a trimmed non-empty string, or nothing. */
function trimmed(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text === "" ? undefined : text;
}

function thinkingLevel(value: unknown): ThinkingLevel | undefined {
	const level = trimmed(value)?.toLowerCase();
	return THINKING_LEVELS.find((known) => known === level);
}

/** A settings entry for one profile: an object, or nothing. */
function configuredProfile(entries: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
	const value = entries[name];
	return isRecord(value) ? value : undefined;
}

/** The provider/model/thinking fields an entry declares, keeping only valid ones. */
function declaredChoice(entry: Record<string, unknown>): Partial<ModelChoice> {
	const choice: Partial<ModelChoice> = {};
	const provider = trimmed(entry.provider);
	const model = trimmed(entry.model);
	const level = thinkingLevel(entry.thinkingLevel);
	if (provider !== undefined) choice.provider = provider;
	if (model !== undefined) choice.model = model;
	if (level !== undefined) choice.thinkingLevel = level;
	return choice;
}

/** The tier overrides an entry declares, merged field by field over `base`. */
function declaredTiers(
	entry: Record<string, unknown> | undefined,
	base: Partial<Record<DispatchTier, Partial<ModelChoice>>>,
): Partial<Record<DispatchTier, Partial<ModelChoice>>> {
	const tiers: Partial<Record<DispatchTier, Partial<ModelChoice>>> = { ...base };
	const declared = entry?.tiers;
	if (!isRecord(declared)) return tiers;
	for (const tier of DISPATCH_TIERS) {
		const fields = declared[tier];
		if (!isRecord(fields)) continue;
		tiers[tier] = { ...tiers[tier], ...declaredChoice(fields) };
	}
	return tiers;
}

/** Every known profile: the shipped presets in shipped order, then names defined only in settings. */
export function profileDefinitions(settings: Record<string, unknown> | undefined): ProfileDefinition[] {
	const configured = pibbiSettings(settings).profiles;
	const entries: Record<string, unknown> = isRecord(configured) ? configured : {};

	const profiles: ProfileDefinition[] = SHIPPED_PROFILES.map((preset) => {
		const entry = configuredProfile(entries, preset.name);
		const declared = declaredChoice(entry ?? {});
		return {
			...preset,
			...declared,
			description: trimmed(entry?.description) ?? preset.description,
			// A preset's tier names a model id of the preset's provider; on another provider it may not exist.
			tiers: declaredTiers(entry, (declared.provider ?? preset.provider) === preset.provider ? preset.tiers : {}),
			edited: entry !== undefined,
		};
	});

	const extra = Object.keys(entries)
		.filter((name) => trimmed(name) !== undefined && !SHIPPED_PROFILES.some((preset) => preset.name === name))
		.sort();
	for (const name of extra) {
		const entry = configuredProfile(entries, name) ?? {};
		profiles.push({
			name,
			description: trimmed(entry.description) ?? "User-defined profile.",
			...declaredChoice(entry),
			tiers: declaredTiers(entry, {}),
			edited: true,
		});
	}
	return profiles;
}

/**
 * The profile in effect: an explicit override (a switch made in this session),
 * then `pibbi.profile`. No name means no profile — Pi's own model and thinking
 * level stand untouched — and an unknown name falls back to that, reporting the
 * name it could not find rather than breaking the run.
 */
export function resolveProfile(settings: Record<string, unknown> | undefined, override?: string): ResolvedProfile {
	const requested = trimmed(override) ?? trimmed(pibbiSettings(settings).profile);
	if (requested === undefined) return { name: "" };
	const found = profileDefinitions(settings).find((profile) => profile.name === requested);
	return found ? { name: found.name, profile: found } : { name: "", missing: requested };
}

/** A profile's own choice, or nothing when it does not name both provider and model. */
export function profileChoice(profile: ProfileDefinition): ModelChoice | undefined {
	if (profile.provider === undefined || profile.model === undefined) return undefined;
	const choice: ModelChoice = { provider: profile.provider, model: profile.model };
	if (profile.thinkingLevel !== undefined) choice.thinkingLevel = profile.thinkingLevel;
	return choice;
}

/** One dispatch tier as it resolves: the profile's choice, with the tier's declarations over it. */
export function tierChoice(profile: ProfileDefinition, tier: DispatchTier): ModelChoice | undefined {
	const declared = profile.tiers[tier] ?? {};
	const provider = declared.provider ?? profile.provider;
	const model = declared.model ?? profile.model;
	if (provider === undefined || model === undefined) return undefined;
	const level = "thinkingLevel" in declared ? declared.thinkingLevel : profile.thinkingLevel;
	const choice: ModelChoice = { provider, model };
	if (level !== undefined) choice.thinkingLevel = level;
	return choice;
}

/** A tier the profile sets itself, resolved; undefined when it sets none, so the dispatch follows the session. */
export function declaredTierChoice(profile: ProfileDefinition, tier: DispatchTier): ModelChoice | undefined {
	return Object.keys(profile.tiers[tier] ?? {}).length === 0 ? undefined : tierChoice(profile, tier);
}

/** Every tier in dispatch order, each with its resolved choice (undefined when the profile names no model). */
export function tierChoices(profile: ProfileDefinition): Array<{ tier: DispatchTier; choice?: ModelChoice }> {
	return DISPATCH_TIERS.map((tier) => {
		const choice = tierChoice(profile, tier);
		return choice === undefined ? { tier } : { tier, choice };
	});
}

/**
 * Runtime profile state shared by every Pibbi extension.
 *
 * A switch made in this session must beat `pibbi.profile` until Pi restarts.
 * Pi loads each extension file as its own entry point, so this state cannot live
 * in a module variable — two entry points may get two copies of this module.
 * `globalThis` under one key is the process-wide channel instead.
 */
const STATE_KEY = "pibbiProfileState";

interface ProfileState {
	/** Profile named by a switch in this session. */
	switched?: string;
}

function profileState(): ProfileState {
	const holder = globalThis as { [STATE_KEY]?: ProfileState };
	holder[STATE_KEY] ??= {};
	return holder[STATE_KEY];
}

/** Set by `/pibbi profile <name>`; cleared only by a restart or a reload. */
export function setSwitchedProfile(name: string | undefined): void {
	profileState().switched = name;
}

export function switchedProfile(): string | undefined {
	return profileState().switched;
}

/** The profile in effect for the next run: a session switch over settings. */
export function activeProfile(settings: Record<string, unknown> | undefined): ResolvedProfile {
	return resolveProfile(settings, switchedProfile());
}

/** Persist the active profile, keeping every other settings key as it was. */
export async function writeProfileSetting(file: string, profile: string): Promise<void> {
	await writeSettings(file, { profile });
}
