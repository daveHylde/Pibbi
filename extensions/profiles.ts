/**
 * Pibbi profiles: put the active profile on the session, and switch it.
 *
 * Pi starts a session on the model its own settings resolve; this extension then
 * applies the active profile through `pi.setModel()` and
 * `pi.setThinkingLevel()`, so the main session runs the profile's provider,
 * model and thinking level. A subagent dispatched on a tier the profile sets
 * runs that tier's model; one on an unset tier inherits the session (the
 * `subagent-dispatch` core rule and `profile-config.ts`).
 *
 * A ticket's implementer is the exception: code, not the rule, picks its model.
 * An `Implementer` dispatch without `model` gets the active profile's standard
 * tier (model and thinking), read at each dispatch, so a fresh fix round follows
 * a `/pibbi profile` switch. A profile that sets no standard tier leaves it on
 * the session's model. An explicit `model` stays, and a resumed agent keeps the
 * model it ran with. The verify gate puts its reviewers on the strong tier the
 * same way (`dispatchTier`).
 *
 * The profile applies on the process's first `session_start` with reason
 * `startup` (the CLI's own session) and on every new session, reload, resume and
 * fork, so the session rests on the configured profile, unless Pi was started
 * with an explicit `--model`: a session launched on a tier keeps it. A later
 * `startup` in the same process is a subagent (pi-subagents binds the
 * extensions again in-process) already on the model its dispatch passed, so it
 * keeps it. `/pibbi profile <name>` applies either way. Changing the model with
 * `/model` afterwards still wins for that session: the profile is a starting
 * point, not a lock.
 *
 * `/pibbi profile` prints the active profile, its model, its tier resolution and
 * every known profile; `/pibbi profile <name>` switches for this session and
 * persists `pibbi.profile` in the agent directory's settings file, so the next
 * start comes up in that profile. The footer shows the active profile's name
 * (`pibbi-profile`, dim).
 *
 * Nothing here throws at the host: a profile whose model is not in the catalog,
 * or whose provider has no credentials, leaves the session's model alone and
 * says which profile and model it could not use.
 */

import {
	activeProfile,
	declaredTierChoice,
	profileChoice,
	profileDefinitions,
	setSwitchedProfile,
	tierChoices,
	writeProfileSetting,
	type DispatchTier,
	type ModelChoice,
	type ResolvedProfile,
	type ThinkingLevel,
} from "./profile-config.ts";
import { settingsFilePath } from "./settings-file.ts";
import { blockCall, recordGuard } from "./usage-stats.ts";

interface HostModel {
	provider?: string;
	id?: string;
}

/** The part of Pi's model registry a profile resolves through. */
interface ModelRegistry {
	find(provider: string, modelId: string): unknown | undefined;
}

interface Ui {
	notify(message: string, level?: "info" | "warning" | "error"): void;
	setStatus?(key: string, text: string | undefined): void;
	theme?: { fg?(color: "dim", text: string): string };
}

/** What the model layer needs from the host. */
export interface ProfileApplyApi {
	setModel(model: unknown): Promise<boolean>;
	setThinkingLevel(level: ThinkingLevel): void;
}

/** A run's model layer: the registry to resolve through and the UI to report to. */
export interface ApplyContext {
	modelRegistry?: ModelRegistry;
	model?: HostModel;
	thinkingLevel?: string;
	ui?: Ui;
}

/** The host surface `/pibbi profile` needs. */
export interface ProfileCommandApi extends ProfileApplyApi {
	getSettings(): Record<string, unknown>;
	sendMessage(message: { customType: string; content: string; display: boolean }): void;
}

interface ToolCallContext {
	modelRegistry: { getAvailable(): ReadonlyArray<{ provider: string; id: string }> };
}

interface ToolBlock {
	block: true;
	reason: string;
}

/**
 * The active profile's `tierName` tier for `agent`, undefined when the profile sets none. Throws when exactly that provider and model cannot
 * be used: pi-subagents would otherwise take a near match or another provider.
 */
export function dispatchTier<M extends { provider: string; id: string }>(
	settings: Record<string, unknown>,
	registry: { getAvailable(): ReadonlyArray<M> },
	tierName: DispatchTier,
	agent: string,
): { model: M; thinkingLevel?: string } | undefined {
	const { name, profile } = activeProfile(settings);
	const tier = profile && declaredTierChoice(profile, tierName);
	if (!tier) return;
	const model = registry.getAvailable().find((m) => m.provider === tier.provider && m.id === tier.model);
	if (!model)
		throw new Error(
			// implementer.test.ts and verify-gate.test.ts assert this text; the copy jiti compiles for another test shifts the merged coverage.
			`${agent} not started: profile ${name}, ${tierName} tier: ${tier.provider}/${tier.model} is not available (not in the model catalog, or no credentials for ${tier.provider}). Fix the tier or the key; no other model is used.`, // coverage-ignore: tested, misreported
		);
	return { model, thinkingLevel: tier.thinkingLevel };
} // coverage-ignore: closing brace after the return

/** The host surface this extension registers. */
export interface ProfilePi extends ProfileCommandApi {
	on(event: "session_start", handler: (event: { reason?: string }, ctx: ApplyContext) => void | Promise<void>): void;
	on(event: "tool_call", handler: (event: { toolName: string; input: unknown }, ctx: ToolCallContext) => ToolBlock | void): void; // coverage-ignore: type only
}

export interface ApplyResult {
	/** Whether the session now runs the profile's choice. */
	applied: boolean;
	/** One line for the command's message: what happened and why. */
	note: string;
	/** The choice put on the session, when one was. */
	choice?: ModelChoice;
}

function describeChoice(choice: ModelChoice | undefined): string {
	if (choice === undefined) return "not configured";
	const level = choice.thinkingLevel === undefined ? "the model's level" : choice.thinkingLevel;
	return `${choice.provider}/${choice.model} (thinking ${level})`;
}

/**
 * Put the profile on the session: resolve its model in the registry, set it,
 * then set the declared thinking level. Missing catalog models and missing
 * credentials are warnings — the session keeps the model it had.
 */
export async function applyProfile(
	profile: ResolvedProfile,
	ctx: ApplyContext,
	pi: ProfileApplyApi,
): Promise<ApplyResult> {
	const warn = (message: string): void => ctx.ui?.notify(message, "warning");

	if (profile.profile === undefined) {
		if (profile.missing === undefined) return { applied: false, note: "no profile" };
		const message = `Profile "${profile.missing}" is not a known profile — keeping the session's model. Set one with /pibbi profile <name>.`;
		warn(message);
		return { applied: false, note: message };
	}

	const name = profile.profile.name;
	const choice = profileChoice(profile.profile);
	if (choice === undefined) {
		const message = `Profile "${name}" names no provider and model — keeping the session's model.`;
		warn(message);
		return { applied: false, note: message };
	}

	const model = ctx.modelRegistry?.find(choice.provider, choice.model);
	if (model === undefined) {
		const message = `Profile "${name}": ${choice.provider}/${choice.model} is not in the model catalog — keeping the session's model.`;
		warn(message);
		return { applied: false, note: message };
	}

	// Already on it: no need to record a model change the session already has.
	const onModel = ctx.model?.provider === choice.provider && ctx.model?.id === choice.model;
	if (!onModel && !(await pi.setModel(model))) {
		const message = `Profile "${name}": no usable credentials for ${choice.provider}/${choice.model} — keeping the session's model.`;
		warn(message);
		return { applied: false, note: message };
	}

	if (choice.thinkingLevel !== undefined && ctx.thinkingLevel !== choice.thinkingLevel) {
		pi.setThinkingLevel(choice.thinkingLevel);
	}
	return { applied: true, note: `running ${describeChoice(choice)}`, choice };
}

/** The report `/pibbi profile` prints: the active profile, its model, the tiers and every known profile. */
export function profileReport(
	settings: Record<string, unknown> | undefined,
	active: ResolvedProfile = activeProfile(settings),
	session?: ApplyContext,
): string {
	const note = active.missing === undefined ? "" : ` (settings name "${active.missing}", which is not a profile)`;
	const lines: string[] = [];

	if (active.profile === undefined) {
		lines.push(
			`Profile: none${note} — Pi's own model and thinking level; pick one with /pibbi profile <name>.`,
		);
	} else {
		const choice = profileChoice(active.profile);
		lines.push(`Profile: ${active.name}${note} — ${active.profile.description}`);
		lines.push(`Model: ${describeChoice(choice)}`);
		const tiers = tierChoices(active.profile)
			.map(({ tier, choice: tierChoiceValue }) => `${tier} → ${describeChoice(tierChoiceValue)}`)
			.join(", ");
		lines.push(`Tiers: ${tiers}`);
	}

	if (session?.model !== undefined) {
		const id = session.model.provider === undefined ? session.model.id : `${session.model.provider}/${session.model.id}`;
		const level = session.thinkingLevel === undefined ? "" : ` (thinking ${session.thinkingLevel})`;
		lines.push(`Session: ${id ?? "no model"}${level}`);
	}

	lines.push("", "Profiles (switch with /pibbi profile <name>):");
	for (const profile of profileDefinitions(settings)) {
		const marks = [
			profile.name === active.name ? "active" : undefined,
			profile.edited ? "edited" : undefined,
		].filter((mark): mark is string => mark !== undefined);
		lines.push(`  ${profile.name}${marks.length === 0 ? "" : ` (${marks.join(", ")})`} — ${profile.description}`);
	}
	return lines.join("\n");
}

/**
 * Publish the footer status: the active profile's name, dim; none clears it.
 * Silent where the host has no theme: Pi's proxy throws on any read before
 * `initTheme()`, and a label must not keep the profile from applying.
 */
function showProfileStatus(ui: Ui | undefined, { name }: ResolvedProfile): void {
	try {
		ui?.setStatus?.("pibbi-profile", name === "" ? undefined : (ui.theme?.fg?.("dim", name) ?? name));
	} catch {} // an uninitialised theme, or a stale context whose session was replaced
}

/** `/pibbi` completions that switch profile: each known profile with the model it runs. */
export function profileCompletions(
	settings: Record<string, unknown> | undefined,
): Array<{ value: string; label: string; description: string }> {
	const active = activeProfile(settings).name;
	return profileDefinitions(settings).map((profile) => {
		const value = `profile ${profile.name}`;
		const mark = profile.name === active ? "active, " : "";
		return { value, label: value, description: `${mark}${describeChoice(profileChoice(profile))}` };
	});
}

/** `/pibbi profile` message or `/pibbi profile <name>` switch. True when a switch was saved to settings. */
export async function runProfileCommand(args: string, ctx: ApplyContext & { ui: Ui }, pi: ProfileCommandApi): Promise<boolean> {
	const settings = pi.getSettings();
	const name = args.trim(); // whole: a settings key may hold a space
	const send = (content: string): void => pi.sendMessage({ customType: "pibbi-profile", content, display: true });

	if (name === "") {
		send(profileReport(settings, activeProfile(settings), { model: ctx.model, thinkingLevel: ctx.thinkingLevel }));
		return false;
	}

	const profiles = profileDefinitions(settings);
	if (!profiles.some((profile) => profile.name === name)) {
		ctx.ui.notify(
			`Unknown profile "${name}". Available: ${profiles.map((profile) => profile.name).join(", ")}.`,
			"error",
		);
		return false;
	}

	setSwitchedProfile(name);
	showProfileStatus(ctx.ui, activeProfile(settings));
	const result = await applyProfile(activeProfile(settings), ctx, pi);

	// Report the model the session now runs, not the one it had before the switch.
	const session: ApplyContext =
		result.applied && result.choice !== undefined
			? {
					model: { provider: result.choice.provider, id: result.choice.model },
					thinkingLevel: result.choice.thinkingLevel ?? ctx.thinkingLevel,
				}
			: { model: ctx.model, thinkingLevel: ctx.thinkingLevel };

	const file = settingsFilePath(process.env.PI_CODING_AGENT_DIR);
	let persisted = `saved to ${file}`;
	let saved = true;
	try {
		await writeProfileSetting(file, name);
	} catch (error) {
		saved = false;
		persisted = `this session only — could not save ${file}: ${(error as Error).message}`;
		ctx.ui.notify(`Profile: ${name} applies now, but ${persisted}.`, "warning");
	}
	send(`${profileReport(settings, activeProfile(settings), session)}\n\nProfile: ${name} — ${result.note}, ${persisted}.`);
	return saved;
}

/**
 * Set once the process saw its first `startup` session_start. On `globalThis`
 * under one key: Pi loads each extension entry point as its own module copy, and
 * each subagent binds this extension afresh.
 */
const STARTUP_SEEN_KEY = "pibbiProfileStartupSeen";

/** The Agent call's arguments this extension reads and fills. */
interface AgentCall {
	subagent_type?: string;
	model?: string;
	thinking?: string;
	resume?: string;
}

export default function profilesExtension(pi: ProfilePi): void {
	// agents/Implementer.md pins no model, so what is set here is what the agent runs on.
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "Agent") return;
		const call = event.input as AgentCall;
		if (call.subagent_type?.toLowerCase() !== "implementer" || call.model || call.resume) return;
		try {
			const tier = dispatchTier(pi.getSettings(), ctx.modelRegistry, "standard", "Implementer");
			if (!tier) return;
			call.model = `${tier.model.provider}/${tier.model.id}`;
			if (tier.thinkingLevel !== undefined) call.thinking ||= tier.thinkingLevel;
			recordGuard(pi, "implementer-tier");
		} catch (error) {
			return blockCall(pi, "implementer-tier", (error as Error).message);
		}
	});

	pi.on("session_start", async (event, ctx) => {
		if (event.reason === "startup") {
			const holder = globalThis as { [STARTUP_SEEN_KEY]?: boolean };
			if (holder[STARTUP_SEEN_KEY]) return;
			holder[STARTUP_SEEN_KEY] = true;
		}
		const active = activeProfile(pi.getSettings());
		showProfileStatus(ctx.ui, active);
		if (process.argv.some((arg) => arg === "--model" || arg.startsWith("--model="))) return;
		await applyProfile(active, ctx, pi);
	});
}
