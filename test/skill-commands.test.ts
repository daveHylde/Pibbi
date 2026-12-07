/**
 * Skill commands: every loaded skill answers to a bare `/name`, routed through
 * `/skill:name` so Pi expands it and roles refuse it exactly as before.
 *
 * The extension is driven through a stub host holding Pi's command list; the
 * role check runs the real roles extension on the forwarded text, since the
 * point is that the two compose without either knowing the other.
 */

import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import rolesExtension from "../extensions/roles.ts";
import skillCommands from "../extensions/skill-commands.ts";

const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");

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
function stubHost(commands: Command[], idle = true) {
	const handlers = new Map<string, (...args: any[]) => any>();
	const registered = new Map<string, { description?: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
	const sent: Array<{ text: string; options: unknown }> = [];
	const pi = {
		getCommands: () => [
			...[...registered].map(([name, command]) => ({ name, description: command.description, source: "extension" })),
			...commands,
		],
		registerCommand: (name: string, command: any) => {
			registered.set(name, command);
		},
		sendUserMessage: (text: string, options: unknown) => {
			sent.push({ text, options });
		},
		on: (event: string, handler: (...args: any[]) => any) => {
			handlers.set(event, handler);
		},
	};
	skillCommands(pi);
	const ctx = { isIdle: () => idle };
	const run = (name: string, args: string) => registered.get(name)!.handler(args, ctx);
	return { handlers, registered, sent, run };
}

test("every skill gets a bare command carrying its description", () => {
	const host = stubHost([skill("tdd"), skill("grilling", "productivity")]);
	host.handlers.get("session_start")?.();

	assert.deepEqual([...host.registered.keys()], ["tdd", "grilling"]);
	assert.equal(host.registered.get("tdd")?.description, "tdd description");
});

test("a name a prompt template or another command already holds is left to it", () => {
	const host = stubHost([
		{ name: "implement", source: "prompt" },
		{ name: "doctor", source: "extension" },
		skill("implement"),
		skill("doctor"),
		skill("tdd"),
	]);
	host.handlers.get("session_start")?.();

	assert.deepEqual([...host.registered.keys()], ["tdd"]);
});

test("a later session start keeps its own commands rather than skipping them as clashes", () => {
	const host = stubHost([skill("tdd")]);
	host.handlers.get("session_start")?.();
	host.registered.get("tdd")!.description = "stale";
	host.handlers.get("session_start")?.();

	assert.equal(host.registered.get("tdd")?.description, "tdd description");
});

test("the command forwards to /skill: with its arguments, queued as a steer mid-run", async () => {
	const idle = stubHost([skill("tdd")]);
	idle.handlers.get("session_start")?.();
	await idle.run("tdd", "foo bar");
	await idle.run("tdd", "");
	assert.deepEqual(idle.sent, [
		{ text: "/skill:tdd foo bar", options: { expandPromptTemplates: true, deliverAs: undefined } },
		{ text: "/skill:tdd", options: { expandPromptTemplates: true, deliverAs: undefined } },
	]);

	const busy = stubHost([skill("tdd")], false);
	busy.handlers.get("session_start")?.();
	await busy.run("tdd", "foo");
	assert.deepEqual(busy.sent, [{ text: "/skill:tdd foo", options: { expandPromptTemplates: true, deliverAs: "steer" } }]);
});

test("a skill the active role drops gets the /skill: note instead of expanding", async () => {
	const commands = [skill("to-spec"), skill("grilling", "productivity")];
	const host = stubHost(commands);
	host.handlers.get("session_start")?.();
	await host.run("to-spec", "x");
	await host.run("grilling", "");

	const roleHandlers = new Map<string, (...args: any[]) => any>();
	rolesExtension({
		getSettings: () => ({ pibbi: { role: "designer" } }),
		getCommands: () => commands,
		sendMessage: () => {},
		on: (event: string, handler: (...args: any[]) => any) => roleHandlers.set(event, handler),
	} as Parameters<typeof rolesExtension>[0]);
	const notified: string[] = [];
	const ctx = { ui: { notify: (message: string) => notified.push(message) } };
	const results = host.sent.map((message) => roleHandlers.get("input")?.({ text: message.text }, ctx));

	assert.deepEqual(results, [{ action: "handled" }, undefined]);
	assert.match(notified[0] ?? "", /^\/skill:to-spec is a Pibbi engineering skill, outside role "designer"/);
});

test("a skill loaded after session start still answers to its bare name", () => {
	const commands: Command[] = [{ name: "implement", source: "prompt" }];
	const host = stubHost(commands);
	host.handlers.get("session_start")?.();
	commands.push(skill("late", "external"), skill("implement"));
	const input = host.handlers.get("input")!;

	assert.deepEqual(input({ text: "/late foo\nbar" }), { action: "transform", text: "/skill:late foo\nbar" });
	assert.deepEqual(input({ text: "/late" }), { action: "transform", text: "/skill:late" });
	assert.equal(input({ text: "/implement x" }), undefined);
	assert.equal(input({ text: "/unknown x" }), undefined);
	assert.equal(input({ text: "/skill:late x" }), undefined);
	assert.equal(input({ text: "plain /late" }), undefined);
});
