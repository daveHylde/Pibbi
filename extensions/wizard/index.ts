/**
 * Wizard mode: `/wizard <goal>` (or the `wizard_start` tool) opens a herdr tab `wizard:<slug>` with a fresh pi
 * agent in wizard mode on the left at full height, the plan view at top right and the I/O shell at bottom right.
 * The state directory (see plan.ts) holds the brief, the plan and the pane ids.
 *
 * The wizard agent's session is the one started with `PIBBI_WIZARD_DIR` set (the tab's env): only it has the wizard
 * tools that write the plan (`wizard_plan`, and `wizard_run` marking a failure). The user approves the plan through that tool's confirm
 * dialog; until then {@link applyOp} lets no step start. It runs a step with `wizard_run` (the `step.sh` helper typed
 * into the I/O shell, logged to `stage.log`, ended by a done marker): a command, a human-action step the user answers
 * done or fail, or a secret step whose pasted value goes to its sink and never to the agent. A non-zero exit marks the
 * step failed, which stops the run (see plan.ts) until the user OKs, edits or aborts a fix step in a dialog; skipping
 * a step asks the user too. It ends with `wizard_done`, which mails the caller and closes the tab (when
 * that mail did not arrive, only at a second call, once the user has read the outcome): no other session closes the
 * pane of a wizard whose agent runs.
 *
 * The session claims the inbox `wizard-<slug>`, its agent name, so mail reaches it through nilsson-inbox, which holds
 * it while a step runs.
 *
 * `/wizard resume <slug>` rebuilds the tab from the state directory and starts a new wizard agent from the saved plan,
 * unless the wizard is finished or still open: the agent re-verifies the last done step first (see plan.ts's `resume`).
 * The wizard belongs to a session in charge of it, its `caller`: the session that called `wizard_start`, or the one
 * `/wizard` was typed in, which gets an agent name when it has none. A `/wizard resume` leaves it with the session it has
 * while that one runs. It is mailed `failed: wizard <slug> …` when a step fails, and can reopen the wizard, or
 * take one over whose session is gone, with `wizard_start`'s `resume`; that also replaces a tab whose agent has exited.
 * `/wizard list` shows the unfinished wizards. An abort at a failed step mails the caller `aborted: wizard <slug> …`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { mailRoot, take } from "../nilsson-inbox.ts";
import { applyOp, newPlan, readPlan, refuseMasterPassword, renderPlan, runningStep, slugify, stateDir, unansweredFailure, writePlan, type Plan, type PlanOp, type StepInput } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const VIEW = fileURLToPath(new URL("./view.ts", import.meta.url));
const STEP = fileURLToPath(new URL("./step.sh", import.meta.url));
const MAIL = fileURLToPath(new URL("../../skills/pibbi/herr-nilsson/mail.sh", import.meta.url));
const SKILL = fileURLToPath(new URL("../../skills/engineering/wizard/SKILL.md", import.meta.url));
const TAIL_LINES = 40;
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const KICKOFF =
	"You are the wizard agent: this tab is yours. Wizard mode: first draft the whole plan with wizard_plan (op set) " +
	"and ask the user to approve it (op approve). Run nothing before the user approves. Then take the steps in order: set a step running, " +
	"run its agent commands with wizard_run (never read pane scrollback), let the user act through wizard_run too (human: an instruction they answer " +
	"done or fail; secret and to: a value they paste; never ask for a secret in this chat), run its verify with wizard_run, and set it done only once the verify passes. " +
	"After the last verify, call wizard_done. Write verify commands so that exit 0 means passed. A non-zero exit marks the step ✘ itself; " +
	"a verify that exits 0 but shows it did not work you set failed. A failed step stops the run: never retry, work around or skip it. " +
	"Show the log tail and your diagnosis here, then propose a fix step (id like 3a, with its added reason) with wizard_plan (op fix), which asks the user. " +
	"Once the fix step is done, set the failed step running again and verify it.";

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

/** Creates the state directory and the wizard tab; returns what the caller is told. */
async function startWizard(exec: Exec, env: Env, cwd: string, goal: string, context: string | undefined, caller: string): Promise<string> {
	if (!env.HERDR_ENV) throw new Error("A wizard needs herdr: start pi inside herdr to open the wizard tab.");
	const base = slugify(goal) || "wizard";
	let slug = base;
	for (let n = 2; existsSync(stateDir(slug, env)); n++) slug = `${base}-${n}`;
	const dir = stateDir(slug, env);
	const planFile = join(dir, "plan.json");
	mkdirSync(dir, { recursive: true });
	const briefFile = join(dir, "brief.md");
	writeFileSync(briefFile, `# Wizard brief\n\nGoal: ${goal}\n\n${context?.trim() ?? ""}\n`);
	writePlan(planFile, newPlan(goal));
	writeFileSync(join(dir, "cwd"), `${cwd}\n`);
	writeFileSync(join(dir, "caller"), `${caller}\n`);

	await opening(dir, () => openTab(exec, dir, cwd, KICKOFF));
	return `Wizard tab wizard:${slug} is open. State directory: ${dir}`;
}

/** The plan pane's command. The packaged pi is a compiled bun binary: BUN_BE_BUN makes it run a script instead of starting pi. */
export function viewCommand(planFile: string, runtime = process.execPath, bun = Boolean(process.versions.bun)): string {
	const run = bun ? `BUN_BE_BUN=1 ${quote(runtime)}` : `${quote(runtime)} --no-warnings --experimental-strip-types`;
	return `${run} ${quote(VIEW)} ${quote(planFile)}`;
}

/**
 * Runs `open`, which looks for the wizard's tab and may open one, for one session at a time: until its agent has
 * started, a new tab looks like one whose agent has exited.
 */
async function opening<T>(dir: string, open: () => Promise<T>): Promise<T> {
	const marker = join(dir, "opening");
	const held = statSync(marker, { throwIfNoEntry: false });
	// older than any opening takes (its herdr calls time out): left by a session that died
	if (held && Date.now() - held.mtimeMs >= 180_000) rmSync(marker, { force: true });
	try {
		writeFileSync(marker, "", { flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		throw new Error(`Wizard ${basename(dir)}'s tab is being opened right now: try again in a minute.`);
	}
	try {
		return await open();
	} finally {
		rmSync(marker, { force: true });
	}
}

/** Opens the wizard's tab with its three panes and starts its agent on the brief, the wizard skill, `files` and `prompt`; closes the tab when any of that fails. */
async function openTab(exec: Exec, dir: string, cwd: string, prompt: string, files: string[] = []): Promise<void> {
	const slug = basename(dir);
	const planFile = join(dir, "plan.json");
	const workspace = (await herdr(exec, "pane", "current")).pane.workspace_id;
	const tab = await herdr(exec, "tab", "create", "--workspace", workspace, "--cwd", cwd, "--label", `wizard:${slug}`, "--env", `PIBBI_WIZARD_DIR=${dir}`);
	const agent = tab.root_pane.pane_id;
	try {
		const split = async (pane: string, direction: string) => (await herdr(exec, "pane", "split", pane, "--direction", direction, "--cwd", cwd, "--no-focus")).pane.pane_id;
		const plan = await split(agent, "right");
		await herdr(exec, "pane", "run", plan, viewCommand(planFile));
		const io = await split(plan, "down");
		writeFileSync(join(dir, "panes.json"), `${JSON.stringify({ agent, plan, io, tab: tab.tab.tab_id })}\n`);
		// `agent start` returns once the agent is idle: started with a prompt, only after its whole first turn.
		// The flag keeps the MCP approval dialog of a trusted project from swallowing the prompt.
		await herdr(exec, "agent", "start", `wizard-${slug}`, "--kind", "pi", "--pane", agent, "--", "--mcp-project-servers", "allow");
		await herdr(exec, "agent", "prompt", `wizard-${slug}`, `Read ${[join(dir, "brief.md"), SKILL, ...files].join(" and ")} first. ${prompt}`);
	} catch (e) {
		await exec("herdr", ["tab", "close", tab.tab.tab_id], { timeout: 10000 });
		throw e;
	}
}

type Agent = { name?: string; pane_id?: string; tab_id?: string };
const listAgents = async (exec: Exec): Promise<Agent[]> => (await herdr(exec, "agent", "list")).agents ?? [];

/** Asks herdr which wizards are open: where wizard `slug`'s tab or agent is, or undefined when neither lives. */
async function liveTabs(exec: Exec): Promise<{ at: (slug: string) => string | undefined; agents: Agent[] }> {
	const tabs: { label?: string; tab_id: string }[] = (await herdr(exec, "tab", "list")).tabs;
	const agents = await listAgents(exec);
	const at = (slug: string) => {
		// the agent's name outlasts a renamed tab; a numbered label ("[3] wizard:x") is still the wizard's tab
		const tab = tabs.find((t) => t.label?.replace(/^\[\d+\] /, "") === `wizard:${slug}`);
		const agent = agents.find((a) => a.name === `wizard-${slug}`);
		return tab || agent ? `wizard:${slug}${tab || agent?.tab_id ? ` (${tab?.tab_id ?? agent?.tab_id})` : ""}` : undefined;
	};
	return { at, agents };
}

/** Refuses a session in charge that herdr does not know as a running agent: its mail would reach nobody. */
function requireRunning(agents: Agent[], caller: string): void {
	if (!agents.some((a) => a.name === caller)) throw new Error(`no running agent is named "${caller}": give your own herdr agent name as caller (see herdr agent list; herdr agent rename $HERDR_PANE_ID <name> gives you one)`);
}

/** This session's herdr agent name; one without a name gets `owner-<slug>`, so that it can be in charge and be mailed. */
async function ownName(exec: Exec, env: Env, agents: Agent[], slug: string): Promise<string> {
	const pane = env.HERDR_PANE_ID;
	if (!pane) throw new Error("A wizard needs a session in charge of it, and herdr does not know this one (HERDR_PANE_ID is not set).");
	const name = agents.find((a) => a.pane_id === pane)?.name;
	if (name) return name;
	let own = `owner-${slug}`;
	for (let n = 2; agents.some((a) => a.name === own); n++) own = `owner-${slug}-${n}`;
	await herdr(exec, "agent", "rename", pane, own);
	return own;
}

function resumePrompt(dir: string, plan: Plan): string {
	const lines = [KICKOFF, `You are resuming this wizard after an interruption: plan.json is its plan and ${join(dir, "stage.log")} holds what ran.`];
	if (!plan.approved) lines.push("The plan is still a draft: show it and ask the user to approve it (op approve), drafting it first if it is empty.");
	else {
		const again = plan.steps.find((s) => s.status === "running");
		if (again) lines.push(`Do not redraft or re-approve. First re-verify step ${again.id}: it is set running; run its verify with wizard_run and set it done only once it passes. Nothing else runs before that.`);
		for (const s of plan.steps.filter((s) => s.check === "cut-off"))
			lines.push(`Step ${s.id} was cut off: its command may have finished, failed or stopped halfway. When its turn comes, set it running and run its verify before anything else of it.`);
		const failed = unansweredFailure(plan);
		if (failed) lines.push(`Step ${failed.id} failed and has no fix step: after the re-verify, show its log tail and diagnosis and propose one (op fix).`);
		lines.push("Then continue at the first step that is not done.");
	}
	return lines.join(" ");
}

/**
 * Rebuilds the tab of an unfinished wizard that is not open and restarts its agent; returns what the user is told.
 * `caller`, a session, takes charge of it: of an open one without touching its tab, unless the wizard agent in it has
 * exited; then the tab is replaced. Without one (the user's command) it stays with the session it has, or, when that one
 * is gone, goes to this session.
 */
async function resumeWizard(exec: Exec, env: Env, cwd: string, slug: string, caller?: string): Promise<string> {
	const dir = stateDir(slug, env);
	if (!/^[a-z0-9-]+$/.test(slug) || !existsSync(join(dir, "plan.json"))) throw new Error(`There is no wizard "${slug}": see /wizard list.`);
	return opening(dir, () => reopen(exec, env, cwd, slug, caller));
}

async function reopen(exec: Exec, env: Env, cwd: string, slug: string, caller?: string): Promise<string> {
	const dir = stateDir(slug, env);
	const planFile = join(dir, "plan.json");
	if (existsSync(join(dir, "finished"))) throw new Error(`Wizard ${slug} is finished (${readFileSync(join(dir, "finished"), "utf8").trim()}). State: ${dir}`);
	let plan: Plan;
	try {
		plan = readPlan(planFile)!;
		if (!Array.isArray(plan.steps)) throw new Error("no steps");
	} catch (e) {
		throw new Error(`Wizard ${slug}'s plan is unreadable (${(e as Error).message}): ${planFile}`);
	}
	if (!env.HERDR_ENV) throw new Error("A wizard needs herdr: start pi inside herdr to open the wizard tab.");
	const live = await liveTabs(exec);
	const open = live.at(slug);
	const callerFile = join(dir, "caller");
	const take = (name: string) => writeFileSync(callerFile, `${name}\n`);
	if (caller) {
		requireRunning(live.agents, caller);
		if (open) {
			// its plan pane is an agent to herdr too, so only the wizard agent's own name or pane counts
			const panes = existsSync(join(dir, "panes.json")) ? JSON.parse(readFileSync(join(dir, "panes.json"), "utf8")) : {};
			if (live.agents.some((a) => a.name === `wizard-${slug}` || (a.pane_id && a.pane_id === panes.agent))) {
				take(caller);
				return `Wizard ${slug} is open in tab ${open}, and you are in charge of it now. Reach its agent with mail to wizard-${slug}. State directory: ${dir}`;
			}
			const busy = runningStep(dir);
			if (busy) throw new Error(`Wizard ${slug}'s agent has exited, but step ${busy} still runs in the I/O shell of tab ${open}: resume again once ${join(dir, "stage.log")} shows its end.`);
			await herdr(exec, "tab", "close", /\((.+)\)$/.exec(open)![1]);
		}
		take(caller);
	} else if (open) throw new Error(`Wizard ${slug} is already open in tab ${open}: switch to it. If its agent has exited, close that tab and resume again.`);
	else {
		const owner = existsSync(callerFile) ? readFileSync(callerFile, "utf8").trim() : "";
		if (!live.agents.some((a) => a.name && a.name === owner)) take(await ownName(exec, env, live.agents, slug));
	}

	if (plan.approved) {
		plan = applyOp(plan, { op: "resume" });
		// its earlier run's marker must not be read as this verify's end
		const again = plan.steps.find((s) => s.status === "running");
		if (again) rmSync(join(dir, "steps", `${again.id}.done`), { force: true });
		writePlan(planFile, plan);
	}
	const saved = join(dir, "cwd");
	const from = existsSync(saved) ? readFileSync(saved, "utf8").trim() : "";
	await openTab(exec, dir, from && existsSync(from) ? from : cwd, resumePrompt(dir, plan), [planFile]);
	return `Wizard tab wizard:${slug} is open again. State directory: ${dir}`;
}

/** The unfinished wizards, one line each: slug, steps done, running or resumable, goal. */
async function listWizards(exec: Exec, env: Env): Promise<string> {
	const root = dirname(stateDir("_", env));
	const slugs = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
	const live = await liveTabs(exec).catch(() => undefined);
	const lines: string[] = [];
	for (const slug of slugs) {
		const dir = stateDir(slug, env);
		if (existsSync(join(dir, "finished"))) continue;
		try {
			const plan = readPlan(join(dir, "plan.json"))!;
			const done = plan.steps.filter((s) => s.status === "done").length;
			const state = !live ? "unknown (herdr did not answer)" : live.at(slug) ? "running" : "resumable";
			lines.push(`${slug}  ${done}/${plan.steps.length}  ${state}  ${plan.goal.replace(/\s+/g, " ")}`);
		} catch {
			lines.push(`${slug}  unreadable state: ${dir}`);
		}
	}
	return lines.join("\n") || "No running or resumable wizards.";
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

const EDITABLE = ["title", "actor", "why", "verify", "risk", "added"] as const;

/** A step as the user edits it: one `field: value` per line; a line without a field continues the one before. */
const toLines = (step: StepInput) => EDITABLE.map((f) => `${f}: ${step[f] ?? ""}`).join("\n");

function fromLines(edited: string, step: StepInput): StepInput {
	const fields: Record<string, string> = {};
	let field = "";
	for (const line of edited.split("\n")) {
		const hit = /^(title|actor|why|verify|risk|added): ?(.*)$/.exec(line);
		if (hit) fields[(field = hit[1])] = hit[2];
		else if (field) fields[field] += `\n${line}`;
	}
	return { ...fields, id: step.id } as StepInput;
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
	actor: Type.Union([Type.Literal("you"), Type.Literal("agent")], { description: "you: the user acts; agent: the wizard agent acts" }),
	why: Type.String({ description: "Why this step is needed" }),
	verify: Type.String({ description: "How the agent verifies it worked" }),
	risk: Type.String({ description: "What it touches or risks" }),
	added: Type.Optional(Type.String({ description: "Why the step was added after approval" })),
};

export default function wizard(pi: ExtensionAPI, env: Env = process.env): void {
	const exec: Exec = pi.exec.bind(pi);
	const needHerdr = () => {
		if (!env.HERDR_ENV) throw new Error("A wizard needs herdr: start pi inside herdr to open the wizard tab.");
	};
	const startHere = async (cwd: string, goal: string) => {
		needHerdr();
		return startWizard(exec, env, cwd, goal, undefined, await ownName(exec, env, await listAgents(exec), slugify(goal) || "wizard"));
	};

	pi.registerCommand("wizard", {
		description: "Open a wizard tab for a goal: /wizard <goal>; /wizard list; /wizard resume <slug>",
		handler: async (args, ctx) => {
			const goal = args.trim();
			// a goal that starts with "resume" or "list" has more words than these
			const resume = /^resume(?:\s+(\S+))?$/.exec(goal);
			if (!goal || (resume && !resume[1])) return ctx.ui.notify("Usage: /wizard <goal> | list | resume <slug>", "error");
			try {
				const run = goal === "list" ? listWizards(exec, env) : resume ? resumeWizard(exec, env, ctx.cwd, resume[1]) : startHere(ctx.cwd, goal);
				ctx.ui.notify(await run, "info");
			} catch (e) {
				ctx.ui.notify((e as Error).message, "error");
			}
		},
	});

	pi.registerTool({
		name: "wizard_start",
		label: "Start Wizard",
		description:
			"Open a wizard tab (wizard:<slug>) for a goal that needs the user's hands: a fresh pi agent in wizard mode, the plan view and an I/O shell. Put what the wizard needs to know in brief. " +
			"You are in charge of it: check every assumption you can first, and act on its `failed:` mail. " +
			"With resume instead of goal: take charge of an unfinished wizard; its tab is reopened when it is gone, and closed and replaced when its agent has exited.",
		parameters: Type.Object({
			goal: Type.Optional(Type.String({ description: "What the wizard should achieve; needed unless resume is given" })),
			resume: Type.Optional(Type.String({ description: "The slug of an unfinished wizard to reopen or take charge of" })),
			brief: Type.Optional(Type.String({ description: "Context for the wizard agent: what you know, what you need back" })),
			caller: Type.String({ minLength: 1, description: "Your herdr agent name: you are in charge of the wizard, and it mails you there when a step fails, it is aborted or it finishes" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const caller = params.caller?.trim();
			if (!caller) throw new Error("give caller, your herdr agent name: a wizard belongs to a running session in charge of it");
			if (!params.goal === !params.resume) throw new Error("give either goal or resume");
			if (params.resume) return text(await resumeWizard(exec, env, ctx.cwd, params.resume, caller));
			needHerdr();
			requireRunning(await listAgents(exec), caller);
			return text(await startWizard(exec, env, ctx.cwd, params.goal!, params.brief, caller));
		},
	});

	const dir = env.PIBBI_WIZARD_DIR;
	if (!dir) return;
	const planFile = join(dir, "plan.json");
	const slug = basename(dir);
	const box = () => join(mailRoot(env), `wizard-${slug}`);

	pi.on("session_start", async (_e, ctx) => {
		if (env.HERDR_PANE_ID && ctx.hasUI) await pi.exec("bash", [MAIL, "claim", `wizard-${slug}`], { timeout: 10000 });
	});

	/** Mails the session in charge of the wizard; returns what the wizard agent must tell the user when it got nothing. */
	const tellCaller = async (message: string): Promise<string> => {
		const file = join(dir, "caller");
		const caller = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
		const sent = caller ? await exec("bash", [MAIL, "send", caller, message], { timeout: 30000 }) : undefined;
		// an inbox outlives its session, so a mail that was delivered may still have no reader
		const gone = sent?.code === 0 && (await listAgents(exec).catch(() => undefined))?.every((a) => a.name !== caller);
		if (sent?.code === 0 && !gone) return "";
		const why = !sent ? "it has none" : gone ? `${caller} is no longer running` : `${caller} got no mail (${(sent.stderr || sent.stdout).trim() || `exit ${sent.code}`})`;
		return `\nThe session in charge of this wizard does not know this: ${why}. Tell the user so. Unsent: ${message}`;
	};

	const markerOf = (id: string) => join(dir, "steps", `${id}.done`);
	const tellFailed = (id: string) => {
		const title = readPlan(planFile)!.steps.find((s) => s.id === id)!.title;
		return tellCaller(`failed: wizard ${slug} at step ${id} (${title}). State: ${dir}. Find the cause in stage.log, fix what you can outside the wizard, then mail wizard-${slug} what you changed`);
	};
	const fail = async (id: string): Promise<string> => {
		writePlan(planFile, applyOp(readPlan(planFile)!, { op: "status", id, status: "failed" }));
		return tellFailed(id);
	};
	/** Marks a step failed whose helper ended non-zero with no wizard_run waiting for it (a timeout, say). Stops the call with {@link tellCaller}'s note, if it has one. */
	const settle = async (): Promise<void> => {
		const step = readPlan(planFile)?.steps.find((s) => s.status === "running");
		if (!step || runningStep(dir) === step.id || !existsSync(markerOf(step.id))) return;
		if (readFileSync(markerOf(step.id), "utf8").trim() !== "0") {
			const untold = await fail(step.id);
			if (untold) throw new Error(`step ${step.id} has failed meanwhile (see stage.log).${untold}`);
		}
	};

	pi.registerTool({
		name: "wizard_plan",
		label: "Wizard Plan",
		description:
			"The wizard's plan, shown live in the plan pane. This is the only way to change it; invalid writes are rejected. " +
			"set: draft the whole plan (steps) before anything runs. approve: ask the user to approve it; no step can start before. " +
			"status: set a step's status (pending, running, done, failed, skipped; skipped asks the user). add: insert a step after another once approved, with an added reason. " +
			"fix: after a step failed, propose the step that fixes it (after: the failed id); the user OKs, edits or aborts it. " +
			"While a step is failed nothing else runs; once its fix step is done, set it running again.",
		parameters: Type.Object({
			op: Type.Union([Type.Literal("set"), Type.Literal("approve"), Type.Literal("status"), Type.Literal("add"), Type.Literal("fix")]),
			steps: Type.Optional(Type.Array(Type.Object({ ...StepFields, added: Type.Optional(Type.String()) }), { description: "set: all steps, in order" })),
			id: Type.Optional(Type.String({ description: "status: the step id" })),
			status: Type.Optional(Type.String({ description: "status: the new status" })),
			after: Type.Optional(Type.String({ description: "add: the step id it follows; fix: the failed step" })),
			step: Type.Optional(Type.Object(StepFields, { description: "add, fix: the new step" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			await settle();
			const plan = readPlan(planFile) ?? newPlan("");
			const op = params as unknown as PlanOp;
			if (op.op === "status" && runningStep(dir) === op.id) throw new Error(`step ${op.id} is still running in the I/O shell: wait for its end in stage.log`);
			if (op.op === "fix") {
				const answer = await askFix(ctx, planFile, op.after, op.step);
				const untold = answer === "abort" ? await tellCaller(`aborted: wizard ${slug} at step ${op.after}, not finished: the user stopped it. State: ${dir}. Fix the cause, then mail wizard-${slug} what you changed; if its tab is gone, reopen it with wizard_start resume: ${slug}`) : "";
				if (answer === "abort") return text("The user aborted. Stop here: run nothing and propose nothing until they ask, or until the session in charge mails you that it fixed the cause: then propose the fix step. The tab, the state and the log stay as they are." + untold);
				if (!answer) return text("No answer: the fix step is not added and nothing runs. Ask the user how to go on.");
				writePlan(planFile, answer);
				return text(renderPlan(answer));
			}
			let next = applyOp(plan, op);
			if (op.op === "status" && op.status === "skipped") {
				const ok = await ctx.ui.confirm(`Skip wizard step ${op.id}?`, renderPlan(next));
				if (!ok) return text(`Step ${op.id} is not skipped: the user said no.`);
				next = applyOp(readPlan(planFile)!, op);
			}
			if (op.op === "approve") {
				const ok = await ctx.ui.confirm("Approve the wizard plan?", renderPlan({ ...next, approved: undefined }));
				if (!ok) return text("The plan is not approved. Ask the user what to change, then redraft it with op set.");
			}
			// an earlier run's marker must not be taken for this one's end (see settle)
			if (op.op === "status" && op.status === "running") rmSync(markerOf(op.id), { force: true });
			writePlan(planFile, next);
			let untold = "";
			if (op.op === "status" && op.status === "failed" && plan.steps.find((s) => s.id === op.id)?.status !== "failed") untold = await tellFailed(op.id);
			return text(renderPlan(next) + untold);
		},
	});

	const panes = () => JSON.parse(readFileSync(join(dir, "panes.json"), "utf8")) as { io: string; tab: string };
	const logFile = join(dir, "stage.log");

	pi.registerTool({
		name: "wizard_run",
		label: "Wizard Run",
		description:
			"Run one thing for a running step in the I/O shell through the step helper and wait for it. Give exactly one of command, human or secret. " +
			"command: a shell command (the step's own, or its verify); the full output goes to the stage log and you get the exit code and the log tail. " +
			"Interactive commands (gh auth login, sudo, ykman) work: the user types in the I/O shell, and what they type at a no-echo prompt is not logged. " +
			"human: an instruction for something only the user can do; waits for their done (exit 0) or fail (exit 1). " +
			"secret with to: the user pastes a value at a no-echo prompt and it is fed to the sink `to` on stdin, without a newline: a command " +
			"(`gh secret set NAME`, `pass insert -m path`) whose output is discarded, or env:<file> to set <secret>=… in a 0600 env file. " +
			"You get only 'received <name>, <n> chars, sink exit <code>'; verify without printing the value. Never read pane scrollback. " +
			"human and secret wait as long as the user takes. While a step is still waiting, nothing else can be run: read stage.log for its result. " +
			"Anything that opens the password manager or asks for its master password is refused. " +
			"A non-zero exit (a timeout is none) marks the step failed and stops the run: see wizard_plan op fix.",
		parameters: Type.Object({
			id: Type.String({ description: "The step id; the step must be running" }),
			command: Type.Optional(Type.String({ description: "The shell command to run" })),
			human: Type.Optional(Type.String({ description: "What the user must do, shown in the I/O shell" })),
			secret: Type.Optional(Type.String({ description: "The secret's name (the variable name for an env file), never its value" })),
			to: Type.Optional(Type.String({ description: "secret: the sink, a command reading stdin or env:<file>" })),
			timeout: Type.Optional(Type.Number({ description: "command: seconds to wait for it (default 300)" })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const { command, human, secret, to } = params;
			if ([command, human, secret].filter(Boolean).length !== 1 || !secret !== !to) throw new Error("give exactly one of command, human or secret (secret with its sink in to)");
			for (const [where, value] of Object.entries({ command, human, secret, to })) {
				if (!value) continue;
				refuseMasterPassword(value, where);
				if (where === "command" || where === "to") for (const { file, code } of scriptsIn(value, ctx.cwd)) refuseMasterPassword(code, file);
			}
			await settle();
			const plan = readPlan(planFile);
			const failed = plan && unansweredFailure(plan);
			const found = plan?.steps.find((s) => s.id === params.id);
			// the one thing a failure does not stop: the re-verify a resume asks for first
			if (failed && found?.check !== "reverify") throw new Error(`step ${failed.id} failed: nothing runs until the user has answered on a fix step (wizard_plan op fix)`);
			if (found?.status !== "running") throw new Error(`step ${params.id} is not running: set it running with wizard_plan first`);
			if (found.check && secret) throw new Error(`step ${params.id} must pass its verify first: run it with command or human`);
			const busy = runningStep(dir);
			if (busy) throw new Error(`step ${busy} is still running in the I/O shell: wait for its end in stage.log before running anything else`);
			const marker = markerOf(params.id);
			rmSync(marker, { force: true });
			const from = existsSync(logFile) ? statSync(logFile).size : 0;
			const args = command ? [command] : human ? ["--human", human] : ["--secret", secret!, "--to", to!];
			const typed = args.map((a) => (a === "--human" || a === "--secret" || a === "--to" ? a : quote(a))).join(" ");
			await herdr(pi.exec.bind(pi), "pane", "run", panes().io, `bash ${quote(STEP)} ${quote(dir)} ${quote(params.id)} ${typed}`);
			// the user takes as long as they take: only a command times out
			const limit = command ? (params.timeout ?? 300) : Infinity;
			const deadline = Date.now() + limit * 1000;
			// step.sh writes the marker just before it stops counting as running: returning in between would get the agent's
			// next call refused with "still running", so past the marker the deadline no longer counts
			let ended = false;
			for (;;) {
				const marked = existsSync(marker);
				ended = marked && runningStep(dir) !== params.id;
				if (ended || signal?.aborted || (!marked && Date.now() >= deadline)) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			// sliced as bytes: `from` is a file size
			const out = existsSync(logFile) ? readFileSync(logFile).subarray(from).toString("utf8") : "";
			const tail = out.split("\n").slice(-TAIL_LINES).join("\n");
			if (!ended) {
				const why = signal?.aborted ? "stopped waiting" : `timed out after ${limit}s`;
				return text(`${why}: the step has not finished and is still in the I/O shell; its result will be in stage.log and steps/${params.id}.done\n${tail}`);
			}
			const report = secret && out.match(/^(received .*|secret .* not stored: .*|interrupted)$/m)?.[0];
			const code = readFileSync(marker, "utf8").trim();
			const result = report || `exit ${code}\n${tail}`;
			if (code === "0") {
				if (found.check) writePlan(planFile, applyOp(readPlan(planFile)!, { op: "passed", id: params.id }));
				return text(result);
			}
			const untold = await fail(params.id);
			return text(`${result}\nstep ${params.id} failed (✘). Stop: show the user the log tail and your diagnosis, then propose a fix step with wizard_plan (op fix).${untold}`);
		},
	});

	let doneUntold = false; // the user has been told that the session in charge did not get the `done:`
	pi.registerTool({
		name: "wizard_done",
		label: "Wizard Done",
		description:
			"Call after the last step's verify passed and every step is done or skipped: mails the caller `done: wizard <slug>` with the outcome " +
			"and the state directory, then closes the wizard's tab. When it answers that the tab is not closed, do what it says and call it again. Only you close the wizard's panes.",
		parameters: Type.Object({ outcome: Type.String({ description: "One line: what was achieved" }) }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			await settle();
			const open = readPlan(planFile)?.steps.find((s) => s.status !== "done" && s.status !== "skipped");
			if (open) throw new Error(`step ${open.id} is not done or skipped: finish and verify it first`);
			// held or queued mail would die with the tab
			if (ctx.hasPendingMessages()) return text("The tab is not closed: you have queued messages. End your turn, handle them, then call wizard_done again.");
			const pane = join(box(), "pane");
			const claim = env.HERDR_PANE_ID && existsSync(pane) ? readFileSync(pane, "utf8") : undefined;
			if (claim !== undefined) {
				// given up first, so nothing lands after the last look: later senders find the wizard gone
				rmSync(pane);
				const mail = take(box());
				if (mail.length) {
					writeFileSync(pane, claim);
					return text(`The tab is not closed: this mail arrived. Handle it, then call wizard_done again.\n\n${mail.join("\n\n")}`);
				}
			}
			const untold = await tellCaller(`done: wizard ${slug}: ${params.outcome}. State: ${dir}`);
			if (untold && !doneUntold) {
				doneUntold = true;
				if (claim !== undefined) writeFileSync(pane, claim);
				return text(`The tab is not closed.${untold}\nOnce the user has read it, call wizard_done again: it then closes the tab in any case.`);
			}
			writeFileSync(join(dir, "finished"), `${params.outcome}\n`);
			await exec("herdr", ["tab", "close", panes().tab], { timeout: 10000 });
			return text(`Wizard ${slug} is done and its tab is closed. State: ${dir}`);
		},
	});
}
