/**
 * Wizard mode: `/wizard <goal>` (or the `wizard_start` tool) opens a herdr tab `wizard:<slug>` with a fresh pi
 * agent in wizard mode on the left at full height, the plan view at top right and the I/O shell at bottom right.
 * The state directory (see plan.ts) holds the brief, the plan and the pane ids.
 *
 * The wizard agent's session is the one started with `PIBBI_WIZARD_DIR` set (the tab's env): only it has the
 * `wizard_plan` tool, the only writer of the plan. The user approves the plan through that tool's confirm
 * dialog; until then {@link applyOp} lets no step start.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { applyOp, newPlan, readPlan, renderPlan, slugify, stateDir, writePlan, type PlanOp } from "./plan.ts";

type Env = Record<string, string | undefined>;
type Exec = ExtensionAPI["exec"];

const VIEW = fileURLToPath(new URL("./view.ts", import.meta.url));
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const KICKOFF =
	"You are the wizard agent: this tab is yours, and the brief is attached. Wizard mode: first draft the whole plan with wizard_plan (op set) " +
	"and ask the user to approve it (op approve). Run nothing before the user approves.";

async function herdr(exec: Exec, ...args: string[]): Promise<any> {
	const r = await exec("herdr", args, { timeout: 30000 });
	if (r.code !== 0) throw new Error(`herdr ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
	return r.stdout.trim() ? JSON.parse(r.stdout).result : {};
}

/** Creates the state directory and the wizard tab; returns what the caller is told. */
async function startWizard(exec: Exec, env: Env, cwd: string, goal: string, context?: string): Promise<string> {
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
	const start = async (cwd: string, goal: string, brief?: string) => startWizard(pi.exec.bind(pi), env, cwd, goal, brief);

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
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			return text(await start(ctx.cwd, params.goal, params.brief));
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
}
