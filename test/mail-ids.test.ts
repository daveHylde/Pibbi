// mail.sh's ids and kinds, driven through its CLI: a temporary state dir and a fake herdr that logs what it is asked.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");
const HN = "w1:p1";
const OWNER = "w1:p2";
const dirs: string[] = [];
test.afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A state dir whose counter is at 0, or with `host` none yet, on a machine of that name. */
function org(host?: string) {
	const T = tmpDir("mail-ids-");
	dirs.push(T);
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "herdr"), `#!/bin/sh\n[ "$2" = prompt ] && printf '%s\\n' "$4" >>"${T}/prompted"\nexit 0\n`, { mode: 0o755 });
	if (host) {
		fs.writeFileSync(path.join(bin, "uname"), `#!/bin/sh\necho ${host}\n`, { mode: 0o755 });
		// One machine id for every host here: the counter's start then comes from the name alone, the same in every run.
		fs.writeFileSync(path.join(bin, "cat"), `#!/bin/sh\n[ "$1" = /etc/machine-id ] && exec echo 0123456789abcdef\nexec /bin/cat "$@"\n`, { mode: 0o755 });
	} else {
		fs.mkdirSync(path.join(T, "herr-nilsson/mail-ids"), { recursive: true });
		fs.writeFileSync(path.join(T, "herr-nilsson/mail-ids/last"), "0\n");
	}
	const env = (pane: string, more: Record<string, string> = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: T, HERDR_PANE_ID: pane, ...more });
	const run = (pane: string, args: string[], more?: Record<string, string>) => spawnSync("bash", [MAIL, ...args], { env: env(pane, more), encoding: "utf8" });
	const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
	assert.equal(run(HN, ["claim", "herr-nilsson-x"]).status, 0);
	assert.equal(run(OWNER, ["claim", "spec1-owner"]).status, 0);
	return {
		T,
		env,
		run,
		send: (pane: string, to: string, text: string, more?: Record<string, string>) => run(pane, ["send", to, text], more),
		take: (name: string) => run("", ["take", name]).stdout.replace(/\n$/, ""),
		issued: () => read(path.join(T, "herr-nilsson/mail-ids/issued")),
		prompted: () => read(path.join(T, "prompted")),
	};
}

test("a question and an instruction get an id from one counter, printed to the sender and shown to the receiver", () => {
	const o = org();
	const cases: [string, string, string, string, string][] = [
		[OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?", "q1", "from spec1-owner: decide q1: A or B?"],
		[OWNER, "herr-nilsson-x", "from spec1-owner: stuck: no access", "q2", "from spec1-owner: stuck q2: no access"],
		[OWNER, "herr-nilsson-x", "urgent: waiting: a card in tab spec 1", "q3", "urgent: waiting q3: a card in tab spec 1"],
		[HN, "spec1-owner", "from herr-nilsson: ask the user: merge #4?", "q4", "from herr-nilsson: ask the user q4: merge #4?"],
		[HN, "spec1-owner", "from herr-nilsson: urgent: instruction: stop, because Y would delete X", "i5", "from herr-nilsson: urgent: instruction i5: stop, because Y would delete X"],
		["", "herr-nilsson-x", "decide: merge #4?\nsecond line", "q6", "decide q6: merge #4?\nsecond line"],
	];
	for (const [pane, to, text, id, got] of cases) {
		const r = o.send(pane, to, text);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stdout, `${id}\n`, text);
		assert.equal(o.take(to), got);
	}
	assert.equal(
		o.issued(),
		[
			"q1\tspec1-owner\therr-nilsson-x\tdecide",
			"q2\tspec1-owner\therr-nilsson-x\tstuck",
			"q3\tspec1-owner\therr-nilsson-x\twaiting",
			"q4\therr-nilsson-x\tspec1-owner\task the user",
			"i5\therr-nilsson-x\tspec1-owner\tinstruction",
			"q6\t\therr-nilsson-x\tdecide",
			"",
		].join("\n"),
	);
});

test("a sender with no inbox is recorded by the name its mail starts with", () => {
	const o = org();
	o.send("w9:p9", "herr-nilsson-x", "from ask-a: decide: A?");
	assert.equal(o.issued(), "q1\task-a\therr-nilsson-x\tdecide\n");
});

test("a receiver with no inbox is prompted with the id, and the sender gets it", () => {
	const o = org();
	const r = o.send(HN, "grill-a", "from herr-nilsson: instruction: wait, because #3 comes first");
	assert.equal(r.stdout, "i1\n", r.stderr);
	assert.equal(o.prompted(), "from herr-nilsson: instruction i1: wait, because #3 comes first\n");
});

test("two senders at the same moment never get the same id", async () => {
	const o = org();
	const ids = await Promise.all(
		Array.from({ length: 30 }, (_, i) => {
			const p = spawn("bash", [MAIL, "send", "herr-nilsson-x", `from s${i}: decide: ${i}?`], { env: o.env("") });
			let out = "";
			p.stdout.on("data", (d) => (out += d));
			return new Promise<string>((done) => p.on("close", () => done(out.trim())));
		}),
	);
	assert.equal(new Set(ids).size, 30, ids.join(" "));
	assert.equal(o.issued().trim().split("\n").length, 30);
});

test("a mail that names an id, an answer without one and other mail get no new id", () => {
	const o = org();
	for (const text of [
		"from herr-nilsson: decided q17: A, because it is smaller",
		"from herr-nilsson: ask the user q17: A or B?",
		"from herr-nilsson: decided: A, because it is smaller",
		"from herr-nilsson: user asks: why?",
		"from herr-nilsson: incident: decided q17: stop",
		"from herr-nilsson: ask the user q18: C?",
		"from herr-nilsson: withdraw q18: #3 settles it",
		"waiting q17: a card",
		"from spec1-owner: progress: instruction i1 was half done",
	]) {
		// A session says the last two.
		const r = o.send(/^(waiting|from spec1)/.test(text) ? OWNER : HN, "spec1-owner", text);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stdout, "", text);
		assert.equal(o.take("spec1-owner"), text);
	}
	assert.equal(o.issued(), "");
});

test("from herr-nilsson to a session, anything but his kinds is refused with the list", () => {
	const o = org();
	for (const text of ["from herr-nilsson: stop for now", "stop for now", "from herr-nilsson: urgent: hold on", "from herr-nilsson: decide: A?", "from herr-nilsson: instruction i3: go, because x", "from herr-nilsson: withdraw: never mind"]) {
		const r = o.send(HN, "spec1-owner", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /not sent.*instruction:.*decided.*ask the user.*user asks:.*withdraw q<n>:.*withdraw i<n>:/s);
		assert.equal(r.stdout, "");
	}
	assert.equal(o.send(HN, "grill-a", "carry on").status, 4);
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.prompted(), "");
	assert.equal(o.issued(), "");
});

test("code, mail between herr-nilssons, mail to his own pane and mail from a session are not held to the kinds", () => {
	const o = org();
	o.run(HN, ["claim", "ci-w1p1"]);
	o.run("w1:p3", ["claim", "herr-nilsson-y"]);
	for (const [pane, to, more] of [
		[HN, "herr-nilsson-y", {}],
		[HN, "herr-nilsson", {}],
		// A peer under one of the old names (peers.sh).
		[HN, "hr-nilson-y", {}],
		[HN, "daddy-y", {}],
		[HN, "ci-w1p1", {}],
		[HN, "spec1-owner", { MAIL_FROM_CODE: "1" }],
		[OWNER, "spec2-owner", {}],
		["", "spec1-owner", {}],
	] as const) {
		const r = o.send(pane, to, "from x: merged #3", more);
		assert.equal(r.status, 0, `${pane} to ${to}: ${r.stderr}`);
	}
});

test("from herr-nilsson, a later item of another kind refuses the whole mail with the list", () => {
	const o = org();
	for (const text of [
		"from herr-nilsson: decided q1: yes, because x\nprogress: foo",
		"from herr-nilsson: decided q1: yes, because x\ndecide: which?",
		"from herr-nilsson: instruction: a, because x\n- urgent: stuck: no access",
		"from herr-nilsson: ask the user: A?\nwaiting q3: a card",
		"from herr-nilsson: decided: A, because x\ninstruction i3: go, because y",
	]) {
		const r = o.send(HN, "spec1-owner", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /not sent.*instruction:.*decided.*ask the user.*user asks:.*withdraw q<n>:/s, text);
		assert.equal(r.stdout, "");
	}
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.issued(), "");
	// The exempt senders and receivers may batch any kind.
	const text = "decided: A, because x\nprogress: foo";
	assert.equal(o.send(HN, "herr-nilsson-y", text).status, 0);
	assert.equal(o.send(HN, "spec1-owner", text, { MAIL_FROM_CODE: "1" }).status, 0);
});

test("an instruction that already carries an id needs its reason too, wherever it stands", () => {
	const o = org();
	for (const text of ["instruction i5: stop the deploy", "progress: x\nurgent: instruction i5: stop the deploy", "instruction i5: stop\ninstruction: b, because x"]) {
		const r = o.send(OWNER, "herr-nilsson-x", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /because <reason>/, text);
	}
	assert.equal(o.take("herr-nilsson-x"), "");
	assert.equal(o.issued(), "");
	const r = o.send(OWNER, "herr-nilsson-x", "instruction i5: stop, because x");
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, "");
});

test("an instruction without a reason is refused and nothing is delivered", () => {
	const o = org();
	for (const text of ["from herr-nilsson: instruction: stop", "from herr-nilsson: instruction: stop, because", "instruction: stop because   .", "from herr-nilsson: urgent: instruction: stop becausex y"]) {
		const r = o.send(HN, "spec1-owner", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /because <reason>/);
	}
	assert.equal(o.send(OWNER, "herr-nilsson-x", "instruction: stop").status, 4);
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.issued(), "");
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: instruction: stop,\nBecause the plan changed").status, 0);
});

test("a mail that could not be delivered is not recorded", () => {
	const o = org();
	fs.rmSync(path.join(o.T, "herr-nilsson/mail/herr-nilsson-x/tmp"), { recursive: true });
	const r = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.notEqual(r.status, 0);
	assert.equal(r.stdout, "");
	assert.equal(o.issued(), "");
});

test("a question with unread mail in a mailbox of the sender's pane is not sent, and the mail stays unread", () => {
	for (const text of ["from spec1-owner: decide: merge?", "stuck: no access", "urgent: waiting: a card", "waiting q17: a card", "Decide: A?"]) {
		for (const box of ["spec1-owner", "ci-w1p2"]) {
			const o = org();
			o.run(OWNER, ["claim", "ci-w1p2"]);
			o.send("", box, "from x: decided q1: yes");
			const r = o.send(OWNER, "herr-nilsson-x", text);
			assert.equal(r.status, 5, `${text}: ${r.stderr}`);
			assert.equal(r.stdout, "");
			assert.equal(r.stderr, `mail.sh: not sent: unread mail came first; run this alone and read all it prints, then send again if the question still stands: ${MAIL} take ${box}\n`);
			assert.equal(o.take(box), "from x: decided q1: yes");
			assert.equal(o.take("herr-nilsson-x"), "");
			assert.equal(o.issued(), "");
		}
	}
});

test("a question held back with its output cut off loses no mail (#705)", () => {
	const o = org();
	o.send("", "spec1-owner", "from x: one\nsecond line");
	const cut = spawnSync("bash", ["-c", '"$0" send herr-nilsson-x "waiting: a card" 2>&1 | tail -1', MAIL], { env: o.env(OWNER), encoding: "utf8" });
	assert.match(cut.stdout, /^mail\.sh: not sent: .* take spec1-owner\n$/);
	assert.equal(o.take("spec1-owner"), "from x: one\nsecond line");
});

test("take keeps what it printed in read/, the newest 200", () => {
	const o = org();
	const box = path.join(o.T, "herr-nilsson/mail/spec1-owner");
	fs.mkdirSync(path.join(box, "read"));
	for (let n = 100; n < 300; n++) fs.writeFileSync(path.join(box, "read", `${n}.msg`), "old");
	o.send("", "spec1-owner", "one");
	assert.equal(o.take("spec1-owner"), "one");
	assert.equal(o.take("spec1-owner"), "");
	const kept = fs.readdirSync(path.join(box, "read")).sort();
	assert.equal(kept.length, 200);
	assert.ok(!kept.includes("100.msg") && kept.includes("101.msg"), "the oldest goes");
	assert.ok(kept.some((f) => fs.readFileSync(path.join(box, "read", f), "utf8") === "one"));
	assert.deepEqual(fs.readdirSync(path.join(box, "cur")), []);
});

test("a question is held back however much mail is unread", () => {
	const o = org();
	const box = path.join(o.T, "herr-nilsson/mail/spec1-owner/new");
	for (let n = 0; n < 3000; n++) fs.writeFileSync(path.join(box, `1766527200000000000.${10000 + n}.desktop.msg`), "x");
	for (let i = 0; i < 5; i++) assert.equal(o.send(OWNER, "herr-nilsson-x", "decide: A?").status, 5);
	assert.equal(o.issued(), "");
});

test("take whose reader closes early leaves the mail it could not print unread", () => {
	const o = org();
	const box = path.join(o.T, "herr-nilsson/mail/spec1-owner");
	for (const n of [1, 2, 3]) fs.writeFileSync(path.join(box, "new", `${n}.msg`), `mail ${n}\n${"x".repeat(4_000_000)}`); // more than a pipe holds
	const r = spawnSync("bash", ["-c", '"$0" take spec1-owner | head -1', MAIL], { env: o.env(OWNER), encoding: "utf8" });
	assert.equal(r.stdout, "mail 1\n");
	assert.match(r.stderr, /the rest is still unread/);
	assert.deepEqual(fs.readdirSync(path.join(box, "cur")), []);
	assert.deepEqual(fs.readdirSync(path.join(box, "new")).sort(), ["1.msg", "2.msg", "3.msg"]);
});

test("take prints mail it cannot keep in read/, and says where it is", () => {
	const o = org();
	const box = path.join(o.T, "herr-nilsson/mail/spec1-owner");
	fs.writeFileSync(path.join(box, "read"), "");
	o.send("", "spec1-owner", "one");
	const r = o.run("", ["take", "spec1-owner"]);
	assert.equal(r.status, 0);
	assert.equal(r.stdout, "one\n");
	assert.match(r.stderr, /cannot keep a printed mail in .*read; it is in .*cur/);
	assert.equal(fs.readdirSync(path.join(box, "cur")).length, 1);
});

test("every mailbox of the pane with unread mail is named, and once they are read the question goes", () => {
	const o = org();
	o.run(OWNER, ["claim", "ci-w1p2"]);
	o.send("", "spec1-owner", "one");
	o.send("", "ci-w1p2", "ci #7: green");
	const r = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.equal(r.status, 5);
	assert.equal(r.stdout, "");
	assert.ok(r.stderr.endsWith(`: ${MAIL} take ci-w1p2; ${MAIL} take spec1-owner\n`), r.stderr);
	assert.deepEqual([o.take("ci-w1p2"), o.take("spec1-owner")], ["ci #7: green", "one"]);
	const again = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.equal(again.stdout, "q1\n", again.stderr);
});

test("other kinds of mail, and mail from code, are sent with mail unread", () => {
	const o = org();
	o.send("", "spec1-owner", "one");
	for (const [text, more] of [
		["from spec1-owner: progress: half", {}],
		["done: merged", {}],
		["ask the user: A?", {}],
		["withdraw q1: settled", {}],
		["decide: merge?", { MAIL_FROM_CODE: "1" }],
	] as const) {
		assert.equal(o.send(OWNER, "herr-nilsson-x", text, more).status, 0, text);
	}
	assert.equal(o.take("spec1-owner"), "one");
});

test("a mail the inbox extension is handing over is not unread: not printed, not removed, and holds no question back", () => {
	const o = org();
	const dir = path.join(o.T, "herr-nilsson/mail/spec1-owner/new");
	o.send("", "spec1-owner", "seen");
	const [file] = fs.readdirSync(dir);
	const seen = file.replace(/\.msg$/, ".seen");
	fs.renameSync(path.join(dir, file), path.join(dir, seen));
	const r = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, "q1\n");
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.run("", ["wait", "spec1-owner", "1"]).stdout, "");
	assert.deepEqual(fs.readdirSync(dir), [seen]);
});

test("a withdrawal without an id or a reason is refused and nothing is delivered", () => {
	const o = org();
	for (const [pane, to, text] of [
		[OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q1"],
		[OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q1:"],
		[OWNER, "herr-nilsson-x", "from spec1-owner: withdraw: never mind"],
		[OWNER, "herr-nilsson-x", "urgent: withdraw i3"],
		[HN, "spec1-owner", "from herr-nilsson: withdraw i3:"],
		[HN, "spec1-owner", "from herr-nilsson: withdraw q1: ."],
		[HN, "spec1-owner", "from herr-nilsson: decided q2: A, because x\nwithdraw q1:"],
	]) {
		const r = o.send(pane, to, text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /withdraw q<n>: <reason> or withdraw i<n>: <reason>/, text);
		assert.equal(o.take(to), "");
	}
});

test("only who asked a question or passed it on may withdraw it, herr-nilsson also one sent to him", () => {
	const o = org();
	const other = "w1:p3";
	o.run(other, ["claim", "spec2-owner"]);
	const refused = (pane: string, to: string, text: string, why: RegExp) => {
		const r = o.send(pane, to, text);
		assert.equal(r.status, 4, `${text}: ${r.stderr}`);
		assert.match(r.stderr, why, text);
		assert.equal(o.take(to), "", text);
	};
	const sent = (pane: string, to: string, text: string, more?: Record<string, string>) => assert.equal(o.send(pane, to, text, more).status, 0, text);
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A?"); // q1
	o.take("herr-nilsson-x");
	refused(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q11: mistyped", /no question q11 was asked/);
	refused(HN, "spec1-owner", "from herr-nilsson: withdraw q11: mistyped", /no question q11 was asked/);
	// Claiming another's name in the mail does not help a sender with an inbox of its own.
	refused(other, "herr-nilsson-x", "from spec2-owner: withdraw q1: not needed", /q1 is not yours/);
	sent(HN, "spec1-owner", "from herr-nilsson: withdraw q1: sent to him");
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user: B?"); // q2
	o.take("spec1-owner");
	refused(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q2: it was only sent to me", /q2 is not yours/);
	// Passed on in a later item of a batch: still his.
	sent(HN, "spec2-owner", "from herr-nilsson: decided: A, because x\nask the user q7: C?");
	o.take("spec2-owner");
	sent(HN, "spec2-owner", "from herr-nilsson: withdraw q7: passed on by him");
	o.take("spec2-owner");
	// One batch with a mistyped id withdraws nothing.
	refused(HN, "spec1-owner", "from herr-nilsson: withdraw q2: settled\nwithdraw q12: mistyped", /no question q12 was asked/);
	sent(HN, "spec1-owner", "from herr-nilsson: ask the user q2: B, still?");
	o.take("spec1-owner");
	// Nobody is recorded as having asked it, so anyone may.
	o.send("", "herr-nilsson-x", "decide: C?"); // q3
	sent(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q3: settled");
	// Another machine's mail.sh has checked it against its own records.
	sent("", "spec1-owner", "from x: withdraw q40: settled", { PIBBI_MAIL_FORWARDED: "1" });
});

test("an unread question that is withdrawn never reaches the receiver, from a session and from herr-nilsson", () => {
	const o = org();
	for (const [pane, to, ask, withdraw] of [
		[OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?\nA is smaller", "from spec1-owner: withdraw q1: found it in #3"],
		[HN, "spec1-owner", "from herr-nilsson: ask the user: merge #4?", "from herr-nilsson: urgent: withdraw q2: #4 is closed"],
	]) {
		o.send(pane, to, ask);
		const r = o.send(pane, to, withdraw);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stdout, "");
		assert.match(r.stderr, /removed .*unread mail, so nothing was sent/);
		assert.equal(o.take(to), "");
	}
});

test("a receiver that has read the question gets the withdrawal, one without a mailbox too", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?");
	o.take("herr-nilsson-x");
	assert.equal(o.send(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q1: found it").status, 0);
	assert.equal(o.take("herr-nilsson-x"), "from spec1-owner: withdraw q1: found it");
	o.send(HN, "grill-a", "from herr-nilsson: ask the user: A?");
	o.send(HN, "grill-a", "from herr-nilsson: withdraw q2: settled");
	assert.equal(o.prompted(), "from herr-nilsson: ask the user q2: A?\nfrom herr-nilsson: withdraw q2: settled\n");
});

test("a question passed on loses its unread copies on both sides, and whoever knows it is told", () => {
	const o = org();
	// herr-nilsson sends it back; the asker has not read that, and withdraws.
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?");
	o.take("herr-nilsson-x");
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user q1: A or B?");
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q1: found it");
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.take("herr-nilsson-x"), "from spec1-owner: withdraw q1: found it");
	// herr-nilsson withdraws it: the asker knows the question though its copy is unread, and `waiting` is unread by him.
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: C or D?");
	o.take("herr-nilsson-x");
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user q2: C or D?");
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: waiting q2: card open in tab spec 1");
	o.send(HN, "spec1-owner", "from herr-nilsson: withdraw q2: #3 settles it");
	assert.equal(o.take("herr-nilsson-x"), "");
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: withdraw q2: #3 settles it");
	// Read once and sent again: the second copy goes, and the receiver is still told.
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user: E?");
	o.take("spec1-owner");
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user q3: E, still?");
	o.send(HN, "spec1-owner", "from herr-nilsson: withdraw q3: no");
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: withdraw q3: no");
});

test("removing a question from unread mail leaves its other items", () => {
	const o = org();
	const batch = "from herr-nilsson: urgent: ask the user q7: A?\nor B?\ndecided q8: yes, because x\nask the user q9: C?\ninstruction: stop, because y";
	o.send(HN, "spec1-owner", batch);
	o.send(HN, "spec1-owner", "from herr-nilsson: withdraw q7: gone");
	o.send(HN, "spec1-owner", "from herr-nilsson: withdraw q9: gone");
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: urgent: decided q8: yes, because x\ninstruction i1: stop, because y");
	// Items on one line cannot be told apart for certain: the mail stays whole and the withdrawal follows.
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user q10: A? decided q11: yes, because x");
	o.send(HN, "spec1-owner", "from herr-nilsson: withdraw q10: gone");
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: ask the user q10: A? decided q11: yes, because x\n\nfrom herr-nilsson: withdraw q10: gone");
});

test("an answer to a withdrawn question is refused with the reason, one without an id is delivered", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?");
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: withdraw q1: found it in #3");
	for (const text of [
		"from herr-nilsson: decided q1: A, because x",
		"from herr-nilsson: decided q9: yes, because x\ndecided q1: A, because x",
		"from herr-nilsson: decided q9: yes, because x; decided q1: A, because x",
		"from herr-nilsson: ask the user q1: A or B?",
	]) {
		const r = o.send(HN, "spec1-owner", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /q1 was withdrawn by spec1-owner: found it in #3/);
	}
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: decided: A, because x").status, 0);
});

test("a question is recorded before it is delivered, so a quick answer or withdrawal finds it", () => {
	const o = org();
	fs.writeFileSync(path.join(o.T, "bin/herdr"), `#!/bin/sh\n[ "$2" = prompt ] && cp "${o.T}/herr-nilsson/mail-ids/issued" "${o.T}/seen"\nexit 0\n`);
	o.send(OWNER, "grill-a", "from spec1-owner: decide: A?");
	assert.equal(fs.readFileSync(path.join(o.T, "seen"), "utf8"), "q1\tspec1-owner\tgrill-a\tdecide\n");
});

test("only who sent an instruction may withdraw it", () => {
	const o = org();
	const other = "w1:p3";
	o.run(other, ["claim", "spec2-owner"]);
	o.send(HN, "spec1-owner", "from herr-nilsson: instruction: stop, because x"); // i1
	o.take("spec1-owner");
	for (const [pane, to, text, why] of [
		[HN, "spec1-owner", "from herr-nilsson: withdraw i11: mistyped", /no instruction i11 was sent/],
		[other, "spec1-owner", "from spec2-owner: withdraw i1: not needed", /i1 is not yours to withdraw: you neither sent it nor passed it on/],
		[OWNER, "herr-nilsson-x", "from spec1-owner: withdraw i1: it was only sent to me", /i1 is not yours/],
	] as const) {
		const r = o.send(pane, to, text);
		assert.equal(r.status, 4, `${text}: ${r.stderr}`);
		assert.match(r.stderr, why, text);
		assert.equal(o.take(to), "", text);
	}
});

test("a herr-nilsson may not withdraw an instruction that was only sent to him", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: instruction: stop, because x"); // i1
	const r = o.send(HN, "spec1-owner", "from herr-nilsson: withdraw i1: not needed");
	assert.equal(r.status, 4, r.stderr);
	assert.match(r.stderr, /i1 is not yours to withdraw: you neither sent it nor passed it on/);
	assert.equal(o.take("herr-nilsson-x"), "from spec1-owner: instruction i1: stop, because x");
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(fs.existsSync(path.join(o.T, "herr-nilsson/mail-ids/withdrawn")), false);
});

test("an unread instruction that is withdrawn never reaches the receiver, its batch's other items do", () => {
	const o = org();
	o.send(HN, "spec1-owner", "from herr-nilsson: instruction: stop, because y");
	const r = o.send(HN, "spec1-owner", "from herr-nilsson: urgent: withdraw i1: y is gone");
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stderr, /i1 withdrawn: removed .*unread mail, so nothing was sent/);
	assert.equal(o.take("spec1-owner"), "");
	o.send(HN, "spec1-owner", "from herr-nilsson: urgent: instruction: stop,\nbecause y\ndecided q8: yes, because x\ninstruction: go, because z");
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: withdraw i2: y is gone").status, 0);
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: urgent: decided q8: yes, because x\ninstruction i3: go, because z");
});

test("a receiver that has read the instruction gets the withdrawal, and it is not sent again", () => {
	const o = org();
	o.send(HN, "spec1-owner", "from herr-nilsson: instruction: stop, because y");
	o.take("spec1-owner");
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: withdraw i1: y is gone").status, 0);
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: withdraw i1: y is gone");
	const r = o.send(HN, "spec1-owner", "instruction i1: stop, because y", { MAIL_FROM_CODE: "1" });
	assert.equal(r.status, 4, r.stderr);
	assert.match(r.stderr, /i1 was withdrawn by herr-nilsson-x: y is gone/);
	assert.equal(o.take("spec1-owner"), "");
});

test("an instruction read once and sent again loses its unread copy, and the receiver is still told", () => {
	const o = org();
	o.run("w1:p3", ["claim", "herr-nilsson-y"]);
	o.send(HN, "herr-nilsson-y", "from herr-nilsson-x: instruction: wait, because y");
	o.take("herr-nilsson-y");
	o.send(HN, "herr-nilsson-y", "from herr-nilsson-x: instruction i1: wait, because y");
	assert.equal(o.send(HN, "herr-nilsson-y", "from herr-nilsson-x: withdraw i1: done").status, 0);
	assert.equal(o.take("herr-nilsson-y"), "from herr-nilsson-x: withdraw i1: done");
});

/** A machine that has made no id yet, and the id of its first question, unread by `spec1-owner`'s herr-nilsson. */
function machine(host: string) {
	const o = org(host);
	const r = o.send(OWNER, "herr-nilsson-x", `from spec1-owner: decide: on ${host}?`);
	assert.equal(r.status, 0, r.stderr);
	return { ...o, id: r.stdout.trim() };
}

test("two machines count from different thousands, so one's forwarded withdrawal leaves the other's question alone", () => {
	const here = machine("desk");
	const there = machine("laptop");
	assert.notEqual(there.id, here.id);
	for (const { id } of [here, there]) assert.match(id, /^q[1-9]\d\d001$/);
	const text = `from x: withdraw ${there.id}: settled there`;
	const r = here.send("", "herr-nilsson-x", text, { PIBBI_MAIL_FORWARDED: "1" });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(here.take("herr-nilsson-x"), `from spec1-owner: decide ${here.id}: on desk?\n\n${text}`);
	assert.equal(here.send(HN, "spec1-owner", `from herr-nilsson: decided ${here.id}: yes, because x`).status, 0);
	assert.equal(here.send(OWNER, "herr-nilsson-x", "from spec1-owner: progress: x").status, 0);
	// The counter goes on from there.
	here.take("spec1-owner");
	assert.equal(here.send(OWNER, "herr-nilsson-x", "decide: again?").stdout, `q${Number(here.id.slice(1)) + 1}\n`);
});

test("every item of a mail gets its id, printed one per line and recorded", () => {
	const o = org();
	const r = o.send(HN, "spec1-owner", "from herr-nilsson: decided q7: yes, because x\ninstruction: stop the deploy,\nbecause y\nask the user: A?\nor B?\n- urgent: instruction: go, because z\n");
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, "i1\nq2\ni3\n");
	assert.equal(o.take("spec1-owner"), "from herr-nilsson: decided q7: yes, because x\ninstruction i1: stop the deploy,\nbecause y\nask the user q2: A?\nor B?\n- urgent: instruction i3: go, because z\n");
	assert.equal(
		o.issued(),
		["i1\therr-nilsson-x\tspec1-owner\tinstruction", "q2\therr-nilsson-x\tspec1-owner\task the user", "i3\therr-nilsson-x\tspec1-owner\tinstruction", ""].join("\n"),
	);
	const s = o.send(OWNER, "herr-nilsson-x", "from spec1-owner: progress: half\nstuck: no access\nwaiting: a card");
	assert.equal(s.stdout, "q4\nq5\n", s.stderr);
	assert.equal(o.take("herr-nilsson-x"), "from spec1-owner: progress: half\nstuck q4: no access\nwaiting q5: a card");
});

test("an instruction without its own reason refuses the whole mail, wherever it stands", () => {
	const o = org();
	for (const text of [
		"from herr-nilsson: decided q1: yes, because x\ninstruction: stop the deploy",
		"from herr-nilsson: instruction: a, because x\ninstruction: stop the deploy",
		"from herr-nilsson: instruction: stop the deploy\ninstruction: b, because x",
		"from herr-nilsson: ask the user: A?\n- instruction: stop",
	]) {
		const r = o.send(HN, "spec1-owner", text);
		assert.equal(r.status, 4, text);
		assert.match(r.stderr, /because <reason>/, text);
		assert.equal(r.stdout, "");
	}
	assert.equal(o.take("spec1-owner"), "");
	assert.equal(o.issued(), "");
});

test("unread mail holds back a mail that asks in any item, code's excepted", () => {
	const o = org();
	for (const text of ["from spec1-owner: progress: x\ndecide: merge?", "done: x\n- stuck: no access", "progress: x\nurgent: waiting q3: a card"]) {
		o.send("", "spec1-owner", "one");
		const r = o.send(OWNER, "herr-nilsson-x", text);
		assert.equal(r.status, 5, `${text}: ${r.stderr}`);
		assert.equal(r.stdout, "");
		assert.equal(o.take("spec1-owner"), "one");
		assert.equal(o.take("herr-nilsson-x"), "");
	}
	o.send("", "spec1-owner", "one");
	assert.equal(o.send(OWNER, "herr-nilsson-x", "done: x\ndecide: merge?", { MAIL_FROM_CODE: "1" }).stdout, "q1\n");
});

const DROPPED = "from dispatcher: urgent: withdraw all: #565 was closed as not planned\ninstruction: stop all work on #565, because it was closed as not planned";
const CODE = { MAIL_FROM_CODE: "1" };
const withdrawnIn = (o: ReturnType<typeof org>) => {
	const file = path.join(o.T, "herr-nilsson/mail-ids/withdrawn");
	return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

test("withdraw all is code's alone and says why", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?");
	for (const [pane, text, more] of [
		[HN, "from herr-nilsson: withdraw all: #565 is closed", undefined],
		[OWNER, "withdraw all: #565 is closed", undefined],
		["", "from dispatcher: withdraw all:", CODE],
		["", "from dispatcher: withdraw all", CODE],
		["", "from dispatcher: progress: on it\nwithdraw all:  ", CODE],
	] as const) {
		const r = o.send(pane, "spec1-owner", text, more);
		assert.equal(r.status, 4, `${text}: ${r.stderr}`);
	}
	assert.equal(withdrawnIn(o), "");
	assert.equal(o.take("spec1-owner"), "");
});

test("withdraw all takes back every question open with the receiver, cuts them from unread mail and is delivered", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?"); // q1
	assert.equal(o.take("herr-nilsson-x"), "from spec1-owner: decide q1: A or B?");
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: waiting: a card in my tab"); // q2
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user: merge #4?"); // q3
	o.send("", "herr-nilsson-x", "from ask-a: decide: C?"); // q4, another's
	o.send(HN, "spec1-owner", "from herr-nilsson: instruction: wait, because #3 comes first"); // i5
	const r = o.send("", "spec1-owner", DROPPED, CODE);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(withdrawnIn(o), ["q1", "q2", "q3"].map((q) => `${q}\tdispatcher\t#565 was closed as not planned\n`).join(""));
	assert.equal(o.take("herr-nilsson-x"), "from ask-a: decide q4: C?");
	assert.equal(o.take("spec1-owner"), `from herr-nilsson: instruction i5: wait, because #3 comes first\n\n${DROPPED.replace("instruction:", "instruction i6:")}`);
	const answer = o.send(HN, "spec1-owner", "from herr-nilsson: decided q3: merge, because green");
	assert.equal(answer.status, 4);
	assert.match(answer.stderr, /q3 was withdrawn by dispatcher: #565/);
	// a second time records nothing twice, and is delivered all the same
	assert.equal(o.send("", "spec1-owner", DROPPED, CODE).status, 0);
	assert.equal(withdrawnIn(o).split("\n").length, 4);
});

test("a withdraw all forwarded from another machine is delivered", () => {
	const o = org();
	const r = o.send("", "spec1-owner", DROPPED.replace("instruction:", "instruction i900007:"), { PIBBI_MAIL_FORWARDED: "1" });
	assert.equal(r.status, 0, r.stderr);
	assert.match(o.take("spec1-owner"), /withdraw all: #565/);
});

test("a withdraw all that is not delivered takes nothing back", () => {
	const o = org();
	o.send("", "herr-nilsson-x", "from gone-a: decide: A?");
	o.send("", "herr-nilsson-x", "from gone-a: waiting: a card in my tab");
	fs.writeFileSync(path.join(o.T, "bin/herdr"), "#!/bin/sh\n[ \"$2\" = prompt ] && exit 1\nexit 0\n", { mode: 0o755 });
	assert.notEqual(o.send("", "gone-a", DROPPED, CODE).status, 0);
	assert.notEqual(o.send(HN, "gone-a", "from herr-nilsson: withdraw q1: dropped").status, 0);
	assert.equal(withdrawnIn(o), "");
	assert.equal(o.take("herr-nilsson-x"), "from gone-a: decide q1: A?\n\nfrom gone-a: waiting q2: a card in my tab");
});

test("withdraw all leaves a question already answered, whose answer can still be corrected (#565)", () => {
	const o = org();
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: A or B?"); // q1
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: C or D?"); // q2
	o.send(OWNER, "herr-nilsson-x", "from spec1-owner: decide: E or F?"); // q3, never answered
	o.send(HN, "spec1-owner", "from herr-nilsson: ask the user: merge #4?"); // q4
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: decided q1: A, because x; decided q2: C, because y").status, 0);
	assert.equal(o.send(HN, "spec1-owner", "from herr-nilsson: user asks: how far?\ndecided q4: merge, because green").status, 0);
	assert.equal(o.send("", "spec1-owner", DROPPED, CODE).status, 0);
	assert.equal(withdrawnIn(o), "q3\tdispatcher\t#565 was closed as not planned\n");
	const correction = o.send(HN, "spec1-owner", "from herr-nilsson: decided q1: B after all, because z");
	assert.equal(correction.status, 0, correction.stderr);
});

test("an answer that is not delivered leaves its question open (#565)", () => {
	const o = org();
	o.send("", "herr-nilsson-x", "from gone-a: decide: A?");
	const herdr = path.join(o.T, "bin/herdr");
	fs.writeFileSync(herdr, "#!/bin/sh\n[ \"$2\" = prompt ] && exit 1\nexit 0\n", { mode: 0o755 });
	assert.notEqual(o.send(HN, "gone-a", "from herr-nilsson: decided q1: A, because x").status, 0);
	fs.writeFileSync(herdr, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	assert.equal(o.send("", "gone-a", DROPPED, CODE).status, 0);
	assert.match(withdrawnIn(o), /^q1\t/);
});
