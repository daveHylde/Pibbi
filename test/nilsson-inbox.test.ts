import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import inbox, { DRIVE_WAKE, ORCHESTRATOR_HANDOFF_AT, collect, handoffDue, handoffPrompt, mailRoot, mailboxesFor, roleReminder, take } from "../extensions/nilsson-inbox.ts";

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

type Ctx = { hasPendingMessages?: () => boolean; sessionManager?: { getBranch: () => unknown[] }; getContextUsage?: () => { tokens: number } | undefined };

function harness(env: NodeJS.ProcessEnv, opts: { hasUI?: boolean; idle?: boolean | (() => boolean); driveEveryMs?: number; ctx?: Ctx } = {}) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
	};
	inbox(pi as never, { intervalMs: 10, env, driveEveryMs: opts.driveEveryMs });
	const idle = opts.idle;
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: typeof idle === "function" ? idle : () => idle ?? true, ...opts.ctx };
	const emit = (n: string, e: unknown = {}) => handlers.get(n)!(e, ctx);
	return { start: () => emit("session_start"), stop: () => emit("session_shutdown"), emit, sent };
}

const tick = () => new Promise((r) => setTimeout(r, 60));

test("the extension delivers this pane's mail as a new turn when idle and a follow-up while working", async () => {
	const state = tmpState();
	mail(state, ["claim", "n"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const idle = harness(env);
	idle.start();
	idle.start(); // a second session_start keeps one timer
	mail(state, ["send", "n", "hello"]);
	await tick();
	idle.stop();
	assert.deepEqual(idle.sent, [{ text: "hello", options: undefined }]);

	const busy = harness(env, { idle: false });
	busy.start();
	mail(state, ["send", "n", "later"]);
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
	// lille-gubben restarts: its old claim keeps the mailbox, so mail lands in new/ meanwhile, and the new pane's claim
	// only rewrites `pane`.
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["send", "lille-gubben-x", "from merge-train (o/x): merged #4"]);
	mail(state, ["claim", "lille-gubben-x"], { pane: "w2:p7" });
	const root = mailRoot({ XDG_STATE_HOME: state });
	assert.equal(collect(root, "w1:p1"), undefined);
	assert.equal(collect(root, "w2:p7"), "from merge-train (o/x): merged #4");
});

test("roleReminder names the role's skill and the repo's ledger, only for herr-nilsson and lille-gubben mailboxes", () => {
	const agent = tmpState();
	const env = { PI_CODING_AGENT_DIR: agent };
	assert.equal(roleReminder("t7", env, "/s"), undefined);
	assert.equal(roleReminder("merge-train", env, "/s"), undefined);
	assert.equal(
		roleReminder("lille-gubben-pibbi", env, "/s"),
		`Compacted: re-read \`/s/lille-gubben/SKILL.md\` (you are lille-gubben-pibbi) and the ledger \`${agent}/herr-nilsson/<owner_repo>.md\`, then continue.`,
	);
	fs.mkdirSync(path.join(agent, "herr-nilsson"));
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.md"), "");
	fs.writeFileSync(path.join(agent, "herr-nilsson", "daveHylde_Pibbi.nilsson.json"), "");
	assert.match(roleReminder("herr-nilsson-pibbi", env, "/s")!, /re-read `\/s\/herr-nilsson\/SKILL\.md` \(you are herr-nilsson-pibbi\) and the ledger `[^`]*\/herr-nilsson\/daveHylde_Pibbi\.md`/);
	assert.match(roleReminder("herr-nilsson-x", { HOME: "/h" }, "/s")!, /ledger `\/h\/\.pi\/agent\/herr-nilsson\/<owner_repo>\.md`/);
	assert.match(roleReminder("lille-gubben-x")!, /skills\/pibbi\/lille-gubben\/SKILL\.md/);
});

test("Pi refuses prompts while it compacts: mail waits until the compaction ends, then comes with a role reminder", async () => {
	const state = tmpState();
	const agent = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["claim", "kid-box"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agent };
	const h = harness(env, { idle: false }); // isIdle() is false while Pi compacts
	h.start();
	h.emit("session_before_compact");
	mail(state, ["send", "lille-gubben-x", "from t7: ready #9"]);
	await tick();
	assert.equal(h.sent.length, 0);
	h.emit("session_compact");
	await tick();
	h.stop();
	assert.equal(h.sent.length, 1);
	assert.deepEqual(h.sent[0].options, { deliverAs: "followUp" });
	assert.match(h.sent[0].text, /^Compacted: re-read `[^`]*lille-gubben\/SKILL\.md` \(you are lille-gubben-x\)[^\n]*\n\nfrom t7: ready #9$/);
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

test("an idle lille-gubben pane is woken for a Drive pass; busy panes and other mailboxes are not", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p2" });
	const lg = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { driveEveryMs: 30 });
	lg.start();
	await tick();
	lg.stop();
	assert.ok(lg.sent.length >= 1);
	assert.deepEqual(lg.sent[0], { text: DRIVE_WAKE, options: undefined });
	const hn = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { driveEveryMs: 30 });
	hn.start();
	let idle = false;
	const busy = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { driveEveryMs: 30, idle: () => idle });
	busy.start();
	await tick();
	hn.stop();
	assert.deepEqual(hn.sent, []);
	assert.equal(busy.sent.length, 0);
	idle = true;
	await tick();
	busy.stop();
	assert.deepEqual(busy.sent[0], { text: DRIVE_WAKE, options: undefined });
});

test("an orchestrator past 40k context is told to write the ledger and hand off; workers and smaller contexts are not", () => {
	assert.equal(ORCHESTRATOR_HANDOFF_AT, 40_000);
	assert.equal(handoffDue(["lille-gubben-pibbi"], 39_999), undefined);
	assert.equal(handoffDue(["t7", "merge-train"], 90_000), undefined);
	assert.equal(handoffDue([], 90_000), undefined);
	const lg = handoffDue(["kid-box", "lille-gubben-pibbi"], 41_600)!;
	assert.equal(lg, handoffPrompt("lille-gubben-pibbi", 41_600));
	assert.equal(
		lg,
		"Context at ~42k, past the orchestrator's 40k handoff point. Write the ledger now, then hand off to a fresh lille-gubben in this pane (`auto-handoff` skill, `handoff_session`) with the ledger as its brief.",
	);
	assert.equal(
		handoffDue(["herr-nilsson-pibbi"], 40_000),
		"Context at ~40k, past the orchestrator's 40k handoff point. The ledger is lille-gubben's: mail it now whatever the ledger lacks, then hand off to a fresh herr-nilsson in this pane (`auto-handoff` skill, `handoff_session`) with the ledger as its brief.",
	);
});

test("the handoff prompt comes once per crossing, again only after another 10k without a handoff", () => {
	assert.equal(handoffDue(["lille-gubben-x"], 49_999, 40_000), undefined);
	assert.match(handoffDue(["lille-gubben-x"], 50_000, 40_000)!, /^Context at ~50k/);
});

/** An assistant reply whose usage reports `tokens` of context. */
const reply = (tokens: number) => ({ type: "message", message: { role: "assistant", usage: { totalTokens: tokens } } });

test("the extension prompts an idle orchestrator pane to hand off once its run settles past 40k", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	let branch: unknown[] = [reply(45_000)];
	let pending = false;
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const h = harness(env, { ctx: { hasPendingMessages: () => pending, sessionManager: { getBranch: () => branch }, getContextUsage: () => undefined } });
	h.start();
	h.emit("agent_settled", { aborted: true }); // Esc: the user is about to type
	pending = true; // a queued prompt runs first
	h.emit("agent_settled", {});
	await tick();
	assert.equal(h.sent.length, 0);
	pending = false;
	h.emit("agent_settled", {});
	await tick();
	h.emit("agent_settled", {}); // same crossing: no second prompt
	branch = [reply(54_000)];
	h.emit("agent_settled", {});
	await tick();
	branch = [reply(55_000)];
	h.emit("agent_settled", {}); // another 10k grown since the last prompt
	await tick();
	h.emit("session_start"); // a fresh session starts counting again
	h.emit("agent_settled", {});
	await tick();
	h.stop();
	assert.deepEqual(
		h.sent.map((s) => s.text.slice(0, 15)),
		["Context at ~45k", "Context at ~55k", "Context at ~55k"],
	);
	assert.equal(h.sent[0].options, undefined);
});

test("no handoff prompt for a worker pane, a headless session, a busy one or a stale ctx; pi's estimate stands in for a report", async () => {
	const state = tmpState();
	mail(state, ["claim", "t7"], { pane: "w1:p1" });
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p2" });
	const ctx = (tokens: number) => ({ hasPendingMessages: () => false, sessionManager: { getBranch: () => [] }, getContextUsage: () => ({ tokens }) });
	const worker = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { ctx: ctx(90_000) });
	const headless = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { hasUI: false, ctx: ctx(90_000) });
	const outside = harness({ XDG_STATE_HOME: state }, { ctx: ctx(90_000) });
	const busy = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { idle: false, ctx: ctx(90_000) });
	const stale = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { idle: () => { throw new Error("stale ctx"); }, ctx: ctx(90_000) });
	const empty = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { ctx: { hasPendingMessages: () => false, sessionManager: { getBranch: () => [] }, getContextUsage: () => undefined } });
	const nilsson = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p2" }, { ctx: ctx(61_000) });
	for (const h of [worker, headless, outside, busy, stale, empty, nilsson]) h.emit("agent_settled", {});
	await tick();
	assert.deepEqual([...worker.sent, ...headless.sent, ...outside.sent, ...busy.sent, ...stale.sent, ...empty.sent], []);
	assert.match(nilsson.sent[0].text, /^Context at ~61k[^\n]*fresh herr-nilsson/);
});
