// peers.sh: which herr-nilsson has which repo, across machines (stub herdr and ssh, temp agent dirs).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const PEERS = fileURLToPath(new URL("../skills/pibbi/herr-nilsson/peers.sh", import.meta.url));

// `herdr [--machine <label>] agent list` answers from $FAKE/agents-<label>.json (`here` without the flag); no file, no
// answer, as with an unreachable machine.
const HERDR = `#!/usr/bin/env bash
label=here
[ "$1" != --machine ] || { label=$2; shift 2; }
case "$1 $2" in
  "machine list") cat "$FAKE/machines.json" ;;
  "agent list") cat "$FAKE/agents-$label.json" ;;
  *) echo "stub herdr: $*" >&2; exit 1 ;;
esac
`;
// ssh runs the command in the target's own agent dir; a target without one cannot be reached.
const SSH = `#!/usr/bin/env bash
echo "$*" >>"$FAKE/ssh.log"
while [ "$1" != -- ]; do shift; done
[ -d "$FAKE/dir-$2" ] || { echo "ssh: connect to host $2: no route" >&2; exit 255; }
PI_CODING_AGENT_DIR="$FAKE/dir-$2" bash -c "$3"
`;
// The mail.sh beside peers.sh: logs one line a send; $FAKE/mail-fails-<name> refuses that one.
const MAIL = `#!/usr/bin/env bash
[ ! -e "$FAKE/mail-fails-$2" ] || exit 1
printf '%s %s: %s\\n' "$1" "$2" "$3" >>"$FAKE/mail.log"
`;

// Logs each bound a command is given, then applies it.
const TIMEOUT = `#!/bin/bash
echo "$1 $2" >>"$FAKE/timeout.log"
exec /usr/bin/timeout "$@"
`;

type Agent = [pane: string, name?: string];

function world(t: TestContext) {
	const fake = fs.mkdtempSync(path.join(os.tmpdir(), "peers-"));
	t.after(() => fs.rmSync(fake, { recursive: true, force: true }));
	fs.mkdirSync(path.join(fake, "bin"));
	fs.writeFileSync(path.join(fake, "bin", "herdr"), HERDR, { mode: 0o755 });
	fs.writeFileSync(path.join(fake, "bin", "ssh"), SSH, { mode: 0o755 });
	fs.writeFileSync(path.join(fake, "bin", "timeout"), TIMEOUT, { mode: 0o755 });
	// peers.sh finds mail.sh beside itself.
	fs.mkdirSync(path.join(fake, "skill"));
	fs.symlinkSync(PEERS, path.join(fake, "skill", "peers.sh"));
	fs.writeFileSync(path.join(fake, "skill", "mail.sh"), MAIL, { mode: 0o755 });
	const machines: { label: string; target: string; enabled: boolean }[] = [];
	const saveMachines = () => fs.writeFileSync(path.join(fake, "machines.json"), JSON.stringify(machines));
	saveMachines();
	const dirOf = (label: string) => path.join(fake, label === "here" ? "dir-here" : `dir-${label}.host`);
	const agents = (label: string, list: Agent[]) => fs.writeFileSync(path.join(fake, `agents-${label}.json`),
		JSON.stringify({ result: { agents: list.map(([pane_id, name]) => ({ agent: "pi", pane_id, name })) } }));
	agents("here", []);
	const file = (label: string, name: string) => path.join(dirOf(label), "herr-nilsson", `${name}.repos`);
	return {
		agents,
		machine(label: string, list?: Agent[], enabled = true) {
			machines.push({ label, target: `${label}.host`, enabled });
			saveMachines();
			if (!list) return;
			fs.mkdirSync(dirOf(label), { recursive: true });
			agents(label, list);
		},
		repos(label: string, name: string, lines: string[]) {
			fs.mkdirSync(path.dirname(file(label, name)), { recursive: true });
			fs.writeFileSync(file(label, name), lines.map((l) => `${l}\n`).join(""));
		},
		/** The bounds given to commands since the last call. */
		timeouts() {
			const log = path.join(fake, "timeout.log");
			const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
			fs.rmSync(log, { force: true });
			return lines;
		},
		sshArgs: () => fs.readFileSync(path.join(fake, "ssh.log"), "utf8"),
		/** herdr answers nothing from here on: the file it reads is gone. */
		fail: (name: string) => fs.rmSync(path.join(fake, name)),
		own: (name: string) => (fs.existsSync(file("here", name)) ? fs.readFileSync(file("here", name), "utf8") : ""),
		file,
		/** A published session state of this test process, which lives. */
		session(id: string, state: object | string) {
			const dir = path.join(fake, ".local/state/pibbi/sessions");
			fs.mkdirSync(dir, { recursive: true });
			const started = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
			fs.writeFileSync(path.join(dir, `${id}.json`), typeof state === "string" ? state : JSON.stringify({ pid: process.pid, started, ...state }));
		},
		refuseMail(name: string, refuse = true) {
			const flag = path.join(fake, `mail-fails-${name}`);
			refuse ? fs.writeFileSync(flag, "") : fs.rmSync(flag);
		},
		mails() {
			const log = path.join(fake, "mail.log");
			const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
			fs.rmSync(log, { force: true });
			return lines;
		},
		run(args: string[], pane = "w1:p1") {
			const r = spawnSync("bash", [path.join(fake, "skill", "peers.sh"), ...args], {
				encoding: "utf8",
				timeout: 30_000,
				env: { PATH: `${path.join(fake, "bin")}:${process.env.PATH}`, HOME: fake, FAKE: fake, PI_CODING_AGENT_DIR: dirOf("here"), HERDR_PANE_ID: pane, HOSTNAME: "tower" },
			});
			return { code: r.status, out: r.stdout, err: r.stderr };
		},
	};
}

const ME = "herr-nilsson-pibbi";

test("take records the repo for the herr-nilsson in this pane, twice is fine, and drop removes it", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	assert.equal(w.run(["take", "daveHylde/Pibbi"]).code, 0);
	assert.equal(w.run(["take", "davehylde/pibbi"]).code, 0);
	assert.equal(w.run(["take", "daveHylde/dotfiles"]).code, 0);
	assert.equal(w.own(ME), "daveHylde/Pibbi\ndaveHylde/dotfiles\n");
	assert.equal(w.run(["drop", "davehylde/PIBBI"]).code, 0);
	assert.equal(w.own(ME), "daveHylde/dotfiles\n");
});

test("take refuses a repo in a live peer's file, on this machine or another, naming holder, machine and pane", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME], ["w2:p1", "herr-nilsson-jobbi"]]);
	w.repos("here", "herr-nilsson-jobbi", ["daveHylde/dotfiles"]);
	const here = w.run(["take", "davehylde/DotFiles"]);
	assert.equal(here.code, 3);
	assert.match(here.err, /davehylde\/DotFiles is held by herr-nilsson-jobbi on here, pane w2:p1/);
	w.machine("laptop", [["w9:p2", "herr-nilsson-other"]]);
	w.repos("laptop", "herr-nilsson-other", ["acme/widgets"]);
	const there = w.run(["take", "acme/widgets"]);
	assert.equal(there.code, 3);
	assert.match(there.err, /acme\/widgets is held by herr-nilsson-other on laptop, pane w9:p2/);
	assert.equal(w.own(ME), "");
});

test("a live peer holds the repo its name carries, also under an old name and without a file", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	w.machine("laptop", [["w2:p1", "herr-nilsson-jobbi"], ["w3:p1", "hr-nilson-alpha"], ["w4:p1", "daddy-beta"]]);
	for (const repo of ["jobbi/Jobbi", "acme/Alpha", "acme/beta"]) assert.equal(w.run(["take", repo]).code, 3, repo);
	assert.equal(w.run(["take", "acme/jobbi-web"]).code, 0);
});

test("before the rename, --as refuses a live namesake anywhere and takes a free repo", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1"]]);
	w.machine("laptop", [["w2:p1", "daddy-pibbi"]]);
	const namesake = w.run(["take", "daveHylde/Pibbi-fork", "--as", ME]);
	assert.equal(namesake.code, 3);
	assert.match(namesake.err, /daddy-pibbi on laptop, pane w2:p1/);
	w.agents("laptop", []);
	assert.equal(w.run(["take", "daveHylde/Pibbi", "--as", ME]).code, 0);
	assert.equal(w.own(ME), "daveHylde/Pibbi\n");
});

test("a herr-nilsson whose pane moved names itself with --as and is not its own peer", (t) => {
	const w = world(t);
	w.agents("here", [["w5:p1", ME]]);
	assert.equal(w.run(["take", "daveHylde/Pibbi", "--as", ME], "w1:p1").code, 0);
});

test("a repo of a herr-nilsson that is no longer alive, or on a disabled machine, is free", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	w.repos("here", "herr-nilsson-gone", ["acme/widgets"]);
	w.machine("off", [["w2:p1", "herr-nilsson-widgets"]], false);
	assert.equal(w.run(["take", "acme/widgets"]).code, 0);
});

test("list names every other live herr-nilsson with machine, pane, inbox and repos", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME], ["w2:p1", "herr-nilsson-jobbi"], ["w3:p1", "impl-12"]]);
	w.repos("here", "herr-nilsson-jobbi", ["jobbi/Jobbi", "daveHylde/dotfiles"]);
	w.machine("laptop", [["w9:p2", "herr-nilsson-widgets"]]);
	const json = w.run(["list", "--json"]);
	assert.equal(json.code, 0);
	assert.equal(json.err, "");
	assert.deepEqual(JSON.parse(json.out), [
		{ name: "herr-nilsson-jobbi", machine: "here", pane: "w2:p1", inbox: "herr-nilsson-jobbi", repos: ["jobbi/Jobbi", "daveHylde/dotfiles"] },
		{ name: "herr-nilsson-widgets", machine: "laptop", pane: "w9:p2", inbox: "herr-nilsson-widgets", repos: ["widgets"] },
	]);
	assert.equal(w.run(["list"]).out,
		"herr-nilsson-jobbi on here, pane w2:p1, inbox herr-nilsson-jobbi: jobbi/Jobbi daveHylde/dotfiles\n" +
		"herr-nilsson-widgets on laptop, pane w9:p2, inbox herr-nilsson-widgets: widgets\n");
});

test("list warns when it cannot tell who calls: the caller may be among the peers", (t) => {
	const w = world(t);
	w.agents("here", [["w5:p1", ME]]);
	const moved = w.run(["list"], "w1:p1");
	assert.equal(moved.code, 0);
	assert.match(moved.err, /cannot tell which herr-nilsson calls.*--as herr-nilsson-<repo>/);
	assert.match(moved.out, /^herr-nilsson-pibbi on here/);
	const named = w.run(["list", "--as", ME], "w1:p1");
	assert.deepEqual([named.out, named.err], ["", ""]);
});

test("an unreachable machine and an unreadable remote file are warned about and do not stop a take", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	w.machine("asleep");
	w.machine("laptop", [["w2:p1", "herr-nilsson-jobbi"]]);
	fs.mkdirSync(w.file("laptop", "herr-nilsson-jobbi"), { recursive: true }); // cat fails on a folder
	const r = w.run(["take", "daveHylde/Pibbi"]);
	assert.equal(r.code, 0);
	assert.match(r.err, /asleep is unreachable/);
	assert.match(r.err, /cannot read the repos of herr-nilsson-jobbi on laptop/);
	assert.equal(w.run(["take", "jobbi/jobbi"]).code, 3, "it still holds the repo its name carries");
});

test("a caller that is no herr-nilsson, a bad repo and an unknown command are refused", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", "impl-12"]]);
	const who = w.run(["take", "daveHylde/Pibbi"]);
	assert.equal(who.code, 1);
	assert.match(who.err, /--as herr-nilsson-<repo>/);
	assert.equal(w.run(["take", "Pibbi", "--as", ME]).code, 2);
	assert.equal(w.run(["frobnicate"]).code, 2);
});

// herr-nilsson's bash commands are stopped after 30 seconds.
test("a hanging machine is given 5 seconds a lookup and 10 to read a file", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	w.machine("laptop", [["w2:p1", "herr-nilsson-jobbi"]]);
	assert.equal(w.run(["list"]).code, 0);
	assert.deepEqual(w.timeouts(), ["5 herdr", "5 herdr", "5 herdr", "10 ssh"]);
	assert.match(w.sshArgs(), /ConnectTimeout=5 /);
});

test("without the list of machines, take checks this one and says so", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME], ["w2:p1", "herr-nilsson-jobbi"]]);
	w.fail("machines.json");
	const held = w.run(["take", "jobbi/jobbi"]);
	assert.equal(held.code, 3);
	assert.match(held.err, /cannot list the machines: checking only this one/);
	assert.equal(w.run(["take", "daveHylde/Pibbi"]).code, 0);
});

test("without this machine's agents, take dies and records nothing", (t) => {
	const w = world(t);
	w.fail("agents-here.json");
	const r = w.run(["take", "daveHylde/Pibbi", "--as", ME]);
	assert.equal(r.code, 1);
	assert.match(r.err, /herdr agent list failed/);
	assert.equal(w.own(ME), "");
});

test("--as without a value or with a name that is no herr-nilsson's is refused", (t) => {
	const w = world(t);
	for (const as of [["--as"], ["--as", "impl-12"], ["--as", "herr-nilsson-../x"]]) assert.equal(w.run(["take", "daveHylde/Pibbi", ...as]).code, 2, as.join(" "));
});

test("drop without a file is done, and makes none", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME]]);
	const r = w.run(["drop", "daveHylde/Pibbi"]);
	assert.deepEqual([r.code, r.err], [0, ""]);
	assert.ok(!fs.existsSync(w.file("here", ME)));
});

const hello = (to: string, repos: string) =>
	`send ${to}: from ${ME}: hello: ${ME} on tower, repos ${repos}, inbox ${ME}. Record it, send no reply.`;

test("hello mails each live peer once that this one exists, a new one on the next run", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME], ["w2:p1", "herr-nilsson-jobbi"], ["w3:p1", "impl-12"]]);
	w.repos("here", ME, ["daveHylde/dotfiles"]);
	assert.equal(w.run(["hello"]).code, 0);
	assert.deepEqual(w.mails(), [hello("herr-nilsson-jobbi", "daveHylde/dotfiles pibbi")]);
	assert.equal(w.run(["hello"]).code, 0);
	assert.deepEqual(w.mails(), []);
	w.machine("laptop", [["w9:p2", "herr-nilsson-widgets"]]);
	assert.equal(w.run(["hello"]).code, 0);
	assert.deepEqual(w.mails(), [hello("herr-nilsson-widgets", "daveHylde/dotfiles pibbi")]);
});

test("a peer whose hello was not sent is not told: exit 1, and the next run mails it", (t) => {
	const w = world(t);
	w.agents("here", [["w1:p1", ME], ["w2:p1", "herr-nilsson-jobbi"], ["w3:p1", "herr-nilsson-widgets"]]);
	w.refuseMail("herr-nilsson-jobbi");
	const r = w.run(["hello"]);
	assert.equal(r.code, 1);
	assert.match(r.err, /could not mail herr-nilsson-jobbi on here/);
	assert.deepEqual(w.mails(), [hello("herr-nilsson-widgets", "pibbi")]);
	w.refuseMail("herr-nilsson-jobbi", false);
	assert.equal(w.run(["hello"]).code, 0);
	assert.deepEqual(w.mails(), [hello("herr-nilsson-jobbi", "pibbi")]);
});

test("wizards lists the live sessions with a wizard open, exit 3; a state that cannot be read holds nothing", (t) => {
	const w = world(t);
	const none = w.run(["wizards"]);
	assert.deepEqual([none.code, none.out, none.err], [0, "", ""]);
	const wizard = { reasons: ["in a turn", "a wizard is open"] };
	w.session("1", { name: "spec1-owner", pane: "w2:p1", ...wizard });
	w.session("2", { name: null, pane: "w3:p1", ...wizard });
	w.session("3", { name: "spec3-owner", pane: "w4:p1", reasons: ["could not check wizards: EACCES"] });
	w.session("4", { name: "gone", pane: "w5:p1", started: "1", ...wizard });
	w.session("5", "{ half writt");
	const r = w.run(["wizards"]);
	assert.equal(r.code, 3);
	assert.equal(r.out, `spec1-owner, pane w2:p1\npid ${process.pid}, pane w3:p1\n`);
});
