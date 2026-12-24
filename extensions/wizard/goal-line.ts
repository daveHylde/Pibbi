/**
 * The goal line: the open wizard's goal and progress in one line of its own above the todos.
 *
 * Pi draws widgets in the order they were first set, and setting one again moves it last. So in the TUI the line's place
 * is taken once, at session start, before any todo exists (this extension loads before the todo one), by a component that
 * draws nothing while no wizard is open and reads the plan when drawn. A client that takes only text lines gets the line
 * set as text on every `draw`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { join } from "node:path";
import { visible } from "./ask.ts";
import { readPlan } from "./plan.ts";

const KEY = "pibbi-wizard-goal";

/** The goal and the progress of the wizard of `dir`; no progress before there is a plan. */
function parts(dir: string | undefined): [goal: string, progress: string] | undefined {
	if (!dir) return undefined;
	try {
		const { goal, steps } = readPlan(join(dir, "plan.json"))!;
		const counted = steps.filter((s) => s.status !== "skipped");
		const done = counted.filter((s) => s.status === "done").length;
		return [visible(goal).replace(/\s+/g, " "), steps.length ? `  ${done}/${counted.length}` : ""];
	} catch {
		return undefined; // a broken plan must not break the drawing of the screen
	}
}

/** `open` gives the state directory of the wizard this session runs. */
export function goalLine(open: () => string | undefined) {
	/** Set for a client that takes only text lines. */
	let textUi: ExtensionContext["ui"] | undefined;
	const draw = () => {
		const line = parts(open());
		textUi?.setWidget(KEY, line && [` ${line.join("")}`]);
	};
	/** Call at session start. */
	const place = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") {
			textUi = ctx.ui;
			return draw();
		}
		ctx.ui.setWidget(KEY, () => ({
			render: (width: number) => {
				const line = parts(open());
				if (!line) return [];
				const [goal, progress] = line;
				return [` ${truncateToWidth(goal, Math.max(0, width - 1 - visibleWidth(progress)))}${progress}`];
			},
			invalidate: () => {},
		}));
	};
	return { place, draw };
}
