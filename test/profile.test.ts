/**
 * Profiles: the model layer, its tier resolution and the extension that applies it.
 *
 * The shipped relay defaults are checked as shipped values — a model id and a
 * thinking level, nothing else — then through the settings merge users edit them
 * with. Tier resolution is checked at both ends: every tier inherits the
 * profile's choice until settings declare a divergence, and a declared field
 * diverges alone. The apply path and the hooks run against a stub host, so a
 * fresh start, a resumed session and a live switch are all exercised without Pi.
 */

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

import profilesExtension, { applyProfile, profileCompletions, profileReport, runProfileCommand } from "../extensions/profiles.ts";
import {
	activeProfile,
	DISPATCH_TIERS,
	profileChoice,
	profileDefinitions,
	resolveProfile,
	setSwitchedProfile,
	SHIPPED_PROFILES,
	THINKING_LEVELS,
	tierChoice,
	tierChoices,
	writeProfileSetting,
	type ProfileDefinition,
} from "../extensions/profile-config.ts";
import { nextSettingsContent, settingsFilePath } from "../extensions/settings-file.ts";

const tempDirs: string[] = [];

/** Forget the process's first `startup` session_start, as a fresh Pi process would. */
function freshProcess(): void {
	delete (globalThis as Record<string, unknown>).pibbiProfileStartupSeen;
}

beforeEach(() => {
	setSwitchedProfile(undefined);
	freshProcess();
});

after(async () => {
	for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-profile-"));
	tempDirs.push(dir);
	return dir;
}

/** A settings object as Pi hands it to an extension. */
function settings(pibbi: Record<string, unknown> | undefined): Record<string, unknown> {
	return pibbi === undefined ? {} : { pibbi };
}

/** A profile a user defines beside the shipped one. */
const GLM = { glm: { provider: "openrouter", model: "glm-4.6", thinkingLevel: "medium" } };

function profile(name: string, pibbi?: Record<string, unknown>): ProfileDefinition {
	const found = profileDefinitions(settings(pibbi)).find((entry) => entry.name === name);
	assert.ok(found, `profile ${name} is not defined`);
	return found;
}

// --- the shipped defaults --------------------------------------------------

test("shipped defaults include a Vibe-backed Mistral profile", () => {
	assert.deepEqual(
		SHIPPED_PROFILES.map((entry) => entry.name),
		["openai", "mistral"],
	);
	for (const shipped of SHIPPED_PROFILES) {
		assert.equal(typeof shipped.model, "string");
		assert.ok(THINKING_LEVELS.includes(shipped.thinkingLevel as never), `${shipped.name} declares a level`);
		// Nothing that would be a key, a rotation or a provider opinion rides along.
		assert.deepEqual(Object.keys(shipped).sort(), [
			"description",
			"edited",
			"model",
			"name",
			"provider",
			"thinkingLevel",
			"tiers",
		]);
	}
	const openai = SHIPPED_PROFILES.find((entry) => entry.name === "openai");
	assert.equal(openai?.provider, "openai");
	assert.deepEqual(openai?.tiers, {});
	const mistral = SHIPPED_PROFILES.find((entry) => entry.name === "mistral");
	assert.equal(mistral?.provider, "vibe");
	assert.equal(mistral?.model, "mistral-5-0-flash");
	assert.equal(mistral?.thinkingLevel, "high");
	assert.deepEqual(mistral?.tiers, { cheap: { model: "mistral-5-0-nano" } });
});

test("a mistral entry on another provider drops the shipped Vibe tier; one on Vibe keeps it", () => {
	const resolved = (entry: Record<string, unknown>) =>
		profileDefinitions(settings({ profiles: { mistral: entry } })).find((found) => found.name === "mistral")!;
	const direct = resolved({ provider: "mistral", model: "mistral-5-flash" });
	assert.deepEqual(direct.tiers, {});
	assert.equal(tierChoice(direct, "cheap")?.model, "mistral-5-flash");
	const own = resolved({ provider: "mistral", tiers: { cheap: { model: "mistral-5-nano" } } });
	assert.deepEqual(own.tiers, { cheap: { model: "mistral-5-nano" } });
	assert.deepEqual(resolved({ thinkingLevel: "low" }).tiers, { cheap: { model: "mistral-5-0-nano" } });
	assert.deepEqual(resolved({ provider: "vibe" }).tiers, { cheap: { model: "mistral-5-0-nano" } });
});

test("no profile is active until settings name one", () => {
	const resolved = resolveProfile(settings(undefined));
	assert.equal(resolved.name, "");
	assert.equal(resolved.profile, undefined);
	assert.equal(resolved.missing, undefined);
	assert.equal(activeProfile(settings({})).name, "");

	assert.deepEqual(
		profileDefinitions(settings({ profiles: { zebra: {}, alpha: {} } })).map((entry) => entry.name),
		["openai", "mistral", "alpha", "zebra"],
	);
});

// --- settings merge --------------------------------------------------------

test("a user profile declares its own choice, description and tiers", () => {
	const defined = profile("work", {
		profiles: {
			work: {
				provider: "openrouter",
				model: "z-ai/glm-4.6",
				thinkingLevel: "medium",
				tiers: { strong: { provider: "anthropic", model: "big-model-1" } },
			},
		},
	});
	assert.equal(defined.edited, true);
	assert.equal(defined.description, "User-defined profile.");
	assert.deepEqual(profileChoice(defined), {
		provider: "openrouter",
		model: "z-ai/glm-4.6",
		thinkingLevel: "medium",
	});
	assert.deepEqual(tierChoice(defined, "strong"), {
		provider: "anthropic",
		model: "big-model-1",
		thinkingLevel: "medium",
	});
});

test("a shipped preset is edited field by field and keeps the rest as shipped", () => {
	const edited = profile("openai", { profiles: { openai: { thinkingLevel: "high" } } });
	assert.equal(edited.edited, true);
	assert.equal(edited.description, SHIPPED_PROFILES[0].description);
	assert.deepEqual(profileChoice(edited), {
		provider: "openai",
		model: "gpt-5.4",
		thinkingLevel: "high",
	});

	const swapped = profile("openai", { profiles: { openai: { model: "gpt-5.5" } } });
	assert.deepEqual(profileChoice(swapped), {
		provider: "openai",
		model: "gpt-5.5",
		thinkingLevel: "medium",
	});
});

test("a malformed entry narrows nothing and never throws", () => {
	const broken = profile("broken", {
		profiles: { broken: { provider: "  ", model: 42, thinkingLevel: "ludicrous", tiers: { cheap: "nope" } } },
	});
	assert.equal(profileChoice(broken), undefined);
	assert.equal(tierChoice(broken, "cheap"), undefined);
	assert.deepEqual(
		tierChoices(broken).map(({ tier }) => tier),
		["cheap", "standard", "strong"],
	);

	const partial = profile("partial", {
		profiles: { partial: { provider: "openrouter", thinkingLevel: "HIGH" } },
	});
	assert.equal(profileChoice(partial), undefined, "a provider without a model resolves no choice");
	assert.equal(tierChoice(partial, "strong"), undefined);

	const caseFold = profile("work", {
		profiles: { work: { provider: "openrouter", model: "m", thinkingLevel: " HIGH " } },
	});
	assert.equal(caseFold.thinkingLevel, "high");
});

// --- dispatch tiers --------------------------------------------------------

test("every unconfigured tier inherits the profile's model", () => {
	for (const shipped of SHIPPED_PROFILES.filter((entry) => Object.keys(entry.tiers).length === 0)) {
		const declared = profile(shipped.name);
		for (const tier of DISPATCH_TIERS) {
			assert.deepEqual(tierChoice(declared, tier), profileChoice(declared), `${shipped.name}/${tier}`);
		}
	}

	const defined = profile("work", {
		profiles: { work: { provider: "openrouter", model: "z-ai/glm-4.6", thinkingLevel: "low" } },
	});
	assert.deepEqual(
		tierChoices(defined),
		DISPATCH_TIERS.map((tier) => ({ tier, choice: { provider: "openrouter", model: "z-ai/glm-4.6", thinkingLevel: "low" } })),
	);
});

test("a configured tier diverges in the field it declares and inherits the rest", () => {
	const defined = profile("work", {
		profiles: {
			work: {
				provider: "openrouter",
				model: "z-ai/glm-4.6",
				thinkingLevel: "medium",
				tiers: {
					cheap: { thinkingLevel: "off" },
					standard: { model: "cloudflare/clef-flash" },
					strong: { provider: "anthropic", model: "big-model-1", thinkingLevel: "high" },
				},
			},
		},
	});
	assert.deepEqual(tierChoice(defined, "cheap"), {
		provider: "openrouter",
		model: "z-ai/glm-4.6",
		thinkingLevel: "off",
	});
	assert.deepEqual(tierChoice(defined, "standard"), {
		provider: "openrouter",
		model: "cloudflare/clef-flash",
		thinkingLevel: "medium",
	});
	assert.deepEqual(tierChoice(defined, "strong"), {
		provider: "anthropic",
		model: "big-model-1",
		thinkingLevel: "high",
	});
});

test("a shipped preset's tiers survive an edit to its model", () => {
	const edited = profile("openai", {
		profiles: { openai: { model: "gpt-5.6-sol", tiers: { cheap: { model: "gpt-5.2" } } } },
	});
	assert.equal(tierChoice(edited, "cheap")?.model, "gpt-5.2");
	assert.equal(tierChoice(edited, "strong")?.model, "gpt-5.6-sol");
	assert.equal(tierChoice(edited, "strong")?.thinkingLevel, "medium");
});

// --- resolution ------------------------------------------------------------

test("settings, a session switch and an unknown name resolve as the profile in effect", () => {
	const configured = settings({ profile: "openai", profiles: GLM });
	assert.equal(resolveProfile(configured).name, "openai");
	assert.equal(resolveProfile(configured, "glm").name, "glm", "a session switch beats settings");

	const unknown = resolveProfile(settings({ profile: "nope" }));
	assert.equal(unknown.name, "");
	assert.equal(unknown.profile, undefined);
	assert.equal(unknown.missing, "nope");

	setSwitchedProfile("glm");
	assert.equal(activeProfile(configured).name, "glm");
});

// --- persistence -----------------------------------------------------------

test("a switch writes pibbi.profile and leaves every other key alone", () => {
	const before = {
		defaultModel: "glm-5",
		packages: [{ source: "github.com/daveHylde/Pibbi", skills: ["!**/engineering/**"] }],
		pibbi: {
			profile: "glm",
			role: "designer",
			roles: { designer: { skills: ["engineering"] } },
			profiles: { work: { provider: "openrouter", model: "z-ai/glm-4.6" } },
		},
	};
	const after = JSON.parse(nextSettingsContent(JSON.stringify(before, null, 2), { profile: "openai" }));

	assert.equal(after.pibbi.profile, "openai");
	assert.equal(after.pibbi.role, "designer", "the role setting is untouched");
	assert.deepEqual(after.pibbi.roles, before.pibbi.roles);
	assert.deepEqual(after.pibbi.profiles, before.pibbi.profiles);
	assert.deepEqual(after.packages, before.packages);
	assert.equal(after.defaultModel, "glm-5");
	assert.throws(() => nextSettingsContent("[1,2]", { profile: "openai" }), /does not hold a JSON object/);
});

test("a switch persists to the agent directory's settings file, creating it when absent", async () => {
	const dir = await tempDir();
	const file = settingsFilePath(dir);
	assert.equal(settingsFilePath(undefined).endsWith(path.join(".pi", "agent", "settings.json")), true);

	await writeProfileSetting(file, "glm");
	assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pibbi.profile, "glm");

	await fs.writeFile(
		file,
		JSON.stringify({ pibbi: { profile: "glm", profiles: { work: {} } }, skills: [] }),
	);
	await writeProfileSetting(file, "openai");
	const written = JSON.parse(await fs.readFile(file, "utf8"));
	assert.equal(written.pibbi.profile, "openai");
	assert.deepEqual(written.skills, []);
	assert.deepEqual(written.pibbi.profiles, { work: {} });
});

// --- applying a profile ----------------------------------------------------

interface StubContext {
	modelRegistry: { find(provider: string, modelId: string): unknown | undefined };
	ui: { notify(message: string): void };
}

interface StubHost {
	pi: Parameters<typeof profilesExtension>[0];
	handlers: Map<string, (...args: any[]) => any>;
	sent: string[];
	notified: string[];
	calls: { model: unknown; thinkingLevel?: string };
	ctx: StubContext;
}

/** A host whose registry knows one model, and whose `setModel` succeeds unless told otherwise. */
function stubHost(
	settingsValue: Record<string, unknown>,
	options: { model?: { provider: string; id: string }; auth?: boolean } = {},
): StubHost {
	const handlers = new Map<string, (...args: any[]) => any>();
	const sent: string[] = [];
	const notified: string[] = [];
	const calls: StubHost["calls"] = { model: undefined };
	const known = options.model ?? { provider: "stub", id: "model" };
	const pi: Parameters<typeof profilesExtension>[0] = {
		getSettings: () => settingsValue,
		sendMessage: (message) => {
			sent.push(message.content);
		},
		setModel: async (model) => {
			calls.model = model;
			return options.auth !== false;
		},
		setThinkingLevel: (level) => {
			calls.thinkingLevel = level;
		},
		on: (event: string, handler: (...args: any[]) => any) => {
			handlers.set(event, handler);
		},
	};
	profilesExtension(pi);
	const ctx: StubContext = {
		modelRegistry: {
			find: (provider: string, modelId: string) =>
				known.provider === provider && known.id === modelId ? known : undefined,
		},
		ui: { notify: (message: string) => notified.push(message) },
	};
	return { pi, handlers, sent, notified, calls, ctx };
}

test("an active profile's model and thinking level land on the session", async () => {
	const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	await host.handlers.get("session_start")?.({ reason: "startup" }, host.ctx);
	assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" });
	assert.equal(host.calls.thinkingLevel, "medium");
	assert.deepEqual(host.notified, []);

	// A session already running the profile's choice records no model change.
	freshProcess();
	const settled = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	await settled.handlers.get("session_start")?.(
		{ reason: "startup" },
		{ ...settled.ctx, model: { provider: "openai", id: "gpt-5.4" }, thinkingLevel: "medium" },
	);
	assert.equal(settled.calls.model, undefined);
	assert.equal(settled.calls.thinkingLevel, undefined);
});

test("each kind of session start, the first startup included, rests on the configured profile", async () => {
	for (const reason of ["startup", "new", "reload", "resume", "fork"] as const) {
		freshProcess();
		const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
		await host.handlers.get("session_start")?.({ reason }, host.ctx);
		assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" }, reason);
		assert.equal(host.calls.thinkingLevel, "medium", reason);
	}
});

test("only the process's first startup applies: a later startup is a subagent and keeps its tier model", async () => {
	const main = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	await main.handlers.get("session_start")?.({ reason: "startup" }, main.ctx);
	assert.deepEqual(main.calls.model, { provider: "openai", id: "gpt-5.4" });

	// pi-subagents binds the extensions again in the same process for each subagent.
	const subagent = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	await subagent.handlers.get("session_start")?.(
		{ reason: "startup" },
		{ ...subagent.ctx, model: { provider: "relay", id: "small" } },
	);
	assert.equal(subagent.calls.model, undefined);
	assert.equal(subagent.calls.thinkingLevel, undefined);

	for (const reason of ["reload", "new", "resume", "fork"] as const) {
		const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
		await host.handlers.get("session_start")?.({ reason }, host.ctx);
		assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" }, reason);
	}
});

test("a startup skipped for --model still counts: a later startup in the process keeps its model", async () => {
	const argv = process.argv;
	try {
		process.argv = [argv[0], "pi", "--model", "relay/small"];
		const main = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
		await main.handlers.get("session_start")?.({ reason: "startup" }, main.ctx);
		assert.equal(main.calls.model, undefined);
	} finally {
		process.argv = argv;
	}
	const subagent = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	await subagent.handlers.get("session_start")?.({ reason: "startup" }, subagent.ctx);
	assert.equal(subagent.calls.model, undefined);
});

test("a session started with an explicit --model keeps it; /pibbi profile <name> still applies", async () => {
	const argv = process.argv;
	try {
		for (const flag of [["--model", "relay/small"], ["--model=relay/small"]]) {
			process.argv = [argv[0], "pi", ...flag];
			const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
			await host.handlers.get("session_start")?.({ reason: "startup" }, host.ctx);
			assert.equal(host.calls.model, undefined, flag.join(" "));
			assert.equal(host.calls.thinkingLevel, undefined, flag.join(" "));

			const dir = await tempDir();
			const previous = process.env.PI_CODING_AGENT_DIR;
			process.env.PI_CODING_AGENT_DIR = dir;
			try {
				await runProfileCommand("openai", host.ctx, host.pi);
			} finally {
				if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
				else process.env.PI_CODING_AGENT_DIR = previous;
			}
			assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" });
		}
	} finally {
		process.argv = argv;
	}
});

test("a model outside the catalog or without credentials keeps the session's model", async () => {
	const missing = stubHost(settings({ profile: "openai" }));
	await missing.handlers.get("session_start")?.({ reason: "startup" }, missing.ctx);
	assert.equal(missing.calls.model, undefined);
	assert.match(missing.notified[0] ?? "", /Profile "openai": openai\/gpt-5\.4 is not in the model catalog/);

	freshProcess();

	const noAuth = stubHost(settings({ profile: "openai" }), {
		model: { provider: "openai", id: "gpt-5.4" },
		auth: false,
	});
	await noAuth.handlers.get("session_start")?.({ reason: "startup" }, noAuth.ctx);
	assert.match(noAuth.notified[0] ?? "", /no usable credentials for openai\/gpt-5\.4/);
	assert.equal(noAuth.calls.thinkingLevel, undefined, "a model that did not apply sets no level");
});

test("no profile, an unknown name and a name-less choice warn instead of applying", async () => {
	const none = stubHost(settings(undefined));
	const result = await applyProfile(activeProfile(none.pi.getSettings()), none.ctx, none.pi);
	assert.deepEqual(result, { applied: false, note: "no profile" });
	assert.equal(none.calls.model, undefined);
	assert.deepEqual(none.notified, []);

	const unknown = stubHost(settings({ profile: "nope" }));
	await unknown.handlers.get("session_start")?.({ reason: "startup" }, unknown.ctx);
	assert.match(unknown.notified[0] ?? "", /"nope" is not a known profile/);
	assert.equal(unknown.calls.model, undefined);

	freshProcess();

	const empty = stubHost(settings({ profile: "work", profiles: { work: {} } }));
	await empty.handlers.get("session_start")?.({ reason: "startup" }, empty.ctx);
	assert.match(empty.notified[0] ?? "", /names no provider and model/);
	assert.equal(empty.calls.model, undefined);
});

test("without a registry the profile does not apply and nothing throws", async () => {
	const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	const result = await applyProfile(activeProfile(host.pi.getSettings()), { ui: host.ctx.ui }, host.pi);
	assert.equal(result.applied, false);
	assert.equal(host.calls.model, undefined);
});

// --- the command -----------------------------------------------------------

test("/pibbi profile <name> persists the switch, applies it at once and beats settings", async () => {
	const dir = await tempDir();
	const file = settingsFilePath(dir);
	await fs.writeFile(
		file,
		JSON.stringify({ pibbi: { profile: "glm", profiles: { openai: { model: "gpt-5.4" } } }, skills: [] }),
	);
	const host = stubHost(settings({ profile: "glm", profiles: GLM }), { model: { provider: "openai", id: "gpt-5.4" } });
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		await runProfileCommand("openai", host.ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}

	const written = JSON.parse(await fs.readFile(file, "utf8"));
	assert.equal(written.pibbi.profile, "openai");
	assert.deepEqual(written.skills, []);
	assert.deepEqual(written.pibbi.profiles, { openai: { model: "gpt-5.4" } });
	assert.equal(activeProfile(host.pi.getSettings()).name, "openai");
	assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" });
	assert.equal(host.calls.thinkingLevel, "medium");
	assert.match(host.sent.at(-1) ?? "", /^Profile: /);
	assert.match(host.sent.at(-1) ?? "", /saved to /);
	assert.match(host.sent.at(-1) ?? "", /running openai\/gpt-5\.4 \(thinking medium\)/);
	assert.match(host.sent.at(-1) ?? "", /Session: openai\/gpt-5\.4 \(thinking medium\)/);
});

test("/pibbi profile reports the active profile and refuses an unknown name", async () => {
	const host = stubHost(settings({ profile: "glm", profiles: GLM }), {
		model: { provider: "openrouter", id: "glm-4.6" },
	});
	await runProfileCommand(
		"",
		{ ...host.ctx, model: { provider: "openrouter", id: "glm-4.6" }, thinkingLevel: "medium" },
		host.pi,
	);
	assert.match(host.sent[0] ?? "", /^Profile: glm — /);
	assert.match(host.sent[0] ?? "", /Session: openrouter\/glm-4\.6 \(thinking medium\)/);
	assert.equal(host.calls.model, undefined, "viewing a profile never changes the model");

	await runProfileCommand("nope", host.ctx, host.pi);
	assert.match(host.notified.at(-1) ?? "", /Unknown profile "nope"\. Available: openai, mistral, glm/);
	assert.equal(activeProfile(host.pi.getSettings()).name, "glm", "a refused switch changes nothing");
});

test("the footer names the active profile from session start, follows a switch and clears without one", async () => {
	const statuses = new Map<string, string | undefined>();
	const withFooter = (host: StubHost) => ({
		...host.ctx,
		ui: {
			...host.ctx.ui,
			setStatus: (key: string, text: string | undefined) => void statuses.set(key, text),
			theme: { fg: (color: string, text: string) => `<${color}>${text}` },
		},
	});
	const host = stubHost(settings({ profile: "openai", profiles: GLM }), { model: { provider: "openai", id: "gpt-5.4" } });
	await host.handlers.get("session_start")?.({ reason: "startup" }, withFooter(host));
	assert.equal(statuses.get("pibbi-profile"), "<dim>openai");

	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = await tempDir();
	try {
		await runProfileCommand("glm", withFooter(host), host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}
	assert.equal(statuses.get("pibbi-profile"), "<dim>glm");

	setSwitchedProfile(undefined);
	const none = stubHost(settings(undefined));
	await none.handlers.get("session_start")?.({ reason: "new" }, withFooter(none));
	assert.equal(statuses.get("pibbi-profile"), undefined);
});

test("a host whose theme is not initialised still gets the profile's model", async () => {
	const host = stubHost(settings({ profile: "openai" }), { model: { provider: "openai", id: "gpt-5.4" } });
	const ui = {
		...host.ctx.ui,
		setStatus: () => undefined,
		get theme(): never {
			throw new Error("Theme not initialized");
		},
	};
	await host.handlers.get("session_start")?.({ reason: "startup" }, { ...host.ctx, ui });
	assert.deepEqual(host.calls.model, { provider: "openai", id: "gpt-5.4" });
});

test("a completed profile name holding a space switches to that profile", async () => {
	const host = stubHost(settings({ profiles: { "my work": GLM.glm } }), { model: { provider: "openrouter", id: "glm-4.6" } });
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = await tempDir();
	try {
		await runProfileCommand("my work", host.ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}
	assert.deepEqual(host.calls.model, { provider: "openrouter", id: "glm-4.6" });
});

test("completions list every profile with its model and mark the active one", () => {
	assert.deepEqual(profileCompletions(settings({ profile: "glm", profiles: { ...GLM, bare: {} } })), [
		{ value: "profile openai", label: "profile openai", description: "openai/gpt-5.4 (thinking medium)" },
		{ value: "profile mistral", label: "profile mistral", description: "vibe/mistral-5-0-flash (thinking high)" },
		{ value: "profile bare", label: "profile bare", description: "not configured" },
		{ value: "profile glm", label: "profile glm", description: "active, openrouter/glm-4.6 (thinking medium)" },
	]);
});

test("a switch whose save fails still applies to the session and says so", async () => {
	const host = stubHost(settings({ profile: "openai", profiles: GLM }), {
		model: { provider: "openrouter", id: "glm-4.6" },
	});
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = path.join(await tempDir(), "not-a-directory");
	await fs.writeFile(process.env.PI_CODING_AGENT_DIR, "not a directory");
	try {
		await runProfileCommand("glm", host.ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}
	assert.equal(activeProfile(host.pi.getSettings()).name, "glm");
	assert.match(host.notified[0] ?? "", /could not save/);
	assert.match(host.sent.at(-1) ?? "", /this session only/);
});

test("the profile report names the model, the tiers and every profile", () => {
	const active = resolveProfile(settings({ profile: "glm", profiles: GLM }));
	const report = profileReport(settings({ profile: "glm", profiles: GLM }), active);
	assert.match(report, /^Profile: glm — /);
	assert.match(report, /Model: openrouter\/glm-4\.6 \(thinking medium\)/);
	assert.match(report, /Tiers: cheap → openrouter\/glm-4\.6 \(thinking medium\), standard → /);
	assert.match(report, /openai — /);
	assert.match(report, /glm \(active, edited\)/);
	assert.match(report, /switch with \/pibbi profile <name>/);

	const none = profileReport(settings(undefined));
	assert.match(none, /^Profile: none — Pi's own model and thinking level/);
	assert.doesNotMatch(none, /\(active\)/);

	const edited = profileReport(
		settings({ profile: "work", profiles: { work: { provider: "openrouter", model: "z-ai/glm-4.6" } } }),
	);
	assert.match(edited, /work \(active, edited\) — User-defined profile\./);
});
