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

test("/to-tickets is Matt's skill: no Pibbi template overrides it", () => {
	assert.ok(!prompts().has("to-tickets"), "prompts/to-tickets.md still ships");
});

/** herr-nilsson's skill: its core and the parts read when needed (#416). */
const HN_FILES = ["SKILL", "start", "mail", "work", "board", "orders"] as const;
/** One file of herr-nilsson's skill, or the whole skill. */
const HN = (...files: (typeof HN_FILES)[number][]) =>
	flat((files.length ? files : HN_FILES).map((f) => fs.readFileSync(new URL(`../skills/pibbi/herr-nilsson/${f}.md`, import.meta.url), "utf8")).join("\n"));

test("herr-nilsson's skill is a short core that points to each part with when to read it; every section named in brackets exists (#416)", () => {
	const dir = new URL("../skills/pibbi/herr-nilsson/", import.meta.url);
	const raw = (f: string) => fs.readFileSync(new URL(`${f}.md`, dir), "utf8");
	const headings = (f: string) => [...raw(f).matchAll(/^## (?:\d+\. )?(.+)$/gm)].map((m) => m[1]);
	assert.ok(Buffer.byteLength(raw("SKILL")) < 16_384, "the core, read after every compaction, stays short");
	const rows = [...raw("SKILL").matchAll(/^\| \[(\w+)\.md\]\(\.\/\1\.md\) \| (.+) \| (.+) \|$/gm)];
	assert.deepEqual(rows.map((r) => r[1]).sort(), HN_FILES.filter((f) => f !== "SKILL").sort());
	for (const [, file, when, sections] of rows) {
		assert.ok(when.length > 20, file);
		assert.deepEqual(sections.split(", "), headings(file), file);
		assert.ok(Buffer.byteLength(raw(file)) < 51_200 && raw(file).split("\n").length < 2000, `${file} fits in one read`);
	}
	const all = HN_FILES.flatMap(headings);
	assert.equal(new Set(all).size, all.length, "a section stands in one file");
	// The old single file's sections, all still there.
	for (const s of ["You delegate; you decide", "The org chart", "The user's asks", "Research lane", "Spec sessions", "Issues", "What starts", "Sessions' mail", "Roll call", "Standing orders", "One at a time", "Questions no session owns", "Start", "Layout", "Files", "From tingfinn", "Finish"]) assert.ok(all.includes(s), s);
	assert.match(HN("SKILL"), /\*\*When you start this session\*\*, read start\.md now/);
	assert.match(HN("orders"), /The archives\*\* are only searched \(`grep`\), never read whole/);
	assert.match(HN("orders"), /show them the whole draft in a card \(Questions no session owns\) before you `put` it/);
});

test("herr-nilsson holds tab one of the repo's workspace beside tingfinn; every working session has a work tab of its own", () => {
	const body = HN();
	assert.match(HN("start"), /your pane sits in the \*\*first tab\*\*, labelled `herr-nilsson-<repo>` whatever you are doing\. The tab holds two panes and nothing else: you on the left and \*\*tingfinn\*\* \(the board; program and pane share the name\) on the right at full height/);
	assert.match(HN("start"), /Your tab holds panes other than tingfinn → move each/);
	assert.doesNotMatch(body, /with only its \*\*dashboard pane\*\*|herdr pane rename "\$ov" dashboard|ratio 0\.6|One pane per tab|three panes/);
	assert.match(HN("start"), /`herdr pane move \$HERDR_PANE_ID --new-tab --workspace <ws> --label herr-nilsson-<repo> --no-focus`/);
	assert.match(HN("start"), /empty every tab ahead of yours/);
	assert.match(HN("start"), /`herdr tab rename <your tab> herr-nilsson-<repo>`/);
	assert.match(HN("start"), /\*\*The work tab\.\*\* Every other tab is one working session's: a spec session, an implementation session, an adopted session, a session for a question no session owns\. Its helpers \(a local env, say\) run as panes split off that tab, never in tabs of their own/);
});

test("herr-nilsson researches exploratory questions in its own lane; only implementable tickets and specs reach plan", () => {
	const body = HN();
	assert.match(HN("work"), /## Research lane/);
	assert.match(HN("work"), /An exploratory question \(is X worth doing, which of A or B\) is researched in your own flow, never labelled ready-for-agent/);
	assert.match(HN("work"), /Quick: one Explore or Researcher subagent of yours/);
	assert.match(HN("work"), /Big: a research session in a tab of its own, started with `start\.sh` as a spec session is \(Spec sessions; agent `research-<slug>`, label `research <slug>`, or `#<i> <short>` for a question from issue #<i>\) with the prompt `\/skill:research /);
	assert.match(HN("work"), /research result → decision card → ticket or spec → approved work/);
	// Research sessions asked the user in their own tab and blocked (Jobbi retro 2026-12-21, #357).
	assert.match(HN("work"), /`\/skill:research <the question, verbatim> — first run <mail> claim research-<slug>, your inbox\. A question that is the user's to decide you open as a card \(ask_user_question\) in your own tab, mailing herr-nilsson-<repo> \\`waiting: …\\` first\. Mail every other open question to herr-nilsson-<repo> via <mail> as \\`decide: <the question, its options, your recommendation>\\` and wait for its \\`decided: …\\`\. Write the findings file, then report/);
	assert.doesNotMatch(body, /no investigation, no issue/);
});

test("herr-nilsson is the user's PA and only orchestrator: sessions report straight to it, code runs the operations, and it does no work", () => {
	const body = HN();
	assert.match(HN("SKILL"), /You are the user's PA and their workspace: \*\*their way into the system\*\*, and its only standing orchestrator/);
	assert.match(HN("SKILL"), /\*\*spec sessions\*\* .*\*\*implementation sessions\*\* \(one spec or standalone ticket each, which the dispatcher starts from the work order\) and \*\*adopted sessions\*\*/);
	assert.match(HN("SKILL"), /the \*\*dispatcher\*\* starts approved work \(What starts\), restarts dead sessions, fills the project board and asks for missing Priorities once a day, the \*\*ready gate\*\* applies the merge mode, the \*\*merge train\*\* lands PRs, and \*\*tingfinn\*\*/);
	assert.match(HN("SKILL"), /\*\*You do no work yourself\*\*: no code, no grilling, no spec or ticket writing, no triage, no investigation of your own/);
	assert.match(HN("SKILL"), /\*\*executive decisions\*\*: anything granting authority \(production, publishing, deleting data, access, spending money\)/);
	assert.match(HN("SKILL"), /\*\*Sessions\*\* decide what is within their spec/);
	// Communication follows the org chart, with no level between herr-nilsson and the sessions.
	assert.match(HN("SKILL"), /The only message paths: user ↔ you ↔ sessions; plus user ↔ a session in its own tab \(a spec session, a card, a wizard\), where the user answers it directly; plus herr-nilsson ↔ herr-nilsson \(Peers\)\. Code sits beside the chart, not on it/);
	assert.match(HN("SKILL"), /\*\*Sessions never ping the user\*\*; a decision that is theirs a session opens as a card in its own tab and mails `waiting:`; tingfinn pings them about Waiting on you/);
	assert.doesNotMatch(body, /only channel|the one pane they talk to|head of operations|Drive pass|drive:/);
	// Questions are answered by herr-nilsson's own read-only subagent, never relayed (#292).
	assert.match(HN("SKILL"), /A question \(why, what, status\) is answered by you, never relayed to a session: from the ledger, the board .* else through one read-only subagent of your own, its type yours to pick: Explore for code and state, Diagnoser for why something is broken or slow, Researcher for external docs/);
	assert.match(HN("SKILL"), /goes to that session \*\*verbatim\*\*: `<mail> send <its inbox> 'from herr-nilsson: user asks: <their words, unchanged>'`/);
	assert.match(HN("SKILL"), /never reword, summarise or translate the ask/);
	// Some relays were rewritten, and herr-nilsson called the home line "office" (Jobbi retro 2026-12-21, #357).
	assert.match(HN("SKILL"), /Every relay of the user's words, an ask or an answer to a `decide:`, quotes them unchanged; never a paraphrase/);
	assert.match(HN("SKILL"), /Assert no fact you have not looked up, least of all about the user's network, machines or places \(what an IP is, whose line it is\): say what you saw and where, or ask/);
	assert.match(HN("mail"), /an ask about a session's work goes to that session verbatim, with the row as context; a question you answer \(The user's asks\)/);
	assert.doesNotMatch(body, /The user talks to the session in its pane|## Merge train|## Cleanup|nohup[^`]*merge-train\.sh/);
});

test("herr-nilsson only orchestrates and never blocks: long steps run in the background and mail him", () => {
	const body = HN();
	assert.match(HN("SKILL"), /\*\*You only orchestrate\.\*\* Light research goes to a background subagent of yours; anything larger goes to a new session/);
	assert.match(HN("SKILL"), /\*\*You never block\.\*\* .*refuses question cards, waiting on a subagent, and `edit`\/`write` outside `<agent dir>\/herr-nilsson\/`, and stops a bash command after 30 seconds/);
	assert.match(HN("start"), /Run `<skill dir>\/takeover\.sh herr-nilsson-<repo> <agent dir>\/herr-nilsson\/<owner_repo>` in the background \(You never block\)/);
	assert.match(HN("start"), /Run `<skill dir>\/\.\.\/\.\.\/\.\.\/tingfinn\/build\.sh` in the background \(You never block\)/);
	assert.match(HN("SKILL"), /`bg: <step> exit <code>, log <path>`/);
	assert.match(HN("SKILL"), /`--body-file -`/);
});

test("herr-nilsson's mail is decide, waiting, stuck, progress, withdraw and done from sessions, plus spec reports, the dispatcher's, the gate's and unowned train reports", () => {
	const body = HN();
	assert.match(HN("SKILL"), /From sessions, only `decide:` \(a question you can settle, with options and a recommendation\), `waiting:` \(something for the user: a card or steps in its tab, a verify round\).*`stuck:` .*`progress: <one line>` \(a ticket landed, its PR merged or its plan changed; no reply\), `withdraw q<n>:` \(a question it takes back\) and `done:` \(`done: spec #<n>: …` once its PR merged and its tab closed, `done: wizard <slug>: …`/);
	assert.match(HN("SKILL"), /From the dispatcher, a failed start or restart/);
	assert.match(HN("SKILL"), /From tingfinn, a problem of a tab or session \(Roll call\): `unaccounted tab …`, `tab … waits on the user …`, `not ready in Waiting on you …`, `idle …`, `agent gone …`, `finished …`, `stopped …`, `stuck …`, `undecided …`, `unread mail …`, and `incident: stalled …`/);
	assert.doesNotMatch(body, /new agent <name> in <tab>/);
	assert.match(HN("SKILL"), /From the ready gate, `decide q<n>: merge #N\?`/);
	assert.match(HN("SKILL"), /From the merge train, `merged #N`, `pulled #N` and `your turn #N` for a PR no session owns: its owner is you/);
	assert.match(HN("SKILL"), /`incident:` from anyone/);
	assert.match(HN("SKILL"), /Routine events \(merges, starts, restarts, cleanups\) stay with the code and on the board; nobody mails them to you/);
	assert.match(HN("SKILL"), /\*\*You tell the user only what has CEO value\*\*/);
	assert.match(HN("mail"), /within your remit → decide, and mail back `<mail> send <its inbox> 'from herr-nilsson: decided q<n>: <answer>, because <reason>'`/);
	assert.match(HN("mail"), /on their yes run `<merge-train skill dir>\/ready-gate\.sh --yes <N>`/);
	assert.match(HN("mail"), /\*\*`done: …`\*\*: tell the user in a few lines, unasked\. Drop the item from `waiting`/);
	assert.match(HN("board"), /`done: wizard <slug>` reaches you: tell the user unasked that those steps are done/);
	assert.doesNotMatch(body, /`idle`|done: run|taking over: …` line|tells you the outcome/);
});

test("herr-nilsson starts one spec session per grilling, never grills itself, and lets its spec start by itself", () => {
	const body = HN();
	assert.match(HN("SKILL"), /\*\*You do no work yourself\*\*: no code, no grilling, no spec or ticket writing/);
	assert.match(HN("work"), /Grilling, the spec and its tickets happen in one \*\*spec session\*\* per topic, never in your pane, so no context is mixed\. One topic is one spec session; never reuse one for a second grilling/);
	assert.match(HN("work"), /<skill dir>\/start\.sh grill-<slug> <ws> "<label>" "\/skill:grill-with-docs <the user's topic, verbatim> \[source issue #<i>\] — then \/to-spec and \/to-tickets in this session\. When the tickets are published, report to herr-nilsson-<repo> via <mail>: \\`spec #<n> ready <url> \[source #<i>\]\\`\. Ask the user directly: this is their session\." <checkout>/);
	assert.match(HN("work"), /`<label>` is `#<i> <short>` \(1-3 words\) for an issue made a spec, else `grill <slug>`; the agent stays `grill-<slug>`/);
	assert.match(HN("work"), /`from grill-<slug>: spec #<n> ready <url> \[source #<i>\]` → copy the source's Priority \(Issues\); it then starts by itself \(What starts\)/);
	assert.match(HN("work"), /unsure → ask "close grill <slug>\?" \(Questions no session owns\)/);
	assert.match(HN("work"), /The dispatcher lists a live `grill-<slug>` on the board as a spec session/);
});

test("a grilled spec starts unasked, unless a standing order or `on-hold` keeps it; what stays the user's is listed", () => {
	const hn = HN();
	const work = HN("work");
	assert.match(work, /\*\*Approved work starts by itself\.\*\* An open issue is in line when it is labelled ready-for-agent, has its own or an inherited Priority \(a repo without a Priority field needs none\), is not labelled `on-hold`, has no open blocker and waits for no lock\. That is the permission to start: never ask for a yes/);
	assert.match(work, /\*\*Slots\*\* are all that limits what runs/);
	assert.match(work, /\*\*Order\.\*\* .*marked next, latest first.*Priority.*started work before new.*unblocks most.*oldest/);
	assert.match(work, /\*\*Locks\.\*\* A label `lock:<name>`/);
	assert.match(work, /`slots\.ts order`.*`slots\.ts status`/);
	assert.match(HN("orders"), /To hold one spec, add `- hold-spec: #<n> <why>`/);
	assert.match(HN("SKILL"), /production, money, access, deleting data, posting outside our repos \(publishing\), and changed scope/);
	for (const old of [/start spec #<n>\?/, /then ask whether to start/, /once the user says yes/, /before you ask to start it/]) assert.doesNotMatch(hn, old);
	assert.match(HN("work"), /\*\*Ready-for-agent issues are approved work\*\* \(the string `docs\/agents\/triage-labels\.md` maps the `triage` skill's roles to; `ready-for-agent` when the repo has no mapping\)/);
	assert.match(HN("work"), /\*\*You take the user through every other open issue\*\*, in cards \(Questions no session owns\): needs-triage, needs-info, ready-for-human, unlabelled/);
	assert.match(HN("work"), /\*\*Make it a spec\*\* → start a spec session for it/);
	assert.match(HN("work"), /`gh issue edit <n> --add-label ready-for-agent --remove-label needs-triage`\), an issue edit you make/);
	assert.match(HN("work"), /Your goal: everything the user wants done is ready-for-agent with a Priority/);
});

// A repo's issue-tracker doc may declare a Priority field and issue types (WeAreWorkadvisor/jobbi#3061).
test("herr-nilsson never asks for a Priority itself: the dispatcher's daily card does, and code orders by what the user set", () => {
	const hn = HN();
	assert.match(HN("work"), /\*\*Priority\*\*, only where the repo has a Priority field, on its issues or on its project board\. It is the user's call, and you never ask for it: the dispatcher asks once a day, in one card in a tab of its own/);
	assert.doesNotMatch(hn, /Priority question|a second question beside it/);
	assert.match(HN("work"), /`set --priority-at <HH:MM>`/);
	assert.match(HN("mail"), /run `<herr-nilsson skill dir>\/dispatch\.sh --list` in the repo's checkout \(it shows what would start\), show the user that list and ask one card: approve it\? The yes is the user's own, never yours: only after it, `dispatch\.sh --approve` there records it/);
	assert.match(HN("work"), /When `spec #<n> ready <url> source #<i>` arrives, read issue `#<i>`'s Priority with the doc's read command and set the same on spec `#<n>`; no source, or the source unset → leave the spec unset, never a guess/);
	assert.match(HN("work"), /An issue made a spec goes into the kickoff as `source issue #<i>`/);
	assert.match(HN("work"), /Never set a Priority the user did not pick/);
});

test("the daily Priority card asks in cards of at most 12 questions, offers the repo's own values and leaving unset, and sets only the user's picks", () => {
	const card = fs.readFileSync(new URL("../skills/pibbi/herr-nilsson/priority-card.md", import.meta.url), "utf8").replace(/\s+/g, " ");
	assert.match(card, /one of the field's `options` and no other, or "leave unset", with a reason/);
	assert.match(card, /at most 12 questions of 2-4 options per call/);
	assert.match(card, /\*\*One question per recommended value\*\*/);
	assert.match(card, /`Pick single ones out`/);
	assert.match(card, /"Leave unset" is always a choice/);
	assert.match(card, /Set only what the user picked; every other issue stays unset and is asked again tomorrow/);
	assert.doesNotMatch(card, /Urgent|High|Medium|\bLow\b/);
	// A field of the project board (the card file's `field.project`) is set on the issue's item there.
	assert.match(card, /`field.project`[^]*addProjectV2ItemById[^]*updateProjectV2ItemFieldValue/);
	assert.match(card, /setIssueFieldValue/);
});

test("/triage sets the issue type a repo maps a category role to, in place of a category label", () => {
	const body = prompts().get("triage")?.body ?? "";
	assert.match(body, /Use the `triage` skill: read its `SKILL\.md` and follow it\./);
	assert.match(body, /\*\*Category as issue type\.\*\* Where the repo's issue-tracker doc maps a category role to an issue type/);
	assert.match(body, /`forge issue edit <n> --type <type>` and apply no category label/);
	assert.match(body, /A role without a mapped type stays a label/);
});

test("a ticket without a Priority is not in line, and a session that finds new work files a ticket and does not start it", () => {
	const hn = HN();
	assert.match(HN("SKILL"), /New work it finds outside its spec it files as a ticket and does not start/);
	assert.match(prompts().get("implement-spec")!.body, /\*\*New work\.\*\* [^\n]*file a ticket \(`forge issue create --label needs-triage`, no parent, no Priority\)[^\n]*do not start it/);
});

test("to-spec, its tickets and retro notes leave Priority unset", () => {
	assert.match(prompts().get("to-spec")!.body, /\*\*Priority stays unset\.\*\* [^\n]*set none on the spec, nor on the tickets `to-tickets` writes from it/);
	assert.match(prompts().get("retro")!.body, /A note gets no other label and no Priority/);
});

test("herr-nilsson takes the user through their queue one item at a time and leaves the pinging to tingfinn", () => {
	const body = HN();
	assert.match(HN("board"), /## One at a time The user.s queue is the board.s \*\*Waiting on you\*\*, the decisions file.s `waiting`: a table in the order you keep, most important first/);
	assert.match(HN("board"), /\*\*Only what they can do now\.\*\* [^\n]*List it only once the tab has that question or prompt open/);
	assert.match(HN("mail"), /`not ready in Waiting on you: "<action>" …`: the user sees it dimmed, with nothing to do\. Answered already → drop it/);
	assert.match(HN("board"), /\*\*Ranked by blocked work\.\*\* [^\n]*Re-rank the whole list on every change to it/);
	assert.match(HN("board"), /`red` = the user holds up the release or other running work now; `yellow` = holds up something, not urgent; `grey` = holds up nothing/);
	assert.match(HN("board"), /\*\*When you mention an item, name only its tab\*\*/);
	assert.match(HN("board"), /\*\*Next item\*\* only after that one is resolved or the user says skip or later/);
	assert.match(HN("board"), /\*\*Nothing waits\*\* \(the queue is empty\) → take the user through the open issues that need them \(Issues\), once each time the queue empties/);
	assert.match(HN("board"), /needs-triage, needs-info, ready-for-human and unlabelled ones, and stale ready-for-agent ones \(open, held by no session on the board, and not in the queue\)/);
	assert.doesNotMatch(body, /⚑/);
	assert.match(HN("board"), /\*\*Never ping the user\*\* \(no `herdr notification show`\): tingfinn does, when an item appears on Waiting on you and again about the top one while it waits, sooner when it is `red`\. Never change herdr.s notification settings\./);
	assert.match(HN("board"), /The session that raised an item gets its answer directly, from its card or `a`; the item leaves `waiting` once you learn of it/);
	assert.doesNotMatch(body, /`ask:`|answered:/);
	assert.match(fs.readFileSync(new URL("../tingfinn/README.md", import.meta.url), "utf8"), /`tab`: the place to act/);
});

test("herr-nilsson starts tingfinn beside it with the merge train and the dispatcher, and no other orchestrator", () => {
	const body = HN();
	assert.match(HN("start"), /run `<skill dir>\/board-up\.sh \$HERDR_PANE_ID` from the repo's checkout, in the background/);
	assert.match(HN("start"), /Run `<skill dir>\/\.\.\/\.\.\/\.\.\/tingfinn\/build\.sh`/);
	assert.match(HN("start"), /A pane labelled `dashboard`, or one running `nilsson-dash` \(the old layout\), or a tingfinn without `--dispatch` → quit it first/);
	assert.doesNotMatch(body, /herdr agent start [a-z-]+-<repo>|direction down/);
	assert.ok(!fs.existsSync(new URL("../skills/pibbi/herr-nilsson/overview.sh", import.meta.url)), "overview.sh is retired");
});

test("herr-nilsson refuses a second herr-nilsson, stops an old train, moves an old ledger and takes over a run", () => {
	const body = HN();
	assert.match(HN("SKILL"), /^--- name: herr-nilsson /);
	assert.match(HN("SKILL"), /You are \*\*herr-nilsson\*\* for \*\*one repo\*\*/);
	assert.match(HN("SKILL"), /take on another only once `<skill dir>\/peers\.sh take <owner\/name> --as herr-nilsson-<repo>` exits 0/);
	assert.match(HN("SKILL"), /`peers\.sh drop` it \(same arguments\) when you give it up/);
	assert.match(HN("SKILL"), /Sessions in repos you do not hold are not yours/);
	// #456: which herr-nilsson has which repo is peers.sh's to say, old names included, before the rename.
	assert.match(HN("start"), /run `<skill dir>\/peers\.sh take <owner\/name> --as herr-nilsson-<repo>`/);
	assert.match(HN("start"), /exit 3 → refuse: tell the user on which machine and pane the herr-nilsson it names runs, and stop/i);
	assert.match(HN("start"), /`take` each again; one that exits 3 → `drop` it/);
	assert.doesNotMatch(HN("start"), /already shows an agent named/);
	assert.match(HN("start"), /`herdr agent rename \$HERDR_PANE_ID herr-nilsson-<repo>`/);
	assert.match(HN("start"), /shows `merge-train\.sh --notify herr-nilsson-<repo>`, `--notify hr-nilson-<repo>` or `--notify daddy-<repo>`\) → stop it/);
	assert.match(HN("start"), /A pane still running the old `nilson-dash` or `nilsson-dash` → quit it/);
	// tingfinn reads only the two board files, so the old ledger's board JSON is no longer moved.
	assert.match(HN("start"), /`mkdir -p <agent dir>\/herr-nilsson && mv <agent dir>\/hr-nilson\/<owner_repo>\.md <agent dir>\/herr-nilsson\/`\./);
	assert.doesNotMatch(body, /\.nilson\.json|mv [^`]*\.nilsson\.json/);
	// #342: the one-time takeover of a run from the old org; takeover.sh itself is driven by test/takeover.test.ts.
	assert.match(HN("start"), /\*\*Old org\.\*\* A run from before #333 \(`herdr agent list` shows `lille-gubben-<repo>`, or `<agent dir>\/herr-nilsson\/<owner_repo>\.nilsson\.json`, its single board JSON, exists\) is taken over once\. Run `<skill dir>\/takeover\.sh herr-nilsson-<repo> <agent dir>\/herr-nilsson\/<owner_repo>` in the background \(You never block\): it can take 10 minutes while lille-gubben finishes \(on a fresh run it prints nothing and does nothing\)/);
	assert.match(HN("start"), /prompts each live implementation session once to report to you \(`started by herr-nilsson-<repo>`\), claim its inbox and run the ready gate itself/);
	assert.match(HN("start"), /stop a background train with `--notify lille-gubben-<repo>` as under Old train; read the decisions file's old "plan" list/);
	assert.match(HN("start"), /rewrite the ledger slim \(Files\) from lille-gubben's, kept as `<owner_repo>\.pre-takeover\.md`\. Layout step 5 then replaces the old tingfinn, which lacks `--dispatch`/);
	assert.match(HN("start"), /or a tingfinn without `--dispatch` → quit it first \(`herdr pane send-keys <pane> ctrl\+c`, which quits without asking while PRs are queued/);
	assert.match(HN("start"), /One herdr workspace per device per repo, labelled `<repo>`/);
	assert.match(HN("start"), /\*\*Take over\.\*\* The ledger `<agent dir>\/herr-nilsson\/<owner_repo>\.md`/);
	assert.match(HN("start"), /tell the user in a few lines: taking over, N sessions, M PRs, K waiting/);
	assert.match(HN("start"), /\*\*Started by a handoff\*\* \(your kickoff says `started by a handoff`\) → take the merge mode and end goal from the ledger \(step 5\), and carry on without telling the user about a takeover/);
	assert.match(HN("start"), /Ask \(Questions no session owns, one card for both\), every herr-nilsson session but one a handoff started or one taking over a ledger that holds them: the merge mode, `all`, `safe-only` or `none`/);
	assert.match(HN("start"), /Write both into the decisions file \(`set --merge-mode <mode> --goal '<line>'`, Files\) and the ledger/);
	assert.match(HN("SKILL"), /Leave tingfinn running, and with it the train and the dispatcher/);
	assert.ok(!fs.existsSync(new URL("../skills/pibbi/hr-nilson", import.meta.url)), "the old skill folder is gone");
	assert.ok(!fs.existsSync(new URL("../nilson-dash", import.meta.url)), "the old dashboard folder is gone");
});

test("herr-nilsson claims an inbox, keeps a slim ledger, writes the decisions file keeping `t`'s merge mode, compacts instead of handing off, and routes tingfinn's keys", () => {
	const body = HN();
	assert.match(HN("start"), /\*\*Inbox\.\*\* `<mail> claim herr-nilsson-<repo>`, where `<mail>` is this skill's `mail\.sh` as an absolute path/);
	assert.match(HN("start"), /`herdr agent prompt` would type it into your pane's input field and send it along with whatever the user is writing there/);
	assert.doesNotMatch(body, /agent prompt herr-nilsson-<repo>/);
	assert.match(HN("SKILL"), /\*\*The ledger\*\* `<owner_repo>\.md`, yours alone: one page of what holds now, at most 8 KB, checked by code\. It holds the end goal, the merge mode with the date it was set, each session's address \(agent name, machine, tab, inbox\), each peer's name, machine, repos and inbox, and each decision taken that still matters \(who, what, why, date\)\. No per-session state log: live state is on the board/);
	assert.match(HN("SKILL"), /\*\*The decisions file\*\* `<owner_repo>\.decisions\.json` .*: `goal`, `merge_mode`, `waiting`, `upcoming`, `adopted`, `yours` \(the tabs the user marked theirs\) and `priority_at`\. \*\*Change it only with the board commands\*\* \(Board commands\), never by editing the file: they and tingfinn's `t` take turns on its lock, so nobody's change is lost/);
	assert.doesNotMatch(HN(), /sessions-max|`plan[` ]|capacity/);
	assert.doesNotMatch(HN("start"), /--capacity|`plan` commands/);
	for (const cmd of ["waiting add", "waiting done", "waiting move", "upcoming add", "upcoming drop", "adopted add", "adopted drop", "yours add", "yours drop", "set ["]) assert.ok(body.includes("`" + cmd), `the skill lacks ${cmd}`);
	assert.match(HN("work"), /To cancel work, on the user's word: before it starts, label it `on-hold`; once it has a session, close its issue \(and PR\)/);
	assert.match(HN("SKILL"), /\*\*The sessions file\*\* `<owner_repo>\.sessions\.json`: .* The dispatcher alone writes it; you read it/);
	assert.match(HN("SKILL"), /\*\*Context\.\*\* You have no handoff threshold: a long run compacts, at 150k tokens like every other session\. A compaction may drop this skill's text from your context: after one, re-read this file, the standing orders and the ledger, each in one `read`, before anything else \(Pibbi's inbox extension reminds you\), and nothing more/);
	assert.doesNotMatch(body, /past ~40k|\/handoff-to|auto-handoff/);
	assert.match(HN("mail"), /`user about <what> \(<row>\)`, then their words/);
	assert.match(HN("mail"), /`\(board message <n> from the user; answer on the board: <command>\)`/);
	assert.match(HN("mail"), /A reply never asks them for anything: what you need from them opens as a card or wizard in a tab/);
	assert.match(HN("mail"), /`user answers ▶ <tab>: <what>` then their answer \(`a`\)/);
	assert.match(HN("mail"), /`user: merge mode <mode> \(set in the decisions file\)` \(`t`\): tingfinn already wrote it into the decisions file, which the ready gate reads\. Note it with the date in the ledger; nothing to relay/);
	assert.match(HN("mail"), /`e` \(enqueue\) runs the ready gate with `--yes`; `x` \(dequeue\) turns auto-merge off and tells the PR's owner/);
	assert.ok(fs.statSync(new URL("../skills/pibbi/herr-nilsson/mail.sh", import.meta.url)).mode & 0o100, "mail.sh is executable");
	const schema = fs.readFileSync(new URL("../tingfinn/README.md", import.meta.url), "utf8");
	for (const key of ['"version": 1', '"goal"', '"merge_mode"', '"waiting"', '"adopted"', '"kids"', '"owners"', '"tab"', '"inbox"', '"role": "implementation"', '"role": "spec"']) assert.ok(schema.includes(key), `board files lack ${key}`);
	assert.match(schema, /\*\*The decisions file\*\* \(`<owner_repo>\.decisions\.json`\): herr-nilsson changes it with the board commands \(below\), and\ntingfinn's `t` sets its `merge_mode`/);
	assert.match(schema, /\*\*The sessions file\*\* \(`<owner_repo>\.sessions\.json`\): the dispatcher, and only the dispatcher, writes it/);
	assert.doesNotMatch(schema, /subagent <id>|"kind": "subagent"|\| `m` \|/);
	const handoff = flat(fs.readFileSync(new URL("../skills/pibbi/auto-handoff/SKILL.md", import.meta.url), "utf8"));
	assert.match(handoff, /after three failed attempts at one bug\. Anything else compacts on its own/);
	assert.doesNotMatch(handoff, /130k/);
	assert.match(handoff, /No such tool: call `enable_tools` for group `session`; still missing, call it again, end your turn, and call `handoff_session` when the prompt says the tools are ready\. Only if it is missing even then, or the result says none will come: tell the user to run `\/handoff-to <path>`\./);
	assert.match(handoff, /An implementation session reporting to herr-nilsson \(its kickoff says `started by the dispatcher for herr-nilsson-<repo>` or `started by herr-nilsson-<repo>`\): keep that kickoff line verbatim in the brief and start the focus with its `started by …` phrase, so Pibbi's inbox extension still knows the successor for one/);
});

test("herr-nilsson acts on tingfinn's tab and session problems: asks the user once to adopt or mark yours, never polls tabs (#353)", () => {
	const body = HN();
	assert.match(HN("mail"), /tingfinn owns the org's live state: every tab of the repo's workspace has an owner and a next action, and it mails you each problem until it is gone: again after 15 minutes, then every 30 .*Never poll, list or diff tabs yourself/);
	assert.match(HN("mail"), /`unaccounted tab "<label>"…`: a `research-<slug>` you started → add it to `adopted`; a `grill-<slug>` → nothing to do, the dispatcher lists it\. Otherwise ask once \(Questions no session owns\): adopt it, or mark it theirs\. Theirs → add its label to `yours` \(`yours add`\)/);
	assert.match(HN("mail"), /`idle <name> …`: with a PR open, mail it an `instruction:` to take the PR's next step \(its state is in the mail\)\. Without one, mail it what it does next, as an `instruction:`, or add what it waits on to `waiting` when the user can act on it now, else to `upcoming`/);
	assert.match(HN("mail"), /`tab "<label>" waits on the user …`: a `you:` tab or a blocked agent no `waiting` row names → add it to `waiting`/);
	assert.match(HN("mail"), /`agent gone from tab …`: restart its work or, when it is finished, close its row \(SKILL\.md, Rows by number\)/);
	assert.match(HN("mail"), /`finished <name> …`: once its work is merged, close its row \(SKILL\.md, Rows by number\); work the user dropped, or a tab with no row, `close` refuses: `herdr tab close <tab>`/);
	assert.doesNotMatch(HN("mail"), /finished, close the tab \(`herdr tab close/);
	assert.match(HN("mail"), /`stopped <name> …: on the error "<error>"`: mail it an `instruction:` to carry on/);
	assert.match(HN("mail"), /`stuck <name> …`: working with no progress/);
	assert.match(HN("mail"), /`undecided <name> …: "<question>"`: answer its `decide q<n>:` now/);
	assert.match(HN("mail"), /`unread mail for <name> …`: it is not working, yet its mail has waited 5 minutes.*Never type into its input field/);
	assert.match(HN("mail"), /`incident: stalled …`: work is ready, a slot is free and nothing started/);
	assert.match(HN("SKILL"), /its `digest since …` \(From tingfinn\)/);
	assert.match(HN("mail"), /`digest since <time>`, is no board message: .*For each item under `Did not move`, act now .* or record who or what it waits on: `upcoming add … --waits-for\|--after\|--gate`, .*`waiting add` when it is the user's/);
	assert.match(HN("mail"), /Only what `In short` in SKILL\.md \(You delegate; you decide\) names goes to the user; the rest you settle/);
	assert.match(HN("mail"), /herdr agent prompt <name> "From herr-nilsson-<repo>: you now report to herr-nilsson-<repo>\. First run <mail> claim <name>, your inbox; mail herr-nilsson only decide:, waiting:, stuck:, done: and progress: <one line> \(a ticket landed, its PR merged or its plan changed, nothing smaller\) with <mail> send herr-nilsson-<repo> 'from <name>: …'; where two instructions conflict the newest applies, else both, and if you had done part of the old one say so in a progress: mail; withdraw q<n>: <reason> takes back your question, and a withdrawn one has no answer, neither yes nor no; never close a question with keys sent to another pane; decide: is for what herr-nilsson can settle, and a decision that is the user's you open yourself as a card \(ask_user_question\) in your own tab, mailing waiting: first; never notify the user\. When your PR is ready, run <merge-train skill dir>\/ready-gate\.sh <pr> instead of merging/);
	assert.match(HN("mail"), /Then add it to `adopted` \(`adopted add`: `name`, `tab`/);
});

test("the board's Waiting list follows the decisions: herr-nilsson counts from the snapshot and checks a tab before it sends the user there", () => {
	assert.match(HN(), /Every count you tell the user \(waiting, workers, PRs\) comes from `<dash> snapshot`, never from memory/);
	assert.match(HN(), /\*\*Check the tab first\*\*: before naming the tab of an item, `herdr tab list` \(on its machine\) must show it/);
});

test("/implement adds only the published ticket, its worktree, resume, RESUME.md, testing skill, core-goal findings, seams, brief vs. ticket, narrowed proposal, checks and one review", () => {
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
		"Checks.",
		"One review.",
	]);
	assert.match(body, /acceptance criteria and test-plan scenarios \(the ticket's, else its parent spec's that it covers\) are the pre-agreed seams the `tdd` skill asks for/);
	assert.match(body, /proposing each in the same format: a `Tested through: <public interface>` line, then `given …, when …, then …` scenarios/);
	// A brief that silently overrode its ticket cost a review round (Pibbi #205).
	assert.match(body, /dispatch brief and the ticket disagree, settle which wins with whoever dispatched you before writing the first test/);
	// A narrowing only announced to herr-nilsson cost a gate round and a blocking question (Pibbi #231).
	assert.match(body, /settle it with whoever dispatched you before writing the first test: telling them is not settling it/);
	assert.match(body, /Skip the skill's `code-review` step when the branch ships through `verify_gate`/);
	assert.match(body, /Where `\.pi\/settings\.json` names `pibbi\.verifyGate\.targetedCheck`[^\n]*the tests of your piece[^\n]*in place of the skill's full suite/);
	assert.match(body, /The full check is the integration branch's/);
	assert.match(body, /Branch `<n>-<slug>`/);
	assert.match(body, /`forge issue view <n> --json url`/);
	// Sessions die mid-run (usage limits); state that lives only in context is lost.
	assert.match(body, /\*\*RESUME\.md\.\*\* Write `docs\/wip\/[^`]+\/RESUME\.md` right after creating the worktree/);
	assert.match(body, /`origin\/spec\/<spec-n>-…` when the ticket has a parent spec and that branch exists, else `origin\/main`/);
	// An investigate-only ticket's worktree held only RESUME.md and was removed unused (Jobbi #2393).
	assert.match(body, /ticket whose output is not a code change \(investigation, measurement, triage\): work read-only from the current checkout and create the branch and worktree at its first file change/);
	assert.match(body, /Until then the `RESUME\.md` state goes in your report to whoever dispatched you, or an issue comment, not a file/);
	assert.match(body, /A ticket that clearly changes code creates the worktree first/);
});

test("/implement-spec has no herdr modes, only spec gate, integration branch, resume, RESUME.md, footprint, committed red check, verify_gate, named locks, sequence and live steps, the focus rule and herr-nilsson's reporting line", () => {
	const prompt = prompts().get("implement-spec")!;
	const rules = [...prompt.body.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((match) => match[1]);
	assert.deepEqual(rules, ["Published spec only.", "A lone ticket.", "New work.", "Integration branch.", "Exists → resume.", "RESUME.md.", "Footprint.", "Never move the user's focus", "Implementer type.", "Red check, committed.", "One review, at the end.", "Started for herr-nilsson.", "Your PR to the end.", "Verify wizard.", "Verify round.", "User steps.", "Locks.", "Sequence and live steps.", "CI waits."]);
	assert.match(prompt.body.replace(/\s+/g, " "), /Given a published ticket with no parent spec, treat it as a one-ticket spec: the ticket is the spec and its only ticket/);
	assert.doesNotMatch(prompt.body, /capacity|one ticket subagent at a time/i);
	// The spec PR's CI wait is a background job whose mail wakes the session (Pibbi #319).
	assert.match(prompt.body.replace(/\s+/g, " "), /\*\*CI waits\.\*\* Wait for the spec PR's checks as `spec-branch` § 4 says: `ci-watch\.sh` in the background, then end your turn; its `ci #<pr>:` mail wakes you through Pibbi's nilsson-inbox extension \(without it, check in with `ci-watch\.sh --wait <pr>` in calls of at most 5 minutes\)\. Never a sleep or watch loop across turns\./);
	assert.doesNotMatch(prompt.body, /as wide as the machine allows/);
	// Communication follows the org chart: a session started for herr-nilsson never reaches past it to the user.
	const body = prompt.body.replace(/\s+/g, " ");
	assert.match(body, /A kickoff naming `herr-nilsson-<repo>` as your report target \(`started by the dispatcher for herr-nilsson-<repo>`, or herr-nilsson's own\) makes you its implementation session for this spec/);
	assert.match(body, /First read the standing orders file the kickoff names, if it exists: its rules bind you\. Then claim your inbox: `<mail> claim <your name>`, with `<mail>` the kickoff's absolute `mail\.sh` and `<your name>` your herdr agent name \(`spec<n>-owner`\)/);
	assert.match(body, /You mail herr-nilsson only `decide:`, `waiting:`, `stuck:`, `done:` and `progress: <one line>` when a ticket lands, the PR merges or the plan changes, and nothing smaller, as `<mail> send herr-nilsson-<repo> 'from <your name>: …'`: `decide: …` with the options and your recommendation, in place of every question the skill would put to the user that herr-nilsson can settle, open decisions included/);
	assert.match(body, /Never notify the user\./);
	assert.match(body, /Ticket subagents bring their questions back to you in their result; answer what is within the spec, pass the rest up/);
	// Jobbi's check:fast fails a RESUME.md with no ticket line under `## State`.
	assert.match(body, /Where the repo's check asks for it, a `## State` section with one line per ticket, e\.g\. `- In progress: #<t> \(tests written\)`/);
	// No handoff at a context size: a long session compacts.
	assert.doesNotMatch(body, /130k|a fresh `Implementer` takes that over/);
	assert.doesNotMatch(prompt.body, /ready #|cleaned #/);
	// No herdr mode question (the old `window`/`owner`/`subagents` modes); herdr appears only in the lifecycle's commands.
	assert.doesNotMatch(prompt.body, /`window`|`owner`|`subagents`|herdr mode|\bmode question/i);
	assert.equal(frontmatter(path.join(PACKAGE_ROOT, "prompts", "implement-spec.md"))["argument-hint"], "<spec>");
	assert.match(prompt.body, /`spec\/<n>-<slug>`[^\n]*from `origin\/main`[^\n]*own worktree[^\n]*based on the integration branch/);
	assert.match(prompt.body, /check which tickets are already merged, and pick up at the frontier/);
	// The board's `done` counts a landed ticket by its tick.
	assert.match(prompt.body, /At each ticket's merge, tick its line \(`- \[x\] #<ticket-n> …`\) in the spec PR's body, and keep those lines when rewriting it/);
	// Manifest and config tickets get a lasting invariant test, not a /tmp script that dies with the session.
	assert.match(prompt.body, /commit the failing check before the change[^\n]*manifests and config[^\n]*invariant test in the repo's own suite[^\n]*never a throwaway script/);
	// verify_gate replaces Matt's code-review step, named not numbered, and its report replaces code-review's on the PR.
	assert.match(prompt.body, /In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged/);
	assert.match(prompt.body, /one fresh `Implementer`, then call `verify_gate` again/);
	assert.match(prompt.body, /Each ticket runs its piece's tests and the targeted check[^\n]*the full check runs once, here/);
	assert.match(prompt.body, /mark the draft PR ready only for the state it said go ahead on/);
	assert.match(prompt.body, /merge again only on a conflict or when `main` touched the branch's own files/);
	assert.doesNotMatch(prompt.body, /reruns the checks/);
	assert.match(prompt.body, /[Ww]here the skill posts the code review's reports on the PR, post the gate's report instead/);
});

test("/implement-spec's session owns its PR: it runs the ready gate, waits on decided:, verifies, fixes a pull and cleans up after merged", () => {
	const body = flat(prompts().get("implement-spec")!.body);
	assert.match(body, /Once its CI is green \(CI waits\), read the standing orders again, then run the ready gate from the integration worktree, `<gate> <pr>` \(Pibbi's `skills\/pibbi\/merge-train\/ready-gate\.sh`; its outcomes and exit codes are in `merge-train` § The ready gate\)/);
	assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, "skills", "pibbi", "merge-train", "ready-gate.sh")), "the gate the prompt names exists");
	assert.match(flat(fs.readFileSync(path.join(PACKAGE_ROOT, "skills", "pibbi", "merge-train", "SKILL.md"), "utf8")), /### The ready gate/);
	assert.match(body, /`queued` \(exit 0\) → end your turn; the train reports back/);
	assert.match(body, /`not-ready` \(exit 1\) → fix what it names, then run the gate again/);
	assert.match(body, /`decide` \(exit 3\) → it mailed herr-nilsson `decide q<n>: merge #<pr>\?`; end your turn until `decided q<n>: …` arrives\. Yes → `<gate> --yes <pr>`/);
	assert.match(body, /`verify` \(exit 4\) → run your Verify round/);
	assert.match(body, /`held` \(exit 5\) → the standing orders hold a path it touches\. Ask the user on your card \(and `waiting:`\) whether to pass it/);
	assert.match(body, /`from merge-train \(<repo>\): pulled #<pr>: <reason>` → the branch is yours again: fix the reason, wait for CI, run the gate again/);
	assert.match(body, /`from merge-train \(<repo>\): merged #<pr>` → `wt remove -D` every worktree of the spec .*mail herr-nilsson `done: spec #<n>: <what shipped, in two lines; PR #<pr>; anything left>`, then close your work tab last, `herdr tab close <your tab>`: it ends you/);
	// The local env sits in a pane of the session's own tab, beside it, never below it (Jobbi retro 2026-12-21, #357); a wizard runs in the session (#406).
	assert.match(body, /\*\*Verify round\.\*\* When the gate says `verify`, the user checks the PR before it merges: its local env in panes split off your own tab, never in tabs of their own, its checks in a wizard you run in your own session/);
	assert.match(body, /\*\*User steps\.\*\* A step only the user can do .*? becomes a wizard you run with them in your own session/);
	// The mail for a stopped or resumed wizard gets an id of its own: without it on the wizard, no withdrawal reaches it.
	assert.match(body, /stopped at step <id> .*?pass it as `question` on that resume\./);
	assert.match(body, /and the same `waiting:`, whose id you set on the wizard \(`wizard_plan` op `question`\)\./);
	assert.doesNotMatch(body, /herdr tab create|herdr pane run|from wizard |exit 129|\.wizards|write_env|bash -n/);
	assert.match(body, /herdr pane split \$HERDR_PANE_ID --direction right /);
	assert.doesNotMatch(body, /--direction down/);
	// The verify wizard's goal, and its verdict: wizard_done's outcome.
	assert.match(body, /Call `wizard_start` with goal `verify spec <n>` and the brief file's text plus the URLs/);
	assert.match(body, /Set no step failed: that starts the fix flow, and a check that does not match is a reason to reject/);
	assert.match(body, /The last step asks the user to approve or reject with notes\. Call `wizard_done` with the outcome `verdict: approve` or `verdict: reject: <their notes, on one line>`/);
	assert.match(body, /`verdict: approve` → remove `needs-human` from the spec issue and the PR .*?run `<gate> --approved <change> <pr>` with the round's own id \(the approval is the merge-mode yes, not a yes past a hold; the gate keeps it, .*?exit 2 → fix the error it prints and run the same command again before anything else\).*?The gate says `verify` instead → the PR is not what they checked: keep the brief, stop the env and remove its worktree the same way, then start a fresh round from the new head/);
	assert.match(body, /`verdict: reject: <reason>` → the label stays; the reason is fix work/);
	assert.match(body, /\*\*No verdict\*\* \(the user stopped it\) → the env stays up/);
	assert.match(body, /<mail> send herr-nilsson-<repo> 'from <your name>: waiting: verify spec #<n> in tab <your tab's label>, <k> checks'/);
	assert.match(body, /<mail> send herr-nilsson-<repo> 'from <your name>: waiting: <k> steps in tab <your tab's label>: <each step and what it unblocks>'/);
	assert.match(body, /mail herr-nilsson `done: wizard <slug>: <what it unblocked>`/);
	// The session in charge acts on a failure unasked, and a stopped or orphaned wizard goes on from its saved plan (#402).
	assert.match(body, /You are in charge of it until it is done: first check every assumption you can without the user .*?Never hand them a bare script/);
	assert.match(body, /\*\*A step fails\*\* → act on it unasked/);
	assert.match(body, /\*\*The user stops it\*\*, not finished → .*?`wizard_start` with `resume: <slug>`.*?\*\*Taking over from a session that ended\*\*/);
});

test("no prompt wrapper refers to a step of Matt's skill by number", () => {
	for (const [name, prompt] of prompts()) {
		assert.doesNotMatch(prompt.body, /\bsteps? \d|\(\d\)|step's? #\d/i, `prompts/${name}.md numbers a skill step`);
	}
});

test("a spec the user verifies gets a verify wizard, and herr-nilsson takes the user to the session's tab; any spec can be flagged needs-human", () => {
	const spec = prompts().get("implement-spec")!.body.replace(/\s+/g, " ");
	assert.match(spec, /When the kickoff says `write a verify wizard`, or the spec issue is labelled `needs-human`: label the spec PR `needs-human` too/);
	assert.match(spec, /one step per acceptance criterion, from the spec, the tickets and the diff, nothing invented: .*?visual checks first/);
	assert.match(spec, /Show the local env's URLs before the first check/);
	const toSpec = prompts().get("to-spec")!.body.replace(/\s+/g, " ");
	assert.match(toSpec, /\*\*Needs a human to verify\?\*\* Before publishing, ask the user whether a human must verify the result before it merges; recommend yes for any UI, visual or user-facing behaviour change/);
	assert.match(toSpec, /`forge label create needs-human --color FBCA04 --description "Agents implement; a human verifies before merge"`/);
	const hn = HN();
	assert.match(HN("board"), /A `waiting: verify spec #<n> in tab <tab>, <k> checks` item is named the same way/);
	assert.match(HN("work"), /\*\*Needs a human to verify\*\* → the user can flag any spec for verification before it merges, at any time: `gh issue edit <n> --add-label needs-human`/);
});

test("/implement is internal to /implement-spec: only an implementation session starts it", () => {
	const prompt = prompts().get("implement")!;
	const body = prompt.body.replace(/\s+/g, " ");
	assert.match(body, /\*\*Internal to `\/implement-spec`\.\*\* Only an implementation session starts `\/implement`, handing one ticket to a ticket subagent \(the default, type `Implementer`\) or a ticket session\. Nothing else does: herr-nilsson, the dispatcher and spec sessions never start it; a standalone ticket goes through `\/implement-spec` as a one-ticket spec/);
	for (const name of ["herr-nilsson", "auto-handoff"]) {
		const skill = name === "herr-nilsson" ? HN() : fs.readFileSync(path.join(PACKAGE_ROOT, "skills", "pibbi", name, "SKILL.md"), "utf8");
		assert.doesNotMatch(skill, /\/implement <|\/implement`? \(one ticket\)/, `${name} starts /implement`);
	}
	assert.doesNotMatch(HN(), /grill-me/);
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

test("to-spec estimates each spec's Footprint on the cheap tier and compares it with the other open specs before publishing (#508)", () => {
	const body = prompts().get("to-spec")!.body;
	const footprint = /^- \*\*Footprint\.\*\*[^\n]*$/m.exec(body)?.[0] ?? "";
	assert.match(footprint, /one read-only `Explore` subagent on the cheap tier \(Haiku\)/);
	assert.match(footprint, /`## Footprint` section: features, GUI areas, configuration, infrastructure and likely files, those that apply/);
	assert.match(footprint, /the one place the spec names file paths/);
	assert.match(footprint, /A standalone ticket gets none/);
	assert.match(footprint, /Before the spec review, compare it \(\*\*Comparing footprints\*\*\)/);
	assert.ok(body.indexOf(footprint) < body.indexOf("**Spec review.**"), "the footprint is in the file the user reviews");

	const compare = /^- \*\*Comparing footprints\.\*\*[^\n]*$/m.exec(body)?.[0] ?? "";
	assert.match(compare, /every other open spec in the repo/);
	assert.match(compare, /without a footprint[^.]*a started one from the files changed on its branch and its open tickets, an unstarted one from its text/);
	assert.match(compare, /would have to redo each other's work/);
	assert.match(compare, /blocked-by link on only the tickets that collide, once `to-tickets` has made them, with the reason in a comment/);
	assert.match(compare, /A harmless overlap[^.]*is noted and nothing waits/);
	assert.match(
		compare,
		/the one whose result the other needs; else the one already started[^;]*; else the one first in the calculated order \(`slots\.ts order`[^)]*\)[^.]*\. Both started → herr-nilsson decides, with a reason/,
	);

	// A lock holds a whole spec, so an overlap the footprint orders must not also be locked.
	assert.match(body, /\*\*Locks\.\*\*[^\n]*A lock is only for what one spec at a time may use; other overlaps follow \*\*Comparing footprints\*\*/);
});

test("a spec's session compares its footprint again at its start and before a new area (#509)", () => {
	const body = prompts().get("implement-spec")!.body;
	const footprint = /^- \*\*Footprint\.\*\*[^\n]*$/m.exec(body)?.[0] ?? "";
	assert.match(footprint, /Before your first ticket[^.]*the other started specs/);
	assert.match(footprint, /\*\*Comparing footprints\*\* in Pibbi's `prompts\/to-spec\.md`/);
	assert.match(footprint, /set every link the section asks for that is missing/);
	assert.match(footprint, /a spec without a `## Footprint` section gets one first/);
	assert.match(footprint, /A lone ticket gets none and compares nothing/);
	// Two specs that start at once must not each wait for the other.
	assert.match(footprint, /you have not started[^.]*, nor has a spec with no ticket in flight or merged/);
	assert.match(footprint, /Before a ticket that touches an area the section does not list[^.]*add the area[^.]*compare again/);
	assert.match(footprint, /new files within a listed area do not count/);
	assert.match(footprint, /No overlap, or only a harmless one → carry on and mail nobody/);
	assert.match(footprint, /Overlap → build your other tickets first[^.]*`decide:`[^.]*recommendation/);

	const work = fs.readFileSync(new URL("../skills/pibbi/herr-nilsson/work.md", import.meta.url), "utf8");
	const rule = /^- \*\*Two specs, one area\.\*\*[^\n]*$/m.exec(work)?.[0] ?? "";
	assert.match(rule, /both have started, you decide who goes first/);
	assert.match(rule, /with the reason/);
});

test("to-spec keeps the spec body out of the feed and still asks before publishing", () => {
	const body = prompts().get("to-spec")!.body;
	assert.match(body, /Never print the spec body/);
	assert.match(body, /title and link only/);
	assert.match(body, /_Publish_ \(recommended\), _Open in editor_, _Change it_[^\n]*or _Cancel_/);
	const review = /^- \*\*Spec review\.\*\*[^\n]*$/m.exec(body)?.[0] ?? "";
	assert.match(review, /Never open an editor unasked/);
	assert.match(review, /short summary/);
	assert.ok(body.indexOf("Ask on one card") < body.indexOf("xdg-terminal-exec"), "the card comes before the editor");
	assert.match(body, /^ +- _Open in editor_ →[^\n]*the user's edits win\. Ask again/m);
	assert.match(body, /^ +- _Change it_ →[^\n]*make the change in the file and ask again/m);
	assert.match(body, /^ +- _Publish_ → publish the file exactly as it is then/m);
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
	assert.match(skill, /for i in 1 2 3 4 5 6; do forge api zen >\/dev\/null && break; \[ \$i -lt 6 \] && sleep 30; done/);
	// The CI wait is one background job (ci-watch.sh) whose mail wakes the session: no model turn polls CI (Pibbi #319).
	assert.match(skill, /Start it with `setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <n> >\/dev\/null 2>&1 &`\. In a herdr pane running Pibbi's nilsson-inbox extension, end your turn then: its `ci #<n>: green` or `ci #<n>: red \(exit <rc>\): <error>` mail wakes you/);
	// Without that wake the harness aborts a call past 5 minutes, so the watch still runs detached and the session checks in.
	assert.match(skill, /Without that extension's wake \(outside herdr, a subagent or headless run, whose pane's mail goes to its parent session, or a harness without the extension, such as one relying on `mail\.sh stop-hook`\), start it with `env -u HERDR_PANE_ID setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <n> >\/dev\/null 2>&1 &` instead, then check in with `<skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh --wait <n>` until it prints the exit code and gh's errors/);
	assert.match(skill, /The harness may abort a call past 5 minutes, so long waits run detached and you check in, in calls of at most 5 minutes/);
	assert.doesNotMatch(skill, /in the foreground|in one call with the longest timeout/);
	assert.doesNotMatch(skill + failures, /forge pr checks[^`]*2>&1/);
	assert.match(failures, /\*\*Network error\*\*[\s\S]{0,200}it is no CI result\. Rerun the reachability loop/);
	const specBranch = flat(fs.readFileSync(new URL("../skills/pibbi/spec-branch/SKILL.md", import.meta.url), "utf8"));
	assert.match(specBranch, /`setsid nohup <skill dir>\/\.\.\/herr-nilsson\/ci-watch\.sh <spec-pr> >\/dev\/null 2>&1 &`; in a herdr pane running Pibbi's nilsson-inbox extension, end your turn then: its `ci #<spec-pr>: …` mail wakes you\. Without that wake \(a subagent, outside herdr, another harness\), start it with `HERDR_PANE_ID` unset and check in with `ci-watch\.sh --wait <spec-pr>` in calls of at most 5 minutes, as `shippediduda` 8\.1 says/);
	assert.doesNotMatch(specBranch, /foreground/);
	// A ticket runs its tests and the targeted check; the full check runs once, on the spec branch, before the PR is ready.
	assert.match(specBranch, /Ticket tests plus the repo's targeted check \(`pibbi\.verifyGate\.targetedCheck`[^)]*; none named → affected lint, build and test\)\. The full check waits for § 4/);
	assert.match(specBranch, /merge `origin\/main` in, then call `verify_gate` until it says go ahead[^.]*\.[^.]*full check runs once, here[^.]*\. Push and `forge pr ready <spec-pr>` only the state it passed/);
	assert.match(specBranch, /merge again only on a conflict or when it touched the spec's files/);
	assert.doesNotMatch(specBranch, /--watch/);
	assert.match(specBranch, /`TLS handshake timeout` is GitHub unreachable, not a CI result/);
	// Loop bounds: 3rd failed round on one cause or 6th overall is a named blocker.
	assert.match(skill, /third failed round on one cause/);
	assert.match(skill, /sixth round overall/);
	assert.match(skill, /named blocker/);
	// One review round each: the local gate runs its reviewers once, the bot is never re-dispatched by hand.
	assert.match(skill, /\*\*Review is never a loop\*\*/);
	assert.match(skill, /Its reviewers read the whole branch once[\s\S]{0,120}later calls review only what changed since/);
	// The full check comes last: the gate is called on the state to be pushed, and picks the check.
	assert.match(flat(skill), /call the gate last: first make every edit[^.]*and, for a new PR or a draft green or auto will mark ready, merge `<default>` in/);
	assert.match(flat(skill), /Open or ready the PR only for the state it passed/);
	assert.match(flat(skill), /On an open PR every fix, and every merge that touched its files, passes the gate before its push; the gate picks the check/);
	assert.match(flat(skill), /run no checks of your own first/);
	assert.match(flat(skill), /after each fix, that check and a review of the fix[^.]*full check once on exactly what will be pushed/);
	assert.match(flat(skill), /strict group[^.]*full check in every round/);
	assert.match(flat(skill), /any check CI ran that the local one did not/);
	assert.match(flat(shipFile("FAILURES.md")), /fix locally, commit, pass step 4's gate, push/);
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

/** A scratch dir whose bin/ shadows `sleep` (records the seconds and returns at once) and, once written, `forge`. */
const scratch = (prefix: string) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const bin = path.join(root, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >>"${root}/slept"\n`, { mode: 0o755 });
	const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : "");
	return {
		root,
		env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
		forge: (body: string) => fs.writeFileSync(path.join(bin, "forge"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 }),
		read,
		slept: () => read("slept").split("\n").filter(Boolean).reduce((sum, n) => sum + Number(n), 0),
		reset: (...files: string[]) => files.forEach((f) => fs.rmSync(path.join(root, f), { force: true })),
		done: () => fs.rmSync(root, { recursive: true, force: true }),
	};
};

test("shippediduda's step 7 push cannot run when <default> touched the branch's files, and only the user overrides it (Pibbi #226)", () => {
	const push = shipSnippet("merge-tree --write-tree HEAD origin/<default>");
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
		const commit = (dir: string, file: string, text: string) => {
			fs.writeFileSync(path.join(dir, file), text);
			gitIn(dir, `add ${file}`);
			gitIn(dir, `commit -q -m ${file}`);
		};
		commit(work, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
		gitIn(work, "push -q origin HEAD:main");
		gitIn(work, "checkout -q -b feature");
		commit(work, "a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
		const moveMain = (file: string, text: string) => {
			gitIn(other, "pull -q origin main");
			commit(other, file, text);
			gitIn(other, "push -q origin HEAD:main");
		};
		const run = () => sh(work, push.replaceAll("<default>", "main"));
		const pushed = () => sh(work, "git ls-remote --heads origin feature").stdout.trim() !== "";
		moveMain("b.txt", "elsewhere\n");
		assert.equal(run().status, 0, "main moved outside the branch's files: no merge needed");
		assert.equal(pushed(), true);
		gitIn(work, "push -q origin --delete feature");
		moveMain("a.txt", "one\ntwo\nthree\nfour\nFIVE\n");
		assert.notEqual(run().status, 0, "main touched the branch's own file");
		assert.equal(pushed(), false, "nothing is pushed");
		gitIn(work, "merge -q --no-edit origin/main");
		assert.equal(run().status, 0, "the gated push succeeds once main is merged");
		assert.equal(pushed(), true);
		gitIn(work, "push -q origin --delete feature");
		// A conflict with no file name in common: a file where the branch made a directory.
		fs.mkdirSync(path.join(work, "d"));
		commit(work, "d/x", "x\n");
		moveMain("d", "a file\n");
		assert.notEqual(run().status, 0, "a conflict blocks the push");
		assert.equal(pushed(), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shippediduda's push gate retries a fetch that fails with 'cannot lock ref' and gives up on any other error (Pibbi #324)", () => {
	const push = shipSnippet("merge-tree --write-tree HEAD origin/<default>").replaceAll("<default>", "main");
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
	assert.match(flat(shipFile("SKILL.md")), /exits 0, the merge touched this PR's own files: pass step 4's gate again/);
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

test("shippediduda's reachability loop exits zero once the forge answers and non-zero after the sixth miss", () => {
	const loop = shipSnippet("forge api zen");
	const s = scratch("ship-zen-");
	try {
		s.forge(`n=$(( $(cat "${s.root}/calls" 2>/dev/null || echo 0) + 1 )); echo $n >"${s.root}/calls"; [ $n -ge "$(cat "${s.root}/answer-at")" ]`);
		const once = (answerAt: number) => {
			s.reset("calls", "slept");
			fs.writeFileSync(path.join(s.root, "answer-at"), String(answerAt));
			return [sh(s.root, loop, s.env).status, Number(s.read("calls")), s.slept()];
		};
		assert.deepEqual(once(3), [0, 3, 60], "[exit, forge calls, seconds slept] when the third try answers");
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
	const check = skill.slice(skill.indexOf("**Overlap check**"), skill.indexOf("`forge pr create`"));
	assert.ok(skill.indexOf("**Overlap check**") > 0 && check.length > 0, "the overlap check comes before forge pr create");
	assert.match(check, /git diff --name-only origin\/<default>\.\.\.HEAD/);
	assert.match(check, /forge pr list --state open [^`]*--json number,title,headRefName,files/);
	assert.match(check, /forge pr list --state merged [^`]*--search "merged:>=[^`]*--json number,title,files,mergeCommit`/);
	// A PR merged before the branch forked is work it builds on; the fork point ignores later merges of <default>.
	assert.match(check, /A PR counts when this fails: `git merge-base --is-ancestor <mergeCommit\.oid> "\$\(git rev-list --first-parent HEAD --not origin\/<default> \| tail -1\)\^"`/);
	assert.match(check, /this branch's own PR/);
	assert.match(check, /`CHANGELOG\.md` and lockfiles/);
	// A shared file alone is not a blocker (#205): compare its hunks; same file, other section is a note.
	assert.doesNotMatch(check, /Any file in common is a blocker/);
	assert.match(check, /git diff -U0 origin\/<default>\.\.\.HEAD -- <file>/);
	assert.match(check, /forge pr diff <n>/);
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
	assert.match(skill, /forge label list/);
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
	assert.match(flush, /Run it only when the user invokes `\/retro`, `\/retro flush` or `\/retro all`; nothing else starts it, the automatic retro on new friction \(`scripts\/retro-check\.ts`\) included/);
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
	// Matt's skill supplies the lens, not the steps: only its pointer to writing-for-agents is patched.
	assert.match(body, /neither mode follows its Steps/);
});

test("Matt's suite folders hold no Pibbi skill and no Pibbi text", () => {
	const pibbiSkills = fs.readdirSync(path.join(PACKAGE_ROOT, "skills", "pibbi")).filter((name) =>
		fs.existsSync(path.join(PACKAGE_ROOT, "skills", "pibbi", name, "SKILL.md")),
	);
	assert.deepEqual(
		pibbiSkills.sort(),
		["auto-handoff", "catch", "herr-nilsson", "merge-train", "shippediduda", "spec-branch", "spin-up-local", "stop-local"],
		"all eight Pibbi skills live in skills/pibbi/",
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
	assert.deepEqual(found, [], "Matt's folders must hold only his release and the patches THIRD-PARTY.md lists");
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
	assert.match(skill, /`forge pr view <n> --json comments`/);
	assert.doesNotMatch(skill, /`forge pr view <n> --comments`/);
});

test("every Pibbi skill's frontmatter is valid YAML, so pi loads the skill", async () => {
	// A Pibbi skill's description once held a bare `: `, so pi dropped the skill and the CI load smoke caught it.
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

test("herr-nilsson writes standing orders to a file the dispatcher holds on, instead of relaying each rule or pause", () => {
	const hn = HN();
	assert.match(HN("orders"), /The user's rules and a pause go in `<agent dir>\/herr-nilsson\/<owner_repo>\.orders\.md`, one `- rule: …` or `- pause: …` line each, never relayed one by one in a mail/);
	assert.match(HN("orders"), /You are its only writer: the dispatcher starts no new work while a `- pause:` line stands/);
	assert.match(HN("mail"), /Batch every `decided` you owe a session into one mail, each under its own id/);
	assert.match(HN("mail"), /Send no mail for an acknowledgement or a status/);
});

test("herr-nilsson marks an item next with the command tingfinn's n runs", () => {
	assert.match(HN("SKILL"), /To put one item first in the calculated work order, as tingfinn's `n` does \(only when you see a reason\): `<skill dir>\/\.\.\/\.\.\/\.\.\/scripts\/slots\.ts next <issue> --repo <owner\/name>` \(`unnext` takes the mark off\)/);
});

test("nothing herr-nilsson orders passes a hold, and a quota-failed session is unreachable", () => {
	const hn = HN();
	assert.match(HN("SKILL"), /Slots, locks, blockers, holds and pauses are code's: nothing you order passes them/);
	assert.match(HN("mail"), /A session whose last run failed on the quota or a rate limit \(its pane screen shows it\) is unreachable: mail it nothing more, since a rate-limited agent cannot be steered, and put the order in `<owner_repo>\.orders\.md` or tell the user/);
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

test("a question for the user opens in the tab of the session that owns the work, never herr-nilsson's (#422)", () => {
	const body = HN();
	assert.match(HN("SKILL"), /\*\*No question for the user sits in your tab or your chat\.\*\*/);
	assert.match(HN("work"), /## Questions no session owns/);
	for (const q of ["merge mode", "end goal", "ready-gate merge", "unknown tab", "research result"]) {
		assert.match(body.split("## Questions no session owns")[1].split(" ## ")[0], new RegExp(q), q);
	}
	assert.match(HN("work"), /agent `ask-<slug>`, label `ask <slug>`/);
	assert.match(HN("work"), /then close this tab/);
	assert.match(HN("mail"), /send it back: `from herr-nilsson: ask the user q<n>: /);
	assert.match(HN("board"), /name only its tab/);
	assert.doesNotMatch(body, /⚑|names your own tab|your own tab counts|Present only number 1/);
	assert.match(HN("board"), /your own tab is refused/);
	const spec = flat(fs.readFileSync(new URL("../prompts/implement-spec.md", import.meta.url), "utf8"));
	assert.match(spec, /mail `waiting q<n>: <what> in tab <your tab's label>` \(`waiting:` when it has no id yet\) and then open the card \(`ask_user_question`\) in your own tab/);
	assert.match(spec, /`decide:` is for what herr-nilsson can settle/);
	assert.doesNotMatch(spec, /Never ask the user/);
});

test("specs, tickets and triage suggest named locks, and implement-spec takes them before a locked ticket (#443)", () => {
	const body = (name: string) => prompts().get(name)!.body;
	for (const name of ["to-spec", "triage"]) {
		assert.match(body(name), /\*\*Locks\.\*\*[^\n]*live system[^\n]*another open spec changes[^\n]*`lock:<name>`/, name);
	}
	assert.match(body("to-spec"), /\*\*Locks\.\*\*[^\n]*tickets `to-tickets` writes/);
	const locks = /^- \*\*Locks\.\*\*[^\n]*$/m.exec(body("implement-spec"))?.[0] ?? "";
	assert.match(locks, /slots\.ts take <ticket>[^\n]*slots\.ts tickets <spec>/);
	assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, "scripts/slots.ts")));
});

test("messages are few: a session is mailed only what it must act on, the user gets now, next and waiting on you", () => {
	assert.match(HN("SKILL"), /David → herr-nilsson → implementation session → ticket subagents: one session and one tab per spec, its tickets built by subagents on Sonnet 5\.6 that report only to it/);
	assert.match(HN("SKILL"), /Priority, order and resources across specs are yours/);
	assert.match(HN("SKILL"), /Mail a session only for an answer it waits for, its turn \(`instruction: you are next, because …`, the reason naming the link, lock or order that says so\), a changed order that alters its work now, or a real risk of losing work/);
	assert.match(HN("SKILL"), /No reminders, praise, status, "no reply needed" or broadcasts/);
	assert.match(HN("SKILL"), /Mail to a working session waits for its turn to end; only one starting `urgent:` or `incident:` arrives mid-work/);
	assert.match(HN("SKILL"), /Every message to them: now, next, waiting on you; each claim with a number or a link/);
	assert.match(HN("SKILL"), /Routine news is 1-3 lines/);
	assert.match(HN("SKILL"), /small reads, no pane dumps, one page of state/);
	assert.doesNotMatch(HN("orders"), /also mail to each running one/);
	const prompt = prompts().get("implement-spec")!.body.replace(/\s+/g, " ");
	assert.match(prompt, /`progress: <one line>` when a ticket lands, the PR merges or the plan changes, and nothing smaller/);
	assert.match(HN("mail"), /`progress: …`\*\*: send no reply; note it for the next status/);
	assert.match(prompt, /You may update your own spec's rows on the board.*and no others/);
	assert.match(prompt, /mail a ticket subagent only for an answer it waits for/i);
});

test("the rules say a question is withdrawn by mail, never closed with keys sent to another session's pane (#502)", () => {
	assert.match(HN("mail"), /Never close a question with keys sent to another session's pane .*withdraw it\./);
	assert.match(fs.readFileSync(new URL("../prompts/implement-spec.md", import.meta.url), "utf8"), /`withdraw q17: <reason>` takes a question back, both ways.*Never close a question with keys sent to another session's pane\./);
	for (const script of ["dispatch.sh", "takeover.sh"])
		assert.match(fs.readFileSync(new URL(`../skills/pibbi/herr-nilsson/${script}`, import.meta.url), "utf8"), /keys sent to another pane never close one;/);
});

test("a needed sequence is a link with its reason, and live steps look at blockers and locks first (#506)", () => {
	const body = prompts().get("implement-spec")!.body;
	assert.match(body, /\*\*Sequence and live steps\.\*\* [^\n]*sets? it at once: a blocked-by link, as \*\*Comparing footprints\*\* sets one/);
	assert.match(body, /An instruction may point to a link or merge order, never replaces it/);
	assert.match(body, /Right before a step on a live system, not only when you start the ticket[^\n]*`forge issue view <ticket> --json blockedBy`[^\n]*`slots\.ts take <ticket>`/);
});

test("herr-nilsson changes a sequence only after asking where its reason came from (#506)", () => {
	const work = HN("work");
	assert.match(work, /\*\*Sequence\.\*\* Whoever sees that one piece of work must come before another sets it at once[^.]*with its reason beside it/);
	assert.match(work, /ask the session the reason came from whether it still holds \(`instruction:`\)/);
	assert.match(work, /withdraw every card and wizard open on the old basis/);
	assert.match(work, /The new reason says what changed\./);
	assert.match(work, /cannot be confirmed → the sequence stands\./);
	assert.match(HN("SKILL"), /no issue or PR writing \(a blocked-by link and its reason excepted\)/);
	assert.match(HN("SKILL"), /set or change a sequence/);
	// An instruction may say that a session's turn has come, where a link, lock or order already says so.
	assert.match(HN("mail"), /may point to what a blocked-by link, lock or merge order already says, also that a session's turn has come; it never sets the sequence itself/);
	assert.doesNotMatch(HN("mail") + HN("orders"), /that it is next/);
	assert.match(HN("orders"), /code holds a later PR until its turn, so send no mail to set the order or to make a session wait/);
	assert.match(HN("SKILL"), /`instruction: you are next, because …`, the reason naming the link, lock or order that says so/);
	assert.match(HN("orders"), /a merge order or hold without one is reported/);
});

test("herr-nilsson, the implementation session and the wizard are told never to move the user's focus", () => {
	const wizard = flat(fs.readFileSync(path.join(PACKAGE_ROOT, "skills/engineering/wizard/SKILL.md"), "utf8"));
	for (const text of [HN("SKILL"), prompts().get("implement-spec")!.body, wizard]) assert.match(text, /Never move the user's focus.*name the tab/);
	assert.match(wizard, /takes the focus only when your own pane has it at that moment/);
});

test("herr-nilssons know their peers: the org chart path, the hello at start and what a peer is mailed (#480)", () => {
	assert.match(HN("SKILL"), /The only message paths: user ↔ you ↔ sessions;.*plus herr-nilsson ↔ herr-nilsson \(Peers\)/);
	assert.match(HN("SKILL"), /\*\*Peers\*\*.*Mail a peer only what changes its work: use of the shared machine, installs and restarts, open wizards, blockers\. No status, no acknowledgement\./);
	// #459: the guard refuses in every herdr pane, not only one with a mailbox.
	assert.match(HN("SKILL"), /In any herdr pane the guard refuses `herdr … focus` and `--focus`/);
	// A moved pane leaves HERDR_PANE_ID stale, so the listing names the caller.
	assert.match(HN("SKILL"), /\*\*Peers\*\*[^\n]*`<skill dir>\/peers\.sh list --as herr-nilsson-<repo>`/);
	assert.match(HN("SKILL"), /Before a Pibbi update by hand.*peers\.sh wizards.*ask the peers on that machine.*holds it until/);
	assert.match(HN("SKILL"), /From a peer: `hello: …` → record it in the ledger, send no reply; whether a wizard is open → answer, and mail it again once that one closes/);
	assert.match(HN("SKILL"), /each peer's name, machine, repos and inbox/);
	assert.match(HN("start"), /peers\.sh list --as herr-nilsson-<repo>.*into the ledger.*peers\.sh hello --as herr-nilsson-<repo>/);
});

test("the spec, ticket, triage and implement texts call the issue tracker through forge", () => {
	const texts = ["prompts/to-spec.md", "prompts/triage.md", "prompts/implement.md", "prompts/implement-spec.md", "skills/engineering/to-tickets/SKILL.md", "skills/engineering/triage/AGENT-BRIEF.md"];
	for (const file of texts) {
		const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
		assert.doesNotMatch(text, /`gh (issue (create|view|list)|label)\b/, file);
		assert.match(text, /`forge (issue|label) /, file);
	}
});

test("setup offers Gitea for a remote with a tea login and writes a tracker doc with what the GitHub one covers, and Priority", () => {
	const dir = "../skills/engineering/setup-matt-pocock-skills/";
	const read = (name: string) => fs.readFileSync(new URL(dir + name, import.meta.url), "utf8");
	const skill = read("SKILL.md");
	assert.match(skill, /`tea login list`[^\n]*propose Gitea/);
	assert.match(skill, /\[issue-tracker-gitea\.md\]\(\.\/issue-tracker-gitea\.md\)/);
	const doc = read("issue-tracker-gitea.md");
	const headings = (text: string) => text.match(/^## .+$/gm)!;
	for (const heading of headings(read("issue-tracker-github.md"))) assert.ok(headings(doc).includes(heading), heading);
	assert.ok(headings(doc).includes("## Priority"));
	for (const part of ["--parent <spec>", "--add-sub-issue", "--add-blocked-by", "--json subIssues,subIssuesSummary", "--add-label priority:high", "forge label create priority:urgent"]) assert.ok(doc.includes(part), part);
	assert.doesNotMatch(doc, /`gh /);
});

test("the ship, spec-branch and implement-spec texts call the forge through forge, without raw GraphQL", () => {
	for (const file of ["skills/pibbi/shippediduda/SKILL.md", "skills/pibbi/shippediduda/FAILURES.md", "skills/pibbi/shippediduda/CLEANUP.md", "skills/pibbi/spec-branch/SKILL.md", "prompts/implement-spec.md"]) {
		const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", file), "utf8");
		assert.doesNotMatch(text, /(^|[`( ;])gh (pr|issue|run|repo|label|api)\b|graphql|resolveReviewThread/m, file);
		assert.match(text, /`forge |\bforge (pr|api) /, file);
	}
});
