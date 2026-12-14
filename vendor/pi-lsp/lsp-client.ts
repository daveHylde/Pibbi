/**
 * lsp-client.ts — minimal LSP client engine (stdio JSON-RPC with Content-Length framing).
 *
 * One LspClient = one language server child process for one workspace root.
 * Input positions are 1-based (line, character) as models think; LSP's 0-based
 * coordinates are converted at the boundary.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface LspDiagnostic {
	path: string;
	line: number;
	character: number;
	endLine?: number;
	endCharacter?: number;
	severity: "error" | "warning" | "info" | "hint";
	message: string;
	source?: string;
	code?: string | number;
}

export interface LspLocation {
	path: string;
	line: number;
	character: number;
	endLine?: number;
	endCharacter?: number;
}

export interface LspSymbol {
	name: string;
	kind: string;
	line: number;
	character: number;
	detail?: string;
	children?: LspSymbol[];
}

export interface WorkspaceEditApplyResult {
	files: number;
	edits: number;
	paths: string[];
	errors: string[];
}

const SEVERITY_NAMES: Record<number, LspDiagnostic["severity"]> = {
	1: "error",
	2: "warning",
	3: "info",
	4: "hint",
};

const SYMBOL_KINDS = [
	"File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field",
	"Constructor", "Enum", "Interface", "Function", "Variable", "Constant", "String",
	"Number", "Boolean", "Array", "Object", "Key", "Null", "EnumMember", "Struct",
	"Event", "Operator", "TypeParameter",
];

// LSP languageIds that differ from the file extension; anything else uses the extension (or bare name, e.g. dockerfile).
const LANGUAGE_IDS: Record<string, string> = {
	ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact",
	js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact",
	cs: "csharp", yml: "yaml", sh: "shellscript", bash: "shellscript", md: "markdown",
	rs: "rust", py: "python", htm: "html",
};

export function languageId(filePath: string): string {
	const key = path.extname(filePath).slice(1).toLowerCase() || path.basename(filePath).toLowerCase();
	return LANGUAGE_IDS[key] ?? key;
}

function uriToPath(uri: string): string {
	if (!uri.startsWith("file://")) return uri;
	return fileURLToPath(uri);
}

function pathToUri(p: string): string {
	return pathToFileURL(p).toString();
}

function offsetAt(text: string, line: number, character: number): number {
	// 0-based line/character → absolute string offset
	const lines = text.split("\n");
	let offset = 0;
	for (let i = 0; i < Math.min(line, lines.length); i++) offset += lines[i].length + 1;
	return offset + character;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
	method: string;
	timer: NodeJS.Timeout;
}

interface DocState {
	version: number;
	text: string;
	open: boolean;
}

/** The value at a dotted `section` ("typescript.tsserver") of a server's settings, or null. */
function settingAt(settings: Record<string, unknown> | undefined, section: string | undefined): unknown {
	let value: unknown = settings ?? null;
	for (const key of section ? section.split(".") : []) {
		value = value !== null && typeof value === "object" ? ((value as Record<string, unknown>)[key] ?? null) : null;
	}
	return value ?? null;
}

export class LspClient {
	readonly serverId: string;
	private command: string[];
	private rootPath: string;
	private initOptions: unknown;
	private settings: Record<string, unknown> | undefined;
	private proc: ChildProcessWithoutNullStreams | undefined;
	private nextId = 1;
	private pending = new Map<number, Pending>();
	private buf = Buffer.alloc(0);
	private docs = new Map<string, DocState>();
	private docLocks = new Map<string, Promise<void>>();
	private published = new Map<string, { items: LspDiagnostic[]; at: number }>();
	private supportsPull = true;
	started = false;
	alive = false;
	lastStderr = "";
	serverCapabilities: Record<string, unknown> = {};
	/** Longest a navigation query waits for the server to finish loading the project. */
	readyTimeoutMs = 120_000;
	/** Work-done progress tokens the server has begun and not yet ended (project loading, indexing). */
	private activeProgress = new Set<string>();
	/** Last start, document open or progress event: servers begin reporting load shortly after these. */
	private lastActivityAt = 0;

	constructor(serverId: string, command: string[], rootPath: string, initOptions?: unknown, settings?: Record<string, unknown>) {
		this.serverId = serverId;
		this.command = command;
		this.rootPath = rootPath;
		this.initOptions = initOptions;
		this.settings = settings;
	}

	async start(): Promise<void> {
		if (this.started && this.alive) return;
		this.started = true;
		const proc = spawn(this.command[0], this.command.slice(1), {
			cwd: this.rootPath,
			stdio: ["pipe", "pipe", "pipe"],
			env: process.env,
		});
		this.proc = proc;
		proc.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
		proc.stderr?.on("data", (chunk: Buffer) => {
			this.lastStderr = (this.lastStderr + chunk.toString("utf8")).slice(-4000);
		});
		proc.on("error", (err) => {
			this.alive = false;
			this.failAllPending(new Error(`language server ${this.serverId} failed: ${err.message}`));
		});
		proc.on("exit", () => {
			this.alive = false;
			this.docs.clear();
			this.activeProgress.clear();
			this.failAllPending(new Error(`language server ${this.serverId} exited`));
		});

		const result = (await this.request(
			"initialize",
			{
				processId: process.pid,
				rootUri: pathToUri(this.rootPath),
				rootPath: this.rootPath,
				workspaceFolders: [{ uri: pathToUri(this.rootPath), name: path.basename(this.rootPath) }],
				initializationOptions: this.initOptions ?? undefined,
				capabilities: {
					textDocument: {
						synchronization: { dynamicRegistration: false, didSave: true },
						publishDiagnostics: { relatedInformation: true, versionSupport: true },
						hover: { contentFormat: ["markdown", "plaintext"] },
						definition: { linkSupport: true },
						references: {},
						documentSymbol: { hierarchicalDocumentSymbolSupport: true },
						rename: { prepareSupport: false },
						diagnostic: { dynamicRegistration: false, interFileDependencies: true, workspaceDiagnostics: false },
						codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: [] } } },
					},
					workspace: {
						workspaceFolders: true,
						applyEdit: false,
						workspaceEdit: { documentChanges: true },
						configuration: true,
					},
					window: { workDoneProgress: true },
				},
			},
			30_000,
		)) as { capabilities?: Record<string, unknown> };
		this.serverCapabilities = result?.capabilities ?? {};
		this.alive = true;
		this.lastActivityAt = Date.now();
		this.notify("initialized", {});
		// vtsls applies some settings (autoUseWorkspaceTsdk) only when pushed, not when asked for.
		if (this.settings) this.notify("workspace/didChangeConfiguration", { settings: this.settings });
	}

	async stop(): Promise<void> {
		if (!this.proc || !this.alive) return;
		try {
			await this.request("shutdown", {}, 3_000);
			this.notify("exit", {});
		} catch {
			/* fall through to kill */
		}
		this.alive = false;
		this.proc.kill();
		this.proc = undefined;
	}

	// ── protocol plumbing ─────────────────────────────────────────────────────

	request<T = unknown>(method: string, params: unknown, timeoutMs = 15_000): Promise<T> {
		if (!this.proc || !this.proc.stdin.writable) {
			// Name the program: a failed spawn (a missing `gopls`, say) reaches here
			// before the process error does, and the caller's message is the only
			// thing the user sees, so it has to say what was tried.
			return Promise.reject(new Error(`language server ${this.serverId} is not running (${this.command.join(" ")})`));
		}
		const id = this.nextId++;
		const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }), "utf8");
		const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "ascii");
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`lsp ${this.serverId}: ${method} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: resolve as (v: unknown) => void,
				reject,
				method,
				timer,
			});
			this.proc?.stdin.write(Buffer.concat([header, payload]));
		});
	}

	notify(method: string, params: unknown): void {
		if (!this.proc || !this.proc.stdin.writable) return;
		const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, params }), "utf8");
		const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "ascii");
		this.proc.stdin.write(Buffer.concat([header, payload]));
	}

	private failAllPending(err: Error): void {
		for (const [, p] of this.pending) {
			clearTimeout(p.timer);
			p.reject(err);
		}
		this.pending.clear();
	}

	private onData(chunk: Buffer): void {
		this.buf = Buffer.concat([this.buf, chunk]);
		for (;;) {
			const headerEnd = this.buf.indexOf("\r\n\r\n");
			if (headerEnd === -1) return;
			const header = this.buf.subarray(0, headerEnd).toString("ascii");
			const m = /content-length:\s*(\d+)/i.exec(header);
			const start = headerEnd + 4;
			if (!m) {
				this.buf = this.buf.subarray(start);
				continue;
			}
			const len = Number.parseInt(m[1], 10);
			if (this.buf.length < start + len) return;
			const body = this.buf.subarray(start, start + len).toString("utf8");
			this.buf = this.buf.subarray(start + len);
			let msg: {
				id?: number;
				method?: string;
				result?: unknown;
				error?: { code?: number; message?: string };
				params?: unknown;
			};
			try {
				msg = JSON.parse(body);
			} catch {
				continue;
			}
			this.handleMessage(msg);
		}
	}

	private handleMessage(msg: {
		id?: number;
		method?: string;
		result?: unknown;
		error?: { code?: number; message?: string };
		params?: unknown;
	}): void {
		// response to our request
		if (msg.id !== undefined && msg.method === undefined) {
			const p = this.pending.get(msg.id);
			if (!p) return;
			this.pending.delete(msg.id);
			clearTimeout(p.timer);
			if (msg.error) {
				const err = new Error(`lsp ${this.serverId}: ${msg.error.message ?? "request failed"}`);
				(err as { code?: number }).code = msg.error.code;
				p.reject(err);
			} else {
				p.resolve(msg.result);
			}
			return;
		}
		// server → client request: answer with benign defaults so servers never hang
		if (msg.id !== undefined && msg.method !== undefined) {
			let result: unknown = null;
			if (msg.method === "workspace/configuration") {
				const items = (msg.params as { items?: unknown[] })?.items ?? [];
				result = items.map((item) => settingAt(this.settings, (item as { section?: string })?.section));
			} else if (msg.method === "workspace/applyEdit") {
				result = { applied: false };
			}
			const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), "utf8");
			this.proc?.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "ascii"), payload]));
			return;
		}
		// notification
		if (msg.method === "$/progress") {
			const params = msg.params as { token?: string | number; value?: { kind?: string } };
			const token = String(params?.token);
			if (params?.value?.kind === "begin") this.activeProgress.add(token);
			else if (params?.value?.kind === "end") this.activeProgress.delete(token);
			this.lastActivityAt = Date.now();
		}
		if (msg.method === "textDocument/publishDiagnostics") {
			const params = msg.params as { uri?: string; diagnostics?: unknown[] };
			if (params?.uri) {
				const items = (params.diagnostics ?? []).map((d) => this.toDiagnostic(params.uri as string, d));
				this.published.set(params.uri, { items, at: Date.now() });
			}
		}
	}

	private toDiagnostic(filePath: string, raw: unknown): LspDiagnostic {
		const d = raw as {
			range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
			severity?: number;
			message?: string;
			source?: string;
			code?: string | number;
		};
		return {
			path: uriToPath(filePath),
			line: (d.range?.start?.line ?? 0) + 1,
			character: (d.range?.start?.character ?? 0) + 1,
			endLine: d.range?.end?.line !== undefined ? d.range.end.line + 1 : undefined,
			endCharacter: d.range?.end?.character !== undefined ? d.range.end.character + 1 : undefined,
			severity: SEVERITY_NAMES[d.severity ?? 1] ?? "error",
			message: d.message ?? "",
			source: d.source,
			code: d.code,
		};
	}

	// ── document sync ─────────────────────────────────────────────────────────

	private withDocLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.docLocks.get(filePath) ?? Promise.resolve();
		const next = prev.then(fn, fn);
		this.docLocks.set(filePath, next.then(() => undefined, () => undefined));
		return next;
	}

	/** Open the document (or sync its current on-disk content) before a query. */
	syncDocument(filePath: string): Promise<void> {
		return this.withDocLock(filePath, async () => {
			if (!this.alive) throw new Error(`language server ${this.serverId} is not running`);
			const text = await fs.readFile(filePath, "utf8");
			const uri = pathToUri(filePath);
			const doc = this.docs.get(filePath);
			if (!doc || !doc.open) {
				const state: DocState = { version: 1, text, open: true };
				this.docs.set(filePath, state);
				this.notify("textDocument/didOpen", {
					textDocument: { uri, languageId: languageId(filePath), version: state.version, text },
				});
				return;
			}
			if (doc.text !== text) {
				doc.version += 1;
				doc.text = text;
				this.notify("textDocument/didChange", {
					textDocument: { uri, version: doc.version },
					contentChanges: [{ text }],
				});
			}
		});
	}

	/** Push current on-disk content of several documents (e.g. after external writes). */
	syncDocuments(filePaths: string[]): Promise<void> {
		return filePaths.reduce<Promise<void>>((prev, p) => prev.then(() => this.syncDocument(p)), Promise.resolve());
	}

	/**
	 * Wait until the server has finished loading: no work-done progress open and none begun for
	 * QUIET_MS after start or the last progress event, capped at `readyTimeoutMs`. Rejects when the
	 * server dies or `signal` aborts meanwhile.
	 * A server asked mid-load answers from a partial view (vtsls' syntax server, Roslyn loading
	 * the solution), typically returning only the definition as the sole reference.
	 */
	private async settled(signal?: AbortSignal): Promise<void> {
		const QUIET_MS = 1_000;
		const deadline = Date.now() + this.readyTimeoutMs;
		while (Date.now() < deadline) {
			signal?.throwIfAborted();
			if (!this.alive) throw new Error(`language server ${this.serverId} is not running`);
			if (this.activeProgress.size === 0 && Date.now() - this.lastActivityAt >= QUIET_MS) return;
			await new Promise((r) => setTimeout(r, 100));
		}
	}

	/** Sync the document, then wait for the server to finish loading before a navigation query. */
	private async prepareQuery(filePath: string, signal?: AbortSignal): Promise<void> {
		await this.syncDocument(filePath);
		await this.settled(signal);
	}

	// ── queries (all take/return 1-based positions) ───────────────────────────

	async diagnostics(filePath: string): Promise<LspDiagnostic[]> {
		await this.syncDocument(filePath);
		const uri = pathToUri(filePath);
		if (this.supportsPull) {
			try {
				const report = (await this.request(
					"textDocument/diagnostic",
					{ textDocument: { uri } },
					10_000,
				)) as { kind?: string; items?: unknown[]; relatedDocuments?: Record<string, { items?: unknown[] }> };
				const items = report?.items ?? [];
				return items.map((d) => this.toDiagnostic(uri, d));
			} catch (e) {
				if ((e as { code?: number }).code === -32601 || (e as { code?: number }).code === -32600) {
					this.supportsPull = false; // fall back to pushed diagnostics from here on
				} else {
					throw e;
				}
			}
		}
		// push fallback: didOpen/didChange triggers publishDiagnostics — wait briefly
		const since = Date.now() - 50;
		for (let i = 0; i < 25; i++) {
			const pushed = this.published.get(uri);
			if (pushed && pushed.at >= since) return pushed.items;
			await new Promise((r) => setTimeout(r, 100));
		}
		return this.published.get(uri)?.items ?? [];
	}

	async definition(filePath: string, line: number, character: number, signal?: AbortSignal): Promise<LspLocation[]> {
		await this.prepareQuery(filePath, signal);
		const result = await this.request<unknown>("textDocument/definition", {
			textDocument: { uri: pathToUri(filePath) },
			position: { line: line - 1, character: character - 1 },
		});
		return this.normalizeLocations(result);
	}

	async references(filePath: string, line: number, character: number, signal?: AbortSignal): Promise<LspLocation[]> {
		await this.prepareQuery(filePath, signal);
		const result = await this.request<unknown>("textDocument/references", {
			textDocument: { uri: pathToUri(filePath) },
			position: { line: line - 1, character: character - 1 },
			context: { includeDeclaration: true },
		});
		return this.normalizeLocations(result);
	}

	async hover(filePath: string, line: number, character: number, signal?: AbortSignal): Promise<string | undefined> {
		await this.prepareQuery(filePath, signal);
		const result = await this.request<unknown>("textDocument/hover", {
			textDocument: { uri: pathToUri(filePath) },
			position: { line: line - 1, character: character - 1 },
		});
		if (!result) return undefined;
		const h = result as { contents?: unknown };
		const contents = h.contents;
		if (typeof contents === "string") return contents;
		if (Array.isArray(contents))
			return contents
				.map((c) => (typeof c === "string" ? c : ((c as { value?: string })?.value ?? "")))
				.filter(Boolean)
				.join("\n");
		if (typeof contents === "object" && contents !== null) {
			const c = contents as { value?: string };
			return c.value;
		}
		return undefined;
	}

	async documentSymbols(filePath: string, signal?: AbortSignal): Promise<LspSymbol[]> {
		await this.prepareQuery(filePath, signal);
		const result = await this.request<unknown>("textDocument/documentSymbol", {
			textDocument: { uri: pathToUri(filePath) },
		});
		if (!Array.isArray(result)) return [];
		const flat: LspSymbol[] = [];
		const walk = (raw: unknown, depth: number): void => {
			const s = raw as {
				name?: string;
				kind?: number;
				detail?: string;
				range?: { start?: { line?: number; character?: number } };
				selectionRange?: { start?: { line?: number; character?: number } };
				location?: { range?: { start?: { line?: number; character?: number } } };
				children?: unknown[];
			};
			const start = s.selectionRange?.start ?? s.location?.range?.start ?? s.range?.start;
			flat.push({
				name: `${"  ".repeat(depth)}${s.name ?? "?"}`,
				kind: SYMBOL_KINDS[(s.kind ?? 0) - 1] ?? `kind${s.kind}`,
				line: (start?.line ?? 0) + 1,
				character: (start?.character ?? 0) + 1,
				detail: s.detail,
			});
			for (const child of s.children ?? []) walk(child, depth + 1);
		};
		for (const s of result) walk(s, 0);
		return flat;
	}

	async rename(filePath: string, line: number, character: number, newName: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
		await this.prepareQuery(filePath, signal);
		const result = await this.request<unknown>("textDocument/rename", {
			textDocument: { uri: pathToUri(filePath) },
			position: { line: line - 1, character: character - 1 },
			newName,
		});
		return (result as Record<string, unknown>) ?? null;
	}

	private normalizeLocations(raw: unknown): LspLocation[] {
		const list = raw === null || raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
		const out: LspLocation[] = [];
		for (const item of list) {
			const loc = item as {
				uri?: string;
				targetUri?: string;
				range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
				targetSelectionRange?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
				targetRange?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
			};
			const uri = loc.uri ?? loc.targetUri;
			const range = loc.range ?? loc.targetSelectionRange ?? loc.targetRange;
			if (!uri) continue;
			out.push({
				path: uriToPath(uri),
				line: (range?.start?.line ?? 0) + 1,
				character: (range?.start?.character ?? 0) + 1,
				endLine: range?.end?.line !== undefined ? range.end.line + 1 : undefined,
				endCharacter: range?.end?.character !== undefined ? range.end.character + 1 : undefined,
			});
		}
		return out;
	}
}

interface TextEditLike {
	range: { start: { line: number; character: number }; end: { line: number; character: number } };
	newText: string;
}

/** Apply an LSP WorkspaceEdit to the filesystem. Each file write runs under pi's file-mutation queue. */
export async function applyWorkspaceEdit(
	edit: Record<string, unknown>,
	mutate: <T>(filePath: string, fn: () => Promise<T>) => Promise<T>,
): Promise<WorkspaceEditApplyResult> {
	const perFile = new Map<string, TextEditLike[]>();
	const errors: string[] = [];

	const documentChanges = edit.documentChanges as
		| Array<Record<string, unknown>>
		| undefined;
	if (Array.isArray(documentChanges)) {
		for (const change of documentChanges) {
			if (change.kind === "create" || change.kind === "rename" || change.kind === "delete") {
				errors.push(`unsupported workspace edit operation: ${change.kind} (${String(change.uri ?? change.oldUri ?? "")})`);
				continue;
			}
			const docEdit = change as { textDocument?: { uri?: string }; edits?: TextEditLike[] };
			if (!docEdit.textDocument?.uri) continue;
			const p = uriToPath(docEdit.textDocument.uri);
			const list = perFile.get(p) ?? [];
			list.push(...(docEdit.edits ?? []));
			perFile.set(p, list);
		}
	}
	const changes = edit.changes as Record<string, TextEditLike[]> | undefined;
	if (changes) {
		for (const [uri, edits] of Object.entries(changes)) {
			const p = uriToPath(uri);
			const list = perFile.get(p) ?? [];
			list.push(...edits);
			perFile.set(p, list);
		}
	}

	let total = 0;
	const paths: string[] = [];
	for (const [filePath, edits] of perFile) {
		try {
			await mutate(filePath, async () => {
				const text = await fs.readFile(filePath, "utf8");
				const sorted = [...edits].sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
				let out = text;
				for (const e of sorted) {
					const start = offsetAt(out, e.range.start.line, e.range.start.character);
					const end = offsetAt(out, e.range.end.line, e.range.end.character);
					out = out.slice(0, start) + e.newText + out.slice(end);
				}
				await fs.writeFile(filePath, out);
			});
			total += edits.length;
			paths.push(filePath);
		} catch (e) {
			errors.push(`${filePath}: ${String(e)}`);
		}
	}
	return { files: perFile.size, edits: total, paths, errors };
}
