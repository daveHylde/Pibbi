/**
 * The Gitea side of `forge`: which tea login a repository is on, requests through `tea api` (the token stays in tea's own
 * file), `gh`'s options and its `--json`/`--jq` output. The commands themselves are in forge-issues.ts, forge-prs.ts,
 * forge-runs.ts,
 * forge-api.ts and forge-train.ts.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Address } from "./forge-address.ts";
import { apiCommands } from "./forge-api.ts";
import { issueCommands } from "./forge-issues.ts";
import { prCommands } from "./forge-prs.ts";
import { runCommands } from "./forge-runs.ts";

/** An option of a command, under its `gh` name. Without `flag` it takes a value; `many` collects every one. */
export interface Option {
	short?: string;
	flag?: boolean;
	many?: boolean;
}

export interface Call {
	api: Api;
	/** `owner/repo`. */
	repo: string;
	args: string[];
	/** By long name: a string, `true` for a flag, a list for `many`. */
	options: Record<string, any>;
}

export interface Command {
	options: Record<string, Option>;
	/** How many arguments it takes at most. */
	args: number;
	run(call: Call): void;
}

interface Login {
	name: string;
	url: string;
	ssh_host?: string;
	default?: string | boolean;
}

export class Api {
	readonly login: string;
	constructor(login: string) {
		this.login = login;
	}

	/** One request. tea exits 0 whatever the status, so the status is read from the headers it prints. */
	request(method: string, path: string, body?: unknown): any {
		const text = this.text(path, method, body);
		return text.trim() ? JSON.parse(text) : undefined;
	}

	/** One request's answer as it came. */
	text(path: string, method = "GET", body?: unknown): string {
		return this.bytes(path, method, body).toString("utf8");
	}

	/** The same, for one that is not text. */
	bytes(path: string, method = "GET", body?: unknown): Buffer {
		const data = body === undefined ? [] : ["-d", "@-"];
		const done = spawnSync("tea", ["api", "--login", this.login, "-i", "-X", method, ...data, path], {
			input: body === undefined ? "" : JSON.stringify(body),
			maxBuffer: 256 * 1024 * 1024,
		});
		const headers = done.stderr?.toString() ?? "";
		const status = Number(/^HTTP\/[\d.]+ (\d{3})/m.exec(headers)?.[1]);
		if (!status) throw new Error(`${method} ${path}: ${headers.trim() || done.error?.message}`);
		if (status >= 400) throw new HttpError(status, `${method} ${path}: HTTP ${status}: ${done.stdout.toString().trim()}`);
		return done.stdout;
	}

	/** Every item of a paged list. The server caps a page at its own size, so the end is an empty page. */
	*all(path: string): Generator<any> {
		for (let page = 1; ; page++) {
			const items = this.request("GET", `${path}${path.includes("?") ? "&" : "?"}limit=50&page=${page}`);
			if (!items?.length) return; // an empty timeline page is null
			yield* items;
		}
	}
}

export class HttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

const howToLogIn = (hostname: string) => `tea login add --url https://${hostname}`;

function logins(hostname: string): Login[] {
	const done = spawnSync("tea", ["login", "list", "--output", "json"], { encoding: "utf8" });
	if ((done.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
		throw new Error(`tea is not installed, and ${hostname} is not GitHub. Install it (https://gitea.com/gitea/tea), then add the login: ${howToLogIn(hostname)}`);
	if (done.status !== 0) throw new Error(`tea login list: ${done.stderr?.trim()}`);
	return JSON.parse(done.stdout.trim() || "[]") ?? [];
}

/** Every login, tea's default first, and those whose web or SSH host is the address's. */
function loginsFor(address: Address, names: string[]) {
	const known = logins(address.hostname).map((login) => {
		const url = new URL(login.url);
		return { ...login, web: url, prefix: url.pathname.replace(/^\/+|\/+$/g, "") };
	});
	// Several logins on one Gitea: tea's default, else the first.
	known.sort((a, b) => Number(String(b.default) === "true") - Number(String(a.default) === "true"));
	const sameHost = known.filter((l) => names.includes(l.web.hostname) || names.includes(l.ssh_host?.split(":")[0] ?? ""));
	return { known, sameHost };
}

/** Whether a login is for the Gitea at `address`; without tea, none is. */
export function hasLogin(address: Address, names: string[]): boolean {
	try {
		const { known, sameHost } = loginsFor(address, names);
		return sameHost.some((l) => address.ssh || l.web.port === address.port) || (address.ssh && known.some((l) => hasSshAddress(l.name, address, names)));
	} catch {
		return false;
	}
}

/** The login and `owner/repo` of an address, with the web address and its path that login is for. */
function locate(address: Address, names: string[], repo: string | undefined): { login: string; repo: string; web: URL; prefix: string } {
	const { known, sameHost } = loginsFor(address, names);
	let found = sameHost.find((l) => address.ssh || l.web.port === address.port);
	// An SSH host can differ from the web address: each Gitea says what its repository's SSH address is.
	if (address.ssh && new Set(sameHost.map((l) => l.url)).size !== 1) found = known.find((l) => servesOverSsh(l.name, address, names, repo));
	if (!found) {
		const host = address.port ? `${address.hostname}:${address.port}` : address.hostname;
		// Over SSH the repository may be what is missing, on a Gitea whose SSH address this is.
		const there = address.ssh ? known.find((l) => hasSshAddress(l.name, address, names)) : undefined;
		if (there) throw new Error(`${repo ?? address.path} not found on ${host} (${there.url}, tea login ${there.name}), or that login cannot see it`);
		throw new Error(`no tea login for ${host}. Add it: ${howToLogIn(host)}${address.ssh ? " (the Gitea's web address, where it differs)" : ""}`);
	}
	let path = address.path;
	if (!address.ssh && found.prefix && path.startsWith(`${found.prefix}/`)) path = path.slice(found.prefix.length + 1);
	return { login: found.name, repo: repo ?? path, web: found.web, prefix: found.prefix };
}

/** The name of the repository at `address` in the stores: the same for every remote that reaches it. */
export function giteaRepo(address: Address, names: string[]): string {
	const { repo, web, prefix } = locate(address, names, undefined);
	return [web.host, prefix, repo].filter(Boolean).join("/");
}

function servesOverSsh(login: string, address: Address, names: string[], repo: string | undefined): boolean {
	return sshAddressOf(address, names, () => new Api(login).request("GET", `/repos/${repo ?? address.path}`));
}

/** Whether that Gitea's SSH address is this one, as any repository the login sees says. */
function hasSshAddress(login: string, address: Address, names: string[]): boolean {
	return sshAddressOf(address, names, () => new Api(login).request("GET", "/repos/search?limit=1").data[0]);
}

function sshAddressOf(address: Address, names: string[], repository: () => any): boolean {
	try {
		const ssh = new URL(repository().ssh_url.replace(/^ssh:/, "http:"));
		return names.includes(ssh.hostname) && (!address.port || address.port === (ssh.port || "80"));
	} catch {
		return false; // not on that Gitea, or it does not answer
	}
}

/**
 * `args` as `gh` reads them against `spec`: every argument, with no `name`, and every option, with its value where it has
 * one. An option `spec` lacks has no `option`; whether it takes the next argument is then not known.
 */
export function* read(spec: Record<string, Option>, args: string[]): Generator<{ arg: string; name?: string; option?: Option; value?: string }> {
	const all: Record<string, Option> = { repo: { short: "R" }, ...spec };
	const known = (name: string) => (Object.hasOwn(all, name) ? all[name] : undefined);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const long = /^--([^=]*)(?:=(.*))?$/s.exec(arg);
		if (long) {
			const [, name, attached] = long;
			const option = known(name);
			// The next argument is the value whatever it starts with: a body may start with "- ".
			yield { arg, name, option, value: option && !option.flag ? (attached ?? args[++i]) : attached };
		} else if (!arg.startsWith("-") || arg === "-") yield { arg };
		else
			// Shorthands run together, as in `-sd`; the first that takes a value takes the rest.
			for (let j = 1; j < arg.length; j++) {
				const name = Object.keys(all).find((n) => all[n].short === arg[j]);
				const option = name ? all[name] : undefined;
				const rest = arg.slice(j + 1);
				if (option?.flag && !rest.startsWith("=")) {
					yield { arg, name, option };
					continue;
				}
				const attached = rest.replace(/^=/, "");
				const value = option?.flag ? attached : option ? attached || args[++i] : undefined;
				yield { arg: option ? arg : `-${arg[j]}`, name: name ?? arg[j], option, value };
				break;
			}
	}
}

/** What a flag's attached value means, as in `gh`. */
const BOOLEANS: Record<string, boolean> = { 1: true, t: true, T: true, true: true, TRUE: true, True: true, 0: false, f: false, F: false, false: false, FALSE: false, False: false };

export function parse(command: string, spec: Record<string, Option>, args: string[]): { args: string[]; options: Record<string, any> } {
	const out = { args: [] as string[], options: {} as Record<string, any> };
	for (const { arg, name, option, value } of read(spec, args)) {
		if (name === undefined) {
			out.args.push(arg);
			continue;
		}
		if (!option) throw new Error(`${arg} is not covered on Gitea (forge ${command})`);
		if (option.flag) {
			const on = value === undefined ? true : BOOLEANS[value];
			if (on === undefined) throw new Error(`${arg}: --${name} is true or false`);
			out.options[name] = on;
		} else if (value === undefined) throw new Error(`${arg} needs a value`);
		else if (option.many) (out.options[name] ??= []).push(value);
		else out.options[name] = value;
	}
	return out;
}

/** `gh`'s `--json fields` and `--jq`, on the fields this command can answer. */
export function json(items: any, fields: Record<string, (item: any) => unknown>, options: Record<string, any>): boolean {
	if (options.json === undefined) {
		if (options.jq !== undefined) throw new Error("--jq needs --json");
		return false;
	}
	const wanted = String(options.json).split(",");
	const unknown = wanted.filter((f) => !Object.hasOwn(fields, f));
	if (unknown.length) throw new Error(`--json ${unknown.join(",")}: not covered on Gitea (covered: ${Object.keys(fields).join(",")})`);
	const pick = (item: any) => Object.fromEntries(wanted.map((f) => [f, fields[f](item)]));
	printJson(Array.isArray(items) ? items.map(pick) : pick(items), options.jq);
	return true;
}

/** `value` as `gh` prints it, filtered by `--jq`'s expression where there is one. */
export function printJson(value: unknown, jq: string | undefined): void {
	const text = JSON.stringify(value);
	if (jq === undefined) {
		console.log(text);
		return;
	}
	// gh prints a null as an empty line.
	const done = spawnSync("jq", ["-r", "-c", `(\n${jq}\n) | if . == null then "" else . end`], { input: text, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
	if (done.status !== 0) throw new Error(`jq: ${done.stderr?.trim() || "not installed; --jq needs it"}`);
	process.stdout.write(done.stdout);
}

/** The command `args` name, where Gitea's side has it, and the arguments after the name. */
export function commandOf(args: string[]): { name: string; command: Command | undefined; rest: string[] } {
	// Built here: the command files import this one.
	const commands: Record<string, Command> = { ...issueCommands, ...prCommands, ...runCommands, ...apiCommands, };
	// `api`'s path may follow its options.
	if (args[0] === "api") return { name: "api", command: commands.api, rest: args.slice(1) };
	const name = args.slice(0, 2).join(" ");
	return { name, command: commands[name], rest: args.slice(2) };
}

/** Runs `args` against the Gitea at `address`; throws what there is to say when it cannot. */
export function runGitea(args: string[], address: Address, names: string[], repo: string | undefined): void {
	// That `forge` is here, which takes no login.
	if (args.length === 1 && args[0] === "--version") {
		const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
		console.log(`forge version ${version} (Pibbi), for Gitea`);
		return;
	}
	const { name, command, rest } = commandOf(args);
	const { login, repo: found } = locate(address, names, repo);
	if (!command) throw new Error(`\`forge ${name}\` is not covered on Gitea`);
	const parsed = parse(name, command.options, rest);
	if (parsed.args.length > command.args) throw new Error(`forge ${name}: argument not covered on Gitea: ${parsed.args[command.args]}`);
	command.run({ api: new Api(login), repo: found, ...parsed });
}
