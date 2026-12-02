/**
 * smoke.ts — engine-level smoke test for lsp-client.ts against a real language
 * server (typescript-language-server). No model involved.
 *
 *   node ~/.pi/agent/vendor/pi-lsp/smoke.ts
 */

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { applyWorkspaceEdit, LspClient } from "./lsp-client.ts";

const ROOT = path.join(os.tmpdir(), "pi-lsp-smoke");
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!ok) failures++;
}

async function main(): Promise<void> {
	await fs.rm(ROOT, { recursive: true, force: true });
	await fs.mkdir(ROOT, { recursive: true });
	await fs.writeFile(path.join(ROOT, "main.ts"), `export function greet(name: string): string {\n  return "hi " + name;\n}\n\nconst bad: number = greet("x");\nexport { bad };\n`);
	await fs.writeFile(path.join(ROOT, "other.ts"), `import { greet } from "./main";\nconsole.log(greet("there"));\n`);

	const client = new LspClient("typescript", ["typescript-language-server", "--stdio"], ROOT);
	await client.start();
	check("server starts", client.alive);

	// diagnostics: `bad` is a string assigned to number
	const diags = await client.diagnostics(path.join(ROOT, "main.ts"));
	check("diagnostics find the type error", diags.some((d) => d.severity === "error"), JSON.stringify(diags.slice(0, 2)));

	// definition: greet("there") in other.ts → main.ts:1
	const defs = await client.definition(path.join(ROOT, "other.ts"), 2, 13);
	check("definition resolves", defs.some((d) => d.path.endsWith("main.ts") && d.line === 1), JSON.stringify(defs[0]));

	// references: greet declared in main.ts → used in main.ts + other.ts
	const refs = await client.references(path.join(ROOT, "main.ts"), 1, 17);
	check("references found in both files", new Set(refs.map((r) => path.basename(r.path))).size === 2, `${refs.length} refs`);

	// hover
	const hover = await client.hover(path.join(ROOT, "main.ts"), 1, 17);
	check("hover returns type info", typeof hover === "string" && hover.includes("greet"), hover?.slice(0, 60));

	// symbols
	const symbols = await client.documentSymbols(path.join(ROOT, "main.ts"));
	check("symbols list greet", symbols.some((s) => s.name.includes("greet")), symbols.map((s) => s.name).join(", "));

	// rename across files (workspace edit application)
	const edit = await client.rename(path.join(ROOT, "main.ts"), 1, 17, "salute");
	check("rename returns a workspace edit", edit !== null, edit ? JSON.stringify(Object.keys(edit)) : "null");
	if (edit) {
		const applied = await applyWorkspaceEdit(edit, (_p, fn) => fn());
		await client.syncDocuments(applied.paths); // same step the lsp_rename tool performs
		check("rename applied to both files", applied.files === 2 && applied.errors.length === 0, JSON.stringify(applied));
		const main = await fs.readFile(path.join(ROOT, "main.ts"), "utf8");
		const other = await fs.readFile(path.join(ROOT, "other.ts"), "utf8");
		check("rename rewrote contents", main.includes("function salute") && other.includes('salute("there")'));
		const diags2 = await client.diagnostics(path.join(ROOT, "other.ts"));
		check("no new diagnostics after rename", diags2.every((d) => d.severity !== "error"), JSON.stringify(diags2));
	}

	await client.stop();
	console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
	process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
	console.error("smoke crashed:", e);
	process.exit(1);
});
