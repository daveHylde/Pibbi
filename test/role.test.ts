/**
 * Roles: the selection model and the parts that are pure functions of it.
 *
 * The shipped presets are checked as shipped values, then through the settings
 * merge a user edits them with — a preset gains a suite without losing its
 * rules, and a new role narrows only what it declares. The write path is checked
 * for the one thing the ticket forbids it to do: touch anything but
 * `pibbi.role`. The extension hooks are driven through a stub host, so a
 * role-less run and a switched session are both exercised without Pi.
 */

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, beforeEach, test } from "node:test";

import rolesExtension, { applyRole, roleReport, runRoleCommand } from "../extensions/roles.ts";
import statusIconsExtension from "../extensions/status-icons.ts";
import {
	activeRole,
	allows,
	DEFAULT_ROLE,
	extensionEnabled,
	nextSettingsContent,
	promptAllowed,
	resolveRole,
	roleDefinitions,
	setIconsEnabled,
	setSwitchedRole,
	SHIPPED_ROLES,
	settingsFilePath,
	skillAllowed,
	writeRoleSetting,
} from "../extensions/role-config.ts";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = path.join(PACKAGE_ROOT, "skills");
const tempDirs: string[] = [];

beforeEach(() => {
	setSwitchedRole(undefined);
	setIconsEnabled(true);
});

after(async () => {
	for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-role-"));
	tempDirs.push(dir);
	return dir;
}

/** A context that records what lands in the footer statuses. */
function statusCtx() {
	const statuses = new Map<string, string>();
	const ctx = {
		hasUI: true,
		ui: {
			notify: (_message: string) => {},
			setStatus: (key: string, value: string) => {
				statuses.set(key, value);
			},
		},
	};
	return { ctx, statuses };
}

/** A settings object as Pi hands it to an extension. */
function settings(pibbi: Record<string, unknown> | undefined): Record<string, unknown> {
	return pibbi === undefined ? {} : { pibbi };
}

/** The shipped preset of that name, from the model. */
function role(name: string) {
	const found = roleDefinitions(undefined).find((candidate) => candidate.name === name);
	assert.ok(found, `missing role ${name}`);
	return found;
}

// --- shipped presets -------------------------------------------------------

test("developer is the default and selects everything Pibbi ships", () => {
	const active = resolveRole(undefined);
	assert.equal(DEFAULT_ROLE, "developer");
	assert.equal(active.name, "developer");
	assert.equal(active.missing, undefined);
	assert.equal(active.role.edited, false);

	for (const suite of ["engineering", "productivity", "misc", "in-progress"]) {
		assert.equal(skillAllowed(active.role, suite, "anything"), true, suite);
	}
	for (const [id, tag] of [
		["worktree-changes", "pibbi_worktree_changes"],
		["process-waits", "pibbi_process_waits"],
		["user-input", "pibbi_user_input"],
		["output-style", "pibbi_output_style"],
		["subagent-dispatch", "pibbi_subagent_dispatch"],
		["main-thread-writes", "pibbi_main_thread_writes"],
		["one-slice", "pibbi_one_slice"],
		["human-steps", "pibbi_human_steps"],
		["smallest-change", "pibbi_smallest_change"],
	]) {
		assert.equal(allows(active.role.rules, [id, tag]), true, id);
	}
	for (const id of ["icons", "lsp", "dap", "jev"]) assert.equal(extensionEnabled(active.role, id), true, id);
});

test("designer keeps icons and the light skills and closes the engineering chain", () => {
	const designer = role("designer");

	assert.equal(skillAllowed(designer, "engineering", "to-spec"), false);
	assert.equal(skillAllowed(designer, "in-progress", "software-factory"), false);
	assert.equal(skillAllowed(designer, "productivity", "grilling"), true);
	assert.equal(skillAllowed(designer, "misc", "setup-pre-commit"), true);

	assert.equal(allows(designer.rules, ["user-input", "pibbi_user_input"]), true);
	assert.equal(allows(designer.rules, ["output-style", "pibbi_output_style"]), true);
	assert.equal(allows(designer.rules, ["worktree-changes", "pibbi_worktree_changes"]), false);
	assert.equal(allows(designer.rules, ["subagent-dispatch", "pibbi_subagent_dispatch"]), false);

	assert.equal(extensionEnabled(designer, "icons"), true);
	assert.equal(extensionEnabled(designer, "lsp"), false);
	assert.equal(extensionEnabled(designer, "dap"), false);
	assert.equal(extensionEnabled(designer, "jev"), false);
	assert.equal(promptAllowed(designer, "anything"), true);
});

test("the default role is the fallback for an unknown name, and the name is reported", () => {
	const active = resolveRole(settings({ role: "desgner" }));
	assert.equal(active.name, "developer");
	assert.equal(active.missing, "desgner");

	assert.equal(resolveRole(settings({ role: "" })).name, "developer");
	assert.equal(resolveRole(settings({ role: 42 })).name, "developer");
});

// --- selection matching ----------------------------------------------------

test("an exclusion wins, an omitted list narrows nothing and an empty list selects nothing", () => {
	assert.equal(allows([], ["engineering", "code-review"]), false);
	assert.equal(allows(undefined, ["anything"]), true);
	assert.equal(allows(["*"], ["anything"]), true);

	assert.equal(allows(["engineering"], ["engineering", "code-review"]), true);
	assert.equal(allows(["engineering"], ["productivity", "grilling"]), false);
	assert.equal(allows(["eng*"], ["engineering", "code-review"]), true);
	assert.equal(allows(["engineering/*"], ["engineering", "code-review", "engineering/code-review"]), true);
	assert.equal(allows(["engineering", "!code-review"], ["engineering", "code-review"]), false);
	assert.equal(allows(["!engineering"], ["engineering", "code-review"]), false);
	assert.equal(allows(["!engineering"], ["productivity", "grilling"]), true);
	assert.equal(allows(["!*"], ["anything"]), false);
	// Blank entries are not a selection error, but they select nothing either.
	assert.equal(allows([" ", ""], ["anything"]), false);
});

test("a skill answers to its suite, its name or suite/name", () => {
	const engineeringOnly = { skills: ["engineering"], rules: [], extensions: [], prompts: [] };
	assert.equal(skillAllowed(engineeringOnly, "engineering", "tdd"), true);
	assert.equal(skillAllowed(engineeringOnly, "productivity", "grilling"), false);

	const oneSkill = { skills: ["grilling"], rules: [], extensions: [], prompts: [] };
	assert.equal(skillAllowed(oneSkill, "productivity", "grilling"), true);
	assert.equal(skillAllowed(oneSkill, "productivity", "handoff"), false);
});

// --- user edits ------------------------------------------------------------

test("a settings entry edits a preset field by field and keeps the shipped rest", () => {
	const edited = resolveRole(
		settings({
			role: "designer",
			roles: { designer: { skills: ["engineering", "productivity", "misc", "in-progress"] } },
		}),
	);

	assert.equal(edited.name, "designer");
	assert.equal(edited.role.edited, true);
	assert.equal(skillAllowed(edited.role, "engineering", "to-spec"), true, "the edit grants the engineering flow");
	assert.deepEqual(edited.role.rules, role("designer").rules, "the shipped rule subset survives the edit");
	assert.deepEqual(edited.role.extensions, ["icons"], "the shipped extensions survive the edit");

	// And an explicit empty list selects nothing, rather than falling back to the preset.
	const stripped = resolveRole(settings({ role: "designer", roles: { designer: { skills: [] } } }));
	assert.equal(skillAllowed(stripped.role, "productivity", "grilling"), false);
});

test("a role defined only in settings selects as declared, and omitted fields narrow nothing", () => {
	const declared = resolveRole(
		settings({
			role: "reviewer",
			roles: {
				reviewer: {
					description: "Reviews only.",
					skills: ["engineering/code-review", "codebase-design"],
					rules: ["output-style"],
					extensions: ["icons"],
					prompts: ["review"],
				},
			},
		}),
	);

	assert.equal(declared.name, "reviewer");
	assert.equal(declared.role.description, "Reviews only.");
	assert.equal(skillAllowed(declared.role, "engineering", "code-review"), true);
	assert.equal(skillAllowed(declared.role, "engineering", "codebase-design"), true);
	assert.equal(skillAllowed(declared.role, "engineering", "tdd"), false);
	assert.equal(allows(declared.role.rules, ["output-style", "pibbi_output_style"]), true);
	assert.equal(allows(declared.role.rules, ["user-input", "pibbi_user_input"]), false);
	assert.equal(extensionEnabled(declared.role, "lsp"), false);
	assert.equal(promptAllowed(declared.role, "review"), true);
	assert.equal(promptAllowed(declared.role, "other"), false);

	const loose = resolveRole(settings({ role: "loose", roles: { loose: {} } }));
	assert.equal(skillAllowed(loose.role, "engineering", "tdd"), true);
	assert.equal(allows(loose.role.rules, ["output-style", "pibbi_output_style"]), true);
	for (const id of ["icons", "lsp", "dap"]) assert.equal(extensionEnabled(loose.role, id), true);
	assert.equal(promptAllowed(loose.role, "anything"), true);
});

test("presets stay shipped order, then settings roles alphabetically", () => {
	const names = roleDefinitions(
		settings({ roles: { zebra: {}, alpha: {}, developer: { skills: ["engineering"] } } }),
	).map((entry) => entry.name);
	assert.deepEqual(names, ["developer", "designer", "alpha", "zebra"]);
	assert.deepEqual(
		SHIPPED_ROLES.map((preset) => preset.name),
		["developer", "designer"],
	);
});

// --- persistence -----------------------------------------------------------

test("a switch writes pibbi.role and leaves every other key alone", () => {
	const before = {
		defaultModel: "glm-5",
		packages: [{ source: "github.com/daveHylde/Pibbi", skills: ["!**/engineering/**"] }],
		pibbi: {
			role: "developer",
			coreRules: { disabled: ["output-style"] },
			roles: { designer: { skills: ["engineering", "productivity"] } },
		},
	};
	const after = JSON.parse(nextSettingsContent(JSON.stringify(before, null, 2), "designer"));

	assert.equal(after.pibbi.role, "designer");
	assert.deepEqual(after.packages, before.packages, "native package filters are not clobbered");
	assert.deepEqual(after.pibbi.coreRules, before.pibbi.coreRules);
	assert.deepEqual(after.pibbi.roles, before.pibbi.roles, "the user's edited preset survives the switch");
	assert.equal(after.defaultModel, "glm-5");

	assert.equal(nextSettingsContent("", "designer").includes('"role": "designer"'), true, "an empty file gets one");
	assert.throws(() => nextSettingsContent("[1,2]", "designer"), /does not hold a JSON object/);
});

test("a switch persists to the agent directory's settings file, creating it when absent", async () => {
	const dir = await tempDir();
	assert.equal(settingsFilePath(dir), path.join(dir, "settings.json"));
	assert.equal(settingsFilePath(undefined).endsWith(path.join(".pi", "agent", "settings.json")), true);

	const file = settingsFilePath(dir);
	await writeRoleSetting(file, "designer");
	assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pibbi.role, "designer");

	await fs.writeFile(file, JSON.stringify({ pibbi: { role: "developer", roles: { designer: {} } }, skills: [] }));
	await writeRoleSetting(file, "designer");
	const written = JSON.parse(await fs.readFile(file, "utf8"));
	assert.equal(written.pibbi.role, "designer");
	assert.deepEqual(written.skills, []);
	assert.deepEqual(written.pibbi.roles, { designer: {} });
});

// --- the extension hooks ---------------------------------------------------

interface StubHost {
	pi: Parameters<typeof rolesExtension>[0];
	handlers: Map<string, (...args: any[]) => any>;
	sent: string[];
	notified: string[];
}

/** A stub host: captured handlers, the settings it reports, and a command list. */
function stubHost(settingsValue: Record<string, unknown>, commands: unknown[] = []): StubHost {
	const handlers = new Map<string, (...args: any[]) => any>();
	const sent: string[] = [];
	const notified: string[] = [];
	const pi: Parameters<typeof rolesExtension>[0] = {
		getSettings: () => settingsValue,
		getCommands: () => commands as ReturnType<NonNullable<Parameters<typeof rolesExtension>[0]["getCommands"]>>,
		sendMessage: (message) => {
			sent.push(message.content);
		},
		on: (event: "before_agent_start" | "input" | "session_start", handler: (...args: any[]) => any) => {
			handlers.set(event, handler);
		},
	};
	rolesExtension(pi);
	return { pi, handlers, sent, notified };
}

test("the run hook drops unselected Pibbi skills and extension tools, and keeps user resources", () => {
	const host = stubHost(settings({ role: "designer" }));
	const skills = [
		{ name: "to-spec", filePath: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") },
		{ name: "grilling", filePath: path.join(SKILLS, "productivity", "grilling", "SKILL.md") },
		{ name: "mine", filePath: path.join(os.homedir(), ".agents", "skills", "mine", "SKILL.md") },
	];
	const selectedTools = ["read", "lsp_diagnostics", "dbg_start", "bash"];

	host.handlers.get("before_agent_start")?.({ systemPromptOptions: { skills, selectedTools } });

	assert.deepEqual(
		skills.map((skill) => skill.name),
		["grilling", "mine"],
	);
	assert.deepEqual(selectedTools, ["read", "bash"]);
});

test("developer keeps every Pibbi skill and every bundled tool", () => {
	const host = stubHost(settings(undefined));
	const skills = [
		{ name: "to-spec", filePath: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") },
		{ name: "grilling", filePath: path.join(SKILLS, "productivity", "grilling", "SKILL.md") },
	];
	const selectedTools = ["read", "lsp_diagnostics", "dbg_start"];

	host.handlers.get("before_agent_start")?.({ systemPromptOptions: { skills, selectedTools } });

	assert.equal(skills.length, 2);
	assert.deepEqual(selectedTools, ["read", "lsp_diagnostics", "dbg_start"]);
});

test("an out-of-role /skill: is answered instead of expanded; a selected one passes through", () => {
	const commands = [
		{ name: "skill:to-spec", source: "skill", sourceInfo: { path: path.join(SKILLS, "engineering", "to-spec", "SKILL.md") } },
		{ name: "skill:grilling", source: "skill", sourceInfo: { path: path.join(SKILLS, "productivity", "grilling", "SKILL.md") } },
	];
	const host = stubHost(settings({ role: "designer" }), commands);
	const input = host.handlers.get("input");
	assert.ok(input);
	const ctx = { ui: { notify: (message: string) => host.notified.push(message) } };

	assert.deepEqual(input({ text: "/skill:to-spec" }, ctx), { action: "handled" });
	assert.match(host.notified[0] ?? "", /outside role "designer"/);
	assert.match(host.notified[0] ?? "", /"skills": \["to-spec"\]/);

	assert.equal(input({ text: "/skill:grilling" }, ctx), undefined);
	assert.equal(input({ text: "plain words" }, ctx), undefined);
	assert.equal(host.notified.length, 1);
});

test("a role switch beats settings for the session and reports a failed save", async () => {
	const host = stubHost(settings({ role: "developer" }));
	const ctx = { ui: { notify: (message: string) => host.notified.push(message) } };

	// A path that cannot be written: the switch still applies to this session.
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = path.join(await tempDir(), "readonly-file");
	await fs.writeFile(process.env.PI_CODING_AGENT_DIR, "not a directory");
	try {
		await runRoleCommand("designer", ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}

	assert.equal(activeRole(host.pi.getSettings()).name, "designer");
	assert.match(host.notified[0] ?? "", /could not save/);
	assert.match(host.sent.at(-1) ?? "", /^Role: designer/);
	assert.match(host.sent.at(-1) ?? "", /this session only/);
});

test("/pibbi role <name> persists the switch and lists every role; an unknown name is refused", async () => {
	const dir = await tempDir();
	const file = settingsFilePath(dir);
	await fs.writeFile(file, JSON.stringify({ pibbi: { role: "developer" }, packages: [] }, null, 2));

	const host = stubHost(settings({ role: "developer" }));
	const ctx = { ui: { notify: (message: string) => host.notified.push(message) } };
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		await runRoleCommand("designer", ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}

	const written = JSON.parse(await fs.readFile(file, "utf8"));
	assert.equal(written.pibbi.role, "designer");
	assert.deepEqual(written.packages, []);
	assert.equal(activeRole(host.pi.getSettings()).name, "designer");
	assert.match(host.sent.at(-1) ?? "", /saved to /);

	await runRoleCommand("nope", ctx, host.pi);
	assert.match(host.notified.at(-1) ?? "", /Unknown role "nope"\. Available: developer, designer/);
	assert.equal(activeRole(host.pi.getSettings()).name, "designer", "a refused switch changes nothing");
});

test("the role report names the active role, marks it and shows the selection", () => {
	const report = roleReport(settings({ role: "designer" }), resolveRole(settings({ role: "designer" })));
	assert.match(report, /^Role: designer — /);
	assert.match(report, /Skills: productivity, misc/);
	assert.match(report, /Rules: user-input, output-style/);
	assert.match(report, /Extensions: icons/);
	assert.match(report, /Prompts: all/);
	assert.match(report, /developer \(default\)/);
	assert.match(report, /designer \(active\)/);
	assert.match(report, /switch with \/pibbi role <name>/);
});

test("a role without icons gets plain status marks; a role with icons gets the Nerd Font glyph", () => {
	let transform: ((markdown: string) => string) | undefined;
	statusIconsExtension({
		registerMarkdownTransformer: (transformer: (markdown: string) => string) => {
			transform = transformer;
		},
	});
	assert.ok(transform);
	const markdown = "\u2714 done\n";

	// developer ships icons
	stubHost(settings(undefined)).handlers.get("before_agent_start")?.({ systemPromptOptions: {} });
	assert.equal(transform(markdown), "\x1b[32m\u{f05e0}\x1b[39m \u00a0**done**\n");

	// a role that leaves `icons` out of its extension selection renders the mark as typed
	const plain = settings({ role: "plain", roles: { plain: { extensions: ["lsp", "dap"] } } });
	stubHost(plain).handlers.get("before_agent_start")?.({ systemPromptOptions: {} });
	assert.equal(transform(markdown), markdown);
});

test("the footer carries the active role from session start, on every run and after a switch", async () => {
	const host = stubHost(settings({ role: "designer" }));
	const { ctx, statuses } = statusCtx();

	host.handlers.get("session_start")?.({}, ctx);
	assert.equal(statuses.get("pibbi-role"), "designer");

	host.handlers.get("before_agent_start")?.({ systemPromptOptions: {} }, ctx);
	assert.equal(statuses.get("pibbi-role"), "designer");

	// The default role is named too: the bar says whose selection runs even with nothing narrowed.
	const plain = stubHost(settings(undefined));
	const bare = statusCtx();
	plain.handlers.get("session_start")?.({}, bare.ctx);
	assert.equal(bare.statuses.get("pibbi-role"), "developer");

	// A switch publishes the new role at once, not on the next run.
	const dir = await tempDir();
	const env = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		await runRoleCommand("designer", ctx, host.pi);
	} finally {
		if (env === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = env;
	}
	assert.equal(statuses.get("pibbi-role"), "designer");
});

test("the role status is dimmed when the theme is there and skipped where there is no UI", () => {
	const statuses = new Map<string, string>();
	const themed = {
		hasUI: true,
		ui: {
			notify: (_message: string) => {},
			setStatus: (key: string, value: string) => {
				statuses.set(key, value);
			},
			theme: { fg: (color: string, text: string) => `<${color}>${text}` },
		},
	};
	stubHost(settings(undefined)).handlers.get("session_start")?.({}, themed);
	assert.equal(statuses.get("pibbi-role"), "<dim>developer");

	// A headless session (subagent, workflow) gets no status; nor does a host that passes no context.
	const headless = { hasUI: false, ui: { setStatus: () => statuses.set("pibbi-role", "designer") } };
	stubHost(settings({ role: "designer" })).handlers.get("session_start")?.({}, headless);
	stubHost(settings({ role: "designer" })).handlers.get("before_agent_start")?.({ systemPromptOptions: {} });
	assert.equal(statuses.get("pibbi-role"), "<dim>developer");
});

test("applyRole is a no-op on prompt options a host does not provide", () => {
	assert.doesNotThrow(() => applyRole(resolveRole(settings({ role: "designer" })), undefined));
	const options: Record<string, unknown> = {
		skills: undefined,
		selectedTools: undefined,
		sections: { keep: "me" },
	};
	applyRole(resolveRole(settings({ role: "designer" })), options);
	assert.deepEqual(options.sections, { keep: "me" });
});

test("applyRole drops the jev tool for a role without jev and keeps it for developer", () => {
	const tools = () => ({ selectedTools: ["read", "jev", "lsp_hover", "jevish"] });
	const designer = tools();
	applyRole(resolveRole(settings({ role: "designer" })), designer);
	assert.deepEqual(designer.selectedTools, ["read", "jevish"]);
	const developer = tools();
	applyRole(resolveRole(settings({ role: "developer" })), developer);
	assert.deepEqual(developer.selectedTools, ["read", "jev", "lsp_hover", "jevish"]);
});
