/**
 * Wizard mode: steps only the user can take, run by the session that owns the work, one at a time.
 *
 * `wizard_start` (or `/wizard <goal>`) opens a wizard in this session: it makes the state directory (see plan.ts) and
 * registers the tools that work on it, `wizard_plan`, `wizard_run` and `wizard_done`, for the turn after this one. A session has one wizard at a
 * time. The user approves the plan on a card; until then {@link applyOp} lets no step start. From then on the steps
 * show as Pi's own todos ({@link showTodos}); plan.json stays the truth, the todos follow it.
 *
 * Every question of the wizard itself is the normal `ask_user_question` card (ask.ts). What the user can do or answer in
 * the open, the agent asks in the chat. Only what must stay out of the context or needs their hands in a terminal gets a
 * pane, for that one thing: a value they paste (`secret`) or a small script they type into or touch a key for
 * (`interactive`). The user says yes in the session first, so they are there when the pane opens. It takes the focus, so that nothing
 * meant for it is typed into the chat, only when the session's own pane has it at that moment: a user's focus is never moved. The pane says what to do there and runs step.sh in place of its shell, so it closes when the step ends; the agent gets the result, never the input. The agent's own commands
 * run in the background, logged to `stage.log`.
 *
 * On a step marked risky every run asks the user first, in one short question ({@link askRun}): what runs, the target, what
 * changes and whether it can be undone, with the command and the script files it names one choice away; a file that changes meanwhile stops it. No yes is kept for later; only a command the
 * agent marks `verify`, as it changes nothing, runs unasked. A non-zero exit marks the step failed, which stops the run
 * (see plan.ts) until the user answers on a fix step; skipping a step asks the user too.
 *
 * The wizard may carry the id of the mail question that asks for it (`question`, on every card). A withdrawal of it, read
 * from mail.sh's list of them, so wherever and whenever its mail was read, holds the wizard (see plan.ts): the open card
 * closes, a running step finishes, and nothing further runs until the user approves a new plan, but for the verify of a
 * running step with `applies`, so that the apply can still be recorded; not of one that asked the user before a run and
 * never started ({@link unrunStep}).
 *
 * A step may name the issues it applies (`applies`). Set done, which takes a passed verify, its applied records are
 * written for the repo of the wizard's directory (applied.ts), unless this machine has no decisions file for it.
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
import { ASK_USER_ANSWER_EVENT } from "../../vendor/rpiv-ask-user-question/events.ts";
import { ledgerDir, mailRoot } from "../nilsson-inbox.ts";
import { idleSender } from "../send-when-idle.ts";
import { record } from "./applied.ts";
import { ask, askFix, askRun, isYes, STOP, visible, words, type Answer, type Ask } from "./ask.ts";
import { applied, applyOp, checkLength, LIMITS, newPlan, readPlan, refusal, refuseMasterPassword, renderPlan, runningStep, slugify, STAGES, startedAt, stateDir, stillVerify, unansweredFailure, writePlan, type Plan, type PlanOp, type Step, type StepInput } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const STEP = fileURLToPath(new URL("./step.sh", import.meta.url));
const SKILL = fileURLToPath(new URL("../../skills/engineering/wizard/SKILL.md", import.meta.url));
const TAIL_LINES = 40;
/** A pane runs one small script: past this it does more than one thing. */
const SCRIPT_LINES = 20;
const SCRIPT_CHARS = 1500;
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

/** Clears what an earlier run of step `id` left, so that it is not taken for the next one's end. */
function clearRun(dir: string, id: string): void {
	rmSync(join(dir, "steps", `${id}.done`), { force: true });
	rmSync(join(dir, "running"), { force: true });
	rmSync(join(dir, "asked"), { force: true });
}

/** Notes that something of step `id` was launched, whatever came of it: unlike its exit code, no later run takes this away, only a redraft of the plan. */
const ranFile = (dir: string, id: string) => join(dir, "steps", `${id}.ran`);

/** The step that asked the user before a run, when nothing of it but a verify has ever run. */
function unrunStep(dir: string): string | undefined {
	if (!existsSync(join(dir, "asked"))) return undefined;
	const id = readFileSync(join(dir, "asked"), "utf8").trim();
	return existsSync(ranFile(dir, id)) ? undefined : id;
}

/** {@link refusal} for the wizard of `dir`. */
const refused = (dir: string, plan: Plan) => refusal(plan, unrunStep(dir));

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

/** Who took question `id` back and why, from the list mail.sh keeps of every withdrawal. */
function withdrawalOf(env: Env, id: string): { by: string; reason: string } | undefined {
	let list: string;
	try {
		list = readFileSync(join(dirname(mailRoot(env)), "mail-ids", "withdrawn"), "utf8");
	} catch {
		return undefined;
	}
	const [, by, reason] = list.split("\n").findLast((line) => line.startsWith(`${id}\t`))?.split("\t") ?? [];
	return reason === undefined ? undefined : { by: by || "its sender", reason };
}

/** The plan of `dir`, held first if its question was withdrawn meanwhile (`news`). */
function heedIn(env: Env, dir: string): { plan?: Plan; news?: boolean } {
	const file = join(dir, "plan.json");
	const plan = readPlan(file);
	const taken = plan?.question ? withdrawalOf(env, plan.question) : undefined;
	if (!taken) return { plan };
	const held = applyOp(plan!, { op: "withdraw", ...taken });
	writePlan(file, held);
	return { plan: held, news: true };
}

/** The directory the wizard's steps run in: where it was started, while that still exists. */
function workDir(dir: string, otherwise: string): string {
	const saved = existsSync(join(dir, "cwd")) ? readFileSync(join(dir, "cwd"), "utf8").trim() : "";
	return saved && existsSync(saved) ? saved : otherwise;
}

function resumePrompt(dir: string, plan: Plan): string {
	const lines = [`It was interrupted: ${join(dir, "brief.md")} is its brief, ${join(dir, "plan.json")} its plan and ${join(dir, "stage.log")} holds what ran. Read them.`];
	if (plan.withdrawn) return lines[0];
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

	plan = heedIn(env, dir).plan!;
	if (plan.approved && !plan.withdrawn) {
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

/** Whether this process runs an unfinished wizard. */
export const wizardOpenHere = (env: Env = process.env): boolean => wizardDirs(env).some((dir) => ownerOf(dir)?.pid === process.pid);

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
async function showTodos(pi: ExtensionAPI, ctx: ExtensionToolContext, slug: string, steps: Step[], withdrawn?: Plan["withdrawn"]): Promise<void> {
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
		.map((s) => ({ step: s.id, subject: `${s.id} ${s.title}${s.status === "failed" ? " (failed)" : ""}`, status: TODO_STATUS[s.status as keyof typeof TODO_STATUS] as Todo["status"] }));
	// no step has an empty id
	if (withdrawn) want.unshift({ step: "", subject: `Withdrawn by ${withdrawn.by}: ${withdrawn.reason}`, status: "pending" });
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

const max = (field: keyof typeof LIMITS) => `at most ${LIMITS[field]} characters`;

const StepFields = {
	id: Type.String({ description: "Step id: 1, 2, 3; an added step 2a; at most 20 letters, digits, dots, dashes or underscores" }),
	title: Type.String({ description: `The action and its object, ${max("title")}. Each field is one short line, as the user reads it on a card; a longer one is refused` }),
	actor: Type.Union([Type.Literal("you"), Type.Literal("agent")], { description: "you: the user acts; agent: you, the agent, act" }),
	why: Type.String({ description: `Why this step is needed, ${max("why")}` }),
	verify: Type.String({ description: `How you verify it worked, ${max("verify")}` }),
	risk: Type.String({ description: `What it changes or risks, in one sentence, ${max("risk")}` }),
	risky: Type.Optional(Type.Boolean({ description: "wizard_run changes a real system with it, or cannot undo it: the user is asked for a yes before each run of it. Not for what the user does in the open. Needs target and undo" })),
	target: Type.Optional(Type.String({ description: `risky: what it acts on (account, cluster, root, files), ${max("target")}` })),
	undo: Type.Optional(Type.String({ description: `risky: whether it can be undone, and how, ${max("undo")}` })),
	added: Type.Optional(Type.String({ description: `Why the step was added after approval, ${max("added")}` })),
	applies: Type.Optional(
		Type.Array(Type.Object({ issue: Type.Integer({ description: "Issue number in this repository" }), stage: Type.Union(STAGES.map((s) => Type.Literal(s))) }), {
			description: "The issues this step applies to a live system (an apply, deploy or migration; not a merge). Recorded when its verify passes: the board then clears the waits on them",
		}),
	),
};

export default function wizard(pi: ExtensionAPI, env: Env = process.env): void {
	const exec = pi.exec.bind(pi);
	/** The state directory of the wizard this session runs. */
	let open: string | undefined;
	let registered = false;
	/** To tell the user in the tab, outside any tool call. */
	let ui: ExtensionContext["ui"] | undefined;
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

	const heed = (dir: string): Plan | undefined => {
		const { plan, news } = heedIn(env, dir);
		if (news) ui?.notify(`Wizard ${basename(dir)} is withdrawn by ${plan!.withdrawn!.by}: ${plan!.withdrawn!.reason}`, "warning");
		return plan;
	};

	// The inbox announces each unread withdrawal here until the session has its mail; `note` goes to the session with it.
	pi.events.on(ASK_USER_ANSWER_EVENT, (data) => {
		const event = data as { id?: string; withdrawn?: { by: string; reason: string }; requestId?: string; note?: string };
		let plan = open && event.withdrawn ? heed(open) : undefined;
		if (!open || !plan) return;
		const all = event.id === "all";
		const mail = all ? basename(event.requestId!).replace(/\.(msg|seen)$/, "") : "";
		if (all && !plan.heard?.includes(mail)) {
			const { by, reason } = event.withdrawn!;
			if (!plan.withdrawn) ui?.notify(`Wizard ${basename(open)} is withdrawn by ${by}: ${reason}`, "warning");
			plan = applyOp(plan, { op: "withdraw", by, reason, mail });
			writePlan(join(open, "plan.json"), plan);
		}
		if (!plan.withdrawn || (!all && plan.withdrawn.question !== event.id)) return;
		event.note = `Wizard ${basename(open)}${all ? "" : ` carries ${event.id} and`} is withdrawn: the user did not answer it, so this is neither a yes nor a no. No step of it runs until they approve a new plan (wizard_plan op set, then approve).${stillVerify(plan, unrunStep(open))}`;
	});

	/** Opens a new wizard, or an interrupted one, in this session; returns what its agent is told. */
	const start = (ctx: ExtensionContext, goal: { goal: string; brief?: string; question?: string } | { resume: string; question?: string }): string => {
		if (!ctx.hasUI) throw new Error("A wizard asks the user, and this session has no user: the session that owns the work starts it.");
		if (open) throw new Error(`Wizard ${basename(open)} is open in this session: finish it first, or stop it if the user says so (wizard_plan op stop).`);
		// refused before anything is made
		if (goal.question) applyOp(newPlan(""), { op: "question", question: goal.question });
		const { dir, plan } = "resume" in goal ? reviveWizard(env, goal.resume) : { dir: createWizard(env, ctx.cwd, goal.goal, goal.brief), plan: undefined };
		attach(dir, ctx.sessionManager.getSessionId());
		ui = ctx.ui;
		if (goal.question) writePlan(join(dir, "plan.json"), applyOp(readPlan(join(dir, "plan.json"))!, { op: "question", question: goal.question }));
		const now = heed(dir);
		return [`Wizard ${basename(dir)} is open in this session. State: ${dir}.`, KICKOFF, ...(plan ? [resumePrompt(dir, plan)] : []), ...(now?.withdrawn ? [refused(dir, now)] : [])].join(" ");
	};

	pi.on("session_start", async (_e, ctx) => {
		if (!ctx.hasUI) return;
		ui = ctx.ui;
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
			goal: Type.Optional(Type.String({ description: `What the wizard should achieve, ${max("goal")}` })),
			brief: Type.Optional(Type.String({ description: "What another session would need to know to take over after a crash; never a secret" })),
			resume: Type.Optional(Type.String({ description: "The slug of an interrupted wizard" })),
			question: Type.Optional(Type.String({ description: "The id (q17) mail.sh printed for the mail that asks for this wizard, if already sent; see wizard_plan op question" })),
		}),
		async execute(_id, { goal, brief, resume, question }, _signal, _onUpdate, ctx) {
			if (!goal?.trim() === !resume?.trim()) throw new Error("give goal, or resume with a slug");
			if (goal) checkLength(goal.trim(), "goal", "goal");
			const had = registered;
			const told = `${start(ctx, resume ? { resume: resume.trim(), question } : { goal: goal!, brief, question })}${await sync(ctx)}`;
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

	/** Runs `wait`, which waits for the user, with herdr showing this session as blocked: it cannot see that a pane needs them. */
	const waiting = async <T>(wait: () => Promise<T>): Promise<T> => {
		pi.events.emit("herdr:blocked", { active: true, label: "Waiting for you" });
		try {
			return await wait();
		} finally {
			pi.events.emit("herdr:blocked", { active: false });
		}
	};
	/**
	 * The card of one tool call; it tells herdr itself that this session is blocked. An answer that arrives with the
	 * withdrawal of the question the card carries counts for nothing.
	 */
	const asking = (ctx: ExtensionToolContext, call: string, signal?: AbortSignal): Ask => async (question, options) => {
		const dir = current();
		const before = readPlan(planOf(dir));
		const id = before?.question;
		// held while the card was open: by its id, or by a `withdraw all`
		const taken = async () => {
			const held = heed(dir);
			if (!held?.withdrawn || !((id && held.withdrawn.question === id) || (held.heard?.length ?? 0) > (before?.heard?.length ?? 0))) return undefined;
			await sync(ctx);
			return held;
		};
		const answer = await ask(pi, ctx, call, question, options, signal, id).catch(async (e) => {
			await taken();
			throw e;
		});
		const held = await taken();
		if (held) throw new Error(`The user's answer counts for nothing. ${refused(dir, held)}`);
		return answer;
	};
	const askYesNo = (ask: Ask, question: string, yes: string, no: string): Promise<Answer> => ask(question, [{ label: "Yes", description: yes }, { label: "No", description: no }]);

	/** Shows the plan as todos; returns a note for the agent when that did not work, as the wizard goes on without. */
	const sync = async (ctx: ExtensionToolContext): Promise<string> => {
		const plan = open && readPlan(planOf(open));
		if (!plan || !(plan.approved || plan.withdrawn)) return "";
		try {
			await showTodos(pi, ctx, basename(open!), plan.steps, plan.withdrawn);
			return "";
		} catch (e) {
			return `\n(The steps are not shown as todos: ${(e as Error).message}. Show the user the plan in the chat instead.)`;
		}
	};

	/** Records what the done step `step` applied; returns what the agent is told, a failure too. */
	const recordApplies = async (dir: string, step: Step, ctx: ExtensionToolContext): Promise<string> => {
		const what = applied(step.applies!);
		try {
			const r = await exec("forge", ["repo", "view", "--json", "url", "-q", ".url"], { cwd: workDir(dir, ctx.cwd), timeout: 30000 });
			if (r.code !== 0 || !r.stdout.trim()) throw new Error(`forge repo view failed: ${(r.stderr || r.stdout).trim()}`);
			// `owner/name` on GitHub, `host/owner/name` elsewhere, as the board and the work order name a repository
			const repo = r.stdout.trim().replace(/^https?:\/\/(github\.com\/)?/, "");
			return `\nRecorded as applied: ${what} (${record(ledgerDir(env), repo, step.applies!, basename(dir))})`;
		} catch (e) {
			// a withdrawn wizard runs no done step again
			const again = heed(dir)?.withdrawn ? "Have" : `Set step ${step.id} running, verify and set it done again, or have`;
			return (
				`\nNOT RECORDED as applied: ${what}: ${(e as Error).message}. The waits on them stay: tell the user. ` +
				`${again} herr-nilsson record each with the board command applied add --issue <n> --stage <stage>.`
			);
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
	const openPane = async (dir: string, cwd: string, args: string[]): Promise<() => Promise<boolean>> => {
		// herdr types the command into the pane's shell, so a script of several lines goes through a file
		const launcher = join(dir, "pane.sh");
		writeFileSync(launcher, `exec bash ${args.map(quote).join(" ")}\n`, { mode: 0o600 });
		// a user who is elsewhere stays there; a herdr that does not say counts as elsewhere
		const own = await herdr(exec, "pane", "get", env.HERDR_PANE_ID!).catch(() => undefined);
		const { pane } = await herdr(exec, "pane", "split", env.HERDR_PANE_ID!, "--direction", "down", "--ratio", "0.6", "--cwd", cwd, own?.pane?.focused ? "--focus" : "--no-focus");
		const id: string = pane.pane_id;
		try {
			await herdr(exec, "pane", "run", id, `exec bash ${quote(launcher)}`);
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
				"add: insert a step after another once approved, with an added reason; one with applies asks the user. " +
				"fix: after a step failed, propose the step that fixes it (after: the failed id); this asks the user, so do not ask first: they say yes, stop the wizard, or tell you what to change. " +
				"While a step is failed nothing else runs; once its fix step is done, set it running again. " +
				"stop: only when the user says so, leave the wizard unfinished; it can be resumed. " +
				"question: give the wizard the id (q17) mail.sh printed for the mail that asks for it; its cards carry it, and once it is withdrawn nothing runs until the user approves a plan drafted anew (set, then approve), but for the verify of a running step with applies that did not stop at its question before a run.",
			parameters: Type.Object({
				op: Type.Union([Type.Literal("set"), Type.Literal("approve"), Type.Literal("status"), Type.Literal("add"), Type.Literal("fix"), Type.Literal("stop"), Type.Literal("question")]),
				question: Type.Optional(Type.String({ description: "question: the id, like q17" })),
				steps: Type.Optional(Type.Array(Type.Object(StepFields), { description: "set: all steps, in order" })),
				id: Type.Optional(Type.String({ description: "status: the step id" })),
				status: Type.Optional(Type.String({ description: "status: the new status" })),
				after: Type.Optional(Type.String({ description: "add: the step id it follows; fix: the failed step" })),
				step: Type.Optional(Type.Object(StepFields, { description: "add, fix: the new step" })),
			}),
			async execute(call, params, signal, _onUpdate, ctx) {
				const dir = current();
				const ask = asking(ctx, call, signal);
				const planFile = planOf(dir);
				await settle(dir, ctx);
				const held = heed(dir)?.withdrawn;
				const stop = async (why: string) => {
					await showTodos(pi, ctx, basename(dir), []).catch(() => {});
					release();
					return text(`${why} Wizard ${basename(dir)} is not finished. Run nothing and propose nothing further unless they ask. State: ${dir}. wizard_start with resume "${basename(dir)}" goes on with it.`);
				};
				if (params.op === "stop") return stop("Stopped.");
				const op = params as unknown as PlanOp;
				if (op.op === "set" && runningStep(dir)) throw new Error(`step ${runningStep(dir)} is still running: wait for its end in ${join(dir, "stage.log")}`);
				if (op.op === "question") {
					writePlan(planFile, applyOp(readPlan(planFile)!, op));
					const plan = heed(dir)!;
					return text(`${renderPlan(plan)}${plan.withdrawn ? refused(dir, plan) : ""}${await sync(ctx)}`);
				}
				if (op.op === "status" && runningStep(dir) === op.id) throw new Error(`step ${op.id} is still running: wait for its end in ${join(dir, "stage.log")}`);
				if (op.op === "fix") {
					const next = applyOp(readPlan(planFile) ?? newPlan(""), op, undefined, unrunStep(dir));
					const step = (id: string) => next.steps.find((s) => s.id === id)!;
					const answer = await askFix(ask, step(op.after), step(op.step.id.trim()));
					if (answer.choice === STOP) return stop(`The user stopped the wizard at step ${op.after}${answer.said ? `, saying: "${answer.said}"` : ""}.`);
					if (!isYes(answer)) return text(`The fix step is not added and nothing runs. ${words(answer)}`);
					writePlan(planFile, next);
					return text(`The user accepted fix step ${op.step.id.trim()}: run it now, without asking again.\n${renderPlan(next)}${await sync(ctx)}`);
				}
				if (op.op === "status" && op.status === "done") {
					// after a resume a step needs a passed verify, which for one only the user can judge is their word
					const plan = readPlan(planFile);
					const step = plan?.steps.find((s) => s.id === op.id);
					// a step that applies is verified by command: its record is never only somebody's word
					if (step?.actor === "you" && step.status === "running" && step.check && !step.passed && !step.applies && !held) {
						const answer = await askYesNo(ask, `Is step ${step.id} done: ${step.title}?\n\nVerified by: ${step.verify}`, "It is done; the wizard goes on.", "Something is missing.");
						if (!isYes(answer)) return text(`Step ${step.id} is not done. ${words(answer, "The user said no: ask them what is missing.")}`);
						writePlan(planFile, applyOp(plan!, { op: "passed", id: step.id }));
					}
				}
				const next = applyOp(readPlan(planFile) ?? newPlan(""), op, undefined, unrunStep(dir));
				if (op.op === "status" && op.status === "skipped") {
					const step = next.steps.find((s) => s.id === op.id)!;
					const answer = await askYesNo(ask, `Skip step ${step.id}: ${step.title}?\n\nWhy it is in the plan: ${step.why}`, "It is left out; the wizard goes on.", "It stays in the plan.");
					if (!isYes(answer)) return text(`Step ${op.id} is not skipped. ${words(answer, "The user said no.")}`);
				}
				// the plan the user approved did not say this: they are asked now
				if (op.op === "add") {
					const step = next.steps.find((s) => s.id === op.step.id.trim())!;
					if (step.applies) {
						const answer = await askYesNo(ask, `Add step ${step.id}: ${step.title}?\n\nApplies: ${applied(step.applies)}`, "It goes in; its verify records that.", "The plan stays as it is.");
						if (!isYes(answer)) return text(`Step ${step.id} is not added. ${words(answer, "The user said no.")}`);
					}
				}
				if (op.op === "status" && op.status === "running") {
					const busy = runningStep(dir);
					if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${join(dir, "stage.log")}`);
					clearRun(dir, op.id);
				}
				if (op.op === "approve") {
					const answer = await askYesNo(ask, `Approve this wizard plan?\n\n${held ? `Withdrawn before by ${held.by}: ${held.reason}\n\n` : ""}${renderPlan({ ...next, approved: undefined }).trim()}`, "The first step starts. A step that asks you first still does.", "Nothing runs. Or type what to change.");
					if (!isYes(answer)) return text(`The plan is not approved. ${words(answer, "Ask the user what to change.")}${answer.choice || answer.said ? " Redraft it with op set." : ""}`);
				}
				const done = op.op === "status" && op.status === "done" ? next.steps.find((s) => s.id === op.id && s.applies) : undefined;
				const note = done ? await recordApplies(dir, done, ctx) : "";
				// recording takes a while (forge): a hold saved meanwhile must not be overwritten
				const saved = done ? applyOp(heed(dir)!, op) : next;
				writePlan(planFile, saved);
				// a redraft's steps are all pending: what ran under one of their ids, then or in an earlier draft, was not them
				if (op.op === "set" && existsSync(join(dir, "steps"))) for (const f of readdirSync(join(dir, "steps"))) if (f.endsWith(".ran")) rmSync(join(dir, "steps", f));
				return text(renderPlan(saved) + note + (await sync(ctx)));
			},
		});

		pi.registerTool({
			name: "wizard_run",
			executionMode: "sequential",
			label: "Wizard Run",
			description:
				"Run one thing for the open wizard's running step and wait for it. Give exactly one of command, interactive or secret. " +
				"command: a shell command of yours (the step's own, or its verify), run in the background with no input; the full output goes to the stage log and you get the exit code and the log tail. " +
				"interactive: one small script you write for this one thing, which the user types into or touches a key for (sudo, gh auth login, ykman). secret with to: the user pastes a value, which is fed to the sink `to` on stdin, without a newline: a command " +
				"(`gh secret set NAME`, `pass insert -m path`) whose output is discarded, or env:<file> to set <secret>=… in a 0600 env file. " +
				"Both open a pane, so use them only for what cannot be in your context or needs the user's hands in a terminal; everything else is a command. The user says yes on a card first, then the pane opens below, shows tell, runs, shows the result and closes itself. It takes the focus only when this session's pane has it then: before the call, say in the chat which tab to type in; never move the user's focus. " +
				"What is typed or shown there is in no log: you get only the exit code, or 'received <name>, <n> chars, sink exit <code>'; verify without printing the value, and never read that pane. " +
				"On a risky step this asks the user first, naming what runs, the target, what changes and whether it can be undone, with the command and the script files it names one choice away, so never ask for that yes in the chat too. Only a command with verify: true, one that changes nothing, runs unasked. " +
				"What the user can do or answer in the open is asked in this session instead, not here. " +
				"Anything that opens the password manager or asks for its master password is refused. " +
				"A non-zero exit (a timeout is none) marks the step failed and stops the run: see wizard_plan op fix.",
			parameters: Type.Object({
				id: Type.String({ description: "The step id; the step must be running" }),
				command: Type.Optional(Type.String({ description: "The shell command to run" })),
				verify: Type.Optional(Type.Boolean({ description: "command: it only reads and changes nothing, as the step's verify does; never set it on anything else" })),
				interactive: Type.Optional(Type.String({ description: `A small bash script for one thing, at most ${SCRIPT_LINES} lines` })),
				secret: Type.Optional(Type.String({ description: `The secret's name (the variable name for an env file), ${max("secret")}, never its value` })),
				to: Type.Optional(Type.String({ description: "secret: the sink, a command reading stdin or env:<file>" })),
				tell: Type.Optional(Type.String({ description: `interactive, secret: shown at the top of the pane: what it does, and what to type, paste or touch. One or two lines, ${max("tell")}. Where to find a value goes in the chat, before this call` })),
				timeout: Type.Optional(Type.Number({ description: "command: seconds to wait for it (default 300)" })),
			}),
			async execute(call, params, signal, _onUpdate, ctx) {
				const dir = current();
				const { id, command, verify, interactive, secret, to, tell } = params;
				if ([command, interactive, secret].filter(Boolean).length !== 1 || !secret !== !to) throw new Error("give exactly one of command, interactive or secret (secret with its sink in to)");
				if (!command && !tell?.trim()) throw new Error("tell is required: what the user must do in the pane");
				const script = interactive ?? to;
				if (script && (script.trim().split("\n").length > SCRIPT_LINES || script.length > SCRIPT_CHARS))
					throw new Error(`the pane's script is ${script.trim().split("\n").length} lines, ${script.length} characters; at most ${SCRIPT_LINES} lines and ${SCRIPT_CHARS} characters. A pane does one thing: run what needs no hands as command, and split the rest into steps`);
				if (!command) checkLength(tell!.trim(), "tell", "tell", 2);
				if (secret && !new RegExp(`^[\\w./-]{1,${LIMITS.secret}}$`).test(secret)) throw new Error(`secret is a name of at most ${LIMITS.secret} letters, digits, dots, slashes, dashes or underscores: it stands in the question on the card`);
				const cwd = workDir(dir, ctx.cwd);
				for (const [where, value] of Object.entries({ command, interactive, secret, to, tell })) {
					if (!value) continue;
					refuseMasterPassword(value, where);
					if (where === "command" || where === "interactive" || where === "to") for (const { file, code } of scriptsIn(value, cwd)) refuseMasterPassword(code, file);
				}
				if (!command && !env.HERDR_PANE_ID) throw new Error("This needs herdr, to open a pane: give the user the command to run in a terminal of their own, with its target, what it changes and whether it can be undone, and ask here when it is done.");
				await settle(dir, ctx);
				const plan = heed(dir);
				const found = plan?.steps.find((s) => s.id === id);
				// the one thing a withdrawal does not stop: what a running apply changed must still be verified, to be recorded
				if (plan?.withdrawn && !(command && verify && found?.status === "running" && found.applies && unrunStep(dir) !== id)) throw new Error(refused(dir, plan));
				const failed = plan && unansweredFailure(plan);
				// the one thing a failure does not stop: the re-verify a resume asks for first
				if (failed && found?.check !== "reverify") throw new Error(`step ${failed.id} failed: nothing runs until the user has answered on a fix step (wizard_plan op fix)`);
				if (found?.status !== "running") throw new Error(`step ${id} is not running: set it running with wizard_plan first`);
				if (found.check && secret) throw new Error(`step ${id} must pass its verify first: run it with command or interactive`);
				const logFile = join(dir, "stage.log");
				const busy = runningStep(dir);
				if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${logFile} before running anything else`);
				// a pane always asks, as it is for the user's hands
				if (!command || (found.risky && !verify)) {
					const code = (command ?? interactive ?? to)!;
					const read = () => scriptsIn(code, cwd).map(({ file }) => ({ file, code: readFileSync(file, "utf8") }));
					const files = read();
					writeFileSync(join(dir, "asked"), `${id}\n`);
					const answer = await askRun(asking(ctx, call, signal), found, { code, secret, pane: !command, files });
					if (!isYes(answer)) return text(`${command ? "Nothing ran" : "No pane was opened and nothing ran"}. ${words(answer, "The user said no: ask them how to go on.")}`);
					if (JSON.stringify(read()) !== JSON.stringify(files)) throw new Error("A script file it names changed while the user was asked, so their yes was for something else and nothing ran. Call this again: they are asked anew.");
				}

				// only a verify with nothing run after it says what is there now
				if (found.applies && found.passed) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id, passed: false }));
				const marker = markerOf(dir, id);
				rmSync(marker, { force: true });
				const from = existsSync(logFile) ? statSync(logFile).size : 0;
				const args = [STEP, dir, id, ...(command ? [command] : interactive ? ["--interactive", interactive, visible(tell!.trim())] : ["--secret", secret!, "--to", to!, visible(tell!.trim())])];
				mkdirSync(dirname(marker), { recursive: true });
				if (!verify || !command) writeFileSync(ranFile(dir, id), "");
				const gone = command ? runDetached(cwd, args) : await openPane(dir, cwd, args);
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
				// a withdrawal stops no running step: what it did is told and recorded, then the wizard is held
				const after = async () => {
					const held = heed(dir);
					return held?.withdrawn ? `\n\n${refused(dir, held)}${await sync(ctx)}` : "";
				};
				if (!ended && !lost) {
					const why = signal?.aborted ? "stopped waiting" : `timed out after ${limit}s`;
					const where = command ? "in the background (end it with kill -- -<the pid in `running`>)" : "in its pane";
					return text(`${why}: the step has not finished and still runs ${where}; its result will be in ${logFile} and steps/${id}.done\n${tail}${await after()}`);
				}
				const report = secret && out.match(/^(received .*|secret .* not stored: .*|interrupted)$/m)?.[0];
				const code = ended ? readFileSync(marker, "utf8").trim() : "";
				const result = report || `${ended ? `exit ${code}` : `the ${command ? "command" : "pane"} was closed before the step ended: it may have stopped halfway`}\n${tail}`;
				if (code === "0") {
					if (found.applies ? verify && command : found.check) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id }));
					return text(`${result}${await after()}`);
				}
				if (report?.includes(" not stored: ")) {
					rmSync(marker);
					return text(`${report}. Nothing changed and the step still runs: tell the user why, then call this again.`);
				}
				fail(dir, id);
				const held = await after();
				if (held) return text(`${result}\nstep ${id} failed.${held}`);
				return text(`${result}\nstep ${id} failed. Stop: show the user the log tail and your diagnosis, then propose a fix step with wizard_plan (op fix), which asks them: put no question of your own before it.${await sync(ctx)}`);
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
				const plan = heed(dir);
				if (plan?.withdrawn) throw new Error(refused(dir, plan));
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
