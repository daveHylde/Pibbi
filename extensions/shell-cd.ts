/**
 * The directories a bash command `cd`s into, shared by the verify gate (which repos a command touches) and the review
 * push guard (which branch a review write runs on). Each `cd` resolves against the one before it, from `cwd`.
 */
import { isAbsolute, resolve } from "node:path";

const CD = /(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;

export function cdDirs(command: string, cwd: string): string[] {
	const dirs: string[] = [];
	let dir = cwd;
	for (const m of command.matchAll(CD)) {
		const p = m[1].replace(/^["']|["']$/g, "").replace(/^~(?=\/|$)/, process.env.HOME ?? "~");
		dir = isAbsolute(p) ? p : resolve(dir, p);
		dirs.push(dir);
	}
	return dirs;
}
