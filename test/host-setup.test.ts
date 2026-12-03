/**
 * Host setup: the merge never overwrites, and the two doctor checks fire on the right evidence.
 *
 * A machine that edited a governed key must keep it; a config file gains only the keys it lacks;
 * pin drift is reported for exact pins only; and loose resources are exactly the local files the
 * host did not vouch for — the check that stops `~/.pi/agent` quietly re-growing its own copies.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { parseHostConfig } from "../extensions/host-config.ts";
import { applyDefaults, looseResources, mergeJsonFile, missingKeys, missingSettings, pinDrift, SETTINGS_DEFAULTS } from "../extensions/host-setup.ts";

test("missingSettings: reports absent keys only, never a differing value", () => {
	const missing = missingSettings({ theme: "solarized", quietStartup: true });
	assert.deepEqual(Object.keys(missing).sort(), Object.keys(SETTINGS_DEFAULTS).filter((k) => k !== "theme" && k !== "quietStartup").sort());
	assert.equal("theme" in missing, false);
	assert.equal("defaultProjectTrust" in SETTINGS_DEFAULTS, false, "a distribution must not decide whom you trust");
});

test("missingKeys: one level deep, non-objects treated as empty", () => {
	assert.deepEqual(missingKeys({ a: 1 }, { a: 2, b: 3 }), { b: 3 });
	assert.deepEqual(missingKeys(undefined, { a: 1 }), { a: 1 });
	assert.deepEqual(missingKeys([1, 2], { a: 1 }), { a: 1 });
});

test("mergeJsonFile: creates, then adds only the keys that are absent", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pibbi-merge-"));
	const file = join(dir, "cfg.json");
	assert.equal(await mergeJsonFile(file, { a: 1, b: 2 }), true);
	assert.equal(await mergeJsonFile(file, { a: 9, c: 3 }), true);
	const after = await import(`node:fs/promises`).then((fs) => fs.readFile(file, "utf8"));
	assert.deepEqual(JSON.parse(after), { a: 1, b: 2, c: 3 });
	assert.equal(await mergeJsonFile(file, { a: 9 }), false, "nothing to add means no write");
});

test("applyDefaults: fills settings and every policy config, leaves edited values alone", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pibbi-defaults-"));
	await writeFile(join(dir, "settings.json"), `${JSON.stringify({ theme: "solarized", extensions: [] }, null, 2)}\n`);
	await writeFile(join(dir, "subagents.json"), `${JSON.stringify({ maxConcurrent: 2 }, null, 2)}\n`);
	const touched = await applyDefaults(dir);
	const names = touched.map((f) => f.split("/").pop()).sort();
	assert.deepEqual(names, ["hermes-memory-config.json", "mcp-adapter.json", "pi-vcc-config.json", "settings.json", "subagents.json"]);
	const settings = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(join(dir, "settings.json"), "utf8")));
	assert.equal(settings.theme, "solarized");
	assert.deepEqual(settings.extensions, []);
	assert.equal(settings.steeringMode, "all");
	const subagents = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(join(dir, "subagents.json"), "utf8")));
	assert.equal(subagents.maxConcurrent, 2, "the host's value stays");
	assert.equal(subagents.fleetView, true, "an absent key is filled from the shipped default");
});

test("pinDrift: reports an installed version that differs from an exact pin, ignores ranges", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pibbi-pins-"));
	await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { "pkg-a": "1.2.3", "pkg-b": "^2.0.0", "pkg-c": "3.0.0" } }));
	for (const [name, version] of [["pkg-a", "1.2.4"], ["pkg-b", "2.5.0"], ["pkg-c", "3.0.0"]])
		await mkdir(join(dir, "node_modules", name), { recursive: true }).then(() => writeFile(join(dir, "node_modules", name, "package.json"), JSON.stringify({ version })));
	const notes = pinDrift(join(dir, "package.json"), join(dir, "node_modules"));
	assert.equal(notes.length, 1);
	assert.match(notes[0], /pkg-a: installed 1\.2\.4, Pibbi pins 1\.2\.3/);
});

test("looseResources: finds local files, skips what the host vouched for and dotted entries", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pibbi-loose-"));
	for (const [kind, names] of [["extensions", ["mine.ts", "allowed.ts", ".pi"]], ["agents", ["Mine.md"]], ["prompts", ["x.md"]], ["themes", ["t.json"]]] as const) {
		await mkdir(join(dir, kind), { recursive: true });
		for (const name of names) await writeFile(join(dir, kind, name), "");
	}
	const found = looseResources(dir, { hiddenSkills: [], hiddenSkillsByPath: [], allowLooseResources: ["allowed.ts", "prompts/x.md"] });
	assert.deepEqual(found.sort(), ["agents/Mine.md", "extensions/mine.ts", "themes/t.json"]);
});

test("parseHostConfig: slim's personal lists come from the host file", () => {
	const config = parseHostConfig({
		hiddenSkillsOutside: [{ paths: ["~/.config", 3], skills: ["desk*"] }, { paths: "no" }],
		descriptions: { own: "Short.", bad: 1 },
		guidelines: { own: ["rule", 2], bad: "no" },
		toolGroups: { extra: { tools: ["x_*"], about: "x things", note: "close x" }, broken: { tools: "no" }, noabout: { tools: ["y"] } },
	});
	assert.deepEqual(config.hiddenSkillsOutside, [{ paths: ["~/.config"], skills: ["desk*"] }]);
	assert.deepEqual(config.descriptions, { own: "Short." });
	assert.deepEqual(config.guidelines, { own: ["rule"] });
	assert.deepEqual(config.toolGroups, { extra: { tools: ["x_*"], about: "x things", note: "close x" }, noabout: { tools: ["y"], about: "y" } });
});

test("parseHostConfig: bad shapes degrade to the published defaults", () => {
	assert.deepEqual(parseHostConfig(null), { hiddenSkills: [], hiddenSkillsByPath: [], allowLooseResources: [] });
	assert.deepEqual(parseHostConfig({ hiddenSkills: ["a", 2], hiddenSkillsByPath: [{ path: "~/x", skills: ["b"] }, {}, "nope"], allowLooseResources: "no" }), {
		hiddenSkills: ["a"],
		hiddenSkillsByPath: [{ path: "~/x", skills: ["b"] }],
		allowLooseResources: [],
	});
});
