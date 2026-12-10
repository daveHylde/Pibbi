/**
 * Bash tool fallback for a vanished session cwd, testable without the pi runtime.
 *
 * When the session cwd no longer exists on disk (a checkout renamed or deleted
 * mid-session), pi's bash tool refuses every command — no cd, no absolute path,
 * only a fresh session escapes. `withCwdFallback` wraps a shell tool's execute:
 * a dead cwd reroutes the call to the nearest existing ancestor and prepends a
 * one-line warning naming the dead path and the fallback; a live cwd passes
 * through untouched.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";

type ShellExecute = (id: string, params: any, ...rest: any[]) => Promise<any>;

/** Nearest existing ancestor of a dead path, else $HOME. The walk reaches the filesystem root, so the git top-level of a dead path (which git cannot resolve without a living cwd) is unreachable; $HOME is the guard for a filesystem where even the root is gone. */
export function resolveFallbackCwd(dead: string, exists: (path: string) => boolean = existsSync): string {
	let dir = dirname(dead);
	while (dir !== dirname(dir)) {
		if (exists(dir)) return dir;
		dir = dirname(dir);
	}
	return homedir();
}

/** Wraps a shell tool's execute so a dead session cwd reroutes to a fallback instead of failing. */
export function withCwdFallback(execute: ShellExecute): ShellExecute {
	// pi's shell tools call execute(toolCallId, params, signal, onUpdate, ctx); ctx carries the live cwd.
	return async (id, params, ...rest) => {
		const ctx = rest[2] as { cwd?: string } | undefined;
		const cwd = ctx?.cwd ?? process.cwd();
		if (existsSync(cwd)) return execute(id, params, ...rest);
		const fallback = resolveFallbackCwd(cwd);
		const rerouted = [...rest];
		rerouted[2] = { ...ctx, cwd: fallback };
		const result = await execute(id, params, ...rerouted);
		const warning = `Warning: working directory ${cwd} no longer exists; running in ${fallback}.`;
		return { ...result, content: [{ type: "text" as const, text: `${warning}\n${result.content[0].text}` }] };
	};
}
