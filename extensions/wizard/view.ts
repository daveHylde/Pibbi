/**
 * The wizard's plan view, run in the top-right pane: `view.ts <plan.json> [--once]`, started by viewCommand in index.ts.
 * Read-only: it only reads the plan file and redraws when the file changes. It never prompts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderPlan, type Plan } from "./plan.ts";

/** Draws now and again whenever the plan file's text changes (polled every `ms`). Returns the stop function. */
export function watchPlan(file: string, draw: (text: string) => void, ms = 300): () => void {
	let last: string | undefined;
	const tick = () => {
		let raw = "";
		try {
			raw = readFileSync(file, "utf8");
		} catch {}
		if (raw === last) return;
		last = raw;
		if (!raw) return draw("Waiting for the wizard agent to draft the plan...\n");
		try {
			draw(renderPlan(JSON.parse(raw) as Plan));
		} catch {} // a file that is not a plan keeps the last view until the next change
	};
	tick();
	const timer = setInterval(tick, ms);
	return () => clearInterval(timer);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [file, flag] = process.argv.slice(2);
	const stop = watchPlan(file, (text) => process.stdout.write(`\x1b[2J\x1b[H${text}`));
	if (flag === "--once") stop();
}
