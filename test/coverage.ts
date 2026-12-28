import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Whether the process runs: a zombie does not. */
export function alive(pid: number): boolean {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		return !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
	} catch {
		return false;
	}
}

/** Remove Node's coverage files for a process that has finished writing them. */
export function removeCoverage(pid: number): void {
	const dir = process.env.NODE_V8_COVERAGE;
	if (!dir) return;
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return; // no coverage directory
	}
	for (const name of names) {
		if (name.startsWith(`coverage-${pid}-`) && name.endsWith(".json")) rmSync(join(dir, name), { force: true });
	}
}

const pause = new Int32Array(new SharedArrayBuffer(4));
/** Wait until a killed process cannot write again, then remove its possibly truncated coverage. */
export function cleanCoverage(pid: number): void {
	while (alive(pid)) Atomics.wait(pause, 0, 0, 10);
	removeCoverage(pid);
}
