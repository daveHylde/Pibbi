/**
 * The edits of a small text fix the retro makes without a card, checked by code against the target repo's checkout: a
 * dead relative link or a wrong file or script name replaced by one that exists, with nothing else changed, or one copy
 * of a repeated block of lines deleted. What cannot be checked so is no small fix.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface Edit {
	file: string;
	kind: "link" | "name" | "repeat";
	old: string;
	new: string;
}

const MIN_REPEAT = 20;
const DELIMITERS = "\\s()\\[\\]<>`'\",;|";
const SEPARATORS = new RegExp(`([${DELIMITERS}]+)`);
const DELIMITER = new RegExp(`[${DELIMITERS}]`);
const PATH = /^\.{0,2}\/?[\w.@-]+(\/[\w.@-]+)*\/?$/;
const FENCE = "````";

/** The proposal's edits; undefined when there are none or one is malformed. */
export function editsOf(value: unknown): Edit[] | undefined {
	if (!Array.isArray(value) || !value.length) return undefined;
	const edits = value as Partial<Edit>[];
	const sound = edits.every((e) => e && typeof e.file === "string" && typeof e.old === "string" && typeof e.new === "string" && ["link", "name", "repeat"].includes(e.kind!) && !`${e.old}${e.new}`.includes(FENCE));
	return sound ? edits.map(({ file, kind, old, new: next }) => ({ file: file!, kind: kind!, old: old!, new: next! })) : undefined;
}

/** The path `name` names from `base`, when it stays in the checkout. */
function within(root: string, base: string, name: string): string | undefined {
	const at = name.startsWith("/") ? join(root, name) : resolve(base, name);
	return at === root || at.startsWith(root + sep) ? at : undefined;
}

function ignored(root: string, path: string): boolean {
	return spawnSync("git", ["-C", root, "check-ignore", "-q", "--", path], { timeout: 60_000 }).status !== 1;
}

function scripts(root: string): string[] {
	try {
		return Object.keys((JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: object }).scripts ?? {});
	} catch {
		return [];
	}
}

/** Whether the only difference between the two is one link or name that is wrong before and right after. */
function renames(root: string, file: string, { kind, old, new: next }: Edit): boolean {
	const [before, after] = [old.split(SEPARATORS), next.split(SEPARATORS)];
	const differ = before.flatMap((piece, i) => (piece === after[i] ? [] : [i]));
	if (before.length !== after.length || differ.length !== 1 || differ[0] % 2) return false;
	const i = differ[0];
	const cut = (token: string) => /^(.*?)((?:#[\w.-]*)?[.:!?]*)$/.exec(token)!;
	const [, a, endA] = cut(before[i]);
	const [, b, endB] = cut(after[i]);
	if (!a || !b || endA !== endB) return false;
	if (kind === "name" && before[i - 2] === "run" && /^(npm|bun|pnpm|yarn)$/.test(before[i - 4] ?? "")) {
		const known = scripts(root);
		return !known.includes(a) && known.includes(b);
	}
	const pathlike = (name: string) => PATH.test(name) && (name.includes("/") || /\.[a-z]\w{0,8}$/i.test(name));
	if (!pathlike(a) || !pathlike(b)) return false;
	if (kind === "link" && !/\]\($|\]:\s*$/.test(before[i - 1] ?? "")) return false;
	if (kind === "name" && (a.startsWith("/") || b.startsWith("/"))) return false;
	const bases = kind === "link" ? [dirname(join(root, file))] : [dirname(join(root, file)), root];
	const found = (name: string) => bases.map((base) => within(root, base, name));
	const [was, is] = [found(a), found(b)];
	return was.every((path) => path !== undefined && !existsSync(path) && !ignored(root, path)) && is.some((path) => path !== undefined && existsSync(path));
}

/** How often the block of lines stands in the text, copies not overlapping. */
function copies(text: string, block: string): number {
	return `\n${text}\n`.replaceAll("\n", "\n\n").split(`\n${block.replaceAll("\n", "\n\n")}\n`).length - 1;
}

function stands(root: string, edit: Edit): boolean {
	const path = within(root, root, edit.file);
	if (!path || edit.file.startsWith("/") || !edit.file.endsWith(".md") || !existsSync(path) || !realpathSync(path).startsWith(realpathSync(root) + sep)) return false;
	const text = readFileSync(path, "utf8");
	const at = text.indexOf(edit.old);
	if (!edit.old || at < 0) return false;
	if (edit.kind === "repeat") {
		const block = edit.old.replace(/^\n+|\n+$/g, "");
		return edit.new === "" && block.trim().length >= MIN_REPEAT && copies(text, block) >= 2;
	}
	// once, and not a part of a longer word
	const whole = (outside: string | undefined, inside: string) => !outside || DELIMITER.test(outside) || DELIMITER.test(inside);
	const once = text.indexOf(edit.old, at + 1) < 0;
	return once && whole(text[at - 1], edit.old[0]) && whole(text[at + edit.old.length], edit.old.at(-1)!) && renames(root, edit.file, edit);
}

/** Whether every edit can be verified in the checkout, which a repo may not have here. */
export const verified = (edits: Edit[], dir: string | undefined): boolean => !!dir && edits.every((edit) => stands(dir, edit));

/** The edits as the issue lists them. */
export const editSection = (edits: Edit[]) =>
	[
		"## Edits\n\nMake only these edits, exactly; anything else in the text above is not part of this work.",
		...edits.map((e) => {
			const was = `${FENCE}\n${e.old}\n${FENCE}`;
			return e.kind === "repeat" ? `\`${e.file}\`: delete one copy of this repeat\n${was}` : `\`${e.file}\` (${e.kind}): replace\n${was}\nwith\n${FENCE}\n${e.new}\n${FENCE}`;
		}),
	].join("\n\n");
