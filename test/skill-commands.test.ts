/**
 * Skill commands: every loaded skill answers to a bare `/name`, routed through
 * `/skill:name` so Pi expands it and roles refuse it exactly as before.
 *
 * The extension is driven through a stub host holding Pi's command list; the
 * role check runs the real roles extension on the forwarded text, since the
 * point is that the two compose without either knowing the other.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { loadRoles, setActiveRole } from "../extensions/role-config.ts";
import rolesExtension from "../extensions/roles.ts";
import skillCommands, { BUILTIN_COMMANDS } from "../extensions/skill-commands.ts";
import { collectHints } from "../extensions/slash-arg-hint.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = path.join(ROOT, "skills");

interface Command {
	name: string;
	description?: string;
	source: string;
	sourceInfo?: { path?: string };
}

function skill(name: string, suite = "engineering"): Command {
	return {
		name: `skill:${name}`,
		description: `${name} description`,
		source: "skill",
		sourceInfo: { path: path.join(SKILLS, suite, name, "SKILL.md") },
	};
}

/** A stub host over `commands`; registered commands join the list as Pi's would. */
function stubHost(commands: Command[], settings: { enableSkillCommands?: boolean } = {}) {
	const handlers = new Map<string, (...args: any[]) => any>();
	const registered = new Map<string, { description?: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
	const sent: Array<{ text: string; options: unknown }> = [];
	const notified: string[] = [];
	let idle = true;
	let streaming = false;
	let stale = false;
	let settle = () => {};
	const pi = {
		getSettings: () => settings,
		getCommands: () => [
			...[...registered].map(([name, command]) => ({ name, description: command.description, source: "extension" })),
			...commands,
		],
		registerCommand: (name: string, command: any) => {
			registered.set(name, command);
		},
		sendUserMessage: (text: string, options: unknown) => {
			if (stale) throw new Error("This extension ctx is stale after session replacement or reload.");
			sent.push({ text, options });
		},
		on: (event: string, handler: (...args: any[]) => any) => {
			handlers.set(event, handler);
		},
	};
	skillCommands(pi);
	const ctx = {
		isIdle: () => idle,
		get signal() {
			return streaming ? new AbortController().signal : undefined;
		},
		waitForIdle: () => (idle ? Promise.resolve() : new Promise<void>((resolve) => (settle = resolve))),
		ui: { notify: (message: string) => notified.push(message) },
	};
	/** Run a registered command, then let its idle wait resolve. */
	const run = async (name: string, args: string) => {
		await registered.get(name)!.handler(args, ctx);
		await new Promise((resolve) => setImmediate(resolve));
	};
	/** The agent is mid-run (`streaming`) or compacting. */
	const busy = (running: boolean) => {
		idle = false;
		streaming = running;
	};
	const goIdle = async () => {
		idle = true;
		streaming = false;
		settle();
		await new Promise((resolve) => setImmediate(resolve));
	};
	const replaceSession = () => {
		stale = true;
	};
	const start = (mode = "tui") => handlers.get("session_start")?.({}, { mode });
	return { handlers, registered, sent, notified, run, busy, goIdle, start, replaceSession };
}

test("every skill gets a bare command carrying its description", () => {
	const host = stubHost([skill("tdd"), skill("grilling", "productivity")]);
	host.start();

	assert.deepEqual([...host.registered.keys()], ["tdd", "grilling"]);
	assert.equal(host.registered.get("tdd")?.description, "tdd description");
});

test("a name a prompt template or another command already holds is left to it", () => {
	const host = stubHost([
		{ name: "implement", source: "prompt" },
		{ name: "doctor", source: "extension" },
		skill("implement"),
		skill("doctor"),
		skill("session"),
		skill("tdd"),
	]);
	host.start();

	assert.deepEqual([...host.registered.keys()], ["tdd"]);
});

test("Pi's built-in command list matches the installed Pi", async (t) => {
	// Pi does not export the list; this reads its private file, so a Pi that moves it skips rather than fails.
	const file = path.join(ROOT, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "slash-commands.js");
	if (!existsSync(file)) return t.skip("Pi moved slash-commands.js; check BUILTIN_COMMANDS by hand");
	const pi = await import(file);
	assert.deepEqual([...BUILTIN_COMMANDS].sort(), pi.BUILTIN_SLASH_COMMANDS.map((command: { name: string }) => command.name).sort());
});

test("modes without autocomplete register nothing and rewrite the bare name inside the same prompt", () => {
	for (const mode of ["print", "json", "rpc"]) {
		const host = stubHost([skill("tdd")]);
		host.start(mode);

		assert.deepEqual([...host.registered.keys()], []);
		assert.deepEqual(host.handlers.get("input")!({ text: "/tdd foo" }), { action: "transform", text: "/skill:tdd foo" });
	}
});

test("with enableSkillCommands off nothing registers, and typed bare names still work", () => {
	const host = stubHost([skill("tdd")], { enableSkillCommands: false });
	host.start();

	assert.deepEqual([...host.registered.keys()], []);
	assert.deepEqual(host.handlers.get("input")!({ text: "/tdd foo" }), { action: "transform", text: "/skill:tdd foo" });
});

test("a later session start keeps its own commands rather than skipping them as clashes", () => {
	const host = stubHost([skill("tdd")]);
	host.start();
	host.registered.get("tdd")!.description = "stale";
	host.start();

	assert.equal(host.registered.get("tdd")?.description, "tdd description");
});

test("the command forwards to /skill: with its arguments", async () => {
	const host = stubHost([skill("tdd")]);
	host.start();
	await host.run("tdd", " foo bar ");
	await host.run("tdd", "");

	assert.deepEqual(host.sent, [
		{ text: "/skill:tdd foo bar", options: { expandPromptTemplates: true, deliverAs: "followUp" } },
		{ text: "/skill:tdd", options: { expandPromptTemplates: true, deliverAs: "followUp" } },
	]);
	assert.deepEqual(host.notified, []);
});

test("a command typed mid-run joins Pi's follow-up queue at once, keeping typed order", async () => {
	const host = stubHost([skill("tdd")]);
	host.start();
	host.busy(true);
	await host.run("tdd", "foo");

	assert.deepEqual(host.sent, [{ text: "/skill:tdd foo", options: { expandPromptTemplates: true, deliverAs: "followUp" } }]);
	assert.deepEqual(host.notified, []);
});

test("a command typed while Pi is busy outside a run (compacting) waits for idle, and says so", async () => {
	const host = stubHost([skill("tdd")]);
	host.start();
	host.busy(false);
	await host.run("tdd", "foo");

	assert.deepEqual(host.sent, []);
	assert.deepEqual(host.notified, ["/tdd runs once Pi is idle."]);

	await host.goIdle();
	assert.deepEqual(host.sent, [{ text: "/skill:tdd foo", options: { expandPromptTemplates: true, deliverAs: "followUp" } }]);
});

test("a skill waiting on compaction is dropped quietly when the session is replaced", async () => {
	const host = stubHost([skill("tdd")]);
	host.start();
	host.busy(false);
	await host.run("tdd", "foo");
	host.replaceSession();
	const rejections: unknown[] = [];
	const onRejection = (reason: unknown) => rejections.push(reason);
	process.on("unhandledRejection", onRejection);
	await host.goIdle();
	await new Promise((resolve) => setImmediate(resolve));
	process.off("unhandledRejection", onRejection);

	assert.deepEqual(host.sent, []);
	assert.deepEqual(rejections, []);
});

test("a skill the active role drops gets the /skill: note instead of expanding", async () => {
	const commands = [skill("to-spec"), skill("grilling", "productivity")];
	const host = stubHost(commands);
	host.start();
	await host.run("to-spec", "x");
	await host.run("grilling", "");

	const roleHandlers = new Map<string, (...args: any[]) => any>();
	rolesExtension({
		getCommands: () => commands,
		on: (event: string, handler: (...args: any[]) => any) => roleHandlers.set(event, handler),
		registerCommand: () => {},
		registerTool: () => {},
	} as unknown as Parameters<typeof rolesExtension>[0]);
	setActiveRole(loadRoles(ROOT, path.join(ROOT, "no-agent-dir")).find((role) => role.name === "designer"));
	const notified: string[] = [];
	const ctx = { ui: { notify: (message: string) => notified.push(message) } };
	const results = host.sent.map((message) => roleHandlers.get("input")?.({ text: message.text }, ctx));

	assert.deepEqual(results, [{ action: "handled" }, undefined]);
	assert.match(notified[0] ?? "", /^\/skill:to-spec is a Pibbi engineering skill, outside role "designer"/);
	setActiveRole(undefined);
});

test("a skill loaded after session start still answers to its bare name", () => {
	const commands: Command[] = [{ name: "implement", source: "prompt" }];
	const host = stubHost(commands);
	host.start();
	commands.push(skill("late", "external"), skill("implement"));
	const input = host.handlers.get("input")!;

	assert.deepEqual(input({ text: "/late foo\nbar" }), { action: "transform", text: "/skill:late foo\nbar" });
	assert.deepEqual(input({ text: "/late\nfix X\nmore" }), { action: "transform", text: "/skill:late fix X\nmore" });
	assert.deepEqual(input({ text: "/late\tfoo" }), { action: "transform", text: "/skill:late foo" });
	assert.deepEqual(input({ text: "/late  \n" }), { action: "transform", text: "/skill:late" });
	assert.equal(input({ text: "/late foo", source: "extension" }), undefined);
	assert.deepEqual(input({ text: "/late" }), { action: "transform", text: "/skill:late" });
	assert.equal(input({ text: "/implement x" }), undefined);
	assert.equal(input({ text: "/unknown x" }), undefined);
	assert.equal(input({ text: "/skill:late x" }), undefined);
	assert.equal(input({ text: "plain /late" }), undefined);
});

test("the extension loads before roles, so the role check sees the rewritten /skill: input", () => {
	const extensions: string[] = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).pi.extensions;
	const position = (name: string) => extensions.indexOf(`./extensions/${name}`);

	assert.ok(position("skill-commands.ts") !== -1);
	assert.ok(position("skill-commands.ts") < position("roles.ts"));
});

test("bare and /skill: commands show the SKILL.md argument-hint, else [context]", () => {
	const commands = [
		skill("spec-branch", "productivity"),
		skill("tdd"),
		skill("diff"),
		skill("session"),
		{ name: "tdd", source: "extension", sourceInfo: { path: path.join(ROOT, "extensions", "skill-commands.ts") } },
		{ name: "diff", source: "extension", sourceInfo: { path: path.join(ROOT, "extensions", "rewind.ts") } },
	];
	const hints = collectHints(ROOT, commands as Parameters<typeof collectHints>[1]);

	assert.equal(hints.get("spec-branch"), "[spec or ticket ref]");
	assert.equal(hints.get("skill:spec-branch"), "[spec or ticket ref]");
	assert.equal(hints.get("tdd"), "[context]");
	// Names another command or a built-in holds stay without the skill's hint.
	assert.equal(hints.get("diff"), undefined);
	assert.equal(hints.get("session"), undefined);
	assert.equal(hints.get("skill:diff"), "[context]");
});
