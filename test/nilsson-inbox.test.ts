import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import inbox, { DRIVE_WAKE, collect, driveWake, mailRoot, mailboxesFor, roleReminder, runDriveCheck, take, type DriveCheck } from "../extensions/nilsson-inbox.ts";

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

function harness(
	env: NodeJS.ProcessEnv,
	opts: { hasUI?: boolean; idle?: boolean | (() => boolean); driveEveryMs?: number; driveCheck?: DriveCheck } = {},
) {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const sent: { text: string; options: unknown }[] = [];
	const pi = {
		on: (n: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(n, h),
		sendUserMessage: (text: string, options: unknown) => sent.push({ text, options }),
	};
	inbox(pi as never, { intervalMs: 10, env, driveEveryMs: opts.driveEveryMs, driveCheck: opts.driveCheck ?? changed });
	const idle = opts.idle;
	const ctx = { hasUI: opts.hasUI ?? true, isIdle: typeof idle === "function" ? idle : () => idle ?? true };
	const emit = (n: string) => handlers.get(n)!({}, ctx);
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
