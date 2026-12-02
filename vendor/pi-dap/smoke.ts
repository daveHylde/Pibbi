/**
 * smoke.ts — engine-level smoke test for pi-dap against `dlv dap` (Go).
 * No model involved.
 *
 *   node ~/.pi/agent/vendor/pi-dap/smoke.ts
 */

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadConfig, materialize, profileForLanguage } from "./adapters.ts";
import { DapSession } from "./dap-client.ts";

const ROOT = path.join(os.tmpdir(), "pi-dap-smoke");
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
	if (!ok) failures++;
}

async function main(): Promise<void> {
	await fs.rm(ROOT, { recursive: true, force: true });
	await fs.mkdir(ROOT, { recursive: true });
	await fs.writeFile(
		path.join(ROOT, "main.go"),
		`package main\n\nimport "fmt"\n\nfunc double(x int) int {\n\treturn x * 2\n}\n\nfunc main() {\n\tn := 21\n\tanswer := double(n)\n\tfmt.Println("answer:", answer)\n}\n`,
	);
	await fs.writeFile(path.join(ROOT, "go.mod"), "module smoke\n\ngo 1.26\n");

	const adapters = await loadConfig();
	const profile = profileForLanguage(adapters, "go");
	check("go adapter profile found", !!profile);
	if (!profile) return;

	const target = await materialize(profile, { program: ROOT, args: [], cwd: ROOT });
	const session = new DapSession(target);
	await session.start([{ path: path.join(ROOT, "main.go"), line: 11 }]);
	check("adapter starts + launch + configurationDone", session.alive);

	const outcome = await session.waitForStop(20_000);
	check("breakpoint hit", outcome.status === "stopped", JSON.stringify(outcome).slice(0, 120));
	if (outcome.status !== "stopped") {
		await session.stop();
		return;
	}

	const frames = await session.stackTrace();
	check("stack top is main.main", frames[0]?.name === "main.main", frames.map((f) => f.name).join(" ← "));
	check("stack line matches breakpoint", frames[0]?.line === 11, `line ${frames[0]?.line}`);

	const scopes = await session.scopes(frames[0].id);
	check("scopes returned", scopes.length > 0, scopes.map((s) => s.name).join(", "));
	const locals = scopes.find((s) => !s.expensive);
	const vars = locals ? await session.variables(locals.variablesReference) : [];
	const n = vars.find((v) => v.name === "n");
	check("local n == 21", n?.value === "21", `${n?.name}=${n?.value}`);

	const evaluated = await session.evaluate("n * 10", frames[0].id);
	check("eval n*10 == 210", evaluated.includes("210"), evaluated);

	const stepped = await session.step("into");
	check("step into double()", stepped.status === "stopped" && stepped.stopped.reason === "step", JSON.stringify(stepped).slice(0, 100));
	if (stepped.status === "stopped") {
		const frames2 = await session.stackTrace();
		check("inside main.double", frames2[0]?.name === "main.double", frames2[0]?.name);
		const x = await session.evaluate("x", frames2[0].id);
		check("param x == 21", x.includes("21"), x);
	}

	const out = await session.step("out");
	check("step out returns to main", out.status === "stopped", JSON.stringify(out).slice(0, 80));
	// step-out lands on the call line where `answer` is not yet assigned — step over it
	const over = await session.step("over");
	check("step over advances past assignment", over.status === "stopped", JSON.stringify(over).slice(0, 80));
	const frames3 = await session.stackTrace();
	const answerLocal = await session.evaluate("answer", frames3[0]?.id).catch((e) => `EVAL_ERROR: ${String(e)}`);
	check("answer == 42 after return", answerLocal.includes("42"), answerLocal);

	const resumed = await session.resume();
	check("continue runs to exit", resumed.status === "exited", JSON.stringify(resumed).slice(0, 80));
	check("debuggee output captured", session.lastOutput.some((l) => l.includes("answer: 42")), session.lastOutput.join(" | ").slice(0, 100));

	await session.stop();
	console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
	process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
	console.error("smoke crashed:", e);
	process.exit(1);
});
