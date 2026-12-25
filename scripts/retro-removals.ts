/**
 * The retro's removals: which parts may be suggested for removal, in which step, what shows that one did harm, and the
 * setup report's numbers an accepted change is measured by, and whether a proposal words a removal without naming it. Code alone, no model; `retro-check.ts` calls it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { agentDirPath } from "../extensions/settings-file.ts";
import { protectedReason } from "./retro-protected.ts";
import { RETRO_SESSIONS } from "./retro-scope.ts";
import type { Part } from "./setup-parts.ts";
import type { Report } from "./setup-report.ts";

const DAY = 24 * 3_600_000;
export const REMOVAL_DAYS = 30;
const MIN_SESSIONS = 100;
/** Attempts to use a removed part that bring the card to undo it. */
export const HARM_ATTEMPTS = 3;
const MAX_LISTED = 10;
const REMOVABLE_KINDS = new Set(["tool", "extension", "skill", "prompt", "agent", "md"]);

export type Stage = "on-demand" | "delete";
export interface Removable {
	part: string;
	stage: Stage;
	/** The tools a use of the part shows as. */
	tools: string[];
	/** Over the last `REMOVAL_DAYS` days. */
	sessions: number;
	tokens: number;
}
/** An accepted removal, watched for harm. */
export interface Removal {
	part: string;
	stage: Stage;
	tools: string[];
	repo: string;
	issue: number;
	title: string;
	/** Not asked whether it shipped before this time. */
	next: number;
	shipped?: { url: string; at: number };
	/** The logs are read up to here. */
	scanned?: number;
	attempts: number[];
	failedReads: number;
	/** The card to undo it has been made. */
	undone?: boolean;
}

/** Why a part may not be removed, when it may not. */
export const removalBarred = (part: string): string | undefined => (REMOVABLE_KINDS.has(part.slice(0, part.indexOf(":"))) ? (protectedReason(part) ?? undefined) : "no part of a kind that is removed");

/** What a part's tokens cost: a cached one costs about a tenth of a new one. */
const cost = ({ tokens }: Part) => (tokens.new.current ?? 0) + (tokens.cached.current ?? 0) / 10;

/** Why the report's part is not offered for the first step, over the days since `since`. */
function unoffered(p: Part, since: number): string | undefined {
	if (!p.measured) return "its use is not measured";
	if (p.uses?.current !== 0 || (p.lastUsed && Date.parse(p.lastUsed) > since)) return `it was used in the last ${REMOVAL_DAYS} days`;
	if ((p.sessions.current ?? 0) < MIN_SESSIONS) return `fewer than ${MIN_SESSIONS} sessions had it in the last ${REMOVAL_DAYS} days`;
	if (!p.sessions.previous) return `there is no data on it from before the last ${REMOVAL_DAYS} days`;
}

/** Why `part`, which `removableParts` does not list, may not be removed. */
export function notRemovable(part: string, parts: Part[], removals: Removal[], kept: Record<string, number>, now: number): string {
	const barred = removalBarred(part);
	if (barred) return barred;
	if (part in kept) return "its removal was refused before";
	const removal = removals.find((r) => r.part === part);
	if (removal?.stage === "delete") return "its deletion is recorded already";
	if (removal) return `it is made to load on demand: deleting it takes ${REMOVAL_DAYS} more days, after its PR merged, without use`;
	const found = parts.find((p) => p.id === part);
	return (found ? unoffered(found, now - REMOVAL_DAYS * DAY) : undefined) ?? "the setup report does not offer it";
}

/**
 * What may be removed now, costliest first; `removableLines` lists the first of them. `parts` are the report's over `REMOVAL_DAYS` days: unused in them, had by
 * enough sessions, and had before them too, so there is that much data on the part. A part that was made to load on
 * demand may be deleted after as long again without use.
 */
export function removableParts(parts: Part[], removals: Removal[], kept: Record<string, number>, toolsOf: (part: string) => string[], now: number): Removable[] {
	const since = now - REMOVAL_DAYS * DAY;
	const found: Removable[] = [];
	for (const p of parts) {
		if (!REMOVABLE_KINDS.has(p.kind) || protectedReason(p.id) || p.id in kept || removals.some((r) => r.part === p.id)) continue;
		if (unoffered(p, since)) continue;
		found.push({ part: p.id, stage: "on-demand", tools: toolsOf(p.id), sessions: p.sessions.current!, tokens: Math.round(cost(p)) });
	}
	for (const r of removals) {
		if (r.stage !== "on-demand" || !r.shipped || r.shipped.at > since || r.attempts.length || r.failedReads || r.part in kept || protectedReason(r.part)) continue;
		const p = parts.find((part) => part.id === r.part);
		if (p?.lastUsed && Date.parse(p.lastUsed) > r.shipped.at) continue;
		found.push({ part: r.part, stage: "delete", tools: r.tools, sessions: p?.sessions.current ?? 0, tokens: p ? Math.round(cost(p)) : 0 });
	}
	return found.sort((a, b) => b.tokens - a.tokens || a.part.localeCompare(b.part));
}

const STEP: Record<Stage, string> = {
	"on-demand": "make it load on demand only, and delete nothing; deleting it is a later, separate suggestion, after 30 more days without use",
	delete: "delete it: it loads on demand only, and went 30 more days without use",
};

export const removableLines = (list: Removable[]) => list.slice(0, MAX_LISTED).map((c) => `- ${c.part}: ${STEP[c.stage]} (no use in ${REMOVAL_DAYS} days; had by ${c.sessions} sessions, about ${c.tokens} tokens)`).join("\n");

/** What a skill, prompt or agent type says it is for, in its file's frontmatter; other parts have no such text. */
export function ownPurpose(part: string, { skills, prompts, agents }: { skills: Map<string, string>; prompts: Map<string, string>; agents: Map<string, string> }): string {
	const [kind, name] = [part.slice(0, part.indexOf(":")), part.slice(part.indexOf(":") + 1)];
	const file = { skill: skills, prompt: prompts, agent: agents }[kind]?.get(name);
	const head = file ? /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))?.[1] : undefined;
	// the value on its line, or the indented lines of a block below it
	const found = head && /^description:[ \t]*(?:[>|][+-]?[ \t]*)?(.*(?:\n[ \t]+.*)*)/m.exec(head)?.[1];
	return found ? found.replace(/\s+/g, " ").trim().replace(/^(["'])([\s\S]*)\1$/, "$2") : "";
}

/** The card's part of a removal that code writes: what the part is for, the step, the cost and the signs of harm. */
export const removalSections = (c: Removable, purpose: string) => [
	`## What it is for\n\n${purpose}`,
	`## The step\n\n\`${c.part}\`: ${STEP[c.stage]}. This binds the work, whatever the fix says.`,
	`## What it costs\n\nIn the last ${REMOVAL_DAYS} days ${c.sessions} sessions had it and none used it: about ${c.tokens} tokens (a cached token counted as a tenth).`,
	`## Signals of harm\n\nAn attempt to use it (${HARM_ATTEMPTS} bring the card to undo this at once), a failed read of its files, or, seven days after shipping, a rise that is more than noise in gate findings, repeated errors or failed tool calls per 1000 tool calls, or in gate rounds per merged pull request (noise: at most twice the square root of what the week before predicts, plus one).`,
];

const REMOVES = "(?:remov(?:e|es|ing)|delet(?:e|es|ing)|disabl(?:e|es|ing)|unload(?:s|ing)?|uninstall(?:s|ing)?|drop(?:s|ping)?|retir(?:e|es|ing)|(?:switch|turn)(?:es|s|ing)? off)";
const PART_KIND = "(?:skill|tool|extension|prompt|agent type|agent|guard|plugin|command)";
/** What may follow the part's name for the sentence to be about the whole part, not something in it. */
const WHOLE = "(?=\\s*(?:$|[.,;:!?)](?!\\w)|(?:and|or|entirely|altogether|completely|because|since|as|which|by default|from (?:the )?(?:setup|package|sessions?|settings|defaults))\\b))";

/** The part one of these texts removes or switches off; a line removed inside a file and an undone removal are none. */
export function freeRemoval(texts: string[], parts: string[]): string | undefined {
	return parts.find((part) => {
		const name = `[\`"'/]*(?<![\\w-])${part.replace(/[.*+?^$()[\]{}|\\]/g, "\\$&")}(?![\\w-])[\`"']*`;
		const kind = `(?:\\s+${PART_KIND})?`;
		const said = new RegExp(
			[
				`\\b${REMOVES}\\s+(?:(?:the|a|an|this|unused|old|whole|entire)\\s+)*(?:${PART_KIND}\\s+)?${name}${kind}${WHOLE}`,
				`\\b(?:switch|turn)\\w*\\s+(?:the\\s+)?${name}${kind}\\s+off\\b`,
				`${name}${kind}\\s+(?:should be|must be|is to be|gets?|can be|could be)\\s+(?:removed|deleted|disabled|unloaded|uninstalled|switched off|turned off|dropped|retired)\\b`,
			].join("|"),
			"i",
		);
		return texts.some((text) => said.test(text));
	});
}

/** The report's number at `path`, lower being better: `part.<id>`, `tokens.<kind>`, `time.<category>.<sum|union>`, `checks.<name>.<field>`, `pullRequests.hoursToMerge`. */
export function metricValue(report: Report, path: string): number | null {
	if (path.startsWith("part.")) {
		const found = report.parts.find((p) => p.id === path.slice("part.".length));
		return found ? Math.round(cost(found)) : 0;
	}
	const check = /^checks\.(.+)\.(runs|hours|failures|repeats)$/.exec(path);
	const keys = check ? ["checks", check[1], check[2]] : /^(tokens\.(new|cached|estimated|reported)|time\.[^.]+\.(sum|union)|pullRequests\.hoursToMerge)$/.test(path) ? path.split(".") : [];
	let found: unknown = keys.length ? report : undefined;
	for (const key of keys) found = found && typeof found === "object" && Object.hasOwn(found, key) ? (found as Record<string, unknown>)[key] : undefined;
	const value = (found as { current?: unknown } | undefined)?.current;
	return typeof value === "number" ? value : null;
}

type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };

/** Attempts to use a part, and failed reads of its files, in every session's log after `from` up to `to`. */
export function signs(part: string, tools: string[], from: number, to: number): { attempts: number[]; failedReads: number } {
	const kind = part.slice(0, part.indexOf(":"));
	const name = part.slice(kind.length + 1);
	// an MD file's name starts with its repo's folder, which a worktree's path does not have
	const files = kind === "skill" ? [`${name}/SKILL.md`, `skills/${name}/`] : kind === "md" ? [name.includes("/") ? name.slice(name.indexOf("/") + 1) : name] : [];
	const typed = kind === "skill" || kind === "prompt" ? new RegExp(`^/(skill:)?${name.replace(/[^\w-]/g, "\\$&")}(\\s|$)`) : undefined;
	const words = [...tools, ...files, ...(typed || kind === "agent" ? [name] : [])];
	const attempts: number[] = [];
	let failedReads = 0;
	const root = join(agentDirPath(process.env.PI_CODING_AGENT_DIR), "sessions");
	for (const dir of words.length && existsSync(root) ? readdirSync(root) : []) {
		if (dir === RETRO_SESSIONS) continue;
		for (const log of readdirSync(join(root, dir))) {
			const file = join(root, dir, log);
			if (!log.endsWith(".jsonl") || statSync(file).mtimeMs <= from) continue;
			const reads = new Set<string>();
			for (const line of readFileSync(file, "utf8").split("\n")) {
				if (!words.some((w) => line.includes(w)) && !(reads.size && line.includes('"toolResult"'))) continue;
				let entry: { timestamp?: string; message?: { role?: string; content?: unknown; toolCallId?: string; isError?: boolean } };
				try {
					entry = JSON.parse(line);
				} catch {
					continue;
				}
				const at = Date.parse(entry.timestamp ?? "");
				const message = entry.message;
				if (!message || !(at > from && at <= to)) continue;
				const content = (Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]) as Array<Block & { text?: unknown }>;
				if (message.role === "toolResult") {
					if (message.isError && message.toolCallId && reads.has(message.toolCallId)) failedReads++;
				} else if (message.role === "user") {
					if (typed && content.some((c) => typeof c.text === "string" && typed.test(c.text))) attempts.push(at);
				} else if (message.role === "assistant") {
					for (const block of content) {
						if (block.type !== "toolCall" || !block.name) continue;
						const args = block.arguments ?? {};
						const read = ["read", "grep", "bash"].includes(block.name) && files.some((f) => String(args.path ?? args.command ?? "").includes(f));
						if (read && block.id) reads.add(block.id);
						if (read || tools.includes(block.name) || (kind === "agent" && block.name === "Agent" && args.subagent_type === name)) attempts.push(at);
					}
				}
			}
		}
	}
	return { attempts: attempts.sort((a, b) => a - b), failedReads };
}

/** A part's tools: its own for a tool, the ones its extension registers for an extension. */
export function toolsOfPart(extensions: Map<string, { tools: string[] }>): (part: string) => string[] {
	return (part) => (part.startsWith("tool:") ? [part.slice("tool:".length)] : part.startsWith("extension:") ? (extensions.get(basename(part.slice("extension:".length)))?.tools ?? []) : []);
}
