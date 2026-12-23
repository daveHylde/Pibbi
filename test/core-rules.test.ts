/**
 * Core rules in a subagent: pi-subagents marks every subagent prompt with `<active_agent name="…"/>`,
 * and a subagent carries only the rules about doing the work itself, not the ones about orchestrating it.
 */
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { expect } from "./expect.ts";
import coreRules, { CORE_RULES, disabledRuleGaps, dispatchTierLine, SUBAGENT_RULES } from "../extensions/core-rules.ts";

function runWith(customPrompt?: string, agentsMd?: string, settings: Record<string, unknown> = {}): Record<string, string> {
	let handler: Function | undefined;
	coreRules({ getSettings: () => settings, on: (_event, fn) => (handler = fn) });
	const contextFiles = agentsMd === undefined ? [] : [{ path: "/home/u/.pi/agent/AGENTS.md", content: agentsMd }];
	const options = { sections: { pibbi_one_slice: "stale copy" } as Record<string, string>, contextFiles, customPrompt };
	handler?.({ systemPromptOptions: options });
	return options.sections;
}

function run(customPrompt?: string): string[] {
	return Object.keys(runWith(customPrompt));
}

/** Rules every main session carries with default settings: all but the opt-in ones. */
const DEFAULT_RULES = CORE_RULES.filter((rule) => !rule.optIn);

/** The always-on rule context as the model sees it: every section wrapped in its tag. */
function rendered(): string {
	return Object.entries(runWith()).map(([tag, body]) => `<${tag}>\n${body}\n</${tag}>`).join("\n\n");
}

test("the rendered rule set carries the absorbed global rules", () => {
	const text = rendered();
	for (const phrase of [
		"Change repos only in a worktree on its own branch",
		"Wait only on processes you started",
		"ask-user",
		"Sitrep",
		"Scope a session to one ticket or vertical slice",
		"No abstraction, option or \"for later\" code",
		"ready-for-human",
	]) {
		expect(text.includes(phrase)).toBe(true);
	}
});

test("a usage-limit or rate-limit error stops the work: report the reset time, never retry", () => {
	const body = CORE_RULES.find((rule) => rule.id === "process-waits")?.body ?? "";
	expect(body.includes("usage-limit or rate-limit error (e.g. the 5-hour banner): stop at once")).toBe(true);
	expect(body.includes("report the reset time")).toBe(true);
	expect(body.includes("never retry or send \"continue\"")).toBe(true);
	// The one exception, named as the watch words it (tingfinn/internal/dash/fix.go).
	const fix = readFileSync(new URL("../tingfinn/internal/dash/fix.go", import.meta.url), "utf8");
	const resume = /resumeMessage = "(from tingfinn: usage limit reset), continue"/.exec(fix)?.[1];
	expect(body.includes(`resume only when the user, or a \`${resume}\` message, says so.`)).toBe(true);
	expect([...SUBAGENT_RULES].includes("process-waits")).toBe(true);
});

test("general-purpose subagents only make fully specified mechanical writes", () => {
	const body = CORE_RULES.find((rule) => rule.id === "main-thread-writes")?.body ?? "";
	expect(body.includes("General-purpose subagents only make small, fully specified mechanical writes")).toBe(true);
	expect(body.includes("open reading goes to Explore or Researcher")).toBe(true);
	expect(body.includes("tickets go to `Implementer`; one writer per change")).toBe(true);
});

test("a design still being shaped is finished in main first; one fresh agent builds it from the spec file, never a resumed fork (#281)", () => {
	const body = CORE_RULES.find((rule) => rule.id === "main-thread-writes")?.body ?? "";
	expect(body.includes("Finish a design still being shaped in main (one spec file) before building; then one fresh, non-fork agent gets only the spec path, never a resumed fork. A two-repo change: one agent builds the first repo, then ports it to the second. A mid-build requirement waits for the next batch unless it invalidates the current one.")).toBe(true);
});

test("➜ states where the session stands and suggests the agent's next step as a command, never a task for the user", () => {
	const body = CORE_RULES.find((rule) => rule.id === "output-style")?.body ?? "";
	expect(body.includes("➜ next action (who does what)")).toBe(false);
	expect(body.includes("➜ says where the session stands, then what you do next if told to go on, as a command the user could send")).toBe(true);
	expect(body.includes("Nothing left: end with `⚑ All done, delete session` instead")).toBe(true);
	expect(body.includes("never a user task")).toBe(true);
});

test("sitrep style ships a sample reply, since compaction drops the earlier replies the model would copy", () => {
	const body = CORE_RULES.find((rule) => rule.id === "output-style")?.body ?? "";
	expect(body.includes("Shape, whatever earlier replies did:\n✔ ")).toBe(true);
	expect(/\n➜ .+ — next \//.test(body)).toBe(true);
});

test("main runs the tests of the piece while working and leaves the check and review to the verify gate", () => {
	const body = CORE_RULES.find((rule) => rule.id === "main-thread-writes")?.body ?? "";
	expect(body.includes("Run the tests of the piece while working; the verify gate picks the check at ship and reviews, then each fix made after that.")).toBe(true);
	expect(body.includes("After code changes → Verifier")).toBe(false);
	for (const reviewer of ["Verifier", "CorrectnessReviewer", "SpecReviewer"]) {
		expect(body.includes(reviewer)).toBe(false);
	}
});

test("human-steps moves a ready-for-agent issue that turns human-only to ready-for-human", () => {
	const body = runWith().pibbi_human_steps;
	expect(body.includes("A `ready-for-agent` issue that turns human-only moves to `ready-for-human`")).toBe(true);
});

test("subagent dispatch names capability tiers instead of inheriting by default", () => {
	const body = runWith().pibbi_subagent_dispatch;
	expect(body.includes("Dispatch each subagent on the least capable tier that fits: cheap for routine work (status/CI checks, mail routing, codegen, renames, fixtures, Explore lookups, wizard runs), standard for tickets and fixes (`Implementer`, no `model`), strong for design, hard bugs and review.")).toBe(true);
	expect(body.includes("A tier the profile sets → pass its tier-line `provider/model` as `model`; unset → inherit the session's model and thinking.")).toBe(true);
	expect(body.includes("No other model pin unless the task demands that exact model, saying why")).toBe(true);
	expect(body.includes("leave `model:`/`thinking:` unset in copied agent definitions")).toBe(true);
	expect(body.includes("Tiers here")).toBe(false);
	expect(body.includes("without a model override")).toBe(false);
});

test("the dispatch rule lists each tier the active profile declares, with its model and thinking", () => {
	const work = (tiers: Record<string, unknown>) => ({
		pibbi: { profile: "work", profiles: { work: { provider: "relay", model: "big", thinkingLevel: "high", tiers } } },
	});
	const body = runWith(undefined, undefined, work({ cheap: { model: "small", thinkingLevel: "off" }, standard: { provider: "other", model: "mid" } })).pibbi_subagent_dispatch;
	expect(body.endsWith("\nTiers here: cheap `relay/small` (thinking off), standard `other/mid` (thinking high).")).toBe(true);
	expect(body.includes("strong `")).toBe(false);

	// A profile with no declared tier (or only an empty one) leaves the body as shipped.
	const shipped = runWith().pibbi_subagent_dispatch;
	expect(runWith(undefined, undefined, work({ strong: {} })).pibbi_subagent_dispatch).toBe(shipped);
	expect(runWith(undefined, undefined, { pibbi: { profile: "openai" } }).pibbi_subagent_dispatch).toBe(shipped);
	expect(dispatchTierLine({ name: "" })).toBe("");

	// A declared tier that resolves no provider (the profile names none) lists nothing for that tier.
	const providerless = { pibbi: { profile: "work", profiles: { work: { model: "big", tiers: { cheap: { model: "small" } } } } } };
	expect(runWith(undefined, undefined, providerless).pibbi_subagent_dispatch).toBe(shipped);
});

const RULES_LIMIT_BYTES = 6000;

test(`the always-on rule context stays under ${RULES_LIMIT_BYTES} B`, () => {
	expect(Buffer.byteLength(rendered(), "utf8") < RULES_LIMIT_BYTES).toBe(true);
});

test("the README states the same always-on byte limit as the test", () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\s+/g, " ");
	expect(readme.includes(`stay under ${RULES_LIMIT_BYTES} B of always-on context`)).toBe(true);
});

test("a rule whose marker is in AGENTS.md is not rendered twice", () => {
	const allOn = { pibbi: { retroNotes: true } };
	for (const rule of CORE_RULES) {
		const sections = runWith(undefined, `# My rules\n\n${rule.markers[0].toUpperCase()}: my own wording.\n`, allOn);
		expect(rule.tag in sections).toBe(false);
		expect(Object.keys(sections).length).toBe(CORE_RULES.length - 1);
	}
});

test("the main session carries every core rule but the opt-in ones", () => {
	expect(run().sort()).toEqual(DEFAULT_RULES.map((rule) => rule.tag).sort());
	expect(CORE_RULES.filter((rule) => rule.optIn).map((rule) => rule.id)).toEqual(["retro-notes"]);
});

test("the retro-notes rule ships only with pibbi.retroNotes set to true or an old { dir } object, never in a subagent", () => {
	const text = "When your goal is done, or before a handoff, sweep once with /retro note. Process improvements (rules, docs, checks, tooling) go to a retro note, never a side PR or another issue.";
	expect(CORE_RULES.find((rule) => rule.id === "retro-notes")?.body).toBe(text);
	expect("pibbi_retro_notes" in runWith()).toBe(false);
	for (const value of [false, "true", 1, ["dir"]]) {
		expect("pibbi_retro_notes" in runWith(undefined, undefined, { pibbi: { retroNotes: value } })).toBe(false);
	}
	const on = { pibbi: { retroNotes: true } };
	expect(runWith(undefined, undefined, on).pibbi_retro_notes).toBe(text);
	expect(runWith(undefined, undefined, { pibbi: { retroNotes: { dir: "~/notes" } } }).pibbi_retro_notes).toBe(text);
	expect("pibbi_retro_notes" in runWith('Parent.\n\n<active_agent name="general-purpose"/>\n\nTask.', undefined, on)).toBe(false);
	expect("pibbi_retro_notes" in runWith(undefined, undefined, { pibbi: { retroNotes: true, coreRules: { disabled: ["retro-notes"] } } })).toBe(false);
	// The rule names a command, never the flush: nothing flushes on its own.
	expect(text.includes("flush")).toBe(false);
});

test("every session checks what a live change deletes before it (#506)", () => {
	const body = CORE_RULES.find((rule) => rule.id === "live-changes")?.body ?? "";
	for (const part of [
		"Right before a live change, recheck blockers and locks, preview deletes and replacements (plan, diff, dry run); unnamed by ticket or instruction → stop, report. No preview → say so first.",
	])
		expect(body.includes(part)).toBe(true);
	expect(SUBAGENT_RULES.has("live-changes")).toBe(true);
});

test("a subagent carries only the rules about doing the work", () => {
	const tags = run('Parent.\n\n<active_agent name="general-purpose"/>\n\nTask.');
	expect(tags.sort()).toEqual(["pibbi_live", "pibbi_process_waits", "pibbi_smallest_change", "pibbi_user_input", "pibbi_worktree_changes"]);
	expect([...SUBAGENT_RULES].sort()).toEqual(["live-changes", "process-waits", "smallest-change", "user-input", "worktree-changes"]);
});

test("a custom system prompt without the subagent marker is the main session", () => {
	expect(run("My own SYSTEM.md.").length).toBe(DEFAULT_RULES.length);
});

test("a disabled rule the global AGENTS.md does not state is a gap; one it states is not", () => {
	const settings = { pibbi: { coreRules: { disabled: ["output-style"] } } };
	const gaps = disabledRuleGaps(settings, "# My rules\nBe nice.\n");
	expect(gaps.length).toBe(1);
	expect(gaps[0]).toContain("output-style");
	expect(disabledRuleGaps(settings, "# Output\nMilitary  sitrep for every\nmessage, please.\n")).toEqual([]);
	expect(disabledRuleGaps({}, "")).toEqual([]);
	// Disabled by tag counts the same.
	expect(disabledRuleGaps({ pibbi: { coreRules: { disabled: ["pibbi_output_style"] } } }, "").length).toBe(1);
	// An opt-in rule left off is off by design: disabling it too is no gap, unless the settings opt into it.
	expect(disabledRuleGaps({ pibbi: { coreRules: { disabled: ["retro-notes"] } } }, "")).toEqual([]);
	expect(disabledRuleGaps({ pibbi: { retroNotes: true, coreRules: { disabled: ["retro-notes"] } } }, "").length).toBe(1);
});

test("the question field asks for paragraphs, not one blob", async () => {
	const { QuestionSchema } = await import("../vendor/rpiv-ask-user-question/tool/types.ts");
	expect((QuestionSchema.properties.question as { description?: string }).description?.includes("one paragraph per idea, split by a blank line")).toBe(true);
});

test("a skill's markdown question format is asked as ask-user cards, in main sessions and subagents", () => {
	const userInput = CORE_RULES.find((rule) => rule.tag === "pibbi_user_input");
	expect(
		userInput?.body.includes(
			"Skill markdown question formats (grilling's `❓ Q1 … ➡️`): a card per question, title and body as question, reasoning as option description.",
		),
	).toBe(true);
	expect(SUBAGENT_RULES.has("user-input")).toBe(true);
	expect(run('Parent.\n\n<active_agent name="general-purpose"/>\n\nTask.')).toContain("pibbi_user_input");
});

test("every ask card is headed Q<n>: the user-input rule and the header field say so", async () => {
	const { QuestionSchema } = await import("../vendor/rpiv-ask-user-question/tool/types.ts");
	const userInput = CORE_RULES.find((rule) => rule.tag === "pibbi_user_input");
	expect(userInput?.body.includes("Head cards `Q<n>`, not titles")).toBe(true);
	expect((QuestionSchema.properties.header as { description?: string }).description?.includes("`Q<n>` (Q1, Q2 …), never a title")).toBe(true);
});

test("the user-input rule: a closed card decides nothing, comes back when the session would stop, and stays away after two closes", () => {
	const body = CORE_RULES.find((rule) => rule.tag === "pibbi_user_input")?.body ?? "";
	for (const part of [
		"A card closed unanswered is neither yes nor no: record no decision, do nothing needing the answer, do other work, reopen it when you would otherwise stop.",
		"What the user then writes comes first; re-ask only what is still open.",
		"Closed twice in a row: never reopen it unasked; list it as open (prose allowed) and mail `waiting:` if you report to herr-nilsson.",
	])
		expect(body.includes(part)).toBe(true);
});

test("the rules tell a session to take its mail before a live change, a delete or a deploy; a subagent is not told", () => {
	const line = "Before a live change, delete or deploy, `take` your mail.";
	expect(rendered().includes(line)).toBe(true);
	expect(Object.values(runWith('Parent.\n\n<active_agent name="general-purpose"/>\n\nTask.')).join("\n").includes(line)).toBe(false);
});
