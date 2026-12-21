/** `/account`: switch the Claude Code profile (`~/.claude-pi` symlink) and reload so it takes effect. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runAccount } from "./claude-account-lib.ts";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("account", {
		description: "Switch the Claude account: /account [name or prefix]",
		handler: (args, ctx) => runAccount(args, ctx),
	});
}
