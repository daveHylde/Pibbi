/**
 * Every loaded skill — Pibbi's, the repo's, the user's — answers to a bare
 * `/name`, so `/tdd foo` runs exactly what `/skill:tdd foo` does.
 *
 * The command forwards to `/skill:name args` through Pi's own input path, so
 * Pi expands the skill and the roles extension refuses a skill the active role
 * drops with its usual note; this file knows nothing about either. A name a
 * prompt template or another extension's command already holds is left to it.
 * Commands are not listed in the system prompt, so this adds no context.
 *
 * A command typed while Pi is busy (mid-run or compacting) waits here until it
 * is idle, one at a time in typed order. Pi's own queue would put the expanded
 * skill in the input field on an interrupt or the dequeue key.
 *
 * Commands register at `session_start`, where the autocomplete list picks them
 * up, and only in the TUI: a handler forwards without waiting, so one-shot
 * `pi -p` would exit before the skill ran, and RPC `steer`/`follow_up` refuse
 * extension commands outright. Everywhere else,
 * and for skills a `resources_discover` handler adds after `session_start`, the
 * `input` hook rewrites the bare name inside the same prompt instead. With Pi's
 * `enableSkillCommands: false`, which hides skills from autocomplete, nothing
 * registers either; typed bare names still work through the hook.
 * This extension loads before `roles.ts`, so the role check sees the rewritten
 * `/skill:` form.
 */

import { idleSender } from "./send-when-idle.ts";

interface Command {
	name: string;
	description?: string;
	source: string;
}

interface CommandContext {
	isIdle(): boolean;
	hasPendingMessages(): boolean;
	ui: { notify(message: string, level?: "info" | "warning" | "error"): void };
}

/** The host surface this extension uses. */
export interface SkillCommandsPi {
	getCommands(): Command[];
	getSettings(): { enableSkillCommands?: boolean };
	registerCommand(
		name: string,
		command: { description?: string; handler(args: string, ctx: CommandContext): Promise<void> },
	): void;
	sendUserMessage(text: string, options?: { expandPromptTemplates: true }): void;
	on(event: "session_start", handler: (event: unknown, ctx: { mode: string }) => void): void;
	on(event: "message_start", handler: (event: { message: { role: string } }) => void): void;
	on(event: "session_shutdown", handler: (event: { reason: string }) => void): void;
	on(
		event: "input",
		handler: (event: { text: string; source?: string }) => { action: "transform"; text: string } | undefined,
	): void;
}

const SKILL_PREFIX = "skill:";

/** Pi's built-in interactive commands, which always win; Pi does not export the list. */
export const BUILTIN_COMMANDS: ReadonlySet<string> = new Set([
	"settings", "model", "tree", "thinking", "scoped-models", "export", "import", "share", "bug", "copy", "name",
	"session", "changelog", "hotkeys", "fork", "clone", "trust", "login", "logout", "new", "compact", "resume",
	"reload", "quit",
]);

/** Whether this extension registered `command`, by its source file. */
export function registeredHere(command: { source: string; sourceInfo?: { path?: string } }): boolean {
	return command.source === "extension" && /[\\/]extensions[\\/]skill-commands\.ts$/.test(command.sourceInfo?.path ?? "");
}

/** Pi's `enableSkillCommands`: whether the user wants skills listed in `/` autocomplete (default on). */
export function skillCommandsListed(settings: { enableSkillCommands?: boolean }): boolean {
	return settings.enableSkillCommands !== false;
}

/** The one mode with autocomplete, the only reason to register a command. */
const COMMAND_MODE = "tui";

/** The `/skill:` input a bare `/name` stands for; `rest` keeps its leading space. */
function skillInput(name: string, rest: string): string {
	return `/${SKILL_PREFIX}${name}${rest}`;
}

export default function skillCommands(pi: SkillCommandsPi): void {
	const ours = new Set<string>();
	const send = idleSender<{ expandPromptTemplates: true }>(pi);

	/** Loaded skills by bare name, and the names other commands and templates hold. */
	function scan(): { skills: Command[]; taken: Set<string> } {
		const skills: Command[] = [];
		const taken = new Set<string>(BUILTIN_COMMANDS);
		for (const command of pi.getCommands()) {
			if (command.source === "skill") {
				skills.push({ ...command, name: command.name.slice(SKILL_PREFIX.length) });
			} else if (!(command.source === "extension" && ours.has(command.name))) {
				taken.add(command.name);
			}
		}
		return { skills, taken };
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== COMMAND_MODE || !skillCommandsListed(pi.getSettings())) return;
		const { skills, taken } = scan();
		for (const skill of skills) {
			if (taken.has(skill.name)) continue;
			ours.add(skill.name);
			pi.registerCommand(skill.name, {
				description: skill.description,
				handler: async (args, ctx) => {
					const text = skillInput(skill.name, args.trim() ? ` ${args.trim()}` : "");
					if (!ctx.isIdle() || ctx.hasPendingMessages()) ctx.ui.notify(`/${skill.name} runs once Pi is idle.`, "info");
					send(ctx, text, { expandPromptTemplates: true });
				},
			});
		}
	});

	pi.on("input", (event) => {
		// Another extension's literal text is left alone; Pi does not expand it either.
		if (event.source === "extension") return undefined;
		const match = /^\/(\S+)([\s\S]*)$/.exec(event.text);
		if (!match || match[1].startsWith(SKILL_PREFIX)) return undefined;
		const { skills, taken } = scan();
		if (taken.has(match[1]) || !skills.some((skill) => skill.name === match[1])) return undefined;
		// Pi's `/skill:` splits on the first space, so a newline or tab after the name becomes one.
		const rest = /\S/.test(match[2]) ? ` ${match[2].trimStart()}` : "";
		return { action: "transform", text: skillInput(match[1], rest) };
	});
}
