/** The docs match wizard mode (#371): no text sends an agent to write a standalone wizard script. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LIMITS } from "../extensions/wizard/plan.ts";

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
	const stale = /(?<!hitl-loop\.)template\.sh|wizard\.sh|wizard script|bash wizard|setup wizard script|interactive bash script|wizard pane|\.wizards\b|from wizard |pane split off (your|the) (own |work )?tab[^.]*wizard|wizard in a pane|wizard tab|wizard agent|tab wizard:|(aborted|failed): wizard/i;
	const found = prose().flatMap((file) => (stale.exec(flat(file)) ? [`${file}: ${stale.exec(flat(file))![0]}`] : []));
	assert.deepEqual(found, []);
});

test("the wizard skill says when to start a wizard, the plan and step rules, and what only the prompts hold", () => {
	const body = flat("skills/engineering/wizard/SKILL.md");
	// when and how
	assert.match(body, /Call `wizard_start` with `goal` and `brief`/);
	assert.match(body, /always belongs to a running session in charge of it: the one that owns the work, which runs it itself/);
	assert.match(body, /check every assumption you can without the user/);
	assert.match(body, /`wizard_start` with `resume: <slug>`/);
	assert.match(body, /never with `todo`/);
	// plan rules
	assert.match(body, /`title`, `actor` \(`you`, the user, or `agent`\) and `verify`/);
	// the card (#562)
	assert.match(body, /`intro`.*at most three sentences.*`clicks`.*one to four.*`url`.*http or https/);
	assert.doesNotMatch(body, /`why`, `verify`|`risk`/);
	assert.match(body, /`This changes production: <target>\.` or `This cannot be undone\.`.*exact command.*"Show the script"/);
	assert.match(body, /No card shows `verify` or `undo`/);
	assert.match(body, /`Go`.*`Later`.*A Go with a note, own words or a closed card runs and opens nothing.*`Later` stops the wizard/);
	assert.match(body, /`wizard_run` with only the step's id.*default browser.*Done \/ It is not there \/ Later/);
	assert.match(body, /Done is no proof.*`applies`/);
	assert.match(body, /One Go covers one pane.*`more`/);
	assert.match(body, /the changed one goes in a fix step, whose own `intro` names the difference.*needs only its verify, not another apply/);
	assert.match(body, /Op `set` starts the wizard: put no plan before the user/);
	// ask as little as possible (#522)
	assert.match(body, /Count the user's actions before you draft, and cut them.*one pane, early.*One yes covers one decision.*going live and deleting the old credential are separate.*Your own checks are not steps/);
	assert.match(body, /script there before you write one.*becomes a script in the repo, with tests/);
	assert.match(body, /an `added` reason/);
	assert.match(body, /Do every step you can yourself/);
	assert.match(body, /Before the change of a step with a sign-off, in that step:.*check every input the change needs.*fast-forward a clean worktree that is behind main/);
	assert.match(body, /YubiKey touch or PIN authorizes one named action: the step's `title` names the command and the target/);
	// a touch on a shown change is its yes (#621)
	assert.match(body, /A touch on a change you showed the user is their yes to applying it: touch and apply are one `interactive` run.*behind one card, and no later step, card or chat question asks for that yes again/);
	assert.match(body, /applies only what you showed.*If it differs, it applies nothing, writes the difference.*exits non-zero.*name the difference.*new sign-off/);
	assert.match(body, /another target or a later production change asks anew\. A touch that only unlocks or reads, before a change was shown, is no yes to a change/);
	assert.match(body, /Never ask for the same yes in the chat; a touch on a shown change is that yes/);
	assert.match(body, /touches that only unlock or read in one pane, early/);
	assert.match(body, /What needs no hands is a `command` of its own, before or after it, but the compare and apply a touch approves/);
	assert.match(body, /could they do it without thinking\?/);
	// step rules
	assert.match(body, /Ask for one action, in `clicks` of plain words.*A pane runs one small script you write on demand for that one thing, at most 20 lines.*`tell` is the pane's first one or two lines/);
	assert.match(body, /needs a \*\*sign-off\*\*: `signoff` \(`production` or `irreversible`\), with a `target`.*an `undo`.*asks the user right before each run of the step, on one card.*Never ask for the same yes in the chat/);
	assert.match(body, /a `verify` that exits non-zero marks nothing/);
	assert.match(body, /third failed fix of one step stops the wizard/);
	assert.doesNotMatch(body, /`risky`|approves the whole plan|op `approve`\)\. A step/);
	assert.match(body, /Never ask for a secret in the chat, and never read the pane one is pasted in/);
	assert.match(body, /One small step at a time/);
	assert.match(body, /`done` only once its verify has passed/);
	assert.match(body, /`secret` and `to`/);
	// prompt rules the code does not enforce
	const rules = body.slice(body.indexOf("### Held by you alone"));
	assert.match(rules, /run the step's real verify/i);
	assert.match(rules, /cut off/);
	assert.match(rules, /After the user stops the wizard, run nothing/);
	assert.match(rules, /Never write `plan\.json`/);
	// secret limits
	assert.match(body, /`SOPS_AGE_KEY_FILE=\/dev\/null` and an empty directory as `XDG_CONFIG_HOME`.*never written in a `command`: store it with `env:<file>`/);
	assert.match(body, /one line, under 4095 bytes/);
	assert.match(body, /sink's output is discarded/);
});

test("the vendored skills patched for wizard mode are recorded, and a refresh does not bring the template back", () => {
	const notes = read("THIRD-PARTY.md");
	for (const file of ["skills/engineering/wizard/", "skills/engineering/ask-matt/SKILL.md", "skills/engineering/README.md"]) assert.ok(notes.includes(`\`${file}\``), `${file} is not in the patch notes`);
	// the refresh restores what it lists in `patched`: expand the list as the shell does
	const array = /^patched=\([^\n]*\n[\s\S]*?^\)$/m.exec(notes)?.[0];
	assert.ok(array, "the refresh has no `patched` list");
	const patched = execFileSync("bash", ["-c", `${array}\nprintf '%s\\n' "\${patched[@]}"`], { cwd: ROOT, encoding: "utf8" }).split("\n");
	for (const file of ["skills/engineering/wizard", "skills/engineering/ask-matt/SKILL.md", "skills/engineering/README.md"]) assert.ok(patched.includes(file), `a refresh does not restore ${file}`);
	assert.match(notes, /tar -x -C skills[\s\S]*^git checkout -- "\$\{patched\[@\]\}"$/m);
	assert.match(notes, /^rm -f skills\/engineering\/wizard\/template\.sh$/m);
});

test("the wizard skill names the length limits the extension refuses at", () => {
	const skill = read("skills/engineering/wizard/SKILL.md");
	const { title, intro, click, added, reason, target, undo, verify, goal, tell, secret } = LIMITS;
	assert.ok(added === reason && target === undo);
	assert.ok(skill.includes(`\`title\` ${title} characters, \`intro\` ${intro} in at most three sentences, each of at most four \`clicks\` ${click}, \`added\` and \`reason\` ${added}, \`target\` and \`undo\` ${target}, \`verify\` ${verify}; the \`goal\` ${goal}, a pane's \`tell\` ${tell} and a \`secret\`'s name ${secret}.`));
});

test("the wizard skill keeps a hidden browser's page with a new secret out of the context", () => {
	const body = flat("skills/engineering/wizard/SKILL.md");
	assert.match(body, /API or a command first, then the wizard's hidden browser, then the user/);
	assert.match(body, /new secret never reaches your context: no snapshot, screenshot/);
});
