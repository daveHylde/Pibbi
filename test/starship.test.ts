/**
 * The vendored pi-starship tree and its two recorded patches.
 *
 * What these pin, and why each one is a test rather than a smoke check:
 *
 *   - The tree in git is patched. `vendor/pi-starship/` is upstream's, but P1
 *     (the model card reads the registry's name) and P2 (the built-in config is
 *     Pibbi's bar) are Pibbi's, so a refresh that unpacked a new tarball and
 *     forgot the script fails here before anyone sees raw ids.
 *   - Applying twice changes nothing, and reversing then re-applying returns the
 *     exact same bytes. That is the property "run the script again" depends on.
 *   - An anchor that a refresh moved away fails loudly and names its patch,
 *     instead of writing nothing and leaving a tree that looks fine.
 *   - P1's order is alias → registry name → id/shorten_model, checked against the
 *     module Pi actually loads (the generated chunk, not `src/`).
 */

import assert from "node:assert/strict";
import { cpSync, promises as fs, mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";

import { PATCHES, VENDOR_ROOT, applyPatches, checkPatches } from "../scripts/patch-starship.mjs";

const temporaries: string[] = [];
after(() => {
	for (const dir of temporaries) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway copy of the two trees the patches touch. */
function copyVendor(): string {
	const root = mkdtempSync(path.join(os.tmpdir(), "pibbi-starship-"));
	temporaries.push(root);
	for (const dir of ["src", "dist/chunks"]) {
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

/** Undo both patches in a copy — the state a fresh tarball arrives in. */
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

test("the vendored tree in git carries both patches", () => {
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
	// two patches exactly, not something close to them.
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
	assert.equal(name({ provider: "p", id: "claude-opus-5-5", name: "Opus" }, { model_aliases: { "claude-opus-5-5": "O5" } }), "O5");
	// 2. The registry's own name, normalized by Pibbi's one copy of the rules.
	assert.equal(name({ provider: "p", id: "claude-opus-5-5", name: "Claude Opus 5.5 (latest)" }), "Claude Opus 5.5");
	assert.equal(name({ provider: "p", id: "mimo-v2.6-flash", name: "MiMo-V2.6-Flash" }), "MiMo V2.6 Flash");
	// 3. No name to show: the id, shortened only when the config asks for it.
	assert.equal(name({ provider: "p", id: "claude-opus-5-5" }), "claude-opus-5-5");
	assert.equal(name({ provider: "p", id: "claude-opus-5-5" }, { shorten_model: true }), "opus-5-5");
	// An alias for another id is not this model's name.
	assert.equal(name({ provider: "p", id: "other", name: "Other" }, { model_aliases: { "claude-opus-5-5": "O5" } }), "Other");
});

/** The one generated chunk holding the model module (the build hashes names). */
async function modelChunk(): Promise<string> {
	const dir = path.join(VENDOR_ROOT, "dist/chunks");
	for (const entry of await fs.readdir(dir)) {
		if (!entry.endsWith(".ts")) continue;
		const file = path.join(dir, entry);
		if (readFileSync(file, "utf8").includes("var modelModule = defineModule({")) return file;
	}
	throw new Error("no chunk under vendor/pi-starship/dist/chunks holds the model module");
}
