import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// A part that is missing, or asks for a part the file does not have, would drop tests with nothing red.
test("every file run in parts has a test file for each part, and no other", () => {
	const files = fs.readdirSync(HERE).filter((f) => f.endsWith(".test.ts"));
	const read = (f: string) => fs.readFileSync(path.join(HERE, f), "utf8");
	const want = files.flatMap((f) => {
		const of = Number(/^const test = inParts\((\d+)\)/m.exec(read(f))?.[1] ?? 1);
		return Array.from({ length: of - 1 }, (_, i) => `${f.replace(/\.test\.ts$/, "")}.part${i + 2}.test.ts`);
	});
	const parts = files.filter((f) => /\.part\d+\.test\.ts$/.test(f));
	assert.ok(want.length > 0);
	assert.deepEqual(parts.sort(), want.sort());
	for (const f of parts) {
		const [, name, part] = /^(.*)\.part(\d+)\.test\.ts$/.exec(f)!;
		assert.ok(read(f).includes(`\nrunPart(${part});\nawait import("./${name}.test.ts");\n`), f);
	}
});

test("a part runs its own tests, the file itself the first part, and together they run each once", () => {
	const dir = tmpDir("parts-");
	const helper = (name: string) => JSON.stringify(path.join(HERE, name));
	fs.writeFileSync(path.join(dir, "x.test.ts"), `import ${helper("sandbox.ts")};\nimport { inParts } from ${helper("parts.ts")};\nconst test = inParts(2);\nfor (const n of ["a", "b", "c"]) test(\`case \${n}\`, () => {});\n`);
	fs.writeFileSync(path.join(dir, "x.part2.test.ts"), `import { runPart } from ${helper("parts.ts")};\nrunPart(2);\nawait import("./x.test.ts");\nexport {};\n`);
	const ran = (file: string) => {
		const env = { ...process.env };
		delete env.NODE_TEST_CONTEXT; // a run of its own, not a child of this one
		const r = spawnSync(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", path.join(dir, file)], { env, encoding: "utf8" });
		assert.equal(r.status, 0, r.stdout + r.stderr);
		return [...r.stdout.matchAll(/^ok \d+ - (case \w)$/gm)].map((m) => m[1]);
	};
	assert.deepEqual([ran("x.test.ts"), ran("x.part2.test.ts")], [["case a", "case c"], ["case b"]]);
});
