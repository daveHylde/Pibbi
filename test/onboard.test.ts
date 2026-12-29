/**
 * `/pibbi onboard`: the first-run wizard.
 *
 * Plan-building is checked as a pure function of what was detected: the role
 * question comes first (shipped and settings-defined presets), which profile
 * it recommends, what it tells the user to run by hand, and that a set or
 * declined step is not offered again. The command runs against a stub host
 * with a temporary agent directory, so `--check`, a
 * consented profile pick, a "never ask again" and an idempotent re-run are all
 * observed through the settings file they write (or do not write).
 */

import assert from "node:assert/strict";
import { promises as fs, readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

import { buildPlan, detect, type Detection } from "../extensions/onboard.ts";
import pibbiExtension from "../extensions/pibbi.ts";
import { setSwitchedProfile } from "../extensions/profile-config.ts";
import { loadRoles, readStickyRole } from "../extensions/role-config.ts";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-onboard-"));
	dirs.push(dir);
	return dir;
}
after(async () => {
	for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});
beforeEach(() => setSwitchedProfile(undefined));

function detection(overrides: Partial<Detection> = {}): Detection {
	return {
		role: undefined,
		profile: undefined,
		declined: [],
		authProviders: [],
		vibeModels: false,
		envKeys: [],
		twins: [],
		...overrides,
	};
}

test("no role in settings offers the role question with the default first", () => {
	const plan = buildPlan(detection(), {});
	assert.equal(plan.role.status, "offer");
	assert.equal(plan.role.role, "developer");
	assert.deepEqual(plan.role.options.map((option) => option.name), ["developer", "designer"]);
	assert.equal(plan.role.options[0].default, true);
	assert.equal(plan.role.options[0].description.length > 0, true);
});

test("a persisted role is reported as already set and not offered", () => {
	const plan = buildPlan(detection({ role: "designer" }), { settings: { pibbi: { role: "designer" } } });
	assert.equal(plan.role.status, "set");
	assert.equal(plan.role.role, "designer");
});

test("a persisted name that is not a role is offered again with the effective default", () => {
	const plan = buildPlan(detection({ role: "ghost" }), { settings: { pibbi: { role: "ghost" } } });
	assert.equal(plan.role.status, "offer");
	assert.equal(plan.role.role, "developer");
	assert.match(plan.role.note ?? "", /"ghost", which is not a role/);
	// Even a declined step cannot keep a broken name standing in for one.
	const declined = buildPlan(detection({ role: "ghost", declined: ["role"] }), { settings: { pibbi: { role: "ghost" } } });
	assert.equal(declined.role.status, "offer");
});

test("a declined role step stays declined until asked again", () => {
	assert.equal(buildPlan(detection({ declined: ["role"] }), {}).role.status, "declined");
	assert.equal(buildPlan(detection({ declined: ["role"] }), { again: true }).role.status, "offer");
});

test("a user role file is offered beside the shipped presets", async () => {
	const agentDir = await tempDir();
	await fs.mkdir(path.join(agentDir, "roles"));
	await fs.writeFile(path.join(agentDir, "roles", "reviewer.md"), "---\ndescription: Reviews diffs\n---\n");
	const cwd = await tempDir();
	const plan = buildPlan(detection(), { roles: loadRoles(cwd, agentDir) });
	assert.deepEqual(plan.role.options.map((option) => option.name).sort(), ["designer", "developer", "reviewer"]);
	assert.equal(plan.role.options.find((option) => option.default)?.name, "developer");
});

test("detect reads the sticky role, then a not-yet-migrated pibbi.role", async () => {
	const agentDir = await tempDir();
	assert.equal(detect({ env: {}, agentDir, settings: { pibbi: { role: "designer" } } }).role, "designer");
	assert.equal(detect({ env: {}, agentDir, settings: { pibbi: { role: "  " } } }).role, undefined);
	await fs.writeFile(path.join(agentDir, "role-state.json"), JSON.stringify({ role: "developer" }));
	assert.equal(detect({ env: {}, agentDir, settings: { pibbi: { role: "designer" } } }).role, "developer");
});

test("pi's stored credentials make that provider's profile the recommended, ready one", () => {
	const plan = buildPlan(detection({ authProviders: ["openai"] }), {});
	assert.equal(plan.model.status, "offer");
	assert.equal(plan.model.recommended, "openai");
	const openai = plan.model.options.find((option) => option.name === "openai");
	assert.equal(openai?.ready, true);
	assert.match(openai?.why ?? "", /pi has openai credentials/);
});

test("a provider key makes its profile the recommendation", () => {
	const plan = buildPlan(detection({ envKeys: ["OPENAI_API_KEY"] }), {});
	assert.equal(plan.model.recommended, "openai");
});

test("nothing detected recommends nothing", () => {
	assert.equal(buildPlan(detection(), {}).model.recommended, undefined);
});

test("the mistral profile is ready once pi lists Vibe's models, and never asks for a pi login", async () => {
	const option = (vibeModels: boolean) =>
		buildPlan(detection({ vibeModels }), {}).model.options.find((found) => found.name === "mistral")!;
	assert.equal(option(true).ready, true);
	assert.equal(option(false).ready, false);
	assert.match(option(false).todo ?? "", /pi-vibe-acp.*vibe --setup/);
	assert.doesNotMatch(option(false).todo ?? "", /\/login/);

	const agentDir = await tempDir();
	const store = path.join(agentDir, "models-store.json");
	const seen = () => detect({ env: {}, agentDir, settings: undefined }).vibeModels;
	assert.equal(seen(), false, "no model store");
	await fs.writeFile(store, JSON.stringify({ vibe: { models: [] } }));
	assert.equal(seen(), false, "a store with no Vibe models");
	await fs.writeFile(store, JSON.stringify({ vibe: { models: [{ id: "mistral-5-0-flash" }] } }));
	assert.equal(seen(), true);
});

test("a set profile is reported as already set and not offered", () => {
	const plan = buildPlan(detection({ profile: "openai" }), {});
	assert.equal(plan.model.status, "set");
	assert.equal(plan.model.profile, "openai");
});

test("a declined step stays declined until asked again", () => {
	assert.equal(buildPlan(detection({ declined: ["model"] }), {}).model.status, "declined");
	assert.equal(buildPlan(detection({ declined: ["model"] }), { again: true }).model.status, "offer");
});

test("a duplicate pi-starship install is surfaced in the statusline step", () => {
	const twin = { path: "npm:pi-starship", owns: "the footer", note: "remove it — Pibbi ships it." };
	const plan = buildPlan(detection({ twins: [twin] }), {});
	assert.ok(plan.statusline.some((line) => line.includes("npm:pi-starship")));
});

test("the compaction step suggests a reserve when none is pinned", () => {
	const plan = buildPlan(detection(), {});
	assert.match(plan.compaction, /compaction\.modelOverrides\["provider\/modelId"\]\.reserveTokens/);
	assert.doesNotMatch(plan.compaction, /compaction\.reserveTokens/);
	assert.match(plan.compaction, /150000/);
});

test("a pinned global reserve or per-model override silences the compaction step", () => {
	assert.match(buildPlan(detection(), { settings: { compaction: { reserveTokens: 850000 } } }).compaction, /nothing to do/);
	assert.match(
		buildPlan(detection(), {
			settings: { compaction: { modelOverrides: { "openrouter/glm-5.3-flash": { reserveTokens: 850000 } } } },
		}).compaction,
		/nothing to do/,
	);
	assert.match(buildPlan(detection(), { settings: { compaction: {} } }).compaction, /reserveTokens/);
	assert.match(buildPlan(detection(), { settings: { compaction: { modelOverrides: {} } } }).compaction, /reserveTokens/);
});

test("detect reads auth.json key names and known env keys only", async () => {
	const agentDir = await tempDir();
	await fs.writeFile(path.join(agentDir, "auth.json"), JSON.stringify({ "openrouter": { type: "api_key", key: "x" } }));
	const found = detect({
		env: { PATH: "", OPENAI_API_KEY: "sk", UNRELATED_KEY: "y" },
		agentDir,
		settings: { pibbi: { role: "designer", profile: "openai", onboard: { declined: ["model"] } } },
	});
	assert.deepEqual(found.role, "designer");
	assert.deepEqual(found.authProviders, ["openrouter"]);
	assert.deepEqual(found.envKeys, ["OPENAI_API_KEY"]);
	assert.equal(found.profile, "openai");
	assert.deepEqual(found.declined, ["model"]);
});

// --- the command, against a stub host --------------------------------------

interface Run {
	sent: string[];
	selects: Array<{ title: string; items: string[] }>;
}

type Pick = (title: string, items: string[]) => string | undefined;

const SKIP_NOW = "Skip for now — writes nothing";
const NEVER = "Skip, never ask again";
const skipRole: Pick = (title) => (title.startsWith("Role") ? SKIP_NOW : undefined);

async function setup(): Promise<{ agentDir: string; file: string; run: (args: string, pick?: Pick, hasUI?: boolean) => Promise<Run> }> {
	const agentDir = await tempDir();
	await fs.writeFile(path.join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "x" } }));
	const file = path.join(agentDir, "settings.json");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.OPENAI_API_KEY;
	const readSettings = (): Record<string, unknown> => {
		try {
			return JSON.parse(readFileSync(file, "utf8"));
		} catch {
			return {};
		}
	};
	let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
	const sent: string[] = [];
	pibbiExtension({
		// The roles extension is not loaded in these tests; a role pick still switches the session.
		registerCommand: (_name, options) => {
			handler = options.handler;
		},
		exec: async () => ({ code: 0 }),
		sendMessage: (message) => {
			sent.push(message.content);
		},
		getSettings: readSettings,
		setModel: async () => true,
		setThinkingLevel: () => undefined,
	});
	const run = async (
		args: string,
		pick?: (title: string, items: string[]) => string | undefined,
		hasUI = true,
	): Promise<Run> => {
		sent.length = 0;
		const selects: Run["selects"] = [];
		await handler?.(`onboard ${args}`.trim(), {
			hasUI,
			modelRegistry: { find: (provider: string, id: string) => ({ provider, id }) },
			ui: {
				confirm: async () => true,
				notify: () => undefined,
				select: async (title: string, items: string[]) => {
					selects.push({ title, items });
					return pick?.(title, items);
				},
			},
		});
		return { sent: [...sent], selects };
	};
	return { agentDir, file, run };
}

async function exists(file: string): Promise<boolean> {
	return fs.access(file).then(
		() => true,
		() => false,
	);
}

test("/pibbi onboard --check prints the plan and writes nothing", async () => {
	const { file, run } = await setup();
	const result = await run("--check", () => {
		throw new Error("--check must not ask");
	});
	assert.equal(await exists(file), false);
	assert.equal(result.selects.length, 0);
	const report = result.sent.join("\n");
	assert.match(report, /openai/);
	assert.match(report, /\/pibbi doctor/);
});

test("picking a role persists it as the sticky role", async () => {
	const { agentDir, file, run } = await setup();
	const result = await run("", (title, items) => (title.startsWith("Role") ? items.find((item) => item.startsWith("designer")) : SKIP_NOW));
	assert.equal(result.selects.length, 2, "the role question is followed by the model question");
	assert.ok(result.selects[0].title.includes(path.join(agentDir, "role-state.json")), "the question names the file it writes");
	assert.equal(readStickyRole(agentDir), "designer");
	assert.equal(await exists(file), false, "settings are not touched");
	assert.match(result.sent.at(-1) ?? "", /Role: already set — designer/);

	const second = await run("", (title) => {
		if (title.startsWith("Model")) return SKIP_NOW;
		throw new Error(`an already-set step must not ask (${title})`);
	});
	assert.equal(second.selects.length, 1, "the set role never asks again");
	assert.match(second.selects[0].title, /^Model profile /);
	assert.match(second.sent.join("\n"), /Role: already set/);
});

test("picking a profile sets it through /pibbi profile, and the question names the write", async () => {
	const { file, run } = await setup();
	const first = await run("", (title, items) =>
		title.startsWith("Role")
			? "Skip for now \u2014 writes nothing"
			: items.find((item) => item.startsWith("openai")),
	);
	assert.equal(first.selects.length, 2);
	assert.match(first.selects[0].title, /^Role /);
	assert.ok(first.selects[1].title.includes(file), "the question names the settings file it writes");
	assert.match(first.selects[1].title, /pibbi\.profile/);
	assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pibbi.profile, "openai");
	assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pibbi.role, undefined);
	assert.match(first.sent.at(-1) ?? "", /openai/);

	const before = await fs.readFile(file, "utf8");
	// The role was only skipped, so the second run asks it again; the set profile never asks.
	const second = await run("", (title) => {
		if (title.startsWith("Role")) return SKIP_NOW;
		throw new Error(`an already-set step must not ask (${title})`);
	});
	assert.equal(second.selects.length, 1);
	assert.match(second.selects[0].title, /^Role /);
	assert.match(second.sent.join("\n"), /already set/i);
	assert.equal(await fs.readFile(file, "utf8"), before, "a second run writes nothing");
});

test("a skipped role step leaves the default active and is not remembered", async () => {
	const { file, run } = await setup();
	await run("", () => SKIP_NOW);
	assert.equal(await exists(file), false);

	// A skip is not a decline: the next run asks again.
	const again = await run("", () => SKIP_NOW);
	assert.equal(again.selects.length, 2);
});

test("skip for now writes nothing; never ask again is remembered until --again", async () => {
	const { file, run } = await setup();
	await run("", skipRole);
	await run("", (title, items) => (title.startsWith("Role") ? SKIP_NOW : items.find((item) => item.startsWith(NEVER))));
	assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).pibbi.onboard.declined, ["model"]);

	const quiet = await run("", (title) => {
		if (title.startsWith("Role")) return SKIP_NOW;
		throw new Error("a declined step must not ask");
	});
	assert.match(quiet.sent.join("\n"), /declined/i);

	const again = await run("--again", skipRole);
	assert.equal(again.selects.length, 2, "the skipped role is asked again beside the re-offered model");
});

test("declining both steps in one run keeps both declines", async () => {
	const { file, run } = await setup();
	await run("", (_title, items) => items.find((item) => item.startsWith(NEVER)));
	assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).pibbi.onboard.declined, ["role", "model"]);

	const quiet = await run("", () => {
		throw new Error("declined steps must not ask");
	});
	assert.match(quiet.sent.join("\n"), /declined/i);
});

test("only ready profiles are offered; with none ready it asks nothing and says what to run", async () => {
	const { agentDir, file, run } = await setup();
	const offered = await run("", skipRole);
	const modelSelect = offered.selects.find((select) => select.title.startsWith("Model profile"));
	assert.deepEqual(modelSelect?.items.filter((item) => !item.startsWith("Skip")).map((item) => item.split(" ")[0]), ["openai"]);

	await fs.rm(path.join(agentDir, "auth.json"));
	const none = await run("", skipRole);
	assert.equal(none.selects.length, 1, "only the role question is asked when no profile is ready");
	assert.match(none.selects[0].title, /^Role /);
	assert.equal(await exists(file), false);
	assert.match(none.sent.join("\n"), /\/login openai/);
});

test("without a UI the command prints the plan and writes nothing", async () => {
	const { file, run } = await setup();
	const result = await run("", undefined, false);
	assert.equal(result.selects.length, 0);
	assert.equal(await exists(file), false);
	assert.match(result.sent.join("\n"), /openai/);
});

test("onboard completes as a /pibbi subcommand", async () => {
	let completions: ((prefix: string) => unknown) | undefined;
	pibbiExtension({
		registerCommand: (_name, options) => {
			completions = options.getArgumentCompletions;
		},
		exec: async () => ({ code: 0 }),
		sendMessage: () => undefined,
		getSettings: () => ({}),
		setModel: async () => true,
		setThinkingLevel: () => undefined,
	});
	assert.deepEqual(completions?.("on"), [{ value: "onboard", label: "onboard" }]);
});
