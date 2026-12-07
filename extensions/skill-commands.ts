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
 * A command typed mid-run joins Pi's follow-up queue, in typed order: a command
 * handler cannot tell Enter (steer) from Alt+Enter (follow-up). One typed while
 * Pi compacts waits for it to finish, since Pi refuses a prompt then.
 *
 * Commands register at `session_start`, where the autocomplete list picks them
 * up. Skills a `resources_discover` handler adds load after that, so the
 * `input` hook routes their bare names too (without an autocomplete entry).
 * This extension loads before `roles.ts`, so the role check sees the rewritten
 * `/skill:` form.
 */

interface Command {
	name: string;
	description?: string;
	source: string;
}

interface CommandContext {
	isIdle(): boolean;
	/** Set only while an agent run streams. */
	signal: AbortSignal | undefined;
	waitForIdle(): Promise<void>;
	ui: { notify(message: string, level?: "info" | "warning" | "error"): void };
}

/** The host surface this extension uses. */
export interface SkillCommandsPi {
	getCommands(): Command[];
	registerCommand(
		name: string,
		command: { description?: string; handler(args: string, ctx: CommandContext): Promise<void> },
	): void;
	sendUserMessage(text: string, options: { expandPromptTemplates: true; deliverAs: "followUp" }): void;
	on(event: "session_start", handler: () => void): void;
	on(
		event: "input",
		handler: (event: { text: string }) => { action: "transform"; text: string } | undefined,
	): void;
}

const SKILL_PREFIX = "skill:";

/** The `/skill:` input a bare `/name` stands for; `rest` keeps its leading space. */
function skillInput(name: string, rest: string): string {
	return `/${SKILL_PREFIX}${name}${rest}`;
}

export default function skillCommands(pi: SkillCommandsPi): void {
	const ours = new Set<string>();

	/** Loaded skills by bare name, and the names other commands and templates hold. */
	function scan(): { skills: Command[]; taken: Set<string> } {
		const skills: Command[] = [];
		const taken = new Set<string>();
		for (const command of pi.getCommands()) {
			if (command.source === "skill") {
				skills.push({ ...command, name: command.name.slice(SKILL_PREFIX.length) });
			} else if (!(command.source === "extension" && ours.has(command.name))) {
				taken.add(command.name);
			}
		}
		return { skills, taken };
	}

	pi.on("session_start", () => {
		const { skills, taken } = scan();
		for (const skill of skills) {
			if (taken.has(skill.name)) continue;
			ours.add(skill.name);
			pi.registerCommand(skill.name, {
				description: skill.description,
				handler: async (args, ctx) => {
					const text = skillInput(skill.name, args.trim() ? ` ${args.trim()}` : "");
					const send = () => pi.sendUserMessage(text, { expandPromptTemplates: true, deliverAs: "followUp" });
					if (ctx.isIdle() || ctx.signal) return send();
					ctx.ui.notify(`/${skill.name} runs once compaction finishes.`, "info");
					// Not awaited: the handler returns at once.
					void ctx.waitForIdle().then(send);
				},
			});
		}
	});

	pi.on("input", (event) => {
		const match = /^\/(\S+)([\s\S]*)$/.exec(event.text);
		if (!match || match[1].startsWith(SKILL_PREFIX)) return undefined;
		const { skills, taken } = scan();
		if (taken.has(match[1]) || !skills.some((skill) => skill.name === match[1])) return undefined;
		return { action: "transform", text: skillInput(match[1], match[2]) };
	});
}
