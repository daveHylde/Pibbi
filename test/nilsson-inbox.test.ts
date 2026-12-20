import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import inbox, { DRIVE_WAKE, type DriveCheck, type HandoffWatch, ORCHESTRATOR_HANDOFF_AT, WORKER_HANDOFF_AT, collect, driveWake, handoffDue, handoffFocus, handoffPrompt, ledgerPath, mailRoot, mailboxesFor, roleReminder, runDriveCheck, take, workerHandoffPrompt } from "../extensions/nilsson-inbox.ts";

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

/** A drive check that always reports `prs: #1 new`, as drive-check.sh does when the org changed. */
const changed: DriveCheck = async () => ({ code: 0, out: "prs: #1 new\n" });

type Ctx = { hasPendingMessages?: () => boolean; sessionManager?: { getBranch: () => unknown[] }; getContextUsage?: () => { tokens: number } | undefined };

function harness(
	env: NodeJS.ProcessEnv,
	opts: { hasUI?: boolean; idle?: boolean | (() => boolean); driveEveryMs?: number; driveCheck?: DriveCheck; ctx?: Ctx } = {},
) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
	};
	inbox(pi as never, { intervalMs: 10, env, driveEveryMs: opts.driveEveryMs, driveCheck: opts.driveCheck ?? changed });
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

test("an idle lille-gubben pane whose drive check found a change is woken for a Drive pass; busy panes and other mailboxes are not", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p2" });
	const checked: string[] = [];
	const lg = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { driveEveryMs: 30, driveCheck: async (name) => (checked.push(name), { code: 0, out: "prs: #1 new\n" }) });
	lg.start();
	await tick();
	lg.stop();
	assert.ok(lg.sent.length >= 1);
	assert.equal(checked[0], "lille-gubben-x");
	assert.deepEqual(lg.sent[0], { text: `drive: prs: #1 new\n\n${DRIVE_WAKE}`, options: undefined });
	assert.equal(driveWake({ code: 0, out: "prs: #1 new\n" }), lg.sent[0].text);
	assert.match(DRIVE_WAKE, /Run a Drive pass \(lille-gubben § 3\. Drive\)/);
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
	assert.deepEqual(busy.sent[0], { text: `drive: prs: #1 new\n\n${DRIVE_WAKE}`, options: undefined });
});

const settle = () => new Promise((r) => setTimeout(r, 200));

test("an unchanged org (drive check exits 1) wakes no one, hours later too, and the check runs again each idle interval", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	let calls = 0;
	const realNow = Date.now;
	let skew = 0;
	Date.now = () => realNow() + skew;
	try {
		const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { driveEveryMs: 30, driveCheck: async () => (calls++, { code: 1, out: "" }) });
		h.start();
		await settle();
		skew = 3 * 60 * 60_000; // three hours without a wake: still nothing changed, so still no wake
		await settle();
		h.stop();
		assert.deepEqual(h.sent, []);
		assert.ok(calls >= 2, `checked ${calls} times`);
	} finally {
		Date.now = realNow;
	}
});

test("a failed drive check wakes the pane with its error", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { driveEveryMs: 30, driveCheck: async () => ({ code: 2, out: "drive-check: gh pr list failed: HTTP 502" }) });
	h.start();
	await tick();
	h.stop();
	assert.equal(h.sent[0].text, `drive: drive-check: gh pr list failed: HTTP 502\n\n${DRIVE_WAKE}`);
});

test("a drive check that crashes with no stdout wakes the pane saying it failed, with its exit code and last error, never as a quiet org", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	const h = harness(
		{ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" },
		{ driveEveryMs: 30, driveCheck: async () => ({ code: 127, out: "", err: "bash: drive-check.sh: No such file or directory" }) },
	);
	h.start();
	await tick();
	h.stop();
	assert.equal(h.sent[0].text, `drive: the drive check failed (exit 127): bash: drive-check.sh: No such file or directory\n\n${DRIVE_WAKE}`);
	assert.equal(driveWake({ code: 139, out: "\n" }), `drive: the drive check failed (exit 139).\n\n${DRIVE_WAKE}`);
});

test("one drive check runs at a time, and its wake waits out a compaction", async () => {
	const state = tmpState();
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
	let calls = 0;
	let release: (r: { code: number; out: string }) => void = () => {};
	let idle = true;
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: () => idle, driveEveryMs: 20, driveCheck: () => (calls++, new Promise((r) => (release = r))) });
	h.start();
	await tick();
	assert.equal(calls, 1);
	idle = false; // isIdle() is false while Pi compacts
	h.emit("session_before_compact");
	release({ code: 0, out: "issues: #3 new" });
	await tick();
	assert.equal(h.sent.length, 0);
	h.emit("session_compact_failed");
	await tick();
	h.stop();
	assert.equal(h.sent[0].text, `drive: issues: #3 new\n\n${DRIVE_WAKE}`);
});

test("runDriveCheck reports the script's exit code and output; a command that cannot start counts as an error", async () => {
	const dir = tmpState();
	const script = path.join(dir, "check.sh");
	fs.writeFileSync(script, 'echo "box $1"; exit "$CODE"\n');
	process.env.CODE = "0";
	assert.deepEqual(await runDriveCheck("lille-gubben-x", ["bash", script]), { code: 0, out: "box lille-gubben-x\n", err: "" });
	process.env.CODE = "1";
	assert.deepEqual(await runDriveCheck("lille-gubben-x", ["bash", script]), { code: 1, out: "box lille-gubben-x\n", err: "" });
	delete process.env.CODE;
	const crash = path.join(dir, "crash.sh");
	fs.writeFileSync(crash, 'echo first >&2; echo "jq: error: bad input" >&2; echo >&2; exit 127\n');
	assert.deepEqual(await runDriveCheck("lille-gubben-x", ["bash", crash]), { code: 127, out: "", err: "jq: error: bad input" });
	const missing = await runDriveCheck("lille-gubben-x", [path.join(dir, "nonexistent")]);
	assert.equal(missing.code, 2);
	assert.equal(missing.out, "");
	assert.match(missing.err, /ENOENT/);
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

/** lille-gubben's kickoff of an implementation session, as Pi stores it. */
const kickoff = { type: "message", message: { role: "user", content: [{ type: "text", text: "/implement-spec 5 — started by lille-gubben-x: you report to lille-gubben-x" }] } };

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

test("an implementation session lille-gubben started is prompted past 130k, again after each 10k, never forced; other sessions never", () => {
	assert.equal(WORKER_HANDOFF_AT, 130_000);
	const env = { PI_CODING_AGENT_DIR: agentWithLedger() };
	const w: HandoffWatch = {};
	const plain = { type: "message", message: { role: "user", content: "started by lille-gubben-x" } };
	assert.equal(handoffDue(w, [], [kickoff], 100_000, env), undefined);
	assert.equal(handoffDue(w, [], [kickoff], 129_999, env), undefined);
	assert.deepEqual(handoffDue(w, ["t7"], [kickoff, reply(130_000)], 130_000, env), { text: workerHandoffPrompt("lille-gubben-x", 130_000) });
	assert.equal(
		workerHandoffPrompt("lille-gubben-x", 130_000),
		"Context at ~130k, past the implementation session's 130k handoff point. At your next natural stop, hand off to a fresh session (`auto-handoff` skill) with RESUME.md as its brief, keeping `started by lille-gubben-x` verbatim in the brief and in the focus.",
	);
	assert.equal(handoffDue(w, [], [kickoff], 139_999, env), undefined);
	assert.match(handoffDue(w, [], [kickoff], 140_000, env)!.text, /^Context at ~140k/);
	assert.match(handoffDue({ settled: true }, [], [plain], 140_000, env)!.text, /keeping `started by lille-gubben-x`/);
	assert.equal(handoffDue({ settled: true }, [], [reply(1), { type: "model_change" }], 200_000, env), undefined);
	assert.equal(handoffDue({ settled: true }, ["t7"], [{ type: "message", message: { role: "assistant", content: "started by lille-gubben-x" } }], 200_000, env), undefined);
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
	mail(state, ["claim", "lille-gubben-x"], { pane: "w1:p1" });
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
