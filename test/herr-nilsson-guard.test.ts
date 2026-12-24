/**
 * In a pane that claimed a herr-nilsson-<repo> mailbox, the main session is refused question cards, waiting on a
 * subagent, and edit/write outside the herr-nilsson folder, and its bash commands are stopped after 30 seconds. Other
 * panes, and its own subagents, are untouched. The skill's background command form outlives the shell that started it. A command that moves the focus is refused in any
 * session inside a herdr pane, mailbox or not, its subagents too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import herrNilssonGuard from "../extensions/herr-nilsson-guard.ts";
import { mailRoot } from "../extensions/nilsson-inbox.ts";
import { tmpDir } from "./sandbox.ts";
import { fired } from "./fired.ts";

const PANE = "w1:p1";

/** A temp world: a mail root, an agent dir with its herr-nilsson folder, a repo as cwd, and the loaded guard. */
function world({ claim = "herr-nilsson-x" as string | null, hasUI = true, pane = PANE } = {}) {
	const root = tmpDir("herr-nilsson-guard-");
	const agent = path.join(root, "agent");
	const own = path.join(agent, "herr-nilsson");
	const repo = path.join(root, "repo");
	for (const d of [own, repo]) fs.mkdirSync(d, { recursive: true });
	const env = { HOME: os.homedir(), XDG_STATE_HOME: root, PI_CODING_AGENT_DIR: agent, HERDR_PANE_ID: pane };
	const box = (name: string) => path.join(mailRoot(env), name);
	const claimAs = (name: string, pane = PANE) => {
		fs.mkdirSync(box(name), { recursive: true });
		fs.writeFileSync(path.join(box(name), "pane"), `${pane}\n`);
	};
	if (claim) claimAs(claim);
	const handlers: Record<string, any> = {};
	const guards = fired();
	herrNilssonGuard({ on: (name: string, h: any) => (handlers[name] = h), events: { emit: guards.emit } } as any, { env });
	const ctx = { cwd: repo, hasUI };
	let calls = 0;
	const call = async (toolName: string, input: Record<string, unknown> = {}) => {
		const toolCallId = `t${++calls}`;
		const verdict = await handlers.tool_call({ toolName, toolCallId, input }, ctx);
		return { toolCallId, input, verdict };
	};
	const refused = async (toolName: string, input?: Record<string, unknown>) => (await call(toolName, input)).verdict?.reason as string | undefined;
	const result = async (toolCallId: string, text: string, isError = true) =>
		handlers.tool_result({ toolName: "bash", toolCallId, isError, content: [{ type: "text", text }] }, ctx);
	return { guards, root, agent, own, repo, box, claimAs, call, refused, result };
}

/** A refusal is one or two short sentences. */
function short(reason: string | undefined) {
	assert.ok(reason, "refused");
	assert.ok(reason.split(/(?<=\.)\s+/).length <= 2 && reason.length < 300, reason);
	return reason;
}

test("a question card is refused, pointing at the owning session's tab", async () => {
	const w = world();
	assert.match(short(await w.refused("ask_user_question", { questions: [] })), /card in the owning session's tab/);
});

test("waiting on a subagent is refused, a resumed one too; a background one is not", async () => {
	const w = world();
	assert.match(short(await w.refused("Agent", { prompt: "p", run_in_background: false })), /without run_in_background: false/);
	short(await w.refused("Agent", { resume: "a1", run_in_background: false }));
	assert.match(short(await w.refused("get_subagent_result", { agent_id: "a1", wait: true })), /without wait/);
	for (const input of [{ prompt: "p" }, { prompt: "p", run_in_background: true }, { resume: "a1" }]) assert.equal(await w.refused("Agent", input), undefined);
	assert.equal(await w.refused("get_subagent_result", { agent_id: "a1" }), undefined);
	assert.equal(await w.refused("steer_subagent", { agent_id: "a1", message: "m" }), undefined);
});

test("an edit or write of the ledger or the standing orders is told what pages.sh finds wrong with them", async () => {
	const w = world();
	const orders = path.join(w.own, "o_x.orders.md");
	const after = async (file: string, isError = false) => {
		const { toolCallId, verdict } = await w.call("edit", { path: file });
		assert.equal(verdict, undefined);
		return (await w.result(toolCallId, "ok", isError))?.content.map((c: { text: string }) => c.text) as string[] | undefined;
	};
	fs.writeFileSync(path.join(w.own, "o_x.md"), "- a\n");
	fs.writeFileSync(orders, "- pause: release\n");
	assert.equal(await after(orders), undefined);
	fs.writeFileSync(path.join(w.own, "o_x.md"), "x".repeat(8193));
	fs.appendFileSync(orders, "- rule: old (until 2020-01-01)\n");
	for (const file of [orders, path.join(w.own, "o_x.md")]) {
		const texts = await after(file);
		assert.equal(texts?.[0], "ok");
		assert.match(texts![1], /^pages\.sh check .*\no_x\.md is 8193 bytes, over 8192\no_x\.orders\.md line 2 expired on 2020-01-01/);
	}
	assert.equal(await after(orders, true), undefined, "a failed edit changed nothing");
	for (const other of ["o_x.archive.md", "o_x.orders.archive.md", "tmp/o_x.md", "o_x.pre-takeover.md"]) assert.equal(await after(path.join(w.own, other)), undefined, other);
});

test("edit and write reach only the herr-nilsson folder, by the path they would really write", async () => {
	const w = world();
	fs.writeFileSync(path.join(w.repo, "code.ts"), "");
	fs.symlinkSync(w.repo, path.join(w.own, "repo-link"));
	fs.symlinkSync(path.join(w.repo, "new.ts"), path.join(w.own, "dangling"));
	fs.symlinkSync(w.own, path.join(w.repo, "own-link"));
	const outside = [
		"code.ts",
		`@${w.repo}/code.ts`,
		"/tmp/body.md",
		"~/notes.md",
		w.own,
		path.join(w.own, "../auth.json"),
		path.join(w.own, "repo-link/code.ts"),
		path.join(w.own, "repo-link/sub/new.ts"),
		path.join(w.own, "dangling"),
		`${w.own}-other/x.md`,
	];
	for (const tool of ["edit", "write"])
		for (const p of outside) assert.match(short(await w.refused(tool, { path: p })), /background subagent or a new session/, `${tool} ${p}`);
	const inside = [path.join(w.own, "o_x.md"), path.join(w.own, "tmp/new/body.md"), "../agent/herr-nilsson/o_x.orders.md", "own-link/o_x.md"];
	for (const tool of ["edit", "write"]) for (const p of inside) assert.equal(await w.refused(tool, { path: p }), undefined, `${tool} ${p}`);
});

test("a bash command is capped at 30 seconds whatever was asked, never refused; a shorter timeout stands", async () => {
	const w = world();
	for (const [asked, run] of [[undefined, 30], [270, 30], [30, 30], [0, 30], [-1, 30], [5, 5]] as const) {
		const { input, verdict } = await w.call("bash", { command: "sleep 100", ...(asked === undefined ? {} : { timeout: asked }) });
		assert.equal(verdict, undefined);
		assert.equal(input.timeout, run, `asked ${asked}`);
	}
});

test("the stopped command's result says why and what to do instead; other results are untouched", async () => {
	const w = world();
	const capped = await w.call("bash", { command: "sleep 100", timeout: 270 });
	const patch = await w.result(capped.toolCallId, "out\n\nCommand timed out after 30 seconds");
	assert.equal(patch.content[0].text, "out\n\nCommand timed out after 30 seconds");
	assert.match(patch.content[1].text, /30 seconds.*never blocked.*background.*`setsid nohup/s);
	const failed = await w.call("bash", { command: "false" });
	assert.equal(await w.result(failed.toolCallId, "Command exited with code 1"), undefined);
	const passed = await w.call("bash", { command: "echo 'Command timed out'" });
	assert.equal(await w.result(passed.toolCallId, "Command timed out", false), undefined);
	const own = await w.call("bash", { command: "sleep 9", timeout: 5 });
	assert.equal(await w.result(own.toolCallId, "Command timed out after 5 seconds"), undefined);
});

test("only a pane that claimed a herr-nilsson mailbox is guarded, from the claim until it is given up", async () => {
	for (const claim of [null, "spec12-owner", "ask-x"]) {
		const w = world({ claim });
		const { input, verdict } = await w.call("bash", { command: "sleep 100", timeout: 270 });
		assert.equal(verdict, undefined);
		assert.equal(input.timeout, 270);
		assert.equal(await w.refused("ask_user_question"), undefined);
		assert.equal(await w.refused("write", { path: "code.ts" }), undefined);
		assert.equal(await w.refused("Agent", { run_in_background: false }), undefined);
	}
	const w = world({ claim: null });
	w.claimAs("herr-nilsson-x", "w1:p9");
	assert.equal(await w.refused("ask_user_question"), undefined);
	w.claimAs("herr-nilsson-x"); // claimed after the session started
	short(await w.refused("ask_user_question"));
	fs.rmSync(w.box("herr-nilsson-x"), { recursive: true }); // given up
	assert.equal(await w.refused("ask_user_question"), undefined);
});

test("herr-nilsson's subagents, headless in the same pane, keep their tools", async () => {
	const w = world({ hasUI: false });
	const { input, verdict } = await w.call("bash", { command: "go test ./...", timeout: 600 });
	assert.equal(verdict, undefined);
	assert.equal(input.timeout, 600);
	assert.equal(await w.refused("write", { path: "code.ts" }), undefined);
	assert.equal(await w.refused("ask_user_question"), undefined);
});

test("the skill's background command form outlives the shell that started it, and mails when it ends", async () => {
	const skill = fs.readFileSync(new URL("../skills/pibbi/herr-nilsson/SKILL.md", import.meta.url), "utf8");
	const form = /^ *(setsid nohup bash -c .*&)$/m.exec(skill)?.[1];
	assert.ok(form, "the skill gives the form");
	const root = tmpDir("herr-nilsson-bg-");
	const [log, done, mail] = [path.join(root, "log"), path.join(root, "done"), path.join(root, "mail.sh")];
	fs.writeFileSync(mail, `#!/bin/sh\necho "$@" >'${done}'\n`, { mode: 0o755 });
	const command = form
		.replaceAll("<command>", "sleep 1; echo built")
		.replaceAll("<step>", "build")
		.replaceAll("<repo>", "x")
		.replaceAll("<mail>", mail)
		.replaceAll("<log>", log);
	const shell = spawn("bash", ["-c", `${command}\nsleep 0.3`], { detached: true, stdio: "ignore" });
	await new Promise((resolve) => shell.once("exit", resolve));
	try {
		process.kill(-shell.pid!, "SIGKILL"); // as Pi stops a timed-out command: its whole process group
	} catch {}
	for (let i = 0; i < 100 && !fs.existsSync(done); i++) await new Promise((r) => setTimeout(r, 100));
	assert.equal(fs.readFileSync(log, "utf8"), "built\n");
	assert.equal(fs.readFileSync(done, "utf8"), `send herr-nilsson-x bg: build exit 0, log ${log}\n`);
});

const MOVES = [
	"herdr tab focus w1:t2",
	"herdr pane focus --direction left",
	"herdr workspace focus w1",
	"herdr agent focus spec1-owner",
	"herdr plugin pane focus p1",
	"herdr --machine laptop tab focus w1:t2",
	"/usr/local/bin/herdr tab focus w1:t2",
	"herdr tab create --label x --focus",
	"herdr pane split w1:p1 --direction down --focus",
	"herdr --machine=laptop pane move w1:p2 --new-tab --focus",
	"cd /tmp && herdr tab focus w1:t2",
	"ls; herdr tab focus w1:t2",
	"ls\nherdr tab focus w1:t2",
	"if true; then herdr tab focus w1:t2; fi",
	"X=1 timeout 5 herdr tab focus w1:t2",
	"id=$(herdr tab create --focus)",
	'echo "$(herdr tab focus w1:t2)"',
	"echo `herdr tab focus w1:t2`",
	"bash -c 'herdr tab focus w1:t2'",
	"ssh host herdr tab focus w1:t2",
	"ssh host 'herdr tab focus w1:t2'",
	"eval 'herdr tab focus w1:t2'",
	"herdr pane run w1:p2 'herdr tab focus w1:t2'",
	"bash <<'EOF'\nherdr tab focus w1:t2\nEOF",
	"cat <<EOF >f\nx\nEOF\nherdr tab focus w1:t2",
];
const MENTIONS = [
	"herdr tab create --label x --no-focus",
	"herdr tab list",
	"herdr pane get w1:p1",
	"herdr tab focus --help",
	"herdr agent prompt spec1-owner 'never run herdr tab focus or --focus'",
	"grep -rn 'herdr tab focus' skills",
	"grep -rn -- --focus .",
	"rg 'x; herdr tab focus'",
	"echo herdr tab focus w1:t2",
	"git commit -m 'guard: refuse herdr tab focus'",
	'git commit -m "refuse \\`herdr tab focus\\` and --focus"',
	"git commit -F - <<'EOF'\nguard\n\nherdr tab focus is refused\nEOF",
	"git commit -m \"$(cat <<'EOF'\nguard\nherdr tab focus is refused\nEOF\n)\"",
	"ls # herdr tab focus w1:t2",
	"echo x > herdr; cat focus",
];

test("a command that moves the focus is refused in any session inside a herdr pane, its subagents too", async () => {
	for (const claim of ["herr-nilsson-x", "spec12-owner", null]) // none: a grill session, a user's own running a wizard
		for (const hasUI of [true, false]) {
			const w = world({ claim, hasUI });
			for (const command of MOVES) assert.match(short(await w.refused("bash", { command })), /never move the user's focus.*name the tab/i, command);
		}
});

test("a command that only mentions moving the focus passes, and a session outside herdr is not asked", async () => {
	const w = world({ claim: null });
	for (const command of MENTIONS) assert.equal(await w.refused("bash", { command }), undefined, command);
	const outside = world({ claim: null, pane: "" });
	assert.equal(await outside.refused("bash", { command: "herdr tab focus w1:t2" }), undefined);
});

test("each thing the guard does records its own name once, and a call it only looks at records nothing", async () => {
	const w = world();
	const does = async (names: string[], act: () => Promise<unknown>) => {
		await act();
		assert.deepEqual(w.guards.take(), names);
	};
	// the focus refusal also stands for a command that is then not capped
	await does(["no-focus-move"], () => w.call("bash", { command: "herdr tab focus w1:t2" }));
	await does(["herr-nilsson-no-card"], () => w.call("ask_user_question"));
	await does(["herr-nilsson-no-wait"], () => w.call("Agent", { run_in_background: false }));
	await does(["herr-nilsson-no-wait"], () => w.call("get_subagent_result", { wait: true }));
	await does(["herr-nilsson-own-folder"], () => w.call("write", { path: "code.ts" }));
	await does([], () => w.call("Agent", { prompt: "p" }));
	await does([], () => w.call("bash", { command: "ls", timeout: 5 }));
	await does(["herr-nilsson-bash-limit"], async () => {
		const { toolCallId } = await w.call("bash", { command: "sleep 9" });
		assert.deepEqual(w.guards.take(), ["herr-nilsson-bash-limit"]);
		await w.result(toolCallId, "Command exited with code 1");
		assert.deepEqual(w.guards.take(), []);
		await w.call("bash", { command: "sleep 9" });
	});
	const capped = await w.call("bash", { command: "sleep 100" });
	w.guards.take();
	await does(["herr-nilsson-bash-stopped"], () => w.result(capped.toolCallId, "Command timed out after 30 seconds"));
	fs.writeFileSync(path.join(w.own, "o_x.md"), "x".repeat(8193));
	const edited = await w.call("edit", { path: path.join(w.own, "o_x.md") });
	assert.deepEqual(w.guards.take(), []);
	await does(["herr-nilsson-page-limits"], () => w.result(edited.toolCallId, "ok", false));
});
