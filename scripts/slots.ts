#!/usr/bin/env -S node --experimental-strip-types
/**
 * The slot command: what this machine may run at once (GLOSSARY.md). Only free slots decide; CPU, memory and AI usage
 * are never read (docs/adr/0001-slots-decide-not-machine-load.md). Extensions import the exported functions.
 *
 *   slots.ts status [--json]      used and total spec, agent and heavy slots, and the limit on unfinished specs
 *
 * The numbers come from the machine file, `${XDG_CONFIG_HOME:-~/.config}/slots/<hostname>.json`, or the file
 * SLOTS_MACHINE_FILE names: {"spec": 10, "agent": 24, "heavy": 3, "unfinishedSpecs": 20}. No file: DEFAULTS.
 */
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

export interface Machine {
	spec: number;
	agent: number;
	heavy: number;
	unfinishedSpecs: number;
}

export interface Status {
	spec: { used: number; total: number };
	agent: { used: number; total: number };
	heavy: { used: number; total: number };
	unfinishedSpecs: { limit: number };
}

type Env = NodeJS.ProcessEnv;

/** The laptop's numbers. */
const DEFAULTS: Machine = { spec: 5, agent: 12, heavy: 2, unfinishedSpecs: 10 };
const USAGE = "usage: slots.ts status [--json]";

export function machine(env: Env = process.env): Machine {
	const file = env.SLOTS_MACHINE_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "slots", `${hostname()}.json`);
	try {
		const read = JSON.parse(readFileSync(file, "utf8"));
		for (const key of Object.keys(DEFAULTS))
			if (!Number.isInteger(read?.[key]) || read[key] < 0) throw new Error(`"${key}" must be a whole number of 0 or more`);
		return read;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			const { spec, agent, heavy, unfinishedSpecs } = DEFAULTS;
			console.error(`slots: ${file}: ${(error as Error).message}; using ${spec} spec, ${agent} agent, ${heavy} heavy, ${unfinishedSpecs} unfinished specs`);
		}
		return DEFAULTS;
	}
}

export function status(env: Env = process.env): Status {
	const total = machine(env);
	return {
		spec: { used: 0, total: total.spec },
		agent: { used: 0, total: total.agent },
		heavy: { used: 0, total: total.heavy },
		unfinishedSpecs: { limit: total.unfinishedSpecs },
	};
}

function main(args: string[]): number {
	const [command, ...rest] = args;
	if (command === "status" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--json"))) {
		const s = status();
		if (rest.length) console.log(JSON.stringify(s));
		else {
			for (const kind of ["spec", "agent", "heavy"] as const) console.log(`${kind} ${s[kind].used}/${s[kind].total}`);
			console.log(`unfinished specs: limit ${s.unfinishedSpecs.limit}`);
		}
		return 0;
	}
	console.error(USAGE);
	return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
