import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import boardExtension from "../extensions/herr-nilsson-board.ts";

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson");
const MAIL = path.join(SKILL, "mail.sh");

type Pane = { pane_id: string; tab_id: string; label?: string; argv?: string[] };

/** A herdr holding panes.json: a pane with argv runs that program, else its bare shell. */
const FAKE_HERDR = `#!/usr/bin/env node
const fs = require("node:fs");
const [, , ...args] = process.argv;
const T = process.env.FAKE_DIR;
if (fs.existsSync(T + "/herdr-down")) { console.error("no server"); process.exit(1); }
const panes = JSON.parse(fs.readFileSync(T + "/panes.json", "utf8"));
const save = () => fs.writeFileSync(T + "/panes.json", JSON.stringify(panes));
const find = (id) => panes.find((p) => p.pane_id === id) ?? (console.error("no pane " + id), process.exit(1));
const out = (result) => console.log(JSON.stringify({ result }));
const log = () => fs.appendFileSync(T + "/calls", args.join(" ") + "\\n");
switch (args[1]) {
	case "get": out({ pane: find(args[2]) }); break;
	case "list": out({ panes }); break;
	case "process-info": {
		const p = find(args[3]);
		out({ process_info: { shell_pid: 10, foreground_process_group_id: p.argv ? 20 : 10, foreground_processes: [{ pid: p.argv ? 20 : 10, argv: p.argv ?? ["/bin/bash"] }] } });
		break;
	}
	case "split": { log(); const p = { pane_id: "w1:p9", tab_id: find(args[2]).tab_id }; panes.push(p); save(); out({ pane: p }); break; }
	case "rename": log(); find(args[2]).label = args[3]; save(); break;
	case "run":
		log();
		if (!fs.existsSync(T + "/dies")) { find(args[2]).argv = ["/cache/tingfinn", "--decisions", process.env.FAKE_DIR + "/agent/herr-nilsson/o_r.decisions.json"]; save(); }
		break;
	default: process.exit(2);
}
`;

const ME: Pane = { pane_id: "w1:p1", tab_id: "w1:t1", label: "herr-nilsson-r", argv: ["pi"] };
const board = (repo: string) => ["/cache/tingfinn", "--decisions", `/a/herr-nilsson/${repo}.decisions.json`];

/** A copy of board-up.sh beside a fake build.sh, a checkout, and the fake herdr and gh on PATH. */
function setup(panes: Pane[]) {
	const T = tmpDir("board-up-");
	const skill = path.join(T, "pibbi/skills/pibbi/herr-nilsson");
	const checkout = path.join(T, "checkout");
	const bin = path.join(T, "bin");
	for (const d of [skill, checkout, bin, path.join(T, "pibbi/tingfinn")]) fs.mkdirSync(d, { recursive: true });
	fs.copyFileSync(path.join(SKILL, "board-up.sh"), path.join(skill, "board-up.sh"));
	fs.writeFileSync(path.join(T, "pibbi/tingfinn/build.sh"), `[ -f "${T}/no-go" ] && { echo "tingfinn: Go is not installed" >&2; exit 1; }\necho "${T}/tingfinn"\n`);
	fs.writeFileSync(path.join(bin, "herdr"), FAKE_HERDR, { mode: 0o755 });
	fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\necho o/r\n", { mode: 0o755 });
	execFileSync("git", ["init", "-q", checkout]);
	fs.writeFileSync(path.join(T, "panes.json"), JSON.stringify(panes));
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: T, XDG_STATE_HOME: path.join(T, "state"), PI_CODING_AGENT_DIR: path.join(T, "agent"), BOARD_UP_WAIT: "1" };
	const run = () => {
		const r = spawnSync("bash", [path.join(skill, "board-up.sh"), "w1:p1"], { cwd: checkout, env, encoding: "utf8", timeout: 30_000 });
		return { code: r.status, err: r.stderr.trim().split("\n").at(-1) };
	};
	const calls = () => (fs.existsSync(path.join(T, "calls")) ? fs.readFileSync(path.join(T, "calls"), "utf8").trim().split("\n") : []);
	return { T, skill, checkout, env, run, calls, flag: (name: string) => fs.writeFileSync(path.join(T, name), "") };
}

test("board-up.sh splits a tingfinn pane beside herr-nilsson and starts it on the repo's files, once", () => {
	const s = setup([ME]);
	assert.deepEqual(s.run(), { code: 0, err: "" });
	const [split, rename, run, ...rest] = s.calls();
	assert.equal(split, `pane split w1:p1 --direction right --ratio 0.5 --cwd ${s.checkout} --no-focus`);
	assert.equal(rename, "pane rename w1:p9 tingfinn");
	const herr = path.join(s.T, "agent/herr-nilsson/o_r");
	assert.equal(
		run,
		`pane run w1:p9 cd ${s.checkout} && ${s.T}/tingfinn --decisions ${herr}.decisions.json --sessions ${herr}.sessions.json --train ${s.skill}/../merge-train/merge-train.sh --capacity ${s.skill}/capacity.sh --dispatch ${s.skill}/dispatch.sh`,
	);
	assert.deepEqual(rest, []);
	assert.deepEqual(s.run(), { code: 0, err: "" });
	assert.equal(s.calls().length, 3);
});

test("board-up.sh leaves a running tingfinn alone, in herr-nilsson's tab or running this repo's files elsewhere", () => {
	for (const pane of [
		{ pane_id: "w1:p2", tab_id: "w1:t1", label: "tingfinn", argv: ["/cache/tingfinn"] },
		{ pane_id: "w2:p2", tab_id: "w2:t1", label: "tingfinn", argv: board("o_r") },
	]) {
		const s = setup([ME, pane]);
		assert.deepEqual(s.run(), { code: 0, err: "" });
		assert.deepEqual(s.calls(), []);
	}
});

test("board-up.sh starts it in a left-over empty tingfinn pane, and never touches another repo's", () => {
	const left = setup([ME, { pane_id: "w1:p2", tab_id: "w1:t1", label: "tingfinn" }]);
	assert.equal(left.run().code, 0);
	assert.equal(left.calls().length, 1);
	assert.match(left.calls()[0]!, /^pane run w1:p2 cd /);
	const other = setup([ME, { pane_id: "w2:p2", tab_id: "w2:t1", label: "tingfinn", argv: board("o_x") }, { pane_id: "w3:p2", tab_id: "w3:t1", label: "tingfinn" }]);
	assert.equal(other.run().code, 0);
	assert.deepEqual(other.calls().map((c) => c.split(" ").slice(0, 3).join(" ")), ["pane split w1:p1", "pane rename w1:p9", "pane run w1:p9"]);
});

test("board-up.sh says in one line why there is no board", () => {
	const busy = setup([ME, { pane_id: "w1:p2", tab_id: "w1:t1", label: "tingfinn", argv: ["vim"] }]);
	assert.deepEqual(busy.run(), { code: 1, err: "board-up: pane w1:p2, labelled tingfinn, runs vim" });
	assert.deepEqual(busy.calls(), []);
	const noGo = setup([ME]);
	noGo.flag("no-go");
	assert.deepEqual(noGo.run(), { code: 1, err: "tingfinn: Go is not installed" });
	assert.deepEqual(noGo.calls(), []);
	const down = setup([ME]);
	down.flag("herdr-down");
	assert.deepEqual(down.run(), { code: 1, err: "board-up: cannot read pane w1:p1 from herdr" });
	const dies = setup([ME]);
	dies.flag("dies");
	assert.deepEqual(dies.run(), { code: 1, err: "board-up: tingfinn did not start in pane w1:p9" });
});

/** The extension in a pane, with `script` for board-up.sh; returns what session_start does with `hasUI`. */
function extension(script: string, claim = true) {
	const T = tmpDir("board-ext-");
	const state = path.join(T, "state");
	const env = { ...process.env, XDG_STATE_HOME: state, HERDR_PANE_ID: "w1:p1" };
	if (claim) execFileSync("bash", [MAIL, "claim", "herr-nilsson-r"], { env });
	const file = path.join(T, "board-up.sh");
	fs.writeFileSync(file, script.replaceAll("$T", T));
	let start: ((e: unknown, ctx: unknown) => void) | undefined;
	boardExtension({ on: (name: string, h: any) => name === "session_start" && (start = h) } as never, { env, script: file });
	const inbox = path.join(state, "herr-nilsson/mail/herr-nilsson-r/new");
	return {
		T,
		start: (hasUI: boolean) => start!({}, { hasUI, cwd: T }),
		mail: () => (fs.existsSync(inbox) ? fs.readdirSync(inbox).map((f) => fs.readFileSync(path.join(inbox, f), "utf8")) : []),
	};
}

async function until(done: () => boolean) {
	for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25));
	assert.ok(done(), "timed out");
}

test("herr-nilsson's session start runs board-up.sh without waiting for it", async () => {
	const x = extension('sleep 0.3; echo "$1 $PWD" >"$T/ran"');
	x.start(true);
	assert.ok(!fs.existsSync(path.join(x.T, "ran")), "session start waited");
	await until(() => fs.existsSync(path.join(x.T, "ran")) && fs.readFileSync(path.join(x.T, "ran"), "utf8") !== "");
	assert.equal(fs.readFileSync(path.join(x.T, "ran"), "utf8"), `w1:p1 ${fs.realpathSync(x.T)}\n`);
	assert.deepEqual(x.mail(), []);
});

test("a failing board-up.sh reaches herr-nilsson's inbox in one line", async () => {
	const x = extension('echo noise >&2; echo "board-up: no herdr" >&2; exit 1');
	x.start(true);
	await until(() => x.mail().length > 0);
	assert.deepEqual(x.mail(), ["board-up failed, no tingfinn started: board-up: no herdr"]);
});

test("no board-up.sh in a headless session or a pane that is not herr-nilsson's", async () => {
	const headless = extension('echo >"$T/ran"');
	headless.start(false);
	const other = extension('echo >"$T/ran"', false);
	other.start(true);
	await new Promise((r) => setTimeout(r, 300));
	for (const x of [headless, other]) assert.ok(!fs.existsSync(path.join(x.T, "ran")));
});
