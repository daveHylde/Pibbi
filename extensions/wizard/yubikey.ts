/**
 * Whether a pane's script needs a YubiKey, and whether one is there to answer. The questions to the key only read: they
 * take no PIN and use up no try.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { asksUser, commandsRun, operandsOfYkman, scriptsIn } from "../../scripts/shell-commands.ts";

type Exec = ExtensionAPI["exec"];

/** Whether the age identity that sops in `code` decrypts with is on a YubiKey. The file holds private keys: only this is told of it. */
function identityOnKey(code: string, cwd: string, env: Record<string, string | undefined>): boolean {
	const home = env.HOME ?? homedir();
	// the script's own setting beats the session's
	const set = code.match(/\bSOPS_AGE_KEY_FILE=(["']?)([^\s"';|&()]*)\1/)?.[2]?.replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, home);
	const file = resolve(cwd, set ?? env.SOPS_AGE_KEY_FILE ?? join(home, ".config/sops/age/keys.txt"));
	try {
		return statSync(file).isFile() && readFileSync(file, "utf8").includes("AGE-PLUGIN-YUBIKEY");
	} catch {
		return false; // none there
	}
}

/** What `code`, run in `cwd`, needs of a YubiKey: the key, its PIV PIN as well, or nothing. */
export function keyNeed(code: string, cwd: string, env: Record<string, string | undefined>): "key" | "pin" | undefined {
	const onKey = () => identityOnKey([code, ...scriptsIn(code, cwd).map((s) => s.code)].join("\n"), cwd, env);
	const needs = commandsRun(code, cwd, true).map((ran) => {
		const [name, ...args] = ran.words;
		if (ran.remote) return;
		if (name === "age-plugin-yubikey" || (name === "sops" && asksUser(ran) && onKey())) return "pin";
		if (name !== "ykman") return;
		const [app, ...rest] = operandsOfYkman(args);
		// what puts a blocked PIN right must still run
		return app === "piv" && asksUser(ran) && rest[0] !== "reset" && !rest.includes("unblock-pin") ? "pin" : "key";
	});
	return needs.includes("pin") ? "pin" : needs.find(Boolean);
}

/** `absent` or `blocked`: what the user must put right first; `unknown`: ykman is not there or cannot be read. */
export async function checkKey(exec: Exec, need: "key" | "pin"): Promise<"ready" | "absent" | "blocked" | "unknown"> {
	const ykman = async (...args: string[]) => {
		const r = await exec("ykman", args, { timeout: 15000 }).catch(() => undefined);
		return r?.code === 0 ? r.stdout.trim() : undefined;
	};
	const serials = await ykman("list", "--serials");
	// a key that has no serial, as some with only FIDO, is in the plain list alone
	const keys = serials === "" ? await ykman("list") : serials;
	if (keys === "") return "absent";
	if (!keys || (serials && !/^\d+(\s+\d+)*$/.test(serials))) return "unknown";
	if (need === "key") return "ready";
	const tries = (await ykman("piv", "info"))?.match(/PIN tries remaining:\s*(\d+)/)?.[1];
	return tries === undefined ? "unknown" : Number(tries) ? "ready" : "blocked";
}
