/**
 * `forge`: what `gh` does, on the forge the repository lives on (docs/adr/0005). The repo argument, else the git remote,
 * picks it: GitHub → `gh` with the arguments, input, output and exit code untouched, but for the named commands
 * `gh` does not have (lib/forge-threads.ts, lib/forge-train.ts) and the repeated reads answered over REST (lib/forge-rest.ts); a host with a
 * tea login → Gitea (lib/forge-gitea.ts). Run as `forge` in a session (extensions/forge-path.ts); outside one by the path
 * of scripts/bin/forge, or through a link to it (`pibbi-setup` offers one in ~/.local/bin).
 */
import { spawnSync } from "node:child_process";
import { type Address, hostnames, isGitHub, parseUrl } from "./lib/forge-address.ts";
import { commandOf, giteaRepo, hasLogin, read, runGitea } from "./lib/forge-gitea.ts";
import { runGitHubRest } from "./lib/forge-rest.ts";
import { spawnGh } from "./lib/forge-spawn.ts";
import { isThreadCommand, runGitHubThreads } from "./lib/forge-threads.ts";

/** What the arguments say about the repository: `OWNER/REPO` or one with a host. As in `gh`, an argument goes before GH_REPO. */
function explicitRepo(args: string[]): { repo?: string; address?: Address } {
	let value: string | undefined;
	let hostname: string | undefined;
	const positional: string[] = [];
	const { name, command, rest } = commandOf(args);
	// Read as the command reads them; of one Gitea's side lacks, only these two options are known.
	for (const token of read({ hostname: {}, ...command?.options }, command ? rest : args)) {
		if (token.arg === "--") break;
		if (token.name === undefined) positional.push(token.arg);
		// No repository has a space: such a value is text after an option only gh knows, as in `--body "-Reply to …"`.
		else if (token.name === "repo") value = token.value && !/\s/.test(token.value) ? token.value : value;
		else if (token.name === "hostname") hostname = token.value;
	}
	// `repo view` names its repository as an argument, in any form.
	if (name === "repo view") value ??= positional[0];
	// An issue's or a repository's URL in place of its number or name.
	const url = (command ? positional : positional.slice(1, 3)).find((a) => /^https?:\/\//.test(a));
	value ??= url?.replace(/\/(issues|pull|pulls)\/\d+.*$/, "") ?? process.env.GH_REPO;
	if (!value) return hostname ? { address: { ssh: false, hostname, port: "", path: "" } } : {};
	// A URL or `user@host:path`; `HOST:PORT/OWNER/REPO` would pass for an scp remote.
	if (value.includes("://") || value.includes("@")) return { address: parseUrl(value) };
	const parts = value.split("/");
	if (parts.length < 3) return { repo: value };
	return { address: parseUrl(`https://${value}`) };
}

function remoteAddress(): Address | undefined {
	const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
	const at = (remote: string) => parseUrl(git("remote", "get-url", remote));
	const remotes = git("remote").split("\n").filter(Boolean);
	// gh's order.
	const rank = (name: string) => ["origin", "github", "upstream"].indexOf(name);
	const [first] = remotes.sort((a, b) => rank(b) - rank(a));
	// A repository that moved to a Gitea may keep its old GitHub remote under a name gh puts first.
	if (first !== "origin" && remotes.includes("origin")) {
		const origin = at("origin");
		const names = origin ? hostnames(origin) : [];
		if (origin && !names.some(isGitHub) && hasLogin(origin, names)) return origin;
	}
	return first ? at(first) : undefined;
}

function gh(args: string[]): void {
	spawnGh(args, { stdio: "inherit" }, (code) => (process.exitCode = code));
}

/**
 * `forge repo key <owner/name>`: what the repository's files in Pibbi's stores (decisions, the merge
 * train's state) are named by. GitHub: the name as given; Gitea: as the work order names it, its host included.
 */
const wantsKey = (args: string[]) => args[0] === "repo" && args[1] === "key";

/** `forge repo gitea`: the repository as the work order names it when it is on Gitea, else an empty line. */
const wantsGitea = (args: string[]) => args[0] === "repo" && args[1] === "gitea";

function printKey(repo: string | undefined): void {
	if (!repo) throw new Error("usage: forge repo key <owner/name>");
	console.log(repo.replaceAll("/", "_"));
}

async function github(args: string[]): Promise<void> {
	try {
		if (wantsKey(args)) return printKey(args[2]);
		if (wantsGitea(args)) return console.log("");
		if (runGitHubRest(args)) return;
		if (!isThreadCommand(args)) return gh(args);
		await runGitHubThreads(args);
	} catch (error) {
		console.error(`forge: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}

function main(args: string[]): void {
	const explicit = explicitRepo(args);
	const address = explicit.address ?? remoteAddress();
	if (!address) return github(args);
	const names = hostnames(address);
	if (names.some(isGitHub)) return github(args);
	try {
		// An address without a path is a bare host: the repository is the remote's.
		const path = address.path || remoteAddress()?.path;
		const at = { ...address, path: path ?? "" };
		if (wantsKey(args)) return printKey(giteaRepo(at, names));
		if (wantsGitea(args)) return console.log(giteaRepo(at, names));
		runGitea(args, at, names, explicit.repo);
	} catch (error) {
		console.error(`forge: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}

main(process.argv.slice(2));
