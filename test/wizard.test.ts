import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawn } from "node:child_process";
import wizard from "../extensions/wizard/index.ts";
import { readPlan } from "../extensions/wizard/plan.ts";
import { pty } from "./pty.ts";

type Call = string[];

/**
 * The extension loaded against a stub pi whose `exec` is a fake herdr CLI, with a temp state root.
 * `wizardDir` makes it the wizard agent's own session (PIBBI_WIZARD_DIR set).
 */
function load(opts: { wizardDir?: string; failOn?: string; io?: (command: string) => void } = {}) {
	const root = mkdtempSync(join(tmpdir(), "wizard-state-"));
	const calls: Call[] = [];
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const env = { PIBBI_WIZARD_STATE: root, HERDR_ENV: "1", PIBBI_WIZARD_DIR: opts.wizardDir };
	let pane = 0;
	const pi = {
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: (n: string, c: any) => commands.set(n, c),
		exec: async (cmd: string, args: string[]) => {
			calls.push([cmd, ...args]);
			const key = args.slice(0, 2).join(" ");
			if (opts.failOn === key) return { code: 1, stdout: "", stderr: `${key} failed` };
			const json = (result: object) => ({ code: 0, stdout: JSON.stringify({ result }), stderr: "" });
			if (key === "pane current") return json({ pane: { workspace_id: "w1" } });
			if (key === "tab create") return json({ tab: { tab_id: "w1:t9" }, root_pane: { pane_id: "w1:p0" } });
			if (key === "pane split") return json({ pane: { pane_id: `w1:p${++pane}` } });
			// the I/O shell: a real bash runs what the tool types into it
			if (key === "pane run" && args[2] === "w1:p2") {
				if (opts.io) opts.io(args[3]);
				else spawn("bash", ["-c", args[3]], { stdio: "ignore" });
			}
			return { code: 0, stdout: "", stderr: "" };
		},
	};
	wizard(pi as never, env);
	return { root, calls, tools, commands, env };
}

const ctx = (cwd: string, confirm = async () => true) => ({ cwd, ui: { notify: () => {}, confirm } });
const step = (id: string) => ({ id, title: `Step ${id}`, actor: "agent", why: "w", verify: "v", risk: "r" });

test("the start tool opens the wizard tab: agent left, plan view top right, I/O shell bottom right", async () => {
	const { root, calls, tools } = load();
	const result = await tools.get("wizard_start").execute("id", { goal: "Retire the wg0 VPN", brief: "Caller context: host is vpn1." }, undefined, undefined, ctx("/work/repo"));
	const dir = join(root, "retire-the-wg0-vpn");
	assert.deepEqual(
		calls.map((c) => c.slice(0, 4).join(" ")),
		["herdr pane current", "herdr tab create --workspace", "herdr pane split w1:p0", "herdr pane run w1:p1", "herdr pane split w1:p1", "herdr agent start wizard-retire-the-wg0-vpn"],
	);
	const create = calls[1];
	assert.deepEqual(create.slice(3), ["--workspace", "w1", "--cwd", "/work/repo", "--label", "wizard:retire-the-wg0-vpn", "--env", `PIBBI_WIZARD_DIR=${dir}`]);
	assert.deepEqual(calls[2].slice(4), ["--direction", "right", "--cwd", "/work/repo", "--no-focus"]);
	assert.match(calls[3].slice(4).join(" "), /view\.ts' '.*retire-the-wg0-vpn\/plan\.json'$/);
	assert.deepEqual(calls[4].slice(4), ["--direction", "down", "--cwd", "/work/repo", "--no-focus"]);
	const start = calls[5];
	assert.deepEqual(start.slice(0, 7), ["herdr", "agent", "start", "wizard-retire-the-wg0-vpn", "--kind", "pi", "--pane"]);
	assert.equal(start[7], "w1:p0");
	assert.equal(start[8], "--");
	assert.equal(start[9], `@${join(dir, "brief.md")}`);
	assert.match(start[10], /wizard_plan/);
	assert.match(result.content[0].text, /wizard:retire-the-wg0-vpn/);
	assert.match(result.content[0].text, new RegExp(dir));
});

test("the state directory gets the brief, an empty plan and the pane ids", async () => {
	const { root, tools } = load();
	await tools.get("wizard_start").execute("id", { goal: "Set up CI secrets", brief: "Repo is Jobbi." }, undefined, undefined, ctx("/w"));
	const dir = join(root, "set-up-ci-secrets");
	const brief = readFileSync(join(dir, "brief.md"), "utf8");
	assert.match(brief, /Goal: Set up CI secrets/);
	assert.match(brief, /Repo is Jobbi\./);
	assert.deepEqual(readPlan(join(dir, "plan.json")), { goal: "Set up CI secrets", steps: [] });
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "panes.json"), "utf8")), { agent: "w1:p0", plan: "w1:p1", io: "w1:p2", tab: "w1:t9" });
});

test("/wizard <goal> starts the same wizard; without a goal it says how to use it", async () => {
	const { root, commands, calls } = load();
	const notes: string[] = [];
	const c = { ...ctx("/w"), ui: { notify: (m: string) => notes.push(m) } };
	await commands.get("wizard").handler("  ", c);
	assert.match(notes[0], /Usage: \/wizard <goal>/);
	assert.equal(calls.length, 0);
	await commands.get("wizard").handler("Move the DNS zone", c);
	assert.ok(existsSync(join(root, "move-the-dns-zone", "brief.md")));
	assert.match(notes[1], /wizard:move-the-dns-zone/);
});

test("a second wizard for the same goal gets its own state directory", async () => {
	const { root, tools } = load();
	for (let i = 0; i < 2; i++) await tools.get("wizard_start").execute("id", { goal: "Same goal" }, undefined, undefined, ctx("/w"));
	assert.ok(existsSync(join(root, "same-goal", "plan.json")));
	assert.ok(existsSync(join(root, "same-goal-2", "plan.json")));
});

test("a failing herdr call closes the half-built tab and reports the error", async () => {
	const { tools, calls } = load({ failOn: "pane split" });
	await assert.rejects(() => tools.get("wizard_start").execute("id", { goal: "G" }, undefined, undefined, ctx("/w")), /pane split failed/);
	assert.deepEqual(calls.at(-1), ["herdr", "tab", "close", "w1:t9"]);
});

test("outside herdr there is no wizard tab to open", async () => {
	const { tools, env } = load();
	delete (env as Record<string, string | undefined>).HERDR_ENV;
	await assert.rejects(() => tools.get("wizard_start").execute("id", { goal: "G" }, undefined, undefined, ctx("/w")), /inside herdr/);
});

test("only the wizard agent's own session has the plan tool", () => {
	assert.equal(load().tools.has("wizard_plan"), false);
	assert.equal(load({ wizardDir: "/x" }).tools.has("wizard_plan"), true);
});

async function planSession() {
	// the wizard's state dir as the start tool leaves it
	const start = load();
	await start.tools.get("wizard_start").execute("id", { goal: "Goal" }, undefined, undefined, ctx("/w"));
	const wdir = join(start.root, "goal");
	const agent = load({ wizardDir: wdir });
	const plan = (params: object, c = ctx("/w")) => agent.tools.get("wizard_plan").execute("id", params, undefined, undefined, c);
	return { plan, file: join(wdir, "plan.json") };
}

test("the plan tool drafts the plan, shows it, and writes plan.json", async () => {
	const { plan, file } = await planSession();
	const result = await plan({ op: "set", steps: [step("1"), step("2")] });
	assert.match(result.content[0].text, /DRAFT/);
	assert.match(result.content[0].text, /· 2 {2}Step 2/);
	assert.equal(readPlan(file)!.steps.length, 2);
});

test("the plan tool rejects an invalid write and the file stays as it was", async () => {
	const { plan, file } = await planSession();
	await plan({ op: "set", steps: [step("1")] });
	const before = readFileSync(file, "utf8");
	await assert.rejects(() => plan({ op: "set", steps: [step("1"), step("1")] }), /duplicate step id "1"/);
	assert.equal(readFileSync(file, "utf8"), before);
});

test("approval needs the user's yes; with it the plan records approval and steps may run", async () => {
	const { plan, file } = await planSession();
	await plan({ op: "set", steps: [step("1")] });
	await assert.rejects(() => plan({ op: "status", id: "1", status: "running" }), /not approved/);
	const no = await plan({ op: "approve" }, ctx("/w", async () => false));
	assert.match(no.content[0].text, /not approved/i);
	assert.equal(readPlan(file)!.approved, undefined);
	await assert.rejects(() => plan({ op: "status", id: "1", status: "running" }), /not approved/);
	const yes = await plan({ op: "approve" });
	assert.match(yes.content[0].text, /Progress: 0\/1/);
	assert.ok(readPlan(file)!.approved);
	await plan({ op: "status", id: "1", status: "running" });
	assert.equal(readPlan(file)!.steps[0].status, "running");
});

test("the plan tool adds a step after approval", async () => {
	const { plan, file } = await planSession();
	await plan({ op: "set", steps: [step("1")] });
	await plan({ op: "approve" });
	await plan({ op: "add", after: "1", step: { ...step("1a"), added: "1 failed" } });
	assert.deepEqual(readPlan(file)!.steps.map((s) => s.id), ["1", "1a"]);
});

test("/wizard reports a failed start to the user instead of throwing", async () => {
	const { commands, env } = load();
	delete (env as Record<string, string | undefined>).HERDR_ENV;
	const notes: string[] = [];
	await commands.get("wizard").handler("G", { ...ctx("/w"), ui: { notify: (m: string) => notes.push(m) } });
	assert.match(notes[0], /inside herdr/);
});

async function runSession(caller = "herr-nilsson-x", io?: (command: string) => void) {
	const start = load();
	await start.tools.get("wizard_start").execute("id", { goal: "Goal", caller }, undefined, undefined, ctx("/w"));
	const wdir = join(start.root, "goal");
	const agent = load({ wizardDir: wdir, io });
	const call = (name: string, params: object, signal?: AbortSignal) => agent.tools.get(name).execute("id", params, signal, undefined, ctx("/w"));
	await call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await call("wizard_plan", { op: "approve" });
	return { call, calls: agent.calls, wdir };
}

test("the run tool types the helper into the I/O shell, waits on the marker and returns the exit code and log tail", async () => {
	const { call, calls, wdir } = await runSession();
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	const ok = await call("wizard_run", { id: "1", command: "echo hello" });
	assert.match(ok.content[0].text, /exit 0/);
	assert.match(ok.content[0].text, /hello/);
	const typed = calls.find((c) => c[1] === "pane" && c[2] === "run")!;
	assert.equal(typed[3], "w1:p2");
	assert.match(typed[4], /step\.sh' '.*goal' '1' 'echo hello'$/);
	const bad = await call("wizard_run", { id: "1", command: "echo oops >&2; exit 4" });
	assert.match(bad.content[0].text, /exit 4/);
	assert.match(bad.content[0].text, /oops/);
	assert.doesNotMatch(bad.content[0].text, /hello/);
	assert.match(readFileSync(join(wdir, "stage.log"), "utf8"), /hello[\s\S]*oops/);
});

test("the run tool refuses a step that is not running and reports a timeout without an exit code", async () => {
	const { call } = await runSession();
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /not running/);
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	const slow = await call("wizard_run", { id: "1", command: "sleep 2", timeout: 0.3 });
	assert.match(slow.content[0].text, /timed out/);
	assert.doesNotMatch(slow.content[0].text, /exit \d/);
});

test("the done tool refuses unfinished steps; after the last one it mails the caller, then closes the tab", async () => {
	const { call, calls, wdir } = await runSession();
	await call("wizard_plan", { op: "status", id: "1", status: "done" });
	await assert.rejects(() => call("wizard_done", { outcome: "ok" }), /step 2/);
	await call("wizard_plan", { op: "status", id: "2", status: "skipped" });
	await call("wizard_done", { outcome: "VPN retired" });
	const tail = calls.slice(-2);
	assert.match(tail[0].join(" "), /mail\.sh send herr-nilsson-x done: wizard goal: VPN retired\. State: .*goal$/);
	assert.deepEqual(tail[1], ["herdr", "tab", "close", "w1:t9"]);
	assert.ok(readFileSync(join(wdir, "caller"), "utf8").includes("herr-nilsson-x"));
});

/** An I/O shell on a real pty: when a step shows `prompt`, the user waits `delay` ms and types `answer`. */
function userAt(prompt: RegExp, answer: string, delay = 0) {
	const shell = { screen: () => "" };
	const io = (command: string) => {
		const t = pty(command);
		shell.screen = t.screen;
		void t.waitFor(prompt).then(async () => {
			await new Promise((r) => setTimeout(r, delay));
			t.send(`${answer}\r`);
		});
	};
	return { shell, io };
}

test("the run tool waits for a human-action step however long the user takes, and returns the answer", async () => {
	const user = userAt(/done or fail: /, "fail", 600);
	const { call, calls } = await runSession("c", user.io);
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	const result = await call("wizard_run", { id: "1", human: "Approve the fake OAuth flow", timeout: 0.1 });
	assert.match(result.content[0].text, /^exit 1\n[\s\S]*answer: fail/);
	assert.match(calls.find((c) => c[2] === "run")![4], /step\.sh' '.*goal' '1' --human 'Approve the fake OAuth flow'$/);
});

test("the run tool returns a secret step's report alone; the value is in no result, plan or state file", async () => {
	let user = userAt(/nothing/, "");
	const { call, calls, wdir } = await runSession("c", (command) => {
		if (command.includes("--secret")) user = userAt(/no echo\): /, "FAKE-token-not-real-0000");
		else user = userAt(/nothing/, "");
		user.io(command);
	});
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	await call("wizard_run", { id: "1", command: "echo éééééééééééééééééééééééééééééééééééééééé" });
	const result = await call("wizard_run", { id: "1", secret: "API_TOKEN", to: "cat; cat >&2" });
	assert.equal(result.content[0].text, "received API_TOKEN, 24 chars, sink exit 0");
	assert.match(calls.filter((c) => c[2] === "run")[1][4], /step\.sh' '.*goal' '1' --secret 'API_TOKEN' --to 'cat; cat >&2'$/);
	const files = readdirSync(wdir, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(wdir, f)).isFile());
	assert.ok(files.includes("stage.log") && files.includes("plan.json"));
	for (const f of files) assert.doesNotMatch(readFileSync(join(wdir, f), "utf8"), /FAKE-token/);
	assert.doesNotMatch(user.shell.screen(), /FAKE-token/);
});

test("the run tool takes exactly one of command, human or secret, and a secret needs its sink", async () => {
	const { call, calls } = await runSession();
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	for (const params of [{}, { command: "true", human: "x" }, { secret: "T" }, { command: "true", to: "cat" }, { human: "x", secret: "T", to: "cat" }])
		await assert.rejects(() => call("wizard_run", { id: "1", ...params }), /one of command, human or secret/);
	assert.equal(calls.some((c) => c[2] === "run"), false);
});

test("an abandoned wait leaves the step waiting, and nothing is typed into its prompt until it ends", async () => {
	const { call, calls, wdir } = await runSession("c", () => {});
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	const abort = new AbortController();
	setTimeout(() => abort.abort(), 100);
	const result = await call("wizard_run", { id: "1", human: "Touch the key" }, abort.signal);
	assert.match(result.content[0].text, /not finished/);
	assert.doesNotMatch(result.content[0].text, /^exit/);
	// what step.sh leaves while it waits: its step and its pid
	writeFileSync(join(wdir, "running"), `1 ${process.pid}\n`);
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /step 1 is still running in the I\/O shell/);
	assert.equal(calls.filter((c) => c[2] === "run").length, 1);
	// a helper that was killed left its file behind: not running any more
	writeFileSync(join(wdir, "running"), "1 999999999\n");
	const after = await call("wizard_run", { id: "1", command: "true", timeout: 0.1 });
	assert.match(after.content[0].text, /timed out/);
});
