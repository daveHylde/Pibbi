/**
 * Core rules: which sections a main session and a subagent carry, and the per-request
 * guarantee (#804) — before_provider_request puts back any enabled rule missing from
 * the text actually sent to the model, on the first request, after a provider switch
 * and after compaction, and warns the user.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect } from "./expect.ts";
import coreRules, { alreadyShipped, CORE_RULES, disabledRuleGaps, dispatchTierLine, SUBAGENT_RULES } from "../extensions/core-rules.ts";

/** Sample loaded skills, as event.systemPromptOptions.skills exposes them. */
const TEST_SKILLS = [
	{ name: "tdd", description: "Test-driven development", filePath: "/home/u/.pi/agent/skills/tdd/SKILL.md" },
	{ name: "grilling", description: "Stress-test a plan", filePath: "/home/u/.pi/agent/skills/grilling/SKILL.md" },
	{ name: "hidden", description: "Slash-only", filePath: "/home/u/.pi/agent/skills/hidden/SKILL.md", disableModelInvocation: true },
];

/** The skill list block as Pi renders it from TEST_SKILLS (disableModelInvocation filtered out). */
const TEST_SKILLS_BLOCK = [
	"The following skills provide specialized instructions for specific tasks.",
	"Read the full skill file when the task matches its description.",
	"When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.",
	"",
	"<available_skills>",
	"  <skill>",
	"    <name>tdd</name>",
	"    <description>Test-driven development</description>",
	"    <location>/home/u/.pi/agent/skills/tdd/SKILL.md</location>",
	"  </skill>",
	"  <skill>",
	"    <name>grilling</name>",
	"    <description>Stress-test a plan</description>",
	"    <location>/home/u/.pi/agent/skills/grilling/SKILL.md</location>",
	"  </skill>",
	"</available_skills>",
].join("\n");

function runWith(customPrompt?: string, agentsMd?: string, settings: Record<string, unknown> = {}): Record<string, string> {
	const handlers: Record<string, Function> = {};
	coreRules({ getSettings: () => settings, on: (event, fn) => (handlers[event] = fn) });
	const contextFiles = agentsMd === undefined ? [] : [{ path: "/home/u/.pi/agent/AGENTS.md", content: agentsMd }];
	const options = { sections: { pibbi_one_slice: "stale copy" } as Record<string, string>, contextFiles, customPrompt, skills: TEST_SKILLS };
	handlers["before_agent_start"]?.({ systemPromptOptions: options });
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

const RULES_LIMIT_BYTES = 6800;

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

test("the one-slice rule dedup matches every marker phrase", () => {
	const rule = CORE_RULES.find((r) => r.id === "one-slice")!;
	for (const marker of rule.markers) {
		const sections = runWith(undefined, `# My rules\n\n${marker.toUpperCase()}: my own wording.\n`);
		expect(rule.tag in sections).toBe(false);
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

test("with pibbi.retroNotes false nothing asks a session to file notes, and /retro still loads", async () => {
	const settings = { pibbi: { retroNotes: false } };
	expect("pibbi_retro_notes" in runWith(undefined, undefined, settings)).toBe(false);
	const dir = mkdtempSync(join(tmpdir(), "pibbi-retro-off-"));
	try {
		const loader = new DefaultResourceLoader({
			cwd: dir,
			agentDir: dir,
			settingsManager: SettingsManager.inMemory(settings as object),
			noExtensions: true,
			noSkills: true,
			noThemes: true,
			noContextFiles: true,
			additionalPromptTemplatePaths: [fileURLToPath(new URL("../prompts", import.meta.url))],
		});
		await loader.reload();
		expect(loader.getPrompts().prompts.some((prompt) => prompt.name === "retro")).toBe(true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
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

/** Fire before_agent_start (capturing the skill list) then before_provider_request, capturing warnings. */
function runProviderRequest(
	payload: Record<string, unknown>,
	settings: Record<string, unknown> = {},
	skills: unknown = TEST_SKILLS,
	api?: string,
): { payload: Record<string, unknown>; warnings: string[] } {
	const handlers: Record<string, Function> = {};
	const warnings: string[] = [];
	coreRules({ getSettings: () => settings, on: (event, fn) => (handlers[event] = fn) });
	// before_agent_start runs first in a real session and captures the loaded skills.
	handlers["before_agent_start"]?.({ systemPromptOptions: { sections: {}, skills } });
	const ctx = { ui: { notify: (message: string) => warnings.push(message) }, model: api === undefined ? undefined : { api } };
	handlers["before_provider_request"]?.({ payload }, ctx);
	return { payload, warnings };
}

/** The system text of a payload, across the serialized shapes, joined for marker checks. */
function systemTextOf(payload: Record<string, unknown>): string {
	const texts: string[] = [];
	const collect = (content: unknown): void => {
		if (typeof content === "string") texts.push(content);
		else if (Array.isArray(content))
			for (const block of content) {
				if (block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string")
					texts.push((block as { text: string }).text);
			}
	};
	collect(payload.system);
	const messages = (payload.messages ?? payload.input) as unknown[] | undefined;
	if (Array.isArray(messages))
		for (const message of messages) {
			if (!message || typeof message !== "object") continue;
			const role = (message as { role?: unknown }).role;
			if (role !== "system" && role !== "developer") continue;
			collect((message as { content?: unknown }).content);
		}
	return texts.join("\n");
}

/** A payload whose provider built its own system prompt: no Pibbi sections in it. */
function providerBuiltPayload(system: string): Record<string, unknown> {
	return { model: "stub", messages: [{ role: "system", content: system }, { role: "user", content: "hello" }] };
}

/** Every enabled rule rendered as sections, without the skill list. */
function rulesBody(): string {
	return Object.entries(runWith())
		.map(([tag, text]) => "<" + tag + ">\n" + text + "\n</" + tag + ">")
		.join("\n\n");
}

/** A payload carrying every enabled rule's markers and the skill list, as a conforming request has. */
function fullPayload(): Record<string, unknown> {
	return providerBuiltPayload(rulesBody() + "\n\n" + TEST_SKILLS_BLOCK);
}

/** Whether the normalized sent text carries the rule: its section tag or its body text. */
function carries(sent: string, rule: (typeof CORE_RULES)[number]): boolean {
	const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
	const text = norm(sent);
	if (text.includes(norm("<" + rule.tag + ">"))) return true;
	return text.includes(norm(rule.body));
}

test("before_provider_request: a payload missing an enabled rule gets it back and warns", () => {
	const { payload, warnings } = runProviderRequest(providerBuiltPayload("You are a coding assistant."));
	const sent = systemTextOf(payload);
	for (const rule of CORE_RULES.filter((r) => !r.optIn)) expect(carries(sent, rule)).toBe(true);
	expect(warnings.length).toBe(1);
	expect(warnings[0]).toContain("core-rules:");
	expect(warnings[0]).toContain("output-style");
});

test("before_provider_request: a payload already carrying every rule is left alone, no warning", () => {
	const { payload, warnings } = runProviderRequest(fullPayload());
	expect(warnings.length).toBe(0);
	expect(systemTextOf(payload)).toBe(systemTextOf(fullPayload()));
});

test("before_provider_request: a second pass over the restored payload does not inject twice", () => {
	const withSkills = providerBuiltPayload("You are a coding assistant.\n\n<available_skills>\n<name>tdd</name>\n</available_skills>");
	const first = runProviderRequest(withSkills);
	const second = runProviderRequest(first.payload);
	expect(second.warnings.length).toBe(0);
	const sent = systemTextOf(second.payload);
	for (const rule of CORE_RULES.filter((r) => !r.optIn)) {
		expect(sent.split("<" + rule.tag + ">").length - 1).toBe(1);
	}
});

test("before_provider_request: a disabled rule is not re-added", () => {
	const settings = { pibbi: { coreRules: { disabled: ["output-style"] } } };
	const { payload, warnings } = runProviderRequest(providerBuiltPayload("You are a coding assistant."), settings);
	const sent = systemTextOf(payload);
	const outputStyle = CORE_RULES.find((r) => r.id === "output-style")!;
	expect(carries(sent, outputStyle)).toBe(false);
	expect(warnings.length).toBe(1);
	expect(warnings[0]).not.toContain("output-style");
});

test("before_provider_request: an opt-in rule not opted in is not re-added; opted in and missing, it is", () => {
	const retro = CORE_RULES.find((r) => r.id === "retro-notes")!;
	const off = runProviderRequest(providerBuiltPayload("You are a coding assistant."));
	expect(carries(systemTextOf(off.payload), retro)).toBe(false);

	const on = runProviderRequest(providerBuiltPayload("You are a coding assistant."), { pibbi: { retroNotes: true } });
	expect(carries(systemTextOf(on.payload), retro)).toBe(true);
});

test("before_provider_request: a subagent payload gets only the subagent rules", () => {
	const subagentSystem = "Parent.\n\n<active_agent name=\"general-purpose\"/>\n\nTask.";
	const { payload } = runProviderRequest(providerBuiltPayload(subagentSystem));
	const sent = systemTextOf(payload);
	for (const rule of CORE_RULES) {
		if (SUBAGENT_RULES.has(rule.id)) expect(carries(sent, rule)).toBe(true);
		else expect(carries(sent, rule)).toBe(false);
	}
});

test("before_provider_request: core rules disabled entirely means no check, no warning", () => {
	const { payload, warnings } = runProviderRequest(providerBuiltPayload("You are a coding assistant."), {
		pibbi: { coreRules: { enabled: false } },
	});
	expect(warnings.length).toBe(0);
	expect(systemTextOf(payload)).toBe("You are a coding assistant.");
});

test("before_provider_request: a missing skill list is restored and warned about", () => {
	const { payload, warnings } = runProviderRequest(providerBuiltPayload(rulesBody()));
	const sent = systemTextOf(payload);
	expect(sent).toContain("<available_skills>");
	expect(sent).toContain("<name>tdd</name>");
	expect(sent).toContain("<name>grilling</name>");
	// disableModelInvocation skills stay out of the model-visible list.
	expect(sent).not.toContain("<name>hidden</name>");
	expect(warnings.length).toBe(1);
	expect(warnings[0]).toContain("skill list");
});

test("before_provider_request: a second pass does not duplicate the restored skill list", () => {
	const first = runProviderRequest(providerBuiltPayload("You are a coding assistant."));
	const sentFirst = systemTextOf(first.payload);
	expect(sentFirst).toContain("<available_skills>");
	const second = runProviderRequest(first.payload);
	expect(second.warnings.length).toBe(0);
	const sentSecond = systemTextOf(second.payload);
	expect(sentSecond.split("<available_skills>").length - 1).toBe(1);
});

test("before_provider_request: the warning names what was restored, never prompt contents", () => {
	const secret = "sk-proj-secret-key-12345";
	const { warnings } = runProviderRequest(providerBuiltPayload(`You are a coding assistant. API key: ${secret}`));
	expect(warnings.length).toBe(1);
	expect(warnings[0]).not.toContain(secret);
	expect(warnings[0]).not.toContain("You are a coding assistant");
	expect(warnings[0]).not.toContain("<available_skills>");
	expect(warnings[0]).not.toContain("<name>tdd</name>");
});

test("before_provider_request: a subagent payload gets no skill list re-added and no skill warning", () => {
	const subagentSystem = "Parent.\n\n<active_agent name=\"general-purpose\"/>\n\nTask.";
	const { payload, warnings } = runProviderRequest(providerBuiltPayload(subagentSystem));
	const sent = systemTextOf(payload);
	expect(sent).not.toContain("<available_skills>");
	expect(warnings.length).toBe(1);
	expect(warnings[0]).not.toContain("skill list");
});

test("before_provider_request: provider switch shape (system as block array) is restored too", () => {
	const payload: Record<string, unknown> = {
		model: "stub",
		system: [{ type: "text", text: "You are a coding assistant." }],
		messages: [{ role: "user", content: "hello" }],
	};
	const { warnings } = runProviderRequest(payload);
	expect(warnings.length).toBe(1);
	const sent = systemTextOf(payload);
	for (const rule of CORE_RULES.filter((r) => !r.optIn)) expect(carries(sent, rule)).toBe(true);
});

test("before_provider_request: after compaction (system text replaced by a summary) rules are restored", () => {
	const compacted = providerBuiltPayload(
		"## Goal\nImplement feature X.\n\n## Progress\n- [x] Started.\n\n<available_skills>\n<name>tdd</name>\n</available_skills>",
	);
	const { payload, warnings } = runProviderRequest(compacted);
	expect(warnings.length).toBe(1);
	const sent = systemTextOf(payload);
	for (const rule of CORE_RULES.filter((r) => !r.optIn)) expect(carries(sent, rule)).toBe(true);
	expect(sent).toContain("Implement feature X.");
});

test("before_provider_request: Google systemInstruction is restored, even when the field is absent", () => {
	for (const config of [{ systemInstruction: "You are a coding assistant." }, {}]) {
		const payload: Record<string, unknown> = {
			model: "stub",
			contents: [{ role: "user", parts: [{ text: "hello" }] }],
			config,
		};
		const { warnings } = runProviderRequest(payload);
		const instruction = (payload.config as { systemInstruction?: string }).systemInstruction;
		expect(warnings.length).toBe(1);
		expect(instruction).toContain("<pibbi_output_style>");
		expect(instruction).toContain("<available_skills>");
		expect(payload.contents).toEqual([{ role: "user", parts: [{ text: "hello" }] }]);
	}
});

test("before_provider_request: pi-messages context.messages is restored", () => {
	const payload: Record<string, unknown> = {
		model: "stub",
		context: {
			messages: [
				null,
				{ role: "user", content: "hello" },
				{ role: "system", content: [{ type: "text", text: "You are a coding assistant." }] },
			],
		},
		options: {},
	};
	const { warnings } = runProviderRequest(payload);
	const messages = (payload.context as { messages: Array<Record<string, unknown> | null> }).messages;
	const system = messages.find((message) => message?.role === "system")!;
	const content = system.content as Array<{ text?: string }>;
	expect(warnings.length).toBe(1);
	expect(content[0].text).toContain("<pibbi_output_style>");
	expect(content[0].text).toContain("<available_skills>");
});

/** Pi's own transcript as pi-messages sends it: the prompt is in the system message's sections. */
function sectionsPayload(sections: Record<string, string | null>): Record<string, unknown> {
	return { model: "stub", context: { messages: [{ role: "system", content: "", sections }, { role: "user", content: "hello" }] } };
}

test("before_provider_request: rules and skills in a message's sections count as sent", () => {
	const payload = sectionsPayload({ ...runWith(), skills: TEST_SKILLS_BLOCK, removed: null });
	const before = JSON.stringify(payload);
	expect(runProviderRequest(payload).warnings).toEqual([]);
	expect(JSON.stringify(payload)).toBe(before);
});

test("before_provider_request: a subagent marked in a message's sections gets only the subagent rules", () => {
	const payload = sectionsPayload({ agent: 'Parent.\n\n<active_agent name="general-purpose"/>' });
	runProviderRequest(payload);
	const sent = (payload.context as { messages: Array<{ content: string }> }).messages[0].content;
	for (const rule of CORE_RULES) expect(carries(sent, rule)).toBe(SUBAGENT_RULES.has(rule.id));
	expect(sent).not.toContain("<available_skills>");
});

test("before_provider_request: a rule the sent text states in the user's words is not re-added", () => {
	const rule = CORE_RULES.find((r) => r.id === "output-style")!;
	const stated = `My rules: ${rule.markers[0]}.`;
	const { payload, warnings } = runProviderRequest(providerBuiltPayload(stated));
	expect(carries(systemTextOf(payload), rule)).toBe(false);
	expect(warnings[0]).not.toContain("output-style");
	const off = runProviderRequest(providerBuiltPayload(stated), { pibbi: { coreRules: { dedup: false } } });
	expect(carries(systemTextOf(off.payload), rule)).toBe(true);
});

test("no rule's text holds another rule's marker, which would hide that the other is missing", () => {
	const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
	for (const rule of CORE_RULES)
		for (const other of CORE_RULES)
			if (rule !== other) expect(alreadyShipped(other, norm(rule.body))).toBe(false);
});

test("before_provider_request: an unset system field is filled, never a system message in messages", () => {
	const user = { role: "user", content: "hello" };
	const cases: Array<[Record<string, unknown>, string | undefined]> = [
		[{ model: "stub", system: undefined, messages: [] }, undefined], // a bridge provider
		[{ model: "stub", messages: [user] }, "anthropic-messages"],
		[{ modelId: "stub", system: undefined, messages: [user] }, "bedrock-converse-stream"],
	];
	for (const [payload, api] of cases) {
		const messages = structuredClone(payload.messages);
		const { warnings } = runProviderRequest(payload, {}, TEST_SKILLS, api);
		expect(warnings.length).toBe(1);
		expect(payload.messages).toEqual(messages);
		const sent = systemTextOf(payload);
		for (const rule of CORE_RULES.filter((r) => !r.optIn)) expect(carries(sent, rule)).toBe(true);
		expect(sent).toContain("<available_skills>");
		expect(runProviderRequest(payload, {}, TEST_SKILLS, api).warnings).toEqual([]);
		if ("modelId" in payload)
			for (const block of payload.system as object[]) expect(Object.keys(block)).toEqual(["text"]);
	}
});

test("before_provider_request: input fallback and developer messages are restored", () => {
	const payload: Record<string, unknown> = {
		model: "stub",
		input: [null, { role: "user", content: "hello" }, { role: "developer", content: "You are a coding assistant." }],
	};
	const { warnings } = runProviderRequest(payload);
	const input = payload.input as Array<Record<string, unknown> | null>;
	expect(warnings.length).toBe(1);
	expect(input[2]?.content).toContain("<pibbi_output_style>");
	expect(input[2]?.content).toContain("<available_skills>");
});

test("before_provider_request: a recognized payload with no system message gets one", () => {
	const payload: Record<string, unknown> = { model: "stub", messages: [{ role: "user", content: "hello" }] };
	const { warnings } = runProviderRequest(payload);
	const messages = payload.messages as Array<Record<string, unknown>>;
	expect(warnings.length).toBe(1);
	expect(messages.length).toBe(2);
	expect(messages[0].role).toBe("system");
	expect(messages[0].content).toContain("<pibbi_output_style>");
	expect(messages[0].content).toContain("<available_skills>");
	expect(messages[1]).toEqual({ role: "user", content: "hello" });
});

test("before_provider_request: unknown and malformed payloads are left alone without a warning", () => {
	for (const payload of [
		{ model: "stub", prompt: "hello" },
		{ model: "stub", system: 12345 },
		{
			model: "stub",
			messages: [
				{ role: "system", content: 12345 },
				{ role: "developer", content: null },
				{ role: "system", content: {} },
				{ role: "user", content: "hello" },
			],
		},
	]) {
		const before = JSON.stringify(payload);
		const { warnings } = runProviderRequest(payload);
		expect(warnings.length).toBe(0);
		expect(JSON.stringify(payload)).toBe(before);
	}
	for (const payload of [null, "bad", []]) {
		const { warnings } = runProviderRequest(payload as unknown as Record<string, unknown>);
		expect(warnings.length).toBe(0);
	}
});

test("before_provider_request: no readable or visible skills means no skill restoration", () => {
	const hidden = [{ name: "hidden", description: "Slash-only", filePath: "/hidden/SKILL.md", disableModelInvocation: true }];
	for (const skills of ["not-an-array", hidden]) {
		const { payload, warnings } = runProviderRequest(providerBuiltPayload(rulesBody()), {}, skills);
		expect(warnings.length).toBe(0);
		expect(systemTextOf(payload)).not.toContain("<available_skills>");
	}
});

test("before_provider_request: the dispatch rule restores the active profile tier line", () => {
	const settings = {
		pibbi: {
			profile: "work",
			profiles: {
				work: {
					provider: "relay",
					model: "big",
					thinkingLevel: "high",
					tiers: { cheap: { model: "small", thinkingLevel: "off" } },
				},
			},
		},
	};
	const first = runProviderRequest(providerBuiltPayload("You are a coding assistant."), settings);
	expect(systemTextOf(first.payload)).toContain("Tiers here: cheap `relay/small` (thinking off).");
	const second = runProviderRequest(first.payload, settings);
	expect(second.warnings.length).toBe(0);
});

test("the wizard-hands rule ships in the main session and not in a subagent", () => {
	const rule = CORE_RULES.find((r) => r.id === "wizard-hands");
	expect(rule).toBeDefined();
	expect(rule!.tag).toBe("pibbi_wizard_hands");
	expect(SUBAGENT_RULES.has("wizard-hands")).toBe(false);
	expect("pibbi_wizard_hands" in runWith()).toBe(true);
	expect("pibbi_wizard_hands" in runWith("Parent.\n\n<active_agent name=\"general-purpose\"/>\n\nTask.")).toBe(false);
	expect(rule!.markers.length > 0).toBe(true);
});


test("before_provider_request: a system block array with no text block gets a new one", () => {
	// extractSystemTexts finds text in the system message; appendToFirstSystemText
	// tries payload.system first, finds an array with no text block, and pushes one.
	const payload: Record<string, unknown> = {
		model: "stub",
		system: [{ type: "image", source: "data:..." }],
		messages: [
			{ role: "system", content: "You are a coding assistant." },
			{ role: "user", content: "hello" },
		],
	};
	const { warnings } = runProviderRequest(payload);
	expect(warnings.length).toBe(1);
	const system = payload.system as Array<{ type?: string; text?: string }>;
	expect(system.some((b) => typeof b.text === "string")).toBe(true);
});

test("before_provider_request: a non-text system field falls through to the messages", () => {
	// append returns undefined for a non-string, non-array system field, so the
	// injection lands in the system message instead.
	const payload: Record<string, unknown> = {
		model: "stub",
		system: 12345,
		messages: [
			{ role: "system", content: "You are a coding assistant." },
			{ role: "user", content: "hello" },
		],
	};
	const { warnings } = runProviderRequest(payload);
	expect(warnings.length).toBe(1);
	const messages = payload.messages as Array<{ role?: string; content?: unknown }>;
	const content = messages[0].content as string;
	expect(typeof content).toBe("string");
	expect(content.length > "You are a coding assistant.".length).toBe(true);
});
