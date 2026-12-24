/**
 * Core rules in a subagent: pi-subagents marks every subagent prompt with `<active_agent name="…"/>`,
 * and a subagent carries only the rules about doing the work itself, not the ones about orchestrating it.
 */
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

const RULES_LIMIT_BYTES = 6300;

test(`the always-on rule context stays under ${RULES_LIMIT_BYTES} B`, () => {
	expect(Buffer.byteLength(rendered(), "utf8") < RULES_LIMIT_BYTES).toBe(true);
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
