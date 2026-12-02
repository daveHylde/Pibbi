/**
 * adapters.ts — debug adapter registry, merged with ~/.pi/agent/pi-dap.json.
 *
 * Profiles are templates. Placeholders substituted anywhere in `command`/`launch`:
 *   {port}     free TCP port chosen for the adapter
 *   {program}  the program/package/script to debug
 *   {cwd}      working directory for the debuggee
 *   {args}     the debuggee argument ARRAY (a "{args}" string becomes an array)
 *
 * Config example (add a profile or override by id):
 * {
 *   "adapters": [
 *     { "id": "go", "command": ["dlv", "dap", "--listen=127.0.0.1:{port}"] },
 *     { "id": "node", "languages": ["js"], "transport": "stdio",
 *       "command": ["node", "--inspect-brk", "{program}"],
 *       "launch": { "request": "launch", "program": "{program}", "args": "{args}" } }
 *   ]
 * }
 */

import { promises as fs } from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { DapLaunchTarget } from "./dap-client.ts";

export interface AdapterProfile {
	id: string;
	languages: string[];
	transport: "tcp" | "stdio";
	command: string[];
	launch: Record<string, unknown>;
	env?: Record<string, string>;
	enabled?: boolean;
}

export const CONFIG_PATH = path.join(os.homedir(), ".pi", "agent", "pi-dap.json");

const DEFAULT_ADAPTERS: AdapterProfile[] = [
	{
		id: "go",
		languages: ["go"],
		transport: "tcp",
		command: ["dlv", "dap", "--listen=127.0.0.1:{port}"],
		launch: { request: "launch", mode: "debug", program: "{program}", cwd: "{cwd}", args: "{args}" },
	},
	{
		id: "python",
		languages: ["py"],
		transport: "tcp",
		command: ["python3", "-m", "debugpy.adapter", "--host", "127.0.0.1", "--port", "{port}"],
		launch: {
			request: "launch",
			type: "debugpy",
			program: "{program}",
			cwd: "{cwd}",
			args: "{args}",
			console: "internalConsole",
			redirectOutput: true,
		},
	},
	{
		id: "lldb",
		languages: ["c", "cc", "cpp", "cxx", "h", "hpp", "rs"],
		transport: "stdio",
		command: ["lldb-dap"],
		launch: { request: "launch", type: "lldb-dap", program: "{program}", cwd: "{cwd}", args: "{args}" },
	},
];

export async function loadConfig(): Promise<AdapterProfile[]> {
	const adapters = DEFAULT_ADAPTERS.map((a) => ({ ...a }));
	try {
		const raw = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8")) as { adapters?: AdapterProfile[] };
		for (const entry of raw.adapters ?? []) {
			if (!entry?.id) continue;
			const idx = adapters.findIndex((a) => a.id === entry.id);
			if (idx >= 0) adapters[idx] = { ...adapters[idx], ...entry };
			else adapters.push(entry);
		}
	} catch {
		/* no config file — defaults */
	}
	return adapters;
}

export function profileForLanguage(adapters: AdapterProfile[], language: string): AdapterProfile | undefined {
	const lang = language.toLowerCase().replace(/^\./, "");
	return adapters.find((a) => a.enabled !== false && a.languages.includes(lang));
}

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const port = (server.address() as net.AddressInfo).port;
			server.close(() => resolve(port));
		});
	});
}

function substitute(value: unknown, vars: Record<string, unknown>): unknown {
	if (typeof value === "string") {
		if (value === "{args}") return vars.args;
		return value
			.replaceAll("{port}", String(vars.port))
			.replaceAll("{program}", String(vars.program))
			.replaceAll("{cwd}", String(vars.cwd));
	}
	if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
	}
	return value;
}

/** Expand a profile template into a concrete launch target. */
export async function materialize(
	profile: AdapterProfile,
	opts: { program: string; args: string[]; cwd: string },
): Promise<DapLaunchTarget> {
	const port = profile.transport === "tcp" ? await freePort() : 0;
	const vars = { port, program: opts.program, cwd: opts.cwd, args: opts.args };
	return {
		transport: profile.transport,
		command: substitute(profile.command, vars) as string[],
		port,
		launch: substitute(profile.launch, vars) as Record<string, unknown>,
		env: profile.env,
		cwd: opts.cwd,
	};
}
