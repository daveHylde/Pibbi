import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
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
	"select.sh": ["select x in a b; do break; done\n", true],
	"fed-select.sh": ["echo 1 | select x in a b; do break; done\n", false],
	"lib.sh": ["f() { read -r x; }\n", false],
	"ask-lib.sh": ["f() { read -rp 'ok? ' x; }\n", true],
	"uses-lib.sh": [". ./lib.sh\nf\n", true],
	"feeds-lib.sh": [". ./lib.sh\nf <in\n", false],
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
		"age-plugin-yubikey",
		"age-plugin-yubikey --generate",
		"gh auth login",
		"gh auth login --web",
		"gh auth login -h github.com",
		"gh auth refresh -h github.com -s repo",
		"gh auth refresh -s repo",
		"ssh-add",
		"ssh-add ~/.ssh/id_ed25519",
		"passwd",
		"su - postgres",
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
		"age-plugin-yubikey --list",
		"age-plugin-yubikey --list-all",
		"age-plugin-yubikey --identity",
		"age-plugin-yubikey -i",
		"gh auth login --help",
		"age-plugin-yubikey --version",
		"age-plugin-yubikey --help",
		"gh auth login --with-token <f",
		"gh auth status",
		"gh pr list",
		"ssh-add -l",
		"ssh-add -L",
		"ssh-add -D",
		"ssh-add -d key",
		"passwd -S",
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

test("a script this session cannot read passes", () => {
	writeFileSync(join(cwd, "locked.sh"), "sudo x\n");
	chmodSync(join(cwd, "locked.sh"), 0);
	allowed(inPane("bash locked.sh"));
});

test("a read that waits on the terminal is refused, one fed by anything else is not", () => {
	for (const command of [
		'printf "Continue? [y/N] "; read -r yn',
		"read",
		"read x </dev/tty",
		"read x 3<f",
		"read x >f",
		"yes || read x",
		"cat f | sort; read x",
		"cat f | while read -r l; do read -r yn </dev/tty; done",
		"while read -r l; do echo $l; done <f; read yn",
		"while true; do read x; done",
		"(read x)",
		"x=$(read y; echo $y)",
		"cat <(read x) <f",
		"f() { read x; }; f",
		"f() { echo hi; g; }; g() { read x; f; }; f",
		"f() { read x; }; f <g; f",
		"function f { read x; }\ng() { f; }\ng",
		"case $1 in a) cat f | cat ;; b | c) read x ;; esac",
		"bash -c 'read x'",
		"python3 pass.py <f",
	])
		refused(inPane(command));
	for (const command of [
		"read x <f",
		"read x 0<f",
		"<f read x",
		"read x <<<word",
		"read x <<EOF\nword\nEOF",
		"read x < <(date)",
		"read x <&3",
		"read -p 'ok? ' x <f",
		"read -u 3 x",
		"read -ru3 x",
		"cat f | read x",
		"cat f |& read x",
		"cat f |\n\tread x",
		"cat f | while read -r l; do echo $l; done",
		"cat f | sort | while read -r a; do while true; do read -r b; done; done",
		"while read -r l; do if true; then read -r m; fi; done <f",
		"while read -r l; do echo $l; done < <(date)",
		"for i in 1 2; do read x; done <f",
		"{ read x; read y; } <f",
		"(read x) <f",
		"cat f | (read x)",
		"if read x; then true; fi <f",
		"case $1 in a) read x ;; esac <f",
		"tee >(read x)",
		"x=$(cat f | { read y; echo $y; })",
		"f() { read x; }; cat g | f",
		"f() { read x; } <g; f",
		"f() { read x; }; g() { f; }; g <h",
		"f() { read x; f; }; f <g",
		"f() { echo hi; g; }; g() { read x; f; }; f <h",
		"f() { g; }; g() { read x; f; }",
		"f() { read x; }",
		"exec <f; read x",
		"bash -c 'read x' <f",
		"cat f | bash -c 'while true; do read x; done'",
		"cat f | python3 input.py",
	])
		allowed(inPane(command));
});

test("a cd in a subshell ends with it", () => {
	for (const command of ["(cd sub && ls); bash sudo.sh", 'D="$(cd "$(dirname "$0")" && pwd)"; bash sudo.sh', "D=$(cd sub; pwd); bash sudo.sh", "cat f | while read -r d; do cd $d; done; bash sudo.sh", "( (cd sub); bash sudo.sh)", "(cd sub; bash inner.sh)", "cd sub; (bash inner.sh)", "cd sub; (cd ..); bash inner.sh"])
		refused(inPane(command));
	for (const command of ["(cd sub; bash sudo.sh)", "(cd sub); bash inner.sh"]) allowed(inPane(command));
});

test("the patterns of a case are no commands, whatever they hold", () => {
	for (const branch of ["(sudo | su) ;;", "'a)' | \"b)\" | c\\)) ;;", "[sudo]*) ;;", "a) ;& sudo) ;;& su) ;;", "$x) cat <<EOF ;;\nsudo x\nEOF\nb) ;;", "a) true"]) {
		allowed(inPane(`case "$1" in\n${branch}\nesac`));
		refused(inPane(`case "$1" in\n${branch}\nesac; sudo x`));
	}
	allowed(inPane("case x; sudo"));
	allowed(inPane("case x in a;b) sudo x;; esac"));
	allowed(inPane("case x in a"));
});

test("no text takes the guard long to read", () => {
	const nested = (open: string, n: number) => Array.from({ length: n }).reduce<string>((inner) => `${open} "$(${inner})"`, "true");
	const texts: Record<string, string> = {
		banner: `case $1 in\na) x ;;\n${"#".repeat(90)}\n# b\n${"#".repeat(90)}\nb) y ;;\nesac\nsudo x\n`,
		"banner, no pattern": `case $1 in a) x ;;\n${"#".repeat(5000)}`,
		pipes: `case $1 in a) x ;; b${" |".repeat(5000)} x`,
		"case comments": `case $1 in a) x ;;\n${"#;;\n".repeat(10_000)}`,
		eval: nested("eval", 40),
		"bash -c": nested("bash -c", 40),
		"eval eval": "eval ".repeat(5000),
		functions: `${Array.from({ length: 2000 }, (_, i) => `f${i}() { f${i + 1}; f${i + 1}; }`).join("\n")}\nf2000() { read x; }\n`,
	};
	const code = { spaces: `run(${" ".repeat(50_000)}`, calls: 'run("'.repeat(10_000), escapes: `run(${'\\"'.repeat(20_000)}` };
	for (const [name, text] of Object.entries(texts)) writeFileSync(join(cwd, "slow.sh"), text), timed(name, "bash slow.sh");
	for (const [name, text] of Object.entries(code)) writeFileSync(join(cwd, "slow.py"), text), timed(name, "python3 slow.py");
	writeFileSync(join(cwd, "slow.sh"), texts.banner!);
	refused(inPane("bash slow.sh"));
	function timed(name: string, command: string) {
		const from = performance.now();
		guard(inPane(command));
		guards.take();
		const took = performance.now() - from;
		assert.ok(took < 1000, `${name}: ${Math.round(took)} ms`);
	}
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
