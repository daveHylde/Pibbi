/**
 * Wizard mode: `/wizard <goal>` (or the `wizard_start` tool) opens a herdr tab `wizard:<slug>` with a fresh pi
 * agent in wizard mode on the left at full height, the plan view at top right and the I/O shell at bottom right.
 * The state directory (see plan.ts) holds the brief, the plan and the pane ids.
 *
 * The wizard agent's session is the one started with `PIBBI_WIZARD_DIR` set (the tab's env): only it has the
 * `wizard_plan` tool, the only writer of the plan. The user approves the plan through that tool's confirm
 * dialog; until then {@link applyOp} lets no step start. It runs a step's commands with `wizard_run` (the `step.sh`
 * helper typed into the I/O shell, logged to `stage.log`, ended by a done marker) and ends with `wizard_done`, which
 * mails the caller and closes the tab: no other session closes a wizard pane.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { applyOp, newPlan, readPlan, renderPlan, slugify, stateDir, writePlan, type PlanOp } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const VIEW = fileURLToPath(new URL("./view.ts", import.meta.url));
const STEP = fileURLToPath(new URL("./step.sh", import.meta.url));
const MAIL = fileURLToPath(new URL("../../skills/pibbi/herr-nilsson/mail.sh", import.meta.url));
const TAIL_LINES = 40;
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const KICKOFF =
	"You are the wizard agent: this tab is yours, and the brief is attached. Wizard mode: first draft the whole plan with wizard_plan (op set) " +
	"and ask the user to approve it (op approve). Run nothing before the user approves. Then take the steps in order: set a step running, " +
	"run its agent commands with wizard_run (never read pane scrollback), run its verify with wizard_run too, and set it done only once the verify passes. " +
	"After the last verify, call wizard_done.";

async function herdr(exec: Exec, ...args: string[]): Promise<any> {
	const r = await exec("herdr", args, { timeout: 30000 });
	if (r.code !== 0) throw new Error(`herdr ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
	return r.stdout.trim() ? JSON.parse(r.stdout).result : {};
}

/** Creates the state directory and the wizard tab; returns what the caller is told. */
async function startWizard(exec: Exec, env: Env, cwd: string, goal: string, context?: string, caller?: string): Promise<string> {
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
	if (caller) writeFileSync(join(dir, "caller"), `${caller}\n`);

	const workspace = (await herdr(exec, "pane", "current")).pane.workspace_id;
	const tab = await herdr(exec, "tab", "create", "--workspace", workspace, "--cwd", cwd, "--label", `wizard:${slug}`, "--env", `PIBBI_WIZARD_DIR=${dir}`);
	const agent = tab.root_pane.pane_id;
	try {
		const split = async (pane: string, direction: string) => (await herdr(exec, "pane", "split", pane, "--direction", direction, "--cwd", cwd, "--no-focus")).pane.pane_id;
		const plan = await split(agent, "right");
		await herdr(exec, "pane", "run", plan, `${quote(process.execPath)} --no-warnings --experimental-strip-types ${quote(VIEW)} ${quote(planFile)}`);
		const io = await split(plan, "down");
		writeFileSync(join(dir, "panes.json"), `${JSON.stringify({ agent, plan, io, tab: tab.tab.tab_id })}\n`);
		await herdr(exec, "agent", "start", `wizard-${slug}`, "--kind", "pi", "--pane", agent, "--", `@${briefFile}`, KICKOFF);
	} catch (e) {
		await exec("herdr", ["tab", "close", tab.tab.tab_id], { timeout: 10000 });
		throw e;
	}
	return `Wizard tab wizard:${slug} is open. State directory: ${dir}`;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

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
	const start = async (cwd: string, goal: string, brief?: string, caller?: string) => startWizard(pi.exec.bind(pi), env, cwd, goal, brief, caller);

	pi.registerCommand("wizard", {
		description: "Open a wizard tab for a goal: /wizard <goal>",
		handler: async (args, ctx) => {
			const goal = args.trim();
			if (!goal) return ctx.ui.notify("Usage: /wizard <goal>", "error");
			try {
				ctx.ui.notify(await start(ctx.cwd, goal), "info");
			} catch (e) {
				ctx.ui.notify((e as Error).message, "error");
			}
		},
	});

	pi.registerTool({
		name: "wizard_start",
		label: "Start Wizard",
		description:
			"Open a wizard tab (wizard:<slug>) for a goal that needs the user's hands: a fresh pi agent in wizard mode, the plan view and an I/O shell. Put what the wizard needs to know in brief.",
		parameters: Type.Object({
			goal: Type.String({ description: "What the wizard should achieve" }),
			brief: Type.Optional(Type.String({ description: "Context for the wizard agent: what you know, what you need back" })),
			caller: Type.Optional(Type.String({ description: "Your herdr agent name: the wizard mails you `done: wizard <slug>` there when it finishes" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			return text(await start(ctx.cwd, params.goal, params.brief, params.caller));
		},
	});

	const dir = env.PIBBI_WIZARD_DIR;
	if (!dir) return;
	const planFile = join(dir, "plan.json");

	pi.registerTool({
		name: "wizard_plan",
		label: "Wizard Plan",
		description:
			"The wizard's plan, shown live in the plan pane. This is the only way to change it; invalid writes are rejected. " +
			"set: draft the whole plan (steps) before anything runs. approve: ask the user to approve it; no step can start before. " +
			"status: set a step's status (pending, running, done, failed, skipped). add: insert a step after another once approved, with an added reason.",
		parameters: Type.Object({
			op: Type.Union([Type.Literal("set"), Type.Literal("approve"), Type.Literal("status"), Type.Literal("add")]),
			steps: Type.Optional(Type.Array(Type.Object({ ...StepFields, added: Type.Optional(Type.String()) }), { description: "set: all steps, in order" })),
			id: Type.Optional(Type.String({ description: "status: the step id" })),
			status: Type.Optional(Type.String({ description: "status: the new status" })),
			after: Type.Optional(Type.String({ description: "add: the step id it follows" })),
			step: Type.Optional(Type.Object(StepFields, { description: "add: the new step" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const plan = readPlan(planFile) ?? newPlan("");
			const op = params as unknown as PlanOp;
			const next = applyOp(plan, op);
			if (op.op === "approve") {
				const ok = await ctx.ui.confirm("Approve the wizard plan?", renderPlan({ ...next, approved: undefined }));
				if (!ok) return text("The plan is not approved. Ask the user what to change, then redraft it with op set.");
			}
			writePlan(planFile, next);
			return text(renderPlan(next));
		},
	});

	const panes = () => JSON.parse(readFileSync(join(dir, "panes.json"), "utf8")) as { io: string; tab: string };
	const slug = basename(dir);
	const logFile = join(dir, "stage.log");

	pi.registerTool({
		name: "wizard_run",
		label: "Wizard Run",
		description:
			"Run one command of a running agent step in the I/O shell through the step helper and wait for it. The full output goes to the stage log; " +
			"you get the exit code and the log tail. Use it for a step's commands and for its verify; never read pane scrollback. " +
			"If it times out the step is still running: call it again with a longer timeout only for a new command, or read stage.log.",
		parameters: Type.Object({
			id: Type.String({ description: "The step id; the step must be running" }),
			command: Type.String({ description: "The shell command to run" }),
			timeout: Type.Optional(Type.Number({ description: "Seconds to wait for it (default 300)" })),
		}),
		async execute(_id, params, signal) {
			const found = readPlan(planFile)?.steps.find((s) => s.id === params.id);
			if (found?.status !== "running") throw new Error(`step ${params.id} is not running: set it running with wizard_plan first`);
			const marker = join(dir, "steps", `${params.id}.done`);
			rmSync(marker, { force: true });
			const from = existsSync(logFile) ? statSync(logFile).size : 0;
			await herdr(pi.exec.bind(pi), "pane", "run", panes().io, `bash ${quote(STEP)} ${quote(dir)} ${quote(params.id)} ${quote(params.command)}`);
			const deadline = Date.now() + (params.timeout ?? 300) * 1000;
			while (!existsSync(marker) && Date.now() < deadline && !signal?.aborted) await new Promise((r) => setTimeout(r, 100));
			const out = existsSync(logFile) ? readFileSync(logFile, "utf8").slice(from) : "";
			const tail = out.split("\n").slice(-TAIL_LINES).join("\n");
			if (!existsSync(marker)) return text(`timed out after ${params.timeout ?? 300}s: the command has not finished\n${tail}`);
			return text(`exit ${readFileSync(marker, "utf8").trim()}\n${tail}`);
		},
	});

	pi.registerTool({
		name: "wizard_done",
		label: "Wizard Done",
		description:
			"Call once, after the last step's verify passed and every step is done or skipped: mails the caller `done: wizard <slug>` with the outcome " +
			"and the state directory, then closes the wizard's tab. Only you close the wizard's panes.",
		parameters: Type.Object({ outcome: Type.String({ description: "One line: what was achieved" }) }),
		async execute(_id, params) {
			const open = readPlan(planFile)?.steps.find((s) => s.status !== "done" && s.status !== "skipped");
			if (open) throw new Error(`step ${open.id} is not done or skipped: finish and verify it first`);
			const callerFile = join(dir, "caller");
			const caller = existsSync(callerFile) ? readFileSync(callerFile, "utf8").trim() : "";
			if (caller) await pi.exec("bash", [MAIL, "send", caller, `done: wizard ${slug}: ${params.outcome}. State: ${dir}`], { timeout: 30000 });
			await pi.exec("herdr", ["tab", "close", panes().tab], { timeout: 10000 });
			return text(`Wizard ${slug} is done and its tab is closed. State: ${dir}`);
		},
	});
}
