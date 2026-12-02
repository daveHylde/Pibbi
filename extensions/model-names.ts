/**
 * Pibbi model names.
 *
 * One pure function turns a model into the name a statusline should show:
 * `modelDisplayName({ provider, id, name })`. It reads nothing, spawns nothing
 * and runs no derivation at load — a name is computed only when something
 * renders one.
 *
 * Order, and why each step exists:
 *
 *   1. an override keyed `provider/id` — the escape hatch for a registry name
 *      that is genuinely wrong. Provider-scoped, so one provider's typo cannot
 *      rename another provider's model; `"anthropic/claude-opus-5-5": "Opus 5.5"`
 *      keeps a hand-written short alias working.
 *   2. the registry's own name, normalized — `Claude Haiku 4.5 (latest)` and
 *      `MiMo-V2.6-Flash` are the same kind of name, so one normalizer covers
 *      both. A registry name that is just the id again is no name at all.
 *   3. the id itself, derived — `claude-opus-5-5` → `Claude Opus 5.5`. This is
 *      the case that keeps a brand-new model correct with no edit anywhere.
 *
 * Provider-blind alias tables are the thing this replaces: they rot on every
 * model release, need ~900 entries to cover every provider, and cannot let two
 * providers serving one id disagree. Pibbi's statusline card cannot call this
 * yet (pi-starship renders the raw id and only reads its own alias table), so
 * `/pibbi model-names` shows what a rendered name would be — see the README.
 */

/** The model fields this module reads. `name` is the provider registry's own display name. */
export interface ModelRef {
	provider: string;
	id: string;
	name?: string;
}

/** `provider/id` → display name. The only configuration this module has. */
export type NameOverrides = Record<string, string>;

/** Acronyms the registry and ids write lowercase but every statusline shows uppercase. */
const ACRONYMS: Readonly<Record<string, string>> = {
	ai: "AI",
	api: "API",
	eu: "EU",
	glm: "GLM",
	gpt: "GPT",
	llm: "LLM",
	mcp: "MCP",
	uk: "UK",
	us: "US",
	vlm: "VLM",
};

/** Brands whose internal capitals title-casing would flatten: `mimo` → `MiMo`. */
const BRANDS: Readonly<Record<string, string>> = {
	bytedance: "ByteDance",
	deepseek: "DeepSeek",
	longcat: "LongCat",
	mimo: "MiMo",
	minimax: "MiniMax",
	qwen: "Qwen",
};

/** One token, cased: acronym, brand (alone or with its version), version, else Title Case. */
function prettyToken(token: string): string {
	const lower = token.toLowerCase();
	const acronym = ACRONYMS[lower];
	if (acronym) return acronym;
	const brandVersion = /^([a-z]+)(\d[\d.]*)$/.exec(lower);
	const brand = brandVersion ? BRANDS[brandVersion[1]] : undefined;
	if (brandVersion && brand) return `${brand}${brandVersion[2]}`;
	const plainBrand = BRANDS[lower];
	if (plainBrand) return plainBrand;
	if (/^v\d/i.test(token)) return `V${token.slice(1)}`; // v4.1 → V4.1
	if (/^\d/.test(token)) return token; // 5.5, 4 — a version keeps its digits
	return token[0].toUpperCase() + token.slice(1).toLowerCase();
}

/** Join consecutive bare numbers into one dotted version: `["5", "5"]` → `["5.5"]`. */
function mergeVersions(tokens: string[]): string[] {
	const merged: string[] = [];
	for (const token of tokens) {
		const previous = merged[merged.length - 1];
		if (/^\d+$/.test(token) && previous !== undefined && /^\d+(\.\d+)*$/.test(previous)) {
			merged[merged.length - 1] = `${previous}.${token}`;
		} else {
			merged.push(token);
		}
	}
	return merged;
}

/**
 * Drop the tails that describe the *serving* of a model, not the model: a dated
 * build (`-20251001`), a context badge (`1M`, `200K`) and a bare build number
 * after a version (`V4.1 Flash 1017`).
 */
function dropTails(tokens: string[]): string[] {
	const undated = tokens.filter((token, index) => !(index > 0 && /^20\d{6}$/.test(token)));
	const last = undated[undated.length - 1];
	if (last === undefined || undated.length === 1) return undated;
	if (/^\d+[kKmM]$/.test(last)) return dropTails(undated.slice(0, -1));
	const hasVersion = undated.slice(0, -1).some((token) => /\d/.test(token));
	return hasVersion && /^\d{3,4}$/.test(last) ? undated.slice(0, -1) : undated;
}

/** The tokens of a name or id: parentheticals gone, one separator style, versions merged. */
function nameTokens(text: string): string[] {
	const withoutParentheticals = text.replace(/\([^)]*\)/g, " ");
	const words = withoutParentheticals
		.replace(/[-_/]+/g, " ")
		.split(/\s+/)
		.filter(Boolean);
	return mergeVersions(dropTails(words)).map(prettyToken);
}

/** A name for an id: `claude-opus-5-5` → `Claude Opus 5.5`, `hy4-flash` → `Hy4 Flash`. */
export function nameFromId(id: string): string {
	return nameTokens(id.split("/").pop() ?? id).join(" ");
}

/** A registry name, normalized: no parentheticals, one separator style, consistent casing. */
export function normalizeRegistryName(name: string): string {
	return nameTokens(name).join(" ");
}

/** Whether a registry name says nothing the id does not already say. */
function isBareId(name: string, id: string): boolean {
	const bare = id.split("/").pop() ?? id;
	return name.trim().toLowerCase() === bare.trim().toLowerCase();
}

/**
 * The display name for a model.
 *
 * Pure: same input, same output, no I/O and no network. `overrides` is the
 * settings map (`provider/id` → name) the caller passed in; pass nothing and
 * every name is derived.
 */
export function modelDisplayName(model: ModelRef, overrides: NameOverrides = {}): string {
	const override = overrides[`${model.provider}/${model.id}`]?.trim();
	if (override) return override;
	const registryName = model.name?.trim();
	if (registryName && !isBareId(registryName, model.id)) return normalizeRegistryName(registryName);
	return nameFromId(model.id);
}

/** Read the `pibbi.modelNames.overrides` map from settings, ignoring anything malformed. */
export function nameOverrides(settings: Record<string, unknown> | undefined): NameOverrides {
	const pibbi = settings?.pibbi;
	const modelNames = typeof pibbi === "object" && pibbi !== null ? (pibbi as Record<string, unknown>).modelNames : undefined;
	const overrides = typeof modelNames === "object" && modelNames !== null ? (modelNames as Record<string, unknown>).overrides : undefined;
	if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) return {};
	const map: NameOverrides = {};
	for (const [key, value] of Object.entries(overrides)) {
		if (typeof value === "string" && value.trim() !== "" && key.includes("/")) map[key] = value;
	}
	return map;
}
