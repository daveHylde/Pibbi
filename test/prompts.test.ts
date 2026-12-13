/**
 * Prompt templates and skill descriptions, read straight from the trees.
 *
 * Bare `/name` commands come from `extensions/skill-commands.ts`; a template in
 * `prompts/` exists only to add Pibbi's instructions on top of its skill. The
 * seam worth pinning is drift: a template whose description fell behind its
 * skill routes the model on stale wording, and a skill description the index
 * clips loses its trigger.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { clip, SKILL_DESC_MAX } from "../extensions/slim-lib/lib.ts";

const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The `key: value` lines of a Markdown file's frontmatter, unquoted. */
function frontmatter(file: string): Record<string, string> {
	const text = fs.readFileSync(file, "utf8");
	const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
	assert.ok(match, `${file} has no frontmatter`);
	const fields: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const colon = line.indexOf(":");
		if (colon === -1) continue;
		fields[line.slice(0, colon).trim()] = line
			.slice(colon + 1)
			.trim()
			.replace(/^"(.*)"$/, "$1");
	}
	return fields;
}

/** Every shipped skill: its directory name, its declared name and its description. */
function skills(): Array<{ name: string; description: string }> {
	const found: Array<{ name: string; description: string }> = [];
	for (const suite of fs.readdirSync(path.join(PACKAGE_ROOT, "skills"))) {
		const suiteDir = path.join(PACKAGE_ROOT, "skills", suite);
		if (!fs.statSync(suiteDir).isDirectory()) continue;
		for (const dir of fs.readdirSync(suiteDir)) {
			const file = path.join(suiteDir, dir, "SKILL.md");
			if (!fs.existsSync(file)) continue;
			const fields = frontmatter(file);
			assert.equal(fields.name, dir, `${file} declares "${fields.name}"`);
			found.push({ name: dir, description: fields.description });
		}
	}
	return found;
}

/** Every prompt template shipped in `prompts/`, by command name. */
function prompts(): Map<string, { description: string; body: string }> {
	const dir = path.join(PACKAGE_ROOT, "prompts");
	const found = new Map<string, { description: string; body: string }>();
	for (const file of fs.readdirSync(dir)) {
		if (!file.endsWith(".md")) continue;
		const fields = frontmatter(path.join(dir, file));
		found.set(path.basename(file, ".md"), {
			description: fields.description,
			body: fs.readFileSync(path.join(dir, file), "utf8"),
		});
	}
	return found;
}

test("every shipped skill description survives the skill-index clip whole", () => {
	const clipped = skills()
		.filter((skill) => clip(skill.description, SKILL_DESC_MAX) !== skill.description)
		.map((skill) => `${skill.name}: ${clip(skill.description, SKILL_DESC_MAX)}`);
	assert.deepEqual(clipped, [], "descriptions the index clips (trigger lost)");
});

/** The templates a chain template runs, in order: every `prompts/<name>.md` its body names. Empty for a skill wrapper. */
function chainSteps(body: string): string[] {
	return [...new Set([...body.matchAll(/`prompts\/([\w-]+)\.md`/g)].map((match) => match[1]))];
}

test("every prompt template routes to a shipped skill of the same name", () => {
	const byName = new Map(skills().map((skill) => [skill.name, skill]));
	for (const [name, prompt] of prompts()) {
		if (chainSteps(prompt.body).length > 0) continue;
		const skill = byName.get(name);
		assert.ok(skill, `prompts/${name}.md has no skill`);
		assert.equal(prompt.description, skill.description, `prompts/${name}.md description drifted`);
		assert.match(prompt.body, new RegExp("Use the `" + name + "` skill"));
		assert.match(prompt.body, /\$ARGUMENTS/, `prompts/${name}.md drops the arguments`);
	}
});

test("/to-tickets self-lints the breakdown and fixes it before publishing, without asking", () => {
	const body = prompts().get("to-tickets")?.body ?? "";
	const lint = /\*\*Self-lint before publishing\.\*\*([^\n]*(?:\n {2,}[^\n]*)*)/.exec(body);
	assert.ok(lint, "prompts/to-tickets.md has no self-lint step");
	const step = lint[1];
	for (const check of [
		/acceptance criteria/i,
		/acyclic/i,
		/real tickets?/i,
		/user stor(y|ies)[^\n]*covered|cover[^\n]*user stor(y|ies)/i,
		/context window/i,
		/self-sufficient[^\n]*one fresh subagent/i,
	]) {
		assert.match(step, check, `self-lint step misses ${check}`);
	}
	assert.match(step, /uncovered[^\n]*(add|fix)/i, "an uncovered story must add or fix a ticket");
	assert.match(step, /without asking/i, "self-lint fixes must not ask the user");
	assert.match(step, /only then publish/i, "self-lint must run before publishing");
});

test("/implement keeps ticket code in the main thread", () => {
	assert.match(prompts().get("implement")!.body, /This session writes the ticket's code itself; subagents only explore, research and verify/);
});

test("/implement-spec in subagents mode runs each ticket in a twin subagent it owns, never a herdr tab", () => {
	const body = prompts().get("implement-spec")!.body;
	assert.match(body, /one fresh `general-purpose` subagent run in the background, with no model or thinking override/);
	assert.match(body, /Never open herdr tabs, new sessions or other agent processes for tickets in this mode/);
	assert.match(body, /It writes no ticket code itself/);
	assert.match(body, /may run its own Explore, Researcher, Diagnoser and reviewer subagents/);
});

test("/implement-spec in herdr offers subagents or a new window with a spec owner and a tab per ticket", () => {
	const body = prompts().get("implement-spec")!.body;
	assert.match(body, /Outside herdr \(`HERDR_ENV` is not `1`\) it is always `subagents`/);
	assert.match(body, /ask once: _Subagents_ .* or _New window_/);
	assert.match(body, /herdr workspace create --cwd <repo root> --label "spec #<n> <slug>"/);
	assert.match(body, /herdr agent start spec<n>-owner --kind pi --pane <pane> -- "\/implement-spec <n> owner"/);
	assert.match(body, /herdr agent start spec<n>-t<t> --kind pi --pane <its root pane> -- "\/implement <t> — when finished, run: herdr agent prompt spec<n>-owner/);
	assert.match(body, /Blocked tickets get no tab until they are ready/);
	assert.match(body, /`owner` is only ever set by the \*\*New window\*\* launch/);
	assert.match(body, /already has a `spec #<n> …` workspace, focus it/);
	assert.match(body, /close its tab \(`herdr tab close`\)/);
});

test("auto-handoff asks the implement-spec mode inside herdr and launches a new window without handing off", () => {
	const skill = fs.readFileSync(new URL("../skills/productivity/auto-handoff/SKILL.md", import.meta.url), "utf8");
	assert.match(skill, /with a user present inside herdr \(`HERDR_ENV=1`\) and an `\/implement-spec` kickoff, first ask the mode question/);
	assert.match(skill, /_New window_ → follow its \*\*New window\*\* steps from this session and skip the handoff/);
});

test("spin-up-local and stop-local stay inside the skill-index clip and defer to a repo's own skill of the same name", () => {
	for (const name of ["spin-up-local", "stop-local"]) {
		const file = new URL(`../skills/engineering/${name}/SKILL.md`, import.meta.url);
		const fields = frontmatter(fileURLToPath(file));
		assert.ok(
			fields.description.length <= SKILL_DESC_MAX,
			`${name} description is ${fields.description.length} chars, over the ${SKILL_DESC_MAX} cap`,
		);
		const body = fs.readFileSync(file, "utf8");
		assert.match(body, new RegExp(`repo has its own \`${name}\` skill`), `${name} has no deferral rule`);
		assert.match(body, /follow that instead/, `${name} defers only half-way`);
	}
});

test("to-spec keeps the spec body out of the feed and still asks before publishing", () => {
	const body = prompts().get("to-spec")!.body;
	assert.match(body, /Never print the spec body/);
	assert.match(body, /title and link only/);
	assert.match(body, /_Publish_, _Edit again_ \(reopen\), or _Cancel_/);
});

test("to-tickets publishes a published spec's breakdown without approval, asks otherwise", () => {
	const body = prompts().get("to-tickets")!.body;
	assert.match(body, /When the input is a spec already on the tracker, skip the skill's "Quiz the user" step/);
	assert.match(body, /Any other source .* gets one ask-user question before publishing: _Publish_ or _Cancel_/);
	assert.match(body, /Never print ticket bodies/);
	assert.match(body, /one line each: title, link and what blocks it/);
});

test("every chain template runs shipped templates, has one arguments slot and copies none of their steps", () => {
	const shipped = prompts();
	for (const [name, prompt] of shipped) {
		const steps = chainSteps(prompt.body);
		if (steps.length === 0) continue;
		// Pi substitutes every $ARGUMENTS in the body, so a second mention would arrive as the user's text.
		assert.equal(prompt.body.split("$ARGUMENTS").length - 1, 1, `prompts/${name}.md needs exactly one $ARGUMENTS`);
		for (const step of steps) {
			const own = shipped.get(step)?.body;
			assert.ok(own, `prompts/${name}.md runs missing prompts/${step}.md`);
			for (const line of own.split("\n").filter((line) => line.startsWith("- **"))) {
				assert.ok(!prompt.body.includes(line), `prompts/${name}.md copies ${step}: ${line.slice(0, 40)}`);
			}
		}
	}
});

test("shippediduda carries the mode table, generic identity, conditional verify gate and bounded loop", () => {
	const skill = fs.readFileSync(new URL("../skills/engineering/shippediduda/SKILL.md", import.meta.url), "utf8");
	// The mode table with every mode and its step range.
	assert.match(skill, /\|\s+Mode\s+\|\s+Runs\s+\|\s+Ends\s+\|/);
	for (const [mode, range] of [
		["green", /steps 1–8/],
		["draft", /steps 1–7/],
		["auto", /steps 1–10/],
		["cleanup", /step 11/],
	] as const) {
		assert.match(skill, new RegExp("\\|\\s+`" + mode + "`\\s+\\|\\s+" + range.source + " "), `${mode} row`);
	}
	// Auto keeps the worktree for /retro; only the explicit cleanup mode removes it.
	assert.match(skill, /No mode but `cleanup` removes the worktree/);
	assert.match(skill, /## 11\. Clean up \(cleanup\)[\s\S]*repo's worktree tool[\s\S]*## 12\. Report/);
	assert.doesNotMatch(skill.split("## 11.")[0], /git worktree remove/);
	// Invocation authorizes the mechanical steps; deployment stays unauthorized.
	assert.match(skill, /Invoking `\/shippediduda` is the explicit shipping request/);
	assert.match(skill, /Deployment[\s\S]{0,80}stay unauthorized/);
	// The verify gate is conditional on the harness providing it, never assumed.
	assert.match(skill, /Where the harness provides a `verify_gate` tool \(Pibbi\), call it/);
	// A review bot outside the required checks gates on its review of the head SHA, in step 8 and the merge gate.
	assert.match(skill, /\*\*Review bot\.\*\*[\s\S]{0,200}its review of the PR head SHA/);
	// Any review bot reviews a PR once, stated in 8.1 only; every other place that gates on it points there.
	assert.match(skill, /done after its first review, whatever the bot does on later pushes: after a fix push, neither\s+wait for nor\s+request another review/);
	assert.equal(skill.split("manual workflow dispatch").length - 1, 1);
	assert.match(skill, /\*\*Done means:[^*]*the review bot \(8\.1\) is done/);
	assert.match(skill, /- \*\*Review bot\*\*: the review bot \(8\.1\) is done\./);
	assert.match(skill, /\| The review bot \(8\.1\) is not done +\| 8\.1 +\|/);
	assert.match(skill, /## 12\. Report[\s\S]*the fix commits the review bot \(8\.1\) did not review/);
	assert.doesNotMatch(skill, /any head|once-per-PR/);
	// Real findings are fixed without asking; wrong ones get an evidence reply, never a code change.
	assert.match(skill, /\*\*fix it\*\* when it is real/);
	assert.match(skill, /\*\*never change code for a wrong one\*\*/);
	assert.doesNotMatch(skill, /multi-select `ask_user_question` card/);
	assert.match(skill, /Without `verify_gate`/);
	// Feedback is handled in all four places and threads resolve through GraphQL only after fixes are pushed.
	assert.match(skill, /four places/);
	assert.match(skill, /Push the fixes before resolving anything/);
	// CI waits retry GitHub reachability and keep gh's stderr visible, so a network error is never read as a result.
	assert.match(skill, /for i in 1 2 3 4 5 6; do gh api zen >\/dev\/null && break; \[ \$i -lt 6 \] && sleep 30; done/);
	assert.match(skill, /--watch --fail-fast --interval 30 >\/dev\/null`: discard only stdout/);
	assert.doesNotMatch(skill, /gh pr checks[^`]*2>&1/);
	assert.match(skill, /\*\*network error\*\*[\s\S]{0,200}is no CI result: rerun the reachability loop/);
	const specBranch = fs.readFileSync(new URL("../skills/productivity/spec-branch/SKILL.md", import.meta.url), "utf8");
	assert.match(specBranch, /gh pr checks <spec-pr> --watch >\/dev\/null/);
	assert.match(specBranch, /`TLS handshake timeout` is GitHub unreachable, not a CI result/);
	// Loop bounds: 3rd failed round on one cause or 6th overall is a named blocker.
	assert.match(skill, /third failed round on one cause/);
	assert.match(skill, /sixth round overall/);
	assert.match(skill, /named blocker/);
	// One review round each: the local gate runs its reviewers once, the bot is never re-dispatched by hand.
	assert.match(skill, /\*\*Review is never a loop\*\*/);
	assert.match(skill, /Its reviewers run once\s+per branch, the one review round[\s\S]{0,120}later\s+calls rerun only the checks/);
	assert.doesNotMatch(skill, /once\s+per task/);
	assert.match(skill, /no manual workflow dispatch, which forces a re-review/);
});

test("shippediduda blocks a new PR whose files overlap an open or freshly merged PR", () => {
	const skill = fs.readFileSync(new URL("../skills/engineering/shippediduda/SKILL.md", import.meta.url), "utf8");
	const check = skill.slice(skill.indexOf("**Overlap check**"), skill.indexOf("`gh pr create`"));
	assert.ok(skill.indexOf("**Overlap check**") > 0 && check.length > 0, "the overlap check comes before gh pr create");
	assert.match(check, /git diff --name-only <default>\.\.\.HEAD/);
	assert.match(check, /gh pr list --state open [^`]*--json number,title,headRefName,files/);
	assert.match(check, /gh pr list --state merged [^`]*--search "merged:>=[^`]*--json number,title,files,mergeCommit`/);
	// A PR merged before the branch forked is work it builds on; the fork point ignores later merges of <default>.
	assert.match(check, /fork=\$\(git rev-list --first-parent HEAD --not origin\/<default> \| tail -1\)\^/);
	assert.match(check, /git merge-base --is-ancestor <mergeCommit\.oid> \$fork` fails/);
	assert.match(check, /this branch's\s+own PR/);
	assert.match(check, /`CHANGELOG\.md` and lockfiles/);
	assert.match(check, /Any file in common is a blocker: do not create the PR; report the overlapping PR numbers/);
});

test("shippediduda is generic: no Jobbi literals, no label or bot contract, no design machinery", () => {
	const skill = fs.readFileSync(new URL("../skills/engineering/shippediduda/SKILL.md", import.meta.url), "utf8");
	assert.doesNotMatch(skill, /Jobbi|Workadvisor|jobbi/i, "no Jobbi literals");
	assert.doesNotMatch(skill, /\/lib\/generated|apps\/ui|libs\//, "no Jobbi repo paths");
	assert.doesNotMatch(skill, /--label|`?pi-review`?|design-pr|screenshots?|preview/i, "no PR labels or design machinery");
	assert.doesNotMatch(skill, /github-actions|gh workflow|--body-marker|pi-pr-review/i, "no review-bot contract");
	// Repo identity derives from the origin remote, never from literals.
	assert.match(skill, /git remote get-url origin/);
	assert.match(skill, /git symbolic-ref refs\/remotes\/origin\/HEAD/);
});

test("shippediduda labels post-deploy rollout issues with the repo's own label", () => {
	const skill = fs.readFileSync(new URL("../skills/engineering/shippediduda/SKILL.md", import.meta.url), "utf8");
	assert.match(skill, /Post-deploy label/);
	assert.match(skill, /gh label list/);
	assert.match(skill, /--add-label/);
});

test("autoship is gone and unreferenced across the shipped skills and prompts", () => {
	assert.ok(!skills().some((skill) => skill.name === "autoship"), "skills/productivity/autoship still ships");
	assert.ok(skills().some((skill) => skill.name === "shippediduda"), "shippediduda does not ship");
	for (const [root, dir] of [
		["skills", path.join(PACKAGE_ROOT, "skills")],
		["prompts", path.join(PACKAGE_ROOT, "prompts")],
	] as const) {
		for (const file of fs.readdirSync(dir, { recursive: true })) {
			const full = path.join(dir, file as string);
			if (!fs.statSync(full).isFile()) continue;
			assert.doesNotMatch(
				fs.readFileSync(full, "utf8"),
				/\bautoship\b/,
				`${root}/${file} still references autoship`,
			);
		}
	}
});

test("/spec-n-ticket stops on Cancel and breaks down the published spec issue", () => {
	const body = prompts().get("spec-n-ticket")?.body ?? "";
	assert.deepEqual(chainSteps(body), ["to-spec", "to-tickets"]);
	assert.match(body, /_Cancel_[^\n]*stop[^\n]*(do not|never) run[^\n]*to-tickets/i);
	assert.match(body, /_Publish_[^\n]*published (spec )?issue[^\n]*source/i);
});

test("/retro runs Pibbi's context report from a path an installed Pibbi resolves; Matt's retro holds no Pibbi file", () => {
	const skillDir = path.join(PACKAGE_ROOT, "skills", "engineering", "retro");
	assert.deepEqual(fs.readdirSync(skillDir).sort(), ["SKILL.md", "agents"]);
	assert.doesNotMatch(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), /context-report/);
	const body = prompts().get("retro")?.body ?? "";
	const script = /<retro skill dir>\/(\S*context-report\.ts)/.exec(body);
	assert.ok(script, "retro.md names the script relative to the retro skill's directory");
	assert.ok(fs.existsSync(path.resolve(skillDir, script[1])), `${script[1]} resolves from the skill dir`);
	assert.match(body, /<session\.jsonl>[^\n]*--cwd <repo> --last 3/);
	assert.match(body, /\*\*Repeated reviewer findings\.\*\*/);
});
