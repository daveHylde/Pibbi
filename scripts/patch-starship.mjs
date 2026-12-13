#!/usr/bin/env node
/**
 * scripts/patch-starship.mjs — Pibbi's three patches on the vendored
 * @narumitw/pi-starship tree.
 *
 * The published tarball carries a generated `dist/` (`index.ts` plus hashed
 * chunks, written by upstream's `scripts/build-runtime.mjs`, which npm does not
 * publish), so a patch can only be applied by content: every edit below names
 * text that must occur exactly once in a named file and the text that replaces
 * it. Two consequences, both deliberate:
 *
 *   - Applying twice is a no-op. A run that finds the replacement already there
 *     says `already` and writes nothing, so the script is safe on a tree that is
 *     already patched.
 *   - An anchor a refresh moved away fails loudly and names the patch. Upstream
 *     owns `src/` and regenerates `dist/`, so an edit that silently does nothing
 *     is the one outcome that must not happen: it shows raw model ids or Pi's
 *     native footer instead of Pibbi's bar.
 *
 * Two copies of each patch exist on purpose — `src/` is the readable original a
 * reader of the vendored tree opens, `dist/` is what Pi actually loads. They are
 * the same edit in the same shape.
 *
 *   node scripts/patch-starship.mjs            # re-apply to vendor/pi-starship/
 *   node scripts/patch-starship.mjs --check    # report only, write nothing
 *
 * P1 — the model card reads the registry's own name. Upstream renders
 * `model_aliases[runtime.model.id]` and falls back to the raw id, ignoring the
 * registry name it is already holding; that is what `/pibbi model-names --write`
 * used to work around. Pibbi's order: an explicit alias still wins (a user's
 * alias is intent), then the registry name normalized by
 * `extensions/model-names.ts` (one copy of the rules, same package), then
 * `shorten_model`/the id as upstream has it.
 *
 * P2 — the built-in config is Pibbi's bar. A machine with no
 * `pi-starship.toml` gets Pibbi's format and module defaults instead of Pi's
 * native footer; a user who has a config keeps it byte for byte.
 *
 * P3 — remote-pi is one glyph coloured by state. remote-pi sets up to three
 * statuses (`remote-pi:session` "📡 local (0)", `remote-pi:relay`,
 * `remote-pi:peer-active`); the runtime folds them into one `remote-pi` key
 * whose value is the state (local / waiting / paired / active), so
 * `${extension_status.remote-pi}` pins it, and the module draws that key as
 * nf-md-access_point in the state's colour, with no text.
 *
 * P4 — a status its extension coloured keeps that colour. Upstream sanitizes
 * every status, dropping the escapes `theme.fg` wrote (context-nudge's yellow
 * and red gauge drew as plain module style), and does so before the module's
 * values run, so the render step hands the raw statuses along. The first
 * truecolor or 256-colour foreground in the raw text becomes the status's style,
 * unless the config styles that key.
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The vendored tree, as `pi` installs it. */
export const VENDOR_ROOT = path.join(HERE, "..", "vendor", "pi-starship");

/** Where Pi loads the model card and the built-in config from. */
const CHUNK_DIR = "dist/chunks";
const MODEL_CHUNK = { dir: CHUNK_DIR, marker: "var modelModule = defineModule({" };
const CONFIG_CHUNK = { dir: CHUNK_DIR, marker: "var BUILT_IN_CONFIG = {" };

/** The registry name is normalized by Pibbi's one copy of the rules. */
const NORMALIZE_IMPORT = 'import { normalizeRegistryName } from "../../../../extensions/model-names.ts";';

/** The line upstream uses to choose a model name. */
const MODEL_PICK =
	"    const model = alias ?? (options.shorten_model === true ? shortenModel(runtime.model.id) : runtime.model.id);";

/** P1's replacement: alias → registry name → shorten_model/the id. */
const MODEL_PICK_PATCHED = `    const registryName =
      typeof runtime.model.name === "string" ? normalizeRegistryName(runtime.model.name) : "";
    const model =
      alias ??
      (registryName !== "" ? registryName : options.shorten_model === true ? shortenModel(runtime.model.id) : runtime.model.id);`;

/** P2's bar, line for line what the README documents and a real session renders. */
const PIBBI_FORMAT =
	"$provider$model$thinking$context$extension_status$fill$directory$git_branch";

/** The same format as the TOML document `/starship` opens when a draft is made. */
const UPSTREAM_DOCUMENT = `$brand\\
$model\\
$thinking\\
$directory\\
$git_branch\\
$git_status\\
$activity\\
$context\\
$time"""\`;`;

const PIBBI_DOCUMENT = `$provider\\
$model\\
$thinking\\
$context\\
$extension_status\\
$fill\\
$directory\\
$git_branch"""\`;`;

const UPSTREAM_FORMAT =
	'const BUILT_IN_FORMAT = "$brand$model$thinking$directory$git_branch$git_status$activity$context$time";';
const PIBBI_FORMAT_CODE = `const BUILT_IN_FORMAT = "${PIBBI_FORMAT}";`;

/** Generated chunk: same declarations with esbuild's `var`. */
const UPSTREAM_FORMAT_CHUNK = UPSTREAM_FORMAT.replace("const BUILT_IN_FORMAT", "var BUILT_IN_FORMAT");
const PIBBI_FORMAT_CHUNK = PIBBI_FORMAT_CODE.replace("const BUILT_IN_FORMAT", "var BUILT_IN_FORMAT");

/**
 * P2's module defaults: provider as a Nerd Font glyph instead of an emoji, the
 * model without one, a dim brain for the thinking level, ctx as `42.1%(128k)`
 * always visible, and the directory/branch pair on the right of `$fill`. No
 * `extension_status` producer is referenced — `$extension_status` is the
 * generic slot, so another extension's statuses still show.
 */
const PIBBI_MODULE_DEFAULTS = `// Pibbi patch P2: the built-in bar, over upstream's module defaults.
const PIBBI_MODULE_DEFAULTS = {
  provider: {
    format: "[$provider ]($style)",
    symbol: "",
    style: "bold blue",
    options: {
      provider_aliases: {
        anthropic: "\\uF069",
        opencode: "\\uF121",
        "opencode-go": "O",
      },
    },
  },
  model: { format: "[$model ]($style)", symbol: "", style: "bold blue" },
  thinking: { format: "[$symbol $level ]($style)", symbol: "\\u{F09D1}", style: "#6e6e72" },
  context: {
    format: "[$percentage(\\\\($window\\\\))]($style) ",
    display: [
      { threshold: 0, style: "bold green", hidden: false },
      { threshold: 60, style: "bold yellow", hidden: false },
      { threshold: 80, style: "bold red", hidden: false },
    ],
  },
  directory: {
    format: "[$symbol $path]($style) ",
    symbol: "\\u{F024B}",
    style: "blue bold",
    options: { truncation_length: 0, truncate_to_repo: false },
  },
  git_branch: { format: "[$symbol $branch]($style)", symbol: "\\u{F062C}", style: "cyan bold" },
};

for (const [name, defaults] of Object.entries(PIBBI_MODULE_DEFAULTS)) {
  const module = BUILT_IN_MODULES[name];
  const { options, ...fields } = defaults;
  Object.assign(module, fields);
  for (const [key, value] of Object.entries(options ?? {})) module.options[key] = structuredClone(value);
  module.formatAst = parseFormat(module.format);
}

`;

/** P3: the remote-pi statuses, folded into one key valued by state. */
export const REMOTE_PI_FOLD = (types) => `// Pibbi patch P3: remote-pi's statuses fold into one \`remote-pi\` key, valued by state.
function foldRemotePiStatuses(statuses${types ? ": ReadonlyMap<string, string>" : ""})${types ? ": ReadonlyMap<string, string>" : ""} {
  if (![...statuses.keys()].some((key) => key.startsWith("remote-pi:"))) return statuses;
  const relay = statuses.get("remote-pi:relay")?.trim();
  const state = statuses.get("remote-pi:peer-active")?.trim()
    ? "active"
    : relay
      ? /waiting/iu.test(relay) ? "waiting" : "paired"
      : "local";
  const folded = new Map${types ? "<string, string>" : ""}();
  for (const [key, value] of statuses) {
    if (!key.startsWith("remote-pi:")) folded.set(key, value);
    else if (!folded.has("remote-pi")) folded.set("remote-pi", state);
  }
  return folded;
}

`;

/** P3: the folded key drawn as one glyph, coloured by state. */
const REMOTE_PI_STATUS = (types) => `// Pibbi patch P3: the folded remote-pi key is nf-md-access_point coloured by state, no text.
const REMOTE_PI_STATE_STYLES${types ? ": Readonly<Record<string, string>>" : ""} = {
  local: "#6e6e72",
  waiting: "bold yellow",
  paired: "bold green",
  active: "bold cyan",
};

function remotePiStatus(key${types ? ": string" : ""}, value${types ? ": string" : ""})${types ? ": { key: string; text: string; style: string } | undefined" : ""} {
  const state = value.trim();
  if (key !== "remote-pi" || !Object.hasOwn(REMOTE_PI_STATE_STYLES, state)) return undefined;
  return { key, text: "\\u{F0003}", style: REMOTE_PI_STATE_STYLES[state] };
}

`;

const STATUS_PICK =
	".map(([key, value]) => ({ key, text: formatExtensionStatus(key, value, extensionStatus.icons) }))";

const STATUS_CHUNK = { dir: CHUNK_DIR, marker: "var extensionStatusModule = defineModule({" };

/** Where the module has its statuses and the configured styles in hand. */
const STATUS_STYLES = "    const { separator, styles } = extensionStatus;";

/** P4: a status with no style of its own or configured for its key takes its extension's colour. */
const STATUS_STYLES_COLOURED = (types) => `${STATUS_STYLES}
    // Pibbi patch P4: the sanitizer drops a status's colour codes, so its colour becomes its style.
    for (const status of statuses${types ? " as Array<{ key: string; text: string; style?: string }>" : ""}) {
      if (status.style === undefined && configuredStatusValue(status.key, styles) === undefined) status.style = statusColour(${types ? "(runtime as { rawExtensionStatuses?: ReadonlyMap<string, string> })" : "runtime"}.rawExtensionStatuses?.get(status.key) ?? status.text);
    }`;

/** P4: the render step sanitizes statuses before the module sees them, so it hands over the raw ones too. */
const SANITIZED_STATUSES = (types) =>
	types
		? `          [...runtime.extensionStatuses].map(([key, value]) => [key, sanitizeTerminalText(value)]),
        ),`
		: `          [...runtime.extensionStatuses].map(([key, value]) => [key, sanitizeTerminalText(value)])
        )`;
const SANITIZED_STATUSES_RAW = (types) =>
	types
		? `${SANITIZED_STATUSES(true)}
        // Pibbi patch P4: the escapes theme.fg wrote, for extension_status to read the colour from.
        ...({ rawExtensionStatuses: runtime.extensionStatuses } as object),`
		: `${SANITIZED_STATUSES(false)},
        // Pibbi patch P4: the escapes theme.fg wrote, for extension_status to read the colour from.
        rawExtensionStatuses: runtime.extensionStatuses`;

/** P4: the first foreground colour Pi's theme.fg wrote into a status, as a style. */
const STATUS_COLOUR = (types) => `// Pibbi patch P4: theme.fg's truecolor or 256-colour foreground, as a style string.
function statusColour(text${types ? ": string" : ""})${types ? ": string | undefined" : ""} {
  const sgr = /\\u001b\\[38;(?:2;(\\d{1,3});(\\d{1,3});(\\d{1,3})|5;(\\d{1,3}))m/u.exec(text);
  if (!sgr) return undefined;
  if (sgr[4] !== undefined) return sgr[4];
  return \`#\${[sgr[1], sgr[2], sgr[3]].map((part) => Number(part).toString(16).padStart(2, "0")).join("")}\`;
}

`;

const RUNTIME_STATUSES = "    extensionStatuses: footerData.getExtensionStatuses(),";
const RUNTIME_STATUSES_FOLDED = "    extensionStatuses: foldRemotePiStatuses(footerData.getExtensionStatuses()),";

/**
 * Every edit Pibbi applies, in order. `file` is a path relative to the vendored
 * root, or `{ dir, marker }` for the one generated chunk that holds a
 * declaration (its hashed name changes on every upstream release).
 */
export const PATCHES = [
	{
		id: "P1",
		what: "the model card reads the registry's name before the id",
		edits: [
			{
				file: "src/modules/model.ts",
				find: 'import { defineModule } from "./types.js";',
				replace: `import { defineModule } from "./types.js";\n${NORMALIZE_IMPORT}`,
			},
			{
				file: MODEL_CHUNK,
				find: 'import { sanitizeTerminalText as sanitizeTerminalText5 } from "@narumitw/pi-tui-kit/terminal-text";',
				replace: `import { sanitizeTerminalText as sanitizeTerminalText5 } from "@narumitw/pi-tui-kit/terminal-text";\n${NORMALIZE_IMPORT}`,
			},
			{ file: "src/modules/model.ts", find: MODEL_PICK, replace: MODEL_PICK_PATCHED },
			{ file: MODEL_CHUNK, find: MODEL_PICK, replace: MODEL_PICK_PATCHED },
		],
	},
	{
		id: "P2",
		what: "the built-in config is Pibbi's bar, not Pi's native footer",
		edits: [
			{
				file: "src/config.ts",
				find: `${UPSTREAM_DOCUMENT}\n\n${UPSTREAM_FORMAT}`,
				replace: `${PIBBI_DOCUMENT}\n\n${PIBBI_FORMAT_CODE}`,
			},
			{
				file: CONFIG_CHUNK,
				find: `${UPSTREAM_DOCUMENT}\n${UPSTREAM_FORMAT_CHUNK}`,
				replace: `${PIBBI_DOCUMENT}\n${PIBBI_FORMAT_CHUNK}`,
			},
			{
				file: "src/config.ts",
				find: "export const BUILT_IN_CONFIG: StarshipConfig = {",
				replace: `${PIBBI_MODULE_DEFAULTS}export const BUILT_IN_CONFIG: StarshipConfig = {`,
			},
			{
				file: CONFIG_CHUNK,
				find: "var BUILT_IN_CONFIG = {",
				replace: `${PIBBI_MODULE_DEFAULTS}var BUILT_IN_CONFIG = {`,
			},
		],
	},
	{
		id: "P3",
		what: "remote-pi is one glyph coloured by state, not '📡 local'",
		edits: [
			{ file: "src/pi-starship.ts", find: RUNTIME_STATUSES, replace: RUNTIME_STATUSES_FOLDED },
			{ file: "dist/index.ts", find: RUNTIME_STATUSES, replace: RUNTIME_STATUSES_FOLDED },
			{
				file: "src/pi-starship.ts",
				find: "function formatDiagnostics(loaded: LoadedStarshipConfig): string {",
				replace: `${REMOTE_PI_FOLD(true)}function formatDiagnostics(loaded: LoadedStarshipConfig): string {`,
			},
			{
				file: "dist/index.ts",
				find: "function formatDiagnostics(loaded) {",
				replace: `${REMOTE_PI_FOLD(false)}function formatDiagnostics(loaded) {`,
			},
			{
				file: "src/modules/extension-status.ts",
				find: STATUS_PICK,
				replace:
					".map(([key, value]): { key: string; text: string; style?: string } => remotePiStatus(key, value) ?? { key, text: formatExtensionStatus(key, value, extensionStatus.icons) })",
			},
			{
				file: STATUS_CHUNK,
				find: STATUS_PICK,
				replace:
					".map(([key, value]) => remotePiStatus(key, value) ?? { key, text: formatExtensionStatus(key, value, extensionStatus.icons) })",
			},
			{
				file: "src/modules/extension-status.ts",
				find: `      Object.keys(styles).length === 0
        ? statuses.map(({ text }) => text).join(separator)
        : statuses.flatMap(({ key, text }, index) => {
            const configured = configuredStatusValue(key, styles);`,
				replace: `      Object.keys(styles).length === 0 && statuses.every(({ style }) => style === undefined)
        ? statuses.map(({ text }) => text).join(separator)
        : statuses.flatMap(({ key, text, style: own }, index) => {
            const configured = own ?? configuredStatusValue(key, styles);`,
			},
			{
				file: STATUS_CHUNK,
				find: `const content = Object.keys(styles).length === 0 ? statuses.map(({ text: text2 }) => text2).join(separator) : statuses.flatMap(({ key, text: text2 }, index) => {
      const configured = configuredStatusValue(key, styles);`,
				replace: `const content = Object.keys(styles).length === 0 && statuses.every(({ style }) => style === void 0) ? statuses.map(({ text: text2 }) => text2).join(separator) : statuses.flatMap(({ key, text: text2, style: own }, index) => {
      const configured = own ?? configuredStatusValue(key, styles);`,
			},
			{
				file: "src/modules/extension-status.ts",
				find: "export function formatExtensionStatus(",
				replace: `${REMOTE_PI_STATUS(true)}export function formatExtensionStatus(`,
			},
			{
				file: STATUS_CHUNK,
				find: "function formatExtensionStatus(key, value, configuredIcons) {",
				replace: `${REMOTE_PI_STATUS(false)}function formatExtensionStatus(key, value, configuredIcons) {`,
			},
		],
	},
	{
		id: "P4",
		what: "a status its extension coloured keeps that colour",
		edits: [
			{ file: "src/modules/extension-status.ts", find: STATUS_STYLES, replace: STATUS_STYLES_COLOURED(true) },
			{ file: STATUS_CHUNK, find: STATUS_STYLES, replace: STATUS_STYLES_COLOURED(false) },
			{ file: "src/modules/render.ts", find: SANITIZED_STATUSES(true), replace: SANITIZED_STATUSES_RAW(true) },
			{ file: "dist/index.ts", find: SANITIZED_STATUSES(false), replace: SANITIZED_STATUSES_RAW(false) },
			{
				file: "src/modules/extension-status.ts",
				find: "function configuredStatusValue(key: string, configured: Readonly<Record<string, string>>): string | undefined {",
				replace: `${STATUS_COLOUR(true)}function configuredStatusValue(key: string, configured: Readonly<Record<string, string>>): string | undefined {`,
			},
			{
				file: STATUS_CHUNK,
				find: "function configuredStatusValue(key, configured) {",
				replace: `${STATUS_COLOUR(false)}function configuredStatusValue(key, configured) {`,
			},
		],
	},
];

/** The file an edit names: a path, or the one chunk under `dir` holding `marker`. */
function target(root, file) {
	if (typeof file === "string") return file;
	const dir = path.join(root, file.dir);
	const hits = readdirSync(dir).filter(
		(name) => name.endsWith(".ts") && readFileSync(path.join(dir, name), "utf8").includes(file.marker),
	);
	if (hits.length !== 1) {
		throw new Error(
			`expected exactly one file in ${file.dir}/ containing ${JSON.stringify(file.marker)}, found ${hits.length}`,
		);
	}
	return path.posix.join(file.dir, hits[0]);
}

function quoted(text) {
	const line = text.split("\n").find((part) => part.trim() !== "") ?? text;
	return JSON.stringify(line.length > 72 ? `${line.slice(0, 72)}…` : line);
}

/** Apply every edit, writing only what is missing. Throws when an anchor is gone. */
export function applyPatches(root = VENDOR_ROOT) {
	const edited = [];
	const already = [];
	for (const patch of PATCHES) {
		for (const edit of patch.edits) {
			const file = target(root, edit.file);
			const absolute = path.join(root, file);
			const text = readFileSync(absolute, "utf8");
			if (text.includes(edit.replace)) {
				already.push(`${patch.id} ${file}`);
				continue;
			}
			const anchors = text.split(edit.find).length - 1;
			if (anchors !== 1) {
				throw new Error(
					`${patch.id}: anchor ${quoted(edit.find)} occurs ${anchors} times in ${file} — re-vendor and update scripts/patch-starship.mjs`,
				);
			}
			writeFileSync(absolute, text.replace(edit.find, edit.replace));
			edited.push(`${patch.id} ${file}`);
		}
	}
	return { edited, already };
}

/** What is missing from the tree, patch by patch. Empty means fully patched. */
export function checkPatches(root = VENDOR_ROOT) {
	const missing = [];
	for (const patch of PATCHES) {
		for (const edit of patch.edits) {
			const file = target(root, edit.file);
			if (!readFileSync(path.join(root, file), "utf8").includes(edit.replace)) missing.push(`${patch.id} ${file}`);
		}
	}
	return missing;
}

/** `node scripts/patch-starship.mjs [--check]` */
function main(argv) {
	if (argv.includes("--check")) {
		let missing;
		try {
			missing = checkPatches();
		} catch (error) {
			console.error(`FAIL  ${error.message}`);
			process.exitCode = 1;
			return;
		}
		for (const patch of PATCHES) {
			const own = missing.filter((entry) => entry.startsWith(`${patch.id} `));
			console.log(
				own.length === 0
					? `OK    ${patch.id} — ${patch.what}`
					: `FAIL  ${patch.id} — ${patch.what}: ${own.join(", ")}`,
			);
		}
		process.exitCode = missing.length === 0 ? 0 : 1;
		return;
	}
	let report;
	try {
		report = applyPatches();
	} catch (error) {
		console.error(`FAIL  ${error.message}`);
		process.exitCode = 1;
		return;
	}
	for (const patch of PATCHES) {
		const ran = report.edited.filter((entry) => entry.startsWith(`${patch.id} `));
		const done = report.already.filter((entry) => entry.startsWith(`${patch.id} `));
		console.log(
			`${ran.length > 0 ? "APPLY" : "OK   "} ${patch.id} — ${patch.what} (${ran.length} written, ${done.length} already)`,
		);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main(process.argv.slice(2));
