/**
 * Wizard mode: `/wizard <goal>` (or the `wizard_start` tool) opens a herdr tab `wizard:<slug>` with a fresh pi
 * agent in wizard mode on the left at full height, the plan view at top right and the I/O shell at bottom right.
 * The state directory (see plan.ts) holds the brief, the plan and the pane ids.
 *
 * The wizard agent's session is the one started with `PIBBI_WIZARD_DIR` set (the tab's env): only it has the
 * `wizard_plan` tool, the only writer of the plan. The user approves the plan through that tool's confirm
 * dialog; until then {@link applyOp} lets no step start. It runs a step with `wizard_run` (the `step.sh` helper typed
 * into the I/O shell, logged to `stage.log`, ended by a done marker): a command, a human-action step the user answers
 * done or fail, or a secret step whose pasted value goes to its sink and never to the agent. It ends with
 * `wizard_done`, which mails the caller and closes the tab: no other session closes a wizard pane.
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
	"run its agent commands with wizard_run (never read pane scrollback), let the user act through wizard_run too (human: an instruction they answer " +
	"done or fail; secret and to: a value they paste; never ask for a secret in this chat), run its verify with wizard_run, and set it done only once the verify passes. " +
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

/** The step a helper in the I/O shell is still running (see step.sh's `running` file), if its process lives. */
function runningStep(dir: string): string | undefined {
	try {
		const [id, pid] = readFileSync(join(dir, "running"), "utf8").trim().split(" ");
		process.kill(Number(pid), 0);
		return id;
	} catch {
		return undefined;
	}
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
			"Run one thing for a running step in the I/O shell through the step helper and wait for it. Give exactly one of command, human or secret. " +
			"command: a shell command (the step's own, or its verify); the full output goes to the stage log and you get the exit code and the log tail. " +
			"Interactive commands (gh auth login, sudo, ykman) work: the user types in the I/O shell, and what they type at a no-echo prompt is not logged. " +
			"human: an instruction for something only the user can do; waits for their done (exit 0) or fail (exit 1). " +
			"secret with to: the user pastes a value at a no-echo prompt and it is fed to the sink `to` on stdin, without a newline: a command " +
			"(`gh secret set NAME`, `pass insert -m path`) whose output is discarded, or env:<file> to set <secret>=… in a 0600 env file. " +
			"You get only 'received <name>, <n> chars, sink exit <code>'; verify without printing the value. Never read pane scrollback. " +
			"human and secret wait as long as the user takes. While a step is still waiting, nothing else can be run: read stage.log for its result.",
		parameters: Type.Object({
			id: Type.String({ description: "The step id; the step must be running" }),
			command: Type.Optional(Type.String({ description: "The shell command to run" })),
			human: Type.Optional(Type.String({ description: "What the user must do, shown in the I/O shell" })),
			secret: Type.Optional(Type.String({ description: "The secret's name (the variable name for an env file), never its value" })),
			to: Type.Optional(Type.String({ description: "secret: the sink, a command reading stdin or env:<file>" })),
			timeout: Type.Optional(Type.Number({ description: "command: seconds to wait for it (default 300)" })),
		}),
		async execute(_id, params, signal) {
			const { command, human, secret, to } = params;
			if ([command, human, secret].filter(Boolean).length !== 1 || !secret !== !to) throw new Error("give exactly one of command, human or secret (secret with its sink in to)");
			const found = readPlan(planFile)?.steps.find((s) => s.id === params.id);
			if (found?.status !== "running") throw new Error(`step ${params.id} is not running: set it running with wizard_plan first`);
			const busy = runningStep(dir);
			if (busy) throw new Error(`step ${busy} is still running in the I/O shell: wait for its end in stage.log before running anything else`);
			const marker = join(dir, "steps", `${params.id}.done`);
			rmSync(marker, { force: true });
			const from = existsSync(logFile) ? statSync(logFile).size : 0;
			const args = command ? [command] : human ? ["--human", human] : ["--secret", secret!, "--to", to!];
			const typed = args.map((a) => (a === "--human" || a === "--secret" || a === "--to" ? a : quote(a))).join(" ");
			await herdr(pi.exec.bind(pi), "pane", "run", panes().io, `bash ${quote(STEP)} ${quote(dir)} ${quote(params.id)} ${typed}`);
			// the user takes as long as they take: only a command times out
			const limit = command ? (params.timeout ?? 300) : Infinity;
			const deadline = Date.now() + limit * 1000;
			while (!existsSync(marker) && Date.now() < deadline && !signal?.aborted) await new Promise((r) => setTimeout(r, 100));
			// sliced as bytes: `from` is a file size
			const out = existsSync(logFile) ? readFileSync(logFile).subarray(from).toString("utf8") : "";
			const tail = out.split("\n").slice(-TAIL_LINES).join("\n");
			if (!existsSync(marker)) {
				const why = signal?.aborted ? "stopped waiting" : `timed out after ${limit}s`;
				return text(`${why}: the step has not finished and is still in the I/O shell; its result will be in stage.log and steps/${params.id}.done\n${tail}`);
			}
			const report = secret && out.match(/^(received .*|secret .* not stored: .*|interrupted)$/m)?.[0];
			return text(report || `exit ${readFileSync(marker, "utf8").trim()}\n${tail}`);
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
