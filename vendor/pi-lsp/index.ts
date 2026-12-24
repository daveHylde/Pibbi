/**
 * pi-lsp — language servers wired into pi.
 *
 * Tools: lsp_diagnostics, lsp_definition, lsp_references, lsp_hover,
 * lsp_symbols, lsp_rename. Plus automatic diagnostics appended to every
 * edit/write tool result (silence = clean), and /lsp for status.
 *
 * Language servers are spawned per workspace root (git root preferred) and
 * reused across turns and across the sessions of one process (in-process
 * subagents included). Positions in tool inputs are 1-based.
 */

import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import * as path from "node:path";
import { Type } from "typebox";
import { applyWorkspaceEdit, LspClient, type LspDiagnostic } from "./lsp-client.ts";
import { CONFIG_PATH, loadConfig, profileForFile, type LspConfig, type ServerProfile } from "./servers.ts";
import { recordGuard } from "../../extensions/usage-stats.ts";

interface ClientRecord {
	client: LspClient;
	profile: ServerProfile;
	root: string;
}

/**
 * Language servers shared by every session in this process, so an in-process subagent reuses a
 * warm server instead of cold-starting its own. Kept on `globalThis` because Pi loads extensions
 * without a module cache; the last session to shut down stops the servers.
 */
interface ServerPool {
	clients: Map<string, ClientRecord>;
	starting: Map<string, Promise<ClientRecord | { error: string }>>;
	sessions: number;
}

const POOL_KEY = Symbol.for("pibbi.pi-lsp.pool");

function serverPool(): ServerPool {
	const g = globalThis as typeof globalThis & { [POOL_KEY]?: ServerPool };
	return (g[POOL_KEY] ??= { clients: new Map(), starting: new Map(), sessions: 0 });
}

export default function lspExtension(pi: ExtensionAPI) {
	let configPromise: Promise<LspConfig> | undefined;
	const pool = serverPool();
	const clients = pool.clients;
	pool.sessions++;
	const startFailures = new Map<string, string>();
	const notifiedFailures = new Set<string>();
	const rootCache = new Map<string, string>();

	function config(): Promise<LspConfig> {
		if (!configPromise) configPromise = loadConfig();
		return configPromise;
	}

	async function rootFor(cwd: string): Promise<string> {
		const cached = rootCache.get(cwd);
		if (cached) return cached;
		const root = await new Promise<string>((resolve) => {
			execFile("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 3000 }, (err, stdout) => {
				resolve(err ? cwd : String(stdout).trim() || cwd);
			});
		});
		rootCache.set(cwd, root);
		return root;
	}

	/** Lazily start the language server responsible for filePath. */
	async function clientFor(cwd: string, filePath: string, ctx?: { ui?: ExtensionContext["ui"] }): Promise<ClientRecord | { error: string }> {
		const cfg = await config();
		const profile = profileForFile(cfg, filePath);
		if (!profile) {
			return { error: `no language server configured for .${path.extname(filePath).slice(1)} files (see ${CONFIG_PATH})` };
		}
		const root = await rootFor(cwd);
		const key = `${profile.id}:${root}`;
		const existing = clients.get(key);
		if (existing?.client.alive) return existing;
		const pending = pool.starting.get(key);
		if (pending) return pending;
		const started = startClient(profile, root, key, ctx).finally(() => pool.starting.delete(key));
		pool.starting.set(key, started);
		return started;
	}

	async function startClient(profile: ServerProfile, root: string, key: string, ctx?: { ui?: ExtensionContext["ui"] }): Promise<ClientRecord | { error: string }> {
		const failKey = `${profile.id}:${root}`;
		const client = new LspClient(profile.id, profile.command, root, profile.initializationOptions, profile.settings);
		try {
			await client.start();
		} catch (e) {
			const message = String(e instanceof Error ? e.message : e);
			startFailures.set(failKey, message);
			clients.delete(key);
			if (!notifiedFailures.has(failKey)) {
				notifiedFailures.add(failKey);
				ctx?.ui?.notify(`pi-lsp: ${profile.id} failed to start (${message})`, "warning");
			}
			return { error: `language server ${profile.id} failed to start: ${message}` };
		}
		startFailures.delete(failKey);
		const record: ClientRecord = { client, profile, root };
		clients.set(key, record);
		return record;
	}

	function resolvePath(cwd: string, p: string): string {
		return path.resolve(cwd, p);
	}

	function rel(root: string, p: string): string {
		const r = path.relative(root, p);
		return r && !r.startsWith("..") ? r : p;
	}

	function formatDiag(root: string, d: LspDiagnostic): string {
		const loc = `${rel(root, d.path)}:${d.line}:${d.character}`;
		const src = d.source ? ` (${d.source})` : "";
		return `${d.severity} ${loc} ${d.message}${src}`;
	}

	async function diagnosticsFor(cwd: string, filePath: string, ctx?: { ui?: ExtensionContext["ui"] }): Promise<{ items: LspDiagnostic[]; root: string } | { error: string }> {
		const rec = await clientFor(cwd, filePath, ctx);
		if ("error" in rec) return rec;
		try {
			const items = await rec.client.diagnostics(filePath);
			return { items, root: rec.root };
		} catch (e) {
			return { error: String(e instanceof Error ? e.message : e) };
		}
	}

	// ── automatic diagnostics after file edits ────────────────────────────────
	pi.on("tool_result", async (event) => {
		try {
			const toolName = (event as { toolName?: string }).toolName;
			if (toolName !== "edit" && toolName !== "write") return;
			const input = event.input as { path?: unknown; file_path?: unknown };
			const rawPath = input?.path ?? input?.file_path;
			if (typeof rawPath !== "string" || !rawPath) return;
			const cfg = await config();
			if (!cfg.autoDiagnostics) return;
			const cwd = process.cwd();
			const filePath = resolvePath(cwd, rawPath);
			const timeout = new Promise<{ items: LspDiagnostic[]; root: string } | { error: string }>((resolve) =>
				setTimeout(() => resolve({ items: [], root: cwd }), 4000),
			);
			const result = await Promise.race([diagnosticsFor(cwd, filePath), timeout]);
			if ("error" in result || result.items.length === 0) return;
			const errors = result.items.filter((d) => d.severity === "error").length;
			const warnings = result.items.filter((d) => d.severity === "warning").length;
			const shown = result.items.slice(0, cfg.maxAutoDiagnostics);
			const lines = shown.map((d) => formatDiag(result.root, d));
			const more = result.items.length > shown.length ? `\n… and ${result.items.length - shown.length} more (use lsp_diagnostics; enable_tools lsp if absent)` : "";
			const block = `\n\n<pi-lsp ${errors} error(s), ${warnings} warning(s)>\n${lines.join("\n")}${more}\n</pi-lsp>`;
			recordGuard(pi, "lsp-diagnostics");
			return { content: [...event.content, { type: "text", text: block }] };
		} catch {
			/* never disturb tool results */
		}
	});

	// ── tools ─────────────────────────────────────────────────────────────────
	const pathParam = Type.String({ description: "File path, absolute or relative to the working directory" });
	const lineParam = Type.Number({ description: "1-based line number" });
	const charParam = Type.Number({ description: "1-based character (column) number" });

	function ok(text: string) {
		return { content: [{ type: "text" as const, text }], details: undefined };
	}

	function fail(text: string) {
		return { content: [{ type: "text" as const, text }], isError: true, details: undefined };
	}

	pi.registerTool({
		name: "lsp_diagnostics",
		label: "LSP Diagnostics",
		description:
			"Get compiler/lint diagnostics for a file from its language server (type errors, syntax errors, warnings). Positions are 1-based. Diagnostics are also appended automatically after edit/write when a language server covers the file; use this to check a file you did not just edit.",
		promptSnippet: "lsp_diagnostics — LSP type/lint errors for a file",
		parameters: Type.Object({ path: pathParam }),
		async execute(_id, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const result = await diagnosticsFor(ctx.cwd, filePath);
			if ("error" in result) return fail(`lsp_diagnostics: ${result.error}`);
			if (result.items.length === 0) return ok(`No diagnostics for ${rel(result.root, filePath)} (clean)`);
			const errors = result.items.filter((d) => d.severity === "error").length;
			const warnings = result.items.filter((d) => d.severity === "warning").length;
			const shown = result.items.slice(0, 30);
			const more = result.items.length > shown.length ? `\n… and ${result.items.length - shown.length} more` : "";
			return {
				content: [
					{
						type: "text",
						text: `${errors} error(s), ${warnings} warning(s) in ${rel(result.root, filePath)}\n${shown.map((d) => formatDiag(result.root, d)).join("\n")}${more}`,
					},
				],
				details: undefined,
			};
		},
	});

	pi.registerTool({
		name: "lsp_definition",
		label: "LSP Definition",
		description: "Jump to the definition of the symbol at a position (1-based line/character) using the language server. Prefer over text search when precise.",
		promptSnippet: "lsp_definition — go to symbol definition",
		parameters: Type.Object({ path: pathParam, line: lineParam, character: charParam }),
		async execute(_id, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const rec = await clientFor(ctx.cwd, filePath);
			if ("error" in rec) return fail(`lsp_definition: ${rec.error}`);
			try {
				const locs = await rec.client.definition(filePath, params.line, params.character, signal);
				if (!locs.length) return ok("No definition found");
				return ok(locs.slice(0, 20).map((l) => `${rel(rec.root, l.path)}:${l.line}:${l.character}`).join("\n"));
			} catch (e) {
				return fail(`lsp_definition: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	pi.registerTool({
		name: "lsp_references",
		label: "LSP References",
		description: "Find all references to the symbol at a position (1-based line/character) across the workspace, including the declaration. Prefer over grep for rename planning.",
		promptSnippet: "lsp_references — find symbol usages workspace-wide",
		parameters: Type.Object({ path: pathParam, line: lineParam, character: charParam }),
		async execute(_id, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const rec = await clientFor(ctx.cwd, filePath);
			if ("error" in rec) return fail(`lsp_references: ${rec.error}`);
			try {
				const locs = await rec.client.references(filePath, params.line, params.character, signal);
				if (!locs.length) return ok("No references found");
				const shown = locs.slice(0, 50);
				const more = locs.length > shown.length ? `\n… and ${locs.length - shown.length} more` : "";
				return ok(`${locs.length} reference(s)\n${shown.map((l) => `${rel(rec.root, l.path)}:${l.line}:${l.character}`).join("\n")}${more}`);
			} catch (e) {
				return fail(`lsp_references: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	pi.registerTool({
		name: "lsp_hover",
		label: "LSP Hover",
		description: "Type information and documentation for the symbol at a position (1-based line/character).",
		promptSnippet: "lsp_hover — types and docs at a position",
		parameters: Type.Object({ path: pathParam, line: lineParam, character: charParam }),
		async execute(_id, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const rec = await clientFor(ctx.cwd, filePath);
			if ("error" in rec) return fail(`lsp_hover: ${rec.error}`);
			try {
				const text = await rec.client.hover(filePath, params.line, params.character, signal);
				return ok(text ?? "No hover information");
			} catch (e) {
				return fail(`lsp_hover: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	pi.registerTool({
		name: "lsp_symbols",
		label: "LSP Symbols",
		description: "Outline of a file: classes, functions, methods, types with their positions (1-based). Good for orienting in an unfamiliar file.",
		promptSnippet: "lsp_symbols — file outline",
		parameters: Type.Object({ path: pathParam }),
		async execute(_id, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const rec = await clientFor(ctx.cwd, filePath);
			if ("error" in rec) return fail(`lsp_symbols: ${rec.error}`);
			try {
				const symbols = await rec.client.documentSymbols(filePath, signal);
				if (!symbols.length) return ok("No symbols found");
				const shown = symbols.slice(0, 100);
				const more = symbols.length > shown.length ? `\n… and ${symbols.length - shown.length} more` : "";
				return {
					content: [
						{
							type: "text",
							text: shown.map((s) => `${s.name}  [${s.kind}]  ${s.line}:${s.character}`).join("\n") + more,
						},
					],
					details: undefined,
				};
			} catch (e) {
				return fail(`lsp_symbols: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	pi.registerTool({
		name: "lsp_rename",
		label: "LSP Rename",
		description:
			"Rename a symbol across the entire workspace using the language server (propagates through re-exports, imports and all files). Positions are 1-based. This rewrites files — inspect with lsp_references first if unsure.",
		promptSnippet: "lsp_rename — semantic rename across the workspace",
		promptGuidelines: [
			"Prefer lsp_rename over manual find/replace for symbol renames — it follows the language's semantics (imports, re-exports, overloads).",
		],
		parameters: Type.Object({ path: pathParam, line: lineParam, character: charParam, newName: Type.String({ description: "The new name for the symbol" }) }),
		executionMode: "sequential",
		async execute(_id, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const filePath = resolvePath(ctx.cwd, params.path);
			const rec = await clientFor(ctx.cwd, filePath);
			if ("error" in rec) return fail(`lsp_rename: ${rec.error}`);
			try {
				const edit = await rec.client.rename(filePath, params.line, params.character, params.newName, signal);
				if (!edit) return ok("Rename not supported at this position");
				const applied = await applyWorkspaceEdit(edit, withFileMutationQueue);
				await rec.client.syncDocuments(applied.paths); // keep the server's view in step with disk
				const errors = applied.errors.length ? `\nerrors:\n${applied.errors.join("\n")}` : "";
				return {
					content: [
						{
							type: "text",
							text: `Renamed to "${params.newName}": ${applied.edits} edit(s) in ${applied.files} file(s)${errors}`,
						},
					],
					isError: applied.errors.length > 0,
					details: undefined,
				};
			} catch (e) {
				return fail(`lsp_rename: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	// ── /lsp ──────────────────────────────────────────────────────────────────
	pi.registerCommand("lsp", {
		description: "Show language server status (/lsp restart to restart all)",
		handler: async (args, ctx) => {
			if (args.trim() === "restart") {
				for (const [, rec] of clients) await rec.client.stop().catch(() => undefined);
				clients.clear();
				startFailures.clear();
				notifiedFailures.clear();
				ctx.ui.notify("pi-lsp: all language servers stopped (restart on next use)", "info");
				return;
			}
			const cfg = await config();
			const lines: string[] = [`config: ${CONFIG_PATH}`, `autoDiagnostics: ${cfg.autoDiagnostics ? "on" : "off"}`, ""];
			for (const profile of cfg.servers) {
				const recs = [...clients.entries()].filter(([k]) => k.startsWith(`${profile.id}:`));
				const state = recs.some(([, r]) => r.client.alive)
					? `running (${recs.find(([, r]) => r.client.alive)?.[1].root ?? ""})`
					: startFailures.has(`${profile.id}:`)
						? `failed: ${startFailures.get(`${profile.id}:`)}`
						: "idle";
				lines.push(`${profile.id}  [${profile.languages.join(",")}]  ${profile.command.join(" ")}  → ${state}`);
			}
			await ctx.ui.select("pi-lsp status", lines);
		},
	});

	// ── cleanup on session shutdown ───────────────────────────────────────────
	let shutDown = false;
	pi.on("session_shutdown", async () => {
		if (shutDown) return;
		shutDown = true;
		pool.sessions--;
		if (pool.sessions > 0) return;
		for (const [, rec] of clients) await rec.client.stop().catch(() => undefined);
		clients.clear();
	});
}
