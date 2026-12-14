/**
 * servers.ts — language-server registry, merged with ~/.pi/agent/pi-lsp.json.
 *
 * Config shape (all optional):
 * {
 *   "autoDiagnostics": true,          // append diagnostics to edit/write results
 *   "maxAutoDiagnostics": 8,         // cap lines appended per edit
 *   "servers": [                     // add or override profiles by id
 *     { "id": "typescript", "command": ["typescript-language-server", "--stdio"] },
 *     { "id": "pyright", "languages": ["py"], "command": ["pyright-langserver", "--stdio"] }
 *   ]
 * }
 */

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface ServerProfile {
	id: string;
	/** file extensions (no dot) this server handles */
	languages: string[];
	/** argv for the server process */
	command: string[];
	/** passed to LSP initialize as initializationOptions */
	initializationOptions?: unknown;
	/** answers the server's workspace/configuration requests (dotted section), and is pushed once after initialized */
	settings?: Record<string, unknown>;
	/** set false to disable a profile */
	enabled?: boolean;
}

export interface LspConfig {
	autoDiagnostics: boolean;
	maxAutoDiagnostics: number;
	servers: ServerProfile[];
}

export const CONFIG_PATH = path.join(os.homedir(), ".pi", "agent", "pi-lsp.json");

const DEFAULT_SERVERS: ServerProfile[] = [
	{
		id: "typescript",
		languages: ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"],
		command: ["typescript-language-server", "--stdio"],
		// The syntax server answers navigation from the open file alone while the project loads:
		// off for typescript-language-server (initializationOptions) and vtsls (settings).
		// vtsls otherwise runs its bundled TypeScript, whose lib can disagree with the repo's tsc.
		initializationOptions: { tsserver: { useSyntaxServer: "never" } },
		settings: { typescript: { tsserver: { useSyntaxServer: "never" } }, vtsls: { autoUseWorkspaceTsdk: true } },
	},
	{ id: "rust", languages: ["rs"], command: ["rust-analyzer"] },
	{ id: "lua", languages: ["lua"], command: ["lua-language-server"] },
	{ id: "go", languages: ["go"], command: ["gopls"] },
	{ id: "python", languages: ["py"], command: ["pyright-langserver", "--stdio"] },
	{ id: "bash", languages: ["sh", "bash"], command: ["bash-language-server", "start"] },
];

export async function loadConfig(): Promise<LspConfig> {
	const config: LspConfig = {
		autoDiagnostics: true,
		maxAutoDiagnostics: 8,
		servers: DEFAULT_SERVERS.map((s) => ({ ...s })),
	};
	try {
		const raw = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8")) as Partial<LspConfig> & {
			servers?: ServerProfile[];
		};
		if (typeof raw.autoDiagnostics === "boolean") config.autoDiagnostics = raw.autoDiagnostics;
		if (typeof raw.maxAutoDiagnostics === "number") config.maxAutoDiagnostics = raw.maxAutoDiagnostics;
		for (const entry of raw.servers ?? []) {
			if (!entry?.id) continue;
			const idx = config.servers.findIndex((s) => s.id === entry.id);
			if (idx >= 0) config.servers[idx] = { ...config.servers[idx], ...entry };
			else config.servers.push(entry);
		}
	} catch {
		/* no config file — defaults */
	}
	return config;
}

export function profileForFile(config: LspConfig, filePath: string): ServerProfile | undefined {
	// Extensionless files (Dockerfile, Makefile) match by lowercased name.
	const ext = path.extname(filePath).slice(1).toLowerCase() || path.basename(filePath).toLowerCase();
	return config.servers.find((s) => s.enabled !== false && s.languages.includes(ext));
}
