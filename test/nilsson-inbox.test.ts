import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import inbox, { type HandoffWatch, WORKER_HANDOFF_AT, collect, handoffDue, ledgerPath, mailRoot, mailboxesFor, roleReminder, take, workerHandoffPrompt } from "../extensions/nilsson-inbox.ts";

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
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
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

test("an idle claimed pane is never woken, however long it sits: only mail starts a turn", async (t) => {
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

const STEP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../extensions/wizard/step.sh");

async function until(cond: () => boolean) {
	for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
	assert.ok(cond(), "timed out waiting");
}

/** A wizard agent's inbox: its state dir with a one-step plan, and the harness of its session. */
function wizardInbox(status: string, idle: () => boolean) {
	const state = tmpState();
	const dir = tmpState();
	fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ goal: "g", approved: "now", steps: [{ id: "1", status }] }));
	mail(state, ["claim", "wizard-g"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PIBBI_WIZARD_DIR: dir }, { idle });
	const setStatus = (s: string) => fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ goal: "g", approved: "now", steps: [{ id: "1", status: s }] }));
	return { state, dir, h, setStatus };
}

test("a wizard's mail sent mid-step is delivered only after the step's done marker, with nobody waiting on the step", async () => {
	// the agent gave up waiting (a timeout) and ended its turn: idle, the step still running
	const { state, dir, h } = wizardInbox("running", () => true);
	const release = path.join(dir, "release");
	const step = spawn("bash", [STEP, dir, "1", `while [ -d '${dir}' ] && [ ! -e '${release}' ]; do sleep 0.02; done`], { stdio: "ignore" });
	await until(() => fs.existsSync(path.join(dir, "running")));
	h.start();
	mail(state, ["send", "wizard-g", "from herr-nilsson-x: fyi"]);
	await tick();
	assert.deepEqual(h.sent, []);
	fs.writeFileSync(release, "");
	await until(() => h.sent.length > 0);
	h.stop();
	assert.ok(fs.existsSync(path.join(dir, "steps", "1.done")), "delivered after the marker");
	assert.deepEqual(h.sent, [{ text: "from herr-nilsson-x: fyi", options: undefined }]);
	step.kill();
});

test("a wizard's mail waits while its agent works on a running step, and arrives between steps", async () => {
	const { state, h, setStatus } = wizardInbox("running", () => false);
	h.start();
	mail(state, ["send", "wizard-g", "later"]);
	await tick();
	assert.deepEqual(h.sent, []);
	setStatus("done");
	await tick();
	h.stop();
	assert.deepEqual(h.sent, [{ text: "later", options: { deliverAs: "followUp" } }]);
});

test("an unreadable wizard plan holds no mail back", async () => {
	const { state, dir, h } = wizardInbox("running", () => false);
	fs.writeFileSync(path.join(dir, "plan.json"), "{ torn");
	h.start();
	mail(state, ["send", "wizard-g", "still arrives"]);
	await tick();
	h.stop();
	assert.equal(h.sent.length, 1);
});
