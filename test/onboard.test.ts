/**
 * `/pibbi onboard`: the first-run wizard.
 *
 * Plan-building is checked as a pure function of what was detected: which
 * profile it recommends, what it tells the user to run by hand, and that a set
 * or declined step is not offered again. The command runs against a stub host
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
		profile: undefined,
		declined: [],
		authProviders: [],
		envKeys: [],
		twins: [],
		...overrides,
	};
}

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
	const opencode = plan.model.options.find((option) => option.name === "opencode-go");
	assert.equal(opencode?.ready, false);
	assert.match(opencode?.todo ?? "", /\/login opencode-go|OPENCODE_API_KEY/);
	assert.equal(buildPlan(detection({ authProviders: ["opencode-go"] }), {}).model.recommended, "opencode-go");
});

test("nothing detected recommends nothing", () => {
	assert.equal(buildPlan(detection(), {}).model.recommended, undefined);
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
	assert.match(plan.compaction, /compaction\.reserveTokens/);
	assert.match(plan.compaction, /150000/);
});

test("a pinned global reserve or per-model override silences the compaction step", () => {
	assert.match(buildPlan(detection(), { settings: { compaction: { reserveTokens: 850000 } } }).compaction, /nothing to do/);
	assert.match(
		buildPlan(detection(), {
			settings: { compaction: { modelOverrides: { "opencode-go/glm-5.3-flash": { reserveTokens: 850000 } } } },
		}).compaction,
		/nothing to do/,
	);
	assert.match(buildPlan(detection(), { settings: { compaction: {} } }).compaction, /reserveTokens/);
	assert.match(buildPlan(detection(), { settings: { compaction: { modelOverrides: {} } } }).compaction, /reserveTokens/);
});

test("detect reads auth.json key names and known env keys only", async () => {
	const agentDir = await tempDir();
	await fs.writeFile(path.join(agentDir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api_key", key: "x" } }));
	const found = detect({
		env: { PATH: "", OPENAI_API_KEY: "sk", UNRELATED_KEY: "y" },
		agentDir,
		settings: { pibbi: { profile: "openai", onboard: { declined: ["model"] } } },
	});
	assert.deepEqual(found.authProviders, ["opencode-go"]);
	assert.deepEqual(found.envKeys, ["OPENAI_API_KEY"]);
	assert.equal(found.profile, "openai");
	assert.deepEqual(found.declined, ["model"]);
});

// --- the command, against a stub host --------------------------------------

interface Run {
	sent: string[];
	selects: Array<{ title: string; items: string[] }>;
}

async function setup(): Promise<{ agentDir: string; file: string; run: (args: string, pick?: (items: string[]) => string | undefined, hasUI?: boolean) => Promise<Run> }> {
	const agentDir = await tempDir();
	await fs.writeFile(path.join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "x" } }));
	const file = path.join(agentDir, "settings.json");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.OPENAI_API_KEY;
	delete process.env.OPENCODE_API_KEY;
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
	const run = async (args: string, pick?: (items: string[]) => string | undefined, hasUI = true): Promise<Run> => {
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
					return pick?.(items);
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

test("picking a profile sets it through /pibbi profile, and the question names the write", async () => {
	const { file, run } = await setup();
	const first = await run("", (items) => items.find((item) => item.startsWith("openai")));
	assert.equal(first.selects.length, 1);
	assert.ok(first.selects[0].title.includes(file), "the question names the settings file it writes");
	assert.match(first.selects[0].title, /pibbi\.profile/);
	assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pibbi.profile, "openai");
	assert.match(first.sent.at(-1) ?? "", /openai/);

	const before = await fs.readFile(file, "utf8");
	const second = await run("", () => {
		throw new Error("an already-set step must not ask");
	});
	assert.equal(second.selects.length, 0);
	assert.match(second.sent.join("\n"), /already set/i);
	assert.equal(await fs.readFile(file, "utf8"), before, "a second run writes nothing");
});

test("skip for now writes nothing; never ask again is remembered until --again", async () => {
	const { file, run } = await setup();
	await run("", (items) => items.find((item) => item.startsWith("Skip for now")));
	assert.equal(await exists(file), false);

	await run("", (items) => items.find((item) => item.startsWith("Skip, never ask again")));
	assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).pibbi.onboard.declined, ["model"]);

	const quiet = await run("", () => {
		throw new Error("a declined step must not ask");
	});
	assert.match(quiet.sent.join("\n"), /declined/i);

	const again = await run("--again", () => undefined);
	assert.equal(again.selects.length, 1);
});

test("only ready profiles are offered; with none ready it asks nothing and says what to run", async () => {
	const { agentDir, file, run } = await setup();
	const offered = await run("", () => undefined);
	assert.deepEqual(offered.selects[0].items.filter((item) => !item.startsWith("Skip")).map((item) => item.split(" ")[0]), ["openai"]);

	await fs.rm(path.join(agentDir, "auth.json"));
	const none = await run("", () => {
		throw new Error("nothing ready, nothing to ask");
	});
	assert.equal(none.selects.length, 0);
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
