/**
 * Roles: role files, the selection model, sticky state, the handoff carry and
 * the extension hooks.
 *
 * Role files are parsed and merged from three directories (package presets,
 * the agent directory, the repo), so each frontmatter field, the precedence and
 * the default are checked on real files in temp directories. The extension is
 * driven through a stub host that records tool sets, pins, model and thinking
 * changes, so startup precedence, `/role`, `/role-session` and the per-run
 * prompt filters are exercised without Pi.
 */

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";

import rolesExtension from "../extensions/roles.ts";
import statusIconsExtension from "../extensions/status-icons.ts";
import {
	allows,
	carryFailure,
	DEFAULT_ROLE,
	defaultRole,
	extensionEnabled,
	loadRoles,
	matchesPattern,
	migrateRoleSetting,
	parseRole,
	parseRoleSessionArgs,
	promptAllowed,
	readStickyRole,
	roleProblems,
	roleSessionCarry,
	roleSessionCommand,
	ruleAllowed,
	sessionRole,
	setIconsEnabled,
	setRoleSessionCarry,
	skillAllowed,
	statePath,
	writeStickyRole,
	type RoleSessionCarry,
	type ThinkingLevel,
} from "../extensions/role-config.ts";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = path.join(PACKAGE_ROOT, "skills");
const tempDirs: string[] = [];
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
let agentDir = "";

async function tempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-role-"));
	tempDirs.push(dir);
	return dir;
}

beforeEach(async () => {
	agentDir = await tempDir();
	process.env.PI_CODING_AGENT_DIR = agentDir;
	setIconsEnabled(true);
	setRoleSessionCarry(undefined);
});

afterEach(() => {
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
});

after(async () => {
	for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

/** A repo root with these `.pi/roles/<name>.md` files. */
async function repo(files: Record<string, string> = {}): Promise<string> {
	const root = await tempDir();
	await fs.mkdir(path.join(root, ".pi", "roles"), { recursive: true });
	for (const [name, text] of Object.entries(files)) {
		await fs.writeFile(path.join(root, ".pi", "roles", `${name}.md`), text);
	}
	return root;
}

function byName(cwd: string, name: string) {
	const found = loadRoles(cwd).find((role) => role.name === name);
	assert.ok(found, `missing role ${name}`);
	return found;
}

// --- role files ------------------------------------------------------------

test("parseRole_EveryFrontmatterField_IsRead", () => {
	const role = parseRole(
		"demo",
		[
			"---",
			"description: Reviewer: reads, never writes",
			"thinkingLevel: medium",
			"tools: -edit, -write",
			"sections: -pibbi_one_slice",
			"context: minimal",
			"skills: code-review, suite:productivity",
			"rules: output-style",
			"extensions: icons, !lsp",
			"prompts: review",
			"default: true",
			"---",
			"Do the thing.",
			"",
		].join("\n"),
	);
	assert.equal(role.name, "demo");
	assert.equal(role.description, "Reviewer: reads, never writes");
	assert.equal(role.thinkingLevel, "medium");
	assert.deepEqual(role.removeTools, ["edit", "write"]);
	assert.deepEqual(role.dropSections, ["pibbi_one_slice"]);
	assert.equal(role.context, "minimal");
	assert.deepEqual(role.skills, ["code-review", "suite:productivity"]);
	assert.deepEqual(role.rules, ["output-style"]);
	assert.deepEqual(role.extensions, ["icons", "!lsp"]);
	assert.deepEqual(role.prompts, ["review"]);
	assert.equal(role.isDefault, true);
	assert.equal(role.body, "Do the thing.");
	assert.deepEqual(role.problems, []);
});

test("parseRole_OmittedFields_NarrowNothing", () => {
	const role = parseRole("plain", "Just a body.\n");
	assert.equal(role.description, "");
	assert.equal(role.thinkingLevel, undefined);
	assert.deepEqual(role.removeTools, []);
	assert.deepEqual(role.dropSections, []);
	assert.equal(role.context, "full");
	assert.equal(role.skills, undefined);
	assert.equal(role.rules, undefined);
	assert.equal(role.extensions, undefined);
	assert.equal(role.prompts, undefined);
	assert.equal(role.isDefault, false);
	assert.equal(role.body, "Just a body.");
});

test("parseRole_EmptySelectionKey_SelectsNothing", () => {
	const role = parseRole("bare", "---\nskills:\nextensions:\n---\n");
	assert.deepEqual(role.skills, []);
	assert.deepEqual(role.extensions, []);
	assert.equal(extensionEnabled(role, "icons"), false);
});

test("parseRole_WrappedList_KeepsContinuationLines", () => {
	const role = parseRole("x", "---\ntools: -agent_browser,\n  -lsp_*\nsections: -agent_browser\n---\nbody\n");
	assert.deepEqual(role.removeTools, ["agent_browser", "lsp_*"]);
	assert.deepEqual(role.dropSections, ["agent_browser"]);
});

test("parseRole_BadValuesAndUnknownKeys_AreReportedAsProblems", () => {
	const role = parseRole("typo", "---\nthinkingLevel: loud\ncontext: tiny\nskils: tdd\ndefault: yes\n---\n");
	assert.equal(role.thinkingLevel, undefined);
	assert.equal(role.context, "full");
	assert.equal(role.isDefault, false);
	assert.deepEqual(role.problems, [
		'typo: thinkingLevel "loud" is not a thinking level',
		'typo: context "tiny" is not minimal or full',
		'typo: default "yes" is not true or false',
		'typo: unknown key "skils"',
	]);
});

test("matchesPattern_Glob_NeverOverMatches", () => {
	assert.equal(matchesPattern("lsp_hover", ["lsp_*"]), true);
	assert.equal(matchesPattern("lsp", ["lsp_*"]), false);
	assert.equal(matchesPattern("agent_browser_code", ["agent_browser"]), false);
	assert.equal(matchesPattern("jev", ["jev"]), true);
});

test("allows_ExclusionOmittedAndEmpty_FollowPibbiFilterIdiom", () => {
	assert.equal(allows([], ["anything"]), false);
	assert.equal(allows(undefined, ["anything"]), true);
	assert.equal(allows(["*"], ["anything"]), true);
	assert.equal(allows(["eng*"], ["engineering"]), true);
	assert.equal(allows(["suite:engineering", "!code-review"], ["code-review", "suite:engineering"]), false);
	assert.equal(allows(["!engineering"], ["productivity"]), true);
	assert.equal(allows(["!*"], ["anything"]), false);
	assert.equal(allows([" ", ""], ["anything"]), false);
});

test("skillAllowed_PibbiSkill_MatchesNameOrSuite", () => {
	const role = parseRole("r", "---\nskills: suite:productivity, tdd\n---\n");
	assert.equal(skillAllowed(role, { name: "grilling", suite: "productivity" }), true);
	assert.equal(skillAllowed(role, { name: "tdd", suite: "engineering" }), true);
	assert.equal(skillAllowed(role, { name: "to-spec", suite: "engineering" }), false);
	// A bare suite name is a skill name, not a suite.
	assert.equal(skillAllowed(parseRole("s", "---\nskills: engineering\n---\n"), { name: "tdd", suite: "engineering" }), false);
});

test("skillAllowed_OtherSkill_FilteredOnlyUnderMinimalContext", () => {
	const full = parseRole("f", "---\nskills: tdd\n---\n");
	const minimal = parseRole("m", "---\ncontext: minimal\nskills: tdd, issue-tracker\n---\n");
	assert.equal(skillAllowed(full, { name: "issue-tracker" }), true);
	assert.equal(skillAllowed(minimal, { name: "issue-tracker" }), true);
	assert.equal(skillAllowed(minimal, { name: "popcorn" }), false);
	assert.equal(skillAllowed(parseRole("o", "---\ncontext: minimal\n---\n"), { name: "popcorn" }), true);
});

test("ruleExtensionPrompt_Selection_MatchesIdTagOrName", () => {
	const role = parseRole("r", "---\nrules: output-style\nextensions: icons\nprompts: review\n---\n");
	assert.equal(ruleAllowed(role, "output-style", "pibbi_output_style"), true);
	assert.equal(ruleAllowed(role, "user-input", "pibbi_user_input"), false);
	assert.equal(ruleAllowed(parseRole("t", "---\nrules: pibbi_user_input\n---\n"), "user-input", "pibbi_user_input"), true);
	assert.equal(extensionEnabled(role, "icons"), true);
	assert.equal(extensionEnabled(role, "lsp"), false);
	assert.equal(promptAllowed(role, "review"), true);
	assert.equal(promptAllowed(role, "other"), false);
});

// --- presets, levels and the default ---------------------------------------

test("loadRoles_NoRepoRoles_ShipsDeveloperAndDesignerPresets", async () => {
	const cwd = await tempDir();
	assert.deepEqual(
		loadRoles(cwd).map((role) => role.name),
		["designer", "developer"],
	);
	const developer = byName(cwd, "developer");
	for (const suite of ["engineering", "productivity", "misc", "in-progress", "pibbi"]) {
		assert.equal(skillAllowed(developer, { name: "any", suite }), true, suite);
	}
	for (const id of ["worktree-changes", "process-waits", "user-input", "output-style", "subagent-dispatch", "main-thread-writes", "one-slice", "human-steps", "smallest-change", "retro-notes"]) {
		assert.equal(ruleAllowed(developer, id, `pibbi_${id.replaceAll("-", "_")}`), true, id);
	}
	for (const id of ["icons", "lsp", "dap", "jev"]) assert.equal(extensionEnabled(developer, id), true, id);

	const designer = byName(cwd, "designer");
	assert.equal(skillAllowed(designer, { name: "to-spec", suite: "engineering" }), false);
	assert.equal(skillAllowed(designer, { name: "software-factory", suite: "in-progress" }), false);
	assert.equal(skillAllowed(designer, { name: "grilling", suite: "productivity" }), true);
	assert.equal(skillAllowed(designer, { name: "setup-pre-commit", suite: "misc" }), true);
	// Pibbi's skills that sat in productivity/ before skills/pibbi/ existed stay with the designer.
	for (const name of ["catch", "herr-nilsson", "spec-branch", "auto-handoff"]) {
		assert.equal(skillAllowed(designer, { name, suite: "pibbi" }), true, name);
	}
	// herr-nilsson starts lille-gubben on its skill, and lille-gubben runs the merge train and hands the user's own
	// steps to a wizard, so the role that ships herr-nilsson ships all three.
	assert.equal(skillAllowed(designer, { name: "lille-gubben", suite: "pibbi" }), true);
	// herr-nilsson's spec sessions always start with grill-with-docs, so every role that ships herr-nilsson loads it.
	assert.equal(skillAllowed(designer, { name: "grill-with-docs", suite: "engineering" }), true);
	assert.equal(skillAllowed(designer, { name: "merge-train", suite: "pibbi" }), true);
	assert.equal(skillAllowed(designer, { name: "wizard", suite: "engineering" }), true);
	assert.equal(skillAllowed(designer, { name: "shippediduda", suite: "pibbi" }), false);
	assert.equal(ruleAllowed(designer, "user-input", "pibbi_user_input"), true);
	assert.equal(ruleAllowed(designer, "output-style", "pibbi_output_style"), true);
	assert.equal(ruleAllowed(designer, "worktree-changes", "pibbi_worktree_changes"), false);
	assert.equal(extensionEnabled(designer, "icons"), true);
	for (const id of ["lsp", "dap", "jev"]) assert.equal(extensionEnabled(designer, id), false, id);
	assert.equal(promptAllowed(designer, "anything"), true);
});

test("loadRoles_SameNameInLaterLevel_ReplacesWholeRole", async () => {
	await fs.mkdir(path.join(agentDir, "roles"), { recursive: true });
	await fs.writeFile(path.join(agentDir, "roles", "designer.md"), "---\ndescription: mine\nskills: suite:engineering\n---\nPersonal.\n");
	await fs.writeFile(path.join(agentDir, "roles", "reviewer.md"), "---\ndescription: personal reviewer\n---\n");
	await fs.writeFile(path.join(agentDir, "roles", "notes.txt"), "not a role");
	const cwd = await repo({ reviewer: "---\ndescription: repo reviewer\n---\n" });

	const roles = loadRoles(cwd);
	assert.deepEqual(
		roles.map((role) => role.name),
		["designer", "developer", "reviewer"],
	);
	const designer = byName(cwd, "designer");
	assert.equal(designer.description, "mine");
	assert.equal(designer.body, "Personal.");
	// No field merge: the preset's rules and extensions are gone with it.
	assert.equal(designer.rules, undefined);
	assert.equal(designer.extensions, undefined);
	assert.equal(byName(cwd, "reviewer").description, "repo reviewer");
	assert.equal(byName(cwd, "reviewer").path, path.join(cwd, ".pi", "roles", "reviewer.md"));
});

test("defaultRole_RepoMarksOne_ThatRoleWins", async () => {
	const cwd = await repo({ designer: "---\ndefault: true\n---\n" });
	assert.equal(defaultRole(loadRoles(cwd))?.name, "designer");
});

test("defaultRole_NoneMarked_IsDeveloper", async () => {
	assert.equal(DEFAULT_ROLE, "developer");
	assert.equal(defaultRole(loadRoles(await tempDir()))?.name, "developer");
	assert.equal(defaultRole([parseRole("solo", "")])?.name, "solo");
});

test("roleProblems_TwoDefaults_IsAProblem", async () => {
	const cwd = await repo({ designer: "---\ndefault: true\n---\n", reviewer: "---\ndefault: true\nthinkingLevel: loud\n---\n" });
	assert.deepEqual(roleProblems(loadRoles(cwd)), [
		'reviewer: thinkingLevel "loud" is not a thinking level',
		"more than one default role: designer, reviewer",
	]);
	assert.deepEqual(roleProblems(loadRoles(await tempDir())), []);
});

// --- sticky state ------------------------------------------------------------

test("stickyRole_WriteThenRead_RoundTripsInAgentDir", () => {
	assert.equal(statePath(), path.join(agentDir, "role-state.json"));
	assert.equal(readStickyRole(), undefined);
	writeStickyRole("designer");
	assert.equal(readStickyRole(), "designer");
});

test("migrateRoleSetting_PibbiRoleInSettings_MovesToRoleState", async () => {
	const settings = path.join(agentDir, "settings.json");
	await fs.writeFile(settings, JSON.stringify({ defaultModel: "glm-5", pibbi: { role: "designer", profile: "openai" } }));

	assert.equal(await migrateRoleSetting(), "designer");

	assert.equal(readStickyRole(), "designer");
	const written = JSON.parse(await fs.readFile(settings, "utf8"));
	assert.deepEqual(written, { defaultModel: "glm-5", pibbi: { profile: "openai" } });
	assert.equal(await migrateRoleSetting(), undefined, "a second run finds nothing to move");
});

test("migrateRoleSetting_RoleStateExists_KeepsItAndDropsOldKey", async () => {
	const settings = path.join(agentDir, "settings.json");
	await fs.writeFile(settings, JSON.stringify({ pibbi: { role: "designer" } }));
	writeStickyRole("developer");

	assert.equal(await migrateRoleSetting(), undefined);

	assert.equal(readStickyRole(), "developer");
	assert.equal(JSON.parse(await fs.readFile(settings, "utf8")).pibbi.role, undefined);
});

test("migrateRoleSetting_NoSettingsFile_DoesNothing", async () => {
	assert.equal(await migrateRoleSetting(), undefined);
	assert.equal(readStickyRole(), undefined);
});

// --- session pin and role-session arguments --------------------------------

test("sessionRole_SeveralPins_LatestWinsAndLegacyJobbiPinCounts", () => {
	const pins = [
		{ type: "custom", customType: "pibbi-session-role", data: { role: "designer" } },
		{ type: "custom", customType: "jobbi-session-role", data: { role: "developer" } },
		{ type: "custom", customType: "pibbi-session-role", data: {} },
		{ type: "custom", customType: "other", data: { role: "x" } },
		{ type: "message" },
	];
	assert.equal(sessionRole(pins), "developer");
	assert.equal(sessionRole([]), undefined);
});

test("parseRoleSessionArgs_FlagsFileAndFocus_AreSplit", () => {
	assert.deepEqual(parseRoleSessionArgs("/r.md"), { focus: "", doc: "/r.md" });
	assert.deepEqual(parseRoleSessionArgs("--role developer --model big-5 --thinking medium /s.md pick one"), {
		focus: "pick one",
		role: "developer",
		model: "big-5",
		minThinking: "medium",
		doc: "/s.md",
	});
	assert.deepEqual(parseRoleSessionArgs("--thinking loud /r.md"), {
		focus: "",
		error: "Unknown or invalid option --thinking loud",
		doc: "/r.md",
	});
	assert.deepEqual(parseRoleSessionArgs("--role"), { focus: "", error: "Unknown or invalid option --role", doc: undefined });
});

test("roleSessionCommand_ToolParams_RoundTripThroughParser", () => {
	const line = roleSessionCommand({ path: "/s.md", focus: "pick one", role: "developer", model: "m", minThinking: "high" });
	assert.equal(line, "/role-session --role developer --model m --thinking high /s.md pick one");
	const { doc, focus, ...carry } = parseRoleSessionArgs(line.slice("/role-session ".length));
	assert.deepEqual({ doc, focus, carry }, { doc: "/s.md", focus: "pick one", carry: { role: "developer", model: "m", minThinking: "high" } });
});

test("carryFailure_AskedButNeverApplied_FailsClosed", () => {
	assert.equal(carryFailure(undefined), undefined);
	assert.equal(carryFailure({}), undefined);
	assert.equal(carryFailure({ role: "developer", applied: true }), undefined);
	assert.match(carryFailure({ role: "developer" }) ?? "", /did not get its setup/);
	assert.equal(carryFailure({ error: "boom" }), "boom");
});

// --- the extension -----------------------------------------------------------

type Model = { provider: string; id: string };

interface HostOptions {
	cwd?: string;
	tools?: string[];
	entries?: unknown[];
	model?: Model;
	models?: Model[];
	authed?: string[];
	thinking?: ThinkingLevel;
	/** Highest level the model takes; higher requests clamp to it. */
	max?: ThinkingLevel;
	/** Thinking changes after this many are ignored (a model that stops obeying). */
	obeys?: number;
	throwOnPin?: boolean;
	hasUI?: boolean;
	settings?: Record<string, unknown>;
	commands?: unknown[];
}

const LEVEL_ORDER: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** A stub Pi host plus a context; records everything the extension does. */
async function host(o: HostOptions = {}) {
	const cwd = o.cwd ?? (await tempDir());
	const handlers = new Map<string, (...args: any[]) => any>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
	const state = {
		active: [...(o.tools ?? ["read", "bash", "edit", "lsp_hover", "dbg_start", "jev", "jevish"])],
		model: o.model ?? { provider: "acme", id: "mid-5" },
		thinking: o.thinking ?? ("medium" as ThinkingLevel),
		thinkingCalls: 0,
		pins: [] as string[],
		sent: [] as string[],
		notified: [] as string[],
		statuses: new Map<string, string>(),
		entries: [...(o.entries ?? [])] as unknown[],
	};
	const pi = {
		on: (event: string, handler: (...args: any[]) => any) => handlers.set(event, handler),
		registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, command),
		registerTool: (tool: { name: string; execute: (...args: any[]) => Promise<any> }) => tools.set(tool.name, tool),
		getActiveTools: () => [...state.active],
		setActiveTools: (names: string[]) => {
			state.active = [...names];
		},
		appendEntry: (customType: string, data: { role: string }) => {
			if (o.throwOnPin) throw new Error("appendEntry");
			state.pins.push(data.role);
			state.entries.push({ type: "custom", customType, data });
		},
		setModel: async (model: Model) => {
			if (!(o.authed ?? []).includes(`${model.provider}/${model.id}`)) return false;
			state.model = model;
			return true;
		},
		getThinkingLevel: () => state.thinking,
		setThinkingLevel: (level: ThinkingLevel) => {
			if (++state.thinkingCalls > (o.obeys ?? Infinity)) return;
			const max = o.max ?? "max";
			state.thinking = LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(max) ? max : level;
		},
		sendUserMessage: (text: string) => state.sent.push(text),
		getSettings: () => o.settings ?? {},
		getCommands: () => o.commands ?? [],
	};
	const ctx = {
		cwd,
		hasUI: o.hasUI ?? true,
		get model() {
			return state.model;
		},
		modelRegistry: {
			find: (provider: string, id: string) => (o.models ?? []).find((m) => m.provider === provider && m.id === id),
			getAvailable: () => o.models ?? [],
		},
		sessionManager: { getEntries: () => state.entries, getSessionFile: () => "/s.jsonl" },
		ui: {
			notify: (message: string) => state.notified.push(message),
			setStatus: (key: string, value: string) => state.statuses.set(key, value),
			theme: { fg: (color: string, text: string) => `<${color}>${text}` },
		},
	};
	rolesExtension(pi as unknown as Parameters<typeof rolesExtension>[0]);
	const start = (reason = "startup") => handlers.get("session_start")?.({ reason }, ctx);
	const run = (options: Record<string, unknown>) => {
		const event = { systemPromptOptions: options };
		handlers.get("before_agent_start")?.(event, ctx);
		return event.systemPromptOptions;
	};
	const role = (args: string) => commands.get("role")!.handler(args, ctx);
	return { cwd, state, handlers, commands, tools, ctx, start, run, role };
}

const status = (h: Awaited<ReturnType<typeof host>>) => h.state.statuses.get("pibbi-role");

test("sessionStart_NothingChosen_RunsDeveloper", async () => {
	const h = await host();
	await h.start();
	assert.equal(status(h), "<dim>developer");
	assert.equal(readStickyRole(), undefined, "startup never writes the sticky role");
});

test("sessionStart_RepoDefault_BeatsDeveloper", async () => {
	const h = await host({ cwd: await repo({ designer: "---\ndefault: true\n---\n" }) });
	await h.start();
	assert.equal(status(h), "<dim>designer");
});

test("sessionStart_StickyRole_BeatsRepoDefault", async () => {
	writeStickyRole("developer");
	const h = await host({ cwd: await repo({ designer: "---\ndefault: true\n---\n" }) });
	await h.start();
	assert.equal(status(h), "<dim>developer");
});

test("sessionStart_StickyRoleUnknownHere_FallsToDefault", async () => {
	writeStickyRole("astronaut");
	const h = await host();
	await h.start();
	assert.equal(status(h), "<dim>developer");
});

test("sessionStart_SessionPin_BeatsSticky", async () => {
	writeStickyRole("developer");
	const h = await host({ entries: [{ type: "custom", customType: "pibbi-session-role", data: { role: "designer" } }] });
	await h.start("resume");
	assert.equal(status(h), "<dim>designer");
	assert.equal(readStickyRole(), "developer");
});

test("sessionStart_OldPibbiRoleSetting_IsMigratedAndUsed", async () => {
	await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ pibbi: { role: "designer" } }));
	const h = await host();
	await h.start();
	assert.equal(status(h), "<dim>designer");
	assert.equal(readStickyRole(), "designer");
});

test("sessionStart_SettingsDefinedRoles_WarnTheyAreIgnored", async () => {
	const h = await host({ settings: { pibbi: { roles: { reviewer: {} } } } });
	await h.start();
	assert.match(h.state.notified.join("\n"), /pibbi\.roles is no longer read.*roles\/reviewer\.md/);
});

test("sessionStart_RoleProblems_AreWarned", async () => {
	const h = await host({ cwd: await repo({ a: "---\ndefault: true\n---\n", b: "---\ndefault: true\n---\n" }) });
	await h.start();
	assert.match(h.state.notified.join("\n"), /more than one default role: a, b/);
});

test("roleCommand_Name_SwitchesPersistsAndShowsStatus", async () => {
	const h = await host();
	await h.start();
	await h.role("designer");
	assert.equal(status(h), "<dim>designer");
	assert.equal(readStickyRole(), "designer");
	assert.match(h.state.notified.at(-1) ?? "", /^Role: designer/);
	assert.deepEqual(h.state.pins, [], "an unpinned session gets no pin");
});

test("roleCommand_UnknownName_IsRefusedAndChangesNothing", async () => {
	const h = await host();
	await h.start();
	await h.role("nope");
	assert.match(h.state.notified.at(-1) ?? "", /Unknown role "nope"\. Available: designer, developer/);
	assert.equal(status(h), "<dim>developer");
	assert.equal(readStickyRole(), undefined);
});

test("roleCommand_Bare_RotatesToNextRole", async () => {
	const h = await host();
	await h.start();
	await h.role("");
	assert.equal(status(h), "<dim>designer", "developer is last, so it wraps to designer");
	await h.role("");
	assert.equal(status(h), "<dim>developer");
});

test("roleCommand_List_MarksActiveAndDefault", async () => {
	const h = await host();
	await h.start();
	await h.role("list");
	const listing = h.state.notified.at(-1) ?? "";
	assert.match(listing, /designer — full context/);
	assert.match(listing, /developer \(active, default\) — full context/);
});

test("roleCommand_PinnedSession_MovesThePin", async () => {
	const h = await host({ entries: [{ type: "custom", customType: "pibbi-session-role", data: { role: "developer" } }] });
	await h.start("resume");
	await h.role("designer");
	assert.deepEqual(h.state.pins, ["designer"]);
});

test("tools_DesignerRole_RemovesExtensionToolsAndRoleTools", async () => {
	const cwd = await repo({ reviewer: "---\ntools: -edit, -dbg_*\n---\n" });
	const h = await host({ cwd });
	await h.start();
	assert.deepEqual(h.state.active, ["read", "bash", "edit", "lsp_hover", "dbg_start", "jev", "jevish"]);

	await h.role("designer");
	assert.deepEqual(h.state.active, ["read", "bash", "edit", "jevish"]);

	await h.role("reviewer");
	assert.deepEqual(h.state.active, ["read", "bash", "lsp_hover", "jev", "jevish"], "tools present at start come back");
});

test("tools_AddedAfterStart_SurviveASwitch", async () => {
	const h = await host();
	await h.start();
	h.state.active.push("chrome_tab");
	await h.role("designer");
	assert.ok(h.state.active.includes("chrome_tab"));
});

test("thinkingLevel_RoleDeclaresOne_IsSet", async () => {
	const h = await host({ cwd: await repo({ deep: "---\nthinkingLevel: xhigh\n---\n" }), thinking: "low" });
	await h.start();
	await h.role("deep");
	assert.equal(h.state.thinking, "xhigh");
});

test("thinkingLevel_SwitchToRoleWithoutOne_RestoresStartLevel", async () => {
	const h = await host({ cwd: await repo({ deep: "---\nthinkingLevel: xhigh\n---\n", plain: "---\n---\n" }), thinking: "low" });
	await h.start();
	await h.role("deep");
	await h.role("plain");
	assert.equal(h.state.thinking, "low");
});

test("thinkingLevel_ManualChangeUnderRoleWithoutOne_IsKeptOnSwitch", async () => {
	const h = await host({ cwd: await repo({ plain: "---\n---\n", other: "---\n---\n" }), thinking: "low" });
	await h.start();
	h.state.thinking = "high";
	await h.role("plain");
	await h.role("other");
	assert.equal(h.state.thinking, "high");
});

test("manifest_RolesLoadAfterProfiles_SoRoleAndCarryWinAtStart", async () => {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const extensions: string[] = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).pi.extensions;
	assert.ok(extensions.indexOf("./extensions/roles.ts") > extensions.indexOf("./extensions/profiles.ts"));
});

test("run_RoleBody_IsAppendedOnceAcrossTurns", async () => {
	const h = await host({ cwd: await repo({ developer: "---\n---\nBe brief.\n" }) });
	await h.start();
	const first = h.run({ appendSystemPrompt: "base", sections: {}, contextFiles: [], skills: [] });
	assert.equal(first.appendSystemPrompt, "base\n\nBe brief.");
	const second = h.run(first);
	assert.equal(second.appendSystemPrompt, "base\n\nBe brief.");
});

test("run_DroppedSections_AreRemovedFromPromptAndRequest", async () => {
	const h = await host({ cwd: await repo({ developer: "---\nsections: agent_*\n---\n" }) });
	await h.start();
	const options = h.run({ sections: { agent_browser: "x", keep: "y" }, contextFiles: [], skills: [] });
	assert.deepEqual(options.sections, { keep: "y" });

	const messages = [{ role: "system", sections: { agent_browser: "x", keep: "y" } }, { role: "user" }];
	const result = await h.handlers.get("context_with_system")?.({ messages });
	assert.deepEqual(result.messages[0].sections, { keep: "y" });
});

test("run_MinimalContext_DropsRepoContextFilesAndUnlistedSkills", async () => {
	const cwd = await repo({ developer: "---\ncontext: minimal\nskills: tdd, issue-tracker\n---\n" });
	const h = await host({ cwd });
	await h.start();
	const agentRules = { path: path.join(agentDir, "AGENTS.md") };
	const options = h.run({
		sections: {},
		contextFiles: [{ path: path.join(cwd, "AGENTS.md") }, agentRules],
		skills: [
			{ name: "tdd", filePath: path.join(SKILLS, "engineering", "tdd", "SKILL.md") },
			{ name: "to-spec", filePath: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") },
			{ name: "issue-tracker", filePath: path.join(cwd, ".agents", "skills", "issue-tracker", "SKILL.md") },
			{ name: "popcorn", filePath: path.join(cwd, ".agents", "skills", "popcorn", "SKILL.md") },
		],
	});
	assert.deepEqual(options.contextFiles, [agentRules]);
	assert.deepEqual(
		(options.skills as { name: string }[]).map((skill) => skill.name),
		["tdd", "issue-tracker"],
	);
});

test("run_FullContext_FiltersOnlyPibbiSkills", async () => {
	const h = await host();
	await h.start();
	await h.role("designer");
	const repoFile = { path: path.join(h.cwd, "AGENTS.md") };
	const options = h.run({
		sections: {},
		contextFiles: [repoFile],
		skills: [
			{ name: "to-spec", filePath: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") },
			{ name: "grilling", filePath: path.join(SKILLS, "productivity", "grilling", "SKILL.md") },
			{ name: "mine", filePath: path.join(os.homedir(), ".agents", "skills", "mine", "SKILL.md") },
		],
	});
	assert.deepEqual(options.contextFiles, [repoFile]);
	assert.deepEqual(
		(options.skills as { name: string }[]).map((skill) => skill.name),
		["grilling", "mine"],
	);
});

test("input_OutOfRoleSkillOrPrompt_IsAnsweredNotExpanded", async () => {
	const commands = [
		{ name: "skill:to-spec", source: "skill", sourceInfo: { path: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") } },
		{ name: "skill:grilling", source: "skill", sourceInfo: { path: path.join(SKILLS, "productivity", "grilling", "SKILL.md") } },
		{ name: "review", source: "prompt", sourceInfo: { path: path.join(PACKAGE_ROOT, "prompts", "review.md") } },
	];
	const cwd = await repo({ narrow: "---\nskills: suite:productivity\nprompts: other\n---\n" });
	const h = await host({ cwd, commands });
	await h.start();
	await h.role("narrow");
	const input = h.handlers.get("input")!;

	assert.deepEqual(input({ text: "/skill:to-spec" }, h.ctx), { action: "handled" });
	assert.match(h.state.notified.at(-1) ?? "", /\/skill:to-spec is a Pibbi engineering skill, outside role "narrow"/);
	assert.deepEqual(input({ text: "/review now" }, h.ctx), { action: "handled" });
	assert.match(h.state.notified.at(-1) ?? "", /\/review is a Pibbi prompt template, outside role "narrow"/);
	assert.equal(input({ text: "/skill:grilling" }, h.ctx), undefined);
	assert.equal(input({ text: "plain words" }, h.ctx), undefined);
});

test("icons_RoleWithoutIcons_RendersPlainMarks", async () => {
	let transform: ((markdown: string) => string) | undefined;
	statusIconsExtension({ registerMarkdownTransformer: (t: (markdown: string) => string) => (transform = t) });
	assert.ok(transform);
	const markdown = "✔ done\n";
	const h = await host({ cwd: await repo({ plain: "---\nextensions: lsp, dap\n---\n" }) });
	await h.start();
	assert.equal(transform(markdown), "\x1b[32m\u{f05e0}\x1b[39m  **done**\n");
	await h.role("plain");
	assert.equal(transform(markdown), markdown);
});

test("status_Headless_IsNotPublished", async () => {
	const h = await host({ hasUI: false });
	await h.start();
	assert.equal(status(h), undefined);
});

// --- role-session --------------------------------------------------------------

const big = { provider: "acme", id: "big-5" };
const copilot = { provider: "copilot", id: "big-5" };
const mid = { provider: "acme", id: "mid-5" };
const dev: RoleSessionCarry = { role: "developer", model: "big-5", minThinking: "medium" };

/** Start a `new` session carrying `carry`; report model, thinking, outcome and pins. */
async function carried(carry: RoleSessionCarry, o: HostOptions, reason = "new"): Promise<string> {
	const h = await host(o);
	setRoleSessionCarry(carry);
	await h.start(reason);
	setRoleSessionCarry(undefined);
	const failed = !!carry.error || (reason === "new" && !carry.applied);
	return `${h.state.model.provider}/${h.state.model.id} ${h.state.thinking} ${failed ? "failed" : "ok"} pin=${h.state.pins.join(",")}`;
}

test("roleSession_BareModelId_PrefersCurrentProviderAndRaisesThinking", async () => {
	assert.equal(
		await carried({ ...dev }, { model: mid, models: [mid, big, copilot], authed: ["acme/big-5", "copilot/big-5"], thinking: "low" }),
		"acme/big-5 medium ok pin=developer",
	);
});

test("roleSession_HigherThinking_IsNeverLowered", async () => {
	assert.equal(
		await carried({ ...dev }, { model: big, models: [big], authed: ["acme/big-5"], thinking: "xhigh" }),
		"acme/big-5 xhigh ok pin=developer",
	);
});

test("roleSession_BareModelId_FallsThroughToAuthedProvider", async () => {
	assert.equal(
		await carried({ ...dev }, { model: mid, models: [mid, big, copilot], authed: ["copilot/big-5"] }),
		"copilot/big-5 medium ok pin=developer",
	);
});

test("roleSession_MissingModel_FailsKeepsModelAndPinsNothing", async () => {
	const carry = { ...dev };
	assert.equal(
		await carried(carry, { model: mid, models: [mid], authed: ["acme/mid-5"], thinking: "high" }),
		"acme/mid-5 high failed pin=",
	);
	assert.match(carry.error ?? "", /could not get the model/);
	assert.doesNotMatch(carry.error ?? "", /David/);
});

test("roleSession_ExplicitProviderWithoutAuth_Fails", async () => {
	assert.equal(
		await carried({ model: "acme/big-5" }, { model: mid, models: [mid, big, copilot], authed: ["copilot/big-5"], thinking: "high" }),
		"acme/mid-5 high failed pin=",
	);
});

test("roleSession_FloorTheModelClamps_Fails", async () => {
	const carry: RoleSessionCarry = { role: "developer", minThinking: "medium" };
	assert.equal(await carried(carry, { model: mid, models: [mid], thinking: "off", max: "off" }), "acme/mid-5 off failed pin=");
	assert.match(carry.error ?? "", /cannot think deeply enough/);
});

test("roleSession_UnknownRole_FailsBeforeModelChanges", async () => {
	const carry = { ...dev, role: "astronaut" };
	assert.equal(
		await carried(carry, { model: mid, models: [mid, big], authed: ["acme/big-5"], thinking: "low" }),
		"acme/mid-5 low failed pin=",
	);
	assert.match(carry.error ?? "", /role "astronaut"/);
});

test("roleSession_RoleName_MatchesCaseInsensitively", async () => {
	assert.equal(await carried({ role: "Developer" }, { model: mid, thinking: "low" }), "acme/mid-5 low ok pin=developer");
});

test("roleSession_Startup_IgnoresCarry", async () => {
	assert.equal(
		await carried({ ...dev }, { model: mid, models: [big], authed: ["acme/big-5"], thinking: "low" }, "startup"),
		"acme/mid-5 low ok pin=",
	);
});

test("roleSession_RoleWithLowerThinking_DoesNotUndoFloorOrProfileLevel", async () => {
	const cwd = await repo({ developer: "---\nthinkingLevel: low\n---\n" });
	// The profile already put the session on high: floor medium, role low, high stays.
	assert.equal(
		await carried({ ...dev }, { cwd, model: big, models: [big], authed: ["acme/big-5"], thinking: "high" }),
		"acme/big-5 high ok pin=developer",
	);
});

test("roleSession_FinalFloorCheckFails_PinsNoRole", async () => {
	const cwd = await repo({ developer: "---\nthinkingLevel: low\n---\n" });
	assert.equal(
		await carried({ ...dev }, { cwd, model: big, models: [big], authed: ["acme/big-5"], thinking: "off", obeys: 2 }),
		"acme/big-5 low failed pin=",
	);
});

test("roleSession_ThrowingPin_FailsTheHandoff", async () => {
	assert.equal(
		await carried({ ...dev }, { model: big, models: [big], authed: ["acme/big-5"], throwOnPin: true }),
		"acme/big-5 medium failed pin=",
	);
});

test("roleSession_PinnedRole_DoesNotTouchSticky", async () => {
	writeStickyRole("designer");
	assert.equal(await carried({ role: "developer" }, { model: mid }), "acme/mid-5 medium ok pin=developer");
	assert.equal(readStickyRole(), "designer");
});

test("roleSessionTool_Params_QueueTheCommandForAgentSettled", async () => {
	const h = await host();
	const tool = h.tools.get("role_session")!;
	await assert.rejects(tool.execute("id", { path: "/a b.md" }), /must not contain whitespace/);

	const result = await tool.execute("id", { path: "/s.md", focus: "go", role: "developer", minThinking: "high" });
	assert.equal(result.terminate, true);
	assert.deepEqual(h.state.sent, []);
	h.handlers.get("agent_settled")?.();
	assert.deepEqual(h.state.sent, ["/role-session --role developer --thinking high /s.md go"]);
	h.handlers.get("agent_settled")?.();
	assert.equal(h.state.sent.length, 1, "the queued command runs once");
});

test("roleSessionCommand_BadArgs_PrintsUsage", async () => {
	const h = await host();
	await h.commands.get("role-session")!.handler("--thinking loud /r.md", h.ctx);
	assert.match(h.state.notified.at(-1) ?? "", /Unknown or invalid option --thinking loud\. Usage: \/role-session/);
	assert.equal(roleSessionCarry(), undefined);
});
