/**
 * Every skill a skill's Markdown (SKILL.md and the files beside it) names (as `name` or `/name` in backticks) must be
 * shipped by each role that ships the naming skill: a role that lacks the named
 * skill sends the agent to something it cannot load.
 */

import { readdirSync, readFileSync } from "node:fs";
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
	text: string;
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
			let text: string;
			try {
				const at = path.join(SKILLS, suite.name, dir.name);
				text = readFileSync(path.join(at, "SKILL.md"), "utf8");
				for (const part of readdirSync(at)) if (part.endsWith(".md") && part !== "SKILL.md") text += `\n${readFileSync(path.join(at, part), "utf8")}`;
			} catch {
				continue;
			}
			skills.push({ name: dir.name, suite: suite.name, text });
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
			const named = new Set([...skill.text.matchAll(/`\/?([a-z][a-z0-9-]*)`/g)].map((m) => m[1]!));
			for (const other of named) {
				if (other === skill.name || !names.has(other) || HANDOFFS.has(`${skill.name}>${other}`)) continue;
				const target = skills.find((s) => s.name === other)!;
				if (!skillAllowed(role, target)) problems.push(`${role.name}: ${skill.name} names ${other}, which the role does not ship`);
			}
		}
	}
	expect(problems).toEqual([]);
});
