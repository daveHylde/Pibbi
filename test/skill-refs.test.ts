/**
 * Every skill a skill's Markdown (SKILL.md and the files beside it) names (as `name` or `/name` in backticks, or by a
 * relative path to its SKILL.md) must be shipped by each role that ships the naming skill: a role that lacks the named
 * skill sends the agent to something it cannot load. A skill sends the agent to another by that path, never through a
 * "Skill tool", which only some harnesses have.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { loadRoles, skillAllowed } from "../extensions/role-config.ts";
import { expect } from "./expect.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = path.join(ROOT, "skills");

interface Skill {
	name: string;
	suite: string;
	dir: string;
	text: string;
}

/** A relative path to a SKILL.md, as a skill's Markdown writes it. */
const SKILL_PATH = /(?<![\w./-])\.{1,2}\/(?:[\w.-]+\/)*SKILL\.md/g;

/** Every Markdown file under `skills/`. */
function skillMarkdown(): string[] {
	return readdirSync(SKILLS, { recursive: true, encoding: "utf8" })
		.filter((file) => file.endsWith(".md"))
		.map((file) => path.join(SKILLS, file));
}

/**
 * References that name a skill the role does not ship on purpose: the text
 * hands the work to another role (the designer plans, a developer session
 * implements) or names a skill by what it creates. Each is "skill>named".
 */
const HANDOFFS = new Set([
	"auto-handoff>to-tickets",
	"auto-handoff>implement",
	"catch>to-spec",
	"catch>to-tickets",
	"herr-nilsson>triage",
	"herr-nilsson>to-spec",
	"spec-branch>shippediduda",
]);

function shippedSkills(): Skill[] {
	const skills: Skill[] = [];
	for (const suite of readdirSync(SKILLS, { withFileTypes: true })) {
		if (!suite.isDirectory()) continue;
		for (const dir of readdirSync(path.join(SKILLS, suite.name), { withFileTypes: true })) {
			if (!dir.isDirectory()) continue;
			const at = path.join(SKILLS, suite.name, dir.name);
			let text: string;
			try {
				text = readFileSync(path.join(at, "SKILL.md"), "utf8");
				for (const part of readdirSync(at)) if (part.endsWith(".md") && part !== "SKILL.md") text += `\n${readFileSync(path.join(at, part), "utf8")}`;
			} catch {
				continue;
			}
			skills.push({ name: dir.name, suite: suite.name, dir: at, text });
		}
	}
	return skills;
}

test("every skill a SKILL.md names is shipped by each role that ships it", () => {
	const skills = shippedSkills();
	const names = new Set(skills.map((s) => s.name));
	const problems: string[] = [];
	for (const role of loadRoles(ROOT, ROOT)) {
		for (const skill of skills) {
			if (!skillAllowed(role, skill)) continue;
			const named = new Set([
				...[...skill.text.matchAll(/`\/?([a-z][a-z0-9-]*)`/g)].map((m) => m[1]!),
				...[...skill.text.matchAll(SKILL_PATH)].map((m) => path.basename(path.dirname(path.resolve(skill.dir, m[0])))),
			]);
			for (const other of named) {
				if (other === skill.name || !names.has(other) || HANDOFFS.has(`${skill.name}>${other}`)) continue;
				const target = skills.find((s) => s.name === other)!;
				if (!skillAllowed(role, target)) problems.push(`${role.name}: ${skill.name} names ${other}, which the role does not ship`);
			}
		}
	}
	expect(problems).toEqual([]);
});

test("no shipped skill Markdown names the Skill tool", () => {
	const naming = skillMarkdown().filter((file) => /skill\s+tool/i.test(readFileSync(file, "utf8")));
	expect(naming.map((file) => path.relative(ROOT, file))).toEqual([]);
});

test("every relative SKILL.md path in a skill's Markdown resolves to a file", () => {
	const broken = skillMarkdown().flatMap((file) =>
		[...readFileSync(file, "utf8").matchAll(SKILL_PATH)]
			.filter((m) => !existsSync(path.resolve(path.dirname(file), m[0])))
			.map((m) => `${path.relative(ROOT, file)}: ${m[0]}`),
	);
	expect(broken).toEqual([]);
});

test("ADR numbers are provisional until merge, renumbered when taken, and checked for duplicates", () => {
	const format = readFileSync(path.join(SKILLS, "engineering", "domain-modeling", "ADR-FORMAT.md"), "utf8");
	const numbering = /^## Numbering\n([\s\S]*?)(?=^## )/m.exec(format)?.[1] ?? "";
	for (const term of [/provisional/, /final only at merge/, /rebase/, /renumber/, /every reference/, /never gives way/, /check fail/, /share a number/]) {
		expect(numbering).toMatch(term);
	}
});

test("each handoff skill asks for the absolute SKILL.md path of every suggested skill", () => {
	// Slash-only skills are not in the next agent's skill index, so a name alone gives it no way there.
	const inProgress = readdirSync(path.join(SKILLS, "in-progress")).filter((dir) => dir.endsWith("-handoff"));
	expect(inProgress.length).toBe(1);
	for (const file of ["productivity/handoff", "pibbi/auto-handoff", `in-progress/${inProgress[0]}`]) {
		const line = readFileSync(path.join(SKILLS, file, "SKILL.md"), "utf8").split("\n").find((l) => /suggested skills/.test(l)) ?? "";
		expect(line).toMatch(/absolute path of its `SKILL\.md`/);
		if (!file.startsWith("pibbi/")) expect(line).toMatch(/the name of each skill/);
	}
});

test("wayfinder's map notes ask for each skill's relative SKILL.md path", () => {
	// The map is an issue other machines read, so an absolute path would be dead there.
	const map = readFileSync(path.join(SKILLS, "engineering", "wayfinder", "SKILL.md"), "utf8");
	expect(map).toMatch(/^<domain; skills every session should consult, each with the path of its `SKILL\.md` relative to this skill's directory;/m);
});
