// `mail.sh send` to an agent on another herdr machine. herdr and ssh are stubs: the other machine is
// $FAKE/<target>, a home and state of its own, where ssh runs the command with the real mail.sh installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// A pane no machine has.
const GONE = "wE:pDW";

const MAIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/mail.sh");

// $HOME/agents holds the live agents' names; $FAKE/machines the saved machines' labels, `<label>.internal` the target,
// with no $FAKE/<label>.internal folder for one that cannot be reached. $HOME/panes holds the panes that exist, and
// $FAKE/pane-get makes `pane get` fail (`down`) or not answer (`hang`).
const FAKE_HERDR = `#!/bin/bash
echo "\${HOME##*/}: $*" >>"$FAKE/herdr.log"
agents() { [ -f "$1/agents" ] || return 1; jq -Rnc '{result: {agents: [inputs | {name: .}]}}' <"$1/agents"; }
case "$1 $2" in
  "agent list") agents "$HOME" ;;
  "agent read") ;;
  "pane get")
    case "$(cat "$FAKE/pane-get" 2>/dev/null)" in
      down) echo '{"error":{"code":"server_not_running","message":"no herdr server is running"},"id":"cli:pane:get"}' >&2; exit 1 ;;
      hang) exec sleep 30 ;;
    esac
    grep -qxF "$3" "$HOME/panes" && { echo '{"result":{"pane":{}}}'; exit; }
    echo "{\\"error\\":{\\"code\\":\\"pane_not_found\\",\\"message\\":\\"pane $3 not found\\"},\\"id\\":\\"cli:pane:get\\"}" >&2
    exit 1 ;;
  "agent prompt") echo "$3: $4" >>"$HOME/prompts.log" ;;
  "machine list") jq -Rnc '[inputs | {label: ., target: (. + ".internal"), enabled: (. != "off")}]' <"$FAKE/machines" ;;
  "--machine "*) agents "$FAKE/$2.internal" ;;
esac
`;

const FAKE_SSH = `#!/bin/bash
echo "$*" >>"$FAKE/ssh.log"
while [ "$1" != -- ]; do shift; done
[ -f "$FAKE/ssh-fails" ] && exit 255
HOME="$FAKE/$2" XDG_STATE_HOME="$FAKE/$2/state" bash -c "$3"
`;

// Logs each bound a command is given, then applies it.
const TIMEOUT = `#!/bin/bash
echo "$1 $2" >>"$FAKE/timeout.log"
exec /usr/bin/timeout "$@"
`;

function machines(t: { after(fn: () => void): void }, agents: Record<string, string[] | null>) {
	const T = fs.mkdtempSync(path.join(os.tmpdir(), "mail-machines-"));
	t.after(() => fs.rmSync(T, { recursive: true, force: true }));
	const bin = path.join(T, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "herdr"), FAKE_HERDR, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "ssh"), FAKE_SSH, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "timeout"), TIMEOUT, { mode: 0o755 });
	const labels = Object.keys(agents).filter((l) => l !== "here");
	fs.writeFileSync(path.join(T, "machines"), labels.map((l) => `${l}\n`).join(""));
	const home = (label: string) => path.join(T, label === "here" ? "here" : `${label}.internal`);
	for (const [label, live] of Object.entries(agents)) {
		if (!live) continue;
		const dir = path.join(home(label), ".pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson");
		fs.mkdirSync(dir, { recursive: true });
		fs.symlinkSync(MAIL, path.join(dir, "mail.sh"));
		fs.writeFileSync(path.join(home(label), "agents"), live.map((n) => `${n}\n`).join(""));
		fs.writeFileSync(path.join(home(label), "panes"), "w9:p9\n");
	}
	// mail.sh asks the other machine for the mail.sh at its own place, so it is sent with from a plain folder: run
	// from this checkout, the place asked for would depend on where the checkout sits and what it is called.
	const checkout = path.join(T, "checkout");
	fs.mkdirSync(checkout);
	fs.symlinkSync(MAIL, path.join(checkout, "mail.sh"));
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: T, HOME: home("here"), XDG_STATE_HOME: path.join(home("here"), "state"), HERDR_PANE_ID: "w1:p1", PIBBI_MAIL_FORWARDED: "" };
	const box = (label: string, name: string) => path.join(home(label), "state/herr-nilsson/mail", name);
	const read = (file: string) => (fs.existsSync(path.join(T, file)) ? fs.readFileSync(path.join(T, file), "utf8") : "");
	return {
		T,
		read,
		send: (to: string, text: string, script = path.join(checkout, "mail.sh"), more: Record<string, string> = {}) =>
			spawnSync("bash", [script, "send", to, text], { env: { ...env, ...more }, encoding: "utf8" }),
		claim: (label: string, name: string, pane = "w9:p9") => {
			for (const d of ["tmp", "new", "cur"]) fs.mkdirSync(path.join(box(label, name), d), { recursive: true });
			fs.writeFileSync(path.join(box(label, name), "pane"), `${pane}\n`);
		},
		mail: (label: string, name: string) => {
			const dir = path.join(box(label, name), "new");
			return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")) : [];
		},
	};
}

test("mail for an agent that lives on another machine gets there, past a leftover herr-nilsson mailbox here", (t) => {
	const m = machines(t, { here: ["me"], desktop: ["herr-nilsson-kid"] });
	m.claim("here", "herr-nilsson-kid", GONE);
	m.claim("desktop", "herr-nilsson-kid");
	const text = `from me: it's "quoted" $HOME \`x\`\n\nsecond`;
	const r = m.send("herr-nilsson-kid", text);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(m.mail("desktop", "herr-nilsson-kid"), [text]);
	assert.deepEqual(m.mail("here", "herr-nilsson-kid"), []);
	assert.match(m.read("ssh.log"), /BatchMode=yes .*-- desktop\.internal /);
});

test("a mailbox whose pane exists here keeps its mail, though another machine has a namesake", (t) => {
	const m = machines(t, { here: ["spec1-owner"], desktop: ["spec1-owner", "spec12-owner"] });
	m.claim("here", "spec1-owner");
	m.claim("here", "spec12-owner"); // live nowhere here
	assert.equal(m.send("spec12-owner", "one").status, 0);
	assert.equal(m.send("spec1-owner", "two").status, 0);
	assert.deepEqual(m.mail("here", "spec12-owner"), ["one"]);
	assert.deepEqual(m.mail("here", "spec1-owner"), ["two"]);
	assert.equal(m.read("ssh.log"), "");
});

test("the mailbox of a restarting session keeps its mail", (t) => {
	const m = machines(t, { here: [], desktop: ["spec1-owner"] });
	m.claim("here", "spec1-owner", `restarting ${GONE}`);
	assert.equal(m.send("spec1-owner", "one").status, 0);
	assert.deepEqual(m.mail("here", "spec1-owner"), ["one"]);
	assert.equal(m.read("ssh.log"), "");
});

test("mail passes a mailbox whose pane is gone to the machine its name is live on, and says where it went", (t) => {
	const m = machines(t, { here: [], desktop: ["spec1-owner"] });
	m.claim("here", "spec1-owner", GONE);
	m.claim("desktop", "spec1-owner");
	const r = m.send("spec1-owner", "from me: decide: A?");
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(m.mail("here", "spec1-owner"), []);
	const [text, ...rest] = m.mail("desktop", "spec1-owner");
	assert.deepEqual(rest, []);
	const [first, where, ...more] = text.split("\n");
	assert.equal(first, `from me: decide ${r.stdout.trim()}: A?`);
	assert.ok(where.includes("desktop") && where.includes(os.hostname()), where);
	// mail.sh reads no item there: the line starts with no `from <name>:` or kind.
	assert.match(where, /^\(/);
	assert.deepEqual(more, []);
});

test("a withdrawal forwarded past a dead mailbox records only the sender's reason", (t) => {
	const m = machines(t, { here: [], desktop: ["spec1-owner"] });
	m.claim("here", "spec1-owner", GONE);
	const id = m.send("spec1-owner", "from me: decide: A?").stdout.trim();
	const r = m.send("spec1-owner", `from me: withdraw ${id}: found it`);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(m.read("desktop.internal/state/herr-nilsson/mail-ids/withdrawn"), `${id}\tme\tfound it\n`);
});

test("an agent live here in another pane is prompted past its dead mailbox", (t) => {
	const m = machines(t, { here: ["spec1-owner"], desktop: ["spec1-owner"] });
	m.claim("here", "spec1-owner", GONE);
	const r = m.send("spec1-owner", "one");
	assert.equal(r.status, 0, r.stderr);
	assert.match(m.read("here/prompts.log"), new RegExp(`^spec1-owner: one\n\\(.*${os.hostname()}`));
	assert.deepEqual(m.mail("here", "spec1-owner"), []);
	assert.equal(m.read("ssh.log"), "");
});

test("mail past a dead herr-nilsson mailbox is sent unchanged", (t) => {
	const m = machines(t, { here: ["herr-nilsson-kid"] });
	m.claim("here", "herr-nilsson-kid", GONE);
	assert.equal(m.send("herr-nilsson-kid", "one").status, 0);
	assert.equal(m.read("here/prompts.log"), "herr-nilsson-kid: one\n");
});

for (const name of ["spec1-owner", "herr-nilsson-kid"]) {
	test(`mail to ${name}, its mailbox's pane gone and live nowhere, is not sent and takes its ids back`, (t) => {
		const m = machines(t, { here: ["me"], desktop: ["other"], laptop: null });
		m.claim("here", name, GONE);
		const r = m.send(name, "decide: A?");
		assert.equal(r.status, 6, r.stderr);
		assert.ok(r.stderr.includes(name) && r.stderr.includes(GONE), r.stderr);
		assert.equal(r.stdout, "");
		assert.deepEqual(m.mail("here", name), []);
		assert.equal(m.read("here/prompts.log") + m.read("ssh.log"), "");
		assert.equal(m.read("here/state/herr-nilsson/mail-ids/issued"), "");
	});
}

for (const [how, broken] of [
	["pane get fails", (T: string) => fs.writeFileSync(path.join(T, "pane-get"), "down")],
	["pane get does not answer", (T: string) => fs.writeFileSync(path.join(T, "pane-get"), "hang")],
	["agent list fails", (T: string) => fs.rmSync(path.join(T, "here/agents"))],
] as const) {
	test(`when herdr cannot be asked (${how}), the mailbox here keeps the mail`, (t) => {
		const m = machines(t, { here: [], desktop: ["spec1-owner"] });
		m.claim("here", "spec1-owner", GONE);
		broken(m.T);
		const r = m.send("spec1-owner", "one");
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(m.mail("here", "spec1-owner"), ["one"]);
		assert.equal(m.read("ssh.log"), "");
	});
}

test("forwarded mail passes a dead mailbox on the machine it reaches", (t) => {
	const m = machines(t, { here: [], desktop: ["kid"] });
	m.claim("desktop", "kid", GONE);
	const r = m.send("kid", "one");
	assert.equal(r.status, 0, r.stderr);
	assert.match(m.read("desktop.internal/prompts.log"), /^kid: one\n\(/);
	assert.deepEqual(m.mail("desktop", "kid"), []);
});

test("forwarded mail for a dead mailbox and no live agent goes no further", (t) => {
	const m = machines(t, { here: [], desktop: ["kid"] });
	m.claim("here", "kid", GONE);
	const r = m.send("kid", "one", undefined, { PIBBI_MAIL_FORWARDED: "1" });
	assert.equal(r.status, 6, r.stderr);
	assert.equal(m.read("ssh.log"), "");
	assert.deepEqual(m.mail("here", "kid"), []);
});

test("without a mailbox there, the other machine prompts its agent and forwards nowhere", (t) => {
	const m = machines(t, { here: ["me"], desktop: ["kid"] });
	const r = m.send("kid", "from me: one");
	assert.equal(r.status, 0, r.stderr);
	assert.equal(m.read("desktop.internal/prompts.log"), "kid: from me: one\n");
	assert.equal(m.read("here/prompts.log"), "");
	assert.doesNotMatch(m.read("herdr.log"), /desktop\.internal: (machine|--machine)/);
});

test("an agent here or living nowhere gets its mail in the mailbox here, with no ssh", (t) => {
	const m = machines(t, { here: ["kid"], desktop: ["kid"], off: ["restarting"] });
	m.claim("here", "kid");
	m.claim("here", "restarting");
	assert.equal(m.send("kid", "one").status, 0);
	assert.equal(m.send("restarting", "two").status, 0);
	assert.deepEqual(m.mail("here", "kid"), ["one"]);
	assert.deepEqual(m.mail("here", "restarting"), ["two"]);
	assert.equal(m.read("ssh.log"), "");
	assert.doesNotMatch(m.read("herdr.log"), /--machine off/);
});

test("a ci-* box is this machine's, with no look for an agent", (t) => {
	const m = machines(t, { here: [], desktop: [] });
	m.claim("here", "ci-w1-pA", GONE);
	assert.equal(m.send("ci-w1-pA", "green").status, 0);
	assert.deepEqual(m.mail("here", "ci-w1-pA"), ["green"]);
	assert.equal(m.read("herdr.log"), "");
});

test("an unreachable machine is skipped", (t) => {
	const m = machines(t, { here: [], laptop: null, desktop: ["kid"] });
	m.claim("desktop", "kid");
	assert.equal(m.send("kid", "one").status, 0);
	assert.deepEqual(m.mail("desktop", "kid"), ["one"]);
});

test("a send the other machine does not take fails and says so, leaving nothing here", (t) => {
	const m = machines(t, { here: [], desktop: ["kid"] });
	fs.writeFileSync(path.join(m.T, "ssh-fails"), "");
	const r = m.send("kid", "one");
	assert.equal(r.status, 255);
	assert.match(r.stderr, /kid on desktop: not sent/);
	assert.ok(!fs.existsSync(path.join(m.T, "here/state")), "nothing left here");
});

// herr-nilsson's bash commands are stopped after 30 seconds.
test("a hanging machine is given 5 seconds a lookup and 10 to take the mail", (t) => {
	const m = machines(t, { here: [], desktop: ["kid"] });
	assert.equal(m.send("kid", "one").status, 0);
	assert.deepEqual(m.read("timeout.log").trim().split("\n"), ["5 herdr", "5 herdr", "5 herdr", "10 ssh"]);
	assert.match(m.read("ssh.log"), /ConnectTimeout=5 /);
});

test("run from an installed Pibbi, it asks for the mail.sh at the same place there", (t) => {
	const m = machines(t, { here: [], desktop: ["kid"] });
	const rest = ".pi/agent/git/example.com/fork/Pibbi/skills/pibbi/herr-nilsson";
	for (const label of ["here", "desktop.internal"]) {
		fs.mkdirSync(path.join(m.T, label, rest), { recursive: true });
		fs.symlinkSync(MAIL, path.join(m.T, label, rest, "mail.sh"));
	}
	const r = m.send("kid", "one", path.join(m.T, "here", rest, "mail.sh"));
	assert.equal(r.status, 0, r.stderr);
	assert.match(m.read("ssh.log"), /\$HOME\/\.pi\/agent\/git\/example\.com\/fork\/Pibbi\/skills\/pibbi\/herr-nilsson\/mail\.sh/);
});

test("a pane ID or a name with shell characters is never forwarded or passed to ssh", (t) => {
	const names = ["w1:p2", "kid;touch pwned", "kid$(id)", "Kid"];
	const m = machines(t, { here: [], desktop: names });
	for (const name of names) m.send(name, "one");
	assert.equal(m.read("ssh.log"), "");
	assert.doesNotMatch(m.read("herdr.log"), /--machine|machine list/);
	assert.equal(m.read("here/prompts.log"), names.map((n) => `${n}: one\n`).join(""));
});
