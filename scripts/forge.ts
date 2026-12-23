/**
 * `forge`: what `gh` does, on the forge the repository lives on (docs/adr/0005). The repo argument, else the git remote,
 * picks it: GitHub → `gh` with the arguments, input, output and exit code untouched, but for the named thread commands
 * `gh` does not have (lib/forge-threads.ts) and the repeated reads answered over REST (lib/forge-rest.ts); a host with a tea login → Gitea
 * (lib/forge-gitea.ts). Run as `forge` in a session (extensions/forge-path.ts), by the path of scripts/bin/forge outside.
 */
import { spawn, spawnSync } from "node:child_process";
import { commandOf, read, runGitea } from "./lib/forge-gitea.ts";
import { runGitHubRest } from "./lib/forge-rest.ts";
import { isThreadCommand, runGitHubThreads } from "./lib/forge-threads.ts";

/** Where a repository is: the host, and as much of its path as was said. */
export interface Address {
	ssh: boolean;
	hostname: string;
	/** "" for the scheme's own port, and for an scp-style remote. */
	port: string;
	/** `owner/repo`, after the web address's own path where there is one; "" for a bare `--hostname`. */
	path: string;
}

/** A remote URL as an address; nothing for a local path. */
function parseUrl(url: string): Address | undefined {
	const scheme = /^([a-z][a-z+]*):\/\//i.exec(url)?.[1].toLowerCase();
	if (scheme) {
		const ssh = scheme.includes("ssh");
		if (!ssh && !scheme.startsWith("http")) return undefined;
		// Parsed as http: URL knows no default port for ssh, and leaves its host as written.
		const u = new URL(url.replace(/^[^:]+/, ssh ? "http" : scheme));
		return { ssh, hostname: u.hostname, port: u.port, path: u.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "") };
	}
	const scp = /^(?:[^/@]+@)?([^/:]{2,}):(.*)$/.exec(url);
	return scp ? { ssh: true, hostname: scp[1], port: "", path: scp[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/, "") } : undefined;
}

/** What the arguments say about the repository: `OWNER/REPO` or one with a host. As in `gh`, an argument goes before GH_REPO. */
function explicitRepo(args: string[]): { repo?: string; address?: Address } {
	let value: string | undefined;
	let hostname: string | undefined;
	const positional: string[] = [];
	const { command, rest } = commandOf(args);
	// Read as the command reads them; of one Gitea's side lacks, only these two options are known.
	for (const token of read({ ...command?.options, hostname: {} }, command ? rest : args)) {
		if (token.arg === "--") break;
		if (token.name === undefined) positional.push(token.arg);
		else if (token.name === "repo") value = token.value || value;
		else if (token.name === "hostname") hostname = token.value;
	}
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
	const remotes = git("remote").split("\n").filter(Boolean);
	// gh's order.
	const rank = (name: string) => ["origin", "github", "upstream"].indexOf(name);
	const [first] = remotes.sort((a, b) => rank(b) - rank(a));
	return first ? parseUrl(git("remote", "get-url", first)) : undefined;
}

/** The host names an address stands for: an SSH one may be an alias in the SSH config. */
function hostnames(address: Address): string[] {
	if (!address.ssh) return [address.hostname];
	const config = spawnSync("ssh", ["-G", address.hostname], { encoding: "utf8" }).stdout ?? "";
	return [address.hostname, /^hostname (.+)$/m.exec(config)?.[1] ?? address.hostname];
}

const isGitHub = (hostname: string) => /^((www|api|ssh|gist)\.)?github\.com$/i.test(hostname);

function gh(args: string[]): void {
	const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
	const forward = (signal: NodeJS.Signals) => child.kill(signal);
	// Before gh starts: a signal without a handler ends forge at once and would leave gh running.
	for (const signal of signals) process.on(signal, forward);
	const child = spawn("gh", args, { stdio: "inherit" });
	child.on("error", (error: NodeJS.ErrnoException) => {
		console.error(error.code === "ENOENT" ? "forge: gh is not installed: https://cli.github.com" : `forge: ${error.message}`);
		process.exitCode = 1;
	});
	child.on("exit", (code, signal) => {
		for (const s of signals) process.off(s, forward);
		if (signal) process.kill(process.pid, signal);
		else process.exitCode = code ?? 1;
	});
}

function github(args: string[]): void {
	try {
		if (runGitHubRest(args)) return;
		if (!isThreadCommand(args)) return gh(args);
		runGitHubThreads(args);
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
		runGitea(args, { ...address, path: path ?? "" }, names, explicit.repo);
	} catch (error) {
		console.error(`forge: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}

main(process.argv.slice(2));
