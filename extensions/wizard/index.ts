/**
 * Wizard mode: steps only the user can take, run by the session that owns the work, one at a time.
 *
 * `wizard_start` (or `/wizard <goal>`) opens a wizard in this session: it makes the state directory (see plan.ts) and
 * registers the tools that work on it, `wizard_plan`, `wizard_run` and `wizard_done`, for the turn after this one. A session has one wizard at a
 * time. The user approves the plan in a dialog; until then {@link applyOp} lets no step start. From then on the steps
 * show as Pi's own todos ({@link showTodos}); plan.json stays the truth, the todos follow it.
 *
 * What the user can do or answer in the open, the agent asks in the chat. Only what must stay out of the context gets a
 * pane: a value they paste (`secret`) or a command they type into (`interactive`). The user says yes in the session
 * first, so they are there when the pane takes the focus and nothing meant for it is typed into the chat. The pane
 * runs step.sh in place of its shell, so it closes when the step ends; the agent gets the result, never the input. The agent's own commands
 * run in the background, logged to `stage.log`.
 *
 * On a step marked risky every run asks the user first, in one question ({@link question}): the command, the target, what
 * changes and whether it can be undone, and for a pane also what to do there. No yes is kept for later; only a command the
 * agent marks `verify`, as it changes nothing, runs unasked. A non-zero exit marks the step failed, which stops the run
 * (see plan.ts) until the user OKs, edits or aborts a fix step in a dialog; skipping a step asks the user too.
 *
 * `owner` in the state directory names the process and session in charge. A reload keeps the wizard open; when the
 * session ends or crashes, `wizard_start` with `resume` (or `/wizard resume <slug>`) takes it over from the saved plan
 * in any session, and the last done step is verified again first (see plan.ts's `resume`). `/wizard list` shows the
 * unfinished ones.
 */
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { idleSender } from "../send-when-idle.ts";
import { applyOp, newPlan, readPlan, refuseMasterPassword, renderPlan, runningStep, slugify, stateDir, unansweredFailure, writePlan, type Plan, type PlanOp, type Step, type StepInput } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const STEP = fileURLToPath(new URL("./step.sh", import.meta.url));
const SKILL = fileURLToPath(new URL("../../skills/engineering/wizard/SKILL.md", import.meta.url));
const TAIL_LINES = 40;
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const KICKOFF =
	`You run it, here: read ${SKILL} first unless you have. Draft the whole plan with wizard_plan (op set) and have the user approve it (op approve); ` +
	"run nothing before that. Then one step at a time: set it running, do it, run its verify with wizard_run, and set it done only once the verify passes. " +
	"Ask the user in this session. Never ask for a secret here: use wizard_run's secret and to. After the last verify, call wizard_done.";

const SCRIPT = /\.(ba|z|fi)?sh$|\.(py|rb|pl|[cm]?[jt]s)$/;

/** A command that runs the file it is given, whatever that file looks like. */
const RUNNER = /^(.*\/)?((ba|z|fi|da|k)?sh|source|\.|python[\d.]*|node|bun|ruby|perl)$/;

/** Words that may stand before the command itself: assignments, options, shell keywords and commands that run another. */
const PREFIX = /^(\w+=.*|-.*|\d+[smhd]?|!|\{|if|then|elif|else|while|until|do|sudo|env|exec|command|time|timeout|nice|nohup|xargs)$/s;

/** The option with which `runner` runs inline code or a module (`bash -c`, `python3 -m`, `node -e`), not a file. */
const inlineOption = (runner: string) => (/(sh|source|\.)$/.test(runner) ? /^-\w*c$/ : /^-(\w*[cemp]|-eval|-print)$/);

/** Whether the regular file `file` is a script: by its name, or by a `#!` line, read alone so a large data file stays unread. */
function isScript(file: string): boolean {
	if (SCRIPT.test(file)) return true;
	const fd = openSync(file, "r");
	try {
		const head = Buffer.alloc(2);
		readSync(fd, head);
		return head.toString() === "#!";
	} finally {
		closeSync(fd);
	}
}

/** The words of each simple command in `command`, quotes resolved; a quoted string is read as commands too (`bash -c "…"`). */
function commandsIn(command: string): string[][] {
	let words: string[] = [];
	let redirect = false; // the next word is a redirect's file, not the command's
	const commands = [words];
	for (const [token] of command.matchAll(/(\\.|'[^']*'|"(\\.|[^"\\])*"|[^\s'"\\`;|&()<>])+|[;|&()`\n<>]/gs)) {
		if (/^[;|&()`\n<>]$/.test(token)) {
			redirect = /[<>]/.test(token);
			if (!redirect) commands.push((words = []));
			continue;
		}
		const word = token.replace(/\\(.)|'([^']*)'|"((\\.|[^"\\])*)"/gs, (_, escaped, single, double) => escaped ?? single ?? double.replace(/\\(.)/gs, "$1"));
		if (!redirect) words.push(word);
		redirect = false;
		if (/[\s;|&()`]/.test(word)) commands.push(...commandsIn(word));
	}
	return commands;
}

/** The scripts a command names, as far as its words show, a `cd` before them followed: each one's path and its lines that do not start with `#` or `//`. */
function scriptsIn(command: string, cwd: string): { file: string; code: string }[] {
	const isFile = (file: string) => {
		try {
			return statSync(file).isFile();
		} catch {
			return false; // no such file, or a word no path can be, e.g. a long string
		}
	};
	const run = new Set<string>(); // files an interpreter is given
	const named = new Set<string>();
	// The second reading splits at every quote, for a path inside other code (`python3 -c "run(['./x.sh'])"`).
	const flat = command.split(/[\s'"`;|&()<>=]+/).filter(Boolean);
	for (const commands of [commandsIn(command), [flat]]) {
		const dirs = [cwd];
		for (const raw of commands) {
			const words = raw.map((word) => word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()));
			words.forEach((word, i) => words[i - 1] === "cd" && dirs.push(resolve(dirs.at(-1)!, word)));
			const paths = words.map((word) => dirs.map((dir) => resolve(dir, word)));
			for (const path of paths.flat()) named.add(path);
			const runner = words.findIndex((word) => !PREFIX.test(word));
			if (raw === flat || !RUNNER.test(words[runner] ?? "")) continue;
			// It runs the first file after it: its options, their values and a subcommand are no files.
			const script = paths.findIndex((tried, i) => i > runner && tried.some(isFile));
			if (script < 0 || words.slice(runner + 1, script).some((word) => inlineOption(words[runner]).test(word))) continue;
			for (const path of paths[script]) run.add(path);
		}
	}
	return [...named].flatMap((file) => {
		try {
			return isFile(file) && (run.has(file) || isScript(file)) ? [{ file, code: readFileSync(file, "utf8").replace(/^[ \t]*(#|\/\/).*$/gm, "") }] : [];
		} catch {
			return []; // not one this session can read
		}
	});
}

async function herdr(exec: Exec, ...args: string[]): Promise<any> {
	const r = await exec("herdr", args, { timeout: 30000 });
	if (r.code !== 0) throw new Error(`herdr ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
	return r.stdout.trim() ? JSON.parse(r.stdout).result : {};
}

interface Owner {
	pid: number;
	/** The process's start time, as a pid is used again after a reboot. */
	started: string;
	session: string;
}

function startedAt(pid: number): string | undefined {
	try {
		return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
	} catch {
		return undefined;
	}
}

/** Clears what an earlier run of step `id` left, so that it is not taken for the next one's end. */
function clearRun(dir: string, id: string): void {
	rmSync(join(dir, "steps", `${id}.done`), { force: true });
	rmSync(join(dir, "running"), { force: true });
	rmSync(join(dir, "asked"), { force: true });
}

/** Notes that something of step `id` was launched, for good, whatever came of it: unlike its exit code, no later run takes this away. */
const ranFile = (dir: string, id: string) => join(dir, "steps", `${id}.ran`);

/** The step that asked the user before a run, when nothing of it but a verify has ever run. */
function unrunStep(dir: string): string | undefined {
	if (!existsSync(join(dir, "asked"))) return undefined;
	const id = readFileSync(join(dir, "asked"), "utf8").trim();
	return existsSync(ranFile(dir, id)) ? undefined : id;
}

/** Who runs the wizard of `dir`, while that process lives. */
function ownerOf(dir: string): Owner | undefined {
	try {
		const owner = JSON.parse(readFileSync(join(dir, "owner"), "utf8")) as Owner;
		return owner.started && startedAt(owner.pid) === owner.started ? owner : undefined;
	} catch {
		return undefined;
	}
}

/** Creates the state directory of a new wizard and returns it. */
function createWizard(env: Env, cwd: string, goal: string, brief?: string): string {
	const base = slugify(goal) || "wizard";
	let slug = base;
	for (let n = 2; existsSync(stateDir(slug, env)); n++) slug = `${base}-${n}`;
	const dir = stateDir(slug, env);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "brief.md"), `# Wizard brief\n\nGoal: ${goal}\n\n${brief?.trim() ?? ""}\n`);
	writePlan(join(dir, "plan.json"), newPlan(goal));
	writeFileSync(join(dir, "cwd"), `${cwd}\n`);
	return dir;
}

function resumePrompt(dir: string, plan: Plan): string {
	const lines = [`It was interrupted: ${join(dir, "brief.md")} is its brief, ${join(dir, "plan.json")} its plan and ${join(dir, "stage.log")} holds what ran. Read them.`];
	if (!plan.approved) lines.push("The plan is still a draft: show it and ask the user to approve it (op approve), drafting it first if it is empty.");
	else {
		const again = plan.steps.find((s) => s.status === "running");
		if (again) lines.push(`Do not redraft or re-approve. First re-verify step ${again.id}: it is set running; run its verify with wizard_run (verify: true) and set it done only once it passes. For a step of the user's that only they can judge, set it done right away: that asks them. Nothing else runs before that.`);
		for (const s of plan.steps.filter((s) => s.check === "cut-off"))
			lines.push(`Step ${s.id} was cut off: its command may have finished, failed or stopped halfway. When its turn comes, set it running and run its verify (verify: true) before anything else of it.`);
		const failed = unansweredFailure(plan);
		if (failed) lines.push(`Step ${failed.id} failed and has no fix step: after the re-verify, show its log tail and diagnosis and propose one (op fix).`);
		lines.push("Then continue at the first step that is not done.");
	}
	return lines.join(" ");
}

/** Makes the saved plan of an unfinished wizard that nobody runs ready to go on; returns its state directory and plan. */
function reviveWizard(env: Env, slug: string): { dir: string; plan: Plan } {
	const dir = stateDir(slug, env);
	const planFile = join(dir, "plan.json");
	if (!/^[a-z0-9-]+$/.test(slug) || !existsSync(planFile)) throw new Error(`There is no wizard "${slug}": see /wizard list.`);
	if (existsSync(join(dir, "finished"))) throw new Error(`Wizard ${slug} is finished (${readFileSync(join(dir, "finished"), "utf8").trim()}). State: ${dir}`);
	let plan: Plan;
	try {
		plan = readPlan(planFile)!;
		if (!Array.isArray(plan.steps)) throw new Error("no steps");
	} catch (e) {
		throw new Error(`Wizard ${slug}'s plan is unreadable (${(e as Error).message}): ${planFile}`);
	}
	const owner = ownerOf(dir);
	if (owner) throw new Error(`Wizard ${slug} is already open in another session (pid ${owner.pid}): go on there.`);
	const busy = runningStep(dir);
	if (busy) throw new Error(`Step ${busy} of wizard ${slug} is still running from before: wait for its end in ${join(dir, "stage.log")}, or close its pane, then resume again.`);

	if (plan.approved) {
		plan = applyOp(plan, { op: "resume", unrun: unrunStep(dir) });
		// its earlier run's marker must not be read as this verify's end
		const again = plan.steps.find((s) => s.status === "running");
		if (again) clearRun(dir, again.id);
		writePlan(planFile, plan);
	}
	return { dir, plan };
}

const wizardDirs = (env: Env) => {
	const root = dirname(stateDir("_", env));
	const slugs = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
	return slugs.map((slug) => stateDir(slug, env)).filter((dir) => !existsSync(join(dir, "finished")));
};

/** The unfinished wizards, one line each: slug, steps done, running or resumable, goal. */
function listWizards(env: Env): string {
	const lines = wizardDirs(env).map((dir) => {
		try {
			const plan = readPlan(join(dir, "plan.json"))!;
			const done = plan.steps.filter((s) => s.status === "done").length;
			return `${basename(dir)}  ${done}/${plan.steps.length}  ${ownerOf(dir) ? "running" : "resumable"}  ${plan.goal.replace(/\s+/g, " ")}`;
		} catch {
			return `${basename(dir)}  unreadable state: ${dir}`;
		}
	});
	return lines.join("\n") || "No running or resumable wizards.";
}

interface Todo {
	id: number;
	subject: string;
	status: "pending" | "in_progress" | "completed" | "deleted";
	metadata?: Record<string, unknown>;
}

const TODO_STATUS = { pending: "pending", running: "in_progress", failed: "in_progress", done: "completed" } as const;

/**
 * Makes Pi's todos show `steps` (skipped ones left out) as the todos of wizard `slug`, leaving other todos alone. The
 * todo tool cannot reorder, nor take a completed todo back: then the wizard's todos are made anew.
 */
async function showTodos(pi: ExtensionAPI, ctx: ExtensionToolContext, slug: string, steps: Step[]): Promise<void> {
	// Pi lets a tool call only active ones, and slim keeps todo off until it is asked for, dropping it again each turn
	const active = pi.getActiveTools();
	if (!active.includes("todo")) pi.setActiveTools([...active, "todo"]);
	const todo = async (args: object): Promise<Todo[]> => {
		const { result, isError } = await ctx.executeTool("todo", args);
		if (isError) throw new Error((result.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n") || "the todo tool failed");
		const { error } = (result.details ?? {}) as { error?: string };
		if (error) throw new Error(error);
		return ((result.details as { tasks?: Todo[] } | undefined)?.tasks ?? []).filter((t) => t.status !== "deleted" && t.metadata?.wizard === slug);
	};
	const want = steps
		.filter((s) => s.status !== "skipped")
		.map((s) => ({ step: s.id, subject: `${s.id} ${s.title}${s.status === "failed" ? " (failed)" : ""}`, status: TODO_STATUS[s.status as keyof typeof TODO_STATUS] }));
	let have = await todo({ action: "list" });
	const kept = have.length === want.length && have.every((t, i) => t.metadata!.step === want[i].step && (t.status !== "completed" || want[i].status === "completed"));
	if (!kept) {
		for (const t of have) await todo({ action: "delete", id: t.id });
		have = want.length ? await todo({ action: "create", tasks: want.map(({ step, subject }) => ({ subject, metadata: { wizard: slug, step } })) }) : [];
	}
	for (const [i, { subject, status }] of want.entries())
		if (have[i].subject !== subject || have[i].status !== status) await todo({ action: "update", id: have[i].id, subject, status });
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** What the user is asked before `step` runs `what`: all they need for one yes, `tell` being what they do in its pane. */
function question(step: Step, what: string, tell?: string): string {
	const lines = [what];
	if (step.risky) lines.push(`Target: ${step.target ?? step.title}`, `Changes: ${step.risk}`, `Can be undone: ${step.undo ?? "not stated"}`);
	if (tell) lines.push("", "Yes opens a pane below, which closes itself when done. In it:", tell.trim());
	return lines.join("\n");
}

const EDITABLE = ["title", "actor", "why", "verify", "risk", "risky", "target", "undo", "added"] as const;

/** A step as the user edits it: one `field: value` per line; a line without a field continues the one before. */
const toLines = (step: StepInput) => EDITABLE.map((f) => `${f}: ${f === "risky" ? (step.risky ? "yes" : "no") : (step[f] ?? "")}`).join("\n");

function fromLines(edited: string, step: StepInput): StepInput {
	const fields: Record<string, string> = {};
	let field = "";
	for (const line of edited.split("\n")) {
		const hit = /^(title|actor|why|verify|risk|risky|target|undo|added): ?(.*)$/.exec(line);
		if (hit) fields[(field = hit[1])] = hit[2];
		else if (field) fields[field] += `\n${line}`;
	}
	return { ...fields, risky: /^y/i.test(fields.risky?.trim() ?? ""), id: step.id } as unknown as StepInput;
}

/**
 * The user's answer on a proposed fix step: the plan with it (as OKed, or as they edited it), "abort", or undefined
 * when they dismissed the dialog. Only the user can answer: it is a dialog, like the plan's approval.
 */
async function askFix(ctx: ExtensionContext, planFile: string, after: string, proposed: StepInput): Promise<Plan | "abort" | undefined> {
	let step = proposed;
	for (;;) {
		const plan = readPlan(planFile)!;
		const next = applyOp(plan, { op: "fix", after, step });
		const failed = plan.steps.find((s) => s.id === after)!;
		const choice = await ctx.ui.select(`Step ${after}: ${failed.title} failed. Run this fix step?\n\nid: ${step.id}\n${toLines(step)}`, ["OK", "Edit", "Abort"]);
		if (choice === "OK") return next;
		if (choice !== "Edit") return choice === "Abort" ? "abort" : undefined;
		const edited = await ctx.ui.editor(`Edit fix step ${step.id}`, toLines(step));
		if (edited === undefined) continue;
		try {
			const candidate = fromLines(edited, step);
			return applyOp(readPlan(planFile)!, { op: "fix", after, step: candidate });
		} catch (e) {
			ctx.ui.notify((e as Error).message, "error");
		}
	}
}

const StepFields = {
	id: Type.String({ description: "Step id: 1, 2, 3; an added step 2a" }),
	title: Type.String(),
	actor: Type.Union([Type.Literal("you"), Type.Literal("agent")], { description: "you: the user acts; agent: you, the agent, act" }),
	why: Type.String({ description: "Why this step is needed" }),
	verify: Type.String({ description: "How you verify it worked" }),
	risk: Type.String({ description: "What it touches or risks" }),
	risky: Type.Optional(Type.Boolean({ description: "wizard_run changes a real system with it, or cannot undo it: the user is asked for a yes before each run of it. Not for what the user does in the open. Needs target and undo" })),
	target: Type.Optional(Type.String({ description: "risky: what it acts on (account, cluster, root, files); the user sees it with the question" })),
	undo: Type.Optional(Type.String({ description: "risky: whether it can be undone, and how; the user sees it with the question" })),
	added: Type.Optional(Type.String({ description: "Why the step was added after approval" })),
};

export default function wizard(pi: ExtensionAPI, env: Env = process.env): void {
	const exec = pi.exec.bind(pi);
	/** The state directory of the wizard this session runs. */
	let open: string | undefined;
	let registered = false;
	// Not Pi's queue: an interrupt would put the message in the input field.
	const send = idleSender(pi);

	const attach = (dir: string, session: string) => {
		open = dir;
		writeFileSync(join(dir, "owner"), `${JSON.stringify({ pid: process.pid, started: startedAt(process.pid), session })}\n`);
		if (!registered) registerTools();
		registered = true;
	};
	const release = () => {
		if (open) rmSync(join(open, "owner"), { force: true });
		open = undefined;
	};

	/** Opens a new wizard, or an interrupted one, in this session; returns what its agent is told. */
	const start = (ctx: ExtensionContext, goal: { goal: string; brief?: string } | { resume: string }): string => {
		if (!ctx.hasUI) throw new Error("A wizard asks the user, and this session has no user: the session that owns the work starts it.");
		if (open) throw new Error(`Wizard ${basename(open)} is open in this session: finish it first, or stop it if the user says so (wizard_plan op stop).`);
		const { dir, plan } = "resume" in goal ? reviveWizard(env, goal.resume) : { dir: createWizard(env, ctx.cwd, goal.goal, goal.brief), plan: undefined };
		attach(dir, ctx.sessionManager.getSessionId());
		return [`Wizard ${basename(dir)} is open in this session. State: ${dir}.`, KICKOFF, ...(plan ? [resumePrompt(dir, plan)] : [])].join(" ");
	};

	pi.on("session_start", async (_e, ctx) => {
		if (!ctx.hasUI) return;
		const session = ctx.sessionManager.getSessionId();
		for (const dir of wizardDirs(env)) {
			// this process's own: a reload
			const owner = ownerOf(dir);
			if (owner?.pid === process.pid && owner.session === session) return attach(dir, session);
		}
	});
	// a crash leaves `owner` behind, whose process is gone
	pi.on("session_shutdown", async (e) => {
		if (e.reason !== "reload") release();
	});

	pi.registerCommand("wizard", {
		description: "Start a wizard in this session: /wizard <goal>; /wizard list; /wizard resume <slug>",
		handler: async (args, ctx) => {
			const goal = args.trim();
			// a goal that starts with "resume" or "list" has more words than these
			const resume = /^resume(?:\s+(\S+))?$/.exec(goal);
			if (!goal || (resume && !resume[1])) return ctx.ui.notify("Usage: /wizard <goal> | list | resume <slug>", "error");
			try {
				if (goal === "list") return ctx.ui.notify(listWizards(env), "info");
				send(ctx, `${resume ? "Resume" : "Start"} the wizard${resume ? "" : ` for this goal: ${goal}`}. ${start(ctx, resume ? { resume: resume[1] } : { goal })}`);
			} catch (e) {
				ctx.ui.notify((e as Error).message, "error");
			}
		},
	});

	pi.registerTool({
		name: "wizard_start",
		executionMode: "sequential",
		label: "Start Wizard",
		description:
			"Start a wizard in this session for a goal that needs the user's hands (a secret, a login, a dashboard, an approval): you plan the steps, the user approves them, " +
			"and you take them one at a time. Adds wizard_plan, wizard_run and wizard_done; when the result says so, they come with the next message and you end your turn first. Give goal, or resume to go on with an interrupted one.",
		parameters: Type.Object({
			goal: Type.Optional(Type.String({ description: "What the wizard should achieve" })),
			brief: Type.Optional(Type.String({ description: "What another session would need to know to take over after a crash; never a secret" })),
			resume: Type.Optional(Type.String({ description: "The slug of an interrupted wizard" })),
		}),
		async execute(_id, { goal, brief, resume }, _signal, _onUpdate, ctx) {
			if (!goal?.trim() === !resume?.trim()) throw new Error("give goal, or resume with a slug");
			const had = registered;
			const told = `${start(ctx, resume ? { resume: resume.trim() } : { goal: goal!, brief })}${await sync(ctx)}`;
			if (had) return text(told);
			// a provider may fix the model's tools when a turn starts (David's bridge does), so the ones added just now need a turn of their own
			send(ctx, `Wizard ${basename(current())} is open: go on with it.`);
			return text(`${told}\n\nIts tools reach you with the next message, which is sent by itself: end your turn now, in one short line, and ask the user nothing.`);
		},
	});

	const current = (): string => {
		if (!open) throw new Error("no wizard is open in this session: wizard_start opens one");
		return open;
	};
	const planOf = (dir: string) => join(dir, "plan.json");
	const markerOf = (dir: string, id: string) => join(dir, "steps", `${id}.done`);
	const fail = (dir: string, id: string) => writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "status", id, status: "failed" }));

	/** Runs `wait`, which waits for the user, with herdr showing this session as blocked: it cannot see Pi's dialogs. */
	const waiting = async <T>(wait: () => Promise<T>): Promise<T> => {
		pi.events.emit("herdr:blocked", { active: true, label: "Waiting for you" });
		try {
			return await wait();
		} finally {
			pi.events.emit("herdr:blocked", { active: false });
		}
	};
	const confirm = (ctx: ExtensionToolContext, title: string, message: string) => waiting(() => ctx.ui.confirm(title, message));

	/** Shows the plan as todos; returns a note for the agent when that did not work, as the wizard goes on without. */
	const sync = async (ctx: ExtensionToolContext): Promise<string> => {
		const plan = open && readPlan(planOf(open));
		if (!plan || !plan.approved) return "";
		try {
			await showTodos(pi, ctx, basename(open!), plan.steps);
			return "";
		} catch (e) {
			return `\n(The steps are not shown as todos: ${(e as Error).message}. Show the user the plan in the chat instead.)`;
		}
	};

	/** Marks a step failed whose helper ended non-zero, or was killed, with no wizard_run waiting for it (a timeout, say). */
	const settle = async (dir: string, ctx: ExtensionToolContext) => {
		const step = readPlan(planOf(dir))?.steps.find((s) => s.status === "running");
		if (!step || runningStep(dir) === step.id) return;
		const marker = markerOf(dir, step.id);
		// step.sh removes `running` when it ends, after the marker: without a marker, one left behind means it was killed
		if (existsSync(marker) ? readFileSync(marker, "utf8").trim() === "0" : !existsSync(join(dir, "running")) || runningStep(dir)) return;
		fail(dir, step.id);
		await sync(ctx);
	};

	/** Runs the helper in a pane below the session, in place of its shell so that the pane closes with it. */
	const openPane = async (cwd: string, args: string[]): Promise<() => Promise<boolean>> => {
		const { pane } = await herdr(exec, "pane", "split", env.HERDR_PANE_ID!, "--direction", "down", "--ratio", "0.6", "--cwd", cwd, "--focus");
		const id: string = pane.pane_id;
		try {
			await herdr(exec, "pane", "run", id, `exec bash ${args.map(quote).join(" ")}`);
		} catch (e) {
			await exec("herdr", ["pane", "close", id], { timeout: 10000 });
			throw e;
		}
		return async () => (await exec("herdr", ["pane", "get", id], { timeout: 10000 })).code !== 0;
	};

	/** Runs the helper in the background, on its own so that it outlives this session. */
	const runDetached = (cwd: string, args: string[]): (() => Promise<boolean>) => {
		let gone = false;
		const child = spawn("bash", args, { cwd, detached: true, stdio: "ignore" });
		child.on("error", () => (gone = true));
		child.on("exit", () => (gone = true));
		child.unref();
		return async () => gone;
	};

	const registerTools = () => {
		pi.registerTool({
			name: "wizard_plan",
			executionMode: "sequential",
			label: "Wizard Plan",
			description:
				"The open wizard's plan, shown as the session's todos once approved. This is the only way to change it, never the todo tool; invalid writes are rejected. " +
				"set: draft the whole plan (steps) before anything runs. approve: ask the user to approve it; no step can start before. " +
				"status: set a step's status (pending, running, done, failed, skipped); skipped asks the user. " +
				"add: insert a step after another once approved, with an added reason. " +
				"fix: after a step failed, propose the step that fixes it (after: the failed id); the user OKs, edits or aborts it. " +
				"While a step is failed nothing else runs; once its fix step is done, set it running again. " +
				"stop: only when the user says so, leave the wizard unfinished; it can be resumed.",
			parameters: Type.Object({
				op: Type.Union([Type.Literal("set"), Type.Literal("approve"), Type.Literal("status"), Type.Literal("add"), Type.Literal("fix"), Type.Literal("stop")]),
				steps: Type.Optional(Type.Array(Type.Object(StepFields), { description: "set: all steps, in order" })),
				id: Type.Optional(Type.String({ description: "status: the step id" })),
				status: Type.Optional(Type.String({ description: "status: the new status" })),
				after: Type.Optional(Type.String({ description: "add: the step id it follows; fix: the failed step" })),
				step: Type.Optional(Type.Object(StepFields, { description: "add, fix: the new step" })),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const dir = current();
				const planFile = planOf(dir);
				await settle(dir, ctx);
				const stop = async (why: string) => {
					await showTodos(pi, ctx, basename(dir), []).catch(() => {});
					release();
					return text(`${why} Wizard ${basename(dir)} is not finished. Run nothing and propose nothing further unless they ask. State: ${dir}. wizard_start with resume "${basename(dir)}" goes on with it.`);
				};
				if (params.op === "stop") return stop("Stopped.");
				const op = params as unknown as PlanOp;
				if (op.op === "status" && runningStep(dir) === op.id) throw new Error(`step ${op.id} is still running: wait for its end in ${join(dir, "stage.log")}`);
				if (op.op === "fix") {
					const answer = await waiting(() => askFix(ctx, planFile, op.after, op.step));
					if (answer === "abort") return stop(`The user stopped the wizard at step ${op.after}.`);
					if (!answer) return text("No answer: the fix step is not added and nothing runs. Ask the user how to go on.");
					writePlan(planFile, answer);
					return text(renderPlan(answer) + (await sync(ctx)));
				}
				if (op.op === "status" && op.status === "done") {
					// after a resume a step needs a passed verify, which for one only the user can judge is their word
					const plan = readPlan(planFile);
					const step = plan?.steps.find((s) => s.id === op.id);
					if (step?.actor === "you" && step.status === "running" && step.check && !step.passed) {
						if (!(await confirm(ctx, `Is step ${step.id} done? ${step.title}`, `Verified by: ${step.verify}`))) return text(`Step ${step.id} is not done: the user said no. Ask them what is missing.`);
						writePlan(planFile, applyOp(plan!, { op: "passed", id: step.id }));
					}
				}
				const next = applyOp(readPlan(planFile) ?? newPlan(""), op);
				if (op.op === "status" && op.status === "skipped" && !(await confirm(ctx, `Skip wizard step ${op.id}?`, renderPlan(next))))
					return text(`Step ${op.id} is not skipped: the user said no.`);
				if (op.op === "status" && op.status === "running") {
					const busy = runningStep(dir);
					if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${join(dir, "stage.log")}`);
					clearRun(dir, op.id);
				}
				if (op.op === "approve" && !(await confirm(ctx, "Approve the wizard plan?", renderPlan({ ...next, approved: undefined }))))
					return text("The plan is not approved. Ask the user what to change, then redraft it with op set.");
				writePlan(planFile, next);
				return text(renderPlan(next) + (await sync(ctx)));
			},
		});

		pi.registerTool({
			name: "wizard_run",
			executionMode: "sequential",
			label: "Wizard Run",
			description:
				"Run one thing for the open wizard's running step and wait for it. Give exactly one of command, interactive or secret. " +
				"command: a shell command of yours (the step's own, or its verify), run in the background with no input; the full output goes to the stage log and you get the exit code and the log tail. " +
				"interactive: a command the user types into (gh auth login, sudo, ykman). secret with to: the user pastes a value, which is fed to the sink `to` on stdin, without a newline: a command " +
				"(`gh secret set NAME`, `pass insert -m path`) whose output is discarded, or env:<file> to set <secret>=… in a 0600 env file. " +
				"Both need tell, what the user must do there: they see it and say yes in this session, then one pane opens below it and closes itself at the end. " +
				"What is typed or shown there is in no log: you get only the exit code, or 'received <name>, <n> chars, sink exit <code>'; verify without printing the value, and never read that pane. " +
				"On a risky step this asks the user first, showing what runs, the target, what changes and whether it can be undone, so never ask for that yes in the chat too. Only a command with verify: true, one that changes nothing, runs unasked. " +
				"What the user can do or answer in the open is asked in this session instead, not here. " +
				"Anything that opens the password manager or asks for its master password is refused. " +
				"A non-zero exit (a timeout is none) marks the step failed and stops the run: see wizard_plan op fix.",
			parameters: Type.Object({
				id: Type.String({ description: "The step id; the step must be running" }),
				command: Type.Optional(Type.String({ description: "The shell command to run" })),
				verify: Type.Optional(Type.Boolean({ description: "command: it only reads and changes nothing, as the step's verify does; never set it on anything else" })),
				interactive: Type.Optional(Type.String({ description: "The shell command the user types into" })),
				secret: Type.Optional(Type.String({ description: "The secret's name (the variable name for an env file), never its value" })),
				to: Type.Optional(Type.String({ description: "secret: the sink, a command reading stdin or env:<file>" })),
				tell: Type.Optional(Type.String({ description: "interactive, secret: what the user must do once the pane is open (the question says that it opens and closes), in plain numbered lines: where to find the value, what they will be asked" })),
				timeout: Type.Optional(Type.Number({ description: "command: seconds to wait for it (default 300)" })),
			}),
			async execute(_id, params, signal, _onUpdate, ctx) {
				const dir = current();
				const { id, command, verify, interactive, secret, to, tell } = params;
				if ([command, interactive, secret].filter(Boolean).length !== 1 || !secret !== !to) throw new Error("give exactly one of command, interactive or secret (secret with its sink in to)");
				if (!command && !tell?.trim()) throw new Error("tell is required: what the user must do in the pane");
				const saved = existsSync(join(dir, "cwd")) ? readFileSync(join(dir, "cwd"), "utf8").trim() : "";
				const cwd = saved && existsSync(saved) ? saved : ctx.cwd;
				for (const [where, value] of Object.entries({ command, interactive, secret, to, tell })) {
					if (!value) continue;
					refuseMasterPassword(value, where);
					if (where === "command" || where === "interactive" || where === "to") for (const { file, code } of scriptsIn(value, cwd)) refuseMasterPassword(code, file);
				}
				if (!command && !env.HERDR_PANE_ID) throw new Error("This needs herdr, to open a pane: give the user the command to run in a terminal of their own, with its target, what it changes and whether it can be undone, and ask here when it is done.");
				await settle(dir, ctx);
				const plan = readPlan(planOf(dir));
				const failed = plan && unansweredFailure(plan);
				const found = plan?.steps.find((s) => s.id === id);
				// the one thing a failure does not stop: the re-verify a resume asks for first
				if (failed && found?.check !== "reverify") throw new Error(`step ${failed.id} failed: nothing runs until the user has answered on a fix step (wizard_plan op fix)`);
				if (found?.status !== "running") throw new Error(`step ${id} is not running: set it running with wizard_plan first`);
				if (found.check && secret) throw new Error(`step ${id} must pass its verify first: run it with command or interactive`);
				const logFile = join(dir, "stage.log");
				const busy = runningStep(dir);
				if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${logFile} before running anything else`);
				// a pane always asks, as it takes the focus
				if (!command || (found.risky && !verify)) {
					const what = secret ? `Stores: ${secret}, which you paste, in: ${to}` : `Command: ${command ?? interactive}`;
					writeFileSync(join(dir, "asked"), `${id}\n`);
					if (!(await confirm(ctx, `Run step ${id}? ${found.title}`, question(found, what, command ? undefined : tell))))
						return text(`The user said no: ${command ? "" : "no pane was opened and "}nothing ran. Ask them how to go on.`);
				}

				const marker = markerOf(dir, id);
				rmSync(marker, { force: true });
				const from = existsSync(logFile) ? statSync(logFile).size : 0;
				const args = [STEP, dir, id, ...(command ? [command] : interactive ? ["--interactive", interactive] : ["--secret", secret!, "--to", to!])];
				mkdirSync(dirname(marker), { recursive: true });
				if (!verify || !command) writeFileSync(ranFile(dir, id), "");
				const gone = command ? runDetached(cwd, args) : await openPane(cwd, args);
				// the user takes as long as they take: only a command times out
				const limit = command ? (params.timeout ?? 300) : Infinity;
				const deadline = Date.now() + limit * 1000;
				// step.sh writes the marker just before it stops counting as running: returning in between would get the agent's
				// next call refused with "still running", so past the marker the deadline no longer counts
				let ended = false;
				let lost = false;
				const helper = async () => {
					for (let n = 1; ; n++) {
						// asked before the marker is looked for, so a helper that ends in between is not taken for lost;
						// while the helper lives, a herdr that does not answer is no closed pane
						lost = n % 10 === 0 && (await gone()) && runningStep(dir) !== id;
						const marked = existsSync(marker);
						ended = marked && runningStep(dir) !== id;
						if (ended || lost || signal?.aborted || (!marked && Date.now() >= deadline)) break;
						await new Promise((r) => setTimeout(r, 100));
					}
				};
				await (command ? helper() : waiting(helper));
				// sliced as bytes: `from` is a file size
				const out = existsSync(logFile) ? readFileSync(logFile).subarray(from).toString("utf8") : "";
				const tail = out.split("\n").slice(-TAIL_LINES).join("\n");
				if (!ended && !lost) {
					const why = signal?.aborted ? "stopped waiting" : `timed out after ${limit}s`;
					const where = command ? "in the background (end it with kill -- -<the pid in `running`>)" : "in its pane";
					return text(`${why}: the step has not finished and still runs ${where}; its result will be in ${logFile} and steps/${id}.done\n${tail}`);
				}
				const report = secret && out.match(/^(received .*|secret .* not stored: .*|interrupted)$/m)?.[0];
				const code = ended ? readFileSync(marker, "utf8").trim() : "";
				const result = report || `${ended ? `exit ${code}` : `the ${command ? "command" : "pane"} was closed before the step ended: it may have stopped halfway`}\n${tail}`;
				if (code === "0") {
					if (found.check) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id }));
					return text(result);
				}
				if (report?.includes(" not stored: ")) {
					rmSync(marker);
					return text(`${report}. Nothing changed and the step still runs: tell the user why, then call this again.`);
				}
				fail(dir, id);
				return text(`${result}\nstep ${id} failed. Stop: show the user the log tail and your diagnosis, then propose a fix step with wizard_plan (op fix).${await sync(ctx)}`);
			},
		});

		pi.registerTool({
			name: "wizard_done",
			executionMode: "sequential",
			label: "Wizard Done",
			description: "Call once, after the last step's verify passed and every step is done or skipped: records the outcome and closes the wizard.",
			parameters: Type.Object({ outcome: Type.String({ description: "One line: what was achieved" }) }),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const dir = current();
				await settle(dir, ctx);
				const plan = readPlan(planOf(dir));
				if (!plan?.approved) throw new Error("the plan is not approved: nothing is done yet. If the user wants no wizard, use wizard_plan op stop");
				const left = plan.steps.find((s) => s.status !== "done" && s.status !== "skipped");
				if (left) throw new Error(`step ${left.id} is not done or skipped: finish and verify it first`);
				writeFileSync(join(dir, "finished"), `${params.outcome}\n`);
				release();
				return text(`Wizard ${basename(dir)} is done: ${params.outcome}. State: ${dir}`);
			},
		});
	};
}
