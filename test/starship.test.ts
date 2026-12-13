/**
 * The vendored pi-starship tree and its recorded patches.
 *
 * What these pin, and why each one is a test rather than a smoke check:
 *
 *   - The tree in git is patched. `vendor/pi-starship/` is upstream's, but P1
 *     (the model card reads the registry's name) and P2 (the built-in config is
 *     Pibbi's bar), P3 (remote-pi is one glyph) and P4 (a coloured status keeps
 *     its colour) are Pibbi's, so a refresh
 *     that unpacked a new tarball and
 *     forgot the script fails here before anyone sees raw ids.
 *   - Applying twice changes nothing, and reversing then re-applying returns the
 *     exact same bytes. That is the property "run the script again" depends on.
 *   - An anchor that a refresh moved away fails loudly and names its patch,
 *     instead of writing nothing and leaving a tree that looks fine.
 *   - P1's order is alias → registry name → id/shorten_model, checked against the
 *     module Pi actually loads (the generated chunk, not `src/`).
 */

import assert from "node:assert/strict";
import { cpSync, promises as fs, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";

import { PATCHES, REMOTE_PI_FOLD, VENDOR_ROOT, applyPatches, checkPatches } from "../scripts/patch-starship.mjs";

const temporaries: string[] = [];
after(() => {
	for (const dir of temporaries) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway copy of the two trees the patches touch. */
function copyVendor(): string {
	const root = mkdtempSync(path.join(os.tmpdir(), "pibbi-starship-"));
	temporaries.push(root);
	for (const dir of ["src", "dist/chunks", "dist/index.ts"]) {
		cpSync(path.join(VENDOR_ROOT, dir), path.join(root, dir), { recursive: true });
	}
	return root;
}

/** Every file under `root`, sorted, so byte comparisons are deterministic. */
async function files(root: string): Promise<string[]> {
	const found: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			const absolute = path.join(dir, entry.name);
			if (entry.isDirectory()) await walk(absolute);
			else found.push(absolute);
		}
	};
	await walk(root);
	return found.sort();
}

/** The tree's text, by relative path — the value an idempotent run must not change. */
async function snapshot(root: string): Promise<Map<string, string>> {
	const texts = new Map<string, string>();
	for (const file of await files(root)) texts.set(path.relative(root, file), await fs.readFile(file, "utf8"));
	return texts;
}

/** Undo every patch in a copy — the state a fresh tarball arrives in. */
async function unpatch(root: string): Promise<void> {
	for (const file of await files(root)) {
		const text = await fs.readFile(file, "utf8");
		const reverted = PATCHES.flatMap((patch) => patch.edits).reduce(
			(current, edit) => current.replace(edit.replace, edit.find),
			text,
		);
		if (reverted !== text) await fs.writeFile(file, reverted);
	}
}

test("the vendored tree in git carries every patch", () => {
	assert.deepEqual(checkPatches(VENDOR_ROOT), []);
	// A re-run is a no-op: every edit says "already", so nothing is written.
	const report = applyPatches(VENDOR_ROOT);
	assert.deepEqual(report.edited, []);
	assert.equal(report.already.length, PATCHES.flatMap((patch) => patch.edits).length);
});

test("applying the patches twice leaves the tree byte for byte", async () => {
	const root = copyVendor();
	await unpatch(root);
	// The reverted tree is the state a refresh leaves: nothing is applied yet.
	assert.notDeepEqual(checkPatches(root), []);

	const pristine = await snapshot(root);
	assert.ok(applyPatches(root).edited.length > 0);
	const once = await snapshot(root);
	assert.deepEqual(checkPatches(root), []);

	// The same bytes as the patched tree in git — the script reproduces Pibbi's
	// patches exactly, not something close to them.
	const shipped = await snapshot(VENDOR_ROOT);
	for (const [file, text] of once) assert.equal(text, shipped.get(file), `${file} differs from the vendored tree`);

	// Idempotent: a second run writes nothing and changes nothing.
	const again = applyPatches(root);
	assert.deepEqual(again.edited, []);
	assert.deepEqual(await snapshot(root), once);
	assert.notDeepEqual(once, pristine);
});

test("an anchor a refresh moved away fails loudly and names the patch", async () => {
	const root = copyVendor();
	await unpatch(root);
	// Upstream reworded the line P1 replaces: the patch can no longer be applied.
	const [modelEdit] = PATCHES.find((patch) => patch.id === "P1")?.edits ?? [];
	assert.ok(modelEdit !== undefined);
	const victim = path.join(root, "src/modules/model.ts");
	await fs.writeFile(victim, (await fs.readFile(victim, "utf8")).replace(modelEdit.find, "const model = runtime.model.id;"));
	assert.throws(
		() => applyPatches(root),
		(error: Error) => /P1: anchor .* occurs 0 times in src\/modules\/model\.ts/.test(error.message),
	);
	// A half-applied tree is reported, never silently accepted as patched.
	assert.ok(checkPatches(root).some((entry) => entry.startsWith("P1 ")));
});

test("the model card reads the alias, then the registry name, then the id", async () => {
	const chunk = await modelChunk();
	const starship = (await import(pathToFileURL(chunk).href)) as {
		MODULE_DEFINITIONS: Array<{
			name: string;
			options?: Record<string, { default?: unknown }>;
			values?: (context: { runtime: unknown; options: Record<string, unknown> }) => { model?: string } | undefined;
		}>;
	};
	const model = starship.MODULE_DEFINITIONS.find((definition) => definition.name === "model");
	assert.ok(model?.values !== undefined, "the vendored catalog exports the model module");
	const options = Object.fromEntries(Object.entries(model.options ?? {}).map(([key, schema]) => [key, schema.default]));
	const name = (model_: unknown, overrides: Record<string, unknown> = {}): string | undefined =>
		model.values?.({ runtime: { model: model_ }, options: { ...options, ...overrides } })?.model;

	// 1. An explicit alias is a user's intent, so it wins over everything.
	assert.equal(name({ provider: "p", id: "gemini-pro-5-5", name: "Opus" }, { model_aliases: { "gemini-pro-5-5": "O5" } }), "O5");
	// 2. The registry's own name, normalized by Pibbi's one copy of the rules.
	assert.equal(name({ provider: "p", id: "gemini-pro-5-5", name: "Gemini Pro 5.5 (latest)" }), "Gemini Pro 5.5");
	assert.equal(name({ provider: "p", id: "mimo-v2.6-flash", name: "MiMo-V2.6-Flash" }), "MiMo V2.6 Flash");
	// 3. No name to show: the id, shortened only when the config asks for it.
	assert.equal(name({ provider: "p", id: "gemini-pro-5-5" }), "gemini-pro-5-5");
	assert.equal(name({ provider: "p", id: "gemini-pro-5-5-latest" }, { shorten_model: true }), "gemini-pro-5-5");
	// An alias for another id is not this model's name.
	assert.equal(name({ provider: "p", id: "other", name: "Other" }, { model_aliases: { "gemini-pro-5-5": "O5" } }), "Other");
});

test("remote-pi's statuses fold into one key valued by state", () => {
	// The exact text P3 writes into dist/index.ts (the first test pins that it is there).
	const fold = new Function(`${REMOTE_PI_FOLD(false)}return foldRemotePiStatuses;`)() as (
		statuses: Map<string, string>,
	) => Map<string, string>;
	const folded = (entries: Array<[string, string]>) => [...fold(new Map(entries))];

	assert.deepEqual(folded([["chrome", "c"]]), [["chrome", "c"]]);
	assert.deepEqual(folded([["a", "1"], ["remote-pi:session", "📡 local (0)"], ["b", "2"]]), [
		["a", "1"],
		["remote-pi", "local"],
		["b", "2"],
	]);
	const session: [string, string] = ["remote-pi:session", "📡 local (1)"];
	assert.deepEqual(folded([session, ["remote-pi:relay", "🟡 relay waiting for pairing"]]), [["remote-pi", "waiting"]]);
	assert.deepEqual(folded([session, ["remote-pi:relay", "🟢 relay"]]), [["remote-pi", "paired"]]);
	assert.deepEqual(
		folded([session, ["remote-pi:relay", "🟢 relay"], ["remote-pi:peer-active", "📱 phone"]]),
		[["remote-pi", "active"]],
	);
});

test("the folded remote-pi key is one glyph coloured by state, with no text", async () => {
	const chunk = await chunkHolding("var extensionStatusModule = defineModule({");
	const starship = (await import(pathToFileURL(chunk).href)) as {
		MODULE_DEFINITIONS: Array<{ name: string; values?: (context: unknown) => { statuses?: unknown } | undefined }>;
	};
	const module = starship.MODULE_DEFINITIONS.find((definition) => definition.name === "extension_status");
	assert.ok(module?.values !== undefined, "the vendored catalog exports the extension_status module");
	const render = (entries: Array<[string, string]>, styles: Record<string, string> = {}) =>
		module.values?.({
			runtime: { extensionStatuses: new Map(entries) },
			extensionStatus: { separator: " ", maxStatuses: 5, icons: { "remote-pi": "●" }, styles },
			palette: {},
		})?.statuses as Array<{ text: string; style?: { fg?: unknown } }>;

	const [local] = render([["remote-pi", "local"]]);
	const [waiting] = render([["remote-pi", "waiting"]], { "remote-pi": "bold green" });
	// The glyph replaces the text and any configured icon; the state's colour beats a configured style.
	assert.equal(local.text, "\u{F0003}");
	assert.equal(waiting.text, "\u{F0003}");
	assert.notDeepEqual(local.style, waiting.style);
	assert.notDeepEqual(waiting.style, render([["remote-pi", "paired"]])[0].style);
	// Another extension's statuses keep upstream's plain rendering.
	assert.equal(module.values?.({
		runtime: { extensionStatuses: new Map([["x", "🔌 ok"]]) },
		extensionStatus: { separator: " ", maxStatuses: 5, icons: {}, styles: {} },
		palette: {},
	})?.statuses, "🔌 ok");
});

test("a status its extension coloured keeps that colour unless the config styles its key", async () => {
	const chunk = await chunkHolding("var extensionStatusModule = defineModule({");
	const starship = (await import(pathToFileURL(chunk).href)) as {
		MODULE_DEFINITIONS: Array<{ name: string; values?: (context: unknown) => { statuses?: unknown } | undefined }>;
	};
	const module = starship.MODULE_DEFINITIONS.find((definition) => definition.name === "extension_status");
	assert.ok(module?.values !== undefined, "the vendored catalog exports the extension_status module");
	const render = (value: string, styles: Record<string, string> = {}) =>
		module.values?.({
			runtime: { extensionStatuses: new Map([["ctx-budget", value]]) },
			extensionStatus: { separator: " ", maxStatuses: 5, icons: { "ctx-budget": "●" }, styles },
			palette: {},
		})?.statuses as Array<{ text: string; style?: unknown }>;

	// Pi's theme.fg in truecolor and in 256-colour mode, read from the text when no raw statuses come along.
	assert.deepEqual(render("\x1b[38;2;255;204;0m112k/150k\x1b[39m")[0].style, {
		foreground: { kind: "rgb", red: 255, green: 204, blue: 0 },
	});
	assert.deepEqual(render("\x1b[38;5;214m112k/150k\x1b[39m")[0].style, { foreground: { kind: "fixed", value: 214 } });
	// A style configured for the key is the user's intent and beats the extension's colour.
	assert.deepEqual(render("\x1b[38;5;214m112k/150k\x1b[39m", { "ctx-budget": "bold white" })[0].style, {
		bold: true,
		foreground: { kind: "named", name: "white" },
	});
	// An uncoloured status keeps upstream's plain rendering.
	assert.equal(render("112k/150k"), "● 112k/150k");
});

test("the footer Pi draws keeps a coloured status's colour, pinned by key or not", async () => {
	// The render step sanitizes statuses before the module's values run, so this goes through renderStatusline,
	// the function the footer calls, on a copy of dist laid out as in the repo (P1 imports ../../../extensions).
	const root = mkdtempSync(path.join(os.tmpdir(), "pibbi-starship-render-"));
	temporaries.push(root);
	const dist = path.join(root, "vendor/pi-starship/dist");
	cpSync(path.join(VENDOR_ROOT, "dist/chunks"), path.join(dist, "chunks"), { recursive: true });
	const repo = path.resolve(VENDOR_ROOT, "../..");
	for (const dir of ["extensions", "node_modules"]) symlinkSync(path.join(repo, dir), path.join(root, dir));
	const index = path.join(dist, "index.ts");
	writeFileSync(index, `${readFileSync(path.join(VENDOR_ROOT, "dist/index.ts"), "utf8")}\nexport { renderStatusline };\n`);
	const configFile = path.join(root, "pi-starship.toml");
	writeFileSync(
		configFile,
		'format = "(${extension_status.ctx-budget} )$extension_status"\n[extension_status]\nstyle = "bold white"\n',
	);

	const configChunk = readdirSync(path.join(dist, "chunks")).find(
		(name) => name.endsWith(".ts") && readFileSync(path.join(dist, "chunks", name), "utf8").includes("function loadStarshipConfig"),
	);
	assert.ok(configChunk, "a vendored chunk defines loadStarshipConfig");
	const { loadStarshipConfig } = (await import(pathToFileURL(path.join(dist, "chunks", configChunk)).href)) as {
		loadStarshipConfig: (file: string) => { config: unknown; diagnostics: unknown[] };
	};
	const { renderStatusline } = (await import(pathToFileURL(index).href)) as {
		renderStatusline: (config: unknown, runtime: unknown, width: number, trueColor: boolean) => { ansi: string };
	};
	const loaded = loadStarshipConfig(configFile);
	assert.deepEqual(loaded.diagnostics, []);
	const runtime = {
		cwd: root,
		thinkingLevel: "off",
		turnCount: 0,
		activeTools: new Map(),
		isStreaming: false,
		tokenTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		usingSubscription: false,
		gitBranch: null,
		now: new Date(),
		extensionStatuses: new Map([
			["ctx-budget", "\x1b[38;2;245;158;11m112k/150k\x1b[39m"], // pinned in format: context-nudge's yellow gauge
			["other", "\x1b[38;5;167mhey\x1b[39m"], // through $extension_status, 256-colour
		]),
	};
	const { ansi } = renderStatusline(loaded.config, runtime, 80, true);
	assert.match(ansi, /\x1b\[38;2;245;158;11m[^\x1b]*112k\/150k/);
	assert.match(ansi, /\x1b\[38;5;167m[^\x1b]*hey/);
});

/** The one generated chunk holding the model module (the build hashes names). */
function modelChunk(): Promise<string> {
	return chunkHolding("var modelModule = defineModule({");
}

/** The one generated chunk holding `marker` (the build hashes names). */
async function chunkHolding(marker: string): Promise<string> {
	const dir = path.join(VENDOR_ROOT, "dist/chunks");
	for (const entry of await fs.readdir(dir)) {
		if (!entry.endsWith(".ts")) continue;
		const file = path.join(dir, entry);
		if (readFileSync(file, "utf8").includes(marker)) return file;
	}
	throw new Error(`no chunk under vendor/pi-starship/dist/chunks holds ${JSON.stringify(marker)}`);
}
