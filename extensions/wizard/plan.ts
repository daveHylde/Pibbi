/**
 * Wizard mode's plan: the model, the only way to change it, and its plain-text view.
 *
 * A wizard's state lives in `<state root>/<slug>/`: `brief.md` (goal and context), `plan.json` (the {@link Plan}),
 * `cwd` (where its steps run), `owner` (the process and pane running it, while one does), `stage.log` (every step's
 * output or answer, see step.sh), `steps/<id>.done` (a step's exit code, which `wizard_run` waits on, and then on the
 * end of `running`), `running` (the step whose helper is at work, while it is), `asked` (the running step,
 * once it has asked the user before a run), `steps/<id>.ran` (something of the step other than a verify was launched) and `finished` (the outcome, once
 * `wizard_done` ran). The root is `$PIBBI_WIZARD_STATE`, else `~/.local/state/pibbi/wizards`. The plan file is written
 * only through {@link applyOp}, which validates every write. The session shows the steps as Pi's todos (index.ts).
 *
 * A failed step stops the plan: it stays failed until it has passed after all. {@link applyOp} lets nothing else run,
 * finish or be skipped meanwhile; the way on is a fix step (op `fix`), then the failed step again. The third fix of a
 * step that fails is the last ({@link gaveUp}).
 *
 * After a crash, op `resume` sets the last done step running to be verified again, and takes a step that was left running
 * for neither done nor failed. Both carry `check` until they are done, which needs a passed verify (op `passed`, which
 * `wizard_run` applies on exit 0) after the resume; while the re-verify is open nothing else runs. A step that had only
 * asked the user, with nothing but a verify run (`unrun`), goes back to what it was and gets no `check`.
 *
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const ACTORS = ["you", "agent"] as const;
export const STATUSES = ["pending", "running", "done", "failed", "skipped"] as const;
export const SIGNOFFS = ["production", "irreversible"] as const;
/** Failed fixes of one step after which the wizard stops. */
const MAX_FAILED_FIXES = 3;
export type Actor = (typeof ACTORS)[number];
export type Status = (typeof STATUSES)[number];

export interface Step {
	id: string;
	title: string;
	actor: Actor;
	/** What and why, at the top of the step's cards. */
	intro?: string;
	/** What the user does, one click or action a line. */
	clicks?: string[];
	/** The page a step of the user's opens on their Go. */
	url?: string;
	/** What a plan saved by an earlier version has for `intro`. */
	why?: string;
	verify: string;
	/** It changes production or cannot be undone: the user is asked before each run of it but a verify, and shown `target`. */
	signoff?: (typeof SIGNOFFS)[number];
	/** What a plan saved by an earlier version has for `signoff`; a new step is refused with it. */
	risky?: boolean;
	/** On a step with a sign-off: what it acts on (account, cluster, root, files). */
	target?: string;
	/** On a step with a sign-off: whether it can be undone, and how. */
	undo?: string;
	status: Status;
	/** Why a step was added to the drafted plan (a fix step, say). */
	added?: string;
	/** On a skipped step: why. */
	skipped?: string;
	/** On a failed step: the id of its fix step. */
	fix?: string;
	/** On a fix step: the id of the step that failed first, which its failures count against. */
	fixes?: string;
	/** How many of its fix steps failed, or left it failing. */
	failedFixes?: number;
	/** Set by a resume: the step must pass a verify before it is done. reverify: it was done; cut-off: it was left running. */
	check?: "reverify" | "cut-off";
	/** On a step with `check`: its verify has passed. */
	passed?: boolean;
}

export interface Plan {
	goal: string;
	steps: Step[];
	/** Something of the plan has run: it is no longer replaced whole. */
	ran?: boolean;
}

/** Whether the user is asked before each run of `step`. */
export const needsSignoff = (step: Step): boolean => !!(step.signoff || step.risky);

/** Whether the failure that led from `before` to `after` was the last fix its step gets. */
export const gaveUp = (before: Plan, after: Plan): boolean =>
	after.steps.some((s) => (s.failedFixes ?? 0) >= MAX_FAILED_FIXES && s.failedFixes! > (before.steps.find((b) => b.id === s.id)?.failedFixes ?? 0));

/** A step as the agent writes it: no status (it starts pending). */
export type StepInput = Omit<Step, "status"> & { status?: Status };

export type PlanOp =
	| { op: "set"; steps: StepInput[] }
	/** `reason`: why it is skipped. */
	| { op: "status"; id: string; status: Status; reason?: string }
	| { op: "add"; after: string; step: StepInput }
	| { op: "fix"; after: string; step: StepInput }
	/** `unrun`: the step left running that never got further than its question to the user. */
	| { op: "resume"; unrun?: string }
	/** The step's verify passed; `passed: false`: it is run again, so the last pass no longer counts. */
	| { op: "passed"; id: string; passed?: boolean };

type Env = Record<string, string | undefined>;

export function stateDir(slug: string, env: Env = process.env): string {
	const root = env.PIBBI_WIZARD_STATE || join(env.HOME ?? "", ".local", "state", "pibbi", "wizards");
	return join(root, slug);
}

/** At most 22 characters, so it reads as a name. */
export function slugify(goal: string): string {
	return goal
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 22)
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

/** Writes whole or not at all, so a crash never leaves a torn file. */
export function writePlan(file: string, plan: Plan): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(plan, null, 2)}\n`);
	renameSync(tmp, file);
}

const MASTER_PASSWORD = /keepassxc-cli|master[ _-]?password|kdbx/i;

/** Throws when `text`, something a wizard runs or shows, drives the password manager or asks for its master password. */
export function refuseMasterPassword(text: string, where: string): void {
	const hit = MASTER_PASSWORD.exec(text);
	if (hit)
		throw new Error(
			`refused: ${where} contains "${hit[0]}". A wizard never opens the password manager or asks for its master password: ` +
				"name the entry and field, and let the user paste that one value with wizard_run's secret and to",
		);
}

/** The most characters of what the user reads on a card or in a pane. */
export const LIMITS = { goal: 120, title: 80, intro: 240, click: 80, verify: 300, target: 120, undo: 120, added: 200, reason: 200, tell: 200, secret: 80 } as const;

const MAX_SENTENCES = 3;
const MAX_CLICKS = 4;

/** What the card of a new step says beyond its title, checked: a user's step has `intro` and `clicks`, a sign-off `intro`. */
function cardFields(input: StepInput, id: string): Pick<Step, "intro" | "clicks" | "url"> {
	const where = `step ${id}'s`;
	const card: Pick<Step, "intro" | "clicks" | "url"> = {};
	const intro = typeof input.intro === "string" ? input.intro.trim() : "";
	if (intro) {
		refuseMasterPassword(intro, `${where} intro`);
		checkLength(intro, "intro", `${where} intro`);
		if (intro.split(/(?<=[.!?])\s+(?=[\p{Lu}\d"'(])/u).length > MAX_SENTENCES) throw new Error(`${where} intro is more than ${MAX_SENTENCES} sentences: say what and why, no more`);
		card.intro = intro;
	} else if (input.actor === "you" || input.signoff) throw new Error(`step ${id}: intro is required: its card says what and why`);
	const clicks = input.clicks ?? [];
	if (!Array.isArray(clicks) || clicks.length > MAX_CLICKS || !clicks.every((c) => typeof c === "string" && c.trim()))
		throw new Error(`${where} clicks are one to ${MAX_CLICKS} lines of what the user does`);
	if (clicks.length) {
		// the card numbers them
		card.clicks = clicks.map((c) => c.trim().replace(/^\d+[.)]\s+/, ""));
		for (const [i, click] of card.clicks.entries()) {
			refuseMasterPassword(click, `${where} click ${i + 1}`);
			checkLength(click, "click", `${where} click ${i + 1}`);
		}
	} else if (input.actor === "you") throw new Error(`step ${id}: clicks are required on a step of the user's: one to ${MAX_CLICKS} lines of what they do`);
	const url = typeof input.url === "string" ? input.url.trim() : "";
	if (url) {
		if (/\s/.test(url) || !/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new Error(`${where} url must be an http or https address`);
		card.url = url;
	}
	return card;
}

/** Throws when `text` is too long for the user to read at a glance: over its {@link LIMITS}, or over `lines` lines. */
export function checkLength(text: string, field: keyof typeof LIMITS, where: string, lines = 1): void {
	const n = text.split("\n").length;
	if (text.length <= LIMITS[field] && n <= lines) return;
	throw new Error(
		`${where} is ${text.length} characters on ${n} line${n === 1 ? "" : "s"}, at most ${LIMITS[field]} on ${lines} allowed: the user reads it at a glance. ` +
			"Say it in fewer words; background goes in the chat, and what is really two things in two steps",
	);
}

function checkStep(input: StepInput, others: Step[]): Step {
	const text = (field: "id" | "title" | "verify" | "target" | "undo") => {
		const v = input[field];
		if (typeof v !== "string" || !v.trim()) throw new Error(`step ${input.id ?? "?"}: ${field} is required`);
		return v.trim();
	};
	const id = text("id");
	if (!/^[\w.-]{1,20}$/.test(id)) throw new Error("a step id is at most 20 letters, digits, dots, dashes or underscores: 1, 2, 2a");
	if (others.some((s) => s.id === id)) throw new Error(`duplicate step id "${id}"`);
	if (!ACTORS.includes(input.actor)) throw new Error(`step ${id}: actor must be you or agent`);
	if (input.status !== undefined && input.status !== "pending") throw new Error(`step ${id}: a new step starts pending`);
	for (const field of ["title", "verify"] as const) refuseMasterPassword(text(field), `step ${id}'s ${field}`);
	const step: Step = { id, title: text("title"), actor: input.actor, ...cardFields(input, id), verify: text("verify"), status: "pending" };
	if (input.risky) throw new Error(`step ${id}: risky is gone: a step that changes production or cannot be undone has signoff, ${SIGNOFFS.join(" or ")}`);
	if (input.signoff !== undefined) {
		if (!SIGNOFFS.includes(input.signoff)) throw new Error(`step ${id}: signoff is ${SIGNOFFS.join(" or ")}`);
		Object.assign(step, { signoff: input.signoff, target: text("target"), undo: text("undo") });
	}
	if (input.added?.trim()) step.added = input.added.trim();
	for (const field of ["title", "verify", "target", "undo", "added"] as const)
		if (step[field]) checkLength(step[field], field, `step ${id}'s ${field}`, field === "verify" ? 5 : 1);
	return step;
}

function find(plan: Plan, id: string): number {
	const i = plan.steps.findIndex((s) => s.id === id);
	if (i < 0) throw new Error(`no step "${id}"`);
	return i;
}

/** The start time of `pid`, which tells it from a later process of the same number; undefined when it does not run. */
export function startedAt(pid: number): string | undefined {
	try {
		return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
	} catch {
		return undefined;
	}
}

/**
 * The step a helper is still running (see step.sh's `running` file), if that helper lives: the file
 * may be left from before a reboot, its pid anyone's by now, so the process must be step.sh on this dir and step.
 */
export function runningStep(dir: string): string | undefined {
	try {
		const [id, pid] = readFileSync(join(dir, "running"), "utf8").trim().split(" ");
		const argv = readFileSync(`/proc/${Number(pid)}/cmdline`, "utf8").split("\0");
		return argv.some((a, i) => basename(a) === "step.sh" && argv[i + 1] === dir && argv[i + 2] === id) ? id : undefined;
	} catch {
		return undefined;
	}
}

/** Whether a failed step still waits for a fix step (none yet, or the one it had was skipped). */
function unanswered(plan: Plan, step: Step): boolean {
	return step.status === "failed" && (!step.fix || plan.steps.find((s) => s.id === step.fix)?.status === "skipped");
}

/** The first failed step that waits for one. */
export function unansweredFailure(plan: Plan): Step | undefined {
	return plan.steps.find((s) => unanswered(plan, s));
}

/** Throws unless `step` may go to `status` given the plan's failed steps. */
function checkFailures(plan: Plan, step: Step, status: Status): void {
	if (status === "failed") return;
	const failed = plan.steps.filter((s) => s.status === "failed");
	if (!failed.length) return;
	const done = (id?: string) => plan.steps.find((s) => s.id === id)?.status === "done";
	const ok =
		step.status === "failed"
			? (status === "running" && done(step.fix)) || (status === "skipped" && !!step.fix)
			: step.status === "running"
				? status !== "skipped"
				: step.status === "pending" && status === "running" && failed.some((f) => f.fix === step.id);
	if (ok) return;
	const first = unansweredFailure(plan) ?? failed[0];
	const next = unanswered(plan, first) ? "propose a fix step with op fix" : `run its fix step ${first.fix} first, then step ${first.id} again`;
	throw new Error(`step ${first.id} failed: nothing else runs, finishes or is skipped. ${next[0].toUpperCase()}${next.slice(1)}`);
}

/** Throws unless `step` may go to `status` given the steps a resume left to verify. */
function checkVerify(plan: Plan, step: Step, status: Status): void {
	const failed = plan.steps.some((s) => s.status === "failed");
	// the re-verify comes first; a cut-off step waits its turn, but not ahead of a failed step's fix
	const first = plan.steps.find((s) => s.check && s.status === "running") ?? (failed ? undefined : plan.steps.find((s) => s.check));
	if (first && first.id !== step.id) throw new Error(`step ${first.id} must pass its verify first: nothing else runs, finishes or is skipped`);
	if (step.check && (status === "pending" || status === "skipped" || (status === "done" && !step.passed)))
		throw new Error(`step ${step.id} must pass its verify first: set it running and run the verify with wizard_run (verify: true)`);
}

/** The plan after `op`, or an Error saying why the write is invalid. The input plan is never changed. */
export function applyOp(plan: Plan, op: PlanOp, unrun?: string): Plan {
	const steps = plan.steps.map((s) => ({ ...s }));
	switch (op.op) {
		case "set": {
			if (plan.ran || steps.some((s) => s.status === "running" || s.status === "done" || s.status === "failed"))
				throw new Error("the plan has run something: amend it with add, fix or status skipped");
			if (!op.steps?.length) throw new Error("a plan needs at least one step");
			const next: Step[] = [];
			for (const s of op.steps) next.push(checkStep(s, next));
			const { ran: _, ...draft } = plan;
			return { ...draft, steps: next };
		}
		case "status": {
			if (!STATUSES.includes(op.status)) throw new Error(`status must be one of ${STATUSES.join(", ")}`);
			const i = find(plan, op.id);
			const running = steps.find((s) => s.status === "running" && s.id !== op.id);
			if (op.status === "running" && running) throw new Error(`step ${running.id} is already running`);
			checkFailures(plan, steps[i], op.status);
			checkVerify(plan, steps[i], op.status);
			if (op.status === "done" && steps[i].status !== "running") throw new Error(`step ${op.id} is not running: a step is done only after it ran and its verify passed`);
			if (op.status === "skipped") {
				const reason = op.reason?.trim();
				if (!reason) throw new Error(`step ${op.id}: skipped needs a reason`);
				checkLength(reason, "reason", "reason");
				steps[i].skipped = reason;
			} else delete steps[i].skipped;
			if (op.status === "failed" && steps[i].status !== "failed") {
				const root = steps.find((s) => s.id === steps[i].fixes) ?? (steps.find((s) => s.id === steps[i].fix)?.status === "done" ? steps[i] : undefined);
				if (root) root.failedFixes = (root.failedFixes ?? 0) + 1;
			}
			delete steps[i].passed;
			// a failed verify is an ordinary failure from here on
			if (op.status === "done" || op.status === "failed") delete steps[i].check;
			// a new failure needs a new answer
			if (op.status === "failed" && steps[i].status !== "failed") delete steps[i].fix;
			steps[i].status = op.status;
			return { ...plan, steps, ...(op.status === "running" ? { ran: true } : {}) };
		}
		case "add":
		case "fix": {
			const i = find(plan, op.after);
			if (!op.step?.added?.trim()) throw new Error("an added step needs an added reason");
			const failed = unansweredFailure(plan);
			if (op.op === "add" && failed) throw new Error(`step ${failed.id} failed: add its fix step with op fix`);
			if (op.op === "fix" && steps[i].status !== "failed") throw new Error(`step ${op.after} has not failed`);
			if (op.op === "fix" && !unanswered(plan, steps[i])) throw new Error(`step ${op.after} already has the fix step ${steps[i].fix}`);
			const added = checkStep(op.step, steps);
			if (op.op === "fix") {
				steps[i].fix = added.id;
				added.fixes = steps[i].fixes ?? steps[i].id;
			}
			steps.splice(i + 1, 0, added);
			return { ...plan, steps };
		}
		case "resume": {
			for (const s of steps) {
				// a re-verify cut off again is still the one to verify first
				if (s.status !== "running" || s.check === "reverify") continue;
				s.status = s.fix ? "failed" : "pending";
				if (s.id !== op.unrun) s.check = "cut-off";
				delete s.passed;
			}
			let again = steps.find((s) => s.status === "running");
			if (!again) {
				again = steps.findLast((s) => s.status === "done");
				if (again) Object.assign(again, { status: "running", check: "reverify" });
			}
			delete again?.passed;
			return { ...plan, steps };
		}
		case "passed": {
			const s = steps[find(plan, op.id)];
			if (s.status !== "running" || !s.check) throw new Error(`step ${op.id} has no open verify`);
			s.passed = op.passed ?? true;
			return { ...plan, steps };
		}
		default:
			throw new Error(`unknown op "${(op as { op: string }).op}"`);
	}
}

const CHECK = { reverify: "  (re-verifying)", "cut-off": "  (cut off: verify it first)" };

const MARK: Record<Status, string> = { pending: "·", running: "▶", done: "✔", failed: "✘", skipped: "–" };

/** The step the view details: the running one, else the first pending one. */
function current(plan: Plan): Step | undefined {
	return plan.steps.find((s) => s.status === "running") ?? plan.steps.find((s) => s.status === "pending");
}

/** The plan as text, for the agent. */
export function renderPlan(plan: Plan): string {
	const lines = [`Goal: ${plan.goal}`, `Progress: ${plan.steps.filter((s) => s.status === "done").length}/${plan.steps.length}`];
	lines.push("");
	for (const s of plan.steps) lines.push(`${MARK[s.status]} ${s.id}  ${s.title}  [${s.actor}]${needsSignoff(s) ? "  (asks you first)" : ""}${s.added ? `  (added: ${s.added})` : ""}${s.skipped ? `  (skipped: ${s.skipped})` : ""}${s.check ? CHECK[s.check] : ""}`);
	const step = current(plan);
	if (step) lines.push("", `Step ${step.id}: ${step.title}`, `  verify: ${step.verify}`);
	lines.push("");
	return lines.join("\n");
}
