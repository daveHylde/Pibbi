/**
 * pi-dap — real debugging in pi via the Debug Adapter Protocol.
 *
 * Tools (all sequential — one active debug session at a time):
 *   dbg_start {language, program, args?, breakpoints?}  launch under an adapter
 *   dbg_break {path, line}                              add a breakpoint
 *   dbg_clear                                           clear all breakpoints
 *   dbg_continue                                        run to next stop
 *   dbg_step {mode: over|into|out}                      single step
 *   dbg_stack                                           call stack at the stop
 *   dbg_vars {frameId}                                  variables of a frame
 *   dbg_eval {expression, frameId?}                     evaluate expression
 *   dbg_output                                          debuggee stdout/stderr
 *   dbg_stop                                            terminate the session
 *
 * Adapters (go/dlv, python/debugpy, lldb) come from adapters.ts and can be
 * extended via ~/.pi/agent/pi-dap.json.
 */

import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import * as path from "node:path";
import { Type } from "typebox";
import { CONFIG_PATH, loadConfig, materialize, profileForLanguage, type AdapterProfile } from "./adapters.ts";
import { DapSession, type DapStopped, type StopOutcome } from "./dap-client.ts";

interface ActiveSession {
	session: DapSession;
	profile: AdapterProfile;
	breakpoints: Array<{ path: string; line: number }>;
	program: string;
}

export default function dapExtension(pi: ExtensionAPI) {
	let active: ActiveSession | undefined;

	function fail(text: string) {
		return { content: [{ type: "text" as const, text }], isError: true };
	}

	function ok(text: string) {
		return { content: [{ type: "text" as const, text }] };
	}

	function describeStop(stopped: DapStopped): string {
		return `stopped (${stopped.reason}${stopped.text ? `: ${stopped.text}` : ""}) on thread ${stopped.threadId}`;
	}

	async function describeOutcome(outcome: StopOutcome): Promise<string> {
		switch (outcome.status) {
			case "stopped": {
				const frames = await active?.session.stackTrace() ?? [];
				const top = frames[0];
				const where = top ? ` at ${top.file ? path.basename(top.file) : "?"}:${top.line}:${top.column} in ${top.name}` : "";
				return `${describeStop(outcome.stopped)}${where}`;
			}
			case "exited":
				return `program exited${outcome.code !== undefined ? ` (code ${outcome.code})` : ""}`;
			case "running":
				return "program is still running (no stop within 20s) — use dbg_output to see its output";
			case "error":
				return outcome.message;
		}
	}

	const breakpointParam = Type.Object({
		path: Type.String({ description: "Source file path (absolute or relative to the working directory)" }),
		line: Type.Number({ description: "1-based line number" }),
	});

	pi.registerTool({
		name: "dbg_start",
		label: "Debug Start",
		description:
			"Start a debug session for a program under its language's debug adapter (go→dlv, python→debugpy, c/cpp/rust→lldb-dap). Sets breakpoints, launches, and reports the first stop. Use dbg_continue/dbg_step to advance, dbg_stack/dbg_vars/dbg_eval to inspect state.",
		promptSnippet: "dbg_start — launch a program under the debugger",
		promptGuidelines: [
			"When a bug is hard to reproduce by reading code, run it under dbg_start with a breakpoint near the failure and inspect real state with dbg_vars/dbg_eval.",
		],
		parameters: Type.Object({
			language: Type.String({ description: "Language/adapter selector: go, python, c, cpp, rs, …" }),
			program: Type.String({ description: "Program to debug: main package dir or file (go), script (python), binary (lldb)" }),
			args: Type.Optional(Type.Array(Type.String(), { description: "Arguments passed to the debuggee" })),
			breakpoints: Type.Optional(Type.Array(breakpointParam, { description: "Breakpoints to set before launch" })),
		}),
		executionMode: "sequential",
		async execute(_id, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			if (active?.session.alive) return fail(`a debug session is already active (${active.program}) — use dbg_stop first`);
			const adapters = await loadConfig();
			const profile = profileForLanguage(adapters, params.language);
			if (!profile) return fail(`no debug adapter for "${params.language}" (see ${CONFIG_PATH})`);
			const program = path.resolve(ctx.cwd, params.program);
			const breakpoints = (params.breakpoints ?? []).map((bp) => ({ path: path.resolve(ctx.cwd, bp.path), line: bp.line }));
			const target = await materialize(profile, { program, args: params.args ?? [], cwd: ctx.cwd });
			const session = new DapSession(target);
			try {
				await session.start(breakpoints);
			} catch (e) {
				await session.stop().catch(() => undefined);
				return fail(`dbg_start: ${String(e instanceof Error ? e.message : e)}`);
			}
			active = { session, profile, breakpoints, program };
			const outcome = await session.waitForStop(5_000);
			const stopText = await describeOutcome(outcome);
			const verified = await session.setBreakpoints(breakpoints).catch(() => []);
			const bpText = verified.length
				? `\nbreakpoints: ${verified.filter((b) => b.verified).length}/${verified.length} verified`
				: "";
			return ok(`debug session started (${profile.id} adapter) for ${program}\n${stopText}${bpText}`);
		},
	});

	pi.registerTool({
		name: "dbg_break",
		label: "Debug Breakpoint",
		description: "Add a breakpoint at a file/line (1-based) in the active debug session.",
		promptSnippet: "dbg_break — add a breakpoint",
		parameters: breakpointParam,
		executionMode: "sequential",
		async execute(_id, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			const bp = { path: path.resolve(ctx.cwd, params.path), line: params.line };
			active.breakpoints.push(bp);
			const results = await active.session.setBreakpoints(active.breakpoints);
			const last = results[results.length - 1];
			return ok(`breakpoint at ${path.basename(bp.path)}:${bp.line} ${last?.verified ? "verified" : `NOT verified${last?.message ? ` (${last.message})` : ""}`}`);
		},
	});

	pi.registerTool({
		name: "dbg_clear",
		label: "Debug Clear Breakpoints",
		description: "Clear all breakpoints in the active debug session.",
		promptSnippet: "dbg_clear — remove all breakpoints",
		parameters: Type.Object({}),
		executionMode: "sequential",
		async execute() {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			active.breakpoints = [];
			await active.session.setBreakpoints([]);
			return ok("all breakpoints cleared");
		},
	});

	pi.registerTool({
		name: "dbg_continue",
		label: "Debug Continue",
		description: "Resume execution until the next breakpoint/step/exit (or 20s).",
		promptSnippet: "dbg_continue — run to next stop",
		parameters: Type.Object({}),
		executionMode: "sequential",
		async execute() {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			return ok(await describeOutcome(await active.session.resume()));
		},
	});

	pi.registerTool({
		name: "dbg_step",
		label: "Debug Step",
		description: "Single-step the stopped program: mode=over (step over a line), into (enter a call), out (run until return).",
		promptSnippet: "dbg_step — step over/into/out",
		parameters: Type.Object({
			mode: Type.Union([Type.Literal("over"), Type.Literal("into"), Type.Literal("out")], { description: "Step direction" }),
		}),
		executionMode: "sequential",
		async execute(_id, params) {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			return ok(await describeOutcome(await active.session.step(params.mode)));
		},
	});

	pi.registerTool({
		name: "dbg_stack",
		label: "Debug Stack",
		description: "Call stack (frames) at the current stop. Frame ids feed dbg_vars and dbg_eval.",
		promptSnippet: "dbg_stack — call stack at the stop",
		parameters: Type.Object({}),
		executionMode: "sequential",
		async execute() {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			const frames = await active.session.stackTrace();
			if (!frames.length) return ok("no stack (not stopped?)");
			return ok(frames.map((f) => `#${f.id}  ${f.name}  ${f.file ? path.basename(f.file) : "?"}:${f.line}:${f.column}`).join("\n"));
		},
	});

	pi.registerTool({
		name: "dbg_vars",
		label: "Debug Variables",
		description: "Variables in scope at a stack frame (pass frameId from dbg_stack). Shows name, value, type.",
		promptSnippet: "dbg_vars — variables at a frame",
		parameters: Type.Object({ frameId: Type.Number({ description: "Frame id from dbg_stack (top frame is listed first)" }) }),
		executionMode: "sequential",
		async execute(_id, params) {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			const scopes = await active.session.scopes(params.frameId);
			const parts: string[] = [];
			for (const scope of scopes) {
				if (scope.expensive) {
					parts.push(`${scope.name}: (expensive — use dbg_eval to query)`);
					continue;
				}
				const vars = await active.session.variables(scope.variablesReference);
				parts.push(`${scope.name}:`);
				for (const v of vars.slice(0, 30)) {
					parts.push(`  ${v.name} = ${v.value}${v.type ? `  (${v.type})` : ""}`);
				}
				if (vars.length > 30) parts.push(`  … and ${vars.length - 30} more`);
			}
			return ok(parts.join("\n") || "no variables in scope");
		},
	});

	pi.registerTool({
		name: "dbg_eval",
		label: "Debug Evaluate",
		description: "Evaluate an expression in the context of a stack frame (or the global context without frameId).",
		promptSnippet: "dbg_eval — evaluate an expression at a stop",
		parameters: Type.Object({
			expression: Type.String({ description: "Expression in the debuggee's language, e.g. `x * 2`, `user.Name`, `len(items)`" }),
			frameId: Type.Optional(Type.Number({ description: "Frame id from dbg_stack; omit for global context" })),
		}),
		executionMode: "sequential",
		async execute(_id, params) {
			if (!active?.session.alive) return fail("no active debug session — use dbg_start first");
			try {
				return ok(await active.session.evaluate(params.expression, params.frameId));
			} catch (e) {
				return fail(`dbg_eval: ${String(e instanceof Error ? e.message : e)}`);
			}
		},
	});

	pi.registerTool({
		name: "dbg_output",
		label: "Debug Output",
		description: "Captured stdout/stderr of the debuggee in the active session.",
		promptSnippet: "dbg_output — debuggee stdout/stderr",
		parameters: Type.Object({
			tail: Type.Optional(Type.Number({ description: "Number of trailing lines to show (default 50)" })),
		}),
		executionMode: "sequential",
		async execute(_id, params) {
			if (!active) return fail("no active debug session — use dbg_start first");
			const lines = active.session.lastOutput.slice(-(params.tail ?? 50));
			return ok(lines.length ? lines.join("\n") : "no output captured");
		},
	});

	pi.registerTool({
		name: "dbg_stop",
		label: "Debug Stop",
		description: "Terminate the active debug session and its debuggee.",
		promptSnippet: "dbg_stop — end the debug session",
		parameters: Type.Object({}),
		executionMode: "sequential",
		async execute() {
			if (!active) return fail("no active debug session");
			await active.session.stop().catch(() => undefined);
			active = undefined;
			return ok("debug session stopped");
		},
	});

	pi.registerCommand("dbg", {
		description: "Show the active debug session status",
		handler: async (_args, ctx) => {
			if (!active) {
				ctx.ui.notify("pi-dap: no active debug session", "info");
				return;
			}
			const stopped = active.session.stopped;
			const lines = [
				`adapter: ${active.profile.id} (${active.profile.transport})`,
				`program: ${active.program}`,
				`state: ${!active.session.alive ? "terminated" : stopped ? `stopped at ${JSON.stringify(stopped.reason)}` : "running"}`,
				`breakpoints: ${active.breakpoints.map((b) => `${path.basename(b.path)}:${b.line}`).join(", ") || "none"}`,
				`output lines: ${active.session.lastOutput.length}`,
			];
			await ctx.ui.select("pi-dap status", lines);
		},
	});

	pi.on("session_shutdown", async () => {
		await active?.session.stop().catch(() => undefined);
		active = undefined;
	});
}
