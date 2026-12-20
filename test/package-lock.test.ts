/**
 * package-lock.json stays tab-indented. npm 11 rewrites it with two spaces, so every THIRD-PARTY.md
 * refresh recipe that runs `npm install` re-indents it straight after; otherwise a re-vendor that
 * bumps one dependency becomes a whole-file lockfile diff (Pibbi #254).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/** The recipe line that puts package-lock.json back to tabs after `npm install`. */
const REINDENT = `node -e 'const fs=require("fs"),f="package-lock.json";fs.writeFileSync(f,JSON.stringify(JSON.parse(fs.readFileSync(f,"utf8")),null,"\\t")+"\\n")'`;

test("package-lock.json is tab-indented, as the re-indent step writes it", () => {
	const lock = read("package-lock.json");
	const spaced = lock.split("\n").findIndex((line) => line.startsWith(" "));
	assert.equal(spaced, -1, `package-lock.json line ${spaced + 1} is indented with spaces`);
	assert.equal(lock, JSON.stringify(JSON.parse(lock), null, "\t") + "\n");
});

test("every THIRD-PARTY.md recipe re-indents package-lock.json after npm install", () => {
	const blocks = [...read("THIRD-PARTY.md").matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
	const installing = blocks.filter((block) => /^npm install\b/m.test(block));
	assert.ok(installing.length >= 2, "the pi-starship and rpiv-ask-user-question recipes run npm install");
	for (const block of installing) {
		const lines = block.split("\n");
		const install = lines.findIndex((line) => line.startsWith("npm install"));
		assert.ok(
			lines[install + 1]?.startsWith(REINDENT),
			`the line after \`${lines[install]}\` re-indents the lockfile:\n${REINDENT}`,
		);
	}
});

test("package-lock.json is the only lockfile in the repo", () => {
	const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");
	const locks = tracked.filter((f) => /(^|\/)(bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/.test(f));
	assert.deepEqual(locks, [], "a second lockfile next to package-lock.json drifts from it; delete it");
});
