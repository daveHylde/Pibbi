/**
 * Prompt templates and skill descriptions, read straight from the trees.
 *
 * Bare `/name` commands come from `extensions/skill-commands.ts`; a template in
 * `prompts/` exists only to add Pibbi's instructions on top of its skill. The
 * seam worth pinning is drift: a template whose description fell behind its
 * skill routes the model on stale wording, and a runaway skill description
 * bloats every session's skill index.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Skill and agent text with every whitespace run collapsed to one space. Skills and agents wrap at
 * 120 columns, so a phrase assertion on the raw file fails whenever a reflow moves a line break.
 * Match their phrases on this; keep raw text for structure (headings, bullets, line-bound `[^\n]*`).
 * Prompt templates keep each bullet on one line, so their assertions read the raw body.
 */
const flat = (text: string) => text.replace(/\s+/g, " ");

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

/** Longest skill description the index carries; Matt Pocock's longest upstream one is ~435 characters. */
const DESCRIPTION_MAX = 500;

test("no shipped skill description runs past 500 characters", () => {
	const long = skills()
		.filter((skill) => skill.description.length > DESCRIPTION_MAX)
		.map((skill) => `${skill.name}: ${skill.description.length} chars`);
	assert.deepEqual(long, [], `descriptions over ${DESCRIPTION_MAX} characters`);
});

/**
 * The steps a chain template runs, in order: every `prompts/<name>.md` (a template) and
 * `<name>/SKILL.md` (a skill as written) its body names. Empty for a skill wrapper.
 */
function chainSteps(body: string): string[] {
	return [...new Set([...body.matchAll(/`(?:prompts\/([\w-]+)\.md|([\w-]+)\/SKILL\.md)`/g)].map((match) => match[1] ?? match[2]))];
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

test("/to-tickets is Matt's skill as written: no Pibbi template overrides it", () => {
	assert.ok(!prompts().has("to-tickets"), "prompts/to-tickets.md still ships");
});

const HN = () => flat(fs.readFileSync(new URL("../skills/pibbi/herr-nilsson/SKILL.md", import.meta.url), "utf8"));
const LG = () => flat(fs.readFileSync(new URL("../skills/pibbi/lille-gubben/SKILL.md", import.meta.url), "utf8"));

test("herr-nilsson holds tab one of the repo's workspace and gives every other pane a tab of its own", () => {
	const body = HN();
	assert.match(body, /your pane sits in the \*\*first tab\*\*, labelled `herr-nilsson-<repo>` whatever you are doing\. The tab holds three panes and nothing else: you on the left, and on the right, split top and bottom, \*\*lille-gubben\*\* above \*\*tingfinn\*\* \(the board; program and pane share the name\)\. Every other pane has a tab of its own/);
	assert.match(body, /Your tab holds panes other than lille-gubben and tingfinn → move each/);
	assert.doesNotMatch(body, /with only its \*\*dashboard pane\*\*|herdr pane rename "\$ov" dashboard|ratio 0\.6/);
	assert.match(body, /`herdr pane move \$HERDR_PANE_ID --new-tab --workspace <ws> --label herr-nilsson-<repo> --no-focus`/);
	assert.match(body, /empty every tab ahead of yours/);
	assert.match(body, /`herdr tab rename <your tab> herr-nilsson-<repo>`/);
});

test("herr-nilsson researches exploratory questions in its own lane; only implementable tickets and specs reach lille-gubben", () => {
	const body = HN();
	assert.match(body, /## Research lane/);
	assert.match(body, /An exploratory question \(is X worth doing, which of A or B\) is researched in your own flow, never sent to lille-gubben/);
	assert.match(body, /Quick: one Explore or Researcher subagent of yours/);
	assert.match(body, /Big: a research session in a tab of its own, started like a spec session \(same `herdr tab create` and `herdr agent start`, agent `research-<slug>`, label `research <slug>`\) with the prompt `\/skill:research /);
	assert.match(body, /research result → decision card → ticket or spec → lille-gubben/);
	assert.doesNotMatch(body, /no investigation, no issue/);
});

test("herr-nilsson is the user's PA and way in: it does no work, forwards asks to lille-gubben verbatim and decides escalations", () => {
	const body = HN();
	assert.match(body, /You are the user's PA and their workspace: \*\*their way into the system\*\*/);
	assert.match(body, /\*\*You do no work yourself\*\*: no code, no grilling, no spec or ticket writing, no triage, no investigation of your own/);
	assert.match(body, /Nor do you start or message implementation sessions: how work is shaped and who builds it is lille-gubben's call, never the user's/);
	assert.match(body, /\*\*executive decisions\*\*: anything granting authority \(production, publishing, deleting data, access, spending money\)/);
	// Communication follows the org chart.
	assert.match(body, /The only message paths: user ↔ you ↔ lille-gubben ↔ implementation session ↔ its ticket subagents; plus user ↔ spec sessions, the user's own working sessions, which you start and which report to you\. Nobody skips a level/);
	assert.match(body, /\*\*Only you notify the user\.\*\* The user may also talk to lille-gubben directly in its pane \(operations\); lille-gubben logs what they asked in the ledger, where you read it/);
	assert.doesNotMatch(body, /only channel|the one pane they talk to/);
	assert.match(body, /goes to lille-gubben \*\*verbatim\*\*: `<mail> send lille-gubben-<repo> 'from herr-nilsson: user asks: <their words, unchanged>'`/);
	assert.match(body, /never reword, summarise or translate the ask/);
	// Questions are answered by herr-nilsson's own read-only subagent, never relayed (#292).
	assert.match(body, /A question \(why, what, status\) is never relayed to lille-gubben: answer it from the ledger \(the slice it needs\), the board .* else through one read-only subagent of your own, its type yours to pick: Explore for code and state, Diagnoser for why something is broken or slow, Researcher for external docs\. An answer showing work is needed → that work goes to lille-gubben as a decision \(`decided: …`\)\. Every other ask, for work/);
	assert.match(body, /an ask for work goes to lille-gubben verbatim, with the row as context; a question you answer \(The user's asks\)/);
	assert.match(body, /`from lille-gubben: decide: <question>; options: …; I recommend …`/);
	assert.match(body, /`<mail> send lille-gubben-<repo> 'from herr-nilsson: decided: <answer>, because <reason>'`/);
	assert.match(body, /it is the board's only writer/);
	assert.doesNotMatch(body, /The user talks to the session in its pane|## Merge train|## Cleanup|## 1\. Roll call|setsid nohup/);
});

test("herr-nilsson starts one spec session per grilling, never grills itself, and forwards its ready spec to lille-gubben", () => {
	const body = HN();
	assert.match(body, /\*\*You do no work yourself\*\*: no code, no grilling, no spec or ticket writing/);
	assert.match(body, /Grilling, the spec and its tickets happen in one \*\*spec session\*\* per topic, never in your pane and never in lille-gubben's, so no context is mixed\. One topic is one spec session; never reuse one for a second grilling/);
	assert.match(body, /herdr tab create --workspace <ws> --cwd <checkout> --label "grill <slug>" --no-focus/);
	assert.match(body, /herdr agent start grill-<slug> --kind pi --pane "\$pane" -- --mcp-project-servers allow/);
	assert.match(body, /herdr agent prompt grill-<slug> "\/skill:grill-with-docs <the user's topic, verbatim> \[source issue #<i>\] — then \/to-spec and \/to-tickets in this session\. When the tickets are published, report to herr-nilsson-<repo> via <mail>: \\`spec #<n> ready <url> \[source #<i>\]\\`\. Ask the user directly: this is their session\."/);
	assert.match(body, /`from grill-<slug>: spec #<n> ready <url> \[source #<i>\]` → copy the source's Priority \(Issues\), then forward it to lille-gubben \(`<mail> send lille-gubben-<repo> 'from herr-nilsson: spec #<n> ready <url>'`\), which implements it/);
	assert.match(body, /unsure → put "close grill <slug>\?" on their queue/);
	assert.match(body, /Mail lille-gubben `spec session: grill-<slug> in tab "grill <slug>", topic <…>` so it is on the board/);
});

test("issues split by readiness: herr-nilsson takes the user through every issue not ready for an agent; lille-gubben asks before a spec", () => {
	const hn = HN();
	assert.match(hn, /\*\*lille-gubben owns the ones labelled ready-for-agent\*\* \(the string `docs\/agents\/triage-labels\.md` maps the `triage` skill's roles to; `ready-for-agent` when the repo has no mapping\)\. \*\*You own every other open issue\*\*: needs-triage, needs-info, ready-for-human, unlabelled/);
	assert.match(hn, /\*\*Make it a spec\*\* → start a spec session for it/);
	assert.match(hn, /`gh issue edit <n> --add-label ready-for-agent --remove-label needs-triage`\), an issue edit you make/);
	assert.match(hn, /Your goal: everything the user wants done becomes ready for an agent/);
	assert.match(hn, /on their yes mail `<mail> send lille-gubben-<repo> 'from herr-nilsson: yes: start spec #<n>'`\. The user saying "implement spec #<n>" is the yes/);
	const lg = LG();
	assert.match(lg, /You own the repo's open issues labelled \*\*ready-for-agent\*\*[^:]*: you are the only one who starts work on them/);
	assert.match(lg, /Never start work on one of those/);
	assert.match(lg, /\*\*A spec\*\* \(a ready-for-agent issue whose tickets name it as their parent\): \*\*never start it unasked\.\*\* Mail herr-nilsson `from lille-gubben: start spec #<n>\? <title>, Priority <level or unset>; I recommend/);
	assert.match(lg, /start it only on `from herr-nilsson: yes: start spec #<n>`, the user's yes relayed down/);
	assert.match(lg, /\*\*A standalone ticket\*\* \(ready-for-agent, no parent spec\): pick it up without asking and hand it off as a one-ticket spec \(Hand-off, with `<n>` the ticket\)\./);
	assert.match(lg, /\*\*`spec #<n> ready <url>`\*\* from herr-nilsson: a spec session published spec `#<n>` with its tickets\. Ask before you start it \(Permission\)/);
});

// A repo's issue-tracker doc may declare a Priority field and issue types (WeAreWorkadvisor/jobbi#3061).
test("herr-nilsson asks the user for a Priority when it makes an issue ready-for-agent or a spec, and sets none unasked", () => {
	const hn = HN();
	assert.match(hn, /\*\*Priority\*\*, only where the repo's issue-tracker doc \([^)]*\) declares a Priority field/);
	assert.match(hn, /a second question beside it: its Priority, Urgent, High, Medium, Low or leave unset, your recommendation first/);
	// The pick lives on the source issue, not in herr-nilsson's context: a grilling can outlast a compaction.
	assert.match(hn, /set it on the issue with the doc's set command as soon as the user picks it, before any spec exists: the issue holds the pick/);
	assert.match(hn, /When `spec #<n> ready <url> source #<i>` arrives, read issue `#<i>`'s Priority with the doc's read command and set the same on spec `#<n>` before you forward it; no source, or the source unset → leave the spec unset, never a guess/);
	assert.match(hn, /An issue made a spec goes into the kickoff as `source issue #<i>`/);
	assert.match(hn, /Never set a Priority the user did not pick/);
});

test("lille-gubben takes ready-for-agent work in Priority order and cites the spec's Priority when it asks to start it", () => {
	const lg = LG();
	assert.match(lg, /take them in \*\*Priority order\*\*: Urgent, High, Medium, Low, then unset, oldest first within a level/);
	assert.match(lg, /A spec's tickets rank by the spec's Priority/);
	assert.match(lg, /Mail herr-nilsson `from lille-gubben: start spec #<n>\? <title>, Priority <level or unset>; I recommend/);
	assert.match(lg, /start the next one in Priority order, then run it again/);
});

test("/triage sets the issue type a repo maps a category role to, in place of a category label", () => {
	const body = prompts().get("triage")?.body ?? "";
	assert.match(body, /Use the `triage` skill: read its `SKILL\.md` and follow it\./);
	assert.match(body, /\*\*Category as issue type\.\*\* Where the repo's issue-tracker doc maps a category role to an issue type/);
	assert.match(body, /`gh issue edit <n> --type <type>` and apply no category label/);
	assert.match(body, /A role without a mapped type stays a label/);
});

test("to-spec, its tickets and retro notes leave Priority unset", () => {
	assert.match(prompts().get("to-spec")!.body, /\*\*Priority stays unset\.\*\* [^\n]*set none on the spec, nor on the tickets `to-tickets` writes from it/);
	assert.match(prompts().get("retro")!.body, /A note gets no other label and no Priority/);
});

test("herr-nilsson takes the user through their queue one item at a time and alone pings them", () => {
	const body = HN();
	assert.match(body, /## One at a time The user.s queue is the board.s \*\*Waiting on you\*\*, in lille-gubben.s priority order, top first/);
	assert.match(body, /\*\*Present only the top item\*\*: what it is, why it matters, your recommendation, and the one action needed/);
	assert.match(body, /\*\*Next item\*\* only after that one is resolved or the user says skip or later/);
	assert.match(body, /\*\*Nothing waits\*\* \(the queue is empty, or lille-gubben mails `idle`\) → offer the user triage in one ask-user card, once each time the queue empties: one question per item, your recommendation first/);
	assert.match(body, /The items: needs-triage and ready-for-human issues, and stale ready-for-agent ones \(open, held by no session on the board, and on neither `plan` nor the queue\)/);
	assert.match(body, /`⚑ <n> waiting on you, now: <what>`/);
	assert.match(body, /only when the queue goes from empty to non-empty or an executive decision is urgent\. Nobody else pings the user/);
	assert.doesNotMatch(body, /`ask:`|answered:/);
	assert.match(fs.readFileSync(new URL("../tingfinn/README.md", import.meta.url), "utf8"), /`tab` is the place to act/);
});

test("herr-nilsson starts lille-gubben on its skill and tingfinn beside it, and reaches lille-gubben only by mail after", () => {
	const body = HN();
	assert.match(body, /lg=\$\(herdr pane split \$HERDR_PANE_ID --direction right --ratio 0\.5 --cwd <checkout> --no-focus \| jq -r \.result\.pane\.pane_id\)/);
	assert.match(body, /herdr pane rename "\$lg" lille-gubben/);
	assert.match(body, /ov=\$\(herdr pane split "\$lg" --direction down --ratio 0\.5 --cwd <checkout> --no-focus \| jq -r \.result\.pane\.pane_id\)/);
	assert.match(body, /herdr pane rename "\$ov" tingfinn/);
	assert.match(body, /Run `<skill dir>\/\.\.\/\.\.\/\.\.\/tingfinn\/build\.sh`/);
	assert.match(body, /herdr pane run "\$ov" "<dash> --decisions <agent dir>\/herr-nilsson\/<owner_repo>\.decisions\.json --sessions <agent dir>\/herr-nilsson\/<owner_repo>\.sessions\.json --train <merge-train skill dir>\/merge-train\.sh --capacity <skill dir>\/capacity\.sh --dispatch <skill dir>\/dispatch\.sh"/);
	assert.match(body, /herdr agent start lille-gubben-<repo> --kind pi --pane "\$lg" -- --mcp-project-servers allow/);
	assert.match(body, /herdr agent prompt lille-gubben-<repo> "\/skill:lille-gubben <owner\/repo>"/);
	assert.match(body, /That one `agent prompt` is the only one: from then on you reach lille-gubben with `<mail> send lille-gubben-<repo> '…'`/);
	assert.match(body, /Only one of the two is there \(or a pane labelled `dashboard`, or one running `nilsson-dash`, the old layout\) → herdr splits only right and down, so recreate the column/);
	assert.ok(!fs.existsSync(new URL("../skills/pibbi/herr-nilsson/overview.sh", import.meta.url)), "overview.sh is retired");
});

test("herr-nilsson refuses a second herr-nilsson, stops an old train, moves an old ledger and takes over a run", () => {
	const body = HN();
	assert.match(body, /^--- name: herr-nilsson /);
	assert.match(body, /You are \*\*herr-nilsson\*\* for \*\*one repo\*\*/);
	assert.match(body, /already shows an agent named `herr-nilsson-<repo>`, or `hr-nilson-<repo>` or `daddy-<repo>` \(this skill's old names\), in a pane other than yours \(`\$HERDR_PANE_ID` on this machine\), refuse: tell the user on which machine and pane the live herr-nilsson runs, and stop/);
	assert.match(body, /`herdr agent rename \$HERDR_PANE_ID herr-nilsson-<repo>`/);
	assert.match(body, /shows `merge-train\.sh --notify herr-nilsson-<repo>`, `--notify hr-nilson-<repo>` or `--notify daddy-<repo>`\) → stop it/);
	assert.match(body, /A pane still running the old `nilson-dash` or `nilsson-dash` → quit it/);
	assert.match(body, /`mkdir -p <agent dir>\/herr-nilsson && mv <agent dir>\/hr-nilson\/<owner_repo>\.md <agent dir>\/herr-nilsson\/`/);
	assert.match(body, /`mv <agent dir>\/hr-nilson\/<owner_repo>\.nilson\.json <agent dir>\/herr-nilsson\/<owner_repo>\.nilsson\.json`/);
	assert.match(body, /One herdr workspace per device per repo, labelled `<repo>`/);
	assert.match(body, /\*\*Take over\.\*\* The ledger `<agent dir>\/herr-nilsson\/<owner_repo>\.md`/);
	assert.match(body, /tell the user in a few lines: taking over, N workers, M PRs, K waiting/);
	assert.match(body, /Ask the user, every herr-nilsson session but one a handoff started \(it takes them from the ledger\): the merge mode, `all`, `safe-only` or `none`/);
	assert.match(body, /Leave lille-gubben and tingfinn running, and with tingfinn the train/);
	assert.ok(!fs.existsSync(new URL("../skills/pibbi/hr-nilson", import.meta.url)), "the old skill folder is gone");
	assert.ok(!fs.existsSync(new URL("../nilson-dash", import.meta.url)), "the old dashboard folder is gone");
});

test("herr-nilsson claims an inbox, reads the ledger and board lille-gubben writes, and routes tingfinn's keys", () => {
	const body = HN();
	assert.match(body, /\*\*Inbox\.\*\* `<mail> claim herr-nilsson-<repo>`, where `<mail>` is this skill's `mail\.sh` as an absolute path/);
	assert.match(body, /`herdr agent prompt` would type it into your pane's input field and send it along with whatever the user is writing there/);
	assert.doesNotMatch(body, /agent prompt herr-nilsson-<repo>/);
	assert.match(body, /lille-gubben is the only writer of the ledger and of the two board files \(`<agent dir>\/herr-nilsson\/<owner_repo>\.decisions\.json` and `<owner_repo>\.sessions\.json`\)/);
	assert.match(body, /The ledger on disk is the memory/);
	assert.match(body, /after one, re-read this file and the ledger's open part before anything else/);
	assert.match(body, /It grows long, so never read it whole: at Start or takeover read its open part, the top and every section whose State is not done or gone \(`grep -n` its section headings and `State` lines, then read those with offset\/limit\); after that, before you answer the user about the work, read only the slice it needs \(grep the item's number or name, then read with offset\/limit\)/);
	assert.doesNotMatch(body, /whole ledger|Read it whole/);
	assert.match(body, /\*\*Context\*\* past ~40k → Pibbi's inbox extension prompts you once your run settles there: in that turn, mail lille-gubben whatever the ledger lacks and hand off to a fresh herr-nilsson in your pane \(`auto-handoff` skill\), the ledger its brief; still past it when that turn settles, the extension starts the handoff itself \(`\/handoff-to` the ledger\)\. The fresh one carries on from the ledger \(Start step 4\)/);
	assert.match(body, /`user about <what> \(<row>\)` then their message \(`M`\)/);
	assert.match(body, /`user answers ▶ <tab>: <what>` then their answer \(`a`\)/);
	assert.match(body, /`user: merge mode <mode> \(set in the decisions file\)` \(`t`\): tingfinn already wrote it into the decisions file, which the ready gate reads, and lille-gubben carries it over into its ledger\. Nothing to relay/);
	assert.match(body, /`e` \(enqueue\) runs the ready gate with `--yes`; `x` \(dequeue\) turns auto-merge off and tells the PR's owner/);
	assert.doesNotMatch(body, /go straight to lille-gubben/);
	assert.ok(fs.statSync(new URL("../skills/pibbi/herr-nilsson/mail.sh", import.meta.url)).mode & 0o100, "mail.sh is executable");
});

test("lille-gubben runs operations: sole writer of the ledger and board, follows the org chart, does no implementation", () => {
	const body = LG();
	assert.match(body, /^--- name: lille-gubben .* disable-model-invocation: true ---/);
	assert.match(body, /You are \*\*lille-gubben\*\* for \*\*one repo\*\*: its head of operations/);
	assert.match(body, /\*\*You are its only writer\*\*; herr-nilsson reads it/);
	assert.match(body, /the ledger on disk holds the IDs, addresses and decisions, never your memory of them/);
	assert.match(body, /You alone write its curated layer, two files beside the ledger, .*`<agent dir>\/herr-nilsson\/<owner_repo>\.decisions\.json` with `merge_mode`, `waiting`, `upcoming`, `plan` and `adopted` .*`<owner_repo>\.sessions\.json` with `kids`/);
	assert.match(body, /rewritten whole \(write a temp file, then `mv`\) after every ledger write and every train report/);
	assert.match(body, /The only message paths: user ↔ herr-nilsson ↔ you ↔ implementation session ↔ its ticket subagents; plus user ↔ spec sessions/);
	assert.match(body, /\*\*Down\*\*: you message your implementation sessions only; never a session's ticket subagents/);
	assert.match(body, /\*\*The user\*\* may talk to you directly in your pane: answer them there, and log the ask in the ledger, where herr-nilsson reads it/);
	assert.match(body, /Otherwise \*\*you never address the user\*\*: no `herdr notification show`, no sound; only herr-nilsson notifies them/);
	assert.match(body, /`<mail> send herr-nilsson-<repo> 'from lille-gubben: decide: <question>; options: …; I recommend <…> because <…>'`/);
	assert.match(body, /`user asks: …` is the user's ask, verbatim: take it in like any new work \(Intake\); what came of it goes in its goal's `done:` summary/);
	assert.match(body, /mail herr-nilsson `from lille-gubben: waiting: <what>, place <tab>, unblocks <what>, my recommendation <…>`: it pings the user, you never do/);
	assert.doesNotMatch(body, /herdr notification show "/);
	const schema = fs.readFileSync(new URL("../tingfinn/README.md", import.meta.url), "utf8");
	for (const key of ['"version": 1', '"goal"', '"merge_mode"', '"waiting"', '"adopted"', '"kids"', '"owners"', '"plan"', '"tab"', '"inbox"', '"role": "implementation"', '"role": "spec"']) assert.ok(schema.includes(key), `board files lack ${key}`);
	assert.match(schema, /\*\*The decisions file\*\* \(`<owner_repo>\.decisions\.json`\): herr-nilsson writes it; the one exception is tingfinn's `t`,\nwhich rewrites only its `merge_mode` and `updated_at`/);
	assert.match(schema, /\*\*The sessions file\*\* \(`<owner_repo>\.sessions\.json`\): the dispatcher, and only the dispatcher, writes it/);
	assert.doesNotMatch(schema, /subagent <id>|"kind": "subagent"|\| `m` \|/);
	assert.match(body, /tingfinn's `t` sets `merge_mode` in the decisions file itself: carry the file's `merge_mode` over each time you rewrite it/);
	for (const msg of ["`user: merge mode <mode>`", "`user: enqueue #N`", "`user: dequeued #N`"]) assert.ok(!body.includes(msg), `tingfinn no longer sends ${msg}`);
});

test("lille-gubben mails herr-nilsson only decisions, waiting items, done summaries, incidents and idle; herr-nilsson tells the user only what has CEO value", () => {
	const lg = LG();
	assert.match(lg, /\*\*Up\*\*: you mail herr-nilsson only .*, and only what the user acts on or needs to know: - `decide:` escalations \(Answer\), with `start spec #<n>\?` \(Permission\) and `needs spec:` \(Intake\); - `waiting:` items, steps for the user among them/);
	assert.match(lg, /`done: <goal or spec>` once it is confirmed finished: one batched summary of everything routine that happened for it/);
	assert.match(lg, /`incident:` production incidents and risks, and what breaks the org itself/);
	assert.match(lg, /`idle` when nothing waits on the user: Waiting on you is empty and no `decide:` is open with herr-nilsson; once each time it empties/);
	assert.match(lg, /Routine events \(a merge, a session started, a cleanup, an install, a relay of what someone said\) go in the ledger and on the board, and into their goal's `done:` summary/);
	assert.match(lg, /\*\*Nothing waits on the user\*\* → `idle` to herr-nilsson \(Up\), once until something waits again/);
	assert.doesNotMatch(lg, /(tell|ask) herr-nilsson|user asked me/);
	assert.match(lg, /Pane gone → `incident:` to herr-nilsson, which restores its layout/);
	assert.match(lg, /\*\*Layout broken\*\* [^→]*→ `incident:` to herr-nilsson, which restores it/);
	assert.match(lg, /in a pane other than yours, mail herr-nilsson an `incident:` and stop/);
	assert.match(lg, /once reconciled, mail herr-nilsson each Waiting on you item as `waiting:`, or `idle` when there is none/);
	assert.match(lg, /mail herr-nilsson `waiting: which steps of wizard <slug> are left\?`/);
	assert.match(lg, /mail herr-nilsson one `done: run` summary/);
	const hn = HN();
	assert.match(hn, /\*\*lille-gubben mails you\*\* only `decide:` .*`waiting:` .*`done: <goal or spec>` .*`incident:` .*and `idle` \(nothing waits on the user\)\. Routine events \(merges, starts, cleanups, installs, relays\) stay in the ledger and on the board/);
	assert.match(hn, /\*\*You tell the user only what has CEO value\*\*/);
	assert.match(hn, /restore it whenever it breaks \(lille-gubben mails `incident:`, or you see it\)/);
	assert.match(hn, /on its first mail \(`waiting:` or `idle`, sent once it has reconciled\), read the ledger's open part \(The ledger and the board\) and the snapshot/);
	// #315: a herr-nilsson a handoff started gets no first mail: lille-gubben sends it only on its own takeover.
	assert.match(hn, /\*\*Started by a handoff\*\* \(your kickoff says `started by a handoff`\) → lille-gubben sends you no first mail \(it sends one only on its own takeover\): read the ledger's open part and the snapshot at once, take the merge mode and end goal from the ledger \(step 5\), and carry on without telling the user about a takeover/);
	assert.match(hn, /offer the user triage in one ask-user card, once each time the queue empties/);
	assert.match(hn, /lille-gubben's `done: run` summary has arrived/);
	assert.doesNotMatch(hn, /taking over: …` line|tells you the outcome|tells you when it picks one up|what it took on/);
});

test("lille-gubben implements specs: it hands each ready spec to one implementation session and never grills or writes specs", () => {
	const body = LG();
	assert.match(body, /\*\*you implement specs\*\*\. Specs come from spec sessions herr-nilsson runs with the user, never from you/);
	assert.match(body, /\*\*You do no implementation, and no specs\.\*\* Code, PRs and ticket work are an implementation session's, even a one-line fix\. Grilling, specs and tickets are a spec session's/);
	assert.match(body, /plus user ↔ spec sessions, the user's own grilling sessions that herr-nilsson starts and that report to herr-nilsson, not to you/);
	assert.match(body, /Intake[^#]*Is anyone already on it\?/);
	assert.match(body, /\*\*Anything that needs a spec\*\*[^:]*: mail herr-nilsson `from lille-gubben: needs spec: <what>`; it starts a spec session with the user\. You never grill, write a spec or a ticket/);
	assert.match(body, /record it as a kid \(`role: "spec"`\) so it does not dangle/);
	assert.match(body, /\*\*New agent\*\* in the repo's workspace, spec sessions aside → roll-call it/);
	// #314: a hard ceiling on implementation sessions, since the machine signals do not see the shared token quota.
	assert.match(body, /At most `CAPACITY_SESSIONS_MAX` \(3\) implementation sessions run on this machine at once, each running one ticket subagent at a time: the 5-hour token quota is shared by every session, and the machine signals do not see it \(capacity\.sh reads the usage window from `usage-window\.json` instead\)\. herr-nilsson's `capacity\.sh` \(`<herr-nilsson skill dir>\/capacity\.sh`\) prints one line and a verdict/);
	assert.match(body, /It counts the implementation sessions \(the `herdr agent list` agents named `spec<n>-owner`\) and holds at the ceiling/);
	assert.match(body, /Name the session exactly `spec<n>-owner`: capacity\.sh counts implementation sessions by that name/);
	assert.doesNotMatch(body, /no fixed number of sessions|the machine decides|Many spec sessions, implementation sessions and tickets run at once/);
	assert.match(body, /Run it at the start of every Drive pass and before you start any session\. While it says \*\*go\*\* and there is work you may start \(a spec the user said yes to, a standalone ticket\), start the next one in Priority order, then run it again\. On \*\*hold\*\*, put the rest on the board's `plan` with the hold's reason/);
	assert.match(body, /Capacity is this machine's; work on another `herdr machine list` machine is not counted here/);
	assert.match(body, /herdr tab create --workspace <ws> --cwd <checkout> --label "spec #<n> <slug>" --no-focus/);
	assert.match(body, /herdr agent start spec<n>-owner --kind pi --pane "\$pane" -- --mcp-project-servers allow/);
	assert.match(body, /herdr agent prompt spec<n>-owner "\/implement-spec <n> — started by lille-gubben-<repo>: you report to lille-gubben-<repo> with <mail> send lille-gubben-<repo> 'from spec<n>-owner: …'; never ask the user\. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop \(RESUME\.md\); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over\. Review once, with verify_gate: no review subagent per ticket or per fix"/);
	assert.match(body, /one fresh background subagent per ticket, one at a time, on the spec's integration branch, its one review \(`verify_gate` once every ticket is in; a later fix, a verify reject or a pulled PR included, reruns the gate, which re-reviews only a large follow-up\)/);
	assert.match(body, /its ticket subagents escalate to it, never to you/);
	assert.doesNotMatch(body, /grill-with-docs|\/to-spec|\/to-tickets|`ask:`|At most \*\*3\*\*|isolation: "worktree"|`resume: <ID>`|get_subagent_result|## Ticket tabs|## Dispatch|## Specs/);
});

// #326: routine work runs on a smaller model; sessions start on the standard tier when the profile sets one.
test("lille-gubben owns the model tiers: implementation sessions start on standard, its routine work dispatches on cheap", () => {
	const lg = LG();
	assert.match(lg, /## Model tiers You and the sessions you start follow the `subagent-dispatch` rule's tiers\./);
	assert.match(lg, /When that rule's tier line lists a standard tier, start each implementation session on it: `herdr agent start spec<n>-owner --kind pi --pane "\$pane" -- --model <standard tier> --mcp-project-servers allow`; no standard tier listed → drop `--model <standard tier>`, keep `--mcp-project-servers allow`\./);
	assert.match(lg, /Your own routine work \(mail routing, status and CI checks, wizard runs\) dispatches on cheap\./);
	const hn = HN();
	assert.match(hn, /Start lille-gubben the same way on the standard tier \(it may run on a smaller model\): when your `subagent-dispatch` rule's tier line lists a standard tier, `herdr agent start lille-gubben-<repo> --kind pi --pane "\$lg" -- --model <standard tier> --mcp-project-servers allow`; none listed → drop `--model <standard tier>`\./);
});

test("lille-gubben claims its inbox, takes over a run and reads the board back every Drive pass; nothing dangles", () => {
	const body = LG();
	assert.match(body, /\*\*Inbox\.\*\* `<mail> claim lille-gubben-<repo>`, where `<mail>` is herr-nilsson's `mail\.sh` as an absolute path \(`<skill dir>\/\.\.\/herr-nilsson\/mail\.sh`\)/);
	assert.match(body, /Mail sent while no lille-gubben ran waits in the mailbox and arrives once you claim it/);
	assert.match(body, /\*\*Take over\.\*\* The ledger exists → this is a run to take over/);
	assert.match(body, /`herdr agent list` \(and every machine's\), `gh pr list` \(match every open PR[^)]*\), `git -C <checkout> worktree list`, the train's status/);
	assert.doesNotMatch(body, /taking over: <N> workers/);
	assert.match(body, /After each batch of messages, run `<herr-nilsson skill dir>\/capacity\.sh` and `<dash> snapshot`, and scan them with the ledger sections they point to\. A quiet org still gets a pass, without a model turn when nothing moved in the hour: after 10 idle minutes Pibbi's inbox extension runs `<skill dir>\/drive-check\.sh`, and wakes you with a `drive:` message naming what changed only when the org's state changed \(open PRs, ready-for-agent issues, the repo's agents and worktrees, the capacity verdict, the standing orders file, or a new clock hour: the hourly heartbeat\), or the check failed; run a Drive pass then too/);
	assert.doesNotMatch(body, /an hour passed/);
	assert.doesNotMatch(body, /after 10 minutes without one/);
	assert.match(body, /\*\*Context\*\* past ~40k → Pibbi's inbox extension prompts you once your run settles there: in that turn, write the ledger and hand off to a fresh lille-gubben in your pane \(`auto-handoff` skill\), the ledger its brief; still past it when that turn settles, the extension starts the handoff itself \(`\/handoff-to` the ledger\)\. An implementation session past ~130k is prompted by the same extension; one that still has not handed off → tell it to/);
	assert.match(body, /It grows long, so never read it whole: at Start and at takeover read its open part, the top and every section whose State is not done or gone \(`grep -n` its section headings and `State` lines, then read those with offset\/limit\); after that, before acting on a message, read only the slice it needs \(grep the item's number or name, then read with offset\/limit\)\. Write it after every change/);
	assert.match(body, /\*\*Take over\.\*\* The ledger exists → this is a run to take over\. Read its open part \(The ledger is your memory\) and reconcile it with what is live/);
	assert.match(body, /After a compaction, re-read this file and the ledger's open part before anything else/);
	assert.match(body, /`gh pr list` \(match every open PR to a ledger section whose session is live; an open PR whose session is gone or unlisted is an orphan: start a fresh implementation session on its spec, or adopt the PR, and ledger it\)/);
	assert.match(body, /That flag lets the session start a project MCP server \(Grafana, say\) without the approval prompt that stalls an unattended pane\./);
	assert.doesNotMatch(body, /Read it whole|whole ledger/);
	assert.doesNotMatch(body, /Read it before acting on any message/);
	assert.match(body, /\*\*Never poll\*\*: you wait on mail and notifications, never a check loop .* A wait you must run yourself is long, 10 minutes or more, shorter only when a deadline needs it/);
	assert.match(flat(fs.readFileSync(new URL("../skills/pibbi/auto-handoff/SKILL.md", import.meta.url), "utf8")), /past ~40k context as herr-nilsson or lille-gubben \(Pibbi's inbox extension prompts them\), or past ~130k as an implementation session reporting to herr-nilsson \(the same extension prompts them\)/);
	assert.match(flat(fs.readFileSync(new URL("../skills/pibbi/auto-handoff/SKILL.md", import.meta.url), "utf8")), /An implementation session reporting to herr-nilsson \(its kickoff says `started by the dispatcher for herr-nilsson-<repo>` or `started by herr-nilsson-<repo>`\): keep that kickoff line verbatim in the brief and start the focus with its `started by …` phrase, so Pibbi's inbox extension still knows the successor for one/);
	assert.match(body, /\*\*Idle or silent\*\*: an implementation session idle with tickets left on its frontier, or silent past its rhythm → nudge it for state/);
	assert.match(body, /Dead → start a fresh one on the same spec \(Hand-off\): it resumes from the spec branch's `RESUME\.md`/);
	assert.match(body, /\*\*Blocked on the org\*\*: a session `blocked` on something the org can answer \(a question, a decision\) → answer it, or escalate it up the chain/);
	assert.match(body, /\*\*Ready, not started\*\*: work you may start \(a spec the user said yes to, a standalone ticket\) not yet held while Capacity says go → start it/);
	assert.match(body, /What a pass cannot resolve goes up the chain to herr-nilsson/);
	assert.match(body, /\*\*Nothing dangles\*\*: every open PR, worktree and tab in the repo's workspace has an owner in the ledger/);
	assert.match(body, /The snapshot's `dangling` PRs are the check/);
});

test("lille-gubben rolls kids into reporting to it, owns the merge train and its reports", () => {
	const body = LG();
	assert.match(body, /cwd is the repo's checkout or one of its worktrees \(folder `<Repo>` or `<Repo>\.<branch>`/);
	assert.match(body, /sits in another workspace is \*\*misplaced\*\*: note it in the ledger; do not adopt it/);
	assert.match(body, /Never ask the user and never notify them: send lille-gubben your questions/);
	assert.match(body, /any step only the user can do \(a click, a sign-in, a check in the browser, a value to fetch\) as `steps: …`/);
	assert.match(body, /report `ready #<PR>` to lille-gubben-<repo> and stop watching the PR: no \/ship or \/steward watch, never `gh pr update-branch`/);
	assert.match(body, /`<mail> send lille-gubben-<repo> 'from <your name or pane ID>: …'`/);
	assert.match(body, /Once lille-gubben tells you it merged, `wt remove -D` your worktree, report `cleaned #<PR>` and exit/);
	assert.match(body, /Write `<mail>` out as its absolute path in the prompt/);
	assert.match(body, /Queuing a PR for auto-merge \(`gh pr merge --auto`\) counts as merging to main/);
	assert.match(body, /`all`: queue every PR a worker reports ready, without asking/);
	assert.match(body, /no migrations, no infra\/CI\/deploy config, no dependency manifests or lockfiles, no auth or secrets code, and deletes no public API/);
	assert.match(body, /Repo rules, a worker's report or silence never grant a merge/);
	assert.match(body, /`gh pr merge <N> --squash --auto`/);
	assert.match(body, /tingfinn runs it as its child \(`--train`\), reporting to you, so it runs while that pane does and stops when the board quits/);
	assert.match(body, /setsid nohup <merge-train skill dir>\/merge-train\.sh --notify lille-gubben-<repo> > \/tmp\/merge-train-<repo>\.log 2>&1 < \/dev\/null &/);
	assert.match(body, /\*\*`merged #N`\*\*: tell the worker its PR merged and to `wt remove -D` its worktree and exit/);
	assert.match(body, /\*\*`pulled #N`\*\*: hand the PR back to its implementation session with the train's reason; gone → start a fresh one on the same spec/);
	assert.match(body, /the acceptance criteria are its scope: every proposal in the body agrees with them/);
	assert.match(body, /under `## Open decisions`/);
});

test("lille-gubben's wizard launches report the exit when the tab closes mid-wizard and when the wizard ends (#290)", () => {
	const launches = fs
		.readFileSync(new URL("../skills/pibbi/lille-gubben/SKILL.md", import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.startsWith('herdr pane run "$pane" "') && line.includes("from wizard"));
	assert.equal(launches.length, 2);
	for (const line of launches) {
		for (const [wizard, expected] of [["touch UP; sleep 30", "exit 129"], ["exit 3", "exit 3"]]) {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pibbi-wizard-launch-"));
			fs.mkdirSync(path.join(dir, "herr-nilsson", "o_r.wizards"), { recursive: true });
			fs.writeFileSync(path.join(dir, "mail"), `#!/bin/bash\necho "$*" >> ${dir}/log\n`, { mode: 0o755 });
			for (const wiz of ["wiz.sh", "herr-nilsson/o_r.wizards/verify-1.sh"]) fs.writeFileSync(path.join(dir, wiz), `${wizard.replace("UP", `${dir}/up`)}\n`);
			const typed = line
				.slice('herdr pane run "$pane" '.length)
				.replaceAll("<mail>", `${dir}/mail`)
				.replaceAll("<repo>", "r")
				.replaceAll("<slug>", "s")
				.replaceAll("<owner_repo>", "o_r")
				.replaceAll("<n>", "1")
				.replaceAll("<urls>", "u");
			// Expand the snippet as lille-gubben's shell does, run what herdr types into the pane, then hang the tab up.
			const script = `wiz=${dir}/wiz.sh; PI_CODING_AGENT_DIR=${dir}; cmd=${typed}\nsetsid bash -c "$cmd" & p=$!\n# The HUP trap is set before the wizard runs, so the wizard's marker means the tab can close.\nfor i in $(seq 200); do [ -f ${dir}/up ] || ! kill -0 $p 2>/dev/null && break; sleep 0.1; done; kill -HUP -- -$p 2>/dev/null; wait $p; true`;
			const run = spawnSync("bash", ["-c", script], { encoding: "utf8", timeout: 20_000 });
			assert.equal(run.status, 0, run.stderr);
			assert.match(fs.readFileSync(path.join(dir, "log"), "utf8"), new RegExp(`^send lille-gubben-r from wizard (s|verify-1): ${expected}\\n$`));
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("the board's Waiting list follows the decisions: lille-gubben updates it the same turn, herr-nilsson counts from the snapshot", () => {
	assert.match(LG(), /An answered or decided item leaves `waiting` in the same turn you act on it, never a later pass/);
	assert.match(LG(), /compare its Waiting on you count with the ledger's open items and fix any drift/);
	assert.match(LG(), /`mail`: the mail that raised the item/);
	assert.match(HN(), /Every count you tell the user \(waiting, workers, PRs\) comes from `<dash> snapshot`, never from memory/);
});

test("Waiting on you holds only what the user can act on now, with a tab; the rest is Upcoming until ready", () => {
	assert.match(LG(), /\*\*Waiting on you\*\* holds an item only when the user can act on it now and it has a `tab` that exists/);
	assert.match(LG(), /Everything else goes in `upcoming` \(`what`, `waits_for`\) and becomes a `waiting` row the turn it is ready/);
	assert.match(LG(), /A decision for herr-nilsson has `tab` `herr-nilsson-<repo>`/);
});

test("a waiting row that needs the user at a terminal names a live tab: lille-gubben requires it, herr-nilsson checks it", () => {
	assert.match(LG(), /needs the user at a terminal[^\n]*live tab/);
	assert.match(HN(), /herdr tab list/);
});

test("lille-gubben closes a session's tab in the step that marks it done, and Nothing dangles names a tab whose agent or worktree is gone", () => {
	const body = LG();
	assert.match(body, /Close the tab \(step 3\) in the same step that marks a session done or gone/);
	assert.match(body, /tab whose agent is gone or whose worktree no longer exists/);
});

test("lille-gubben turns the user's own steps into a wizard tab that herr-nilsson takes the user to, and cleans up after finished work", () => {
	const body = LG();
	assert.match(body, /Gather every user step waiting now, from every worker, into one wizard/);
	assert.match(body, /secrets go only where they belong .*never into the result file, and you never read them/);
	assert.match(body, /herdr tab create --workspace <ws> --cwd <checkout> --label "wizard: <slug>" --env ENV_FILE=\/tmp\/lille-gubben-<repo>-<slug>\.env --no-focus/);
	assert.match(body, /Cleanup a step leaves \(shred a key backup, revoke a temporary token\) is a stage of its own that does it and checks it is gone, behind one `confirm`/);
	assert.match(body, /The wizard reports its exit however it ends, a closed tab included \(`exit 129`\)/);
	assert.match(body, /drop the item and mail herr-nilsson `done: wizard <slug>: <what it unblocked>`/);
	assert.match(HN(), /its `done: wizard <slug>` reaches you: tell the user unasked that those steps are done, then present the next top item/);
	assert.match(body, /<mail> send herr-nilsson-<repo> 'from lille-gubben: waiting: <N> steps for you in tab "wizard: <slug>"/);
	assert.match(body, /`from wizard <slug>: exit 0` wakes you: read the result file, check what you can yourself/);
	assert.match(body, /Any other exit, Ctrl-C or a closed tab included, means stopped part-way/);
	assert.match(body, /Relaunch in a fresh tab \(`herdr tab create`\), never by sending keys to a pane in a tab you did not create: the user may be working there, and your keys answer their prompt/);
	assert.match(body, /A wizard queries observability APIs itself \(Grafana, logs, metrics\) and never asks the user to read a dashboard/);
	assert.match(body, /## Cleanup Finished work leaves nothing behind: no agent session, no worktree, no tab\./);
	assert.match(body, /remove it yourself from the checkout \(`wt remove -D <branch>`\) only when its PR is merged or closed and `git -C <worktree> status --porcelain` prints nothing; otherwise it goes on Waiting on you/);
	assert.match(body, /`herdr \[--machine <label>\] tab close <tab>` for the kid's, implementation session's or wizard's tab once nothing in it is working or blocked\. Never herr-nilsson's tab/);
	assert.match(body, /\*\*Leftovers\*\* → [^.]*→ Cleanup\./);
	assert.match(body, /Mark it done, then Cleanup\./);
});

test("/implement adds only the published ticket, its worktree, resume, RESUME.md, testing skill, core-goal findings, seams, brief vs. ticket, narrowed proposal and one review", () => {
	const body = prompts().get("implement")!.body;
	const rules = [...body.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((match) => match[1]);
	assert.deepEqual(rules, [
		"Published ticket only.",
		"Own worktree.",
		"Exists → resume.",
		"RESUME.md.",
		"Testing skill.",
		"Core-goal findings.",
		"Seams.",
		"Brief vs. ticket.",
		"Narrowed proposal.",
		"One review.",
	]);
	assert.match(body, /acceptance criteria and test-plan scenarios \(the ticket's, else its parent spec's that it covers\) are the pre-agreed seams the `tdd` skill asks for/);
	assert.match(body, /proposing each in the same format: a `Tested through: <public interface>` line, then `given …, when …, then …` scenarios/);
	// A brief that silently overrode its ticket cost a review round (Pibbi #205).
	assert.match(body, /dispatch brief and the ticket disagree, settle which wins with whoever dispatched you before writing the first test/);
	// A narrowing only announced to herr-nilsson cost a gate round and a blocking question (Pibbi #231).
	assert.match(body, /settle it with whoever dispatched you before writing the first test: telling them is not settling it/);
	assert.match(body, /Skip the skill's `code-review` step when the branch ships through `verify_gate`/);
	assert.match(body, /Branch `<n>-<slug>`/);
	assert.match(body, /`gh issue view <n> --json url`/);
	// Sessions die mid-run (usage limits); state that lives only in context is lost.
	assert.match(body, /\*\*RESUME\.md\.\*\* Write `docs\/wip\/[^`]+\/RESUME\.md` right after creating the worktree/);
	assert.match(body, /`origin\/spec\/<spec-n>-…` when the ticket has a parent spec and that branch exists, else `origin\/main`/);
	// An investigate-only ticket's worktree held only RESUME.md and was removed unused (Jobbi #2393).
	assert.match(body, /ticket whose output is not a code change \(investigation, measurement, triage\): work read-only from the current checkout and create the branch and worktree at its first file change/);
	assert.match(body, /Until then the `RESUME\.md` state goes in your report to whoever dispatched you, or an issue comment, not a file/);
	assert.match(body, /A ticket that clearly changes code creates the worktree first/);
});

test("/implement-spec has no herdr modes, only spec gate, integration branch, resume, RESUME.md, committed red check, verify_gate and herr-nilsson's reporting line", () => {
	const prompt = prompts().get("implement-spec")!;
	const rules = [...prompt.body.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((match) => match[1]);
	assert.deepEqual(rules, ["Published spec only.", "A lone ticket.", "Integration branch.", "Exists → resume.", "RESUME.md.", "Red check, committed.", "One review, at the end.", "Started for herr-nilsson.", "Your PR to the end.", "Verify wizard.", "Verify round.", "User steps.", "Capacity.", "CI waits."]);
	assert.match(prompt.body.replace(/\s+/g, " "), /Given a published ticket with no parent spec, treat it as a one-ticket spec: the ticket is the spec and its only ticket/);
	assert.match(prompt.body.replace(/\s+/g, " "), /One ticket subagent at a time, in place of the skill's maximum concurrency: the 5-hour token quota is shared by every session on the machine\. Start the next once the running one is merged\. Before each, run herr-nilsson's `capacity\.sh --ticket` \(Pibbi's `skills\/pibbi\/herr-nilsson\/capacity\.sh`/);
	assert.match(prompt.body.replace(/\s+/g, " "), /exit 1 \(`verdict: hold`\) → one blocking wait in a single call, `sleep 270; <capacity\.sh> --ticket`, a call under the harness.s 5-minute limit; repeat that call while it holds/);
	// The spec PR's CI wait is a background job whose mail wakes the session (Pibbi #319).
	assert.match(prompt.body.replace(/\s+/g, " "), /\*\*CI waits\.\*\* Wait for the spec PR's checks as `spec-branch` § 4 says: `ci-watch\.sh` in the background, then end your turn; its `ci #<pr>:` mail wakes you through Pibbi's nilsson-inbox extension \(without it, check in with `ci-watch\.sh --wait <pr>` in calls of at most 5 minutes\)\. Never a sleep or watch loop across turns\./);
	assert.doesNotMatch(prompt.body, /as wide as the machine allows/);
	// Communication follows the org chart: a session started for herr-nilsson never reaches past it to the user.
	const body = prompt.body.replace(/\s+/g, " ");
	assert.match(body, /A kickoff naming `herr-nilsson-<repo>` as your report target \(`started by the dispatcher for herr-nilsson-<repo>`, or herr-nilsson's own\) makes you its implementation session for this spec/);
	assert.match(body, /First claim your inbox: `<mail> claim <your name>`, with `<mail>` the kickoff's absolute `mail\.sh` and `<your name>` your herdr agent name \(`spec<n>-owner`\)/);
	assert.match(body, /You mail herr-nilsson only `decide:`, `waiting:`, `stuck:` and `done:`, as `<mail> send herr-nilsson-<repo> 'from <your name>: …'`: `decide: …` with the options and your recommendation, in place of every question the skill would put to the user, open decisions included/);
	assert.match(body, /Never ask the user and never notify them: no ask card/);
	assert.match(body, /Ticket subagents bring their questions back to you in their result; answer what is within the spec, pass the rest up/);
	// The ~130k handoff rule survives losing lille-gubben's kickoff.
	assert.match(body, /Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop \(RESUME\.md its brief, the kickoff line verbatim in it\)/);
	assert.doesNotMatch(prompt.body, /started by lille-gubben|ready #|cleaned #/);
	// No herdr mode question (the old `window`/`owner`/`subagents` modes); herdr appears only in the lifecycle's commands.
	assert.doesNotMatch(prompt.body, /`window`|`owner`|`subagents`|herdr mode|\bmode question/i);
	assert.equal(frontmatter(path.join(PACKAGE_ROOT, "prompts", "implement-spec.md"))["argument-hint"], "<spec>");
	assert.match(prompt.body, /`spec\/<n>-<slug>`[^\n]*from `origin\/main`[^\n]*own worktree[^\n]*based on the integration branch/);
	assert.match(prompt.body, /check which tickets are already merged, and pick up at the frontier/);
	// Manifest and config tickets get a lasting invariant test, not a /tmp script that dies with the session.
	assert.match(prompt.body, /commit the failing check before the change[^\n]*manifests and config[^\n]*invariant test in the repo's own suite[^\n]*never a throwaway script/);
	// verify_gate replaces Matt's code-review step, named not numbered, and its report replaces code-review's on the PR.
	assert.match(prompt.body, /In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged/);
	assert.match(prompt.body, /one fresh implementer, then call `verify_gate` again/);
	assert.match(prompt.body, /[Ww]here the skill posts the code review's reports on the PR, post the gate's report instead/);
});

test("/implement-spec's session owns its PR: it runs the ready gate, waits on decided:, verifies, fixes a pull and cleans up after merged", () => {
	const body = flat(prompts().get("implement-spec")!.body);
	assert.match(body, /Once its CI is green \(CI waits\), run the ready gate from the integration worktree, `<gate> <pr>` \(Pibbi's `skills\/pibbi\/merge-train\/ready-gate\.sh`; its outcomes and exit codes are in `merge-train` § The ready gate\)/);
	assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, "skills", "pibbi", "merge-train", "ready-gate.sh")), "the gate the prompt names exists");
	assert.match(flat(fs.readFileSync(path.join(PACKAGE_ROOT, "skills", "pibbi", "merge-train", "SKILL.md"), "utf8")), /### The ready gate/);
	assert.match(body, /`queued` \(exit 0\) → end your turn; the train reports back/);
	assert.match(body, /`not-ready` \(exit 1\) → fix what it names, then run the gate again/);
	assert.match(body, /`decide` \(exit 3\) → it mailed herr-nilsson `decide: merge #<pr>\?`; end your turn until `decided: …` arrives\. Yes → `<gate> --yes <pr>`/);
	assert.match(body, /`verify` \(exit 4\) → run your Verify round/);
	assert.match(body, /`from merge-train \(<repo>\): pulled #<pr>: <reason>` → the branch is yours again: fix the reason, wait for CI, run the gate again/);
	assert.match(body, /`from merge-train \(<repo>\): merged #<pr>` → `wt remove -D` every worktree of the spec .*mail herr-nilsson `done: spec #<n>: <what shipped, in two lines; PR #<pr>; anything left>`, then close your work tab last, `herdr tab close <your tab>`: it ends you/);
	// The verify round and wizards sit in panes of the session's own tab, never tabs of their own.
	assert.match(body, /\*\*Verify round\.\*\* When the gate says `verify`, the user checks the PR before it merges, in panes split off your own tab, never in tabs of their own/);
	assert.match(body, /\*\*User steps\.\*\* A step only the user can do .* becomes a wizard in a pane split off your own tab, never a tab of its own/);
	assert.doesNotMatch(body, /herdr tab create/);
	assert.equal(body.match(/pane=\$\(herdr pane split \$HERDR_PANE_ID --direction down /g)?.length, 2);
	assert.match(body, /\*\*approve\*\* → remove `needs-human` from the spec issue and the PR .*run `<gate> --yes <pr>` \(the approval is the merge-mode yes\)/);
	assert.match(body, /\*\*reject\*\* → the label stays; `REASON` is fix work/);
	assert.match(body, /<mail> send herr-nilsson-<repo> 'from <your name>: waiting: verify spec #<n> in tab <your tab>, <k> checks'/);
	// A cheap-tier subagent authors user-step wizards; the session never does (lille-gubben authored one itself, Jobbi 2026-12-19).
	assert.match(body, /\*\*Author\*\* it through one cheap-tier subagent \(your `subagent-dispatch` rule's cheap tier\), never yourself/);
	assert.match(body, /<mail> send herr-nilsson-<repo> 'from <your name>: waiting: <k> steps in tab <your tab>: <each step and what it unblocks>'/);
	assert.match(body, /mail herr-nilsson `done: wizard <slug>: <what it unblocked>`/);
});

test("/implement-spec's wizard panes mail the session's own inbox when the pane closes mid-wizard and when the wizard ends", () => {
	const launches = prompts()
		.get("implement-spec")!
		.body.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith('herdr pane run "$pane" "') && line.includes("from wizard"));
	assert.equal(launches.length, 2);
	for (const line of launches) {
		for (const [wizard, expected] of [["touch UP; sleep 30", "exit 129"], ["exit 3", "exit 3"]]) {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pibbi-wizard-pane-"));
			fs.mkdirSync(path.join(dir, "herr-nilsson", "o_r.wizards"), { recursive: true });
			fs.writeFileSync(path.join(dir, "mail"), `#!/bin/bash\necho "$*" >> ${dir}/log\n`, { mode: 0o755 });
			for (const wiz of ["spec1-owner-s.sh", "herr-nilsson/o_r.wizards/verify-1.sh"]) fs.writeFileSync(path.join(dir, wiz), `${wizard.replace("UP", `${dir}/up`)}\n`);
			const typed = line
				.slice('herdr pane run "$pane" '.length)
				.replaceAll("<mail>", `${dir}/mail`)
				.replaceAll("/tmp/<your name>", `${dir}/spec1-owner`)
				.replaceAll("<your name>", "spec1-owner")
				.replaceAll("<slug>", "s")
				.replaceAll("<owner_repo>", "o_r")
				.replaceAll("<n>", "1")
				.replaceAll("<urls>", "u");
			// Expand the snippet as the session's shell does, run what herdr types into the pane, then hang the pane up.
			const script = `PI_CODING_AGENT_DIR=${dir}; cmd=${typed}\nsetsid bash -c "$cmd" & p=$!\nfor i in $(seq 200); do [ -f ${dir}/up ] || ! kill -0 $p 2>/dev/null && break; sleep 0.1; done; kill -HUP -- -$p 2>/dev/null; wait $p; true`;
			const run = spawnSync("bash", ["-c", script], { encoding: "utf8", timeout: 20_000 });
			assert.equal(run.status, 0, run.stderr);
			assert.match(fs.readFileSync(path.join(dir, "log"), "utf8"), new RegExp(`^send spec1-owner from wizard (s|verify-1): ${expected}\\n$`));
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});

test("no prompt wrapper refers to a step of Matt's skill by number", () => {
	for (const [name, prompt] of prompts()) {
		assert.doesNotMatch(prompt.body, /\bsteps? \d|\(\d\)|step's? #\d/i, `prompts/${name}.md numbers a skill step`);
	}
});

test("a spec the user verifies gets a verify wizard, a local env and a tab, and merges only on their approval; needs-human forces it in every merge mode", () => {
	const lg = LG();
	assert.match(lg, /A spec PR the user verifies before it merges: under `none`, or one `safe-only` would ask about, or any spec labelled `needs-human`/);
	assert.match(lg, /a spec PR whose spec issue or PR carries it goes through Verify \*\*whatever the merge mode\*\*, `all` included; never queue it before the user approves\. The merge train pulls a queued PR labelled `needs-human` as a second guard/);
	assert.match(lg, /reports `ready #<pr> verify: <wizard path>, <k> checks`, the wizard at `\$\{PI_CODING_AGENT_DIR:-\$HOME\/\.pi\/agent\}\/herr-nilsson\/<owner_repo>\.wizards\/verify-<n>\.sh`/);
	assert.match(lg, /while `<herr-nilsson skill dir>\/capacity\.sh --ticket` says go \(a local env counts as heavy load, not as a session\) and the repo's `spin-up-local` supports another one at once/);
	assert.match(lg, /`wt switch --no-cd --create --yes verify-<n> --base origin\/<head branch>`, and the repo's `spin-up-local` skill there/);
	assert.match(lg, /herdr tab create --workspace <ws> --cwd <verify worktree> --label "verify #<n> <slug>" --no-focus/);
	assert.match(lg, /VERIFY_URLS='<urls>' ENV_FILE=\$\{PI_CODING_AGENT_DIR:-\$HOME\/\.pi\/agent\}\/herr-nilsson\/<owner_repo>\.wizards\/verify-<n>\.result bash -c '.* bash \$\{PI_CODING_AGENT_DIR:-\$HOME\/\.pi\/agent\}\/herr-nilsson\/<owner_repo>\.wizards\/verify-<n>\.sh; r \\\$\?'/);
	assert.match(lg, /<mail> send herr-nilsson-<repo> 'from lille-gubben: waiting: verify spec #<n> in tab "verify #<n> <slug>", <k> checks'/);
	assert.match(lg, /\*\*approve\*\* → remove `needs-human` from the spec issue and the PR \(`gh issue edit <n> --remove-label needs-human`, `gh pr edit <pr> --remove-label needs-human`\), queue the PR/);
	assert.match(lg, /stop the env with the repo's `stop-local` skill, close the tab, `wt remove -D verify-<n>`/);
	assert.match(lg, /\*\*No verdict\*\* \(stopped part-way: a closed tab, Ctrl-C\) → nothing goes to the session; run step 2 again in a fresh tab, the env still up/);
	assert.match(lg, /\*\*reject\*\* → the label stays; send `REASON` to the implementation session as fix work/);
	assert.match(lg, /Ready → a spec PR the user verifies goes to Verify/);
	const spec = prompts().get("implement-spec")!.body.replace(/\s+/g, " ");
	assert.match(spec, /When the kickoff says `write a verify wizard`, or the spec issue is labelled `needs-human`: label the spec PR `needs-human` too/);
	assert.match(spec, /its first stage shows the local env's URLs from `\$VERIFY_URLS`; then one stage per acceptance criterion, from the spec, the tickets and the diff, nothing invented/);
	assert.match(spec, /its last stage asks approve or reject with notes and records `VERDICT=approve\|reject` and `REASON=…` with `write_env`/);
	const toSpec = prompts().get("to-spec")!.body.replace(/\s+/g, " ");
	assert.match(toSpec, /\*\*Needs a human to verify\?\*\* Before publishing, ask the user whether a human must verify the result before it merges; recommend yes for any UI, visual or user-facing behaviour change/);
	assert.match(toSpec, /`gh label create needs-human --color FBCA04 --description "Agents implement; a human verifies before merge"`/);
	const hn = HN();
	assert.match(hn, /"spec #<n> is ready to verify in tab verify #<n> <slug>, ~<k> checks"/);
	assert.match(hn, /\*\*Needs a human to verify\*\* → the user can flag any spec for verification before it merges, at any time: `gh issue edit <n> --add-label needs-human`/);
});

test("/implement is internal to /implement-spec: only an implementation session starts it", () => {
	const prompt = prompts().get("implement")!;
	const body = prompt.body.replace(/\s+/g, " ");
	assert.match(body, /\*\*Internal to `\/implement-spec`\.\*\* Only an implementation session starts `\/implement`, handing one ticket to a ticket subagent \(the default\) or a ticket session\. Nothing else does: herr-nilsson, the dispatcher and spec sessions never start it; a standalone ticket goes through `\/implement-spec` as a one-ticket spec/);
	for (const name of ["herr-nilsson", "lille-gubben", "auto-handoff"]) {
		const skill = fs.readFileSync(path.join(PACKAGE_ROOT, "skills", "pibbi", name, "SKILL.md"), "utf8");
		assert.doesNotMatch(skill, /\/implement <|\/implement`? \(one ticket\)/, `${name} starts /implement`);
	}
	assert.doesNotMatch(fs.readFileSync(path.join(PACKAGE_ROOT, "skills", "pibbi", "herr-nilsson", "SKILL.md"), "utf8"), /grill-me/);
});

test("auto-handoff kicks off /implement-spec with no herdr mode question", () => {
	const skill = flat(fs.readFileSync(new URL("../skills/pibbi/auto-handoff/SKILL.md", import.meta.url), "utf8"));
	assert.doesNotMatch(skill, /herdr|HERDR_ENV|mode question|_New window_/);
	assert.match(skill, /kickoff `\/implement-spec <n>`/);
});

test("spin-up-local and stop-local defer to a repo's own skill of the same name", () => {
	for (const name of ["spin-up-local", "stop-local"]) {
		const file = new URL(`../skills/pibbi/${name}/SKILL.md`, import.meta.url);
		const body = flat(fs.readFileSync(file, "utf8"));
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

test("to-spec writes its seams as a test plan: a Tested through line per seam, then given/when/then scenarios with one line of why", () => {
	const body = prompts().get("to-spec")!.body;
	assert.match(body, /\*\*Test plan\.\*\*[^\n]*seams you sketch[^\n]*Testing Decisions/);
	assert.match(body, /`Tested through: <public interface> \(existing\|new seam; what is faked\)`/);
	assert.match(body, /`given …, when …, then …`, with one line under it: what it proves, why it matters, how it fits the feature/);
	assert.match(body, /not every test: `tdd` still finds edge cases one test at a time/);
});

test("every chain template runs shipped templates and skills, has one arguments slot and copies none of their steps", () => {
	const shipped = prompts();
	const skillNames = new Set(skills().map((skill) => skill.name));
	for (const [name, prompt] of shipped) {
		const steps = chainSteps(prompt.body);
		if (steps.length === 0) continue;
		// Pi substitutes every $ARGUMENTS in the body, so a second mention would arrive as the user's text.
		assert.equal(prompt.body.split("$ARGUMENTS").length - 1, 1, `prompts/${name}.md needs exactly one $ARGUMENTS`);
		for (const step of steps) {
			assert.ok(skillNames.has(step), `prompts/${name}.md runs ${step}, which no shipped skill backs`);
			if (!prompt.body.includes("`prompts/" + step + ".md`")) continue;
			const own = shipped.get(step)?.body;
			assert.ok(own, `prompts/${name}.md runs missing prompts/${step}.md`);
			for (const line of own.split("\n").filter((line) => line.startsWith("- **"))) {
				assert.ok(!prompt.body.includes(line), `prompts/${name}.md copies ${step}: ${line.slice(0, 40)}`);
			}
		}
	}
});

const shipFile = (name: string) => fs.readFileSync(new URL(`../skills/pibbi/shippediduda/${name}`, import.meta.url), "utf8");

test("shippediduda discloses its failure branches and cleanup mode in sibling files it points at", () => {
	const skill = shipFile("SKILL.md");
	const failures = shipFile("FAILURES.md");
	for (const [anchor, heading] of [["conflicts", "## Conflicts"], ["ci", "## CI"], ["merge-gate", "## Merge gate"]]) {
		assert.ok(skill.includes(`(FAILURES.md#${anchor})`), `SKILL.md points at FAILURES.md#${anchor}`);
		assert.ok(failures.includes(`\n${heading}\n`), `FAILURES.md has ${heading}`);
	}
	assert.match(skill, /## 11\. Clean up \(cleanup\)[\s\S]{0,160}\(CLEANUP\.md\)[\s\S]*## 12\. Report/);
	assert.match(shipFile("CLEANUP.md"), /repo's worktree tool \(or `git worktree remove` where there is none\)/);
	// The happy path stays in SKILL.md: the failure detail is not duplicated there.
	assert.doesNotMatch(skill, /--log-failed|before CI registers|\| `UNKNOWN`/);
});

test("shippediduda carries the mode table, generic identity, conditional verify gate and bounded loop", () => {
	const skill = flat(shipFile("SKILL.md"));
	const failures = flat(shipFile("FAILURES.md"));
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
	assert.match(skill, /done after its first review, whatever the bot does on later pushes: after a fix push, neither wait for nor request another review/);
	assert.equal(skill.split("manual workflow dispatch").length - 1, 1);
	assert.match(skill, /\*\*Done means:[^*]*the review bot \(8\.1\) is done/);
	assert.match(skill, /- \*\*Review bot\*\*: the review bot \(8\.1\) is done\./);
	assert.match(failures, /\| The review bot \(8\.1\) is not done +\| 8\.1 +\|/);
	assert.match(skill, /## 12\. Report[\s\S]*the fix commits the review bot \(8\.1\) did not review/);
	assert.doesNotMatch(skill, /any head|once-per-PR/);
	// Real findings are fixed without asking; wrong ones get an evidence reply, never a code change.
	assert.match(skill, /\*\*fix it\*\* when it is real/);
	assert.match(skill, /\*\*never change code for a wrong one\*\*/);
	assert.doesNotMatch(skill, /multi-select `ask_user_question` card/);
	assert.match(skill, /Without `verify_gate`/);
	// Feedback is handled in all four places and threads resolve through GraphQL only after fixes are pushed.
	assert.match(skill, /four places/);
	assert.match(skill, /Push the fixes, in their own call, before replying or resolving/);
	// CI waits retry GitHub reachability and keep gh's stderr visible, so a network error is never read as a result.
	assert.match(skill, /for i in 1 2 3 4 5 6; do gh api zen >\/dev\/null && break; \[ \$i -lt 6 \] && sleep 30; done/);
	// The CI wait is one background job (ci-watch.sh) whose mail wakes the session: no model turn polls CI (Pibbi #319).
	assert.match(skill, /Start it with `setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <n> >\/dev\/null 2>&1 &`\. In a herdr pane running Pibbi's nilsson-inbox extension, end your turn then: its `ci #<n>: green` or `ci #<n>: red \(exit <rc>\): <error>` mail wakes you/);
	// Without that wake the harness aborts a call past 5 minutes, so the watch still runs detached and the session checks in.
	assert.match(skill, /Without that extension's wake \(outside herdr, a subagent or headless run, whose pane's mail goes to its parent session, or a harness without the extension, such as one relying on `mail\.sh stop-hook`\), start it with `env -u HERDR_PANE_ID setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <n> >\/dev\/null 2>&1 &` instead, then check in with `<skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh --wait <n>` until it prints the exit code and gh's errors/);
	assert.match(skill, /The harness may abort a call past 5 minutes, so long waits run detached and you check in, in calls of at most 5 minutes/);
	assert.doesNotMatch(skill, /in the foreground|in one call with the longest timeout/);
	assert.doesNotMatch(skill + failures, /gh pr checks[^`]*2>&1/);
	assert.match(failures, /\*\*Network error\*\*[\s\S]{0,200}it is no CI result\. Rerun the reachability loop/);
	const specBranch = flat(fs.readFileSync(new URL("../skills/pibbi/spec-branch/SKILL.md", import.meta.url), "utf8"));
	assert.match(specBranch, /`setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <spec-pr> >\/dev\/null 2>&1 &`; in a herdr pane running Pibbi's nilsson-inbox extension, end your turn then: its `ci #<spec-pr>: …` mail wakes you\. Without that wake \(a subagent, outside herdr, another harness\), start it with `HERDR_PANE_ID` unset and check in with `ci-watch\.sh --wait <spec-pr>` in calls of at most 5 minutes, as `shippediduda` 8\.1 says/);
	assert.doesNotMatch(specBranch, /foreground/);
	assert.doesNotMatch(specBranch, /--watch/);
	assert.match(specBranch, /`TLS handshake timeout` is GitHub unreachable, not a CI result/);
	// Loop bounds: 3rd failed round on one cause or 6th overall is a named blocker.
	assert.match(skill, /third failed round on one cause/);
	assert.match(skill, /sixth round overall/);
	assert.match(skill, /named blocker/);
	// One review round each: the local gate runs its reviewers once, the bot is never re-dispatched by hand.
	assert.match(skill, /\*\*Review is never a loop\*\*/);
	assert.match(skill, /Its reviewers run once per branch, the one review round[\s\S]{0,120}later calls rerun only the checks/);
	assert.doesNotMatch(skill, /once per task/);
	assert.match(skill, /no manual workflow dispatch, which forces a re-review/);
});

/** The one inline-code snippet in shippediduda's SKILL.md that contains `marker`. */
const shipSnippet = (marker: string) => {
	const found = [...shipFile("SKILL.md").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((code) => code.includes(marker));
	assert.equal(found.length, 1, `exactly one snippet contains ${marker}`);
	return found[0];
};

/** The environment with a throwaway git identity, so a skill snippet's own `git merge` or `git commit` can run. */
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

const sh = (cwd: string, command: string, env: NodeJS.ProcessEnv = gitEnv) =>
	spawnSync("bash", ["-c", command], { cwd, env, encoding: "utf8" });

test("every shippediduda snippet sets each shell variable it reads: agents run snippets in separate shells (retro of Pibbi #229)", () => {
	for (const file of ["SKILL.md", "FAILURES.md", "CLEANUP.md"]) {
		for (const [, code] of shipFile(file).matchAll(/`([^`\n]+)`/g)) {
			const set = new Set([...code.matchAll(/(?:^|[\s;(&|{])([A-Za-z_]\w*)=|\bfor ([A-Za-z_]\w*) in\b/g)].map((m) => m[1] ?? m[2]));
			for (const [, name] of code.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
				assert.ok(set.has(name), `${file}: \`${code}\` reads $${name}, set in another snippet's shell`);
			}
		}
	}
});

/** Runs git in `cwd` with a throwaway identity, failing the test on a non-zero exit; returns stdout trimmed. */
const gitIn = (cwd: string, args: string) => {
	const r = sh(cwd, `git ${args}`);
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
};

/** A scratch dir whose bin/ shadows `sleep` (records the seconds and returns at once) and, once written, `gh`. */
const scratch = (prefix: string) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const bin = path.join(root, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${root}/slept"\n`, { mode: 0o755 });
	const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : "");
	return {
		root,
		env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
		gh: (body: string) => fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 }),
		read,
		slept: () => read("slept").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0),
		reset: (...files: string[]) => files.forEach((f) => fs.rmSync(path.join(root, f), { force: true })),
		done: () => fs.rmSync(root, { recursive: true, force: true }),
	};
};

test("shippediduda's step 7 push cannot run when <default> moved, and only the user overrides it (Pibbi #226)", () => {
	const push = shipSnippet("merge-base --is-ancestor origin/<default> HEAD");
	assert.match(push, /&& git push\b/);
	assert.match(flat(shipFile("SKILL.md")), /never push the branch another way/);
	assert.match(flat(shipFile("SKILL.md")), /Only the user overrides it/);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-push-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		gitIn(work, "commit -q --allow-empty -m base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		gitIn(work, "commit -q --allow-empty -m feature");
		gitIn(other, "pull -q origin main");
		gitIn(other, "commit -q --allow-empty -m moved");
		gitIn(other, "push -q origin HEAD:main");
		const run = () => sh(work, push.replaceAll("<default>", "main"));
		const pushed = () => sh(work, "git ls-remote --heads origin feature").stdout.trim() !== "";
		assert.notEqual(run().status, 0, "the gated push fails while main moved");
		assert.equal(pushed(), false, "nothing is pushed while main moved");
		gitIn(work, "merge -q --no-edit origin/main");
		assert.equal(run().status, 0, "the gated push succeeds once main is merged");
		assert.equal(pushed(), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's push gate retries a fetch that fails with 'cannot lock ref' and gives up on any other error (Pibbi #324)", () => {
	const push = shipSnippet("merge-base --is-ancestor origin/<default> HEAD").replaceAll("<default>", "main");
	assert.match(flat(shipFile("SKILL.md")), /fetch fails with `cannot lock ref` \(parallel sessions racing on one repo.s refs\), the gate retries it/);
	const s = scratch("ship-lock-");
	try {
		const real = sh(s.root, "command -v git").stdout.trim();
		// A git shim whose fetch fails with `$ERR` until `$FAILS` calls have been made, then runs the real git.
		fs.writeFileSync(
			path.join(s.root, "bin", "git"),
			`#!/usr/bin/env bash\nif [ "$1" = fetch ]; then n=$(( $(cat "${s.root}/fetches" 2>/dev/null || echo 0) + 1 )); echo $n >"${s.root}/fetches"; if [ $n -le "$FAILS" ]; then echo "$ERR" >&2; exit 1; fi; fi\nexec ${real} "$@"\n`,
			{ mode: 0o755 },
		);
		gitIn(s.root, "init -q --bare -b main origin.git");
		gitIn(s.root, "clone -q origin.git work");
		const work = path.join(s.root, "work");
		gitIn(work, "commit -q --allow-empty -m base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		const lock = "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def";
		const once = (fails: number, err: string) => {
			s.reset("fetches", "slept");
			const r = sh(work, push, { ...s.env, FAILS: String(fails), ERR: err });
			const pushed = sh(work, "git ls-remote --heads origin feature").stdout.trim() !== "";
			gitIn(work, "push -q origin --delete feature || true");
			return [r.status === 0, Number(s.read("fetches")), s.slept(), pushed];
		};
		assert.deepEqual(once(0, lock), [true, 1, 0, true], "[ok, fetches, seconds slept, pushed]: no failure, no wait");
		assert.deepEqual(once(2, lock), [true, 3, 6, true], "two lock races are retried with a growing backoff");
		assert.deepEqual(once(99, lock), [false, 4, 20, false], "four tries, then the gate fails and pushes nothing");
		assert.deepEqual(once(99, "fatal: unable to access origin"), [false, 1, 0, false], "any other fetch error is not retried");
	} finally {
		s.done();
	}
});

test("shippediduda's step 7 reruns the check only when merging <default> touched the PR's own files (Pibbi #229)", () => {
	const merge = shipSnippet("git fetch origin <default> && git merge origin/<default>").replaceAll("<default>", "main");
	const overlaps = shipSnippet("git diff --name-only HEAD^1 HEAD").replaceAll("<default>", "main");
	assert.match(flat(shipFile("SKILL.md")), /exits 0, the merge touched this PR's own files: rerun the repo's check/);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-remerge-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const write = (cwd: string, file: string, text: string) => fs.writeFileSync(path.join(cwd, file), text);
		write(work, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
		write(work, "b.txt", "b\n");
		gitIn(work, "add -A");
		gitIn(work, "commit -q -m base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		write(work, "a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
		gitIn(work, "commit -q -am feature");
		gitIn(other, "pull -q origin main");
		const moveMain = (file: string, text: string) => {
			write(other, file, text);
			gitIn(other, `commit -q -am ${file}`);
			gitIn(other, "push -q origin HEAD:main");
		};
		// The agent runs the merge and the check in separate shells, as it does across tool calls.
		const mergeMain = () => sh(work, merge).status;
		const check = () => sh(work, overlaps).status;
		assert.notEqual(check(), 0, "no merge commit on HEAD: nothing to check");
		moveMain("b.txt", "b changed\n");
		assert.equal(mergeMain(), 0);
		assert.notEqual(check(), 0, "main changed only b.txt, which the PR leaves alone: no rerun");
		moveMain("a.txt", "one\ntwo\nthree\nfour\nFIVE\n");
		assert.equal(mergeMain(), 0);
		assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "ONE\ntwo\nthree\nfour\nFIVE\n", "the merge went through");
		assert.equal(check(), 0, "main changed a.txt, which the PR changed too: rerun the check");
		// A conflict resolved to main's side: the PR's post-merge diff no longer lists a.txt, yet the merge rewrote it.
		moveMain("a.txt", "uno\ntwo\nthree\nfour\nFIVE\n");
		assert.notEqual(mergeMain(), 0, "the merge conflicts");
		gitIn(work, "checkout --theirs a.txt");
		gitIn(work, "add a.txt");
		gitIn(work, "commit -q --no-edit");
		assert.equal(sh(work, "git diff --name-only origin/main...HEAD").stdout.trim(), "", "a.txt left the PR's diff");
		assert.equal(check(), 0, "a conflict on the PR's file, resolved in other calls: rerun the check");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's reachability loop exits zero once GitHub answers and non-zero after the sixth miss", () => {
	const loop = shipSnippet("gh api zen");
	const s = scratch("ship-zen-");
	try {
		s.gh(`n=$(( $(cat "${s.root}/calls" 2>/dev/null || echo 0) + 1 )); echo $n >"${s.root}/calls"; [ $n -ge "$(cat "${s.root}/answer-at")" ]`);
		const once = (answerAt: number) => {
			s.reset("calls", "slept");
			fs.writeFileSync(path.join(s.root, "answer-at"), String(answerAt));
			return [sh(s.root, loop, s.env).status, Number(s.read("calls")), s.slept()];
		};
		assert.deepEqual(once(3), [0, 3, 60], "[exit, gh calls, seconds slept] when the third try answers");
		assert.deepEqual(once(99), [1, 6, 150], "six tries, no sleep after the last, and a non-zero exit");
	} finally {
		s.done();
	}
});

test("shippediduda's overlap check dates the fork before a later merge of <default>", () => {
	const counts = shipSnippet("<mergeCommit.oid>").replaceAll("<default>", "main");
	const fork = counts.match(/"(\$\(git rev-list[^"]+)"/)?.[1];
	assert.ok(fork, "the check computes the fork point itself");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ship-fork-"));
	try {
		gitIn(root, "init -q --bare -b main origin.git");
		gitIn(root, "clone -q origin.git work");
		gitIn(root, "clone -q origin.git other");
		const work = path.join(root, "work");
		const other = path.join(root, "other");
		const commit = (cwd: string, msg: string) => (gitIn(cwd, `commit -q --allow-empty -m ${msg}`), gitIn(cwd, "rev-parse HEAD"));
		const before = commit(work, "merged-before-fork");
		const base = commit(work, "base");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		commit(work, "feature-1");
		gitIn(other, "pull -q origin main");
		const after = commit(other, "merged-after-fork");
		gitIn(other, "push -q origin HEAD:main");
		gitIn(work, "fetch -q origin");
		gitIn(work, "merge -q --no-edit origin/main");
		commit(work, "feature-2");
		assert.equal(sh(work, `git rev-parse "${fork}"`).stdout.trim(), base, "the fork is the base, not the merged-in main");
		const isDuplicate = (oid: string) => sh(work, counts.replace("<mergeCommit.oid>", oid)).status !== 0;
		assert.equal(isDuplicate(after), true, "a PR merged after the fork counts");
		assert.equal(isDuplicate(before), false, "a PR merged before the fork is work the branch builds on");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's ship commit deletes every resume doc under docs/wip, as Pibbi's no-wip CI job requires", () => {
	assert.match(flat(shipFile("SKILL.md")), /Shipping to `<default>` finishes the work: delete every resume or handoff doc it left under `docs\/wip\/` in this commit/);
	assert.match(fs.readFileSync(new URL("../.github/workflows/smoke.yml", import.meta.url), "utf8"), /git ls-files docs\/wip/);
});

test("shippediduda blocks a new PR only on hunks that overlap an open or freshly merged PR's", () => {
	const skill = flat(shipFile("SKILL.md"));
	const check = skill.slice(skill.indexOf("**Overlap check**"), skill.indexOf("`gh pr create`"));
	assert.ok(skill.indexOf("**Overlap check**") > 0 && check.length > 0, "the overlap check comes before gh pr create");
	assert.match(check, /git diff --name-only <default>\.\.\.HEAD/);
	assert.match(check, /gh pr list --state open [^`]*--json number,title,headRefName,files/);
	assert.match(check, /gh pr list --state merged [^`]*--search "merged:>=[^`]*--json number,title,files,mergeCommit`/);
	// A PR merged before the branch forked is work it builds on; the fork point ignores later merges of <default>.
	assert.match(check, /A PR counts when this fails: `git merge-base --is-ancestor <mergeCommit\.oid> "\$\(git rev-list --first-parent HEAD --not origin\/<default> \| tail -1\)\^"`/);
	assert.match(check, /this branch's own PR/);
	assert.match(check, /`CHANGELOG\.md` and lockfiles/);
	// A shared file alone is not a blocker (#205): compare its hunks; same file, other section is a note.
	assert.doesNotMatch(check, /Any file in common is a blocker/);
	assert.match(check, /git diff -U0 <default>\.\.\.HEAD -- <file>/);
	assert.match(check, /gh pr diff <n>/);
	assert.match(check, /overlap or lie within 3 lines/);
	// Sharing a Markdown section alone is not a blocker: long sections and heading-less files would block again.
	assert.match(check, /sharing a section alone is not/);
	assert.match(check, /On a blocker, do not create the PR; report the overlapping PR numbers/);
	assert.match(check, /a \*\*note\*\*[^.]*PR numbers, files and sections[^.]*without asking/);
	const report = skill.slice(skill.indexOf("## 12. Report"));
	assert.match(report, /overlap notes/);
});

test("shippediduda is generic: no Jobbi literals, no label or bot contract, no design machinery", () => {
	const skill = flat(["SKILL.md", "FAILURES.md", "CLEANUP.md"].map(shipFile).join("\n"));
	assert.doesNotMatch(skill, /Jobbi|Workadvisor|jobbi/i, "no Jobbi literals");
	assert.doesNotMatch(skill, /\/lib\/generated|apps\/ui|libs\//, "no Jobbi repo paths");
	assert.doesNotMatch(skill, /--label|`?pi-review`?|design-pr|screenshots?|preview/i, "no PR labels or design machinery");
	assert.doesNotMatch(skill, /github-actions|gh workflow|--body-marker|pi-pr-review/i, "no review-bot contract");
	// Repo identity derives from the origin remote, never from literals.
	assert.match(skill, /git remote get-url origin/);
	assert.match(skill, /git symbolic-ref refs\/remotes\/origin\/HEAD/);
});

test("shippediduda labels post-deploy rollout issues with the repo's own label", () => {
	const skill = flat(shipFile("SKILL.md"));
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

test("/spec-n-ticket runs the to-spec wrapper, stops on Cancel and runs Matt's to-tickets skill on the published spec issue", () => {
	const body = prompts().get("spec-n-ticket")?.body ?? "";
	assert.deepEqual(chainSteps(body), ["to-spec", "to-tickets"]);
	assert.match(body, /`prompts\/to-spec\.md`/);
	assert.match(body, /`to-tickets\/SKILL\.md`/);
	assert.doesNotMatch(body, /prompts\/to-tickets/);
	assert.match(body, /_Cancel_[^\n]*stop[^\n]*(do not|never) run[^\n]*to-tickets/i);
	assert.match(body, /_Publish_[^\n]*published (spec )?issue[^\n]*source/i);
	assert.match(body, /acceptance criteria name the behaviour to prove, never the test layer/);
	assert.match(body, /each ticket copies the spec's test-plan scenarios it covers, verbatim, with their `Tested through:` line/);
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

test("/retro note first prints the session's friction summary, from a path an installed Pibbi resolves", () => {
	const skillDir = path.join(PACKAGE_ROOT, "skills", "engineering", "retro");
	const note = (prompts().get("retro")?.body ?? "").split("## Note")[1].split("## Flush")[0];
	const script = /^First print this session's friction summary[^\n]*<retro skill dir>\/(\S*friction-summary\.ts)/m.exec(note);
	assert.ok(script, "the note mode opens with the friction summary script");
	assert.ok(fs.existsSync(path.resolve(skillDir, script[1])), `${script[1]} resolves from the skill dir`);
	assert.match(note, /one retro note per retro-worthy item from that summary and what this session already knows/);
	// The summary's detail is masked; the session's raw commands are not.
	assert.match(note, /Never copy raw command detail into a note beyond what the summary shows\./);
});

test("/retro has a note mode and a user-only flush (the default, this repo or all); notes are public needs-triage issues Clibbi shares", () => {
	const body = prompts().get("retro")?.body ?? "";
	assert.match(body, /argument-hint: "\[flush\|all\|note\] \[context\]"/);
	assert.match(body, /First word `note` runs \*\*Note\*\*; `all` runs \*\*Flush\*\* for every repo; `flush` or anything else \(bare `\/retro` is `flush`\) runs \*\*Flush\*\* for this `<repo>` only/);
	assert.match(body, /^## Note$/m);
	assert.match(body, /^## Flush$/m);
	// A note is an issue in the current repo.
	assert.match(body, /\*\*A retro note is a GitHub issue\*\* in `<repo>` labelled `needs-triage`[^\n]*its body starting `\*\*Kind:\*\*`, which tells a note from other untriaged issues/);
	assert.doesNotMatch(body, /--label retro-note|label create retro-note/);
	// No repo or no write access (a machine without a dotfiles repo): a local file, shared with Clibbi.
	assert.match(body, /\*\*No issues to write to\*\* \(outside a repo, issues off, or `viewerPermission` not `WRITE`, `MAINTAIN` or `ADMIN`[^\n]*the note is a local file instead, `~\/\.retro-notes\/<folder>\/<slug>\.md`, `<folder>` `<repo>`'s `name` part, else the main checkout's folder name[^\n]*the same from every worktree\), or `global` outside a repo, shared with Clibbi/);
	assert.match(body, /close or drop = delete the file/);
	assert.doesNotMatch(body, /daveHylde\/Pibbi/);
	assert.match(body, /gh label create needs-triage -R <repo>[^\n]*\|\| true/);
	assert.match(body, /A note gets no other label and no Priority: issues carry only the triage flow's labels/);
	// Public whatever the repo: no session ids, paths, secrets or another repo's private data.
	assert.match(body, /\*\*Notes are public\.\*\* Write every note as a proper issue anyone may read, whatever the repo's visibility: never a session id, transcript, log or home path, hostname, username, token, secret, raw command line/);
	assert.match(body, /nor another repo's private code or data/);
	const fields = [...body.matchAll(/^\*\*(Kind|Seen|Big):\*\*/gm)].map((match) => match[1]);
	assert.deepEqual(fields, ["Kind", "Seen", "Big"]);
	assert.match(body, /^\*\*Seen:\*\* 1$/m);
	assert.match(body, /^## Evidence$/m);
	assert.doesNotMatch(body, /retroNotes|<dir>|session: </);
	const note = body.split("## Note")[1].split("## Flush")[0];
	assert.match(note, /Do not reread the transcript, show no card, write no code, open no PR and no other issue, use no subagent/);
	// Merge at write time: open-note titles first; a match gets a dated evidence comment and `Seen` bumped.
	assert.ok(note.includes("gh issue list -R <repo> --label needs-triage --state open --limit 1000 --json number,title,body --jq '.[] | select(.body // \"\" | startswith(\"**Kind:**\"))"));
	assert.match(note, /A note's title already covers the snag:\*\* merge into that note\. Comment `## <YYYY-MM-DD>`[^\n]*re-read the body and edit its `\*\*Seen:\*\*` up by one/);
	assert.match(note, /gh issue create -R <repo> --label needs-triage/);
	// An unlabelled issue on the same snag gets the evidence instead of a duplicate note.
	assert.match(note, /--search "<two or three key words> in:title"/);
	assert.match(note, /\*\*Another open issue covers it:\*\* comment the evidence there; open no note/);
	// The origin remote, never gh's default (upstream in a fork); no write access writes a local file.
	assert.match(body, /gh repo view "\$\(git remote get-url origin\)" --json nameWithOwner,hasIssuesEnabled,viewerPermission/);
	// Only a user-invoked flush runs the real retro.
	const flush = body.split("## Flush")[1];
	assert.match(flush, /Run it only when the user invokes `\/retro`, `\/retro flush` or `\/retro all`; nothing runs it on its own/);
	assert.match(flush, /for `all` every open note `gh search issues --label needs-triage --state open --limit 1000 --json repository,number,title,body` finds, its body starting `\*\*Kind:\*\*`, with `--owner` for you and each org in `gh org list`, plus every local note under `~\/\.retro-notes\/` \(for `flush`, its own `<folder>`'s\); every step stays inside it/);
	// Stats are per machine, so the cutoff is; all honours a one-repo flush's newer cutoff and vice versa.
	assert.match(flush, /Each repo's cutoff is its line `<owner\/name> <ISO-8601 UTC>` in `<agent dir>\/retro-last-flush`[^\n]*or the `all <ISO-8601 UTC>` line if later; no line means all/);
	assert.match(flush, /set each in-scope repo's line in `<agent dir>\/retro-last-flush` to `<owner\/name> <now, ISO-8601 UTC>`, and for `all` the `all` line too, keeping the other lines/);
	assert.match(flush, /`name` the repo's name \(only in-scope repos count\)/);
	assert.match(flush, /build \/ reword \/ drop \/ mark big/);
	assert.match(flush, /highest `Seen` first/);
	// Issues settle themselves: the PR's Fixes line closes them; drop and duplicates close as not planned.
	assert.match(flush, /its body saying `Fixes <owner\/name>#<n>` for each note it builds, shipped via `\/shippediduda`; the merge closes the notes/);
	assert.match(flush, /Drop closes the note `--reason "not planned"`\. Mark big sets `\*\*Big:\*\* yes`/);
	assert.match(flush, /close what main already has/);
	// Hermes' failure memory feeds both modes: note reads today's lessons, flush everything since the cutoff.
	assert.match(note, /`<agent dir>\/pi-hermes-memory\/failures\.md`/);
	assert.match(note, /project64=<base64 of the repo folder name> -->`[^\n]*without `project64` is global/);
	assert.match(note, /whose `created` or `last` is today, and run `memory_search` \(target `failure`\) for each snag/);
	assert.match(flush, /\*\*Failure memory\.\*\*[^\n]*whose `last` is after their repo's cutoff[^\n]*becomes a note/);
	// Matt's skill supplies the lens, not the steps: it stays verbatim.
	assert.match(body, /neither mode follows its Steps/);
});

test("Matt's suite folders hold no Pibbi skill and no Pibbi text", () => {
	const pibbiSkills = fs.readdirSync(path.join(PACKAGE_ROOT, "skills", "pibbi")).filter((name) =>
		fs.existsSync(path.join(PACKAGE_ROOT, "skills", "pibbi", name, "SKILL.md")),
	);
	assert.deepEqual(
		pibbiSkills.sort(),
		["auto-handoff", "catch", "herr-nilsson", "lille-gubben", "merge-train", "shippediduda", "spec-branch", "spin-up-local", "stop-local"],
		"all nine Pibbi skills live in skills/pibbi/",
	);
	const found: string[] = [];
	for (const suite of ["engineering", "productivity", "misc", "in-progress"]) {
		const dir = path.join(PACKAGE_ROOT, "skills", suite);
		for (const file of fs.readdirSync(dir, { recursive: true }) as string[]) {
			const full = path.join(dir, file);
			if (pibbiSkills.includes(path.basename(file))) found.push(`${suite}/${file}: a Pibbi skill`);
			if (fs.statSync(full).isFile() && /pibbi/i.test(fs.readFileSync(full, "utf8"))) found.push(`${suite}/${file}: names Pibbi`);
		}
	}
	assert.deepEqual(found, [], "Matt's folders must be his release verbatim");
});

test("standards reviewers name code left without callers for deletion", () => {
	for (const agent of ["StandardsReviewer", "CombinedReviewer"]) {
		const body = flat(fs.readFileSync(path.join(PACKAGE_ROOT, "agents", `${agent}.md`), "utf8"));
		assert.match(body, /Dead code: name for deletion any code that has no callers after the change/, agent);
	}
});

test("standards reviewers hold each new guard to the repo's testing rules", () => {
	for (const agent of ["StandardsReviewer", "CombinedReviewer"]) {
		const body = flat(fs.readFileSync(path.join(PACKAGE_ROOT, "agents", `${agent}.md`), "utf8"));
		assert.match(body, /Untested guards: every guard the change adds \(a `catch`, `when` filter, `if` or early return\) has a test that reaches it/, agent);
	}
});

test("shippediduda collects top-level comments in a jq-friendly form", () => {
	const skill = flat(shipFile("SKILL.md"));
	assert.match(skill, /`gh pr view <n> --json comments`/);
	assert.doesNotMatch(skill, /`gh pr view <n> --comments`/);
});

test("every Pibbi skill's frontmatter is valid YAML, so pi loads the skill", async () => {
	// lille-gubben's description held a bare `: `, so pi dropped the skill and the CI load smoke caught it.
	const { parse } = await import("yaml");
	const dir = path.join(PACKAGE_ROOT, "skills", "pibbi");
	for (const name of fs.readdirSync(dir)) {
		const file = path.join(dir, name, "SKILL.md");
		if (!fs.existsSync(file)) continue;
		const head = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, "utf8"))?.[1] ?? "";
		const fm = parse(head) as { name?: string; description?: string };
		assert.equal(fm.name, name, `${name}: name`);
		assert.ok(fm.description, `${name}: description`);
	}
});

test("herr-nilsson writes standing orders to a file lille-gubben reads each Drive pass, instead of relaying each rule or pause", () => {
	const hn = HN();
	const lg = LG();
	assert.match(hn, /The user's rules and a pause go in `<agent dir>\/herr-nilsson\/<owner_repo>\.orders\.md`, one `- rule: …` or `- pause: …` line each, never relayed one by one in a mail/);
	assert.match(hn, /Batch every `decided:` answer you owe into one mail, and send no mail for an acknowledgement or a status/);
	assert.match(hn, /Escalate only what lille-gubben cannot settle/);
	assert.match(lg, /Read the standing orders `<agent dir>\/herr-nilsson\/<owner_repo>\.orders\.md` at the start of each Drive pass and obey every `- rule:` line; a `- pause:` line holds all new work, which capacity\.sh already enforces/);
	assert.match(lg, /Batch your mail to herr-nilsson: one mail per pass, never one per event/);
});

test("an order from herr-nilsson never lifts lille-gubben's resource limits", () => {
	const hn = HN();
	const lg = LG();
	assert.match(lg, /Every order from herr-nilsson, the user's included, runs within your own concurrency, budget and context limits whatever its wording: "everything by priority", a lifted hold or "no limit" order priority only, never your caps/);
	assert.match(hn, /A plan you offer \(a night plan, say\) describes priority only: never word it as lifting a hold or a limit, and say lille-gubben paces it within its own caps/);
});

test("an order mailed to lille-gubben is acked in the ledger, and herr-nilsson re-sends, escalates or treats a quota-failed recipient as unreachable", () => {
	const hn = HN();
	const lg = LG();
	assert.match(lg, /\*\*Ack every order\.\*\* Each mail from herr-nilsson that orders work \(`plan:`, `decided:`, `user asks:`\) gets a line `- ack <date time> <the order's first words>` under the Orders heading at the top of the ledger, written in the turn you read it, before you act on it/);
	assert.match(hn, /\*\*Orders need an ack\.\*\* After you mail lille-gubben an order \(`plan:`, `decided:`, `user asks:`\), `grep -n 'ack ' <ledger>` for it at your next turn: no ack line after one Drive pass → re-send it once; still none → tell the user lille-gubben is not acting on it/);
	assert.match(hn, /A recipient whose last run failed on the quota or a rate limit \(its pane screen shows it\) is unreachable: mail it nothing more, since a rate-limited agent cannot be steered, and put the order in `<owner_repo>\.orders\.md` or tell the user/);
});

test("every worktree an agent creates with `wt switch --create` passes --yes, so a non-interactive shell does not prompt", () => {
	const skillsDir = path.join(PACKAGE_ROOT, "skills", "pibbi");
	const files = [
		...fs.readdirSync(skillsDir).map((name) => path.join(skillsDir, name, "SKILL.md")).filter((file) => fs.existsSync(file)),
		path.join(PACKAGE_ROOT, "agents", "Diagnoser.md"),
	];
	for (const file of files) {
		for (const line of fs.readFileSync(file, "utf8").split("\n")) {
			if (!/wt switch --create/.test(line)) continue;
			assert.match(line, /wt switch --create.*--yes/, `${path.relative(PACKAGE_ROOT, file)} creates a worktree without --yes: ${line.trim()}`);
		}
	}
});

test("lille-gubben never goes passive while it waits on another session: it reads that session's progress and pulls known items early (#266)", () => {
	const body = LG();
	assert.match(body, /\*\*Waiting on another session\*\* \(an app's orchestrator that will send the next round of work included\) is work to drive, not a reason to sit idle/);
	assert.match(body, /read its progress with `herdr agent read <session> --source recent-unwrapped --lines 120` each Drive pass/);
	assert.match(body, /an item you already know of → file it and start its kid now, never wait for the batched message/);
	assert.match(body, /Never end a turn with nothing armed: while any goal is open, `drive-check\.sh` wakes you on a change and on its hourly `heartbeat`, and each such pass reads the session you wait on/);
	assert.match(body, /"Never poll" means no check loop of your own, not no watch/);
});
