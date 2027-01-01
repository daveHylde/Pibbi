/**
 * Refuses a bash call that sends a herdr pane a command which can ask for a PIN, a touch, a password or a yes (#826):
 * nothing tells the user that a bare pane waits for them, and herdr shows the session as working. The wizard asks them on a card
 * first. What the command runs is read by scripts/shell-commands.ts; what that cannot read passes. The wizard's own panes
 * are opened by its code, not by a tool call, so they never come here.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { asksUser, commandsRun, type Ran } from "../scripts/shell-commands.ts";
import { blockCall } from "./usage-stats.ts";

/** A herdr option that takes the next word. */
const VALUED = /^--(session|machine|remote|remote-keybindings)$/;

/** The text a `herdr` command types into a pane, if it does. */
function sentToPane({ words: [name, ...args] }: Ran): { text: string; remote: boolean } | undefined {
	if (name !== "herdr") return;
	let remote = false;
	const words: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		// Past the pane, every word is the command's.
		if (words.length === 3) {
			words.push(...args.slice(arg === "--" ? i + 1 : i));
			break;
		}
		if (/^--(machine|remote)(=|$)/.test(arg)) remote = true;
		if (VALUED.test(arg)) i++;
		else if (!arg.startsWith("-")) words.push(arg);
	}
	if (words[0] !== "pane" || !/^(run|send-text)$/.test(words[1] ?? "")) return;
	// `$'…\n'` comes as written.
	const text = words.slice(3).join(" ").replace(/\$'((?:\\.|[^'\\])*)'/gs, (_, inner: string) => inner.replace(/\\(.)/gs, (_, c: string) => (/[nr]/.test(c) ? "\n" : c)));
	return { text, remote };
}

export default function panePromptGuard(pi: ExtensionAPI): void {
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String((event.input as { command?: unknown }).command ?? "");
		if (!command.includes("herdr")) return;
		for (const ran of commandsRun(command, ctx.cwd, false)) {
			const sent = sentToPane(ran);
			const asks = sent && commandsRun(sent.text, ran.dir, true, sent.remote || ran.remote).find(asksUser);
			if (!asks) continue;
			return blockCall(
				pi,
				"pane-prompt-guard",
				`Blocked, nothing ran: what this sends to the pane runs \`${asks.words[0]}\`, which can ask the user for a PIN, touch, password or answer, and nothing tells them that a bare pane waits. ` +
					"Open a wizard with wizard_start and run this command with wizard_run's `interactive`: the user gets a card first, and you get the result.",
			);
		}
	});
}
