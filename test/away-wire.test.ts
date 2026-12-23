/**
 * The frames between the two ends of a moved job (spec #684): what cannot be read ends the connection.
 *   node --experimental-strip-types --test test/away-wire.test.ts
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { Wire } from "../scripts/away-wire.ts";

function frame(type: string, body: string, size = Buffer.byteLength(body)) {
	const head = Buffer.alloc(5);
	head.write(type);
	head.writeUInt32BE(size, 1);
	return Buffer.concat([head, Buffer.from(body)]);
}

for (const [name, bytes] of Object.entries({
	"a frame too large": frame("o", "", 256 * 1024 * 1024 + 1),
	"a control message that is no JSON": frame("c", "{"),
	"an unknown frame type": frame("z", "x"),
}))
	test(`${name} ends the connection`, async () => {
		const input = new PassThrough();
		const wire = new Wire(input, new PassThrough());
		input.write(bytes);
		assert.equal(await wire.next(), undefined);
		assert.ok(wire.gone && wire.stop.signal.aborted);
	});
