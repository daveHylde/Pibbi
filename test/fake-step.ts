import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";

/** A live process that looks like step.sh running step `id` of `dir`, returned once /proc shows its command line: right after the spawn it is still empty now and then. */
export function fakeStep(dir: string, id: string): ChildProcess {
	const child = spawn("bash", ["-c", "sleep 30; true", "/x/step.sh", dir, id], { stdio: "ignore" });
	child.unref();
	const deadline = Date.now() + 5000;
	while (!readFileSync(`/proc/${child.pid}/cmdline`, "utf8")) if (Date.now() > deadline) throw new Error("the fake step shows no command line");
	return child;
}
