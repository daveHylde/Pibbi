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

function org() {
	const T = tmpDir("mail-ids-");
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "herdr"), `#!/bin/sh\n[ "$2" = prompt ] && printf '%s\\n' "$4" >>"${T}/prompted"\nexit 0\n`, { mode: 0o755 });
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
		"from herr-nilsson: withdraw q17: #3 settles it",
		"from herr-nilsson: decided: A, because it is smaller",
		"from herr-nilsson: user asks: why?",
		"from herr-nilsson: incident: decided q17: stop",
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
		assert.match(r.stderr, /not sent.*instruction:.*decided.*ask the user.*user asks:.*withdraw q<n>:/s);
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
		[HN, "ci-w1p1", {}],
		[HN, "spec1-owner", { MAIL_FROM_CODE: "1" }],
		[OWNER, "spec2-owner", {}],
		["", "spec1-owner", {}],
	] as const) {
		const r = o.send(pane, to, "from x: merged #3", more);
		assert.equal(r.status, 0, `${pane} to ${to}: ${r.stderr}`);
	}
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

test("a question with unread mail in a mailbox of the sender's pane is not sent: the mail is printed once", () => {
	for (const text of ["from spec1-owner: decide: merge?", "stuck: no access", "urgent: waiting: a card", "waiting q17: a card", "Decide: A?"]) {
		for (const box of ["spec1-owner", "ci-w1p2"]) {
			const o = org();
			o.run(OWNER, ["claim", "ci-w1p2"]);
			o.send("", box, "from x: decided q1: yes");
			const r = o.send(OWNER, "herr-nilsson-x", text);
			assert.equal(r.status, 5, `${text}: ${r.stderr}`);
			assert.equal(r.stdout, "from x: decided q1: yes\n");
			assert.match(r.stderr, /not sent.*unread mail.*send again if the question still stands/);
			assert.equal(o.take(box), "");
			assert.equal(o.take("herr-nilsson-x"), "");
			assert.equal(o.issued(), "");
		}
	}
});

test("every mailbox of the pane is printed, and then the question goes", () => {
	const o = org();
	o.run(OWNER, ["claim", "ci-w1p2"]);
	o.send("", "spec1-owner", "one");
	o.send("", "ci-w1p2", "ci #7: green");
	const r = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.equal(r.status, 5);
	assert.deepEqual(r.stdout.trim().split("\n\n").sort(), ["ci #7: green", "one"]);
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
		["withdraw q3: settled", {}],
		["decide: merge?", { MAIL_FROM_CODE: "1" }],
	] as const) {
		assert.equal(o.send(OWNER, "herr-nilsson-x", text, more).status, 0, text);
	}
	assert.equal(o.take("spec1-owner"), "one");
});

test("mail a live process holds for its session is left to it, and counts as unread; a dead holder's is taken", () => {
	const o = org();
	const dir = path.join(o.T, "herr-nilsson/mail/spec1-owner/new");
	o.send("", "spec1-owner", "held");
	const [file] = fs.readdirSync(dir);
	fs.renameSync(path.join(dir, file), path.join(dir, `${file}.held-${process.pid}`));
	const r = o.send(OWNER, "herr-nilsson-x", "decide: A?");
	assert.equal(r.status, 5, r.stderr);
	assert.equal(r.stdout, "");
	assert.match(r.stderr, /on its way/);
	assert.equal(o.take("spec1-owner"), "");
	const dead = spawnSync("true").pid;
	fs.renameSync(path.join(dir, `${file}.held-${process.pid}`), path.join(dir, `${file}.held-${dead}`));
	assert.equal(o.take("spec1-owner"), "held");
});
