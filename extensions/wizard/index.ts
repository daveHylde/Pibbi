/**
 * Wizard mode: steps only the user can take, run by the session that owns the work, one at a time.
 *
 * `wizard_start` (or `/wizard <goal>`) opens a wizard in this session: it makes the state directory (see plan.ts) and
 * registers the tools that work on it, `wizard_plan`, `wizard_run` and `wizard_done`, for the turn after this one. A session has one wizard at a
 * time. Its goal and progress stand above the todos (goal-line.ts). A drafted plan runs as it is, with no approval: the steps
 * show as Pi's own todos ({@link showTodos}); plan.json stays the truth, the todos follow it.
 *
 * Every question of the wizard itself is the normal `ask_user_question` card (ask.ts). What the user can do or answer in
 * the open, the agent asks in the chat. Only what must stay out of the context or needs their hands in a terminal gets a
 * pane, for that one thing: a value they paste (`secret`) or a small script they type into or touch a key for
 * (`interactive`). The user says Go on a card first, so they are there when the pane opens. It takes the focus, so that nothing
 * meant for it is typed into the chat, only when the session's own pane has it at that moment: a user's focus is never moved. The pane says what to do there and runs step.sh in place of its shell, so it closes when the step ends; the agent gets the result, never the input. The agent's own commands
 * run in the background, logged to `stage.log`.
 *
 * Every card has one shape ({@link cardText}): what and why, the clicks, and for a sign-off what is at stake; then Go or
 * Later, which stops the wizard. A step of the user's with no pane gets its page on a Go and then Done / It is not there /
 * Later. On a step with a sign-off, or one that applies to prod, every run asks the user first ({@link askRun}), with the command, or behind
 * "Show the script" when it does not fit; a file that changes meanwhile stops it. No Go is kept for later; only a command the
 * agent marks `verify`, as it changes nothing, runs unasked. `signin` opens a sign-in window on a Go and, once its sign is seen, leaves a hidden browser on that profile (browser.ts; the sign is no proof
 * of a sign-in), which later commands of the wizard drive; where that does not work, the step is a card of the user's own. The profile lasts no
 * longer than a session runs the wizard, and one a crash left is removed by the next session to start. A non-zero exit marks the step failed, which stops the run
 * (see plan.ts) until its fix step is done; a `verify` command that fails marks nothing. The third failed fix of a step
 * stops the wizard. Adding, fixing and skipping steps asks nobody, but each keeps its reason in the plan.
 *
 * The wizard may carry the id of the mail question that asks for it (`question`, on every card). A withdrawal of it, read
 * from mail.sh's list of them, so wherever and whenever its mail was read, holds the wizard (see plan.ts): the open card
 * closes, a running step finishes, and nothing further runs until the user approves a new plan or a new question asks for it, but for the verify of a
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
import { recordGuard } from "../usage-stats.ts";
import { record } from "./applied.ts";
import { browserEnv, checkSignin, hasBrowserCli, removeBrowser, signIn, UNPROVEN, withoutBrowserSettings, type Signin } from "./browser.ts";
import { ask, askDone, askGo, askRun, cardText, isGo, visible, words, type Answer, type Ask } from "./ask.ts";
import { goalLine } from "./goal-line.ts";
import { applied, applyOp, checkLength, gaveUp, LIMITS, needsSignoff, newPlan, readPlan, refusal, refuseMasterPassword, renderPlan, runningStep, SIGNOFFS, slugify, STAGES, startedAt, stateDir, stillVerify, unansweredFailure, writePlan, type Plan, type PlanOp, type Step, type StepInput } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const STEP = fileURLToPath(new URL("./step.sh", import.meta.url));
const SKILL = fileURLToPath(new URL("../../skills/engineering/wizard/SKILL.md", import.meta.url));
const TAIL_LINES = 40;
/** A pane runs one small script: past this it does more than one thing. */
const SCRIPT_LINES = 20;
const SCRIPT_CHARS = 1500;
/** Opens `$1` with the opener `$0`, without ending a browser it starts: still running after 5 s counts as opened. */
const OPEN = '"$0" "$1" </dev/null >/dev/null 2>&1 & p=$!; i=0; while kill -0 $p 2>/dev/null; do [ $i -lt 50 ] || exit 0; sleep 0.1; i=$((i+1)); done; wait $p';
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const KICKOFF =
	`You run it, here: read ${SKILL} first unless you have. Draft the whole plan with wizard_plan (op set), which starts it at once: put no plan before the user. ` +
	"Then one step at a time: set it running, do it, run its verify with wizard_run, and set it done only once the verify passes. " +
	"A step of the user's shows its card with wizard_run and only the id. Never ask for a secret here: use wizard_run's secret and to. After the last verify, call wizard_done.";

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
	rmSync(join(dir, "verifying"), { force: true });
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
	if (!plan.steps.length) lines.push("It has no plan yet: draft it (op set).");
	else {
		const again = plan.steps.find((s) => s.status === "running");
		if (again) lines.push(`Do not redraft. First re-verify step ${again.id}: it is set running; run its verify with wizard_run (verify: true) and set it done only once it passes. For a step of the user's that only they can judge, set it done right away: that asks them. Nothing else runs before that.`);
		for (const s of plan.steps.filter((s) => s.check === "cut-off"))
			lines.push(`Step ${s.id} was cut off: its command may have finished, failed or stopped halfway. When its turn comes, set it running and run its verify (verify: true) before anything else of it.`);
		const failed = unansweredFailure(plan);
		if (failed) lines.push(`Step ${failed.id} failed and has no fix step: after the re-verify, show its log tail and diagnosis and add one (op fix).`);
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
	if (!plan.withdrawn) {
		plan = applyOp(plan, { op: "resume", unrun: unrunStep(dir) });
		// its earlier run's marker must not be read as this verify's end
		const again = plan.steps.find((s) => s.status === "running");
		if (again) clearRun(dir, again.id);
		writePlan(planFile, plan);
	}
	return { dir, plan };
}

const allWizardDirs = (env: Env) => {
	const root = dirname(stateDir("_", env));
	const slugs = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
	return slugs.map((slug) => stateDir(slug, env));
};

const wizardDirs = (env: Env) => allWizardDirs(env).filter((dir) => !existsSync(join(dir, "finished")));

/** Whether no process runs the wizard of `dir` any more; an owner file that cannot be read says nothing, so no. */
function abandoned(dir: string): boolean {
	if (!existsSync(join(dir, "owner"))) return true;
	try {
		const { pid, started } = JSON.parse(readFileSync(join(dir, "owner"), "utf8")) as Owner;
		if (started) return startedAt(pid) !== started;
		// where no start time can be read, a live pid is all there is
		process.kill(pid, 0);
		return false;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ESRCH";
	}
}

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
	intro: Type.Optional(Type.String({ description: `Required for actor you and for a signoff, and give it to every step that opens a pane: what and why, the top of its card, at most three sentences, ${max("intro")}. No labels, no verify, risk or undo` })),
	clicks: Type.Optional(Type.Array(Type.String(), { description: `What the user does, one to four lines, each ${max("click")}, unnumbered; required for actor you` })),
	url: Type.Optional(Type.String({ description: "actor you: the http or https page to open for them on their Go" })),
	verify: Type.String({ description: `How you verify it worked, ${max("verify")}` }),
	signoff: Type.Optional(Type.Union(SIGNOFFS.map((s) => Type.Literal(s)), { description: "wizard_run changes production with it, or something that cannot be undone: the user is asked for a yes before each run of it. Not for reading, unlocking or an undoable change outside production, nor for what the user does in the open. Needs target and undo" })),
	target: Type.Optional(Type.String({ description: `signoff: what it acts on (account, cluster, root, files), ${max("target")}` })),
	undo: Type.Optional(Type.String({ description: `signoff: whether it can be undone, and how, ${max("undo")}` })),
	added: Type.Optional(Type.String({ description: `Why the step was added, ${max("added")}` })),
	applies: Type.Optional(
		Type.Array(Type.Object({ issue: Type.Integer({ description: "Issue number in this repository" }), stage: Type.Union(STAGES.map((s) => Type.Literal(s))) }), {
			description: "The issues this step applies to a live system (an apply, deploy or migration; not a merge). Recorded when its verify passes: the board then clears the waits on them. A step that applies to prod asks the user before each run but a verify, whoever its actor is",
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
	const line = goalLine(() => open);

	const attach = (dir: string, session: string) => {
		open = dir;
		writeFileSync(join(dir, "owner"), `${JSON.stringify({ pid: process.pid, started: startedAt(process.pid), session })}\n`);
		if (!registered) registerTools();
		registered = true;
		line.draw();
	};
	const release = async () => {
		const dir = open;
		if (!dir) return;
		rmSync(join(dir, "owner"), { force: true });
		open = undefined;
		line.draw();
		// last: a wizard with no owner is one the next session cleans up, should this be cut off
		await removeBrowser(exec, dir);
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
		event.note = `Wizard ${basename(open)}${all ? "" : ` carries ${event.id} and`} is withdrawn: the user did not answer it, so this is neither a yes nor a no. No step of it runs until the plan is drafted anew (wizard_plan op set) and they approve it (op approve), or a new request asks for it (op question).${stillVerify(plan, unrunStep(open))}`;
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
		// what a crash left signed in
		for (const dir of allWizardDirs(env)) if (abandoned(dir)) await removeBrowser(exec, dir).catch(() => {});
		if (!ctx.hasUI) return;
		ui = ctx.ui;
		line.place(ctx);
		const session = ctx.sessionManager.getSessionId();
		for (const dir of wizardDirs(env)) {
			// this process's own: a reload
			const owner = ownerOf(dir);
			if (owner?.pid === process.pid && owner.session === session) return attach(dir, session);
		}
	});
	// a text-only client is sent the line anew; the TUI's reads the plan each time it draws
	pi.on("tool_execution_end", async () => line.draw());
	// a crash leaves `owner` behind, whose process is gone
	pi.on("session_shutdown", async (e) => {
		if (e.reason !== "reload") await release();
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
			"Start a wizard in this session for a goal that needs the user's hands (a secret, a login, a dashboard, a sign-off): you plan the steps and take them " +
			"one at a time, asking the user only for what only they can do or sign off. Adds wizard_plan, wizard_run and wizard_done; when the result says so, they come with the next message and you end your turn first. Give goal, or resume to go on with an interrupted one.",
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
			recordGuard(pi, "wizard-go-on");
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
	/** Marks step `id` failed; true when that was its last fix. */
	const fail = (dir: string, id: string): boolean => {
		const before = readPlan(planOf(dir))!;
		const after = applyOp(before, { op: "status", id, status: "failed" });
		writePlan(planOf(dir), after);
		return gaveUp(before, after);
	};

	/** Leaves the wizard unfinished, out of this session and its todos. */
	const stop = async (ctx: ExtensionToolContext, why: string): Promise<string> => {
		const dir = current();
		await showTodos(pi, ctx, basename(dir), []).catch(() => {});
		await release();
		return `${why} Wizard ${basename(dir)} is not finished. Run nothing and propose nothing further unless the user asks. State: ${dir}. wizard_start with resume "${basename(dir)}" goes on with it.`;
	};
	const stopSpent = (ctx: ExtensionToolContext) => stop(ctx, "That was the third failed fix of one step, so the wizard is stopped: tell the user in the chat, with your diagnosis.");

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
	const openPage = async (url: string): Promise<boolean> => {
		const opener = process.platform === "darwin" ? "open" : "xdg-open";
		const r = await exec("sh", ["-c", OPEN, opener, new URL(url).href], { timeout: 15000 }).catch(() => undefined);
		return r?.code === 0;
	};

	/** A step of the user's that needs no pane: its page on their Go, then what they found. */
	const userStep = async (ctx: ExtensionToolContext, asked: Ask, dir: string, step: Step, note?: string): Promise<string> => {
		const later = () => stop(ctx, "The user said Later.");
		mkdirSync(join(dir, "steps"), { recursive: true });
		writeFileSync(join(dir, "asked"), `${step.id}\n`);
		const acted = () => writeFileSync(ranFile(dir, step.id), "");
		if (step.url) {
			const go = await askGo(asked, [cardText(step), note].filter(Boolean).join("\n\n"), `Opens ${new URL(step.url).host} in your browser.`);
			if (go.choice === "Later") return `${await later()}${go.said ? ` ${words(go)}` : ""}`;
			if (!isGo(go)) return `No page was opened. ${words(go)}`;
		}
		// what they apply may be live before they answer: from here on, not from a card that opened nothing
		if (step.applies) {
			if (step.passed) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id: step.id, passed: false }));
			acted();
		}
		let unopened: string | undefined;
		if (step.url && !(await openPage(step.url))) unopened = `The page could not be opened: ${step.url}`;
		const answer = await askDone(asked, step, unopened);
		if (answer.choice === "Later") return `${await later()}${answer.said ? ` ${words(answer)}` : ""}`;
		if (answer.choice === "It is not there" || (answer.choice === "Done" && !answer.said)) acted();
		if (answer.choice !== "Done" || answer.said)
			return `Step ${step.id} is not done and still runs. ${words(answer, "The user says it is not there: ask them what they see, or set it failed and add a fix step.")}`;
		return `The user answered Done. Where a command can prove the result, that is no proof: run it with wizard_run (verify: true)${step.applies ? ", which a step with applies needs" : ""}, then set step ${step.id} done.`;
	};

	/** Has the user sign in for the hidden browser, on their Go; where that cannot be, the step is the user's card. */
	const signinStep = async (ctx: ExtensionToolContext, asked: Ask, dir: string, step: Step, signin: Signin, seconds: number, signal?: AbortSignal): Promise<string> => {
		const byHand = async (why: string) => {
			const own = { ...step, url: signin.url, clicks: signin.clicks };
			const result = await userStep(ctx, asked, dir, own, `The wizard's hidden browser cannot be used: ${why}. Do this in your own browser instead.`);
			return `No hidden browser: ${why}. The step was handed to the user. ${result}`;
		};
		if (!(await hasBrowserCli(exec))) return byHand("agent-browser is not installed");
		const go = await askGo(asked, cardText(step), `A sign-in window opens at ${new URL(signin.url).host}. It closes by itself once it sees the sign that you are in.`);
		if (go.choice === "Later") return `${await stop(ctx, "The user said Later. No window was opened.")}${go.said ? ` ${words(go)}` : ""}`;
		if (!isGo(go)) return `No window was opened. ${words(go)}`;
		let held: Plan | undefined;
		const why = await waiting(() =>
			signIn(exec, dir, signin, seconds, () => {
				const plan = heed(dir);
				if (plan?.withdrawn) held = plan;
				return held ? "the wizard is withdrawn" : signal?.aborted ? "stopped waiting" : undefined;
			}),
		);
		if (held) return `The sign-in window is closed. ${refused(dir, held)}${await sync(ctx)}`;
		if (signal?.aborted) return "stopped waiting: the sign-in window is closed.";
		if (why === UNPROVEN)
			return `The sign-in window is closed and nothing new is signed in: ${why}. Call wizard_run again with signin.text, or a narrower signin.address: they are asked Go again.`;
		if (why) return byHand(why);
		return (
			"The sign was seen, and the window is closed. That alone is no proof of a sign-in: first look at the page in the hidden browser, with wizard_run and `verify: true`. " +
			"Look narrowly: `agent-browser get title`, or an `eval` that prints only true or false; no snapshot until you know the page shows no secret. " +
			"On a step with `applies` or a `check`, this look is not its verify, though exit 0 sets the step passed: still run that verify after the work. " +
			"Not signed in: call signin again with a `text` that only a signed-in page has. Drive the browser with wizard_run commands that call `agent-browser` with no session, profile or headed option. Never snapshot, screenshot or print a page that shows a secret: a script takes the value straight to its sink."
		);
	};

	/** Shows the plan as todos; returns a note for the agent when that did not work, as the wizard goes on without. */
	const sync = async (ctx: ExtensionToolContext): Promise<string> => {
		const plan = open && readPlan(planOf(open));
		if (!plan || !(plan.steps.length || plan.withdrawn)) return "";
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

	/** Marks a step failed whose helper ended non-zero, or was killed, with no wizard_run waiting for it (a timeout, say). A verify's end marks nothing. */
	const settle = async (dir: string, ctx: ExtensionToolContext) => {
		const step = readPlan(planOf(dir))?.steps.find((s) => s.status === "running");
		if (!step || runningStep(dir) === step.id) return;
		const verifying = join(dir, "verifying");
		if (existsSync(verifying) && readFileSync(verifying, "utf8") === step.id) return;
		const marker = markerOf(dir, step.id);
		// step.sh removes `running` when it ends, after the marker: without a marker, one left behind means it was killed
		if (existsSync(marker) ? readFileSync(marker, "utf8").trim() === "0" : !existsSync(join(dir, "running")) || runningStep(dir)) return;
		if (fail(dir, step.id)) throw new Error(await stopSpent(ctx));
		await sync(ctx);
	};

	/** Runs the helper in a pane below the session, in place of its shell so that the pane closes with it. */
	const openPane = async (dir: string, cwd: string, args: string[]): Promise<() => Promise<boolean>> => {
		// herdr types the command into the pane's shell, so a script of several lines goes through a file
		const launcher = join(dir, "pane.sh");
		const browser = browserEnv(dir);
		// the pane's shell has its own environment, whose browser settings would beat the wizard's profile
		const settings = browser ? ["unset ${!AGENT_BROWSER_@}\n", ...Object.entries(browser).map(([name, value]) => `export ${name}=${quote(value)}\n`)] : [];
		writeFileSync(launcher, `${settings.join("")}exec bash ${args.map(quote).join(" ")}\n`, { mode: 0o600 });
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
	const runDetached = (dir: string, cwd: string, args: string[]): (() => Promise<boolean>) => {
		let gone = false;
		const browser = browserEnv(dir);
		const own = browser && { ...withoutBrowserSettings(), ...browser };
		const child = spawn("bash", args, { cwd, detached: true, stdio: "ignore", env: own });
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
				"The open wizard's plan, shown as the session's todos. This is the only way to change it, never the todo tool; invalid writes are rejected. " +
				"set: draft the whole plan (steps), which starts it at once; refused once something has run. " +
				"status: set a step's status (pending, running, done, failed, skipped); skipped needs a reason. " +
				"add: insert a step after another, with an added reason. " +
				"fix: after a step failed, add the step that fixes it (after: the failed id), with an added reason. " +
				"None of these asks the user. While a step is failed nothing else runs; once its fix step is done, set it running again. The third failed fix of a step stops the wizard. " +
				"approve: only for a withdrawn wizard: ask the user to approve its redrafted plan. " +
				"stop: only when the user says so, leave the wizard unfinished; it can be resumed. " +
				"question: give the wizard the id (q17) mail.sh printed for the mail that asks for it; its cards carry it, and once it is withdrawn nothing runs until the plan is drafted anew (set) and either the user approves it (approve) or it has the id of a new request, but for the verify of a running step with applies that did not stop at its question before a run.",
			parameters: Type.Object({
				op: Type.Union([Type.Literal("set"), Type.Literal("approve"), Type.Literal("status"), Type.Literal("add"), Type.Literal("fix"), Type.Literal("stop"), Type.Literal("question")]),
				question: Type.Optional(Type.String({ description: "question: the id, like q17" })),
				steps: Type.Optional(Type.Array(Type.Object(StepFields), { description: "set: all steps, in order" })),
				id: Type.Optional(Type.String({ description: "status: the step id" })),
				status: Type.Optional(Type.String({ description: "status: the new status" })),
				reason: Type.Optional(Type.String({ description: `status skipped: why, ${max("reason")}` })),
				after: Type.Optional(Type.String({ description: "add: the step id it follows; fix: the failed step" })),
				step: Type.Optional(Type.Object(StepFields, { description: "add, fix: the new step" })),
			}),
			async execute(call, params, signal, _onUpdate, ctx) {
				const dir = current();
				const ask = asking(ctx, call, signal);
				const planFile = planOf(dir);
				await settle(dir, ctx);
				const held = heed(dir)?.withdrawn;
				if (params.op === "stop") return text(await stop(ctx, "Stopped."));
				const op = params as unknown as PlanOp;
				if (op.op === "set" && runningStep(dir)) throw new Error(`step ${runningStep(dir)} is still running: wait for its end in ${join(dir, "stage.log")}`);
				if (op.op === "question") {
					writePlan(planFile, applyOp(readPlan(planFile)!, op));
					const plan = heed(dir)!;
					return text(`${renderPlan(plan)}${plan.withdrawn ? refused(dir, plan) : ""}${await sync(ctx)}`);
				}
				if (op.op === "status" && runningStep(dir) === op.id) throw new Error(`step ${op.id} is still running: wait for its end in ${join(dir, "stage.log")}`);
				if (op.op === "status" && op.status === "done") {
					// after a resume a step needs a passed verify, which for one only the user can judge is their word
					const plan = readPlan(planFile);
					const step = plan?.steps.find((s) => s.id === op.id);
					// a step that applies is verified by command: its record is never only somebody's word
					if (step?.actor === "you" && step.status === "running" && step.check && !step.passed && !step.applies && !held) {
						const answer = await askDone(ask, step);
						if (answer.choice === "Later") return text(await stop(ctx, `The user said Later.${answer.said ? ` ${words(answer)}` : ""}`));
						if (answer.choice !== "Done" || answer.said) return text(`Step ${step.id} is not done. ${words(answer, "The user says it is not there: ask them what is missing.")}`);
						writePlan(planFile, applyOp(plan!, { op: "passed", id: step.id }));
					}
				}
				const next = applyOp(readPlan(planFile) ?? newPlan(""), op, unrunStep(dir));
				if (op.op === "status" && op.status === "running") {
					const busy = runningStep(dir);
					if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${join(dir, "stage.log")}`);
					clearRun(dir, op.id);
				}
				if (op.op === "approve") {
					const why = held ? `${held.by} withdrew this wizard: ${held.reason}\n\n` : "";
					const answer = await askGo(ask, `${why}Its new plan:\n${next.steps.map((s) => `${s.id}. ${s.title}`).join("\n")}`, "Its first step starts. A step that needs you still asks.");
					if (answer.choice === "Later") return text(await stop(ctx, `The user said Later, so the plan is not approved.${answer.said ? ` ${words(answer)}` : ""}`));
					if (!isGo(answer)) return text(`The plan is not approved. ${words(answer, "Ask the user what to change.")}${answer.choice || answer.said ? " Redraft it with op set." : ""}`);
				}
				const done = op.op === "status" && op.status === "done" ? next.steps.find((s) => s.id === op.id && s.applies) : undefined;
				const note = done ? await recordApplies(dir, done, ctx) : "";
				// recording takes a while (forge): a hold saved meanwhile must not be overwritten
				const before = readPlan(planFile) ?? newPlan("");
				const saved = done ? applyOp(heed(dir)!, op) : next;
				writePlan(planFile, saved);
				if (gaveUp(before, saved)) return text(await stopSpent(ctx));
				// a redraft's steps are all pending: what ran under one of their ids, then or in an earlier draft, was not them
				if (op.op === "set" && existsSync(join(dir, "steps"))) for (const f of readdirSync(join(dir, "steps"))) if (f.endsWith(".ran")) rmSync(join(dir, "steps", f));
				const added = op.op === "fix" ? `Fix step ${op.step.id.trim()} is added: run it now.\n` : "";
				return text(added + renderPlan(saved) + note + (await sync(ctx)));
			},
		});

		pi.registerTool({
			name: "wizard_run",
			executionMode: "sequential",
			label: "Wizard Run",
			description:
				"Run one thing for the open wizard's running step and wait for it. Give exactly one of command, interactive, secret or signin, or only the id of a step of the user's that needs no pane. " +
				"signin: for work in a browser that needs the user's login, after an API or a command is ruled out: on their Go a window opens at url, closes once the sign is seen, and a hidden browser goes on from there for your `agent-browser` commands. A seen sign is no proof of a sign-in: first look narrowly (title or a true/false eval) with verify: true, which is not the step's own verify. Where that does not work, they get the step as a card with clicks. " +
				"Only the id: the user gets the step's card. With a url, Go opens it in their browser and Done / It is not there / Later follows; without one that second card is the only one. " +
				"command: a shell command of yours (the step's own, or its verify), run in the background with no input; the full output goes to the stage log and you get the exit code and the log tail. " +
				"interactive: one small script you write for this one thing, which the user types into or touches a key for (sudo, gh auth login, ykman). secret with to: the user pastes a value, which is fed to the sink `to` on stdin, without a newline: a command " +
				"(`gh secret set NAME`, `pass insert -m path`) whose output is discarded, or env:<file> to set <secret>=… in a 0600 env file. " +
				"Both open a pane, so use them only for what cannot be in your context or needs the user's hands in a terminal; everything else is a command, but a change that a touch approves runs in the script with its touch. The user says Go on a card first, then the pane opens below, shows tell, runs, shows the result and closes itself. It takes the focus only when this session's pane has it then: before the call, say in the chat which tab to type in; never move the user's focus. " +
				"What is typed or shown there is in no log: you get only the exit code, or 'received <name>, <n> chars, sink exit <code>'; verify without printing the value, and never read that pane. " +
				"On a step with a sign-off, or one that applies to prod, this asks the user first, on a card with the command and what is at stake, so never ask for that yes in the chat too. Only a command with verify: true, one that changes nothing, runs unasked. A card is answered Go or Later: anything else runs nothing, and Later stops the wizard. " +
				"Anything that opens the password manager or asks for its master password is refused. " +
				"A non-zero exit (a timeout is none) marks the step failed and stops the run: see wizard_plan op fix. A verify: true command that exits non-zero marks nothing: correct the check, or set the step failed.",
			parameters: Type.Object({
				id: Type.String({ description: "The step id; the step must be running" }),
				command: Type.Optional(Type.String({ description: "The shell command to run" })),
				verify: Type.Optional(Type.Boolean({ description: "command: it only reads and changes nothing, as the step's verify does; never set it on anything else" })),
				interactive: Type.Optional(Type.String({ description: `A small bash script for one thing, at most ${SCRIPT_LINES} lines` })),
				secret: Type.Optional(Type.String({ description: `The secret's name (the variable name for an env file), ${max("secret")}, never its value` })),
				to: Type.Optional(Type.String({ description: "secret: the sink, a command reading stdin or env:<file>" })),
				more: Type.Optional(Type.Array(Type.Object({ secret: Type.String(), to: Type.String() }), { description: "secret: further secrets for the same purpose, pasted in the same pane after one Go, each to its own sink" })),
				tell: Type.Optional(Type.String({ description: `interactive, secret: shown at the top of the pane: what it does, and what to type, paste or touch. One or two lines, ${max("tell")}. Where to find a value goes in the chat, before this call` })),
				signin: Type.Optional(
					Type.Object(
						{
							url: Type.String({ description: "The http or https page to sign in at" }),
							text: Type.Optional(Type.String({ description: "The sign to wait for: a text only a signed-in page has, a surer sign than address. Give text or address" })),
							address: Type.Optional(Type.String({ description: "The sign to wait for: what the signed-in page's address starts with. Not one url starts with, nor one the page is at as it opens (a redirect to the login page): that proves nothing and the window closes. Headless, it also takes no visible password field there; text is surer" })),
							clicks: Type.Array(Type.String(), { description: `What the user does in their own browser if the hidden one is of no use, one to four lines, each ${max("click")}` }),
						},
						{ description: "Have the user sign in for the hidden browser" },
					),
				),
				timeout: Type.Optional(Type.Number({ description: "command: seconds to wait for it (default 300); signin: for the sign (default 600)" })),
			}),
			async execute(call, params, signal, _onUpdate, ctx) {
				const dir = current();
				const { id, command, verify, interactive, secret, to, tell, signin } = params;
				const kinds = [command, interactive, secret, signin].filter(Boolean).length;
				if (kinds > 1 || !secret !== !to || (params.more?.length && !secret)) throw new Error("give exactly one of command, interactive or secret (secret with its sink in to) or signin, or none for the card of a step of the user's");
				const secrets = secret ? [{ secret, to: to! }, ...(params.more ?? [])] : [];
				// a blank sink would take the value and drop it, with exit 0
				if (secrets.some((x) => !x.to.trim())) throw new Error("a secret's sink (to) is blank: its value would be stored nowhere");
				if (signin) checkSignin(signin);
				const pane = !!(interactive || secret);
				if (pane && !tell?.trim()) throw new Error("tell is required: what the user must do in the pane");
				for (const script of [interactive, ...secrets.map((x) => x.to)])
					if (script && (script.trim().split("\n").length > SCRIPT_LINES || script.length > SCRIPT_CHARS))
						throw new Error(`the pane's script is ${script.trim().split("\n").length} lines, ${script.length} characters; at most ${SCRIPT_LINES} lines and ${SCRIPT_CHARS} characters. A pane does one thing: run what needs no hands as command (a change a touch approves stays with its touch), and split the rest into steps`);
				if (pane) checkLength(tell!.trim(), "tell", "tell", 2);
				for (const { secret } of secrets)
					if (!new RegExp(`^[\\w./-]{1,${LIMITS.secret}}$`).test(secret)) throw new Error(`secret is a name of at most ${LIMITS.secret} letters, digits, dots, slashes, dashes or underscores: it stands in the pane's prompt`);
				const cwd = workDir(dir, ctx.cwd);
				const more = secrets.slice(1).flatMap((x) => [["secret", x.secret], ["to", x.to]]);
				for (const [where, value] of [...Object.entries({ command, interactive, secret, to, tell }), ...more]) {
					if (!value) continue;
					refuseMasterPassword(value, where);
					if (where === "command" || where === "interactive" || where === "to") for (const { file, code } of scriptsIn(value, cwd)) refuseMasterPassword(code, file);
				}
				if (pane && !env.HERDR_PANE_ID) throw new Error("This needs herdr, to open a pane: give the user the command to run in a terminal of their own, with its target, what it changes and whether it can be undone, and ask here when it is done.");
				await settle(dir, ctx);
				const plan = heed(dir);
				const found = plan?.steps.find((s) => s.id === id);
				// the one thing a withdrawal does not stop: what a running apply changed must still be verified, to be recorded
				if (plan?.withdrawn && !(command && verify && found?.status === "running" && found.applies && unrunStep(dir) !== id)) throw new Error(refused(dir, plan));
				const failed = plan && unansweredFailure(plan);
				// the one thing a failure does not stop: the re-verify a resume asks for first
				if (failed && found?.check !== "reverify") throw new Error(`step ${failed.id} failed: nothing runs until its fix step is added (wizard_plan op fix)`);
				if (found?.status !== "running") throw new Error(`step ${id} is not running: set it running with wizard_plan first`);
				if (found.check && secret) throw new Error(`step ${id} must pass its verify first: run it with command or interactive`);
				const logFile = join(dir, "stage.log");
				const busy = runningStep(dir);
				if (busy) throw new Error(`step ${busy} is still running: wait for its end in ${logFile} before running anything else`);
				if (!kinds) {
					if (found.actor !== "you") throw new Error("give exactly one of command, interactive or secret (secret with its sink in to): only a step of the user's has a card without them");
					// a verify that has failed since the resume leaves the card theirs, to do the step again
					if (found.check && found.passed !== false) throw new Error(`step ${id} must pass its verify first: run it with a command, or set it done, which asks the user`);
					return text(`${await userStep(ctx, asking(ctx, call, signal), dir, found)}`);
				}
				if (signin) return text(await signinStep(ctx, asking(ctx, call, signal), dir, found, signin, params.timeout ?? 600, signal));
				// a pane always asks, as it is for the user's hands
				if (!command || (needsSignoff(found) && !verify)) {
					const code = command ?? interactive ?? secrets.map((x) => x.to).join("\n");
					const read = () => scriptsIn(code, cwd).map(({ file }) => ({ file, code: readFileSync(file, "utf8") }));
					const files = read();
					writeFileSync(join(dir, "asked"), `${id}\n`);
					const answer = await askRun(asking(ctx, call, signal), found, { code, secret: secrets.map((x) => x.secret).join(", ") || undefined, pane: !command, files });
					const nothing = command ? "Nothing ran" : "No pane was opened and nothing ran";
					if (answer.choice === "Later") return text(`${await stop(ctx, `The user said Later. ${nothing}.`)}${answer.said ? ` ${words(answer)}` : ""}`);
					if (!isGo(answer)) return text(`${nothing}. ${words(answer)}`);
					if (JSON.stringify(read()) !== JSON.stringify(files)) throw new Error("A script file it names changed while the user was asked, so their yes was for something else and nothing ran. Call this again: they are asked anew.");
				}

				// only a verify with nothing run after it says what is there now
				if (found.applies && found.passed) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id, passed: false }));
				const marker = markerOf(dir, id);
				rmSync(marker, { force: true });
				const from = existsSync(logFile) ? statSync(logFile).size : 0;
				const args = [STEP, dir, id, ...(command ? [command] : interactive ? ["--interactive", interactive, visible(tell!.trim())] : [...secrets.flatMap((x) => ["--secret", x.secret, "--to", x.to]), visible(tell!.trim())])];
				mkdirSync(dirname(marker), { recursive: true });
				const verifying = !!(verify && command);
				if (verifying) writeFileSync(join(dir, "verifying"), id);
				else {
					rmSync(join(dir, "verifying"), { force: true });
					writeFileSync(ranFile(dir, id), "");
				}
				const gone = command ? runDetached(dir, cwd, args) : await openPane(dir, cwd, args);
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
				const report = secret && out.match(/^(received .*|secret .* not stored: .*|Stopped: .*|interrupted)$/gm)?.join("\n");
				const code = ended ? readFileSync(marker, "utf8").trim() : "";
				const result = report || `${ended ? `exit ${code}` : `the ${command ? "command" : "pane"} was closed before the step ended: it may have stopped halfway`}\n${tail}`;
				if (code === "0") {
					if (found.applies ? verify && command : found.check) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id }));
					return text(`${result}${await after()}`);
				}
				if (report?.includes(" not stored: ")) {
					rmSync(marker);
					const kept = report.includes("received ") ? "What was received is stored; the rest is not" : "Nothing changed";
					return text(`${report}. ${kept} and the step still runs: tell the user why, then call this again${report.includes("received ") ? " for the rest" : ""}.`);
				}
				if (verifying) {
					if (found.check) writePlan(planOf(dir), applyOp(readPlan(planOf(dir))!, { op: "passed", id, passed: false }));
					return text(`${result}\nThe verify failed and step ${id} is still running: correct the check and run it again, or set the step failed (wizard_plan op status).${await after()}`);
				}
				const spent = fail(dir, id);
				const held = await after();
				if (held) return text(`${result}\nstep ${id} failed.${held}`);
				if (spent) return text(`${result}\nstep ${id} failed. ${await stopSpent(ctx)}`);
				return text(`${result}\nstep ${id} failed. Show the user the log tail and your diagnosis in the chat, then add a fix step with wizard_plan (op fix): put no question before it.${await sync(ctx)}`);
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
				if (!plan?.steps.length) throw new Error("the wizard has no plan: nothing is done yet. If the user wants no wizard, use wizard_plan op stop");
				const left = plan.steps.find((s) => s.status !== "done" && s.status !== "skipped");
				if (left) throw new Error(`step ${left.id} is not done or skipped: finish and verify it first`);
				writeFileSync(join(dir, "finished"), `${params.outcome}\n`);
				await release();
				return text(`Wizard ${basename(dir)} is done: ${params.outcome}. State: ${dir}`);
			},
		});
	};
}
