/** The close reading's areas: whose turn it is, and the texts of one area as the models are given them. */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { CORE_RULES } from "../extensions/core-rules.ts";
import { agentDirPath } from "../extensions/settings-file.ts";
import { inventory, read, ROOT } from "./setup-inventory.ts";
import { AREAS, type Part } from "./setup-parts.ts";

export type Area = (typeof AREAS)[number];

const WEEK = 7 * 24 * 3_600_000;
/** Keeps the texts from crowding the report, friction and notes out of the model's context. */
const MAX_TEXTS = 50_000;
const MAX_TEXT = 6_000;

/** What a part cost this week: a cached token costs about a tenth of a new one. */
const cost = ({ tokens }: Part) => (tokens.new.current ?? 0) + (tokens.cached.current ?? 0) / 10;

/**
 * The area not read for a week, the longest ago first; else the one with the worst numbers: the most tokens spent on
 * parts not used this week, then the most spent at all.
 */
export function nextArea(readAt: Record<string, number>, now: number, parts: Part[]): Area {
	const last = (area: Area) => readAt[area] ?? 0;
	const stale = AREAS.filter((area) => now - last(area) >= WEEK).sort((a, b) => last(a) - last(b));
	if (stale.length) return stale[0];
	const sum = (area: Area, unused: boolean) =>
		parts.filter((p) => p.area === area && (!unused || p.uses?.current === 0)).reduce((total, p) => total + cost(p), 0);
	return [...AREAS].sort((a, b) => sum(b, true) - sum(a, true) || sum(b, false) - sum(a, false) || last(a) - last(b))[0];
}

function tracked(dir: string, pattern: string): string[] {
	const out = spawnSync("git", ["-C", dir, "ls-files", "-z", pattern], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }).stdout ?? "";
	return out.split("\0").filter(Boolean).map((file) => join(dir, file));
}

/** The files of an area in the covered checkouts, the global ones of the agent directory and, when it is covered, Pibbi's. */
function files(area: Area, dirs: string[], pibbi: boolean): string[] {
	const agentDir = agentDirPath(process.env.PI_CODING_AGENT_DIR);
	const each = (...names: string[]) => dirs.flatMap((dir) => names.map((name) => join(dir, name)));
	const ours = (pattern: string) => (pibbi ? tracked(ROOT, pattern) : []);
	const parts = () => inventory(dirs);
	const mine = (path: string) => pibbi || !path.startsWith(`${ROOT}/`);
	switch (area) {
		case "workflow":
			return [...ours("skills/pibbi/herr-nilsson/*.md"), ...ours("prompts/*.md"), ...each(".pibbi.json", ".config/wt.toml")];
		case "rules and system prompts":
			return [join(agentDir, "AGENTS.md"), ...each("AGENTS.md"), ...[...parts().agents.values()].filter(mine)];
		case "MD files":
			return [join(agentDir, "AGENTS.md"), ...dirs.flatMap((dir) => tracked(dir, "*.md")).filter((file) => !/(\/SKILL\.md|\/CHANGELOG\.md)$|\/(changelog\.d|node_modules|vendor|prompts|agents)\//.test(file))];
		case "skills":
			return [...parts().skills.values()].filter(mine);
		case "tools":
			return ours("extensions/*.ts").filter((file) => read(file).includes("registerTool("));
		case "settings":
			return [join(agentDir, "settings.json"), ...each(".pi/settings.json", ".pibbi.json")];
	}
}

/**
 * One block per text, the longest unchanged first so that what was just rewritten waits, up to the size of a prompt;
 * the rest are listed for the model to read itself.
 */
export function areaTexts(area: Area, dirs: string[], pibbi: boolean): string {
	const paths = [...new Set(files(area, dirs, pibbi))].filter((file) => existsSync(file));
	paths.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
	const short = (file: string) => (file.startsWith(`${ROOT}/`) ? `${basename(ROOT).split(".")[0]}/${file.slice(ROOT.length + 1)}` : file.replace(homedir(), "~"));
	const blocks = area === "rules and system prompts" && pibbi ? CORE_RULES.map((rule) => `### core rule ${rule.id}\n${rule.body}`) : [];
	let size = blocks.join("").length;
	const rest: string[] = [];
	for (const file of paths) {
		const block = `### ${short(file)}\n${read(file).slice(0, MAX_TEXT)}`;
		if (size + block.length > MAX_TEXTS) rest.push(short(file));
		else {
			blocks.push(block);
			size += block.length;
		}
	}
	if (rest.length) blocks.push(`### not shown, read what you need\n${rest.join("\n").slice(0, MAX_TEXT)}`);
	return blocks.join("\n\n");
}
