import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BUILTIN_COMMANDS, registeredHere, skillCommandsListed } from "./skill-commands.ts";

/**
 * Show a slash command's argument hint in a widget above the editor once its name is
 * typed. Pi only shows hints inside the `/` completion list, and `RegisteredCommand`
 * has no argument-hint field, so hints come from here: prompt templates' frontmatter,
 * pi's builtin list, EXTRA_HINTS for extension commands, and skills: `/name` and
 * `/skill:name` show the SKILL.md `argument-hint`, else SKILL_HINT.
 */
const WIDGET_KEY = "slash-arg-hint";

/** Hints for pi's builtin commands; BUILTIN_SLASH_COMMANDS is not exported to extensions. */
const BUILTIN_HINTS: Readonly<Record<string, string>> = {
  model: "<provider/model>",
  thinking: "<level>",
  bug: "<description>",
  login: "<provider>",
};

/** Hints for extension commands, which cannot declare one themselves. */
const EXTRA_HINTS: Readonly<Record<string, string>> = {};

/** A skill's hint when its SKILL.md declares none. */
const SKILL_HINT = "[context]";

/** Read a template's `argument-hint` frontmatter; quoted values are unquoted. */
const readTemplateHint = (file: string): string | undefined => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!frontmatter) return undefined;
  const field = /^argument-hint:[ \t]*(.*)$/m.exec(frontmatter[1]);
  if (!field) return undefined;
  const value = field[1].trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  return value || undefined;
};

/** Collect hints from the builtin map, EXTRA_HINTS and every `<dir>/<name>.md` template. */
export const collectHints = (cwd: string, commands: ReturnType<ExtensionAPI["getCommands"]>): Map<string, string> => {
  const hints = new Map<string, string>([...Object.entries(BUILTIN_HINTS), ...Object.entries(EXTRA_HINTS)]);
  // A bare name goes to the skill only when skill-commands.ts would give it one; a template read below overrides.
  const taken = new Set([
    ...BUILTIN_COMMANDS,
    ...commands.filter((command) => command.source !== "skill" && !registeredHere(command)).map((command) => command.name),
  ]);
  for (const command of commands) {
    if (command.source !== "skill") continue;
    const path = command.sourceInfo?.path;
    const hint = (path && readTemplateHint(path)) || SKILL_HINT;
    hints.set(command.name, hint);
    const bare = command.name.replace(/^skill:/, "");
    if (!taken.has(bare) && !hints.has(bare)) hints.set(bare, hint);
  }
  const dirs = [
    join(homedir(), ".pi", "agent", "prompts"),
    join(cwd, ".pi", "prompts"),
    join(cwd, ".pi", "agent", "prompts"),
  ];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue; // no templates from a directory that does not exist
    }
    for (const entry of entries) {
      if (!entry.endsWith(".md")) continue;
      const hint = readTemplateHint(join(dir, entry));
      if (hint) hints.set(entry.slice(0, -3), hint);
    }
  }
  return hints;
};

/**
 * The widget line for an editor text, or undefined when it is not a slash command with a
 * hint. The hint stays visible while arguments are typed so the line does not vanish
 * mid-command; it goes away when the text no longer starts with the command.
 */
const hintLine = (text: string, hints: Map<string, string>): string | undefined => {
  if (text.includes("\n")) return undefined; // multi-line: not a single slash command
  const match = /^\/([A-Za-z0-9][\w.:-]*)(?:[ \t]|$)/.exec(text);
  if (!match) return undefined;
  const hint = hints.get(match[1]);
  return hint ? `/${match[1]} ${hint}` : undefined;
};

export default function (pi: ExtensionAPI) {
  let unsubscribeInput: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // A pending render outlives its session: on a reload it would run on a stale ctx and end pi.
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    unsubscribeInput?.();
    unsubscribeInput = undefined;
  };
  pi.on("session_shutdown", stop);

  pi.on("session_start", (_event, ctx) => {
    stop();
    if (!ctx.hasUI) return;

    // Skills hidden from autocomplete (`enableSkillCommands: false`) get no hints either.
    const commands = pi.getCommands().filter((command) => command.source !== "skill" || skillCommandsListed(pi.getSettings()));
    const hints = collectHints(ctx.cwd, commands);
    let shown: string | undefined;

    const render = () => {
      timer = undefined;
      const line = hintLine(ctx.ui.getEditorText() ?? "", hints);
      if (line === shown) return;
      shown = line;
      ctx.ui.setWidget(WIDGET_KEY, line ? [line] : undefined);
    };

    // Input listeners run before the editor consumes the key, so read the text next tick.
    const schedule = () => {
      if (timer === undefined) timer = setTimeout(render, 0);
    };

    unsubscribeInput = ctx.ui.onTerminalInput(() => {
      schedule();
      return undefined; // keep the key for the editor
    });
  });
}
