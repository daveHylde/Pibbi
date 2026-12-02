/**
 * Model display names, driven by the ticket's rule table: one case per rule,
 * plus the provider rule (two providers serving one id keep their own names)
 * and the override rule (a `provider/id` alias wins, and only for its provider).
 *
 * Everything here is a pure function call — no registry, no network, no disk.
 */

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { test } from "node:test";

import pibbiExtension from "../extensions/pibbi.ts";

import * as os from "node:os";
import * as path from "node:path";

import {
	ALIAS_MARKER,
	ALIAS_TABLE_HEADER,
	modelDisplayName,
	nameFromId,
	nameOverrides,
	normalizeRegistryName,
	resolveAliases,
	rewriteAliasTable,
	starshipFilePath,
} from "../extensions/model-names.ts";

test("registry names are normalized, one case per rule", () => {
	const cases: Array<[string, string, string]> = [
		["drop parentheticals", "Claude Haiku 4.5 (latest)", "Claude Haiku 4.5"],
		["drop context badges", "Claude Opus 5.5 1M", "Claude Opus 5.5"],
		["drop a dated tail", "Claude Haiku 4.5 20251001", "Claude Haiku 4.5"],
		["drop a build tail", "DeepSeek V4.1 Flash 1017", "DeepSeek V4.1 Flash"],
		["one separator style", "MiMo-V2.6-Flash", "MiMo V2.6 Flash"],
		["acronyms keep case", "GPT 5.6 Luna", "GPT 5.6 Luna"],
		["brands keep capitals", "MiniMax M3", "MiniMax M3"],
	];
	for (const [rule, name, expected] of cases) assert.equal(normalizeRegistryName(name), expected, rule);
});

test("ids are derived, one case per rule", () => {
	const cases: Array<[string, string, string]> = [
		["merge version tokens", "claude-opus-5-5", "Claude Opus 5.5"],
		["one separator style", "MiMo-V2.6-Flash", "MiMo V2.6 Flash"],
		["acronyms keep case", "gpt-5.6-luna", "GPT 5.6 Luna"],
		["a bare acronym", "glm", "GLM"],
		["brands keep capitals", "minimax-m3", "MiniMax M3"],
		["a bare brand", "mimo", "MiMo"],
		["a brand with its version", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash"],
		["else Title Case", "hy4-flash", "Hy4 Flash"],
		["a provider prefix is not part of the name", "openai/gpt-5.6-luna", "GPT 5.6 Luna"],
	];
	for (const [rule, id, expected] of cases) assert.equal(nameFromId(id), expected, rule);
});

test("the registry name wins, and an id-shaped one is no name at all", () => {
	assert.equal(
		modelDisplayName({ provider: "opencode-go", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }),
		"GLM 5.3 Flash",
	);
	assert.equal(
		modelDisplayName({ provider: "opencode-go", id: "glm-5.3-flash", name: "glm-5.3-flash" }),
		"GLM 5.3 Flash",
		"a registry name that merely repeats the id falls through to the id",
	);
	assert.equal(modelDisplayName({ provider: "opencode-go", id: "hy4-flash" }), "Hy4 Flash");
});

test("the provider is part of the input: one id, two names", () => {
	const id = "claude-opus-5-5";
	assert.equal(modelDisplayName({ provider: "anthropic", id, name: "Claude Opus 5.5" }), "Claude Opus 5.5");
	assert.equal(modelDisplayName({ provider: "requesty", id, name: "Opus 5.5 (relay)" }), "Opus 5.5");
});

test("an override keyed provider/id wins, and only for that provider", () => {
	const overrides = { "anthropic/claude-opus-5-5": "Opus 5.5" };
	assert.equal(modelDisplayName({ provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" }, overrides), "Opus 5.5");
	assert.equal(
		modelDisplayName({ provider: "requesty", id: "claude-opus-5-5", name: "Claude Opus 5.5" }, overrides),
		"Claude Opus 5.5",
		"another provider serving the same id keeps its own name",
	);
	assert.equal(
		modelDisplayName({ provider: "anthropic", id: "claude-opus-5-5" }, { "anthropic/claude-opus-5-5": "   " }),
		"Claude Opus 5.5",
		"a blank override is not an override",
	);
});

test("overrides are read from settings and anything malformed is ignored", () => {
	assert.deepEqual(nameOverrides({ pibbi: { modelNames: { overrides: { "a/x": "X", "bad-key": "Y", "b/y": " " } } } }), {
		"a/x": "X",
	});
	assert.deepEqual(nameOverrides({ pibbi: { modelNames: { overrides: ["a/x"] } } }), {});
	assert.deepEqual(nameOverrides({ pibbi: { modelNames: 7 } }), {});
	assert.deepEqual(nameOverrides({}), {});
	assert.deepEqual(nameOverrides(undefined), {});
});

test("aliases are one per id, and a collision is ranked, not last-wins", () => {
	const aliases = resolveAliases([
		{ provider: "requesty", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
		{ provider: "anthropic", id: "claude-opus-5-5", name: "claude-opus-5-5" },
		{ provider: "opencode-go", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
	]);
	assert.deepEqual(aliases, [
		["claude-opus-5-5", "Claude Opus 5.5"],
		["glm-5.3-flash", "GLM 5.3 Flash"],
	], "the provider with a real registry name wins, and rows sort by id");

	assert.deepEqual(
		resolveAliases(
			[
				{ provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
				{ provider: "requesty", id: "claude-opus-5-5", name: "Opus 5.5 (relay)" },
			],
			{ "requesty/claude-opus-5-5": "Claude Opus 5.5" },
		),
		[["claude-opus-5-5", "Claude Opus 5.5"]],
		"an override outranks a registry name",
	);
});

test("the alias table is rewritten in place and only its body changes", () => {
	const config = [
		"# a hand-kept config",
		'format = "$model"',
		"",
		"[model]",
		"shorten_model = false",
		"",
		"[model.model_aliases]",
		'"old-id" = "Old"',
		"",
		"[directory]",
		'format = "$directory"',
		"",
	].join("\n");
	const rewritten = rewriteAliasTable(config, [["claude-opus-5-5", "Claude Opus 5.5"]]);
	assert.equal(
		rewritten,
		[
			"# a hand-kept config",
			'format = "$model"',
			"",
			"[model]",
			"shorten_model = false",
			"",
			"[model.model_aliases]",
			ALIAS_MARKER,
			'"claude-opus-5-5" = "Claude Opus 5.5"',
			"",
			"[directory]",
			'format = "$directory"',
			"",
		].join("\n"),
		"everything outside the table, and the blank line after it, survives",
	);
	assert.equal(rewriteAliasTable(rewritten, [["claude-opus-5-5", "Claude Opus 5.5"]]), rewritten, "idempotent");
});

test("a config without the table gets one appended, and an empty one still parses", () => {
	const appended = rewriteAliasTable('format = "$model"\n', [["glm-5.3-flash", "GLM 5.3 Flash"]]);
	assert.equal(appended, `format = "$model"\n\n${ALIAS_TABLE_HEADER}\n${ALIAS_MARKER}\n"glm-5.3-flash" = "GLM 5.3 Flash"\n`);
	assert.equal(
		rewriteAliasTable("", []),
		`${ALIAS_TABLE_HEADER}\n${ALIAS_MARKER}\n`,
		"a table with no rows is still a table",
	);
	const trailing = 'format = "a"\n\n\n';
	assert.ok(
		rewriteAliasTable(trailing, [["glm-5.3-flash", "GLM 5.3 Flash"]]).startsWith(trailing),
		"blank lines at the end of the file survive the append",
	);
});

test("the starship config path follows the agent directory", () => {
	assert.equal(starshipFilePath("/tmp/agent"), path.join("/tmp/agent", "pi-starship.toml"));
	assert.equal(starshipFilePath("  "), path.join(os.homedir(), ".pi", "agent", "pi-starship.toml"));
});

test("/pibbi model-names --write refuses a missing starship config and creates nothing", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-model-names-"));
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
		pibbiExtension({
			registerCommand: (_name, options) => {
				handler = options.handler;
			},
			getSettings: () => ({}),
			sendMessage: () => undefined,
			setModel: async () => true,
			setThinkingLevel: () => undefined,
			exec: async () => ({ code: 0 }),
		});
		const notices: string[] = [];
		await handler?.("model-names --write", {
			model: { provider: "openai", id: "gpt-5.6-luna" },
			modelRegistry: { find: () => ({ provider: "openai", id: "gpt-5.6-luna", name: "GPT 5.6 Luna (latest)" }) },
			ui: { notify: (message: string) => notices.push(message) },
		});
		assert.equal(notices.length, 1);
		assert.match(notices[0], /nothing written/);
		assert.deepEqual(await fs.readdir(dir), [], "no file appeared in the agent directory");
	} finally {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await fs.rm(dir, { recursive: true, force: true });
	}
});
