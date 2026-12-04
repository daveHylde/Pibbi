/**
 * The two-assertion surface the ported extension tests were written against.
 *
 * These suites came over from a Bun runner; Pibbi runs `node --test`. Rather than rewrite every
 * assertion, this keeps the `expect` spelling on top of `node:assert/strict` — same failures,
 * one place to audit, and no runner dependency beyond the one Pibbi already uses.
 */
import assert from "node:assert/strict";

type Matcher = {
	toBe(expected: unknown): void;
	toEqual(expected: unknown): void;
	toContain(expected: unknown): void;
	toHaveLength(expected: number): void;
	toBeUndefined(): void;
	toBeDefined(): void;
	toBeString(): void;
	toBeLessThanOrEqual(expected: number): void;
	toBeGreaterThanOrEqual(expected: number): void;
	toMatch(expected: RegExp): void;
	toMatchObject(expected: Record<string, unknown>): void;
	toThrow(expected?: RegExp | string): void;
};

function matchers(actual: unknown, negated: boolean): Matcher {
	const check = (pass: boolean, message: string, expected?: unknown) => {
		if (negated) assert.equal(pass, false, `${message} (expected the opposite)`);
		else assert.equal(pass, true, expected === undefined ? message : `${message}: ${JSON.stringify(expected)}`);
	};
	return {
		toBe(expected) {
			if (negated) assert.notEqual(actual, expected);
			else assert.equal(actual, expected);
		},
		toEqual(expected) {
			if (negated) assert.notDeepEqual(actual, expected);
			else assert.deepEqual(actual, expected);
		},
		toContain(expected) {
			const present = typeof actual === "string" ? actual.includes(String(expected)) : Array.isArray(actual) && actual.includes(expected);
			check(present, `expected ${JSON.stringify(actual)} to contain`, expected);
		},
		toHaveLength(expected) {
			const length = (actual as { length?: number })?.length;
			check(length === expected, `expected length ${expected}, got ${length}`);
		},
		toBeUndefined() {
			check(actual === undefined, `expected undefined, got ${JSON.stringify(actual)}`);
		},
		toBeDefined() {
			check(actual !== undefined, "expected a value, got undefined");
		},
		toBeString() {
			check(typeof actual === "string", `expected a string, got ${typeof actual}`);
		},
		toBeLessThanOrEqual(expected) {
			check((actual as number) <= expected, `expected ${String(actual)} <= ${expected}`);
		},
		toBeGreaterThanOrEqual(expected) {
			check((actual as number) >= expected, `expected ${String(actual)} >= ${expected}`);
		},
		toMatch(expected) {
			check(expected.test(String(actual)), `expected ${String(actual)} to match ${String(expected)}`);
		},
		toMatchObject(expected) {
			// Subset match, one level deep — what the ported suites assert about result objects.
			const source = (actual ?? {}) as Record<string, unknown>;
			for (const [key, value] of Object.entries(expected)) assert.deepEqual(source[key], value, `key ${key}`);
		},
		toThrow(expected) {
			let thrown: unknown;
			try {
				(actual as () => unknown)();
			} catch (e) {
				thrown = e;
			}
			check(thrown !== undefined, "expected a throw");
			if (expected instanceof RegExp) assert.match(String((thrown as Error)?.message ?? thrown), expected);
			else if (typeof expected === "string") assert.match(String((thrown as Error)?.message ?? thrown), new RegExp(expected));
		},
	};
}

export function expect(actual: unknown): Matcher & { not: Matcher } {
	return { ...matchers(actual, false), not: matchers(actual, true) };
}
