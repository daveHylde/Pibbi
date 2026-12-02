/**
 * dap-client.ts — Debug Adapter Protocol engine.
 *
 * One DapSession = one debuggee under one adapter. Speaks DAP over TCP or
 * stdio (Content-Length framed JSON, same as LSP). DAP positions are already
 * 1-based (line + column) and are passed through unchanged.
 */

import { spawn, type ChildProcess } from "node:child_process";
import * as net from "node:net";

export interface DapFrame {
	id: number;
	name: string;
	file?: string;
	line: number;
	column: number;
}

export interface DapScope {
	name: string;
	variablesReference: number;
	expensive: boolean;
}

export interface DapVar {
	name: string;
	value: string;
	type?: string;
	variablesReference: number;
}

export interface DapStopped {
	reason: string;
	threadId: number;
	description?: string;
	text?: string;
}

export type StopOutcome =
	| { status: "stopped"; stopped: DapStopped }
	| { status: "exited"; code?: number }
	| { status: "running" }
	| { status: "error"; message: string };

export interface DapLaunchTarget {
	transport: "tcp" | "stdio";
	command: string[];
	port: number;
	launch: Record<string, unknown>;
	env?: Record<string, string>;
	cwd: string;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
	method: string;
	timer: NodeJS.Timeout;
}

export class DapSession {
	private target: DapLaunchTarget;
	private proc: ChildProcess | undefined;
	private socket: net.Socket | undefined;
	private nextId = 1;
	private pending = new Map<number, Pending>();
	private buf = Buffer.alloc(0);
	private eventWaiters = new Map<string, Array<(params: unknown) => void>>();
	private writeFn: ((data: Buffer) => void) | undefined;
	private terminated = false;
	private stoppedState: DapStopped | undefined;
	private exitCode: number | undefined;
	lastOutput: string[] = [];
	capabilities: Record<string, unknown> = {};

	constructor(target: DapLaunchTarget) {
		this.target = target;
	}

	get alive(): boolean {
		return !this.terminated && this.writeFn !== undefined;
	}

	get stopped(): DapStopped | undefined {
		return this.stoppedState;
	}

	// ── transport + framing ───────────────────────────────────────────────────

	async start(initialBreakpoints: Array<{ path: string; line: number }> = []): Promise<void> {
		const { transport, command, port, cwd, env } = this.target;
		this.proc = spawn(command[0], command.slice(1), {
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env, ...env },
		});
		this.proc.on("error", (err) => this.failAll(new Error(`debug adapter failed: ${err.message}`)));
		this.proc.on("exit", (code) => {
			this.exitCode = code ?? undefined;
			this.markTerminated();
		});
		this.proc.stderr?.on("data", (chunk: Buffer) => {
			this.pushOutput("stderr", chunk.toString("utf8"));
		});

		if (transport === "stdio") {
			this.writeFn = (data) => this.proc?.stdin.write(data);
			this.proc.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
		} else {
			this.proc.stdout?.on("data", (chunk: Buffer) => {
				// adapters may log to stdout in tcp mode — capture, do not parse
				this.pushOutput("stdout", chunk.toString("utf8"));
			});
			const socket = await this.connectTcp(port);
			this.socket = socket;
			this.writeFn = (data) => socket.write(data);
			socket.on("data", (chunk: Buffer) => this.onData(chunk));
			socket.on("error", (err) => this.failAll(new Error(`debug adapter socket: ${err.message}`)));
			socket.on("close", () => this.markTerminated());
		}

		const init = (await this.request("initialize", {
			clientID: "pi",
			adapterID: "pi-dap",
			linesStartAt1: true,
			columnsStartAt1: true,
			pathFormat: "path",
			supportsVariableType: true,
			supportsRunInTerminalRequest: false,
			locale: "en",
		})) as Record<string, unknown>;
		this.capabilities = init ?? {};

		// DAP adapters emit 'initialized' around launch processing (dlv: only after
		// launch arrives), so register the waiter first, send launch, then join both.
		const initialized = this.waitForEvent("initialized", 20_000);
		const launched = this.request("launch", this.target.launch, 30_000);
		launched.catch(() => undefined); // no unhandled rejection while awaiting the event
		await initialized;
		await launched;
		if (initialBreakpoints.length) await this.setBreakpoints(initialBreakpoints);
		await this.request("configurationDone", {}, 10_000);
	}

	private connectTcp(port: number, deadlineMs = 10_000): Promise<net.Socket> {
		const deadline = Date.now() + deadlineMs;
		return new Promise((resolve, reject) => {
			const attempt = (): void => {
				const socket = net.connect({ port, host: "127.0.0.1" }, () => {
					socket.removeAllListeners("error");
					resolve(socket);
				});
				socket.on("error", () => {
					socket.destroy();
					if (Date.now() > deadline) reject(new Error(`could not connect to debug adapter on 127.0.0.1:${port}`));
					else setTimeout(attempt, 150);
				});
			};
			attempt();
		});
	}

	request<T = unknown>(method: string, params: unknown, timeoutMs = 15_000): Promise<T> {
		const id = this.nextId++;
		const payload = Buffer.from(JSON.stringify({ seq: id, type: "request", command: method, arguments: params }), "utf8");
		const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "ascii");
		return new Promise<T>((resolve, reject) => {
			if (!this.writeFn) {
				reject(new Error("debug adapter is not connected"));
				return;
			}
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`dap: ${method} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method, timer });
			this.writeFn(Buffer.concat([header, payload]));
		});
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
			let msg: { type?: string; request_seq?: number; command?: string; body?: unknown; event?: string; success?: boolean; message?: string; seq?: number };
			try {
				msg = JSON.parse(body);
			} catch {
				continue;
			}
			if (msg.type === "response") {
				const p = this.pending.get(msg.request_seq ?? -1);
				if (!p) continue;
				this.pending.delete(msg.request_seq as number);
				clearTimeout(p.timer);
				if (msg.success === false) p.reject(new Error(msg.message ?? `${p.method} failed`));
				else p.resolve(msg.body);
			} else if (msg.type === "event") {
				this.handleEvent(msg.event ?? "", msg.body);
			} else if (msg.type === "request") {
				// adapter → client request (e.g. runInTerminal): answer benignly
				const payload = Buffer.from(
					JSON.stringify({ seq: this.nextId++, type: "response", request_seq: msg.seq, command: msg.command, success: true, body: {} }),
					"utf8",
				);
				this.writeFn?.(Buffer.concat([Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "ascii"), payload]));
			}
		}
	}

	private handleEvent(event: string, body: unknown): void {
		if (event === "stopped") {
			this.stoppedState = body as DapStopped;
		} else if (event === "continued") {
			this.stoppedState = undefined;
		} else if (event === "exited") {
			this.exitCode = (body as { exitCode?: number })?.exitCode ?? this.exitCode;
		} else if (event === "terminated") {
			this.markTerminated();
		} else if (event === "output") {
			const o = body as { category?: string; output?: string };
			if (o?.output) this.pushOutput(o.category ?? "console", o.output);
		}
		const waiters = this.eventWaiters.get(event);
		if (waiters?.length) {
			this.eventWaiters.set(event, []);
			for (const w of waiters) w(body);
		}
	}

	private pushOutput(category: string, text: string): void {
		for (const line of text.split("\n")) {
			if (line.trim()) this.lastOutput.push(`[${category}] ${line}`);
		}
		if (this.lastOutput.length > 400) this.lastOutput = this.lastOutput.slice(-400);
	}

	private waitForEvent(event: string, timeoutMs: number): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`dap: timed out waiting for '${event}' event`)), timeoutMs);
			const list = this.eventWaiters.get(event) ?? [];
			list.push((params) => {
				clearTimeout(timer);
				resolve(params);
			});
			this.eventWaiters.set(event, list);
		});
	}

	private failAll(err: Error): void {
		for (const [, p] of this.pending) {
			clearTimeout(p.timer);
			p.reject(err);
		}
		this.pending.clear();
	}

	private markTerminated(): void {
		if (this.terminated) return;
		this.terminated = true;
		this.stoppedState = undefined;
		this.failAll(new Error("debug session terminated"));
		// let pending stop-waiters observe termination
		const waiters = this.eventWaiters.get("terminated") ?? [];
		this.eventWaiters.set("terminated", []);
		for (const w of waiters) w({});
	}

	// ── debug operations ──────────────────────────────────────────────────────

	async setBreakpoints(breakpoints: Array<{ path: string; line: number }>): Promise<Array<{ verified: boolean; line?: number; message?: string }>> {
		const byFile = new Map<string, number[]>();
		for (const bp of breakpoints) {
			const list = byFile.get(bp.path) ?? [];
			list.push(bp.line);
			byFile.set(bp.path, list);
		}
		const out: Array<{ verified: boolean; line?: number; message?: string }> = [];
		for (const [file, lines] of byFile) {
			const result = (await this.request("setBreakpoints", {
				source: { path: file },
				breakpoints: lines.map((line) => ({ line })),
			})) as { breakpoints?: Array<{ verified?: boolean; line?: number; message?: string }> };
			for (const b of result?.breakpoints ?? []) out.push({ verified: !!b.verified, line: b.line, message: b.message });
		}
		return out;
	}

	async waitForStop(timeoutMs: number): Promise<StopOutcome> {
		if (this.stoppedState) return { status: "stopped", stopped: this.stoppedState };
		if (this.terminated) return { status: "exited", code: this.exitCode };
		const stop = this.waitForEvent("stopped", timeoutMs).then((params) => ({ kind: "stopped" as const, params }));
		const term = this.waitForEvent("terminated", timeoutMs).then(() => ({ kind: "terminated" as const, params: undefined }));
		try {
			const winner = await Promise.race([stop, term]);
			if (winner.kind === "stopped") return { status: "stopped", stopped: winner.params as DapStopped };
			return { status: "exited", code: this.exitCode };
		} catch {
			if (this.stoppedState) return { status: "stopped", stopped: this.stoppedState };
			if (this.terminated) return { status: "exited", code: this.exitCode };
			return { status: "running" };
		}
	}

	async resume(): Promise<StopOutcome> {
		const threadId = this.stoppedState?.threadId;
		if (threadId === undefined) return { status: "error", message: "not stopped at a breakpoint/step" };
		this.stoppedState = undefined;
		await this.request("continue", { threadId });
		return this.waitForStop(20_000);
	}

	async step(mode: "over" | "into" | "out"): Promise<StopOutcome> {
		const threadId = this.stoppedState?.threadId;
		if (threadId === undefined) return { status: "error", message: "not stopped at a breakpoint/step" };
		this.stoppedState = undefined;
		const command = mode === "over" ? "next" : mode === "into" ? "stepIn" : "stepOut";
		await this.request(command, { threadId });
		return this.waitForStop(20_000);
	}

	async stackTrace(): Promise<DapFrame[]> {
		const threadId = this.stoppedState?.threadId;
		if (threadId === undefined) return [];
		const result = (await this.request("stackTrace", { threadId, startFrame: 0, levels: 25 })) as {
			stackFrames?: Array<{ id?: number; name?: string; source?: { path?: string }; line?: number; column?: number }>;
		};
		return (result?.stackFrames ?? []).map((f) => ({
			id: f.id ?? -1,
			name: f.name ?? "?",
			file: f.source?.path,
			line: f.line ?? 0,
			column: f.column ?? 0,
		}));
	}

	async scopes(frameId: number): Promise<DapScope[]> {
		const result = (await this.request("scopes", { frameId })) as {
			scopes?: Array<{ name?: string; variablesReference?: number; expensive?: boolean }>;
		};
		return (result?.scopes ?? []).map((s) => ({
			name: s.name ?? "?",
			variablesReference: s.variablesReference ?? 0,
			expensive: !!s.expensive,
		}));
	}

	async variables(variablesReference: number): Promise<DapVar[]> {
		const result = (await this.request("variables", { variablesReference })) as {
			variables?: Array<{ name?: string; value?: string; type?: string; variablesReference?: number }>;
		};
		return (result?.variables ?? []).map((v) => ({
			name: v.name ?? "?",
			value: v.value ?? "",
			type: v.type,
			variablesReference: v.variablesReference ?? 0,
		}));
	}

	async evaluate(expression: string, frameId?: number): Promise<string> {
		const result = (await this.request("evaluate", {
			expression,
			frameId,
			context: frameId !== undefined ? "watch" : "repl",
		})) as { result?: string; type?: string; variablesReference?: number };
		return `${result?.result ?? ""}${result?.type ? `  (${result.type})` : ""}`;
	}

	async stop(): Promise<void> {
		if (this.terminated) return;
		try {
			await this.request("disconnect", { terminateDebuggee: true }, 3_000);
		} catch {
			/* force-kill below */
		}
		this.terminated = true;
		this.socket?.destroy();
		this.proc?.kill();
		this.writeFn = undefined;
	}
}
