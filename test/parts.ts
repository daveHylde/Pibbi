import { test } from "node:test";

let part = 1; // not an environment variable: sandbox.ts clears those

/** What `<name>.part<n>.test.ts` calls before it imports `<name>.test.ts`. */
export const runPart = (n: number) => {
	part = n;
};

/**
 * `test` for a file whose tests take too long for one process, run as `of` of them: the file itself runs every `of`th
 * test from the first, and `<name>.part<n>.test.ts` beside it imports it to run those from the nth
 * (test/parts.test.ts checks that each is there). The tests stay in one file. All of them: `test/<name>*.test.ts`.
 */
export function inParts(of: number): typeof test {
	let at = 0;
	// Else a run of the file alone looks like a run of all its tests.
	console.error(`part ${part} of ${of} only: run the tests of every part with "test/<name>*.test.ts"`);
	return ((...args: Parameters<typeof test>) => {
		if (at++ % of === part - 1) return test(...args);
	}) as typeof test;
}
