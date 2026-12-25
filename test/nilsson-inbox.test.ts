import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import inbox, { ledgerPath, mailRoot, mailboxesFor, roleReminder, waiting } from "../extensions/nilsson-inbox.ts";
import { fired } from "./fired.ts";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");

function tmpState() {
	return tmpDir("nilsson-inbox-");
}

/** Run mail.sh with XDG_STATE_HOME=state and the given pane; a state dir's first send counts its ids from 1. */
function mail(state: string, args: string[], opts: { pane?: string; input?: string } = {}) {
	const last = path.join(state, "herr-nilsson/mail-ids/last");
	if (args[0] === "send" && !fs.existsSync(last)) {
		fs.mkdirSync(path.dirname(last), { recursive: true });
		fs.writeFileSync(last, "0\n");
	}
	return execFileSync("bash", [MAIL, ...args], {
		// PIBBI_MAIL_FORWARDED: the mail stays here, so no real herdr machine is asked for the name.
		env: { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: opts.pane ?? "", PIBBI_MAIL_FORWARDED: "1" },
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

type Ctx = { hasPendingMessages?: () => boolean; sessionManager?: { getBranch: () => unknown[] } };

/** What the mailboxes `pane` reads hold, as one message. */
const collect = (root: string, pane: string) => mailboxesFor(root, pane).flatMap(waiting).map((m) => m.text).join("\n\n") || undefined;

function harness(
	env: NodeJS.ProcessEnv,
	opts: { hasUI?: boolean; idle?: boolean | (() => boolean); ctx?: Ctx; intervalMs?: number } = {},
) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => any>();
	const sent: { text: string; options: unknown }[] = [];
	const guards = fired();
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
		events: { on: () => () => {}, emit: guards.emit },
	};
	inbox(pi as never, { intervalMs: opts.intervalMs ?? 10, env });
	const idle = opts.idle;
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: typeof idle === "function" ? idle : () => idle ?? true, hasPendingMessages: () => false, sessionManager: { getBranch: (): unknown[] => [] }, ...opts.ctx };
	const emit = (n: string, e: unknown = {}) => handlers.get(n)?.(e, ctx);
	return { guards, start: () => emit("session_start"), stop: () => emit("session_shutdown"), emit, sent };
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
	assert.deepEqual(idle.guards.take(), ["nilsson-mail"]);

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
	// The production interval: the mocked clock runs every check, and at the harness's 10 ms that is 720,000 of them.
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { intervalMs: 1000 });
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

/** The dispatcher's kickoff of an implementation session for herr-nilsson, as Pi stores it. */
const kickoff = { type: "message", message: { role: "user", content: [{ type: "text", text: "/implement-spec 5 — started by the dispatcher for herr-nilsson-x: claim your inbox with /m/mail.sh claim spec5-owner; you report to herr-nilsson-x" }] } };

test("ledgerPath finds the repo's ledger in the agent dir, else undefined", () => {
	const agent = agentWithLedger();
	assert.equal(ledgerPath("x", { PI_CODING_AGENT_DIR: agent }), path.join(agent, "herr-nilsson", "daveHylde_X.md"));
	assert.equal(ledgerPath("y", { PI_CODING_AGENT_DIR: agent }), undefined);
	assert.equal(ledgerPath("x", { PI_CODING_AGENT_DIR: tmpState() }), undefined);
});

const REMINDER = "Compacted: re-read the skill or prompt your kickoff names, its standing orders and your worktree's RESUME.md, then continue.";

test("a delivered reminder records its guard once; a session owed none records nothing", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p1" });
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1", PI_CODING_AGENT_DIR: agentWithLedger() };
	for (const [branch, names] of [[[kickoff], ["reread-reminder"]], [[], []]] as const) {
		const h = harness(env, { ctx: { sessionManager: { getBranch: () => [...branch] } } });
		h.start();
		h.emit("session_compact");
		await tick();
		h.stop();
		assert.deepEqual(h.guards.take(), names);
	}
});

/** What a session_compact in `pane` sends, on the given session branch. */
async function afterCompaction(state: string, pane: string, branch: unknown[]) {
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: pane, PI_CODING_AGENT_DIR: agentWithLedger() };
	const h = harness(env, { ctx: { sessionManager: { getBranch: () => branch } } });
	h.start();
	h.emit("session_compact");
	await tick();
	h.stop();
	return h.sent.map((s) => s.text);
}

test("after a compaction an implementation session is reminded once, its kickoff still found on the branch", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p1" });
	const session = SessionManager.inMemory(state);
	session.appendMessage(kickoff.message as never);
	const kept = session.appendMessage({ role: "user", content: "later work", timestamp: 0 });
	session.appendCompaction("summary", kept, 150_000);
	assert.deepEqual(await afterCompaction(state, "w1:p1", session.getBranch()), [REMINDER]);
	// herr-nilsson's re-point of a live session says it plainly, and a session not yet claiming an inbox counts too.
	const plain = { type: "message", message: { role: "user", content: "started by herr-nilsson-x" } };
	assert.deepEqual(await afterCompaction(state, "w1:p2", [plain]), [REMINDER]);
});

test("after a compaction a session without a kickoff gets no reminder, and a herr-nilsson pane only its own", async () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	mail(state, ["claim", "t7"], { pane: "w1:p2" });
	const [own, ...more] = await afterCompaction(state, "w1:p1", [kickoff]); // a kickoff quoted in its mail
	assert.match(own, /^Compacted: re-read `[^`]*herr-nilsson\/SKILL\.md`/);
	assert.doesNotMatch(own, /your kickoff names/);
	assert.deepEqual(more, []);
	const quoted = { type: "message", message: { role: "assistant", content: "started by herr-nilsson-x" } };
	assert.deepEqual(await afterCompaction(state, "w1:p2", [quoted]), []);
});

test("a settled implementation session is never prompted to hand off, however big", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec5-owner"], { pane: "w1:p1" });
	const reply = (tokens: number) => ({ type: "message", message: { role: "assistant", usage: { totalTokens: tokens } } });
	let branch: unknown[] = [kickoff, reply(10_000)];
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	const h = harness(env, { ctx: { sessionManager: { getBranch: () => branch } } });
	h.start();
	for (const tokens of [10_000, 135_000, 200_000]) {
		branch = [kickoff, reply(tokens)];
		h.emit("agent_settled", {});
		await tick();
	}
	h.stop();
	assert.deepEqual(h.sent, []);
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
	assert.deepEqual(h.guards.take(), ["nilsson-mail", "nilsson-mail"], "one per mail appended to a result");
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

test("an urgent withdrawal of an instruction the session has read reaches it while it works", async () => {
	const state = tmpState();
	mail(state, ["claim", "spec12-owner"], { pane: "w1:p1" });
	const h = harness({ XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" }, { idle: false });
	h.start();
	const result = (toolCallId: string) => h.emit("tool_result", { toolCallId, content: [] }) as any;
	mail(state, ["send", "spec12-owner", "from x: urgent: instruction: stop, because y"]);
	const id = /instruction (i\d+):/.exec(result("a").content[0].text)?.[1];
	h.emit("message_end", { message: { role: "toolResult", toolCallId: "a" } });
	mail(state, ["send", "spec12-owner", `from x: urgent: withdraw ${id}: y is gone`]);
	assert.deepEqual(result("b").content, [{ type: "text", text: `Mail that arrived while you worked:\n\nfrom x: urgent: withdraw ${id}: y is gone` }]);
	h.stop();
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

/** What a restarted session sends at session_start, on the given session branch. */
async function afterRestart(state: string, pane: string, branch: unknown[]) {
	const env = { XDG_STATE_HOME: state, HERDR_PANE_ID: pane, PI_CODING_AGENT_DIR: agentWithLedger() };
	const h = harness(env, { ctx: { sessionManager: { getBranch: () => branch } } });
	h.start();
	await tick();
	h.stop();
	return h.sent.map((s) => s.text);
}

const compaction = { type: "compaction", summary: "s" };
const answer = { type: "message", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
const later = { type: "message", message: { role: "user", content: "go on" } };
const received = (content: string) => ({ type: "message", message: { role: "user", content } });

test("a restart before the reminder was delivered sets it again, until a reminder follows the compaction", async () => {
	const state = tmpState();
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction]), [REMINDER]);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, later, compaction, answer]), [REMINDER]);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction, later]), [REMINDER]);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction, received(`why "${REMINDER}"?`)]), [REMINDER]);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction, later, received(REMINDER)]), []);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction, received(`${REMINDER}\n\nfrom kid: one`)]), []);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff, compaction, received(REMINDER), compaction]), [REMINDER]);
	assert.deepEqual(await afterRestart(state, "w1:p1", [kickoff]), []);
});

test("a restarted herr-nilsson pane gets its reminder again only while no reminder follows the compaction", async () => {
	const state = tmpState();
	mail(state, ["claim", "herr-nilsson-x"], { pane: "w1:p1" });
	const sent = await afterRestart(state, "w1:p1", [compaction]);
	assert.equal(sent.length, 1);
	assert.match(sent[0], /^Compacted: re-read .*you are herr-nilsson-x/);
	assert.equal((await afterRestart(state, "w1:p1", [compaction, later])).length, 1);
	assert.deepEqual(await afterRestart(state, "w1:p1", [compaction, received(`${sent[0]}\n\nfrom kid: one`)]), []);
});
