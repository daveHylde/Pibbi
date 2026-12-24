/** A stand-in event bus that keeps the names of the guard events emitted on it. */

import assert from "node:assert/strict";

export function fired() {
	const names: string[] = [];
	const emit = (channel: string, data: unknown) => {
		const event = data as { kind?: string; name: string };
		if (channel !== "pibbi:usage" || event.kind !== "guard") return;
		assert.deepEqual(Object.keys(event), ["kind", "name"], "a guard event holds no content");
		names.push(event.name);
	};
	/** The names since the last call. */
	const take = () => names.splice(0);
	return { emit, take };
}
