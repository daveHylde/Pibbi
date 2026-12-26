/**
 * No forgotten guard: an extension blocks a tool call only through `blockCall` (extensions/usage-stats.ts), which
 * records that it fired. Any other `block` property set on an object in extension code blocks without recording.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { tmpDir } from "./sandbox.ts";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** `file:line` of every place in `file` that writes a `block` property, outside `blockCall` itself. */
function unrecordedBlocks(file: string, source: string): string[] {
	const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const found: string[] = [];
	const isBlock = (name: ts.Node) => (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "block";
	const visit = (node: ts.Node): void => {
		if (ts.isFunctionDeclaration(node) && node.name?.text === "blockCall" && file.endsWith("extensions/usage-stats.ts")) return;
		const writes =
			((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && isBlock(node.name) && node.parent && ts.isObjectLiteralExpression(node.parent)) ||
			(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && isBlock(node.left.name));
		if (writes) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
		ts.forEachChild(node, visit);
	};
	visit(tree);
	return found;
}

test("no extension blocks a tool call without recording it", () => {
	const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "extensions", "vendor"], { cwd: REPO, encoding: "utf8" })
		.split("\0")
		.filter((f) => /\.(ts|js|mjs)$/.test(f) && existsSync(join(REPO, f)));
	assert.ok(files.includes("extensions/usage-stats.ts"), "the extensions are read");
	assert.deepEqual(files.flatMap((f) => unrecordedBlocks(f, readFileSync(join(REPO, f), "utf8"))), []);
});

test("an extension that blocks without recording is caught", () => {
	const file = join(tmpDir("forgetful-guard-"), "forgetful.ts");
	writeFileSync(
		file,
		`export default (pi: any) => {
	pi.on("tool_call", () => ({ block: true, reason: "no" }));
	pi.on("tool_call", () => {
		const block = true;
		return { block, reason: "no" };
	});
	pi.on("tool_call", (_e: unknown, result: any) => {
		result.block = true;
		return result;
	});
};
`,
	);
	assert.deepEqual(unrecordedBlocks(file, readFileSync(file, "utf8")), [`${file}:2`, `${file}:5`, `${file}:8`]);
});
