import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import panePromptGuard from "../extensions/pane-prompt-guard.ts";
import { fired } from "./fired.ts";
import { shellQuote } from "./pty.ts";
import { tmpDir } from "./sandbox.ts";

const guards = fired();
const cwd = tmpDir("pane-prompt-");

/** What the guard answers to a bash call of `command`. */
function guard(command: string, toolName = "bash", more: object = {}) {
	let handler: any;
	panePromptGuard({ on: (_event: string, fn: unknown) => (handler = fn), events: { emit: guards.emit } } as any);
	return handler({ toolName, input: { command }, ...more }, { cwd });
}
const refused = (command: string) => {
	const answer = guard(command);
	assert.equal(answer?.block, true, command);
	assert.match(answer.reason, /wizard_start/);
	assert.deepEqual(guards.take(), ["pane-prompt-guard"]);
};
const allowed = (command: string) => {
	assert.equal(guard(command), undefined, command);
	assert.deepEqual(guards.take(), []);
};
const inPane = (command: string) => `herdr pane run w1:p2 ${shellQuote(command)}`;

const SCRIPTS: Record<string, [text: string, asks: boolean]> = {
	"sudo.sh": ["#!/bin/bash\nset -e\nsudo systemctl restart x\n", true],
	"case.sh": ['#!/bin/bash\nwhile (($#)); do\n  case "$1" in\n    -h | --help) usage; exit ;; # help\n    "two words") shift ;;\n    *) break ;;\n  esac\ndone\nread -rp "Continue? " yes\n', true],
	"in-case.sh": ["case $1 in up) sudo ip link set x up ;; esac\n", true],
	"silent.sh": ["read -s pin\n", true],
	"nested.sh": ["cd sub && ./inner.sh\n", true],
	"capture.sh": ['key="$(sops -d secrets.yaml)"\n', true],
	"deploy": ["#!/usr/bin/env bash\nykman piv keys list\n", true],
	"pass.py": ["import getpass\npw = getpass.getpass()\n", true],
	"input.py": ["name = input('ok? ')\n", true],
	"run.py": ['import subprocess\nsubprocess.run(["sudo", "true"], check=True)\n', true],
	"run.ts": ['spawnSync("ykman", ["piv", "keys"])\n', true],
	"shell.ts": ["await $`sudo true`\n", true],
	"ask.mjs": ["rl.question('ok? ', done)\n", true],
	"quiet.sh": ["#!/bin/bash\n# sudo is not needed\necho 'run sudo yourself'\ncat <<EOF\nsudo x\nEOF\nwhile read -r line; do echo \"$line\"; done <f\nsudo -n true\n", false],
	"loop.sh": ["./loop.sh\n", false],
	"quiet.py": ['# input("x")\nprint("sudo is needed")\nsubprocess.run(["ykman", "list"])\nsubprocess.run("ls -l", shell=True)\n', false],
	"broken.sh": ["echo 'unclosed\nsudo x\n", false],
};
mkdirSync(join(cwd, "sub"));
writeFileSync(join(cwd, "sub", "inner.sh"), "sudo true\n");
for (const [name, [text]] of Object.entries(SCRIPTS)) writeFileSync(join(cwd, name), text);

test("a command that can ask for a password, PIN, touch or yes is refused in a bare pane, and the wizard named", () => {
	for (const command of [
		"sudo pacman -Syu",
		"sudo -u root -E true",
		"/usr/bin/sudo true",
		"cd x && sudo true",
		"true; A=1 B=2 sudo true",
		"timeout 60 sudo true",
		"env A=1 sudo true",
		"exec sudo true",
		"heavy --size S sudo true",
		"heavy timeout 60 sudo true",
		"if true; then sudo true; fi",
		'bash -c "cd x && sudo true"',
		"bash -euo pipefail -c 'sudo true'",
		"bash -lc \"timeout 5 bash -c 'sudo true'\"",
		"eval 'sudo true'",
		'ssh -p 22 host "sudo systemctl restart x"',
		"ssh host sudo true",
		"sudo -n ykman piv reset",
		"ykman piv access change-pin",
		"ykman --device 123 oath accounts code",
		"sops -d secrets.yaml",
		"sops --decrypt --input-type dotenv x.env",
		"sops decrypt secrets.yaml",
		"sops exec-env secrets.yaml 'tofu plan'",
		"sops exec-file secrets.yaml 'cat {}'",
		"sops edit secrets.yaml",
		"sops secrets.yaml",
		"sops updatekeys secrets.yaml",
		"export T=$(sops -d x.yaml)",
		'echo "$(sops -d x.yaml)"',
		"read -rsp 'PIN: ' pin",
	])
		refused(inPane(command));
});

test("a command that asks nothing stays allowed, a word inside an argument being no command", () => {
	for (const command of [
		"just test",
		"pi 'fix the sudo prompt'",
		"echo sudo",
		"echo 'a; sudo b'",
		"grep ykman file",
		"git commit -m 'sops -d x'",
		"command -v sudo",
		"sudo -n true",
		"sudo -nu root true",
		"sudo --non-interactive true",
		"sudo -k",
		"ykman list --serials",
		"ykman info",
		"ykman --device 123 piv info",
		"ykman --version",
		"ykman piv keys --help",
		"ykman",
		"sops -e -i x.yaml",
		"sops --encrypt x.yaml",
		"sops encrypt x.yaml",
		"sops --version",
		"sops",
		"while read -r l; do echo $l; done <f",
		"$CMD --now",
		"echo 'unclosed",
		"ssh host uptime",
		"ssh -V",
		"bash -c",
	])
		allowed(`herdr pane run w1:p2 ${shellQuote(command)}`);
});

test("a script the pane runs is judged by its own text, not one it only names", () => {
	for (const [name, [, asks]] of Object.entries(SCRIPTS)) {
		const runner = name.endsWith(".py") ? "python3" : /\.m?[jt]s$/.test(name) ? "node" : "bash";
		(asks ? refused : allowed)(inPane(`${runner} ${name} --now`));
	}
	refused(inPane("./deploy"));
	writeFileSync(join(cwd, "notes.md"), "sudo x\n");
	allowed(inPane("./notes.md"));
	refused(inPane(`cd / && ${cwd}/sudo.sh`));
	refused(inPane(`cd ${cwd}/sub; ./inner.sh`));
	refused(`cd sub && ${inPane("bash -x inner.sh")}`);
	for (const command of ["cat sudo.sh", "vim ./sudo.sh", "./missing.sh", "ssh host ./sudo.sh", "python3 -m json.tool run.py", "bash -n"]) allowed(inPane(command));
});

test("every form of sending a command to a pane is seen, and nothing else of herdr or of the call", () => {
	for (const command of [
		"herdr pane run w1:p2 sudo true",
		"herdr --session s pane run w1:p2 'sudo true'",
		"herdr --machine box pane run w1:p2 'sudo true'",
		"herdr pane run --session s w1:p2 'sudo true'",
		"herdr pane run w1:p2 -- sudo true",
		"herdr pane send-text w1:p2 'sudo true'",
		"herdr pane send-text w1:p2 $'sudo true\\n'",
		'P=$(herdr pane split --down | jq -r .id); herdr pane run "$P" "sudo cat $F"',
		"for p in a b; do timeout 5 herdr pane run $p 'sudo true'; done",
		"bash -c \"herdr pane run w1:p2 'sudo true'\"",
	])
		refused(command);
	for (const command of ["sudo true", "herdr pane read w1:p2", "herdr pane run w1:p2", "herdr agent send a 'sudo true'", "echo herdr pane run w1:p2 'sudo true'", `herdr --machine box pane run w1:p2 'bash ${cwd}/sudo.sh'`]) allowed(command);
});

test("a call from a codemode script is judged like any other, another tool's input is not", () => {
	assert.equal(guard(inPane("sudo true"), "bash", { parentToolCallId: "codemode-1" }).block, true);
	guards.take();
	assert.equal(guard(inPane("sudo true"), "write"), undefined);
});
