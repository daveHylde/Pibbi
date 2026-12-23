/** How a remote or a repository argument says where a repository is, and how its name is written in Pibbi's stores. */
import { spawnSync } from "node:child_process";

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
export function parseUrl(url: string): Address | undefined {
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

/** The host names an address stands for: an SSH one may be an alias in the SSH config. */
export function hostnames(address: Address): string[] {
	if (!address.ssh) return [address.hostname];
	const config = spawnSync("ssh", ["-G", address.hostname], { encoding: "utf8" }).stdout ?? "";
	return [address.hostname, /^hostname (.+)$/m.exec(config)?.[1] ?? address.hostname];
}

export const isGitHub = (hostname: string) => /^((www|api|ssh|gist)\.)?github\.com$/i.test(hostname);

/**
 * A repository as the stores and `--repo` name it: GitHub's `owner/name`, another forge's with its web host (and port and
 * path) before it, so that the two are never the same.
 */
export const REPO_NAME = /^(?!([\w-]+\.)?github\.com\/)([\w.-]+(:\d+)?\/)*[\w.-]+\/[\w.-]+$/i;
export const onGitea = (repo: string) => repo.split("/").length > 2;
