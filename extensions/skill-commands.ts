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
 * Commands register at `session_start`, where the autocomplete list picks them
 * up. Skills a `resources_discover` handler adds load after that, so the
 * `input` hook routes their bare names too (without an autocomplete entry).
 */

interface Command {
	name: string;
	description?: string;
	source: string;
}

interface CommandContext {
	isIdle(): boolean;
}

/** The host surface this extension uses. */
export interface SkillCommandsPi {
	getCommands(): Command[];
	registerCommand(
		name: string,
		command: { description?: string; handler(args: string, ctx: CommandContext): Promise<void> },
	): void;
	sendUserMessage(text: string, options: { expandPromptTemplates: true; deliverAs?: "steer" }): void;
	on(event: "session_start", handler: () => void): void;
	on(
		event: "input",
		handler: (event: { text: string }) => { action: "transform"; text: string } | undefined,
	): void;
}

const SKILL_PREFIX = "skill:";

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
					const text = args.trim() ? `/${SKILL_PREFIX}${skill.name} ${args.trim()}` : `/${SKILL_PREFIX}${skill.name}`;
					pi.sendUserMessage(text, { expandPromptTemplates: true, deliverAs: ctx.isIdle() ? undefined : "steer" });
				},
			});
		}
	});

	pi.on("input", (event) => {
		const match = /^\/(\S+)([\s\S]*)$/.exec(event.text);
		if (!match || match[1].startsWith(SKILL_PREFIX)) return undefined;
		const { skills, taken } = scan();
		if (taken.has(match[1]) || !skills.some((skill) => skill.name === match[1])) return undefined;
		return { action: "transform", text: `/${SKILL_PREFIX}${match[1]}${match[2]}` };
	});
}
