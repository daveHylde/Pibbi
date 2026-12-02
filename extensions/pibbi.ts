/**
 * Pibbi's command surface: `/pibbi doctor`, `/pibbi role` and `/pibbi profile`.
 *
 * One command, one registrar. Two extensions registering `pibbi` would surface as
 * `/pibbi:1` and `/pibbi:2` (Pi keeps duplicated command names with numeric
 * suffixes), so the subcommands live here and the engines stay in their own
 * files: `doctor.ts` probes and installs machine dependencies, `roles.ts`
 * applies and switches the active role, `profiles.ts` applies and switches the
 * active profile.
 *
 * The interfaces below mirror the host extension API this file uses so the file
 * typechecks without the host package installed.
 */

import { INSTALL_TIMEOUT_MS, runDoctor } from "./doctor.ts";
import { runProfileCommand } from "./profiles.ts";
import { runRoleCommand, type RoleCommandApi } from "./roles.ts";

interface CommandContext {
	hasUI?: boolean;
	model?: { provider?: string; id?: string };
	thinkingLevel?: string;
	modelRegistry?: { find(provider: string, modelId: string): unknown | undefined };
	ui: {
		confirm(title: string, message: string): Promise<boolean>;
		notify(message: string, level?: "info" | "warning" | "error"): void;
	};
}

interface PiLike extends RoleCommandApi {
	setModel(model: unknown): Promise<boolean>;
	setThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"): void;
	registerCommand(
		name: string,
		options: {
			description: string;
			getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
			handler: (args: string, ctx: CommandContext) => Promise<void>;
		},
	): void;
	exec(
		command: string,
		args: string[],
		options?: { timeout?: number },
	): Promise<{ code: number; stdout?: string; stderr?: string }>;
}

const SUBCOMMANDS: Array<{ value: string; label: string }> = [
	{ value: "doctor", label: "doctor" },
	{ value: "role", label: "role" },
	{ value: "profile", label: "profile" },
];

const USAGE =
	"Usage: /pibbi doctor — probe and install machine dependencies; /pibbi role [name] — show or switch the active role; /pibbi profile [name] — show or switch the active model profile";

export default function pibbiExtension(pi: PiLike): void {
	pi.registerCommand("pibbi", {
		description: "Probe and install Pibbi's machine dependencies, and show or switch the active role or profile",
		getArgumentCompletions: (prefix) => {
			const items = SUBCOMMANDS.filter((item) => item.value.startsWith(prefix));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const [subcommand = "", ...rest] = args.trim().split(/\s+/);
			if (subcommand === "role") {
				await runRoleCommand(rest.join(" "), ctx, pi);
				return;
			}
			if (subcommand === "profile") {
				await runProfileCommand(rest.join(" "), ctx, pi);
				return;
			}
			if (subcommand !== "doctor") {
				ctx.ui.notify(USAGE, "info");
				return;
			}
			const { report } = await runDoctor({
				env: process.env,
				hasUI: ctx.hasUI === true,
				confirm: (title, message) => ctx.ui.confirm(title, message),
				exec: (command, argv) => pi.exec(command, argv, { timeout: INSTALL_TIMEOUT_MS }),
				onInstall: (step) => ctx.ui.notify(`Installing ${step.id} with ${step.manager}…`, "info"),
			});
			pi.sendMessage({ customType: "pibbi-doctor", content: report, display: true });
		},
	});
}
