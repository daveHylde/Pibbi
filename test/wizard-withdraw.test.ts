/**
 * A withdrawal stops the wizard's further steps (#505): the wizard, the inbox extension and the real card on Pi's own
 * event bus, mail sent with mail.sh, the card answered with keys, Pi's todo reducer and the session faked.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import inbox from "../extensions/nilsson-inbox.ts";
import wizard from "../extensions/wizard/index.ts";
import { readPlan } from "../extensions/wizard/plan.ts";
import { tmpDir } from "./sandbox.ts";
import { stripJuicesharp } from "./strip-juicesharp.ts";

stripJuicesharp();
const { registerAskUserQuestionTool } = await import("../vendor/rpiv-ask-user-question/ask-user-question.ts");
const reducer = "@juicesharp/rpiv-todo/state/state-reducer.ts";
const { applyTaskMutation } = (await import(reducer)) as { applyTaskMutation: (state: any, action: string, args: any) => any };

initTheme("dark");

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");
const ENTER = "\r";
const DOWN = "\x1b[B";

/**
 * A test that fails can leave its card open: it ends here, not at the runner's patience.
 * The interval stands in for Pi's terminal, which keeps the loop alive while a card waits for the inbox's unref'd poll;
 * without it Node 22 cancels the test.
 */
const test = (name: string, run: () => Promise<void>) =>
	nodeTest(name, { timeout: 20_000 }, async (t) => {
		const terminal = setInterval(() => {}, 1000);
		t.after(() => clearInterval(terminal));
		await run();
	});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => sleep(80);
const until = async (done: () => unknown) => {
	for (let i = 0; !done() && i < 500; i++) await sleep(10);
	assert.ok(done(), "timed out");
};

// every theme function takes the text last
const theme = new Proxy({}, { get: () => (...args: string[]) => args.at(-1) }) as never;

type Card = { render(width: number): string[]; handleInput(key: string): void };

const step = (id: string, more: object = {}) => ({ id, title: `Step ${id}`, actor: "agent", intro: `We need step ${id}.`, ...((more as { actor?: string }).actor === "you" ? { clicks: ["Do it"] } : {}), verify: "v", ...more });

/** A session in pane w1:p1 reading mailbox spec1-owner, with the wizard, the inbox and the card; busy until `idle()`. */
function session(state = tmpDir("wizard-withdraw-"), gh: () => Promise<string> = async () => "o/r") {
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PIBBI_WIZARD_STATE: path.join(state, "wizards"), PI_CODING_AGENT_DIR: path.join(state, "agent") };
	const mail = (args: string[], pane = "", more: Record<string, string> = {}) => execFileSync("bash", [MAIL, ...args], { env: { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: pane, ...more }, encoding: "utf8" });
	mail(["claim", "spec1-owner"], "w1:p1");
	// The tests withdraw ids they never sent: record them as asked, with no asker.
	fs.mkdirSync(path.join(state, "herr-nilsson/mail-ids"), { recursive: true });
	fs.appendFileSync(path.join(state, "herr-nilsson/mail-ids/issued"), "q17\t\tspec1-owner\task the user\nq20\t\tspec1-owner\task the user\n");
	const events = createEventBus();
	const handlers = new Map<string, ((e: unknown, ctx: unknown) => unknown)[]>();
	const sent: string[] = [];
	const tools = new Map<string, any>();
	let active = ["read"];
	const pi = {
		events,
		on: (name: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		sendUserMessage: (text: string) => sent.push(text),
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: () => {},
		getAllTools: () => [],
		getActiveTools: () => active,
		setActiveTools: (names: string[]) => (active = names),
		exec: async (cmd: string) => ({ code: 0, stdout: cmd === "forge" ? await gh() : "", stderr: "" }),
	} as never;
	registerAskUserQuestionTool(pi);
	inbox(pi, { intervalMs: 10, env });
	wizard(pi, env);

	let card: Card | undefined;
	let cards = 0;
	const tui = { terminal: { rows: 60, columns: 100 }, requestRender: () => {}, hasOverlay: () => false, overlayStack: [] };
	const custom = (factory: (...args: unknown[]) => Card) =>
		new Promise((done) => {
			card = factory(tui, theme, getKeybindings(), done);
			cards++;
		});
	let todoState: any = { tasks: [], nextId: 1 };
	const notes: string[] = [];
	let busy = true;
	const ctx = {
		cwd: state,
		hasUI: true,
		mode: "tui",
		isIdle: () => !busy,
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => "s1", getBranch: () => [] },
		ui: { custom, notify: (m: string) => notes.push(m), setWidget: () => {} },
		executeTool: async (_name: string, args: any) => {
			todoState = applyTaskMutation(todoState, args.action, args).state;
			return { isError: false, result: { details: todoState } };
		},
	};
	const emit = (name: string, e: object = {}) => handlers.get(name)!.map((h) => h(e, ctx));
	emit("session_start");

	let n = 0;
	/** A tool call, its result handed on to the session as Pi does it. */
	const call = async (name: string, params: object): Promise<string> => {
		const id = `call-${++n}`;
		try {
			const { content } = await tools.get(name).execute(id, params, undefined, undefined, ctx);
			return content.map((c: { text: string }) => c.text).join("\n");
		} finally {
			emit("message_end", { message: { role: "toolResult", toolCallId: id } });
		}
	};
	const plan = (slug = "goal") => readPlan(path.join(env.PIBBI_WIZARD_STATE, slug, "plan.json"))!;
	/** Starts a call that asks, and returns once its card is on screen. */
	const asking = async (name: string, params: object) => {
		const before = cards;
		const done = call(name, params);
		done.catch(() => {});
		await until(() => cards > before);
		return { done, press: (...keys: string[]) => keys.forEach((k) => card!.handleInput(k)), shown: () => card!.render(100).join("\n") };
	};
	/** Calls `name` and takes the card's first option: Go or Done. */
	const yes = async (name: string, params: object) => {
		const asked = await asking(name, params);
		asked.press(DOWN, ENTER);
		return asked.done;
	};
	return {
		state,
		call,
		asking,
		yes,
		plan,
		sent,
		notes,
		events,
		withdrawAll: () => mail(["send", "spec1-owner", ALL], "", { MAIL_FROM_CODE: "1" }),
		cards: () => cards,
		todos: () => todoState.tasks.filter((t: any) => t.status !== "deleted").map((t: any) => `${t.subject}: ${t.status}`),
		withdraw: (id = "q17", reason = "the plan changed") => mail(["send", "spec1-owner", `from herr-nilsson: withdraw ${id}: ${reason}`]),
		mail,
		idle: async () => {
			busy = false;
			await tick();
		},
		stop: () => emit("session_shutdown", { reason: "quit" }),
	};
}

/** A session whose wizard "goal" has a drafted plan and carries `question`. */
async function running(steps: object[] = [step("1"), step("2")], question: string | undefined = "q17") {
	const s = session();
	await s.call("wizard_start", { goal: "Goal", question });
	await s.call("wizard_plan", { op: "set", steps });
	return s;
}

const status = (s: { call(n: string, p: object): Promise<string> }, id: string, to: string) => s.call("wizard_plan", { op: "status", id, status: to });

const REFUSED = /withdrawn by herr-nilsson: the plan changed[\s\S]*new plan[\s\S]*approv/i;

/** Every way of running a step, or of getting one run. */
async function allRefused(s: ReturnType<typeof session>, refused = REFUSED) {
	const cards = s.cards();
	for (const [name, params] of [
		["wizard_plan", { op: "status", id: "1", status: "running" }],
		["wizard_plan", { op: "status", id: "2", status: "running" }],
		["wizard_plan", { op: "status", id: "2", status: "skipped" }],
		["wizard_plan", { op: "add", after: "1", step: step("1a", { added: "a" }) }],
		["wizard_plan", { op: "fix", after: "1", step: step("1f", { added: "a" }) }],
		["wizard_plan", { op: "approve" }],
		["wizard_run", { id: "1", command: "touch ran", verify: true }],
		["wizard_run", { id: "1", command: "touch ran" }],
		["wizard_done", { outcome: "ok" }],
	] as const)
		await assert.rejects(() => s.call(name, params), refused, `${name} ${JSON.stringify(params)}`);
	assert.equal(s.cards(), cards, "David is asked nothing");
	assert.ok(!existsSync(path.join(s.state, "ran")));
}

test("given an open wizard question, when it is withdrawn, then no step runs until a new plan is approved", async () => {
	const s = await running([step("1", { signoff: "production", target: "t", undo: "no" }), step("2")]);
	await status(s, "1", "running");
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	s.withdraw();
	await assert.rejects(asked.done, /question q17 was withdrawn by herr-nilsson: the plan changed\nThe user did not answer it/);
	assert.deepEqual(s.plan().withdrawn, { question: "q17", by: "herr-nilsson", reason: "the plan changed" });
	assert.ok(s.todos().includes("Withdrawn by herr-nilsson: the plan changed: pending"), s.todos().join("\n"));
	await allRefused(s);
	// the card's result was the withdrawal: it is not sent again as mail
	await s.idle();
	assert.deepEqual(s.sent.filter((m) => m.includes("withdraw q17")), []);

	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await assert.rejects(() => status(s, "1", "running"), REFUSED);
	const approval = await s.asking("wizard_plan", { op: "approve" });
	assert.match(approval.shown(), /herr-nilsson withdrew this wizard: the plan changed/);
	approval.press(DOWN, ENTER);
	await approval.done;
	assert.equal(s.plan().withdrawn, undefined);
	assert.equal(s.plan().question, undefined, "the withdrawn id is gone");
	assert.ok(!s.todos().some((t: string) => t.startsWith("Withdrawn")));
	await status(s, "1", "running");
	assert.match(await s.call("wizard_run", { id: "1", command: "echo fine" }), /exit 0[\s\S]*^fine$/m);
	s.stop();
});

test("a yes given as the withdrawal arrives counts for nothing, and the mail reaches the session once", async () => {
	const s = await running([step("1", { signoff: "production", target: "t", undo: "no" })]);
	await status(s, "1", "running");
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	s.withdraw();
	asked.press(DOWN, ENTER); // before the inbox has seen the mail
	await assert.rejects(asked.done, REFUSED);
	assert.ok(!existsSync(path.join(s.state, "ran")));
	await s.idle();
	const mails = s.sent.filter((m) => m.includes("withdraw q17"));
	assert.equal(mails.length, 1);
	assert.match(mails[0], /did not answer/);
	s.stop();
});

test("given a withdrawn wizard with a new draft, when a step is run, then it is refused until a yes or a new question id", async () => {
	const s = await running();
	s.withdraw();
	await until(() => s.plan().withdrawn);
	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await assert.rejects(() => status(s, "1", "running"), REFUSED);
	// an id taken back earlier releases nothing
	await s.call("wizard_plan", { op: "question", question: "q17" });
	await assert.rejects(() => status(s, "1", "running"), REFUSED);
	await s.call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await s.call("wizard_plan", { op: "question", question: "q20" });
	assert.equal(s.plan().withdrawn, undefined);
	assert.ok(!s.todos().some((t: string) => t.startsWith("Withdrawn")));
	await status(s, "1", "running");
	assert.match(await s.call("wizard_run", { id: "1", command: "echo fine" }), /exit 0/);
	s.stop();
});

test("given a running step, when the wizard is withdrawn, then the step finishes and the next does not start", async () => {
	const s = await running();
	await status(s, "1", "running");
	const run = s.call("wizard_run", { id: "1", command: "sleep 0.5; echo through" });
	await tick();
	s.withdraw();
	const result = await run;
	assert.match(result, /exit 0[\s\S]*^through$/m);
	assert.match(result, /withdrawn by herr-nilsson: the plan changed/);
	await assert.rejects(() => status(s, "2", "running"), REFUSED);
	await status(s, "1", "done");
	assert.equal(s.plan().steps[0].status, "done");
	await assert.rejects(() => status(s, "2", "running"), REFUSED);
	s.stop();
});

test("a step that fails while the wizard is withdrawn is recorded, and no fix is proposed", async () => {
	const s = await running();
	await status(s, "1", "running");
	const run = s.call("wizard_run", { id: "1", command: "sleep 0.5; exit 3" });
	await tick();
	s.withdraw();
	const result = await run;
	assert.match(result, /exit 3[\s\S]*step 1 failed[\s\S]*withdrawn by herr-nilsson/);
	assert.doesNotMatch(result, /op fix/);
	assert.equal(s.plan().steps[0].status, "failed");
	s.stop();
});

test("between steps, with no card open, the withdrawal is saved at once and reaches the idle session once", async () => {
	const s = await running();
	s.withdraw();
	await tick();
	assert.equal(s.plan().withdrawn?.by, "herr-nilsson", "saved while the session is busy");
	assert.match(s.notes.join("\n"), /goal is withdrawn by herr-nilsson: the plan changed/);
	assert.equal(s.notes.length, 1);
	await s.idle();
	await tick();
	const delivered = s.sent.filter((m) => m.includes("withdraw q17")); // beside the wizard's own start message
	assert.equal(delivered.length, 1);
	assert.match(delivered[0], /^from herr-nilsson: withdraw q17: the plan changed\n\nWizard goal carries q17[^\n]*did not answer/);
	await allRefused(s);
	s.stop();
});

test("a withdrawal read while the wizard is closed holds it when another session resumes it", async () => {
	const s = await running();
	await status(s, "1", "running");
	await status(s, "1", "done");
	await s.call("wizard_plan", { op: "stop" });
	s.stop();
	const next = session(s.state);
	next.withdraw();
	next.mail(["take", "spec1-owner"]);
	assert.match(await next.call("wizard_start", { resume: "goal" }), REFUSED);
	assert.equal(next.plan().steps[0].status, "done", "no re-verify is set running");
	assert.ok(next.todos().includes("Withdrawn by herr-nilsson: the plan changed: pending"));
	await allRefused(next);
	next.stop();
});

test("the question's id can be given later; its cards carry it, and a withdrawal of another id changes nothing", async () => {
	const s = session();
	await s.call("wizard_start", { goal: "Goal" });
	await s.call("wizard_plan", { op: "set", steps: [step("1", { signoff: "irreversible", target: "t", undo: "no" })] });
	await assert.rejects(() => s.call("wizard_plan", { op: "question", question: "17" }), /q17/);
	await assert.rejects(() => s.call("wizard_plan", { op: "question" }), /q17/);
	await s.call("wizard_plan", { op: "question", question: "q20" });
	assert.equal(s.plan().question, "q20");
	await status(s, "1", "running");
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	s.withdraw("q17");
	await tick();
	assert.equal(s.plan().withdrawn, undefined);
	s.withdraw("q20", "no longer needed");
	await assert.rejects(asked.done, /question q20 was withdrawn/);
	// an id already taken back holds the wizard as soon as it is given
	await s.call("wizard_plan", { op: "question", question: "q17" });
	assert.equal(s.plan().withdrawn?.question, "q17");
	rmSync(path.join(s.state, "wizards"), { recursive: true });
	s.stop();
});

test("wizard_start refuses an id that is none", async () => {
	const s = session();
	await assert.rejects(() => s.call("wizard_start", { goal: "Goal", question: "seventeen" }), /q17/);
	assert.ok(!existsSync(path.join(s.state, "wizards", "goal")));
	s.stop();
});

test("the question is saved in the plan's own field, not in its text", async () => {
	const s = await running();
	assert.equal(JSON.parse(readFileSync(path.join(s.state, "wizards", "goal", "plan.json"), "utf8")).question, "q17");
	s.stop();
});

/** The repo's board on this machine, and what it has on record as applied. */
const ledger = (s: { state: string }) => path.join(s.state, "agent", "herr-nilsson");
const records = (s: { state: string }) => {
	const file = path.join(ledger(s), "o_r.applied.jsonl");
	return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)) : [];
};

/** A wizard whose first step, which applies #7 to prod, is running. */
async function applying(gh?: () => Promise<string>, first: object = step("1", { actor: "you", applies: [{ issue: 7, stage: "prod" }] })) {
	const s = session(undefined, gh);
	fs.mkdirSync(ledger(s), { recursive: true });
	writeFileSync(path.join(ledger(s), "o_r.decisions.json"), "{}\n");
	await s.call("wizard_start", { goal: "Goal", question: "q17" });
	await s.call("wizard_plan", { op: "set", steps: [first, step("2")] });
	await status(s, "1", "running");
	return s;
}

const verify = (s: ReturnType<typeof session>, command = "true") => s.call("wizard_run", { id: "1", command, verify: true });
const STILL = /Step 1 is still running and applies #7 prod: [^\n]*wizard_run with command and verify: true[^\n]*done/;

/** Waits for `run`, started just before, to be under way, then withdraws the wizard. */
async function withdrawDuring(s: ReturnType<typeof session>, run: Promise<string>) {
	await tick();
	s.withdraw();
	return run;
}

test("given an apply running, when the wizard is withdrawn, then its verify and done record it, and nothing else runs", async () => {
	const s = await applying();
	// a step that applies to prod asks before it runs
	const apply = await s.asking("wizard_run", { id: "1", command: "sleep 0.5; echo applied" });
	apply.press(DOWN, ENTER);
	const result = await withdrawDuring(s, apply.done);
	assert.match(result, /exit 0[\s\S]*^applied$/m);
	assert.match(result, REFUSED);
	assert.match(result, STILL);
	for (const [name, params] of [
		["wizard_run", { id: "1", command: "touch ran" }],
		["wizard_run", { id: "1", command: "touch ran", verify: false }],
		["wizard_run", { id: "1", interactive: "touch ran", tell: "t", verify: true }],
		["wizard_run", { id: "1", secret: "x", to: "env:ran", tell: "t", verify: true }],
		["wizard_run", { id: "2", command: "touch ran", verify: true }],
		["wizard_plan", { op: "status", id: "1", status: "running" }],
		["wizard_plan", { op: "status", id: "2", status: "running" }],
		["wizard_plan", { op: "add", after: "1", step: step("1a", { added: "a" }) }],
		["wizard_plan", { op: "approve" }],
		["wizard_done", { outcome: "ok" }],
	] as const)
		await assert.rejects(() => s.call(name, params), STILL, `${name} ${JSON.stringify(params)}`);
	assert.ok(!existsSync(path.join(s.state, "ran")));
	await assert.rejects(() => status(s, "1", "done"), /run its verify/);

	assert.match(await verify(s), STILL);
	// a verify run again, as after one that said nothing yet
	assert.match(await verify(s), /exit 0/);
	assert.match(await status(s, "1", "done"), /Recorded as applied: #7 prod/);
	assert.deepEqual(records(s).map((r) => r.issue), [7]);
	assert.equal(s.plan().withdrawn?.by, "herr-nilsson", "done lifts no hold");
	await assert.rejects(() => status(s, "2", "running"), REFUSED);
	await assert.rejects(() => verify(s), (e: Error) => REFUSED.test(e.message) && !STILL.test(e.message));
	s.stop();
});

test("a withdrawal during the verify of an apply leaves it to be set done and recorded", async () => {
	const s = await applying();
	assert.match(await withdrawDuring(s, verify(s, "sleep 0.5")), STILL);
	await status(s, "1", "done");
	assert.equal(records(s).length, 1);
	assert.ok(s.plan().withdrawn);
	s.stop();
});

test("a verify that fails after one that passed, the wizard withdrawn, records nothing", async () => {
	const s = await applying();
	await verify(s);
	s.withdraw();
	assert.match(await verify(s, "false"), /verify failed and step 1 is still running/);
	await assert.rejects(() => status(s, "1", "done"), /run its verify/);
	await status(s, "1", "failed");
	await assert.rejects(() => verify(s), REFUSED);
	assert.deepEqual(records(s), []);
	s.stop();
});

test("an apply that cannot be recorded while the wizard is withdrawn is left to the board's command", async () => {
	const s = await applying(async () => "");
	s.withdraw();
	await verify(s);
	const said = await status(s, "1", "done");
	assert.match(said, /NOT RECORDED as applied: #7 prod[^\n]*applied add --issue <n> --stage <stage>/);
	assert.doesNotMatch(said, /Set step 1 running/);
	s.stop();
});

const risky = step("1", { applies: [{ issue: 7, stage: "prod" }], signoff: "production", target: "t", undo: "no" });

test("a risky apply whose Start card is withdrawn never ran: no verify, no done, no record", async () => {
	const s = await applying(undefined, risky);
	// it passes on the old state too
	await verify(s);
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	s.withdraw();
	const refused = (e: Error) => REFUSED.test(e.message) && !STILL.test(e.message);
	await assert.rejects(asked.done, /was withdrawn/);
	await assert.rejects(() => verify(s), refused);
	await assert.rejects(() => status(s, "1", "done"), refused);
	assert.equal(s.plan().steps[0].status, "running");
	assert.ok(!existsSync(path.join(s.state, "ran")));
	assert.deepEqual(records(s), []);
	s.stop();
	const next = session(s.state);
	const said = await next.call("wizard_start", { resume: "goal" });
	assert.match(said, REFUSED);
	assert.doesNotMatch(said, STILL);
	next.stop();
});

test("the mail that withdraws an apply the user declined to start offers no verify", async () => {
	const s = await applying(undefined, risky);
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	asked.press(..."not now", ENTER);
	await asked.done;
	s.withdraw();
	await s.idle();
	const [mail] = s.sent.filter((m) => m.includes("withdraw q17"));
	assert.match(mail, /is withdrawn/);
	assert.doesNotMatch(mail, STILL);
	s.stop();
});

test("a risky apply that ran is verified and recorded by the session that resumes its withdrawn wizard", async () => {
	const s = await applying(undefined, risky);
	await s.yes("wizard_run", { id: "1", command: "true" });
	s.withdraw();
	s.stop();
	const next = session(s.state);
	assert.match(await next.call("wizard_start", { resume: "goal" }), STILL);
	assert.match(await verify(next), /exit 0/);
	assert.match(await status(next, "1", "done"), /Recorded as applied: #7 prod/);
	assert.equal(records(next).length, 1);
	next.stop();
});

test("a running step that applies nothing gets no verify once the wizard is withdrawn", async () => {
	const s = await running();
	await status(s, "1", "running");
	s.withdraw();
	await assert.rejects(() => verify(s), REFUSED);
	s.stop();
});

test("a withdrawal saved while a done step's apply is being recorded stays saved", async () => {
	let during = async () => {};
	const s = await applying(async () => (await during(), "o/r"));
	await verify(s);
	during = async () => {
		s.withdraw();
		await until(() => s.plan().withdrawn);
	};
	assert.match(await status(s, "1", "done"), /WITHDRAWN by herr-nilsson[\s\S]*Recorded as applied: #7 prod/);
	assert.equal(s.plan().withdrawn?.by, "herr-nilsson");
	assert.equal(s.plan().steps[0].status, "done");
	s.stop();
});

test("an apply that ran before a redraft does not count for the redraft's step of the same id", async () => {
	const s = await applying(undefined, risky);
	await s.yes("wizard_run", { id: "1", command: "true" });
	s.withdraw();
	await until(() => s.plan().withdrawn);
	await s.call("wizard_plan", { op: "question", question: "q20" });
	await s.call("wizard_plan", { op: "set", steps: [risky, step("2")] });
	await status(s, "1", "running");
	const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
	s.withdraw("q20");
	await assert.rejects(asked.done, /question q20 was withdrawn/);
	await assert.rejects(() => verify(s), REFUSED);
	await assert.rejects(() => status(s, "1", "done"), REFUSED);
	assert.equal(s.plan().steps[0].status, "running");
	assert.ok(!existsSync(path.join(s.state, "ran")));
	assert.deepEqual(records(s), []);
	s.stop();
});

const ALL = "from dispatcher: urgent: withdraw all: #565 was closed as not planned\ninstruction: stop all work on #565, because it was closed as not planned";
const DROPPED = /withdrawn by dispatcher: #565 was closed as not planned[\s\S]*new plan[\s\S]*approv/i;
const HELD = { by: "dispatcher", reason: "#565 was closed as not planned" };
const heldBy = (s: ReturnType<typeof session>) => {
	const { by, reason } = s.plan().withdrawn ?? {};
	return { by, reason };
};

for (const [which, question] of [["with a question id", "q17"], ["without a question id", ""]] as const) {
	test(`a withdraw all holds a wizard ${which} between steps, and the session gets the mail once`, async () => {
		const s = await running(undefined, question);
		s.withdrawAll();
		await tick();
		assert.deepEqual(heldBy(s), HELD);
		await s.idle();
		await tick();
		const delivered = s.sent.filter((m) => m.includes("withdraw all"));
		assert.equal(delivered.length, 1);
		assert.match(delivered[0], /stop all work on #565[\s\S]*\n\nWizard goal [^\n]*No step of it runs/);
		await allRefused(s, DROPPED);
		s.stop();
	});

	test(`a withdraw all lets the running step of a wizard ${which} finish and refuses the next`, async () => {
		const s = await running(undefined, question);
		await status(s, "1", "running");
		const run = s.call("wizard_run", { id: "1", command: "sleep 0.5; echo through" });
		await new Promise((r) => setTimeout(r, 100));
		s.withdrawAll();
		assert.match(await run, /through[\s\S]*withdrawn by dispatcher/);
		await assert.rejects(() => status(s, "2", "running"), DROPPED);
		s.stop();
	});

	test(`a withdraw all closes the card of a wizard ${which}, which then takes a new plan`, async () => {
		const s = await running([step("1", { signoff: "production", target: "t", undo: "no" })], question);
		await status(s, "1", "running");
		const asked = await s.asking("wizard_run", { id: "1", command: "touch ran" });
		s.withdrawAll();
		await assert.rejects(asked.done, /withdrawn by dispatcher: #565/);
		assert.deepEqual(heldBy(s), HELD);
		assert.ok(s.todos().includes("Withdrawn by dispatcher: #565 was closed as not planned: pending"), s.todos().join("\n"));
		await s.idle();
		await s.call("wizard_plan", { op: "set", steps: [step("1")] });
		await s.yes("wizard_plan", { op: "approve" });
		assert.equal(s.plan().withdrawn, undefined);
		s.stop();
	});
}

test("a new question id lifts the hold of a withdraw all from a redrafted plan", async () => {
	const s = await running(undefined, "");
	s.withdrawAll();
	await tick();
	await s.call("wizard_plan", { op: "set", steps: [step("1")] });
	await assert.rejects(() => status(s, "1", "running"), DROPPED);
	// asked after the withdraw all, which took back q17 and q20
	await s.call("wizard_plan", { op: "question", question: "q21" });
	assert.equal(s.plan().withdrawn, undefined);
	await status(s, "1", "running");
	s.stop();
});

test("a withdraw all announced again does not hold the plan approved after it", async () => {
	const s = await running(undefined, "");
	let announced: unknown;
	s.events.on("rpiv:ask-user:answer", (e) => void (announced = { ...(e as object) }));
	s.withdrawAll();
	await tick();
	s.mail(["take", "spec1-owner"]);
	await s.call("wizard_plan", { op: "set", steps: [step("1")] });
	await s.yes("wizard_plan", { op: "approve" });
	s.events.emit("rpiv:ask-user:answer", announced);
	assert.equal(s.plan().withdrawn, undefined);
	await status(s, "1", "running");
	s.stop();
});
