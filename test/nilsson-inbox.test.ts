import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import inbox, { type HandoffWatch, WORKER_HANDOFF_AT, handoffDue, ledgerPath, mailRoot, mailboxesFor, roleReminder, waiting, workerHandoffPrompt } from "../extensions/nilsson-inbox.ts";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");

function tmpState() {
	return tmpDir("nilsson-inbox-");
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

test("mail.sh send lands in the claimed mailbox and the inbox reads it oldest first", () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p3" });
	mail(state, ["send", "herr-nilsson-x", "from kid: one"]);
	mail(state, ["send", "herr-nilsson-x", "from", "kid:", "two"]);
	const root = mailRoot({ XDG_STATE_HOME: state });
	assert.deepEqual(mailboxesFor(root, "w1:p3"), [path.join(root, "herr-nilsson-x")]);
	assert.deepEqual(mailboxesFor(root, "w1:p4"), []);
	assert.equal(collect(root, "w1:p3"), "from kid: one\n\nfrom kid: two");
	assert.equal(mail(state, ["take", "herr-nilsson-x"]), "from kid: one\n\nfrom kid: two\n");
});

test("no mail root, no mailbox, no new/ folder: nothing to read", () => {
	assert.deepEqual(mailboxesFor("/nonexistent/mail", "w1:p1"), []);
	assert.deepEqual(waiting("/nonexistent/mail/x"), []);
	const state = tmpState();
	const root = mailRoot({ XDG_STATE_HOME: state });
	fs.mkdirSync(path.join(root, "nopane"), { recursive: true });
	assert.equal(collect(root, "w1:p1"), undefined);
});

test("a message another reader removed after the listing is skipped", () => {
	const dir = tmpState();
	fs.mkdirSync(path.join(dir, "new"));
	fs.symlinkSync(path.join(dir, "taken"), path.join(dir, "new", "1.msg"));
	fs.writeFileSync(path.join(dir, "new", "2.msg"), "b");
	assert.deepEqual(waiting(dir).map((m) => m.text), ["b"]);
});

test("mail that cannot be removed once delivered is not sent again, and the reminder is cleared all the same", async (t) => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: tmpState() });
	t.mock.method(fs, "rmSync", () => {
		throw new Error("EACCES");
	});
	h.start();
	h.emit("session_compact");
	mail(state, ["send", "herr-nilsson-x", "from kid: one"]);
	await tick();
	h.stop();
	t.mock.restoreAll();
	assert.equal(h.sent.length, 1);
	assert.match(h.sent[0].text, /^Compacted: [\s\S]*from kid: one$/);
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

/** What the mailboxes `pane` reads hold, as one message. */
const collect = (root: string, pane: string) => mailboxesFor(root, pane).flatMap(waiting).map((m) => m.text).join("\n\n") || undefined;

function harness(
	env: NodeJS.ProcessEnv,
	opts: { hasUI?: boolean; idle?: boolean | (() => boolean); ctx?: Ctx } = {},
) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => any>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
		events: { on: () => () => {} },
	};
	inbox(pi as never, { intervalMs: 10, env });
	const idle = opts.idle;
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: typeof idle === "function" ? idle : () => idle ?? true, hasPendingMessages: () => false, ...opts.ctx };
	const emit = (n: string, e: unknown = {}) => handlers.get(n)!(e, ctx);
	return { start: () => emit("session_start"), stop: () => emit("session_shutdown"), emit, sent };
}

const tick = () => new Promise((r) => setTimeout(r, 60));

test("the extension delivers any mailbox this pane claimed once the session is idle with nothing queued, never queued", async () => {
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

	let busy = true;
	let pending = false;
	const later = harness(env, { idle: () => !busy, ctx: { hasPendingMessages: () => pending } });
	later.start();
	mail(state, ["send", "spec12-owner", "later"]);
	await tick();
	busy = false;
	pending = true;
	await tick();
	assert.deepEqual(later.sent, []);
	pending = false;
	await tick();
	later.stop();
	assert.deepEqual(later.sent, [{ text: "later", options: undefined }]);
});

test("a session replaced or closed while mail waits leaves it in the mailbox for the next one", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const closed = harness(env, { idle: false });
	closed.start();
	mail(state, ["send", "spec12-owner", "waits"]);
	await tick();
	closed.stop();
	const next = harness(env);
	next.start();
	await tick();
	next.stop();
	assert.deepEqual([...closed.sent, ...next.sent], [{ text: "waits", options: undefined }]);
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

test("roleReminder names herr-nilsson's skill, the standing orders and the repo's ledger, only for herr-nilsson mailboxes", () => {
	const agent = tmpState();
	const env = { PI_CODING_AGENT_DIR: agent };
	assert.equal(roleReminder("t7", env, "/s"), undefined);
	assert.equal(roleReminder("merge-train", env, "/s"), undefined);
	assert.equal(roleReminder("spec12-owner", env, "/s"), undefined);
	assert.equal(
		roleReminder("herr-nilsson-pibbi", env, "/s"),
		`Compacted: re-read \`/s/herr-nilsson/SKILL.md\` (you are herr-nilsson-pibbi), the standing orders \`${agent}/herr-nilsson/<owner_repo>.orders.md\` and the ledger \`${agent}/herr-nilsson/<owner_repo>.md\`, then continue.`,
	);
	fs.mkdirSync(path.join(agent, "herr-nilsson"));
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.md"), "");
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.nilsson.json"), "");
	assert.match(roleReminder("herr-nilsson-pibbi", env, "/s")!, /re-read `\/s\/herr-nilsson\/SKILL\.md` \(you are herr-nilsson-pibbi\), the standing orders `[^`]*\/herr-nilsson\/daveHylde_Pibbi\.orders\.md` and the ledger `[^`]*\/herr-nilsson\/daveHylde_Pibbi\.md`/);
	assert.match(roleReminder("herr-nilsson-x", { HOME: "/h" }, "/s")!, /ledger `\/h\/\.pi\/agent\/herr-nilsson\/<owner_repo>\.md`/);
	assert.match(roleReminder("herr-nilsson-x")!, /skills\/pibbi\/herr-nilsson\/SKILL\.md/);
});

test("roleReminder says what pages.sh finds wrong with the ledger and the standing orders, and nothing when they are fine", () => {
	const agent = tmpState();
	const file = (name: string) => path.join(agent, "herr-nilsson", name);
	fs.mkdirSync(file(""));
	fs.writeFileSync(file("o_x.md"), "- a\n");
	const remind = () => roleReminder("herr-nilsson-x", { PI_CODING_AGENT_DIR: agent })!;
	assert.match(remind(), /then continue\.$/);
	fs.writeFileSync(file("o_x.md"), "x".repeat(9000));
	fs.writeFileSync(file("o_x.orders.md"), "- rule: old (until 2020-01-01)\n");
	assert.match(remind(), /then continue\.\n\npages\.sh check [^\n]*\no_x\.md is 9000 bytes, over 8192\no_x\.orders\.md line 1 expired on 2020-01-01: - rule: old \(until 2020-01-01\)$/);
});

test("mail waits out a compaction, then comes once with herr-nilsson's reminder only, which a busy session does not lose", async () => {
	const state = tmpState();
	const agent = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	mail(state, ["claim", "kid-box"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agent };
	let idle = false; // isIdle() is false while Pi compacts
	const h = harness(env, { idle: () => idle });
	h.start();
	mail(state, ["send", "kid-box", "from t7: ready #9"]);
	await tick();
	h.emit("session_compact");
	await tick(); // still busy: the run goes on after its compaction
	assert.equal(h.sent.length, 0);
	idle = true;
	await tick();
	h.stop();
	assert.equal(h.sent.length, 1);
	assert.match(h.sent[0].text, /^Compacted: re-read `[^`]*herr-nilsson\/SKILL\.md` \(you are herr-nilsson-x\)[^\n]*\n\nfrom t7: ready #9$/);
});

test("a failed compaction holds mail only until the session is idle; no reminder without a compaction", async () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	let idle = false;
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: () => idle });
	h.start();
	mail(state, ["send", "herr-nilsson-x", "one"]);
	await tick();
	assert.deepEqual(h.sent, []);
	idle = true;
	await tick();
	h.stop();
	assert.deepEqual(h.sent, [{ text: "one", options: undefined }]);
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

test("an idle claimed pane is never woken, however long it sits: only mail and a compaction's reminder start a turn", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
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

test("herr-nilsson has no handoff threshold: its pane is never prompted or handed off, however big, a quoted kickoff included", () => {
	const w: HandoffWatch = {};
	for (const tokens of [40_000, 130_000, 200_000, 400_000]) {
		assert.equal(handoffDue(w, ["herr-nilsson-x"], [], tokens), undefined, `${tokens}`);
		assert.equal(handoffDue(w, ["herr-nilsson-x"], [kickoff], tokens), undefined, `${tokens} with a kickoff quoted in its mail`);
	}
});

test("a session whose first settle is already past the point records it: the next prompt needs 10k growth", () => {
	const worker: HandoffWatch = {};
	assert.equal(handoffDue(worker, [], [kickoff], 140_000), undefined);
	assert.equal(handoffDue(worker, [], [kickoff], 149_999), undefined);
	assert.match(handoffDue(worker, [], [kickoff], 150_000)!.text, /^Context at ~150k/);
});

test("a session that already called handoff_session is left alone", () => {
	const done = { type: "message", message: { role: "toolResult", toolName: "handoff_session", details: { handedOff: true } } };
	const refused = { type: "message", message: { role: "toolResult", toolName: "handoff_session", details: {} } };
	assert.equal(handoffDue({ settled: true }, [], [kickoff, done], 150_000), undefined);
	assert.match(handoffDue({ settled: true }, [], [kickoff, refused], 150_000)!.text, /^Context at ~150k/);
});

test("an implementation session reporting to herr-nilsson is prompted past 130k, again after each 10k, never forced; other sessions never", () => {
	assert.equal(WORKER_HANDOFF_AT, 130_000);
	const w: HandoffWatch = {};
	// A successor's brief keeps the kickoff phrase; herr-nilsson's re-point of a live session says it plainly.
	const plain = { type: "message", message: { role: "user", content: "started by herr-nilsson-x" } };
	assert.equal(handoffDue(w, [], [kickoff], 100_000), undefined);
	assert.equal(handoffDue(w, [], [kickoff], 129_999), undefined);
	// The session reads its own inbox (spec5-owner): no herr-nilsson mailbox, so the kickoff decides.
	assert.deepEqual(handoffDue(w, ["spec5-owner"], [kickoff, reply(130_000)], 130_000), { text: workerHandoffPrompt("started by the dispatcher for herr-nilsson-x", 130_000) });
	assert.equal(
		workerHandoffPrompt("started by the dispatcher for herr-nilsson-x", 130_000),
		"Context at ~130k, past the implementation session's 130k handoff point. At your next natural stop, hand off to a fresh session (`auto-handoff` skill) with RESUME.md as its brief, keeping the kickoff line verbatim in the brief and `started by the dispatcher for herr-nilsson-x` in the focus.",
	);
	assert.equal(handoffDue(w, [], [kickoff], 139_999), undefined);
	assert.match(handoffDue(w, [], [kickoff], 140_000)!.text, /^Context at ~140k/);
	assert.match(handoffDue(w, [], [kickoff], 200_000)!.text, /^Context at ~200k/, "prompted again, never a forced /handoff-to");
	assert.match(handoffDue({ settled: true }, [], [plain], 140_000)!.text, /`started by herr-nilsson-x` in the focus/);
	assert.equal(handoffDue({ settled: true }, [], [reply(1), { type: "model_change" }], 200_000), undefined);
	assert.equal(handoffDue({ settled: true }, ["t7"], [{ type: "message", message: { role: "assistant", content: "started by herr-nilsson-x" } }], 200_000), undefined);
});

test("the extension prompts an idle implementation session past 130k once per 10k, never handing it off itself", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p1" });
	let branch: unknown[] = [kickoff, reply(10_000)];
	let pending = false;
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agentWithLedger() };
	const h = harness(env, { ctx: { hasPendingMessages: () => pending, sessionManager: { getBranch: () => branch }, getContextUsage: () => undefined } });
	h.start();
	h.emit("agent_settled", {});
	await tick();
	branch = [kickoff, reply(135_000)];
	h.emit("agent_settled", { aborted: true }); // Esc: the user is about to type
	pending = true; // a queued prompt runs first
	h.emit("agent_settled", {});
	await tick();
	assert.equal(h.sent.length, 0);
	pending = false;
	h.emit("agent_settled", {});
	await tick();
	h.emit("agent_settled", {}); // ignored, still under the next 10k: no forced handoff
	await tick();
	h.stop();
	assert.deepEqual(h.sent, [{ text: workerHandoffPrompt("started by the dispatcher for herr-nilsson-x", 135_000), options: undefined }]);
});

test("a new session or a compaction restarts the handoff watch", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p1" });
	let branch: unknown[] = [kickoff, reply(10_000)];
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agentWithLedger() };
	const h = harness(env, { ctx: { hasPendingMessages: () => false, sessionManager: { getBranch: () => branch }, getContextUsage: () => undefined } });
	const settle = async (tokens: number) => {
		branch = [kickoff, reply(tokens)];
		h.emit("agent_settled", {});
		await tick();
	};
	h.start();
	await settle(10_000);
	await settle(135_000); // prompted
	h.emit("session_compact");
	await settle(135_000); // first settle after it, past the point: recorded, not prompted
	await settle(145_000); // prompted
	h.emit("session_start");
	await settle(146_000); // first settle of a fresh session: recorded
	await settle(156_000); // prompted
	h.stop();
	assert.deepEqual(
		h.sent.map((s) => s.text.slice(0, 16)),
		["Context at ~135k", "Context at ~145k", "Context at ~156k"],
	);
});

test("no handoff prompt for a pane without a kickoff (herr-nilsson's included), a headless session, a busy one or a stale ctx; pi's estimate stands in for a report", async () => {
	const state = tmpState();
	mail(state, ["claim", "t7"], { pane: "w1:p1" });
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p2" });
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p3" });
	let tokens = 100_000;
	const ctx = (t?: number, branch: unknown[] = [kickoff]) => ({ hasPendingMessages: () => false, sessionManager: { getBranch: () => branch }, getContextUsage: () => ({ tokens: t ?? tokens }) });
	const other = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { ctx: ctx(200_000, []) });
	const headless = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p3" }, { hasUI: false, ctx: ctx(200_000) });
	const outside = harness({ XDG_STATE_HOME: state }, { ctx: ctx(200_000) });
	const busy = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p3" }, { idle: false, ctx: ctx(200_000) });
	const stale = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p3" }, { idle: () => { throw new Error("stale ctx"); }, ctx: ctx(200_000) });
	const empty = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p3" }, { ctx: { hasPendingMessages: () => false, sessionManager: { getBranch: () => [kickoff] }, getContextUsage: () => undefined } });
	const nilsson = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2", PI_CODING_AGENT_DIR: tmpState() }, { ctx: ctx(undefined, []) });
	const worker = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p3", PI_CODING_AGENT_DIR: tmpState() }, { ctx: ctx() });
	const all = [other, headless, outside, busy, stale, empty, nilsson, worker];
	for (const h of all) h.emit("agent_settled", {});
	await tick();
	tokens = 131_000;
	for (const h of all) h.emit("agent_settled", {});
	await tick();
	assert.deepEqual([...other.sent, ...headless.sent, ...outside.sent, ...busy.sent, ...stale.sent, ...empty.sent, ...nilsson.sent], []);
	assert.match(worker.sent[0].text, /^Context at ~131k, past the implementation session's/);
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

test("only urgent mail reaches a working session, on its next tool result, and leaves the mailbox once the session has it", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: false });
	h.start();
	const result = (toolCallId: string, parentToolCallId?: string) => h.emit("tool_result", { toolCallId, parentToolCallId, content: [] }) as any;
	const waits = () => fs.readdirSync(path.join(state, "herr-nilsson/mail/spec12-owner/new")).length;
	mail(state, ["send", "spec12-owner", "from x: later"]);
	assert.equal(result("a"), undefined);
	mail(state, ["send", "spec12-owner", "from x: urgent: stop"]);
	assert.equal(result("nested", "outer"), undefined);
	assert.deepEqual(result("b").content, [{ type: "text", text: "Mail that arrived while you worked:\n\nfrom x: urgent: stop" }]);
	assert.equal(result("c"), undefined);
	assert.equal(waits(), 2);
	h.emit("message_end", { message: { role: "toolResult", toolCallId: "b" } });
	assert.equal(waits(), 1);
	mail(state, ["send", "spec12-owner", "from herr-nilsson: urgent: instruction: stop, because x"]);
	assert.deepEqual(result("d").content, [{ type: "text", text: "Mail that arrived while you worked:\n\nfrom herr-nilsson: urgent: instruction i1: stop, because x" }]);
	h.emit("message_end", { message: { role: "toolResult", toolCallId: "d" } });
	await tick();
	h.stop();
	assert.deepEqual(h.sent, []);
});

test("a question in flight to the session when it is withdrawn is followed by the withdrawal; a refused one is removed", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: false });
	h.start();
	const result = (toolCallId: string) => h.emit("tool_result", { toolCallId, content: [] }) as any;
	const take = () => mail(state, ["take", "spec12-owner"]);
	mail(state, ["send", "spec12-owner", "from x: urgent: decide: A?"]);
	result("a"); // the session is being handed the question
	mail(state, ["send", "spec12-owner", "from x: withdraw q1: found it"]);
	h.emit("message_end", { message: { role: "toolResult", toolCallId: "a" } });
	assert.equal(take(), "from x: withdraw q1: found it\n");
	mail(state, ["send", "spec12-owner", "from x: urgent: decide: B?"]);
	result("b");
	h.emit("agent_settled", {}); // the run never recorded that result: the question is unread again
	mail(state, ["send", "spec12-owner", "from x: withdraw q2: found it"]);
	h.stop();
	assert.equal(take(), "");
});

test("a mail a withdrawal holds is left alone; one that cannot be renamed, or is gone once renamed, does no harm", async (t) => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	mail(state, ["send", "n", "from kid: one"]);
	const rename = fs.renameSync;
	const deliver = async (fake: (from: string, to: string) => void) => {
		t.mock.method(fs, "renameSync", fake as never);
		const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" });
		h.start();
		await tick();
		h.stop();
		t.mock.restoreAll();
		return h.sent.map((m) => m.text);
	};
	const fail = (code: string) => () => {
		throw Object.assign(new Error(code), { code });
	};
	assert.deepEqual(await deliver(fail("ENOENT")), []);
	assert.deepEqual(await deliver(fail("EACCES")), ["from kid: one"]);
	mail(state, ["send", "n", "from kid: two"]);
	assert.deepEqual(await deliver((from, to) => (rename(from, to), fs.rmSync(to))), []);
});

test("urgent mail reaches the session once, whichever takes it first: the tool result or mail.sh take", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: false });
	h.start();
	const result = (toolCallId: string) => h.emit("tool_result", { toolCallId, content: [] }) as any;
	const take = () => mail(state, ["take", "spec12-owner"]);

	mail(state, ["send", "spec12-owner", "from x: urgent: one"]);
	assert.match(result("a").content[0].text, /urgent: one$/);
	assert.equal(take(), "", "taken again while the result is on its way");
	h.emit("message_end", { message: { role: "toolResult", toolCallId: "a" } });
	assert.equal(take(), "");

	mail(state, ["send", "spec12-owner", "from x: urgent: two"]);
	assert.equal(take(), "from x: urgent: two\n");
	assert.equal(result("b"), undefined);

	// A result the run never recorded gives its mail back.
	mail(state, ["send", "spec12-owner", "from x: urgent: three"]);
	result("c");
	h.emit("agent_settled", { aborted: true });
	assert.equal(take(), "from x: urgent: three\n");
	h.stop();
});
