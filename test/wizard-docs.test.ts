/** The docs match wizard mode (#371): no text sends an agent to write a standalone wizard script. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const flat = (file: string) => read(file).replace(/\s+/g, " ");

/** Every shipped text an agent or a user reads. History (CHANGELOG, docs/specs, docs/wip) and THIRD-PARTY.md, which records the patch, are not claims. */
function prose(): string[] {
	const files = ["README.md", "AGENTS.md", "tingfinn/README.md"];
	for (const dir of ["skills", "prompts", "docs", "roles", "agents"])
		for (const file of fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })) {
			const rel = `${dir}/${file}`;
			if (/\.(md|ya?ml|sh)$/.test(rel) && !/^docs\/(specs|wip)\//.test(rel)) files.push(rel);
		}
	return files;
}

test("the wizard script template is deleted, and no text names it or a script wizard", () => {
	assert.ok(!fs.existsSync(path.join(ROOT, "skills/engineering/wizard/template.sh")), "the template is still shipped");
	// hitl-loop.template.sh is diagnosing-bugs' own loop, not a wizard
	const stale = /(?<!hitl-loop\.)template\.sh|wizard\.sh|wizard script|bash wizard|setup wizard script|interactive bash script|wizard pane|\.wizards\b|from wizard |pane split off (your|the) (own |work )?tab[^.]*wizard|wizard in a pane/i;
	const found = prose().flatMap((file) => (stale.exec(flat(file)) ? [`${file}: ${stale.exec(flat(file))![0]}`] : []));
	assert.deepEqual(found, []);
});

test("the wizard skill says when to start a wizard, the plan and step rules, and what only the prompts hold", () => {
	const body = flat("skills/engineering/wizard/SKILL.md");
	// when and how
	assert.match(body, /Call `wizard_start` with `goal`, `brief` and `caller`/);
	assert.match(body, /`done: wizard <slug>: <outcome>\. State: <dir>`/);
	assert.match(body, /`aborted: wizard <slug> at step <id>…`.*?`\/wizard resume <slug>`/);
	// a running session is in charge of it
	assert.match(body, /always belongs to a running session in charge of it/);
	assert.match(body, /Before you offer it.*check every assumption you can without the user/);
	assert.match(body, /`failed: wizard <slug> at step <id>…`.*mail `wizard-<slug>` what you changed/);
	assert.match(flat("skills/pibbi/herr-nilsson/SKILL.md"), /Put a wizard in `waiting` only when a running session is in charge of it/);
	assert.match(flat("prompts/implement-spec.md"), /You are in charge of it until it is done.*`failed: wizard <slug> at step <id>…`.*act on it unasked/);
	// plan rules
	assert.match(body, /`title`, `actor` \(`you` or `agent`\), `why`, `verify` and `risk`/);
	assert.match(body, /approves the whole plan before anything runs/);
	assert.match(body, /an `added` reason/);
	assert.match(body, /Do every step you can yourself/);
	assert.match(body, /preflight step of yours before it.*checks every input the change needs.*fast-forwards a clean worktree that is behind main/);
	assert.match(body, /YubiKey touch or PIN authorizes one named action.*`title` names the command and the target.*`risk` what changes and whether it can be undone/);
	assert.match(body, /could they do it without thinking\?/);
	// step rules
	assert.match(body, /`human` instruction asks for one action, in numbered lines of plain words.*`secret` prompt shows only the name, so run such an instruction first/);
	assert.match(body, /One small step at a time/);
	assert.match(body, /`done` only once its verify has passed/);
	assert.match(body, /`secret` and `to`/);
	// prompt rules the code does not enforce
	const rules = body.slice(body.indexOf("## Held by you alone"));
	assert.match(rules, /run the step's real verify/i);
	assert.match(rules, /cut off/);
	assert.match(rules, /After an abort/);
	assert.match(rules, /Never write `plan\.json`/);
	// secret limits
	assert.match(body, /`SOPS_AGE_KEY_FILE=\/dev\/null` and an empty directory as `XDG_CONFIG_HOME`.*never written in a `command`: store it with `env:<file>`/);
	assert.match(body, /one line, under 4095 bytes/);
	assert.match(body, /sink's output is discarded/);
});

test("the vendored skills patched for wizard mode are recorded, and a refresh does not bring the template back", () => {
	const notes = read("THIRD-PARTY.md");
	for (const file of ["skills/engineering/wizard/", "skills/engineering/ask-matt/SKILL.md", "skills/engineering/README.md"]) assert.ok(notes.includes(`\`${file}\``), `${file} is not in the patch notes`);
	assert.match(notes, /^git checkout -- skills\/engineering\/wizard skills\/engineering\/ask-matt\/SKILL\.md skills\/engineering\/README\.md$/m);
	assert.match(notes, /^rm -f skills\/engineering\/wizard\/template\.sh$/m);
});
