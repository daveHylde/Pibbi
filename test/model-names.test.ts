/**
 * Model display names, driven by the ticket's rule table: one case per rule,
 * plus the provider rule (two providers serving one id keep their own names)
 * and the override rule (a `provider/id` alias wins, and only for its provider).
 *
 * Everything here is a pure function call — no registry, no network, no disk.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { modelDisplayName, nameFromId, nameOverrides, normalizeRegistryName } from "../extensions/model-names.ts";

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
