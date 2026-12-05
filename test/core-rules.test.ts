/**
 * Core rules in a subagent: pi-subagents marks every subagent prompt with `<active_agent name="…"/>`,
 * and a subagent carries only the rules about doing the work itself, not the ones about orchestrating it.
 */
import { test } from "node:test";
import { expect } from "./expect.ts";
import coreRules, { CORE_RULES, SUBAGENT_RULES } from "../extensions/core-rules.ts";

function run(customPrompt?: string): string[] {
	let handler: Function | undefined;
	coreRules({ getSettings: () => ({}), on: (_event, fn) => (handler = fn) });
	const options = { sections: { pibbi_one_slice: "stale copy" } as Record<string, string>, contextFiles: [], customPrompt };
	handler?.({ systemPromptOptions: options });
	return Object.keys(options.sections);
}

test("the main session carries every core rule", () => {
	expect(run().sort()).toEqual(CORE_RULES.map((rule) => rule.tag).sort());
});

test("a subagent carries only the rules about doing the work", () => {
	const tags = run('Parent.\n\n<active_agent name="general-purpose"/>\n\nTask.');
	expect(tags.sort()).toEqual(["pibbi_process_waits", "pibbi_smallest_change", "pibbi_user_input", "pibbi_worktree_changes"]);
	expect([...SUBAGENT_RULES].sort()).toEqual(["process-waits", "smallest-change", "user-input", "worktree-changes"]);
});

test("a custom system prompt without the subagent marker is the main session", () => {
	expect(run("My own SYSTEM.md.").length).toBe(CORE_RULES.length);
});
