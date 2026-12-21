/**
 * Wizard mode's plan: the model, the only way to change it, and its plain-text view.
 *
 * A wizard's state lives in `<state root>/<slug>/`: `brief.md` (what the caller handed over), `plan.json` (the
 * {@link Plan}), `panes.json` (the herdr pane ids of its tab), `caller` (the agent to mail when done, if one started it),
 * `stage.log` (every step's output or answer, see step.sh), `steps/<id>.done` (a step's exit code, what `wizard_run` waits on)
 * and `running` (the step the I/O shell is busy with, while it is). The root is `$PIBBI_WIZARD_STATE`, else
 * `~/.local/state/pibbi/wizards`. The plan file is written only through {@link applyOp}, which validates every write,
 * so the viewer can always render it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ACTORS = ["you", "agent"] as const;
export const STATUSES = ["pending", "running", "done", "failed", "skipped"] as const;
export type Actor = (typeof ACTORS)[number];
export type Status = (typeof STATUSES)[number];

export interface Step {
	id: string;
	title: string;
	actor: Actor;
	why: string;
	verify: string;
	risk: string;
	status: Status;
	/** Why a step was added after approval (a fix step, say). */
	added?: string;
}

export interface Plan {
	goal: string;
	steps: Step[];
	/** ISO time the user approved the plan; absent while it is a draft. */
	approved?: string;
}

/** A step as the agent writes it: no status (it starts pending). */
export type StepInput = Omit<Step, "status"> & { status?: Status };

export type PlanOp =
	| { op: "set"; steps: StepInput[] }
	| { op: "approve" }
	| { op: "status"; id: string; status: Status }
	| { op: "add"; after: string; step: StepInput };

type Env = Record<string, string | undefined>;

export function stateDir(slug: string, env: Env = process.env): string {
	const root = env.PIBBI_WIZARD_STATE || join(env.HOME ?? "", ".local", "state", "pibbi", "wizards");
	return join(root, slug);
}

export function slugify(goal: string): string {
	return goal
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
}

export function newPlan(goal: string): Plan {
	return { goal, steps: [] };
}

/** The plan in `file`, or undefined when there is none yet. Throws on a file that is not a plan. */
export function readPlan(file: string): Plan | undefined {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
	return JSON.parse(raw) as Plan;
}

/** Writes whole or not at all, so a watching viewer never reads a torn file. */
export function writePlan(file: string, plan: Plan): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(plan, null, 2)}\n`);
	renameSync(tmp, file);
}

function checkStep(input: StepInput, others: Step[]): Step {
	const text = (field: "id" | "title" | "why" | "verify" | "risk") => {
		const v = input[field];
		if (typeof v !== "string" || !v.trim()) throw new Error(`step ${input.id ?? "?"}: ${field} is required`);
		return v.trim();
	};
	const id = text("id");
	if (others.some((s) => s.id === id)) throw new Error(`duplicate step id "${id}"`);
	if (!ACTORS.includes(input.actor)) throw new Error(`step ${id}: actor must be you or agent`);
	if (input.status !== undefined && input.status !== "pending") throw new Error(`step ${id}: a new step starts pending`);
	const step: Step = { id, title: text("title"), actor: input.actor, why: text("why"), verify: text("verify"), risk: text("risk"), status: "pending" };
	if (input.added?.trim()) step.added = input.added.trim();
	return step;
}

function find(plan: Plan, id: string): number {
	const i = plan.steps.findIndex((s) => s.id === id);
	if (i < 0) throw new Error(`no step "${id}"`);
	return i;
}

/** The plan after `op`, or an Error saying why the write is invalid. The input plan is never changed. */
export function applyOp(plan: Plan, op: PlanOp, now = new Date()): Plan {
	const steps = plan.steps.map((s) => ({ ...s }));
	switch (op.op) {
		case "set": {
			if (plan.approved) throw new Error("the plan is already approved; amend it with add or status");
			if (!op.steps?.length) throw new Error("a plan needs at least one step");
			const next: Step[] = [];
			for (const s of op.steps) next.push(checkStep(s, next));
			return { goal: plan.goal, steps: next };
		}
		case "approve":
			if (plan.approved) throw new Error("the plan is already approved");
			if (!steps.length) throw new Error("the plan has no steps to approve");
			return { ...plan, steps, approved: now.toISOString() };
		case "status": {
			if (!STATUSES.includes(op.status)) throw new Error(`status must be one of ${STATUSES.join(", ")}`);
			const i = find(plan, op.id);
			if (op.status !== "pending" && !plan.approved) throw new Error("the plan is not approved: no step can start or finish yet");
			const running = steps.find((s) => s.status === "running" && s.id !== op.id);
			if (op.status === "running" && running) throw new Error(`step ${running.id} is already running`);
			steps[i].status = op.status;
			return { ...plan, steps };
		}
		case "add": {
			const i = find(plan, op.after);
			if (!plan.approved) throw new Error("the plan is still a draft: replace it with set");
			if (!op.step?.added?.trim()) throw new Error("an added step needs an added reason");
			steps.splice(i + 1, 0, checkStep(op.step, steps));
			return { ...plan, steps };
		}
		default:
			throw new Error(`unknown op "${(op as { op: string }).op}"`);
	}
}

const MARK: Record<Status, string> = { pending: "·", running: "▶", done: "✔", failed: "✘", skipped: "–" };

/** The step the view details: the running one, else the first pending one. */
function current(plan: Plan): Step | undefined {
	return plan.steps.find((s) => s.status === "running") ?? plan.steps.find((s) => s.status === "pending");
}

/** The plan as the plan pane shows it. */
export function renderPlan(plan: Plan): string {
	const lines = [`Goal: ${plan.goal}`];
	lines.push(plan.approved ? `Progress: ${plan.steps.filter((s) => s.status === "done").length}/${plan.steps.length}` : "DRAFT: waiting for your approval. Nothing runs before it.");
	lines.push("");
	for (const s of plan.steps) lines.push(`${MARK[s.status]} ${s.id}  ${s.title}  [${s.actor}]${s.added ? `  (added: ${s.added})` : ""}`);
	const step = plan.approved ? current(plan) : undefined;
	if (step) lines.push("", `Step ${step.id}: ${step.title}`, `  why:    ${step.why}`, `  verify: ${step.verify}`, `  risk:   ${step.risk}`);
	lines.push("");
	return lines.join("\n");
}
