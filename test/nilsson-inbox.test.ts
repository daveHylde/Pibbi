import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import inbox, { type HandoffWatch, ORCHESTRATOR_HANDOFF_AT, WORKER_HANDOFF_AT, collect, handoffDue, handoffFocus, handoffPrompt, ledgerPath, mailRoot, mailboxesFor, roleReminder, take, workerHandoffPrompt } from "../extensions/nilsson-inbox.ts";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");

function tmpState() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "nilsson-inbox-"));
}

/** Run mail.sh with XDG_STATE_HOME=state and the given pane. */
function mail(state: string, args: string[], opts: { pane?: string; input?: string } = {}) {
	return execFileSync("bash", [MAIL, ...args], {
		env: { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: opts.pane ?? "" },
		input: opts.input ?? "",
		encoding: "utf8",
	});
}

test("mailRoot follows XDG_STATE_HOME, else ~/.local/state", () => {
	assert.equal(mailRoot({ XDG_STATE_HOME: "/s" }), "/s/herr-nilsson/mail");
	assert.equal(mailRoot({ HOME: "/h" }), "/h/.local/state/herr-nilsson/mail");
});

test("mail.sh send lands in the claimed mailbox and the extension takes it once, oldest first", () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p3" });
	mail(state, ["send", "herr-nilsson-x", "from kid: one"]);
	mail(state, ["send", "herr-nilsson-x", "from", "kid:", "two"]);
	const root = mailRoot({ XDG_STATE_HOME: state });
	assert.deepEqual(mailboxesFor(root, "w1:p3"), [path.join(root, "herr-nilsson-x")]);
	assert.deepEqual(mailboxesFor(root, "w1:p4"), []);
	assert.equal(collect(root, "w1:p3"), "from kid: one\n\nfrom kid: two");
	assert.equal(collect(root, "w1:p3"), undefined);
	assert.deepEqual(fs.readdirSync(path.join(root, "herr-nilsson-x", "cur")), []);
});

test("no mail root, no mailbox, no new/ folder: nothing to take", () => {
	assert.deepEqual(mailboxesFor("/nonexistent/mail", "w1:p1"), []);
	assert.deepEqual(take("/nonexistent/mail/x"), []);
	const state = tmpState();
	const root = mailRoot({ XDG_STATE_HOME: state });
	fs.mkdirSync(path.join(root, "nopane"), { recursive: true });
	assert.equal(collect(root, "w1:p1"), undefined);
});

test("a message another reader took first is skipped", () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	const dir = path.join(mailRoot({ XDG_STATE_HOME: state }), "n");
	fs.writeFileSync(path.join(dir, "new", "1.msg"), "a");
	fs.writeFileSync(path.join(dir, "new", "2.msg"), "b");
	fs.rmSync(path.join(dir, "cur"), { recursive: true }); // the rename into cur/ fails, as when another reader won
	assert.deepEqual(take(dir), []);
});

test("mail.sh take and stop-hook hand the mail over once; claim needs a herdr pane", () => {
	const state = tmpState();
	assert.throws(() => mail(state, ["claim", "n"]), /HERDR_PANE_ID is not set/);
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	mail(state, ["send", "n", 'say "hi"']);
	assert.equal(mail(state, ["stop-hook"], { pane: "w1:p2", input: "{}" }), "");
	assert.deepEqual(JSON.parse(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" })), { decision: "block", reason: 'say "hi"' });
	assert.equal(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" }), "");
	mail(state, ["send", "n", "x"]);
	mail(state, ["send", "n", "y"]);
	assert.equal(mail(state, ["take", "n"]), "x\n\ny\n");
	assert.equal(mail(state, ["take", "n"]), "");
	mail(state, ["send", "n", "z"]);
	assert.equal(mail(state, ["wait", "n"]), "z\n");
});

test("mail.sh stop-hook drains every mailbox this pane reads, not only the first", () => {
	const state = tmpState();
	mail(state, ["claim", "a"], { pane: "w1:p1" });
	mail(state, ["claim", "ci-w1_p1"], { pane: "w1:p1" });
	mail(state, ["send", "a", "from a"]);
	mail(state, ["send", "ci-w1_p1", "ci #7: green"]);
	const out = JSON.parse(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" }));
	assert.equal(out.decision, "block");
	assert.deepEqual(out.reason.split("\n\n").sort(), ["ci #7: green", "from a"]);
	assert.equal(mail(state, ["stop-hook"], { pane: "w1:p1", input: "{}" }), "");
});

type Ctx = { hasPendingMessages?: () => boolean; sessionManager?: { getBranch: () => unknown[] }; getContextUsage?: () => { tokens: number } | undefined };

function harness(
	env: NodeJS.ProcessEnv,
	opts: { hasUI?: boolean; idle?: boolean | (() => boolean); ctx?: Ctx } = {},
) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
	};
	inbox(pi as never, { intervalMs: 10, env });
	const idle = opts.idle;
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: typeof idle === "function" ? idle : () => idle ?? true, ...opts.ctx };
	const emit = (n: string, e: unknown = {}) => handlers.get(n)!(e, ctx);
	return { start: () => emit("session_start"), stop: () => emit("session_shutdown"), emit, sent };
}

const tick = () => new Promise((r) => setTimeout(r, 60));

test("the extension delivers any mailbox this pane claimed as a new turn when idle and a follow-up while working", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const idle = harness(env);
	idle.start();
	idle.start(); // a second session_start keeps one timer
	mail(state, ["send", "spec12-owner", "hello"]);
	await tick();
	idle.stop();
	assert.deepEqual(idle.sent, [{ text: "hello", options: undefined }]);

	const busy = harness(env, { idle: false });
	busy.start();
	mail(state, ["send", "spec12-owner", "later"]);
	await tick();
	busy.stop();
	assert.deepEqual(busy.sent, [{ text: "later", options: { deliverAs: "followUp" } }]);
});

test("outside herdr or headless, the extension reads no mail", async () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	mail(state, ["send", "n", "stay"]);
	const outside = harness({ XDG_STATE_HOME: state });
	outside.start();
	const headless = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { hasUI: false });
	headless.start();
	await tick();
	outside.stop();
	headless.stop();
	assert.deepEqual([...outside.sent, ...headless.sent], []);
	assert.equal(mail(state, ["take", "n"]), "stay\n");
});

test("mail sent while no reader ran waits in the mailbox and arrives once a new session claims it", () => {
	// A session restarts: its old claim keeps the mailbox, so mail lands in new/ meanwhile, and the new pane's claim
	// only rewrites `pane`.
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	mail(state, ["send", "spec12-owner", "from merge-train (o/x): merged #4"]);
	mail(state, ["claim", "spec12-owner"], { pane: "w2:p7" });
	const root = mailRoot({ XDG_STATE_HOME: state });
	assert.equal(collect(root, "w1:p1"), undefined);
	assert.equal(collect(root, "w2:p7"), "from merge-train (o/x): merged #4");
});

test("roleReminder names herr-nilsson's skill and the repo's ledger, only for herr-nilsson mailboxes", () => {
	const agent = tmpState();
	const env = { PI_CODING_AGENT_DIR: agent };
	assert.equal(roleReminder("t7", env, "/s"), undefined);
	assert.equal(roleReminder("merge-train", env, "/s"), undefined);
	assert.equal(roleReminder("spec12-owner", env, "/s"), undefined);
	assert.equal(roleReminder("lille-gubben-pibbi", env, "/s"), undefined);
	assert.equal(
		roleReminder("herr-nilsson-pibbi", env, "/s"),
		`Compacted: re-read \`/s/herr-nilsson/SKILL.md\` (you are herr-nilsson-pibbi) and the ledger \`${agent}/herr-nilsson/<owner_repo>.md\`, then continue.`,
	);
	fs.mkdirSync(path.join(agent, "herr-nilsson"));
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.md"), "");
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.nilsson.json"), "");
	assert.match(roleReminder("herr-nilsson-pibbi", env, "/s")!, /re-read `\/s\/herr-nilsson\/SKILL\.md` \(you are herr-nilsson-pibbi\) and the ledger `[^`]*\/herr-nilsson\/daveHylde_Pibbi\.md`/);
	assert.match(roleReminder("herr-nilsson-x", { HOME: "/h" }, "/s")!, /ledger `\/h\/\.pi\/agent\/herr-nilsson\/<owner_repo>\.md`/);
	assert.match(roleReminder("herr-nilsson-x")!, /skills\/pibbi\/herr-nilsson\/SKILL\.md/);
});

test("Pi refuses prompts while it compacts: mail waits until the compaction ends, then comes with herr-nilsson's reminder only", async () => {
	const state = tmpState();
	const agent = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["claim", "kid-box"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agent };
	const h = harness(env, { idle: false }); // isIdle() is false while Pi compacts
	h.start();
	h.emit("session_before_compact");
	mail(state, ["send", "kid-box", "from t7: ready #9"]);
	await tick();
	assert.equal(h.sent.length, 0);
	h.emit("session_compact");
	await tick();
	h.stop();
	assert.equal(h.sent.length, 1);
	assert.deepEqual(h.sent[0].options, { deliverAs: "followUp" });
	assert.match(h.sent[0].text, /^Compacted: re-read `[^`]*herr-nilsson\/SKILL\.md` \(you are herr-nilsson-x\)[^\n]*\n\nfrom t7: ready #9$/);
});

test("a failed compaction, or an idle session, lets mail through again; no reminder without a compaction", async () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const failed = harness(env, { idle: false });
	failed.start();
	failed.emit("session_before_compact");
	failed.emit("session_compact_failed");
	mail(state, ["send", "herr-nilsson-x", "one"]);
	await tick();
	failed.stop();
	assert.deepEqual(failed.sent, [{ text: "one", options: { deliverAs: "followUp" } }]);

	let idle = false;
	const stuck = harness(env, { idle: () => idle });
	stuck.start();
	stuck.emit("session_before_compact");
	mail(state, ["send", "herr-nilsson-x", "two"]);
	await tick();
	assert.equal(stuck.sent.length, 0);
	idle = true; // a compaction that ended without its event
	await tick();
	stuck.stop();
	assert.deepEqual(stuck.sent, [{ text: "two", options: undefined }]);
});

test("outside herdr a compaction sends no reminder", () => {
	const h = harness({ XDG_STATE_HOME: tmpState() });
	h.start();
	h.emit("session_compact");
	h.stop();
	assert.deepEqual(h.sent, []);
});

test("mail.sh wait gives up silently after its timeout", () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	const t0 = Date.now();
	assert.equal(mail(state, ["wait", "n", "1"]), "");
	assert.ok(Date.now() - t0 < 5000);
	mail(state, ["send", "n", "hi"]);
	assert.equal(mail(state, ["wait", "n", "30"]), "hi\n");
});

test("mail.sh claim takes any herdr agent name, a ci-watch box too, and refuses a name that is no mailbox name", () => {
	const state = tmpState();
	const root = mailRoot({ XDG_STATE_HOME: state });
	for (const name of ["spec12-owner", "t7", "ci-wR_p1", "herr-nilsson-pibbi"]) {
		mail(state, ["claim", name], { pane: "w1:p1" });
		assert.equal(fs.readFileSync(path.join(root, name, "pane"), "utf8"), "w1:p1\n");
	}
	for (const bad of ["", "../evil", "a/b", "-x", ".hidden", "has space"]) {
		assert.throws(() => mail(state, ["claim", bad], { pane: "w1:p1" }), /not a valid mailbox name/, bad);
	}
	assert.deepEqual(fs.readdirSync(root).sort(), ["ci-wR_p1", "herr-nilsson-pibbi", "spec12-owner", "t7"]);
});

test("an idle claimed pane is never woken with a drive: message, however long it sits", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" });
	h.start();
	for (let i = 0; i < 12; i++) {
		t.mock.timers.tick(10 * 60_000); // two hours idle, in 10-minute steps
		await new Promise((r) => setImmediate(r)); // let any background check settle
	}
	h.stop();
	assert.deepEqual(h.sent, []);
});

/** An agent dir holding the ledger daveHylde_X.md for repo x. */
function agentWithLedger() {
	const agent = tmpState();
	fs.mkdirSync(path.join(agent, "herr-nilsson"));
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_X.md"), "");
	return agent;
}

/** An assistant reply whose usage reports `tokens` of context. */
const reply = (tokens: number) => ({ type: "message", message: { role: "assistant", usage: { totalTokens: tokens } } });

/** The dispatcher's kickoff of an implementation session for herr-nilsson, as Pi stores it. */
const kickoff = { type: "message", message: { role: "user", content: [{ type: "text", text: "/implement-spec 5 — started by the dispatcher for herr-nilsson-x: claim your inbox with /m/mail.sh claim spec5-owner; you report to herr-nilsson-x" }] } };

test("ledgerPath finds the repo's ledger in the agent dir, else undefined", () => {
	const agent = agentWithLedger();
	assert.equal(ledgerPath("x", { PI_CODING_AGENT_DIR: agent }), path.join(agent, "herr-nilsson", "daveHylde_X.md"));
	assert.equal(ledgerPath("y", { PI_CODING_AGENT_DIR: agent }), undefined);
	assert.equal(ledgerPath("x", { PI_CODING_AGENT_DIR: tmpState() }), undefined);
});

test("an orchestrator past 40k is prompted to hand off, and a later settle still past it hands off itself", () => {
	assert.equal(ORCHESTRATOR_HANDOFF_AT, 40_000);
	const env = { PI_CODING_AGENT_DIR: agentWithLedger() };
	const ledger = path.join(env.PI_CODING_AGENT_DIR, "herr-nilsson", "daveHylde_X.md");
	const w: HandoffWatch = {};
	assert.equal(handoffDue(w, ["lille-gubben-x"], [], 39_999, env), undefined);
	assert.deepEqual(handoffDue(w, ["kid-box", "lille-gubben-x"], [], 41_600, env), { text: handoffPrompt("lille-gubben-x", 41_600) });
	assert.equal(
		handoffPrompt("lille-gubben-x", 41_600),
		`Context at ~42k, past the orchestrator's 40k handoff point. Write the ledger now, then hand off to a fresh lille-gubben in this pane (\`auto-handoff\` skill, \`handoff_session\`) with the ledger as its brief and the focus "${handoffFocus("lille-gubben-x")}". Still past it at your next settle, this pane hands off itself.`,
	);
	assert.match(handoffFocus("lille-gubben-x"), /^you are lille-gubben-x, started by a handoff: read `[^`]*skills\/pibbi\/lille-gubben\/SKILL\.md` and carry on from the ledger \(Start\), reading only its open part$/);
	assert.deepEqual(handoffDue(w, ["lille-gubben-x"], [], 42_000, env), { text: `/handoff-to ${ledger} ${handoffFocus("lille-gubben-x")}`, options: { expandPromptTemplates: true } });
	assert.equal(handoffDue(w, ["lille-gubben-x"], [], 60_000, env), undefined, "one forced handoff");
	// herr-nilsson's brief is lille-gubben's ledger of its repo.
	const hn: HandoffWatch = { settled: true };
	assert.match(handoffDue(hn, ["herr-nilsson-x"], [], 40_000, env)!.text, /^Context at ~40k[^\n]*The ledger is lille-gubben's: mail it now whatever the ledger lacks, then hand off to a fresh herr-nilsson in this pane/);
	assert.equal(handoffDue(hn, ["herr-nilsson-x"], [], 41_000, env)!.text, `/handoff-to ${ledger} ${handoffFocus("herr-nilsson-x")}`);
});

test("without a ledger the orchestrator is prompted again after each 10k, never forced", () => {
	const env = { PI_CODING_AGENT_DIR: tmpState() };
	const w: HandoffWatch = { settled: true };
	assert.match(handoffDue(w, ["lille-gubben-x"], [], 40_000, env)!.text, /^Context at ~40k/);
	assert.equal(handoffDue(w, ["lille-gubben-x"], [], 49_999, env), undefined);
	assert.match(handoffDue(w, ["lille-gubben-x"], [], 50_000, env)!.text, /^Context at ~50k/);
});

test("a session whose first settle is already past the point records it: the next action needs 10k growth", () => {
	const env = { PI_CODING_AGENT_DIR: agentWithLedger() };
	const w: HandoffWatch = {};
	assert.equal(handoffDue(w, ["lille-gubben-x"], [], 60_000, env), undefined);
	assert.equal(handoffDue(w, ["lille-gubben-x"], [], 69_999, env), undefined);
	assert.match(handoffDue(w, ["lille-gubben-x"], [], 70_000, env)!.text, /^Context at ~70k/);
	const worker: HandoffWatch = {};
	assert.equal(handoffDue(worker, [], [kickoff], 140_000, env), undefined);
	assert.match(handoffDue(worker, [], [kickoff], 150_000, env)!.text, /^Context at ~150k/);
});

test("a session that already called handoff_session is left alone", () => {
	const env = { PI_CODING_AGENT_DIR: agentWithLedger() };
	const done = { type: "message", message: { role: "toolResult", toolName: "handoff_session", details: { handedOff: true } } };
	const refused = { type: "message", message: { role: "toolResult", toolName: "handoff_session", details: {} } };
	assert.equal(handoffDue({ settled: true, prompted: true }, ["lille-gubben-x"], [done], 50_000, env), undefined);
	assert.equal(handoffDue({ settled: true, prompted: true }, ["lille-gubben-x"], [refused], 50_000, env)!.text.startsWith("/handoff-to "), true);
});

test("an implementation session reporting to herr-nilsson is prompted past 130k, again after each 10k, never forced; other sessions never", () => {
	assert.equal(WORKER_HANDOFF_AT, 130_000);
	const env = { PI_CODING_AGENT_DIR: agentWithLedger() };
	const w: HandoffWatch = {};
	// A successor's brief keeps the kickoff phrase; herr-nilsson's re-point of a live session says it plainly.
	const plain = { type: "message", message: { role: "user", content: "started by herr-nilsson-x" } };
	assert.equal(handoffDue(w, [], [kickoff], 100_000, env), undefined);
	assert.equal(handoffDue(w, [], [kickoff], 129_999, env), undefined);
	// The session reads its own inbox (spec5-owner): not an orchestrator mailbox, so the kickoff decides.
	assert.deepEqual(handoffDue(w, ["spec5-owner"], [kickoff, reply(130_000)], 130_000, env), { text: workerHandoffPrompt("started by the dispatcher for herr-nilsson-x", 130_000) });
	assert.equal(
		workerHandoffPrompt("started by the dispatcher for herr-nilsson-x", 130_000),
		"Context at ~130k, past the implementation session's 130k handoff point. At your next natural stop, hand off to a fresh session (`auto-handoff` skill) with RESUME.md as its brief, keeping the kickoff line verbatim in the brief and `started by the dispatcher for herr-nilsson-x` in the focus.",
	);
	assert.equal(handoffDue(w, [], [kickoff], 139_999, env), undefined);
	assert.match(handoffDue(w, [], [kickoff], 140_000, env)!.text, /^Context at ~140k/);
	assert.match(handoffDue({ settled: true }, [], [plain], 140_000, env)!.text, /`started by herr-nilsson-x` in the focus/);
	assert.equal(handoffDue({ settled: true }, [], [reply(1), { type: "model_change" }], 200_000, env), undefined);
	assert.equal(handoffDue({ settled: true }, ["t7"], [{ type: "message", message: { role: "assistant", content: "started by herr-nilsson-x" } }], 200_000, env), undefined);
	// herr-nilsson's own successor is "started by a handoff", never an implementation session.
	assert.equal(handoffDue({ settled: true }, [], [{ type: "message", message: { role: "user", content: handoffFocus("herr-nilsson-x") } }], 200_000, env), undefined);
});

test("the extension prompts an idle orchestrator pane past 40k, then hands it off itself", async () => {
	const state = tmpState();
	const agent = agentWithLedger();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	let branch: unknown[] = [reply(10_000)];
	let pending = false;
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agent };
	const h = harness(env, { ctx: { hasPendingMessages: () => pending, sessionManager: { getBranch: () => branch }, getContextUsage: () => undefined } });
	h.start();
	h.emit("agent_settled", {});
	await tick();
	branch = [reply(45_000)];
	h.emit("agent_settled", { aborted: true }); // Esc: the user is about to type
	pending = true; // a queued prompt runs first
	h.emit("agent_settled", {});
	await tick();
	assert.equal(h.sent.length, 0);
	pending = false;
	h.emit("agent_settled", {});
	await tick();
	h.emit("agent_settled", {}); // ignored: the pane hands off itself
	await tick();
	h.stop();
	assert.equal(h.sent[0].text.slice(0, 15), "Context at ~45k");
	assert.equal(h.sent[0].options, undefined);
	assert.deepEqual(h.sent[1], { text: `/handoff-to ${path.join(agent, "herr-nilsson", "daveHylde_X.md")} ${handoffFocus("lille-gubben-x")}`, options: { expandPromptTemplates: true } });
	assert.equal(h.sent.length, 2);
});

test("a new session or a compaction restarts the handoff watch", async () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	let branch: unknown[] = [reply(10_000)];
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agentWithLedger() };
	const h = harness(env, { ctx: { hasPendingMessages: () => false, sessionManager: { getBranch: () => branch }, getContextUsage: () => undefined } });
	const settle = async (tokens: number) => {
		branch = [reply(tokens)];
		h.emit("agent_settled", {});
		await tick();
	};
	h.start();
	await settle(10_000);
	await settle(45_000); // prompted
	h.emit("session_compact");
	await settle(45_000); // first settle after it, past the point: recorded, neither prompted nor forced
	await settle(55_000); // prompted
	h.emit("session_start");
	await settle(56_000); // first settle of a fresh session: recorded
	await settle(66_000); // prompted
	h.stop();
	assert.deepEqual(
		h.sent.map((s) => s.text.slice(0, 15)),
		["Context at ~45k", "Compacted: re-r", "Context at ~55k", "Context at ~66k"],
	);
});

test("no handoff prompt for a pane without an orchestrator or kickoff, a headless session, a busy one or a stale ctx; pi's estimate stands in for a report", async () => {
	const state = tmpState();
	mail(state, ["claim", "t7"], { pane: "w1:p1" });
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p2" });
	let tokens = 30_000;
	const ctx = (t?: number) => ({ hasPendingMessages: () => false, sessionManager: { getBranch: () => [] }, getContextUsage: () => ({ tokens: t ?? tokens }) });
	const other = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { ctx: ctx(200_000) });
	const headless = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { hasUI: false, ctx: ctx(90_000) });
	const outside = harness({ XDG_STATE_HOME: state }, { ctx: ctx(90_000) });
	const busy = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { idle: false, ctx: ctx(90_000) });
	const stale = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { idle: () => { throw new Error("stale ctx"); }, ctx: ctx(90_000) });
	const empty = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { ctx: { hasPendingMessages: () => false, sessionManager: { getBranch: () => [] }, getContextUsage: () => undefined } });
	const nilsson = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2", PI_CODING_AGENT_DIR: tmpState() }, { ctx: ctx() });
	for (const h of [other, headless, outside, busy, stale, empty, nilsson]) h.emit("agent_settled", {});
	await tick();
	tokens = 61_000;
	for (const h of [other, headless, outside, busy, stale, empty, nilsson]) h.emit("agent_settled", {});
	await tick();
	assert.deepEqual([...other.sent, ...headless.sent, ...outside.sent, ...busy.sent, ...stale.sent, ...empty.sent], []);
	assert.match(nilsson.sent[0].text, /^Context at ~61k[^\n]*fresh herr-nilsson/);
});

test("mail.sh send to a pane without a mailbox refuses while its selection dialog is open, else prompts", () => {
	const state = tmpState();
	const bin = path.join(state, "bin");
	fs.mkdirSync(bin);
	const log = path.join(state, "herdr.log");
	fs.writeFileSync(path.join(bin, "herdr"), `#!/bin/bash\necho "$*" >>"${log}"\n[ "$2" = read ] && cat "${state}/screen"\nexit 0\n`, { mode: 0o755 });
	const send = () => {
		try {
			return { out: execFileSync("bash", [MAIL, "send", "kid", "hello"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), status: 0 };
		} catch (e) {
			const err = e as { stdout: string; status: number };
			return { out: err.stdout, status: err.status };
		}
	};
	fs.writeFileSync(path.join(state, "screen"), "Which one?\n❯ 1. A\n  2. Other\n↑/↓ to navigate · enter to confirm\n");
	const blocked = send();
	assert.equal(blocked.status, 3);
	assert.match(blocked.out, /agent_blocked/);
	assert.doesNotMatch(fs.readFileSync(log, "utf8"), /agent prompt/);
	fs.writeFileSync(path.join(state, "screen"), "> \n");
	assert.equal(send().status, 0);
	assert.match(fs.readFileSync(log, "utf8"), /agent prompt kid hello/);
});
