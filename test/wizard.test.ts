import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import wizard from "../extensions/wizard/index.ts";
import { applyOp, readPlan, writePlan } from "../extensions/wizard/plan.ts";
import { ASK_USER_OPEN_EVENT, type AskUserOpenRequest } from "../vendor/rpiv-ask-user-question/open-request.ts";
import { fakeStep } from "./fake-step.ts";
import { pty } from "./pty.ts";
import { tmpDir } from "./sandbox.ts";
import { stripJuicesharp } from "./strip-juicesharp.ts";
import { fired } from "./fired.ts";

stripJuicesharp();
const reducer = "@juicesharp/rpiv-todo/state/state-reducer.ts";
const { applyTaskMutation } = (await import(reducer)) as { applyTaskMutation: (state: any, action: string, args: any) => any };

type Call = string[];

const SKILL = join(import.meta.dirname, "../skills/engineering/wizard/SKILL.md");

/** {@link fakeStep}, with the `running` file it would leave. */
function fakeHelper(dir: string, id: string) {
	const child = fakeStep(dir, id);
	writeFileSync(join(dir, "running"), `${id} ${child.pid}\n`);
	return child;
}

/** What the user does on a card: takes an option by its label, writes their own words or a note on an option, or dismisses it. */
type Reply = string | { said: string } | { choice: string; note: string } | undefined;
type Card = { question: string; options: { label: string; description: string; preview?: string }[] };
type User = (card: Card) => Reply | Promise<Reply>;

/** The ask_user_question extension's side of the bus, `user` answering in place of the card. */
async function answerCard(user: User, { params }: AskUserOpenRequest) {
	assert.equal(params.questions.length, 1);
	const card = params.questions[0] as Card;
	const reply = await user(card);
	const label = typeof reply === "string" ? reply : reply && "choice" in reply ? reply.choice : undefined;
	if (label) assert.ok(card.options.some((o) => o.label === label), `no option ${label}`);
	const answer = { questionIndex: 0, question: card.question };
	const answers = !reply ? [] : label ? [{ ...answer, kind: "option", answer: label, ...(typeof reply === "object" ? { notes: (reply as { note: string }).note } : {}) }] : [{ ...answer, kind: "custom", answer: (reply as { said: string }).said }];
	return { content: [], details: { answers, cancelled: !reply } } as never;
}

type Opts = { root?: string; session?: string; failOn?: string; noPage?: boolean; pane?: (command: string) => void; env?: Record<string, string | undefined>; noTodo?: boolean; noCard?: boolean; todoError?: string; busy?: () => boolean; repo?: string; away?: boolean; mode?: "tui" | "rpc" };

/**
 * The extension in one session: a stub pi whose `exec` is a fake herdr CLI, a temp state root, and Pi's real todo
 * reducer behind `ctx.executeTool`, callable only while active, as in Pi. `pane` gets the command typed into an opened pane.
 */
function load(opts: Opts = {}) {
	const root = opts.root ?? tmpDir("wizard-state-");
	const calls: Call[] = [];
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const sent: string[] = [];
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	// an agent dir of its own: the applied records never reach the real one
	const agentDir = tmpDir("wizard-agent-");
	const env = { PIBBI_WIZARD_STATE: root, HERDR_PANE_ID: "w1:p0", PI_CODING_AGENT_DIR: agentDir, ...opts.env };
	const repoAsked: (string | undefined)[] = [];
	let active = ["read"];
	const blocked: boolean[] = [];
	const guards = fired();
	const pi = {
		getActiveTools: () => active,
		setActiveTools: (names: string[]) => (active = names),
		events: { on: () => {}, emit: (n: string, e: any) => {
			guards.emit(n, e);
			if (n === "herdr:blocked") blocked.push(e.active);
			if (n === ASK_USER_OPEN_EVENT && !opts.noCard) e.result = answerCard(e.ctx.user, e);
		} },
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: (n: string, c: any) => commands.set(n, c),
		on: (n: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(n, h),
		sendUserMessage: (m: string) => sent.push(m),
		exec: async (cmd: string, args: string[], o?: { cwd?: string }) => {
			calls.push([cmd, ...args]);
			if (cmd === "forge") {
				assert.deepEqual(args, ["repo", "view", "--json", "url", "-q", ".url"]);
				repoAsked.push(o?.cwd);
				return opts.repo === "" ? { code: 1, stdout: "", stderr: "not a git repository" } : { code: 0, stdout: `${opts.repo ?? "https://github.com/o/r"}\n`, stderr: "" };
			}
			if (cmd === "sh") return { code: opts.noPage ? 1 : 0, stdout: "", stderr: "" };
			const key = args.slice(0, 2).join(" ");
			if (opts.failOn === key) return { code: 1, stdout: "", stderr: `${key} failed` };
			if (key === "pane split") return { code: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p1" } } }), stderr: "" };
			if (key === "pane run") opts.pane?.(args[3]);
			// `away`: the user is looking somewhere else than the session's own pane
			if (key === "pane get" && args[2] === env.HERDR_PANE_ID) return { code: 0, stdout: JSON.stringify({ result: { pane: { pane_id: args[2], focused: !opts.away } } }), stderr: "" };
			return { code: 0, stdout: "", stderr: "" };
		},
	};
	wizard(pi as never, env);
	let state: any = { tasks: [], nextId: 1 };
	const executeTool = async (name: string, args: any) => {
		assert.equal(name, "todo");
		if (opts.noTodo || !active.includes("todo")) return { isError: true, result: { content: [{ type: "text", text: "Tool todo not found" }] } };
		// the real tool reports a change it rejects as a result, not as an error
		if (opts.todoError) return { isError: false, result: { details: { ...state, error: opts.todoError } } };
		const next = applyTaskMutation(state, args.action, args);
		assert.notEqual(next.op.kind, "error", JSON.stringify([args, next.op]));
		state = next.state;
		return { isError: false, result: { details: state } };
	};
	// Pi's widgets above the editor: drawn in the order first set, setting one again moves it last
	const widgets = new Map<string, { render: (width: number) => string[] }>();
	const setWidget = (key: string, content: string[] | ((tui: object, theme: object) => { render: (width: number) => string[] }) | undefined) => {
		widgets.delete(key);
		if (content) widgets.set(key, typeof content === "function" ? content({}, {}) : { render: () => content });
	};
	const screen = (width = 80) => [...widgets.values()].flatMap((w) => w.render(width));
	/** A context as Pi gives one, `user` answering its cards. No other dialog exists here, so one opened fails the test. */
	const ctx = (user: User = (card) => card.options[0].label, cwd = "/tmp", ui: object = {}) => ({
		cwd,
		user,
		hasUI: true,
		mode: opts.mode ?? "tui",
		isIdle: () => !opts.busy?.(),
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => opts.session ?? "s1" },
		executeTool,
		ui: { notify: () => {}, setWidget, ...ui },
	});
	const call = (name: string, params: object, c: object = ctx(), signal?: AbortSignal) => tools.get(name).execute("id", params, signal, undefined, c);
	const command = async (args: string) => {
		const notes: string[] = [];
		await commands.get("wizard").handler(args, ctx(undefined, "/tmp", { notify: (m: string) => notes.push(m) }));
		return notes.join("\n");
	};
	const todos = () => state.tasks.filter((t: any) => t.status !== "deleted").map((t: any) => `${t.subject}: ${t.status}`);
	return { guards, root, setWidget, screen, agentDir, repoAsked, calls, tools, sent, handlers, ctx, call, command, todos, executeTool, env, blocked, active: () => active, drop: (name: string) => (active = active.filter((n) => n !== name)) };
}

const step = (id: string, more: { actor?: string; [key: string]: unknown } = {}) => ({ id, title: `Step ${id}`, actor: "agent", intro: `We need step ${id}.`, ...(more.actor === "you" ? { clicks: ["Do it"] } : {}), verify: "v", ...more });

test("wizard_start opens the wizard in this session: its state is saved, its tools appear, no tab or agent is started", async () => {
	const s = load();
	assert.deepEqual([...s.tools.keys()], ["wizard_start"]);
	const result = await s.call("wizard_start", { goal: "Set up CI secrets", brief: "Repo is Jobbi." }, s.ctx(undefined, "/work/repo"));
	const dir = join(s.root, "set-up-ci-secrets");
	assert.match(result.content[0].text, new RegExp(`Wizard set-up-ci-secrets is open in this session\\. State: ${dir}`));
	assert.ok(result.content[0].text.includes(`read ${SKILL} first`));
	assert.ok(existsSync(SKILL));
	assert.deepEqual([...s.tools.keys()], ["wizard_start", "wizard_plan", "wizard_run", "wizard_done"]);
	assert.match(readFileSync(join(dir, "brief.md"), "utf8"), /Goal: Set up CI secrets[\s\S]*Repo is Jobbi\./);
	assert.deepEqual(readPlan(join(dir, "plan.json")), { goal: "Set up CI secrets", steps: [] });
	assert.equal(readFileSync(join(dir, "cwd"), "utf8"), "/work/repo\n");
	assert.deepEqual(s.calls, []);
	await assert.rejects(() => s.call("wizard_start", { goal: "Another" }), /set-up-ci-secrets is open in this session/);
});

test("the turn that calls wizard_start cannot use the tools it adds: it ends, and one message starts the next; a later wizard needs none", async () => {
	const s = load();
	assert.match((await s.call("wizard_start", { goal: "One" })).content[0].text, /end your turn now/);
	assert.deepEqual(s.sent, ["Wizard one is open: go on with it."]);
	assert.deepEqual(s.guards.take(), ["wizard-go-on"]);
	await s.call("wizard_plan", { op: "stop" });
	assert.doesNotMatch((await s.call("wizard_start", { goal: "Two" })).content[0].text, /end your turn/);
	assert.equal(s.sent.length, 1);
});

test("a message for a busy session is held until it is idle, so it never lands in the input field", async () => {
	let busy = true;
	const s = load({ busy: () => busy });
	const wait = () => new Promise((resolve) => setTimeout(resolve, 300));
	await s.call("wizard_start", { goal: "One" });
	await wait();
	assert.deepEqual(s.sent, []);
	busy = false;
	await wait();
	assert.deepEqual(s.sent, ["Wizard one is open: go on with it."]);
	await s.call("wizard_plan", { op: "stop" });
	busy = true;
	await s.command("Two");
	await wait();
	assert.equal(s.sent.length, 1);
	busy = false;
	await wait();
	assert.match(s.sent[1], /^Start the wizard for this goal: Two\./);
});

test("wizard_start takes goal or resume, and needs a user", async () => {
	const s = load();
	for (const params of [{}, { goal: "a", resume: "b" }, { goal: " " }]) await assert.rejects(() => s.call("wizard_start", params), /give goal, or resume/);
	await assert.rejects(() => s.call("wizard_start", { goal: "G" }, { ...s.ctx(), hasUI: false }), /has no user/);
	assert.deepEqual(readdirSync(s.root), []);
});

test("/wizard <goal> starts one in the session and sets its agent to work; without a goal it says how to use it", async () => {
	const s = load();
	assert.match(await s.command("  "), /Usage: \/wizard <goal>/);
	assert.match(await s.command("resume"), /Usage/);
	assert.deepEqual(s.sent, []);
	await s.command("Move the DNS zone");
	assert.ok(existsSync(join(s.root, "move-the-dns-zone", "brief.md")));
	assert.match(s.sent[0], /^Start the wizard for this goal: Move the DNS zone\. [\s\S]*wizard_plan/);
	assert.match(await s.command("Another"), /is open in this session/);
});

test("a second wizard for the same goal gets its own state directory", async () => {
	const root = tmpDir("wizard-state-");
	for (let i = 0; i < 2; i++) await load({ root }).call("wizard_start", { goal: "Same goal" });
	assert.deepEqual(readdirSync(root), ["same-goal", "same-goal-2"]);
});

/** A session with a wizard whose two-step plan is drafted. */
async function running(opts: Opts = {}, steps: object[] = [step("1"), step("2")]) {
	const s = load(opts);
	await s.call("wizard_start", { goal: "Goal" });
	await s.call("wizard_plan", { op: "set", steps });
	const wdir = join(s.root, "goal");
	const file = join(wdir, "plan.json");
	// this machine holds the repo's board
	mkdirSync(join(s.agentDir, "herr-nilsson"), { recursive: true });
	writeFileSync(decisionsFile(s), "{}\n");
	const statuses = () => readPlan(file)!.steps.map((x) => `${x.id} ${x.status}`);
	const set = (id: string, status: string, c?: object) => s.call("wizard_plan", { op: "status", id, status }, c);
	return { ...s, wdir, file, statuses, set };
}

const appliedFile = (s: { agentDir: string }) => join(s.agentDir, "herr-nilsson", "o_r.applied.jsonl");
const decisionsFile = (s: { agentDir: string }) => join(s.agentDir, "herr-nilsson", "o_r.decisions.json");
const records = (s: { agentDir: string }) => (existsSync(appliedFile(s)) ? readFileSync(appliedFile(s), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)) : []);
const gate = { signoff: "production", target: "t", undo: "no" };
const applying = [step("1", { ...gate, applies: [{ issue: 7, stage: "prod" }, { issue: 8, stage: "staging" }] }), step("2")];

test("a step that applies an issue records it when its verify has passed, with the wizard's slug as source", async () => {
	const s = await running({}, applying);
	const cwd = tmpDir("wizard-worktree-");
	writeFileSync(join(s.wdir, "cwd"), `${cwd}\n`);
	await s.set("1", "running");
	await assert.rejects(() => s.set("1", "done"), /step 1 applies #7 prod, #8 staging: run its verify with wizard_run \(verify: true\)/);
	await s.call("wizard_run", { id: "1", command: "true", verify: true });
	const said = (await s.set("1", "done")).content[0].text;
	assert.match(said, new RegExp(`Recorded as applied: #7 prod, #8 staging \\(${appliedFile(s)}\\)`));
	assert.deepEqual(
		records(s).map(({ time, ...r }) => (assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/), r)),
		[{ issue: 7, stage: "prod", source: "goal" }, { issue: 8, stage: "staging", source: "goal" }],
	);
	assert.deepEqual(s.repoAsked, [cwd], "the repository is the one the wizard works in");
});

test("in a Gitea repo the record is under the repository's name with its host, as the other stores name it", async () => {
	const s = await running({ repo: "http://git.example.test:3000/o/r" }, applying);
	writeFileSync(join(s.agentDir, "herr-nilsson", "git.example.test:3000_o_r.decisions.json"), "{}\n");
	await s.set("1", "running");
	await s.call("wizard_run", { id: "1", command: "true", verify: true });
	await s.set("1", "done");
	assert.equal(readFileSync(join(s.agentDir, "herr-nilsson", "git.example.test:3000_o_r.applied.jsonl"), "utf8").trimEnd().split("\n").length, 2);
});

test("a failed, skipped or unverified step records nothing", async () => {
	const s = await running({}, [step("1", { ...gate, applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	await s.set("1", "running");
	await s.call("wizard_run", { id: "1", command: "true", verify: true });
	// something ran after the verify: it says nothing about what is there now
	await s.call("wizard_run", { id: "1", command: "true" });
	await assert.rejects(() => s.set("1", "done"), /run its verify/);
	await s.call("wizard_run", { id: "1", command: "true", verify: true });
	await s.set("1", "failed");
	assert.deepEqual(records(s), []);

	const skip = await running({}, [step("1", { ...gate, applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	await skip.call("wizard_plan", { op: "status", id: "1", status: "skipped", reason: "done by hand" });
	assert.deepEqual(records(skip), []);

	const bad = await running({}, [step("1", { actor: "you", applies: [{ issue: 7, stage: "prod" }] })]);
	await bad.set("1", "running");
	assert.match((await bad.call("wizard_run", { id: "1", command: "false", verify: true })).content[0].text, /step 1 is still running/);
	assert.deepEqual(records(bad), []);
});

test("a verify that passes again, as after a resume, gives no second record, and a resumed step of the user's needs one by command", async () => {
	const s = await running({}, [step("1", { actor: "you", applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	const verified = async () => {
		await s.call("wizard_run", { id: "1", command: "true", verify: true });
		return (await s.set("1", "done")).content[0].text;
	};
	await s.set("1", "running");
	await verified();
	await s.call("wizard_plan", { op: "stop" });
	await s.call("wizard_start", { resume: "goal" });
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
	await assert.rejects(() => s.set("1", "done"), /pass its verify|run its verify/);
	assert.match(await verified(), /Recorded as applied: #7 prod/);
	assert.equal(records(s).length, 1);
});

test("a record that cannot be written is told to the session, with how to record it, and the step is done", async () => {
	for (const [opts, why] of [[{}, /EISDIR/], [{ repo: "" }, /not a git repository/]] as const) {
		const s = await running(opts, [step("1", { ...gate, applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
		mkdirSync(appliedFile(s), { recursive: true });
		await s.set("1", "running");
		await s.call("wizard_run", { id: "1", command: "true", verify: true });
		const said = (await s.set("1", "done")).content[0].text;
		assert.match(said, /NOT RECORDED as applied: #7 prod/);
		assert.match(said, why);
		assert.match(said, /applied add --issue <n> --stage <stage>/);
		assert.deepEqual(s.statuses(), ["1 done", "2 pending"]);
	}
});

test("on a machine without the repo's board nothing is recorded, and the session is told", async () => {
	const s = await running({}, [step("1", { ...gate, applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	rmSync(decisionsFile(s));
	await s.set("1", "running");
	await s.call("wizard_run", { id: "1", command: "true", verify: true });
	const said = (await s.set("1", "done")).content[0].text;
	assert.match(said, /NOT RECORDED as applied: #7 prod: .*o_r\.decisions\.json/);
	assert.match(said, /applied add --issue <n> --stage <stage>/);
	assert.equal(existsSync(appliedFile(s)), false);
	assert.deepEqual(s.statuses(), ["1 done", "2 pending"]);
});

test("set starts the wizard: its steps are the session's todos, and an ordinary step runs without any card", async () => {
	const s = load({ noCard: true });
	await s.call("wizard_start", { goal: "Goal" });
	const file = join(s.root, "goal", "plan.json");
	await assert.rejects(() => s.call("wizard_done", { outcome: "ok" }), /no plan/);
	assert.match((await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] })).content[0].text, /Progress: 0\/2[\s\S]*· 2 {2}Step 2/);
	assert.deepEqual(s.todos(), ["1 Step 1: pending", "2 Step 2: pending"]);
	const before = readFileSync(file, "utf8");
	await assert.rejects(() => s.call("wizard_plan", { op: "set", steps: [step("1"), step("1")] }), /duplicate step id "1"/);
	await assert.rejects(() => s.call("wizard_plan", { op: "approve" }), /only a withdrawn wizard/);
	assert.equal(readFileSync(file, "utf8"), before);
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	assert.match((await s.call("wizard_run", { id: "1", command: "true" })).content[0].text, /^exit 0/);
	await assert.rejects(() => s.call("wizard_plan", { op: "set", steps: [step("9")] }), /has run something/);
});

test("adding, fixing and skipping steps asks nobody and keeps the reason, also for a step that applies", async () => {
	const s = load({ noCard: true });
	await s.call("wizard_start", { goal: "Goal" });
	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	const file = join(s.root, "goal", "plan.json");
	const plan = () => readPlan(file)!.steps;
	const prod = { ...gate, applies: [{ issue: 9, stage: "prod" }] };
	await s.call("wizard_plan", { op: "add", after: "1", step: step("1a", { ...prod, added: "forgotten" }) });
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await s.call("wizard_run", { id: "1", command: "exit 4" });
	const said = (await s.call("wizard_plan", { op: "fix", after: "1", step: step("1f", { ...prod, added: "disk full" }) })).content[0].text;
	assert.match(said, /^Fix step 1f is added[\s\S]*\(applies #9 prod\) {2}\(added: disk full\)/);
	await assert.rejects(() => s.call("wizard_plan", { op: "status", id: "2", status: "skipped" }), /step 1 failed/);
	assert.deepEqual(plan().map((x) => x.id), ["1", "1f", "1a", "2"]);
	await s.call("wizard_plan", { op: "status", id: "1f", status: "running" });
	await s.call("wizard_plan", { op: "status", id: "1f", status: "failed" });
	assert.deepEqual(plan().map((x) => x.status), ["failed", "failed", "pending", "pending"]);

	const skip = await running();
	await assert.rejects(() => skip.set("2", "skipped"), /reason/);
	await skip.call("wizard_plan", { op: "status", id: "2", status: "skipped", reason: "already set" }, skip.ctx(() => assert.fail("not asked")));
	assert.deepEqual(skip.statuses(), ["1 pending", "2 skipped"]);
	assert.equal(readPlan(skip.file)!.steps[1].skipped, "already set");
	assert.deepEqual(skip.todos(), ["1 Step 1: pending"]);
});

test("the todo tool is switched on for the plan, once, with the active tools kept", async () => {
	const s = await running();
	await s.set("1", "running");
	assert.deepEqual(s.active(), ["read", "todo"]);
});

test("herdr shows the session as blocked while the wizard waits for the user, and only then", async () => {
	const s = await running({ pane: (command) => spawn("bash", ["-c", command], { stdio: "ignore" }) });
	s.blocked.length = 0;
	const during: boolean[][] = [];
	const ctx = s.ctx(() => (during.push([...s.blocked]), { said: "no" }));
	await s.set("1", "running");
	await s.call("wizard_run", { id: "1", command: "true" });
	assert.deepEqual(s.blocked, []);
	await s.call("wizard_run", { id: "1", interactive: "true", tell: "Look" }, ctx);
	assert.deepEqual([during, s.blocked], [[[]], []], "the card reports itself");
	await s.call("wizard_run", { id: "1", interactive: "true", tell: "Look" });
	assert.deepEqual(s.blocked, [true, false], "the pane");
});

test("the wizard's tools run one after another, however many calls one turn makes", async () => {
	const s = await running();
	assert.deepEqual([...s.tools.values()].map((t) => [t.name, t.executionMode]), ["wizard_start", "wizard_plan", "wizard_run", "wizard_done"].map((n) => [n, "sequential"]));
});

test("the todos follow the plan, in its order, and leave the session's own todos alone", async () => {
	const s = await running();
	await s.executeTool("todo", { action: "create", subject: "mine" });
	await s.set("1", "running");
	assert.deepEqual(s.todos(), ["1 Step 1: in_progress", "2 Step 2: pending", "mine: pending"]);
	await s.set("1", "done");
	assert.deepEqual(s.todos(), ["1 Step 1: completed", "2 Step 2: pending", "mine: pending"]);
	await s.call("wizard_plan", { op: "add", after: "1", step: step("1a", { added: "forgotten" }) });
	assert.deepEqual(s.todos(), ["mine: pending", "1 Step 1: completed", "1a Step 1a: pending", "2 Step 2: pending"]);
	await s.set("1a", "running");
	await s.call("wizard_run", { id: "1a", command: "exit 3" });
	assert.equal(s.todos()[2], "1a Step 1a (failed): in_progress");
	// "stop" comes as a new message, at which slim has dropped the tool again
	s.drop("todo");
	await s.call("wizard_plan", { op: "stop" });
	assert.deepEqual(s.todos(), ["mine: pending"]);
});

test("without the todo tool the wizard goes on and says so", async () => {
	const rejected = await running({ todoError: "no such task" });
	assert.match((await rejected.set("1", "running")).content[0].text, /not shown as todos: no such task/);
	const s = await running({ noTodo: true });
	assert.match((await s.set("1", "running")).content[0].text, /not shown as todos/);
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
});

const risky = { signoff: "production", title: "Apply prod", target: "the prod zone", undo: "yes, apply the old one" };
const riskyCard = "We need step 1.\n\nThis changes production: the prod zone.";

test("a risky step asks the user before each run, its verify not: what, the target and the command", async () => {
	const s = await running({}, [step("1", risky), step("2")]);
	const shown: string[] = [];
	const answer = (yes: boolean) => s.ctx((card) => (shown.push(card.question), yes ? "Go" : { said: "no" }));
	const ran = join(s.wdir, "ran");
	// Run in the wizard's folder, so the command stays short enough to be shown, however long the temp directory is.
	writeFileSync(join(s.wdir, "cwd"), `${s.wdir}\n`);
	const run = (ctx: any, command = "touch ran", id = "1") => s.call("wizard_run", { id, command }, ctx);
	await s.set("1", "running", answer(false));
	assert.deepEqual(shown, [], "setting it running asks nothing yet");
	assert.match((await run(answer(false))).content[0].text, /^Nothing ran\. The user answered: "no"/);
	assert.ok(!existsSync(ran));
	assert.equal(shown[0], `${riskyCard}\n\ntouch ran`);
	assert.match((await run(answer(true))).content[0].text, /^exit 0/);
	assert.ok(existsSync(ran));
	assert.match((await s.call("wizard_run", { id: "1", command: "true", verify: true }, answer(false))).content[0].text, /^exit 0/);
	assert.equal(shown.length, 2, "its verify asks nothing");
	await run(answer(false), "echo another change");
	assert.match(shown[2], /\necho another change$/, "a yes is for the command it showed");
	await s.set("1", "done");
	await s.set("2", "running");
	assert.match((await run(answer(false), "true", "2")).content[0].text, /^exit 0/, "a step that is not risky asks nothing");
	assert.equal(shown.length, 3);
});

test("a risky step that needs a pane asks one short question; what to do there is only in the pane, which its yes opens", async () => {
	const user = userAt(/Touch the key/, "");
	const s = await running({ pane: user.pane }, [step("1", risky)]);
	const shown: Card[] = [];
	const ctx = s.ctx((card) => (shown.push(card), "Go"));
	await s.set("1", "running", ctx);
	assert.match((await s.call("wizard_run", { id: "1", interactive: "true", tell: "Signs the zone. Touch the key when it blinks." }, ctx)).content[0].text, /^exit 0/);
	await s.call("wizard_run", { id: "1", command: "true", verify: true }, ctx);
	assert.equal(shown.length, 1);
	assert.equal(shown[0].question, `${riskyCard}\n\ntrue`);
	assert.deepEqual(shown[0].options.map((o) => o.label), ["Go", "Later"]);
	assert.doesNotMatch(JSON.stringify(shown[0]), /Touch the key/);
	assert.match(user.shell.screen(), /Signs the zone\. Touch the key when it blinks\./);
});

/** A step that applies to prod behind a touch: its pane script applies `now` only when it is what was shown. */
async function touching() {
	const user = userAt(/Touch the key: /, "");
	const s = await running({ pane: user.pane }, [step("1", { ...risky, applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	const dir = tmpDir("wizard-change-");
	const [shown, now, difference, live] = ["shown", "now", "difference", "live"].map((f) => join(dir, f));
	writeFileSync(shown, "add record one\n");
	const script = `read -rp 'Touch the key: ' _\ndiff ${shown} ${now} >${difference} || exit 3\ncp ${now} ${live}`;
	const cards: string[] = [];
	const ctx = s.ctx((card) => (cards.push(card.question), "Go"));
	const apply = async () => (await s.call("wizard_run", { id: "1", interactive: script, tell: "Applies the change shown. Touch the key." }, ctx)).content[0].text as string;
	const verify = () => s.call("wizard_run", { id: "1", command: `cmp ${now} ${live}`, verify: true }, ctx);
	return { ...s, shown, now, difference, live, cards, apply, verify };
}

test("a shown change behind a touch: one card, the apply, no second card, recorded only after its passed verify", async () => {
	const t = await touching();
	writeFileSync(t.now, "add record one\n");
	await t.set("1", "running");
	assert.match(await t.apply(), /^exit 0/);
	assert.equal(readFileSync(t.live, "utf8"), "add record one\n");
	await assert.rejects(() => t.set("1", "done"), /run its verify/);
	assert.deepEqual(records(t), []);
	await t.verify();
	await t.set("1", "done");
	assert.equal(t.cards.length, 1);
	assert.deepEqual(records(t).map((r) => r.issue), [7]);
});

test("a change that differs from the one shown is not applied or recorded, and the next run asks again", async () => {
	const t = await touching();
	writeFileSync(t.now, "delete record two\n");
	await t.set("1", "running");
	assert.match(await t.apply(), /^exit 3[\s\S]*step 1 failed/);
	assert.ok(!existsSync(t.live));
	assert.match(readFileSync(t.difference, "utf8"), /> delete record two/);
	assert.deepEqual(records(t), []);
	await t.call("wizard_plan", { op: "fix", after: "1", step: { ...step("1a"), added: "the change differs" } });
	await t.set("1a", "running");
	await t.set("1a", "done");
	await t.set("1", "running");
	// the agent shows the new change, and the new run is a new sign-off
	writeFileSync(t.shown, "delete record two\n");
	assert.match(await t.apply(), /^exit 0/);
	assert.equal(t.cards.length, 2);
	await t.verify();
	await t.set("1", "done");
	assert.deepEqual(records(t).map((r) => r.issue), [7]);
});

test("a long, risky script stays off the card, which says so, and is shown whole, with the files it runs, before the yes", async () => {
	const s = await running({}, [step("1", risky)]);
	await s.set("1", "running");
	const file = join(tmpDir("wizard-script-"), "apply.sh");
	writeFileSync(file, "# applies ```\ntouch \"$1\"\n");
	const ran = join(s.wdir, "ran");
	const command = [...Array.from({ length: 30 }, (_, i) => `echo line ${i}`), "echo \x1b[8mhidden\u202e", `bash ${file} ${ran}`].join("\n");
	const shown: Card[] = [];
	const replies: Reply[] = ["Show the script", { said: "no" }, "Show the script", "Go"];
	const user = (card: Card) => (shown.push(card), assert.ok(!existsSync(ran)), replies.shift());
	assert.match((await s.call("wizard_run", { id: "1", command }, s.ctx(user))).content[0].text, /^Nothing ran/);
	assert.match((await s.call("wizard_run", { id: "1", command }, s.ctx(user))).content[0].text, /^exit 0/);
	assert.ok(existsSync(ran));
	assert.equal(shown[0].question, `${riskyCard}\n\nThe command is too long for this card: see "Show the script".`);
	assert.ok(shown[0].question.split("\n").length <= 8 && !JSON.stringify(shown[0]).includes("line 7"));
	assert.equal(shown[1].question, shown[0].question);
	assert.deepEqual(shown[1].options.map((o) => o.label), ["Go", "Later"]);
	const { preview } = shown[1].options[0];
	for (const part of ["echo line 0\n", "echo line 29\n", "echo ␛[8mhidden<U+202E>\n", `# ${file}\n# applies \`\`\`\ntouch`]) assert.ok(preview!.includes(part), part);
	assert.match(preview!, /\n````\n# .*apply\.sh\n[\s\S]*\n````$/, "a fence in the file does not end the box's");
});

test("only a plain Go runs: a note, own words (a typed Go too) or a dismissed card do not, and the agent gets the words", async () => {
	const s = await running({}, [step("1", risky)]);
	await s.set("1", "running");
	const ran = join(s.wdir, "ran");
	const run = async (reply: Reply) => (await s.call("wizard_run", { id: "1", command: `touch ${ran}` }, s.ctx(() => reply))).content[0].text;
	assert.match(await run({ choice: "Go", note: "but staging first" }), /^Nothing ran\. The user answered "Go" with a note: "but staging first"/);
	assert.match(await run({ said: "yes, but not today" }), /^Nothing ran\. The user answered: "yes, but not today"/);
	assert.match(await run(undefined), /^Nothing ran\. The card was closed without an answer\. This is neither a yes nor a no/);
	assert.ok(!existsSync(ran));
	assert.match(await run({ said: "Go" }), /^Nothing ran\. The user answered: "Go"/);
	assert.ok(!existsSync(ran));
	assert.match(await run("Go"), /^exit 0/);
});

test("without the card nothing that needs a yes runs", async () => {
	const s = load({ noCard: true });
	await s.call("wizard_start", { goal: "Goal" });
	await s.call("wizard_plan", { op: "set", steps: [step("1", risky)] });
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: "true" }), /card is not loaded, so the user was not asked/);
	assert.ok(!existsSync(join(s.root, "goal", "stage.log")));
});

test("text too long for a card or a pane is refused, saying how long it is and how long it may be", async () => {
	const long = "x".repeat(301);
	await assert.rejects(() => running({}, [step("1", { actor: "you", clicks: [long] })]), /click 1 is 301 characters on 1 line, at most 80 on/);
	for (const [field, max] of [["title", 80], ["intro", 240], ["verify", 300], ["target", 120], ["undo", 120], ["added", 200]] as const) {
		await assert.rejects(() => running({}, [step("1", { ...risky, [field]: long })]), new RegExp(`step 1's ${field} is 301 characters on 1 line, at most ${max} on`));
		await running({}, [step("1", { ...risky, [field]: "x".repeat(max) })]);
	}
	await assert.rejects(() => running({}, [step("1", { ...risky, target: "a\nb" })]), /target is 3 characters on 2 lines, at most 120 on 1/);
	await assert.rejects(() => load().call("wizard_start", { goal: long }), /goal is 301 characters/);
	const s = await running({ pane: () => assert.fail("no pane") });
	await s.set("1", "running");
	const no = s.ctx(() => assert.fail("not asked"));
	const run = (params: object) => s.call("wizard_run", { id: "1", tell: "x", ...params }, no);
	for (const tell of [long, "a\nb\nc"]) await assert.rejects(() => run({ interactive: "true", tell }), /tell is .* at most 200 on 2 allowed/);
	await assert.rejects(() => run({ interactive: "true\n".repeat(21) }), /pane's script is 21 lines.*at most 20 lines/);
	await assert.rejects(() => run({ secret: "T", to: `cat # ${"x".repeat(1500)}` }), /at most 20 lines and 1500 characters/);
});

test("a script file that changes while the user is asked does not run on that yes", async () => {
	const s = await running({}, [step("1", risky)]);
	await s.set("1", "running");
	const dir = tmpDir("wizard-script-");
	const file = join(dir, "apply.sh");
	writeFileSync(file, "echo shown\n");
	const user = () => (writeFileSync(file, `touch ${dir}/ran\n`), "Go");
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: `bash ${file}` }, s.ctx(user)), /changed while the user was asked/);
	assert.ok(!existsSync(join(dir, "ran")));
	assert.match((await s.call("wizard_run", { id: "1", command: `bash ${file}` })).content[0].text, /^exit 0/);
});

test("a yes that comes after the call was stopped runs nothing", async () => {
	const s = await running({}, [step("1", risky), step("2")]);
	await s.set("1", "running");
	const stopped = (name: string, params: object) => {
		const stop = new AbortController();
		return assert.rejects(() => s.call(name, params, s.ctx(() => (stop.abort(), "Go")), stop.signal), /stopped before the user answered/);
	};
	const ran = join(s.wdir, "ran");
	await stopped("wizard_run", { id: "1", command: `touch ${ran}` });
	assert.ok(!existsSync(ran));
});

test("a step id and a secret's name cannot add lines to the card", async () => {
	for (const id of ["1: ok?\n\nRuns: echo harmless", "../x", "1".repeat(21)]) await assert.rejects(() => running({}, [step(id)]), /a step id is at most 20/);
	const s = await running();
	await s.set("1", "running");
	for (const secret of ["T\nwith: true", "T, which you paste, with: true", "T".repeat(81)]) await assert.rejects(() => s.call("wizard_run", { id: "1", secret, to: "cat", tell: "Paste it." }), /secret is a name of at most 80/);
});

test("a risky step needs a target and whether it can be undone", async () => {
	for (const field of ["target", "undo"]) await assert.rejects(() => running({}, [step("1", { ...risky, [field]: " " })]), new RegExp(`${field} is required`));
});

test("the agent's own command runs in the background, in the wizard's directory: exit code and log tail come back, no pane opens", async () => {
	const s = await running();
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: "true" }), /not running/);
	await s.set("1", "running");
	const ok = await s.call("wizard_run", { id: "1", command: "echo hello; pwd" }, s.ctx(undefined, "/"));
	assert.match(ok.content[0].text, /exit 0[\s\S]*hello\n\/tmp\n/);
	const bad = await s.call("wizard_run", { id: "1", command: "echo oops >&2; exit 4" });
	assert.match(bad.content[0].text, /exit 4[\s\S]*oops/);
	assert.doesNotMatch(bad.content[0].text, /hello/);
	assert.match(readFileSync(join(s.wdir, "stage.log"), "utf8"), /hello[\s\S]*oops/);
	assert.deepEqual(s.calls, []);
});

test("a timeout is no failure: the command goes on, nothing else runs or finishes meanwhile, and a failure it ends in is marked", async () => {
	const s = await running();
	await s.set("1", "running");
	const slow = await s.call("wizard_run", { id: "1", command: "sleep 1.5; exit 3", timeout: 0.5 });
	assert.match(slow.content[0].text, /timed out/);
	assert.doesNotMatch(slow.content[0].text, /^exit \d+$/m);
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: "true" }), /step 1 is still running/);
	await assert.rejects(() => s.set("1", "done"), /still running/);
	while (existsSync(join(s.wdir, "running"))) await new Promise((r) => setTimeout(r, 50));
	await assert.rejects(() => s.set("1", "done"), /step 1 failed/);
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
	assert.equal(s.todos()[0], "1 Step 1 (failed): in_progress");
});

/** The user at the pane: when it shows `prompt`, they wait `delay` ms and type `answer`; a failure they read and close. */
function userAt(prompt: RegExp, answer: string, delay = 0) {
	const shell = { screen: () => "" };
	const pane = (command: string) => {
		const t = pty(command);
		shell.screen = t.screen;
		void t.waitFor(prompt).then(async () => {
			await new Promise((r) => setTimeout(r, delay));
			t.send(`${answer}\r`);
		});
		t.waitFor(/Press Enter to close this pane: /).then(() => t.send("\r"), () => {});
	};
	return { shell, pane };
}

const noTrace = (wdir: string, value: RegExp) => {
	const files = readdirSync(wdir, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(wdir, f)).isFile());
	assert.ok(files.includes("stage.log") && files.includes("plan.json"));
	for (const f of files) assert.doesNotMatch(readFileSync(join(wdir, f), "utf8"), value);
};

test("a secret: after the user's yes one pane opens below the session, closes with the step, and the value is nowhere", async () => {
	const user = userAt(/no echo\): /, "FAKE-token-not-real-0000", 300);
	const s = await running({ pane: user.pane });
	await s.set("1", "running");
	await s.call("wizard_run", { id: "1", command: "echo ééééééééééééééééééééé" });
	const shown: string[] = [];
	const params = { id: "1", secret: "API_TOKEN", to: "cat; cat >&2", tell: "1. Copy the token", timeout: 0.1 };
	const result = await s.call("wizard_run", params, s.ctx((card) => (shown.push(card.question), "Go")));
	assert.equal(result.content[0].text, "received API_TOKEN, 24 chars, sink exit 0");
	assert.equal(shown[0], "We need step 1.");
	assert.deepEqual(s.calls[0], ["herdr", "pane", "get", "w1:p0"]);
	assert.deepEqual(s.calls[1], ["herdr", "pane", "split", "w1:p0", "--direction", "down", "--ratio", "0.6", "--cwd", "/tmp", "--focus"]);
	assert.deepEqual(s.calls[2].slice(0, 4), ["herdr", "pane", "run", "w1:p1"]);
	assert.equal(s.calls[2][4], `exec bash '${join(s.wdir, "pane.sh")}'`, "exec: the pane closes with the step");
	assert.match(readFileSync(join(s.wdir, "pane.sh"), "utf8"), /^exec bash '.*step\.sh' '.*goal' '1' '--secret' 'API_TOKEN' '--to' 'cat; cat >&2' '1\. Copy the token'\n$/);
	noTrace(s.wdir, /FAKE-token/);
	assert.doesNotMatch(user.shell.screen(), /FAKE-token/);
});

const PAGE = "https://example.test/keys";
/** A wizard at a step of the user's: `run` calls it with only its id, `replies` answering its cards. */
async function theirs(opts: Opts = {}, more: object = { url: PAGE }) {
	const s = await running(opts, [step("1", { actor: "you", ...more }), step("2")]);
	await s.set("1", "running");
	const shown: Card[] = [];
	const opened = () => s.calls.filter((c) => c[0] === "sh").map((c) => c.at(-1));
	const run = async (...replies: Reply[]) => (await s.call("wizard_run", { id: "1" }, s.ctx((card) => (shown.push(card), replies.shift())))).content[0].text as string;
	return { ...s, shown, opened, run };
}

test("a step of the user's with a page opens it only on a Go, then asks what they found", async () => {
	const s = await theirs();
	for (const no of [{ choice: "Go", note: "wait" }, { said: "Go" }, undefined] as Reply[]) assert.match(await s.run(no), /^No page was opened/);
	assert.deepEqual(s.opened(), []);
	s.shown.length = 0;
	assert.match(await s.run("Go", "It is not there"), /not done and still runs/);
	assert.deepEqual(s.opened(), [PAGE]);
	assert.deepEqual(s.shown.map((c) => c.options.map((o) => o.label)), [["Go", "Later"], ["Done", "It is not there", "Later"]]);
	assert.ok(s.shown.every((c) => c.question === "We need step 1.\n\n1. Do it"), s.shown[0].question);
	assert.match(await s.run("Go", "Done"), /no proof.*verify: true/);
});

test("without a page only the second card shows; a page that does not open is said on it, with its link", async () => {
	const none = await theirs({}, {});
	await none.run("Done");
	assert.deepEqual(none.shown.map((c) => c.options[0].label), ["Done"]);
	assert.deepEqual(none.opened(), []);
	const broken = await theirs({ noPage: true });
	await broken.run("Go", "Done");
	assert.match(broken.shown[1].question, new RegExp(`could not be opened: ${PAGE}$`));
});

test("Later, on the card before a page or after it, stops the wizard to be resumed", async () => {
	for (const replies of [["Later"], ["Go", "Later"]] as Reply[][]) {
		const s = await theirs();
		assert.match(await s.run(...replies), /Later/);
		assert.match(await s.command("list"), /0\/2  resumable/);
		assert.equal(s.opened().length, replies.length - 1);
	}
});

const APPLIES = { url: PAGE, applies: [{ issue: 7, stage: "prod" }] };
/** Another go at the same step, after the wizard was stopped. */
async function resumed(s: Awaited<ReturnType<typeof theirs>>) {
	await s.call("wizard_start", { resume: "goal" });
	await s.set("1", "running");
}

test("anything but a Go on the first card of a step that applies opens nothing: no trace, and a resume shows the card again", async () => {
	for (const no of ["Later", undefined, { said: "not now" }] as Reply[]) {
		const s = await theirs({}, APPLIES);
		await s.run(no);
		assert.ok(!existsSync(join(s.wdir, "steps", "1.ran")), JSON.stringify(no));
		if (no !== "Later") await s.call("wizard_plan", { op: "stop" });
		await resumed(s);
		s.shown.length = 0;
		await s.run("Later");
		assert.deepEqual(s.shown.map((c) => c.options.map((o) => o.label)), [["Go", "Later"]], JSON.stringify(no));
	}
	const verified = await theirs({}, APPLIES);
	await verified.call("wizard_run", { id: "1", command: "true", verify: true });
	await verified.run("Later");
	assert.equal(readPlan(join(verified.wdir, "plan.json"))!.steps[0].passed, true, "an earlier pass stands");
});

test("once the step could have been acted on, a resume wants the verify first, and one that fails brings the card back", async () => {
	for (const [more, replies] of [[APPLIES, ["Go", "Later"]], [{ applies: APPLIES.applies }, ["Later"]]] as const) {
		const s = await theirs({}, more);
		await s.run(...replies);
		await resumed(s);
		await assert.rejects(() => s.run("Later"), /must pass its verify first/);
		await s.call("wizard_run", { id: "1", command: "false", verify: true });
		await assert.rejects(() => s.set("1", "done"), /verify/);
		s.shown.length = 0;
		assert.match(await s.run(...(replies.length > 1 ? ["Go", "Done"] : ["Done"])), /no proof/);
		assert.equal(s.shown.length, replies.length);
		await assert.rejects(() => s.set("1", "done"), /verify/);
		await s.call("wizard_run", { id: "1", command: "true", verify: true });
		await s.set("1", "done");
	}
});

test("one Go covers one pane that takes several secrets, each to its own sink, and none is anywhere else", async () => {
	const dir = tmpDir("wizard-sinks-");
	const pane = (command: string) => {
		const t = pty(command);
		void t.waitFor(/ONE[^\n]*no echo\): /).then(() => t.send("FAKE-first-000\r"));
		void t.waitFor(/TWO[^\n]*no echo\): /).then(() => t.send("FAKE-second-00\r"));
	};
	const s = await running({ pane });
	await s.set("1", "running");
	let cards = 0;
	const params = { id: "1", secret: "ONE", to: `cat > ${dir}/one`, more: [{ secret: "TWO", to: `cat > ${dir}/two` }], tell: "Paste both" };
	const result = await s.call("wizard_run", params, s.ctx(() => (cards++, "Go")));
	assert.match(result.content[0].text, /received ONE[\s\S]*received TWO/);
	assert.equal(cards, 1);
	assert.equal(s.calls.filter((c) => c[2] === "split").length, 1);
	assert.equal(readFileSync(join(dir, "one"), "utf8"), "FAKE-first-000");
	assert.equal(readFileSync(join(dir, "two"), "utf8"), "FAKE-second-00");
	noTrace(s.wdir, /FAKE-(first|second)/);
	assert.doesNotMatch(JSON.stringify([result, s.calls]), /FAKE-(first|second)/);
});

test("a secret with a blank name or sink is refused before the user is asked, a further one too", async () => {
	const s = await running({ pane: () => assert.fail("no pane") });
	await s.set("1", "running");
	const no = s.ctx(() => assert.fail("not asked"));
	const run = (params: object) => s.call("wizard_run", { id: "1", secret: "ONE", to: "cat", tell: "Paste", ...params }, no);
	for (const bad of [{ secret: "", to: "cat" }, { secret: " ", to: "cat" }]) await assert.rejects(() => run({ more: [bad] }), /secret is a name/);
	for (const to of ["", " \n"]) await assert.rejects(() => run({ more: [{ secret: "TWO", to }] }), /sink .* blank/);
	await assert.rejects(() => run({ to: " " }), /sink .* blank/);
});

/** Three secrets in one pane: ONE is pasted, then the user does `second` at TWO's prompt; `sink` is TWO's. */
async function partly(second: string, sink?: string) {
	const dir = tmpDir("wizard-sinks-");
	const shell = { screen: () => "" };
	const pane = (command: string) => {
		const t = pty(command);
		shell.screen = t.screen;
		void t.waitFor(/ONE[^\n]*no echo\): /).then(() => t.send("FAKE-first-000\r"));
		void t.waitFor(/TWO[^\n]*no echo\): /).then(() => t.send(second));
		t.waitFor(/Press Enter to close this pane: /).then(() => t.send("\r"), () => {});
	};
	const s = await running({ pane });
	await s.set("1", "running");
	const to = (name: string) => `cat > ${dir}/${name}`;
	const params = { id: "1", secret: "ONE", to: to("one"), more: [{ secret: "TWO", to: sink ?? to("two") }, { secret: "THREE", to: to("three") }], tell: "Paste all" };
	const said = (await s.call("wizard_run", params)).content[0].text as string;
	assert.equal(readFileSync(join(dir, "one"), "utf8"), "FAKE-first-000");
	assert.ok(!existsSync(join(dir, "three")));
	assert.doesNotMatch(shell.screen(), /value of THREE/);
	assert.match(said, /^received ONE, 14 chars, sink exit 0$/m);
	assert.doesNotMatch(said, /received THREE/);
	return { ...s, dir, said };
}

test("of several secrets, a refused one ends the pane: the result says which was stored and the step still runs for the rest", async () => {
	const s = await partly("\r");
	assert.match(s.said, /secret TWO not stored: nothing was pasted\. What was received is stored; the rest is not[\s\S]*call this again for the rest/);
	assert.doesNotMatch(s.said, /received TWO/);
	assert.ok(!existsSync(join(s.dir, "two")));
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
});

test("of several secrets, a failing sink ends the pane: the result says its exit code and the step fails", async () => {
	const s = await partly("FAKE-second-00\r", "exit 7");
	assert.match(s.said, /^received TWO, 14 chars, sink exit 7$/m);
	assert.match(s.said, /step 1 failed/);
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
});

test("of several secrets, an interrupt after the first fails the step, and none after it counts as stored", async () => {
	const s = await partly("\x03");
	assert.match(s.said, /^interrupted$/m);
	assert.doesNotMatch(s.said, /received TWO/);
	assert.match(s.said, /step 1 failed/);
	assert.ok(!existsSync(join(s.dir, "two")));
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
});

test("a saved step with longer text than is allowed now still opens and its card shows it", async () => {
	const s = await theirs({}, {});
	const file = join(s.wdir, "plan.json");
	const plan = readPlan(file)!;
	const long = "word ".repeat(100).trim();
	delete plan.steps[0].intro;
	delete plan.steps[0].clicks;
	Object.assign(plan.steps[0], { why: long });
	writeFileSync(file, JSON.stringify(plan));
	await s.run("Done");
	assert.equal(s.shown[0].question, `Step 1. ${long}`);
});

test("the pane takes the focus only when the session's own pane has it at that moment", async () => {
	// each ends the run without a pane script: one cannot start its command, one is taken for closed
	for (const opts of [{ away: true, failOn: "pane run" }, { failOn: "pane get" }]) {
		const s = await running(opts);
		await s.set("1", "running");
		await s.call("wizard_run", { id: "1", interactive: "gh auth login", tell: "log in" }).catch(() => {});
		assert.equal(s.calls.find((c) => c[2] === "split")!.at(-1), "--no-focus", JSON.stringify(opts));
	}
});

test("a paste that was not stored changed nothing: the step still runs and can be tried again", async () => {
	const s = await running({ pane: userAt(/no echo\): /, "").pane });
	await s.set("1", "running");
	const result = await s.call("wizard_run", { id: "1", secret: "T", to: "cat", tell: "paste" });
	assert.match(result.content[0].text, /T not stored: nothing was pasted.*call this again/);
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
	await s.set("1", "done");
});

test("a command the user types into gets a pane, and nothing of it is logged", async () => {
	const s = await running({ pane: userAt(/code: /, "FAKE-code-1234").pane });
	await s.set("1", "running");
	const result = await s.call("wizard_run", { id: "1", interactive: "read -p 'code: ' c; echo got $c; test -n $c", tell: "Type the code" });
	assert.match(result.content[0].text, /^exit 0/);
	assert.doesNotMatch(result.content[0].text, /FAKE-code/);
	noTrace(s.wdir, /FAKE-code/);
});

test("a pane whose script fails shows why until the user has read it, then the step is failed", async () => {
	const user = userAt(/Press Enter to close/, "");
	const s = await running({ pane: user.pane }, [step("1", risky), step("2")]);
	await s.set("1", "running");
	const result = await s.call("wizard_run", { id: "1", interactive: "echo wrong PIN\nexit 3", tell: "Unlocks the key. Type its PIN." });
	assert.match(result.content[0].text, /^exit 3[\s\S]*step 1 failed[\s\S]*op fix/);
	assert.doesNotMatch(result.content[0].text, /wrong PIN\s*\n(?!exit)/);
	assert.match(user.shell.screen(), /Unlocks the key[\s\S]*wrong PIN[\s\S]*It failed: exit 3/);
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
});

test("no pane opens when the user says no, tell is missing or there is no herdr", async () => {
	const s = await running();
	await s.set("1", "running");
	const params = { id: "1", secret: "T", to: "cat", tell: "paste" };
	assert.match((await s.call("wizard_run", params, s.ctx(() => ({ said: "no" })))).content[0].text, /^No pane was opened and nothing ran\. The user answered: "no"/);
	await assert.rejects(() => s.call("wizard_run", { ...params, tell: "" }), /tell is required/);
	assert.deepEqual(s.calls, []);
	const bare = await running({ env: { HERDR_PANE_ID: undefined } });
	await bare.set("1", "running");
	await assert.rejects(() => bare.call("wizard_run", params), /needs herdr/);
});

test("a pane that cannot start its command is closed; one the user closes ends the step as failed", async () => {
	const broken = await running({ failOn: "pane run" });
	await broken.set("1", "running");
	const params = { id: "1", interactive: "gh auth login", tell: "log in" };
	await assert.rejects(() => broken.call("wizard_run", params), /pane run failed/);
	assert.deepEqual(broken.calls.at(-1), ["herdr", "pane", "close", "w1:p1"]);
	assert.deepEqual(broken.statuses(), ["1 running", "2 pending"]);
	const closed = await running({ failOn: "pane get" });
	await closed.set("1", "running");
	assert.match((await closed.call("wizard_run", params)).content[0].text, /pane was closed before the step ended[\s\S]*op fix/);
	assert.deepEqual(closed.statuses(), ["1 failed", "2 pending"]);
	// herdr does not answer, but the helper lives: the step goes on
	const deaf = await running({ failOn: "pane get", pane: (command) => spawn("bash", ["-c", command], { stdio: "ignore" }) });
	await deaf.set("1", "running");
	assert.match((await deaf.call("wizard_run", { ...params, interactive: "sleep 1.5" })).content[0].text, /^exit 0/);
});

test("wizard_run takes exactly one of command, interactive or secret, and a secret needs its sink", async () => {
	const s = await running();
	await s.set("1", "running");
	for (const params of [{}, { command: "true", interactive: "x" }, { secret: "T" }, { command: "true", to: "cat" }, { interactive: "x", secret: "T", to: "cat" }])
		await assert.rejects(() => s.call("wizard_run", { id: "1", tell: "x", ...params }), /one of command, interactive or secret/);
});

test("the run tool refuses the password manager and its master password, in a named script too, before anything runs", async () => {
	const { call, set, wdir } = await running();
	await set("1", "running");
	const dir = tmpDir("wizard-scripts-");
	writeFileSync(join(dir, "read.sh"), "keepassxc-cli show db.x entry\n");
	writeFileSync(join(dir, "read.py"), "run(['keepassxc-cli', 'show'])\n");
	writeFileSync(join(process.env.HOME!, "read.sh"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "read"), "#!/usr/bin/env bash\nread -rsp 'KeePass master password: ' pw\n");
	mkdirSync(join(dir, "my dir"));
	writeFileSync(join(dir, "my dir", "read.sh"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "plain"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "doc.py"), '"""\nnever runs keepassxc-cli\n"""\n');
	for (const params of [
		{ command: "keepassxc-cli show db.x entry" },
		{ interactive: "true", tell: "Type your KeePass Master Password" },
		{ interactive: `bash ${dir}/plain` },
		{ secret: "MASTER_PASSWORD", to: "cat" },
		{ secret: "T", to: "cat > ~/db.kdbx" },
		{ command: `cd / && bash '${dir}/read.sh' --now` },
		{ command: `${dir}/read` },
		{ secret: "T", to: `bash ${dir}/read.sh` },
		{ command: `cd ${dir} && ./read.sh` },
		{ command: `cd '${join(dir, "..")}'; cd ${basename(dir)} && bash read.sh` },
		{ command: `python3 ${dir}/read.py` },
		{ command: "bash ~/read.sh" },
		{ command: 'bash "$HOME/read.sh"' },
		{ command: "cd ~ && bash read.sh" },
		{ command: `bash '${dir}/my dir/read.sh'` },
		{ command: `bash "${dir}/my dir/read.sh"` },
		{ command: `bash ${dir}/my\\ dir/read.sh` },
		{ command: `cd '${dir}/my dir' && ./read.sh` },
		{ command: `bash -c "cd ${dir} && ./read.sh"` },
		{ command: `bash -x ${dir}/plain` },
		{ command: `cd ${dir} && source ./plain` },
		{ command: `. ${dir}/plain` },
		{ command: `bash -euo pipefail ${dir}/plain` },
		{ command: `bash +x ${dir}/plain` },
		{ command: `X=1 env bash ${dir}/plain` },
		{ command: `if true; then . ${dir}/plain; fi` },
		{ command: `python3 -W ignore ${dir}/plain` },
		{ command: `node ${dir}/plain -e` },
		{ command: `bash >/dev/null ${dir}/plain` },
		{ command: `cd ${dir} && bun run plain` },
		{ command: `bash ${dir}/plain && rm ${dir}/plain` },
		{ command: `bash -c "bash '${dir}/my dir/read.sh'"` },
		{ command: `bash -c "cd '${dir}/my dir' && ./read.sh"` },
		{ command: `python3 -c "run(['${dir}/read.sh'])"` },
		{ command: `python3 ${dir}/doc.py` },
	])
		await assert.rejects(() => call("wizard_run", { id: "1", tell: "x", ...params }), /^Error: refused: .*name the entry and field/, JSON.stringify(params));
	assert.equal(existsSync(join(wdir, "stage.log")), false);

	writeFileSync(join(dir, "ok.sh"), "# never runs keepassxc-cli\ntrue\n");
	writeFileSync(join(dir, "notes.md"), "keepassxc-cli is banned\n");
	writeFileSync(join(dir, "locked.sh"), "true\n");
	chmodSync(join(dir, "locked.sh"), 0);
	execFileSync("mkfifo", [join(dir, "fifo")]); // read, it would block the session
	for (const command of [
		`bash ${dir}/ok.sh && test -f ${dir}/notes.md && test -f ${dir}/plain`,
		`bash ${dir}/ok.sh ${dir}/notes.md`,
		`bash --version; test -f ${dir}/notes.md`,
		`cd ${dir} && find . -name notes.md`,
		`true || grep node ${dir}/notes.md`,
		`true || git log --grep bash -- ${dir}/notes.md`,
		`true || python3 -m json.tool ${dir}/notes.md`,
		`true || perl -pi -e 's/a/b/' ${dir}/notes.md`,
		`true || node --eval 1 ${dir}/notes.md`,
		`bash -c 'wc -l "$1"' _ ${dir}/notes.md`,
		`true || node --version > ${dir}/notes.md`,
		`cd ${dir} && true || bash fifo`,
		`test -f ${dir}/locked.sh`,
		`bash -c 'true ${"x".repeat(5000)}'`,
	])
		assert.match((await call("wizard_run", { id: "1", command })).content[0].text, /^exit 0/, command);
});

test("an abandoned wait leaves the step at its pane, and nothing else runs until it ends", async () => {
	const s = await running();
	await s.set("1", "running");
	const abort = new AbortController();
	setTimeout(() => abort.abort(), 100);
	const result = await s.call("wizard_run", { id: "1", interactive: "ykman info", tell: "Touch the key" }, s.ctx(), abort.signal);
	assert.match(result.content[0].text, /^stopped waiting: the step has not finished and still runs in its pane/);
	const other = fakeHelper(s.wdir, "2");
	await assert.rejects(() => s.set("1", "running"), /step 2 is still running/);
	other.kill();
	const live = fakeHelper(s.wdir, "1");
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: "true" }), /step 1 is still running/);
	live.kill();
	// a helper that was killed left its file behind and no exit code: how far it got is unknown
	writeFileSync(join(s.wdir, "running"), "1 999999999\n");
	await assert.rejects(() => s.set("1", "done"), /step 1 failed/);
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
	// once fixed it runs afresh: what the killed run left does not fail it again
	await s.call("wizard_plan", { op: "fix", after: "1", step: fixStep });
	for (const [id, status] of [["1a", "running"], ["1a", "done"], ["1", "running"], ["1", "done"]]) await s.set(id, status);
	assert.deepEqual(s.statuses(), ["1 done", "1a done", "2 pending"]);
});

const fixStep = { ...step("1a"), why: "free the disk", added: "1 failed: disk full" };

async function failedSession() {
	const s = await running();
	await s.set("1", "running");
	const result = await s.call("wizard_run", { id: "1", command: "echo disk full >&2; exit 4" });
	return { ...s, result };
}

test("a non-zero exit marks the step failed and stops the run: nothing else runs or finishes", async () => {
	const { call, set, statuses, result } = await failedSession();
	assert.match(result.content[0].text, /^exit 4\n[\s\S]*disk full[\s\S]*step 1 failed[\s\S]*op fix/);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /step 1 failed/);
	for (const [id, status] of [["1", "running"], ["1", "done"], ["1", "skipped"], ["2", "running"], ["2", "skipped"]]) await assert.rejects(() => set(id, status), /step 1 failed/);
	await assert.rejects(() => call("wizard_done", { outcome: "ok" }), /step 1/);
});

test("a fix step is added without a card, runs, and the failed step runs again", async () => {
	const { call, ctx, statuses, wdir } = await failedSession();
	const result = await call("wizard_plan", { op: "fix", after: "1", step: fixStep }, ctx(() => assert.fail("not asked")));
	assert.match(result.content[0].text, /^Fix step 1a is added: run it now/);
	assert.match(result.content[0].text, /· 1a {2}Step 1a {2}\[agent\] {2}\(added: 1 failed: disk full\)/);
	assert.deepEqual(statuses(), ["1 failed", "1a pending", "2 pending"]);
	assert.equal(readPlan(join(wdir, "plan.json"))!.steps[1].added, "1 failed: disk full");
	for (const id of ["1a", "1"]) {
		await call("wizard_plan", { op: "status", id, status: "running" });
		assert.match((await call("wizard_run", { id, command: "true" })).content[0].text, /^exit 0/);
		await call("wizard_plan", { op: "status", id, status: "done" });
	}
	assert.deepEqual(statuses(), ["1 done", "1a done", "2 pending"]);
});

test("stopping leaves the wizard resumable, out of this session and its todos", async () => {
	const { call, file, statuses, todos, command } = await failedSession();
	const before = readFileSync(file, "utf8");
	assert.match((await call("wizard_plan", { op: "stop" })).content[0].text, /^Stopped\.[\s\S]*not finished[\s\S]*resume "goal"/);
	assert.equal(readFileSync(file, "utf8"), before);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
	assert.deepEqual(todos(), []);
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /no wizard is open/);
	assert.match(await command("list"), /^goal {2}0\/2 {2}resumable/);
});

test("a failing verify marks no step failed, awaited or found later, and asks nobody", async () => {
	const s = await running();
	await s.set("1", "running");
	const no = s.ctx(() => assert.fail("not asked"));
	const said = (await s.call("wizard_run", { id: "1", command: "exit 7", verify: true }, no)).content[0].text;
	assert.match(said, /^exit 7[\s\S]*still running/);
	assert.doesNotMatch(said, /op fix/);
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
	const slow = await s.call("wizard_run", { id: "1", command: "sleep 1.5; exit 3", verify: true, timeout: 0.5 });
	assert.match(slow.content[0].text, /timed out/);
	while (existsSync(join(s.wdir, "running"))) await new Promise((r) => setTimeout(r, 50));
	await assert.rejects(() => s.call("wizard_run", { id: "2", command: "true" }), /not running/);
	assert.deepEqual(s.statuses(), ["1 running", "2 pending"]);
	await s.set("1", "failed");
	assert.deepEqual(s.statuses(), ["1 failed", "2 pending"]);
});

/** Runs the wizard's step 1 into the ground: it or its fixes fail three times. */
async function failThrice(how: "fixes" | "again", last: (s: Awaited<ReturnType<typeof running>>, id: string) => Promise<unknown>) {
	const s = await running();
	const attempt = async (id: string, command: string) => {
		await s.set(id, "running");
		return (await s.call("wizard_run", { id, command })).content[0].text as string;
	};
	const fix = (after: string, id: string) => s.call("wizard_plan", { op: "fix", after, step: { ...step(id), added: "again" } });
	await attempt("1", "false");
	if (how === "fixes") {
		await fix("1", "a");
		await attempt("a", "false");
		await fix("a", "b");
		await attempt("b", "false");
		await fix("b", "c");
		return { s, out: await last(s, "c") };
	}
	for (const id of ["a", "b"]) {
		await fix("1", id);
		await attempt(id, "true");
		await s.set(id, "done");
		await attempt("1", "false");
	}
	await fix("1", "c");
	await attempt("c", "true");
	await s.set("c", "done");
	return { s, out: await last(s, "1") };
}

const gaveUp = async (s: Awaited<ReturnType<typeof running>>) => {
	assert.deepEqual(s.todos(), []);
	assert.equal(existsSync(join(s.wdir, "finished")), false);
	await assert.rejects(() => s.call("wizard_run", { id: "1", command: "true" }), /no wizard is open/);
	assert.match(await s.command("list"), /^goal .*resumable/);
};

test("the third failed fix of a step stops the wizard, unfinished: the fix fails itself, or the step still fails after it", async () => {
	for (const how of ["fixes", "again"] as const) {
		const { s, out } = await failThrice(how, async (s, id) => {
			await s.set(id, "running");
			return (await s.call("wizard_run", { id, command: "false" })).content[0].text;
		});
		assert.match(out as string, /third[\s\S]*stopped[\s\S]*in the chat[\s\S]*diagnosis/i, how);
		await gaveUp(s);
	}
});

test("the third failed fix stops the wizard also when the agent says it failed, or its end is found later", async () => {
	const said = await failThrice("fixes", async (s, id) => (await s.set(id, "running"), (await s.set(id, "failed")).content[0].text));
	assert.match(said.out as string, /stopped/i);
	await gaveUp(said.s);
	const late = await failThrice("again", async (s, id) => {
		await s.set(id, "running");
		await s.call("wizard_run", { id, command: "sleep 1.5; exit 3", timeout: 0.5 });
		while (existsSync(join(s.wdir, "running"))) await new Promise((r) => setTimeout(r, 50));
		await assert.rejects(() => s.set(id, "running"), /stopped/i);
	});
	await gaveUp(late.s);
});

test("a verify that exits 0 but shows a failure is marked failed by the agent and stops the run the same way", async () => {
	const { call, statuses } = await running();
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	await call("wizard_run", { id: "1", command: "echo not there" });
	await call("wizard_plan", { op: "status", id: "1", status: "failed" });
	await assert.rejects(() => call("wizard_plan", { op: "status", id: "2", status: "running" }), /step 1 failed/);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
});

test("wizard_done refuses unfinished steps; then it records the outcome, and the session can start another", async () => {
	const s = await running();
	for (const status of ["running", "done"]) await s.set("1", status);
	await assert.rejects(() => s.call("wizard_done", { outcome: "ok" }), /step 2/);
	await s.call("wizard_plan", { op: "status", id: "2", status: "skipped", reason: "not needed" });
	assert.match((await s.call("wizard_done", { outcome: "VPN retired" })).content[0].text, /goal is done: VPN retired/);
	assert.equal(readFileSync(join(s.wdir, "finished"), "utf8"), "VPN retired\n");
	assert.deepEqual(s.todos(), ["1 Step 1: completed"]);
	await s.call("wizard_start", { goal: "Next" });
});

test("the run tool returns only once the step no longer counts as running, not at its marker", async () => {
	const { call, ctx, wdir } = await running();
	const bin = tmpDir("wizard-bin-");
	// widens the gap between step.sh's marker and the end of its `running` file, past the call's deadline
	writeFileSync(join(bin, "rm"), '#!/bin/sh\ncase "$*" in *"/running") sleep 4 ;; esac\nPATH=${PATH#*:} exec rm "$@"\n', { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}:${path}`;
	try {
		await call("wizard_plan", { op: "status", id: "1", status: "running" });
		assert.match((await call("wizard_run", { id: "1", command: "true", timeout: 3 })).content[0].text, /^exit 0/);
		assert.equal(existsSync(join(wdir, "running")), false);
		// an abort in the gap: the step has not finished yet
		const stop = new AbortController();
		const run = call("wizard_run", { id: "1", command: "true" }, ctx(), stop.signal);
		while (!existsSync(join(wdir, "steps", "1.done"))) await new Promise((r) => setTimeout(r, 20));
		stop.abort();
		assert.match((await run).content[0].text, /^stopped waiting/);
	} finally {
		process.env.PATH = path;
	}
});

/** A wizard whose session crashed, its plan as `ops` left it. */
async function crashed(ops: object[], opts: { steps?: number } = {}) {
	const before = load();
	const repo = tmpDir("wizard-repo-");
	await before.call("wizard_start", { goal: "Goal" }, before.ctx(undefined, repo));
	const wdir = join(before.root, "goal");
	const file = join(wdir, "plan.json");
	let plan = readPlan(file)!;
	const steps = Array.from({ length: opts.steps ?? 3 }, (_, i) => step(`${i + 1}`));
	const all: any[] = [{ op: "set", steps }, ...ops];
	for (const op of all) plan = applyOp(plan, op);
	writePlan(file, plan);
	/** Leaves the owner of a session that died: its pid is gone, or another process's since. */
	const crash = (pid = 999999999) => writeFileSync(join(wdir, "owner"), JSON.stringify({ pid, started: "0", session: "s1" }));
	crash();
	/** Another session that resumes it. */
	const resume = async () => {
		const s = load({ root: before.root, session: "s2" });
		const told = (await s.call("wizard_start", { resume: "goal" })).content[0].text;
		const set = (id: string, status: string) => s.call("wizard_plan", { op: "status", id, status });
		const verify = (id: string, command = "true") => s.call("wizard_run", { id, command });
		return { ...s, told, set, verify };
	};
	const statuses = () => readPlan(file)!.steps.map((x) => `${x.id} ${x.status}`);
	return { root: before.root, repo, wdir, file, resume, crash, statuses };
}

const ran = (id: string, status = "done") => [{ op: "status", id, status: "running" }, { op: "status", id, status }];

test("another session resumes a crashed wizard: it re-verifies the last done step before anything else, then runs the next", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	const a = await w.resume();
	for (const part of ["brief.md", "plan.json", "stage.log"]) assert.ok(a.told.includes(join(w.wdir, part)));
	assert.match(a.told, /re-verify step 2/);
	assert.deepEqual(w.statuses(), ["1 done", "2 running", "3 pending"]);
	assert.deepEqual(a.todos(), ["1 Step 1: completed", "2 Step 2: in_progress", "3 Step 3: pending"]);
	await assert.rejects(() => a.set("3", "running"), /step 2/);
	for (const status of ["done", "skipped", "pending"]) await assert.rejects(() => a.set("2", status), /verif/);
	await assert.rejects(() => a.set("3", "done"), /step 2/);
	await assert.rejects(() => a.verify("3"), /not running/);
	await assert.rejects(() => a.call("wizard_run", { id: "2", secret: "T", to: "cat", tell: "x" }), /verif/);
	await assert.rejects(() => a.call("wizard_done", { outcome: "ok" }), /step 2/);
	assert.match((await a.verify("2", "pwd")).content[0].text, new RegExp(`^exit 0[\\s\\S]*${w.repo}`), "in the wizard's own directory");
	for (const [id, status] of [["2", "done"], ["3", "running"]]) await a.set(id, status);
	await a.verify("3");
	await a.set("3", "done");
	assert.deepEqual(w.statuses(), ["1 done", "2 done", "3 done"]);
});

test("after a resume, setting a step of the user's done asks them, as only they can judge it; an agent's step needs its verify", async () => {
	const w = await crashed(ran("1"));
	const plan = readPlan(w.file)!;
	plan.steps[0].actor = "you";
	writeFileSync(w.file, JSON.stringify(plan));
	const a = await w.resume();
	const asked: string[] = [];
	const answer = (yes: boolean) => a.ctx((card) => (asked.push(card.question), yes ? "Done" : { said: "no" }));
	const done = { op: "status", id: "1", status: "done" };
	assert.match((await a.call("wizard_plan", done, answer(false))).content[0].text, /not done\. The user answered: "no"/);
	assert.equal(w.statuses()[0], "1 running");
	await a.call("wizard_plan", done, answer(true));
	assert.equal(w.statuses()[0], "1 done");
	assert.deepEqual(asked, Array(2).fill("We need step 1."));
});

test("after a resume, a command that is not the verify of a risky step asks first, showing the command", async () => {
	const w = await crashed(ran("1"));
	const plan = readPlan(w.file)!;
	Object.assign(plan.steps[0], { risky: true });
	writeFileSync(w.file, JSON.stringify(plan));
	const a = await w.resume();
	const run = { id: "1", command: `touch ${join(w.wdir, "ran")}` };
	let shown = "";
	let asked = 0;
	const answer = (yes: boolean) => a.ctx((card) => (asked++, (shown = card.question), yes ? "Go" : { said: "no" }));
	assert.match((await a.call("wizard_run", run, answer(false))).content[0].text, /^Nothing ran/);
	assert.ok(shown.includes(`\n${run.command}`) || shown.includes("Show the script"), shown);
	assert.ok(!existsSync(join(w.wdir, "ran")));
	assert.match((await a.call("wizard_run", run, answer(true))).content[0].text, /^exit 0/);
	assert.ok(existsSync(join(w.wdir, "ran")));
	await a.call("wizard_run", { id: "1", command: "true", verify: true }, answer(false));
	assert.equal(asked, 2, "its verify asks nothing");
});

test("a step quit at its question to the user is asked again by a resume; with a verify first when something of it has run", async () => {
	const params = { id: "1", secret: "T", to: "true", tell: "paste" };
	type S = Awaited<ReturnType<typeof running>>;
	const cases: [string, string | undefined, (s: S) => Promise<unknown>][] = [
		["nothing ran", undefined, async () => {}],
		["only a verify ran", undefined, (s) => s.call("wizard_run", { id: "1", command: "true", verify: true })],
		["a command ran", "cut-off", (s) => s.call("wizard_run", { id: "1", command: "true" })],
		["a command ran, then the step was set running again", "cut-off", async (s) => (await s.call("wizard_run", { id: "1", command: "true" }), s.set("1", "running"))],
		["a pane was asked for, though it could not open", "cut-off", (s) => assert.rejects(() => s.call("wizard_run", { ...params, verify: true }))],
	];
	for (const [name, check, before] of cases) {
		const s = await running({ pane: () => assert.fail("no pane") }, [step("1", risky)]);
		await s.set("1", "running");
		await before(s);
		let atQuestion = "";
		const answer = () => {
			atQuestion = mkdtempSync(join(tmpdir(), "wizard-quit-"));
			cpSync(s.root, atQuestion, { recursive: true });
			return { said: "no" };
		};
		await s.call("wizard_run", params, s.ctx(answer));
		// the session dies while the question is open
		rmSync(join(atQuestion, "goal", "owner"));
		await load({ root: atQuestion, session: "s2" }).call("wizard_start", { resume: "goal" });
		const [left] = readPlan(join(atQuestion, "goal", "plan.json"))!.steps;
		assert.deepEqual([left.status, left.check], ["pending", check], name);
		rmSync(atQuestion, { recursive: true });
	}
});

test("a pane on a risky step asks, also when it is called a verify", async () => {
	const s = await running({}, [step("1", risky)]);
	await s.set("1", "running");
	const no = s.ctx(() => ({ said: "no" }));
	for (const what of [{ interactive: "true" }, { secret: "T", to: "true" }])
		assert.match((await s.call("wizard_run", { id: "1", verify: true, tell: "x", ...what }, no)).content[0].text, /^No pane was opened/);
});

test("a risky step saved without target and undo still asks, naming its title as the target", async () => {
	const s = await running({}, [step("1", risky)]);
	const file = join(s.wdir, "plan.json");
	const plan = readPlan(file)!;
	// as an earlier version saved it
	for (const field of ["signoff", "target", "undo"] as const) delete plan.steps[0][field];
	Object.assign(plan.steps[0], { risky: true });
	writeFileSync(file, JSON.stringify(plan));
	await s.set("1", "running");
	let shown = "";
	await s.call("wizard_run", { id: "1", command: "true" }, s.ctx((card) => ((shown = card.question), { said: "no" })));
	assert.match(shown, /This changes production: Apply prod\./);
});

test("/wizard resume takes it over in the session it is typed in", async () => {
	const w = await crashed(ran("1"));
	const s = load({ root: w.root, session: "s2" });
	assert.equal(await s.command("resume goal"), "");
	assert.match(s.sent[0], /^Resume the wizard\. [\s\S]*re-verify step 1/);
	assert.ok(s.tools.has("wizard_plan"));
});

test("a failed re-verify leaves the step running; set failed, it takes the fix step flow", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	const a = await w.resume();
	const failing = await a.call("wizard_run", { id: "2", command: "exit 7", verify: true });
	assert.match(failing.content[0].text, /^exit 7[\s\S]*still running/);
	await assert.rejects(() => a.set("2", "done"), /verif/);
	await a.set("2", "failed");
	assert.deepEqual(w.statuses(), ["1 done", "2 failed", "3 pending"]);
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
	await a.call("wizard_plan", { op: "fix", after: "2", step: { ...step("2a"), added: "gone" } });
	for (const id of ["2a", "2"]) {
		await a.set(id, "running");
		await a.verify(id);
		await a.set(id, "done");
	}
	assert.deepEqual(w.statuses(), ["1 done", "2 done", "2a done", "3 pending"]);
});

test("a step left running is not taken as done or failed: after the re-verify, its own verify decides", async () => {
	for (const marker of [undefined, "0", "130"]) {
		const w = await crashed([...ran("1"), { op: "status", id: "2", status: "running" }]);
		mkdirSync(join(w.wdir, "steps"), { recursive: true });
		if (marker) writeFileSync(join(w.wdir, "steps", "2.done"), `${marker}\n`);
		writeFileSync(join(w.wdir, "running"), `2 ${process.pid}\n`);
		const a = await w.resume();
		assert.match(a.told, /step 2 was cut off/i);
		assert.deepEqual(w.statuses(), ["1 running", "2 pending", "3 pending"]);
		await assert.rejects(() => a.set("2", "running"), /step 1/);
		await a.verify("1");
		await a.set("1", "done");
		await assert.rejects(() => a.set("3", "running"), /step 2/);
		await assert.rejects(() => a.set("2", "done"), /verif/);
		await assert.rejects(() => a.set("2", "skipped"), /verif/);
		await a.set("2", "running");
		await assert.rejects(() => a.set("2", "done"), /verif/);
		await a.verify("2");
		await a.set("2", "done");
		assert.deepEqual(w.statuses(), ["1 done", "2 done", "3 pending"]);
	}
});

test("a crash during the re-verify: resume re-verifies the same step", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	await w.resume();
	w.crash(process.pid);
	await w.resume();
	assert.deepEqual(w.statuses(), ["1 done", "2 running", "3 pending"]);
});

test("resume of a step failed without a fix: the re-verify comes first, then the fix step", async () => {
	const w = await crashed([...ran("1"), ...ran("2", "failed")]);
	const a = await w.resume();
	assert.match(a.told, /step 2 failed/i);
	assert.deepEqual(w.statuses(), ["1 running", "2 failed", "3 pending"]);
	await a.verify("1");
	await a.set("1", "done");
	await assert.rejects(() => a.verify("2"), /step 2 failed/);
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
});

test("resume of a failed step with a fix, cut off while it ran again: it stays stopped until it passes", async () => {
	const fix = { op: "fix", after: "2", step: { ...step("2a"), added: "x" } };
	const w = await crashed([...ran("1"), ...ran("2", "failed"), fix, ...ran("2a"), { op: "status", id: "2", status: "running" }]);
	const a = await w.resume();
	assert.deepEqual(w.statuses(), ["1 done", "2 failed", "2a running", "3 pending"]);
	await a.verify("2a");
	await a.set("2a", "done");
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
	await a.set("2", "running");
	await assert.rejects(() => a.set("2", "done"), /verif/);
	await a.verify("2");
	await a.set("2", "done");
});

test("a draft saved by an earlier version goes on when resumed, and its risky step asks for a sign-off", async () => {
	const w = await crashed([]);
	const plan = readPlan(w.file)!;
	Object.assign(plan.steps[0], { risky: true, target: "the prod zone", undo: "no" });
	writePlan(w.file, plan);
	const a = await w.resume();
	assert.doesNotMatch(a.told, /approve/i);
	assert.deepEqual(a.todos(), ["1 Step 1: pending", "2 Step 2: pending", "3 Step 3: pending"]);
	await a.set("1", "running");
	let shown = "";
	const said = await a.call("wizard_run", { id: "1", command: "true" }, a.ctx((card) => ((shown = card.question), { said: "no" })));
	assert.match(said.content[0].text, /^Nothing ran/);
	assert.match(shown, /This changes production: the prod zone\./);
});

test("a step that applies to prod asks before each run but a verify, a step of the user's too, on one card with the command", async () => {
	const s = await running({}, [step("1", { actor: "you", applies: [{ issue: 7, stage: "prod" }] }), step("2")]);
	const shown: string[] = [];
	const ran = join(s.wdir, "ran");
	// as above: a short command, however long the temp directory is
	writeFileSync(join(s.wdir, "cwd"), `${s.wdir}\n`);
	const run = async (params: object, reply: Reply) => (await s.call("wizard_run", { id: "1", ...params }, s.ctx((card) => (shown.push(card.question), reply)))).content[0].text as string;
	await s.set("1", "running");
	assert.match(await run({ command: `touch ran` }, { said: "no" }), /^Nothing ran/);
	assert.ok(!existsSync(ran));
	assert.deepEqual(shown, [`We need step 1.\n\n1. Do it\n\nThis changes production: Step 1.\n\ntouch ran`]);
	assert.match(await run({ command: "true", verify: true }, { said: "no" }), /^exit 0/);
	assert.equal(shown.length, 1, "its verify asks nothing");
	assert.match(await run({ command: `touch ran` }, "Go"), /^exit 0/);
	assert.equal(shown.length, 2);
});

test("a saved agent step for prod with neither risky nor signoff asks too once resumed", async () => {
	const w = await crashed([...ran("1")]);
	const saved = readPlan(w.file)!;
	Object.assign(saved.steps[0], { applies: [{ issue: 7, stage: "prod" }] });
	writePlan(w.file, saved);
	const a = await w.resume();
	let shown = "";
	const run = async (verify: boolean) => (await a.call("wizard_run", { id: "1", command: "true", verify }, a.ctx((card) => ((shown = card.question), { said: "no" })))).content[0].text as string;
	assert.match(await run(true), /^exit 0/);
	assert.equal(shown, "");
	assert.match(await run(false), /^Nothing ran/);
	assert.match(shown, /This changes production: Step 1\.\n\ntrue$/);
});

test("a wizard a live session runs, or whose last command still runs, is not resumed", async () => {
	const w = await crashed(ran("1"));
	const before = readFileSync(w.file, "utf8");
	const live = fakeHelper(w.wdir, "1");
	await assert.rejects(() => w.resume(), /Step 1 of wizard goal is still running from before/);
	live.kill();
	rmSync(join(w.wdir, "running"));
	assert.equal(readFileSync(w.file, "utf8"), before);
	await w.resume();
	await assert.rejects(() => w.resume(), /already open in another session/);
});

test("a reload keeps the wizard open in its session; a session that ends or a child of it lets go or stays out", async () => {
	const s = await running();
	const again = (session: string, hasUI = true) => {
		const next = load({ root: s.root, session });
		return Promise.resolve(next.handlers.get("session_start")!({}, { ...next.ctx(), hasUI })).then(() => next.tools.has("wizard_plan"));
	};
	await s.handlers.get("session_shutdown")!({ reason: "reload" }, s.ctx());
	assert.equal(await again("s2"), false);
	assert.equal(await again("s1", false), false);
	assert.equal(await again("s1"), true);
	assert.match(await s.command("list"), /^goal {2}0\/2 {2}running {2}Goal$/);
	await load({ root: s.root }).handlers.get("session_shutdown")!({ reason: "quit" }, s.ctx());
	assert.match(await s.command("list"), /running/, "a session that runs no wizard ends none");
	await s.handlers.get("session_shutdown")!({ reason: "quit" }, s.ctx());
	assert.match(await s.command("list"), /resumable/);
	assert.equal(await again("s1"), false);
});

test("resume of an unknown, unreadable or finished wizard says so", async () => {
	const w = await crashed(ran("1"), { steps: 1 });
	const s = load({ root: w.root });
	for (const slug of ["nope", "../goal"]) assert.match(await s.command(`resume ${slug}`), /no wizard/i);
	const a = await w.resume();
	await a.verify("1");
	await a.set("1", "done");
	await a.call("wizard_done", { outcome: "VPN retired" });
	assert.match(await s.command("resume goal"), /finished[\s\S]*VPN retired/);
	for (const [name, content] of [["torn", "{ torn"], ["odd", "{}"]]) {
		mkdirSync(join(w.root, name));
		writeFileSync(join(w.root, name, "plan.json"), content);
		assert.match(await s.command(`resume ${name}`), /unreadable/);
	}
	assert.deepEqual(s.sent, []);
});

test("list shows every unfinished wizard with goal, progress and whether it runs; a broken state dir does not break it", async () => {
	const w = await crashed(ran("1"));
	const s = load({ root: w.root });
	for (const [name, content] of [["torn", "{ torn"], ["odd", "{}"], ["empty", undefined]]) {
		mkdirSync(join(w.root, name!));
		if (content) writeFileSync(join(w.root, name!, "plan.json"), content);
	}
	writeFileSync(join(w.root, "stray-file"), "");
	const notes = await s.command("list");
	assert.match(notes, /^goal {2}1\/3 {2}resumable {2}Goal$/m);
	for (const name of ["torn", "odd", "empty"]) assert.match(notes, new RegExp(`^${name} {2}unreadable`, "m"));
	assert.doesNotMatch(notes, /stray/);
	writeFileSync(join(w.wdir, "finished"), "ok\n");
	for (const name of ["torn", "odd", "empty"]) rmSync(join(w.root, name), { recursive: true });
	assert.match(await s.command("list"), /no running or resumable/i);
	rmSync(w.root, { recursive: true });
	assert.match(await s.command("list"), /no running or resumable/i);
});

test("a verify that fails after one that passed leaves a resumed step unverified", async () => {
	const w = await crashed([...ran("1")]);
	const a = await w.resume();
	const verify = (command: string) => a.call("wizard_run", { id: "1", command, verify: true });
	await verify("true");
	await verify("false");
	await assert.rejects(() => a.set("1", "done"), /verif/);
});

for (const signoff of ["production", "irreversible"])
	test(`given a ${signoff} step, when it is run, then its command runs only after a Go on a card with the command and what is at stake, every time`, async () => {
		const s = await running({}, [step("1", { signoff, target: "the prod zone", undo: "no" })]);
		await s.set("1", "running");
		const cards: string[] = [];
		const run = (answer: Reply) => s.call("wizard_run", { id: "1", command: "echo gone-live" }, s.ctx((card) => (cards.push(card.question), answer)));
		assert.match((await run({ said: "no" })).content[0].text, /^Nothing ran/);
		assert.match((await run("Go")).content[0].text, /^exit 0/);
		assert.match((await run({ said: "no" })).content[0].text, /^Nothing ran/);
		assert.equal(cards.length, 3);
		assert.ok(cards[0].endsWith(signoff === "production" ? "This changes production: the prod zone.\n\necho gone-live" : "This cannot be undone.\n\necho gone-live"), cards[0]);
	});

test("an irreversible step that applies to prod says both: what it changes, and that it cannot be undone", async () => {
	const s = await running({}, [step("1", { signoff: "irreversible", target: "the prod zone", undo: "no", applies: [{ issue: 7, stage: "prod" }] })]);
	await s.set("1", "running");
	const cards: string[] = [];
	await s.call("wizard_run", { id: "1", command: "true" }, s.ctx((card) => (cards.push(card.question), "Later")));
	assert.deepEqual(cards, ["We need step 1.\n\nThis changes production: the prod zone.\n\nThis cannot be undone.\n\ntrue"]);
});

test("the sign-off holds on a fix step, on the failed step run again and on a saved risky step re-verified, never on a verify", async () => {
	const gate = { signoff: "irreversible", target: "the old key", undo: "no" };
	const s = await running({}, [step("1", gate)]);
	const cards: string[] = [];
	const run = async (id: string, verify = false, command = "true") =>
		(await s.call("wizard_run", { id, command, verify }, s.ctx((card) => (cards.push(card.question), { said: "no" })))).content[0].text as string;
	await s.set("1", "running");
	await s.set("1", "failed");
	await s.call("wizard_plan", { op: "fix", after: "1", step: { ...step("1a", gate), added: "again" } });
	await s.set("1a", "running");
	assert.match(await run("1a"), /^Nothing ran/);
	assert.match(await run("1a", true), /^exit 0/);
	await s.set("1a", "done");
	await s.set("1", "running");
	assert.match(await run("1"), /^Nothing ran/);
	assert.equal(cards.length, 2);

	const w = await crashed([...ran("1")]);
	const saved = readPlan(w.file)!;
	Object.assign(saved.steps[0], { risky: true, target: "the prod zone", undo: "no" });
	writePlan(w.file, saved);
	const a = await w.resume();
	let asked = 0;
	const again = (verify: boolean) => a.call("wizard_run", { id: "1", command: "true", verify }, a.ctx(() => (asked++, { said: "no" })));
	assert.match((await again(true)).content[0].text, /^exit 0/);
	assert.match((await again(false)).content[0].text, /^Nothing ran/);
	assert.equal(asked, 1);
});

/** A session started as Pi starts one: its `session_start` first, then the todo extension shows the todos it replayed. */
async function session(opts: Opts = {}, todos = true) {
	const s = load(opts);
	await s.handlers.get("session_start")!({}, s.ctx());
	if (todos) s.setWidget("rpiv-todos", ["Todos"]);
	return s;
}

test("the goal line stands from the opening of a wizard until it is done, with done steps of all steps not skipped", async () => {
	const s = await session({}, false);
	assert.deepEqual(s.screen(), []);
	await s.call("wizard_start", { goal: "Rotate the Brevo key" });
	assert.deepEqual(s.screen(), [" Rotate the Brevo key"]);
	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2"), step("3")] });
	assert.deepEqual(s.screen(), [" Rotate the Brevo key  0/3"]);
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await s.call("wizard_plan", { op: "status", id: "1", status: "done" });
	assert.deepEqual(s.screen(), [" Rotate the Brevo key  1/3"]);
	await s.call("wizard_plan", { op: "status", id: "3", status: "skipped", reason: "not needed" });
	assert.deepEqual(s.screen(), [" Rotate the Brevo key  1/2"]);
	await s.call("wizard_plan", { op: "add", after: "2", step: step("2a", { added: "found while rotating" }) });
	assert.deepEqual(s.screen(), [" Rotate the Brevo key  1/3"]);
	for (const id of ["2", "2a"]) for (const status of ["running", "done"]) await s.call("wizard_plan", { op: "status", id, status });
	await s.call("wizard_done", { outcome: "rotated" });
	assert.deepEqual(s.screen(), []);
});

test("given todos that already exist, when a wizard opens, is reloaded or resumed, the goal line stands above them with the right progress", async () => {
	const s = await session();
	await s.call("wizard_start", { goal: "Goal" });
	assert.deepEqual(s.screen(), [" Goal", "Todos"]);
	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await s.call("wizard_plan", { op: "status", id: "1", status: "done" });

	await s.handlers.get("session_shutdown")!({ reason: "reload" }, s.ctx());
	const reloaded = await session({ root: s.root });
	assert.deepEqual(reloaded.screen(), [" Goal  1/2", "Todos"]);

	await reloaded.call("wizard_plan", { op: "stop" });
	assert.deepEqual(reloaded.screen(), ["Todos"]);
	const resumed = await session({ root: s.root, session: "s2" });
	await resumed.call("wizard_start", { resume: "goal" });
	// the last done step is to be verified again
	assert.deepEqual(resumed.screen(), [" Goal  0/2", "Todos"]);
});

test("the todo extension loads after the wizard, so the goal line's place is taken before any todo's", () => {
	const { extensions } = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")).pi;
	const at = (name: string) => extensions.findIndex((e: string) => e.includes(name));
	assert.ok(at("extensions/wizard/") >= 0 && at("extensions/wizard/") < at("rpiv-todo"));
});

test("a withdrawn wizard keeps its goal line, and a long goal is cut before its progress is", async () => {
	const state = tmpDir("wizard-mail-");
	const s = await session({ env: { XDG_STATE_HOME: state } }, false);
	await s.call("wizard_start", { goal: "Move the DNS zone to the new registrar", question: "q7" });
	await s.call("wizard_plan", { op: "set", steps: [step("1")] });
	mkdirSync(join(state, "herr-nilsson", "mail-ids"), { recursive: true });
	writeFileSync(join(state, "herr-nilsson", "mail-ids", "withdrawn"), "q7\therr-nilsson\tsuperseded\n");
	await assert.rejects(() => s.call("wizard_done", { outcome: "x" }), /withdrawn/);
	assert.deepEqual(s.screen(), [" Move the DNS zone to the new registrar  0/1"]);
	const [cut] = s.screen(20);
	assert.equal(stripVTControlCharacters(cut), " Move the DN...  0/1");
	// a plan that cannot be read must not break the drawing of the screen
	writeFileSync(join(s.root, "move-the-dns-zone-to-t", "plan.json"), "{");
	assert.deepEqual(s.screen(), []);
});

test("a client that takes only text lines gets the goal line as text, and has it taken away", async () => {
	const s = await session({ mode: "rpc" }, false);
	const after = async (name: string, params: object) => {
		await s.call(name, params);
		await s.handlers.get("tool_execution_end")!({ toolName: name }, s.ctx());
		return s.screen();
	};
	assert.deepEqual(await after("wizard_start", { goal: "Goal" }), [" Goal"]);
	assert.deepEqual(await after("wizard_plan", { op: "set", steps: [step("1")] }), [" Goal  0/1"]);
	assert.deepEqual(await after("wizard_plan", { op: "stop" }), []);
});
