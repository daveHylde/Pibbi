/**
 * Host setup: the merge never overwrites, and the two doctor checks fire on the right evidence.
 *
 * A machine that edited a governed key must keep it; a config file gains only the keys it lacks;
 * pin drift is reported for exact pins only; and loose resources are exactly the local files the
 * host did not vouch for — the check that stops `~/.pi/agent` quietly re-growing its own copies.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { parseHostConfig } from "../extensions/host-config.ts";
import { applyDefaults, installHead, installStaleness, staleSessionNote, staleSessionWatch, looseResources, mergeJsonFile, missingKeys, missingSettings, pinDrift, SETTINGS_DEFAULTS } from "../extensions/host-setup.ts";
import { tmpDir } from "./sandbox.ts";

test("missingSettings: reports absent keys only, never a differing value", () => {
	const missing = missingSettings({ theme: "solarized", quietStartup: true });
	assert.deepEqual(Object.keys(missing).sort(), Object.keys(SETTINGS_DEFAULTS).filter((k) => k !== "theme" && k !== "quietStartup").sort());
	assert.equal("theme" in missing, false);
	assert.equal("defaultProjectTrust" in SETTINGS_DEFAULTS, false, "a distribution must not decide whom you trust");
});

test("SETTINGS_DEFAULTS: skill commands are on, opt-out stays the explicit value", () => {
	assert.equal(SETTINGS_DEFAULTS.enableSkillCommands, true);
});

test("applyDefaults: writes enableSkillCommands true only into settings that lack it", async () => {
	const dir = tmpDir("pibbi-skillcmds-");
	await writeFile(join(dir, "settings.json"), `${JSON.stringify({ enableSkillCommands: false }, null, 2)}\n`);
	await applyDefaults(dir);
	const read = async (file: string) => JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(file, "utf8")));
	assert.equal((await read(join(dir, "settings.json"))).enableSkillCommands, false, "the host's opt-out stays");
	const fresh = tmpDir("pibbi-skillcmds-");
	await writeFile(join(fresh, "settings.json"), "{}\n"); // a missing file is Pi's to create
	await applyDefaults(fresh);
	assert.equal((await read(join(fresh, "settings.json"))).enableSkillCommands, true);
});

/** Run the setup wizard in a throwaway agent dir, pi-lsp.json pre-made so its ask is skipped. */
async function runWizard(dir: string, answers: string, home = tmpDir("pibbi-home-")) {
	await writeFile(join(dir, "pi-lsp.json"), "{}\n");
	return spawnSync(fileURLToPath(new URL("../scripts/pibbi-setup", import.meta.url)), {
		input: `${answers}\n`,
		encoding: "utf8",
		env: { ...process.env, PI_CODING_AGENT_DIR: dir, HOME: home },
	});
}

const FORGE = fileURLToPath(new URL("../scripts/bin/forge", import.meta.url));

test("pibbi-setup: offers the forge link for a plain terminal, and makes it only on a yes", async () => {
	// Asks in order: host config, skill-commands opt-out, setup marker, forge link, pibbi-update link.
	const no = tmpDir("pibbi-home-");
	const refused = await runWizard(tmpDir("pibbi-wizard-"), "n\nn\nn\nn", no);
	assert.equal(refused.status, 0, refused.stderr + refused.stdout);
	assert.equal(existsSync(join(no, ".local/bin/forge")), false);

	const home = tmpDir("pibbi-home-");
	const dir = tmpDir("pibbi-wizard-");
	const made = await runWizard(dir, "n\nn\nn\ny", home);
	assert.equal(made.status, 0, made.stderr + made.stdout);
	assert.equal(await readlink(join(home, ".local/bin/forge")), FORGE);
	assert.match(made.stdout, /\.local\/bin is not on your PATH/);
	assert.equal(existsSync(join(home, ".local/bin/pibbi-update")), false);
	await runWizard(dir, "n\nn\nn\ny", home); // forge is linked already, so the next ask is pibbi-update's
	assert.equal(await readlink(join(home, ".local/bin/pibbi-update")), fileURLToPath(new URL("../scripts/bin/pibbi-update", import.meta.url)));
	const again = await runWizard(dir, "n\nn\nn\nn", home);
	assert.match(again.stdout, /forge: .* links here already/);
});

test("pibbi-setup: never replaces a forge it did not make", async () => {
	for (const make of [(file: string) => writeFile(file, "theirs\n"), (file: string) => symlink("/nowhere/forge", file)]) {
		const home = tmpDir("pibbi-home-");
		const file = join(home, ".local/bin/forge");
		await mkdir(join(home, ".local/bin"), { recursive: true });
		await make(file);
		const before = await lstat(file);
		const run = await runWizard(tmpDir("pibbi-wizard-"), "n\nn\nn\ny", home);
		assert.equal(run.status, 0, run.stderr + run.stdout);
		assert.match(run.stdout, /is not Pibbi's; left as it is/);
		assert.equal((await lstat(file)).ino, before.ino);
	}
});

/** A settings.json that is absent reads as an empty object. */
async function readSettings(dir: string): Promise<Record<string, unknown>> {
	try {
		return JSON.parse(await readFile(join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
}

test("pibbi-setup: opting out of skill commands writes enableSkillCommands false, once", async () => {
	const dir = tmpDir("pibbi-wizard-");
	// Asks in order: host config, skill-commands opt-out, setup marker.
	const run = await runWizard(dir, "n\ny\nn");
	assert.equal(run.status, 0, run.stderr + run.stdout);
	assert.deepEqual(await readSettings(dir), { enableSkillCommands: false });
	assert.equal(existsSync(join(dir, ".pibbi-setup.json")), false, "an unanswered marker ask marks nothing");
});

test("pibbi-setup: the default keeps skill commands on and writes no settings key", async () => {
	const dir = tmpDir("pibbi-wizard-");
	const run = await runWizard(dir, "n\nn\nn\nn");
	assert.equal(run.status, 0, run.stderr + run.stdout);
	assert.equal(existsSync(join(dir, "settings.json")), false, "the wizard writes settings only on an explicit toggle");
});

test("pibbi-setup: a host's explicit false is reported, not asked about", async () => {
	const dir = tmpDir("pibbi-wizard-");
	await writeFile(join(dir, "settings.json"), `${JSON.stringify({ enableSkillCommands: false }, null, 2)}\n`);
	// Asks in order: host config, setup marker — no skill-commands ask. A second "y" would
	// toggle skill commands off if the wizard asked, and leave the marker unmarked.
	const run = await runWizard(dir, "n\ny");
	assert.equal(run.status, 0, run.stderr + run.stdout);
	assert.deepEqual(await readSettings(dir), { enableSkillCommands: false });
	assert.equal(existsSync(join(dir, ".pibbi-setup.json")), true, "the second answer reached the marker ask");
});

test("missingKeys: one level deep, non-objects treated as empty", () => {
	assert.deepEqual(missingKeys({ a: 1 }, { a: 2, b: 3 }), { b: 3 });
	assert.deepEqual(missingKeys(undefined, { a: 1 }), { a: 1 });
	assert.deepEqual(missingKeys([1, 2], { a: 1 }), { a: 1 });
});

test("mergeJsonFile: creates, then adds only the keys that are absent", async () => {
	const dir = tmpDir("pibbi-merge-");
	const file = join(dir, "cfg.json");
	assert.equal(await mergeJsonFile(file, { a: 1, b: 2 }), true);
	assert.equal(await mergeJsonFile(file, { a: 9, c: 3 }), true);
	const after = await import(`node:fs/promises`).then((fs) => fs.readFile(file, "utf8"));
	assert.deepEqual(JSON.parse(after), { a: 1, b: 2, c: 3 });
	assert.equal(await mergeJsonFile(file, { a: 9 }), false, "nothing to add means no write");
});

test("applyDefaults: fills settings and every policy config, leaves edited values alone", async () => {
	const dir = tmpDir("pibbi-defaults-");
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
	const dir = tmpDir("pibbi-pins-");
	await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { "pkg-a": "1.2.3", "pkg-b": "^2.0.0", "pkg-c": "3.0.0" } }));
	for (const [name, version] of [["pkg-a", "1.2.4"], ["pkg-b", "2.5.0"], ["pkg-c", "3.0.0"]])
		await mkdir(join(dir, "node_modules", name), { recursive: true }).then(() => writeFile(join(dir, "node_modules", name, "package.json"), JSON.stringify({ version })));
	const notes = pinDrift(join(dir, "package.json"), join(dir, "node_modules"));
	assert.equal(notes.length, 1);
	assert.match(notes[0], /pkg-a: installed 1\.2\.4, Pibbi pins 1\.2\.3/);
});

test("installStaleness: a git install behind upstream or edited is reported; a lockfile rewrite and a dev checkout are not", async () => {
	const dir = tmpDir("pibbi-stale-");
	const git = (cwd: string, ...args: string[]) =>
		assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).status, 0, args.join(" "));
	const upstream = join(dir, "upstream");
	await mkdir(upstream);
	git(upstream, "init", "-q", "-b", "main");
	await writeFile(join(upstream, "a.md"), "one\n");
	await writeFile(join(upstream, "package-lock.json"), "{}\n");
	git(upstream, "add", ".");
	git(upstream, "commit", "-q", "-m", "one");
	const agentDir = join(dir, "agent");
	const install = join(agentDir, "git", "host", "pibbi");
	await mkdir(join(agentDir, "git", "host"), { recursive: true });
	git(dir, "clone", "-q", upstream, install);
	assert.deepEqual(installStaleness(install, agentDir), [], "fresh and clean");

	await writeFile(join(install, "package-lock.json"), "{ }\n");
	assert.deepEqual(installStaleness(install, agentDir), [], "the lockfile pi's npm install rewrites");

	await writeFile(join(upstream, "a.md"), "two\n");
	git(upstream, "commit", "-q", "-am", "two");
	await writeFile(join(install, "a.md"), "edited\n");
	const notes = installStaleness(install, agentDir);
	assert.equal(notes.length, 2);
	assert.match(notes[0], /is 1 commit\(s\) behind its upstream — run: pi update --extensions/);
	assert.match(notes[1], /has local changes \(a\.md\)/);
	assert.deepEqual(installStaleness(install, join(dir, "elsewhere")), [], "a checkout outside <agentDir>/git");
});

test("looseResources: finds local files, skips what the host vouched for and dotted entries", async () => {
	const dir = tmpDir("pibbi-loose-");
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

test("parseHostConfig: slimAutoSync accepts only a boolean", () => {
	assert.equal(parseHostConfig({ slimAutoSync: false }).slimAutoSync, false);
	assert.equal(parseHostConfig({ slimAutoSync: "no" }).slimAutoSync, undefined);
});

test("parseHostConfig: bad shapes degrade to the published defaults", () => {
	assert.deepEqual(parseHostConfig(null), { hiddenSkills: [], hiddenSkillsByPath: [], allowLooseResources: [] });
	assert.deepEqual(parseHostConfig({ hiddenSkills: ["a", 2], hiddenSkillsByPath: [{ path: "~/x", skills: ["b"] }, {}, "nope"], allowLooseResources: "no" }), {
		hiddenSkills: ["a"],
		hiddenSkillsByPath: [{ path: "~/x", skills: ["b"] }],
		allowLooseResources: [],
	});
});

test("staleSessionNote: a session says to restart once the install's commit moves past the one it loaded; a dev checkout or non-git root says nothing", async () => {
	const dir = tmpDir("pibbi-loaded-");
	const git = (...args: string[]) =>
		assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir }).status, 0, args.join(" "));
	assert.equal(installHead(dir), undefined, "not a git install");
	await mkdir(join(dir, ".git"));
	assert.equal(installHead(dir), undefined, "a .git that git cannot read stays quiet");
	await rm(join(dir, ".git"), { recursive: true });
	git("init", "-q", "-b", "main");
	await writeFile(join(dir, "a.md"), "one\n");
	git("add", ".");
	git("commit", "-q", "-m", "one");
	const loaded = installHead(dir);
	assert.match(loaded ?? "", /^[0-9a-f]{40}$/);
	assert.equal(staleSessionNote(loaded, installHead(dir)), undefined, "unchanged");
	await writeFile(join(dir, "a.md"), "two\n");
	git("commit", "-q", "-am", "two");
	assert.match(staleSessionNote(loaded, installHead(dir)) ?? "", /Pibbi was updated since this session started — restart pi/);
	assert.equal(staleSessionNote(undefined, installHead(dir)), undefined, "a session that could not read its commit stays quiet");

	const notes: string[] = [];
	const check = staleSessionWatch((note) => notes.push(note), dir);
	check();
	assert.deepEqual(notes, [], "nothing moved since the watch began");
	await writeFile(join(dir, "a.md"), "three\n");
	git("commit", "-q", "-am", "three");
	check();
	check();
	assert.equal(notes.length, 1, "said once, not every turn");
});
