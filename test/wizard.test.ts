import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import wizard from "../extensions/wizard/index.ts";
import { applyOp, readPlan, writePlan } from "../extensions/wizard/plan.ts";
import { fakeStep } from "./fake-step.ts";
import { pty } from "./pty.ts";
import { tmpDir } from "./sandbox.ts";

type Call = string[];

const SKILL = join(import.meta.dirname, "../skills/engineering/wizard/SKILL.md");

/** {@link fakeStep}, with the `running` file it would leave. */
function fakeHelper(dir: string, id: string) {
	const child = fakeStep(dir, id);
	writeFileSync(join(dir, "running"), `${id} ${child.pid}\n`);
	return child;
}

/**
 * The extension loaded against a stub pi whose `exec` is a fake herdr CLI, with a temp state root.
 * `wizardDir` makes it the wizard agent's own session (PIBBI_WIZARD_DIR set).
 */
function load(opts: { wizardDir?: string; failOn?: string; io?: (command: string) => void; env?: Record<string, string>; root?: string; tabs?: string[]; agents?: string[]; mailFails?: boolean } = {}) {
	const root = opts.root ?? tmpDir("wizard-state-");
	const calls: Call[] = [];
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	// a wizard agent's own session gets no pane by default: with one it would look into the real mail root
	const env = { PIBBI_WIZARD_STATE: root, HERDR_ENV: "1", PIBBI_WIZARD_DIR: opts.wizardDir, ...(opts.wizardDir ? {} : { HERDR_PANE_ID: "w1:a0" }), ...opts.env };
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	let pane = 0;
	const pi = {
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: (n: string, c: any) => commands.set(n, c),
		on: (n: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(n, h),
		exec: async (cmd: string, args: string[]) => {
			calls.push([cmd, ...args]);
			const key = args.slice(0, 2).join(" ");
			if (opts.mailFails && args[1] === "send") return { code: 3, stdout: "", stderr: "agent_blocked" };
			if (opts.failOn === key) return { code: 1, stdout: "", stderr: `${key} failed` };
			const json = (result: object) => ({ code: 0, stdout: JSON.stringify({ result }), stderr: "" });
			if (key === "tab list") return json({ tabs: (opts.tabs ?? []).map((label, i) => ({ label, tab_id: `w1:t${i}` })) });
			if (key === "agent list") return json({ agents: (opts.agents ?? ["owner-x", "herr-nilsson-x", "c", "new-owner"]).map((name, i) => ({ name: name || undefined, pane_id: `w1:a${i}` })) });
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
	return { root, calls, tools, commands, env, handlers };
}

const ctx = (cwd: string, confirm = async () => true, ui: object = {}) => ({ cwd, hasUI: true, hasPendingMessages: () => false, ui: { notify: () => {}, confirm, ...ui } });
const step = (id: string) => ({ id, title: `Step ${id}`, actor: "agent", why: "w", verify: "v", risk: "r" });

test("the start tool opens the wizard tab: agent left, plan view top right, I/O shell bottom right", async () => {
	const { root, calls, tools } = load();
	const result = await tools.get("wizard_start").execute("id", { goal: "Retire the wg0 VPN", brief: "Caller context: host is vpn1.", caller: "owner-x" }, undefined, undefined, ctx("/work/repo"));
	const dir = join(root, "retire-the-wg0-vpn");
	assert.deepEqual(
		calls.map((c) => c.slice(0, 4).join(" ")),
		["herdr agent list", "herdr pane current", "herdr tab create --workspace", "herdr pane split w1:p0", "herdr pane run w1:p1", "herdr pane split w1:p1", "herdr agent start wizard-retire-the-wg0-vpn", "herdr agent prompt wizard-retire-the-wg0-vpn"],
	);
	calls.shift();
	const create = calls[1];
	assert.deepEqual(create.slice(3), ["--workspace", "w1", "--cwd", "/work/repo", "--label", "wizard:retire-the-wg0-vpn", "--env", `PIBBI_WIZARD_DIR=${dir}`]);
	assert.deepEqual(calls[2].slice(4), ["--direction", "right", "--cwd", "/work/repo", "--no-focus"]);
	assert.match(calls[3].slice(4).join(" "), /view\.ts' '.*retire-the-wg0-vpn\/plan\.json'$/);
	assert.deepEqual(calls[4].slice(4), ["--direction", "down", "--cwd", "/work/repo", "--no-focus"]);
	const start = calls[5];
	assert.deepEqual(start.slice(0, 7), ["herdr", "agent", "start", "wizard-retire-the-wg0-vpn", "--kind", "pi", "--pane"]);
	assert.equal(start[7], "w1:p0");
	assert.deepEqual(start.slice(8), ["--", "--mcp-project-servers", "allow"], "no approval dialog to swallow the prompt; started idle: `agent start` returns only once the first turn has ended");
	const prompt = calls.find((c) => c[2] === "prompt")!;
	assert.ok(prompt[4].startsWith(`Read ${join(dir, "brief.md")} and ${SKILL} first.`));
	assert.ok(existsSync(SKILL));
	assert.match(prompt[4], /wizard_plan/);
	assert.match(result.content[0].text, /wizard:retire-the-wg0-vpn/);
	assert.match(result.content[0].text, new RegExp(dir));
});

test("the state directory gets the brief, an empty plan and the pane ids", async () => {
	const { root, tools } = load();
	await tools.get("wizard_start").execute("id", { goal: "Set up CI secrets", brief: "Repo is Jobbi.", caller: "owner-x" }, undefined, undefined, ctx("/w"));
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
	for (let i = 0; i < 2; i++) await tools.get("wizard_start").execute("id", { goal: "Same goal", caller: "owner-x" }, undefined, undefined, ctx("/w"));
	assert.ok(existsSync(join(root, "same-goal", "plan.json")));
	assert.ok(existsSync(join(root, "same-goal-2", "plan.json")));
});

test("the agent name of a long goal, numbered too, is one herdr accepts", async () => {
	const { tools, calls } = load();
	for (let i = 0; i < 2; i++) await tools.get("wizard_start").execute("id", { goal: "Move the production DNS zone to Cloudflare", caller: "owner-x" }, undefined, undefined, ctx("/w"));
	const names = calls.filter((c) => c[2] === "start").map((c) => c[3]);
	assert.equal(new Set(names).size, 2);
	for (const name of names) assert.ok(name.length <= 32, name);
});

test("a failing herdr call closes the half-built tab and reports the error", async () => {
	const { tools, calls } = load({ failOn: "pane split" });
	await assert.rejects(() => tools.get("wizard_start").execute("id", { goal: "G", caller: "owner-x" }, undefined, undefined, ctx("/w")), /pane split failed/);
	assert.deepEqual(calls.at(-1), ["herdr", "tab", "close", "w1:t9"]);
});

test("a wizard whose agent never gets its prompt is closed too", async () => {
	const { tools, calls } = load({ failOn: "agent prompt" });
	await assert.rejects(() => tools.get("wizard_start").execute("id", { goal: "G", caller: "owner-x" }, undefined, undefined, ctx("/w")), /agent prompt failed/);
	assert.deepEqual(calls.at(-1), ["herdr", "tab", "close", "w1:t9"]);
});

test("outside herdr there is no wizard tab to open", async () => {
	const { tools, env } = load();
	delete (env as Record<string, string | undefined>).HERDR_ENV;
	await assert.rejects(() => tools.get("wizard_start").execute("id", { goal: "G", caller: "owner-x" }, undefined, undefined, ctx("/w")), /inside herdr/);
});

test("only the wizard agent's own session has the plan tool", () => {
	assert.equal(load().tools.has("wizard_plan"), false);
	assert.equal(load({ wizardDir: "/x" }).tools.has("wizard_plan"), true);
});

async function planSession() {
	// the wizard's state dir as the start tool leaves it
	const start = load();
	await start.tools.get("wizard_start").execute("id", { goal: "Goal", caller: "owner-x" }, undefined, undefined, ctx("/w"));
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

async function runSession(caller = "herr-nilsson-x", io?: (command: string) => void, env?: Record<string, string>, mailFails = false) {
	const start = load();
	await start.tools.get("wizard_start").execute("id", { goal: "Goal", caller }, undefined, undefined, ctx("/w"));
	const wdir = join(start.root, "goal");
	const agent = load({ wizardDir: wdir, io, env, mailFails });
	const call = (name: string, params: object, signal?: AbortSignal, c: object = ctx("/w")) => agent.tools.get(name).execute("id", params, signal, undefined, c);
	await call("wizard_plan", { op: "set", steps: [step("1"), step("2")] });
	await call("wizard_plan", { op: "approve" });
	const statuses = () => readPlan(join(wdir, "plan.json"))!.steps.map((s) => `${s.id} ${s.status}`);
	return { call, calls: agent.calls, wdir, statuses, handlers: agent.handlers };
}

test("the run tool types the helper into the I/O shell, waits for its end and returns the exit code and log tail", async () => {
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
	const tail = calls.filter((c) => c[2] !== "list").slice(-2); // the look whether the caller still runs aside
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
	const user = userAt(/no echo\): /, "FAKE-token-not-real-0000");
	const { call, calls, wdir } = await runSession("c", (command) => {
		if (command.includes("--secret")) user.io(command);
		else spawn("bash", ["-c", command], { stdio: "ignore" });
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

test("the run tool refuses the password manager and its master password, in a named script too, before anything is typed", async () => {
	const { call, calls } = await runSession();
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	const dir = tmpDir("wizard-scripts-");
	writeFileSync(join(dir, "read.sh"), "keepassxc-cli show db.x entry\n");
	writeFileSync(join(dir, "read.py"), "run(['keepassxc-cli', 'show'])\n");
	writeFileSync(join(process.env.HOME!, "read.sh"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "read"), "#!/usr/bin/env bash\nread -rsp 'KeePass master password: ' pw\n");
	mkdirSync(join(dir, "my dir"));
	writeFileSync(join(dir, "my dir", "read.sh"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "plain"), "keepassxc-cli ls db.x\n");
	writeFileSync(join(dir, "doc.py"), '"""\nnever runs keepassxc-cli\n"""\n');
	for (const params of [
		{ command: "keepassxc-cli show db.x entry" },
		{ human: "Type your KeePass Master Password" },
		{ secret: "MASTER_PASSWORD", to: "cat" },
		{ secret: "T", to: "cat > ~/db.kdbx" },
		{ command: `cd / && bash '${dir}/read.sh' --now` },
		{ command: `${dir}/read` },
		{ secret: "T", to: `bash ${dir}/read.sh` },
		{ command: `cd ${dir} && ./read.sh` },
		{ command: `cd '${join(dir, "..")}'; cd ${basename(dir)} && bash read.sh` },
		{ command: `python3 ${dir}/read.py` },
		{ command: "bash ~/read.sh" },
		{ command: 'bash "$HOME/read.sh"' },
		{ command: "cd ~ && bash read.sh" },
		{ command: `bash '${dir}/my dir/read.sh'` },
		{ command: `bash "${dir}/my dir/read.sh"` },
		{ command: `bash ${dir}/my\\ dir/read.sh` },
		{ command: `cd '${dir}/my dir' && ./read.sh` },
		{ command: `bash -c "cd ${dir} && ./read.sh"` },
		{ command: `bash -x ${dir}/plain` },
		{ command: `cd ${dir} && source ./plain` },
		{ command: `. ${dir}/plain` },
		{ command: `bash -euo pipefail ${dir}/plain` },
		{ command: `bash +x ${dir}/plain` },
		{ command: `X=1 env bash ${dir}/plain` },
		{ command: `if true; then . ${dir}/plain; fi` },
		{ command: `python3 -W ignore ${dir}/plain` },
		{ command: `node ${dir}/plain -e` },
		{ command: `bash >/dev/null ${dir}/plain` },
		{ command: `cd ${dir} && bun run plain` },
		{ command: `bash ${dir}/plain && rm ${dir}/plain` },
		{ command: `bash -c "bash '${dir}/my dir/read.sh'"` },
		{ command: `bash -c "cd '${dir}/my dir' && ./read.sh"` },
		{ command: `python3 -c "run(['${dir}/read.sh'])"` },
		{ command: `python3 ${dir}/doc.py` },
	])
		await assert.rejects(() => call("wizard_run", { id: "1", ...params }), /^Error: refused: .*name the entry and field/, JSON.stringify(params));
	assert.equal(calls.some((c) => c[2] === "run"), false);

	writeFileSync(join(dir, "ok.sh"), "# never runs keepassxc-cli\ntrue\n");
	writeFileSync(join(dir, "notes.md"), "keepassxc-cli is banned\n");
	writeFileSync(join(dir, "locked.sh"), "true\n");
	chmodSync(join(dir, "locked.sh"), 0);
	execFileSync("mkfifo", [join(dir, "fifo")]); // read, it would block the session
	for (const command of [
		`bash ${dir}/ok.sh && test -f ${dir}/notes.md && test -f ${dir}/plain`,
		`bash ${dir}/ok.sh ${dir}/notes.md`,
		`bash --version; test -f ${dir}/notes.md`,
		`cd ${dir} && find . -name notes.md`,
		`true || grep node ${dir}/notes.md`,
		`true || git log --grep bash -- ${dir}/notes.md`,
		`true || python3 -m json.tool ${dir}/notes.md`,
		`true || perl -pi -e 's/a/b/' ${dir}/notes.md`,
		`true || node --eval 1 ${dir}/notes.md`,
		`bash -c 'wc -l "$1"' _ ${dir}/notes.md`,
		`true || node --version > ${dir}/notes.md`,
		`cd ${dir} && true || bash fifo`,
		`test -f ${dir}/locked.sh`,
		`bash -c 'true ${"x".repeat(5000)}'`,
	])
		assert.match((await call("wizard_run", { id: "1", command })).content[0].text, /^exit 0/, command);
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
	const live = fakeHelper(wdir, "1");
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /step 1 is still running in the I\/O shell/);
	live.kill();
	assert.equal(calls.filter((c) => c[2] === "run").length, 1);
	// a helper that was killed left its file behind: not running any more
	writeFileSync(join(wdir, "running"), "1 999999999\n");
	const after = await call("wizard_run", { id: "1", command: "true", timeout: 0.1 });
	assert.match(after.content[0].text, /timed out/);
});

/** The user's answers to the fix step dialog, in order, and what the dialogs showed. */
function user(answers: (string | undefined)[], edit?: (prefill: string) => string | undefined) {
	const shown: string[] = [];
	const notes: string[] = [];
	const ui = {
		select: async (title: string, options: string[]) => {
			shown.push(title);
			assert.deepEqual(options, ["OK", "Edit", "Abort"]);
			return answers.shift();
		},
		editor: async (_title: string, prefill: string) => edit?.(prefill),
		notify: (m: string) => notes.push(m),
	};
	return { ctx: ctx("/w", async () => true, ui), shown, notes };
}

const fixStep = { ...step("1a"), why: "free the disk", added: "1 failed: disk full" };
const closes = (calls: Call[]) => calls.filter((c) => c[2] === "close");

async function failedSession() {
	const session = await runSession();
	await session.call("wizard_plan", { op: "status", id: "1", status: "running" });
	const result = await session.call("wizard_run", { id: "1", command: "echo disk full >&2; exit 4" });
	return { ...session, result };
}

test("a non-zero exit marks the step failed and stops the run: no pane closes and nothing else runs or finishes", async () => {
	const { call, calls, statuses, result, wdir } = await failedSession();
	assert.match(result.content[0].text, /^exit 4\n[\s\S]*disk full/);
	assert.match(result.content[0].text, /step 1 failed[\s\S]*op fix/);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
	const typed = calls.filter((c) => c[2] === "run").length;
	await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /step 1 failed/);
	for (const [id, status] of [["1", "running"], ["1", "done"], ["1", "skipped"], ["2", "running"], ["2", "skipped"]])
		await assert.rejects(() => call("wizard_plan", { op: "status", id, status }), /step 1 failed/);
	await assert.rejects(() => call("wizard_done", { outcome: "ok" }), /step 1/);
	assert.equal(calls.filter((c) => c[2] === "run").length, typed);
	assert.deepEqual(closes(calls), []);
	assert.ok(existsSync(join(wdir, "stage.log")));
});

test("the user OKs the proposed fix step: it is inserted with its reason, runs, and the failed step runs again", async () => {
	const { call, statuses, wdir } = await failedSession();
	const u = user(["OK"]);
	const result = await call("wizard_plan", { op: "fix", after: "1", step: fixStep }, undefined, u.ctx);
	for (const part of [/Step 1: Step 1/, /1a/, /free the disk/, /1 failed: disk full/, /verify/, /risk/]) assert.match(u.shown[0], part);
	assert.match(result.content[0].text, /· 1a {2}Step 1a {2}\[agent\] {2}\(added: 1 failed: disk full\)/);
	assert.deepEqual(statuses(), ["1 failed", "1a pending", "2 pending"]);
	assert.equal(readPlan(join(wdir, "plan.json"))!.steps[1].added, "1 failed: disk full");
	for (const id of ["1a", "1"]) {
		await call("wizard_plan", { op: "status", id, status: "running" });
		assert.match((await call("wizard_run", { id, command: "true" })).content[0].text, /^exit 0/);
		await call("wizard_plan", { op: "status", id, status: "done" });
	}
	assert.deepEqual(statuses(), ["1 done", "1a done", "2 pending"]);
});

test("the user edits the proposed fix step; a bad edit is refused and asked again", async () => {
	const { call, wdir } = await failedSession();
	const edits = ["title: Resize\nactor: robot\nwhy: w\nverify: v\nrisk: r\nadded: x", "title: Resize the disk\nactor: you\nwhy: more room\nverify: df -h\n  | grep ok\nrisk: reboot\nadded: user's call"];
	const u = user(["Edit", "Edit"], (prefill) => {
		assert.match(prefill, /^title: .*\nactor: /);
		return edits.shift();
	});
	await call("wizard_plan", { op: "fix", after: "1", step: fixStep }, undefined, u.ctx);
	assert.match(u.notes[0], /actor must be you or agent/);
	const added = readPlan(join(wdir, "plan.json"))!.steps[1];
	assert.deepEqual(added, { id: "1a", title: "Resize the disk", actor: "you", why: "more room", verify: "df -h\n  | grep ok", risk: "reboot", status: "pending", added: "user's call" });
});

test("abort, or a dismissed dialog, leaves the plan, state and panes as they were and nothing runs", async () => {
	for (const answer of ["Abort", undefined]) {
		const { call, calls, wdir, statuses } = await failedSession();
		const before = readFileSync(join(wdir, "plan.json"), "utf8");
		const log = readFileSync(join(wdir, "stage.log"), "utf8");
		const u = user([answer]);
		const result = await call("wizard_plan", { op: "fix", after: "1", step: fixStep }, undefined, u.ctx);
		assert.match(result.content[0].text, answer ? /aborted/i : /no answer/i);
		assert.equal(readFileSync(join(wdir, "plan.json"), "utf8"), before);
		assert.equal(readFileSync(join(wdir, "stage.log"), "utf8"), log);
		assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
		await assert.rejects(() => call("wizard_run", { id: "1", command: "true" }), /step 1 failed/);
		assert.deepEqual(closes(calls), []);
	}
});

test("an edit the user cancels goes back to the choice", async () => {
	const { call, statuses } = await failedSession();
	const u = user(["Edit", "Abort"], () => undefined);
	await call("wizard_plan", { op: "fix", after: "1", step: fixStep }, undefined, u.ctx);
	assert.equal(u.shown.length, 2);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
});

test("a verify that exits 0 but shows a failure is marked failed by the agent and stops the run the same way", async () => {
	const { call, statuses } = await runSession();
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	await call("wizard_run", { id: "1", command: "echo not there" });
	await call("wizard_plan", { op: "status", id: "1", status: "failed" });
	await assert.rejects(() => call("wizard_plan", { op: "status", id: "2", status: "running" }), /step 1 failed/);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
});

test("a timeout is not a failure; a busy step cannot be finished, and a failure it ends in is marked at the next call", async () => {
	const { call, statuses, wdir } = await runSession("c", () => {});
	await call("wizard_plan", { op: "status", id: "1", status: "running" });
	await call("wizard_run", { id: "1", command: "false", timeout: 0.1 });
	assert.deepEqual(statuses(), ["1 running", "2 pending"]);
	const live = fakeHelper(wdir, "1");
	await assert.rejects(() => call("wizard_plan", { op: "status", id: "1", status: "done" }), /still running in the I\/O shell/);
	live.kill();
	// the helper ends, unwatched
	mkdirSync(join(wdir, "steps"), { recursive: true });
	writeFileSync(join(wdir, "steps", "1.done"), "3\n");
	rmSync(join(wdir, "running"));
	await assert.rejects(() => call("wizard_plan", { op: "status", id: "1", status: "done" }), /step 1 failed/);
	assert.deepEqual(statuses(), ["1 failed", "2 pending"]);
});

test("skipping a step needs the user's yes", async () => {
	const { call, statuses } = await runSession();
	const no = await call("wizard_plan", { op: "status", id: "2", status: "skipped" }, undefined, ctx("/w", async () => false));
	assert.match(no.content[0].text, /not skipped/);
	assert.deepEqual(statuses(), ["1 pending", "2 pending"]);
	await call("wizard_plan", { op: "status", id: "2", status: "skipped" });
	assert.deepEqual(statuses(), ["1 pending", "2 skipped"]);
});

test("the wizard agent's session claims its inbox, and only that session with a UI", async () => {
	const { handlers, calls, wdir } = await runSession("c", undefined, { HERDR_PANE_ID: "w1:p0" });
	await handlers.get("session_start")!({}, ctx("/w"));
	assert.match(calls.at(-1)!.join(" "), new RegExp(`mail\\.sh claim wizard-${basename(wdir)}$`));
	const before = calls.length;
	await handlers.get("session_start")!({}, { ...ctx("/w"), hasUI: false });
	assert.equal(calls.length, before);
	assert.equal(load().handlers.size, 0);
});

test("done hands over mail still waiting instead of closing the tab on it, then gives up the inbox", async () => {
	const xdg = tmpDir("wizard-mail-");
	const env = { HERDR_PANE_ID: "w1:p0", XDG_STATE_HOME: xdg };
	const { call, calls } = await runSession(undefined, undefined, env);
	const box = join(xdg, "herr-nilsson", "mail", "wizard-goal");
	for (const d of ["new", "cur"]) mkdirSync(join(box, d), { recursive: true });
	writeFileSync(join(box, "pane"), "w1:p0\n");
	writeFileSync(join(box, "new", "1.msg"), "from herr-nilsson-x: stop, wrong host");
	for (const id of ["1", "2"]) await call("wizard_plan", { op: "status", id, status: "done" });
	const held = await call("wizard_done", { outcome: "ok" });
	assert.match(held.content[0].text, /not closed[\s\S]*stop, wrong host/);
	const queued = await call("wizard_done", { outcome: "ok" }, undefined, { ...ctx("/w"), hasPendingMessages: () => true });
	assert.match(queued.content[0].text, /not closed/);
	assert.deepEqual(closes(calls), []);
	assert.ok(existsSync(join(box, "pane")));
	await call("wizard_done", { outcome: "ok" });
	assert.equal(closes(calls).length, 1);
	assert.equal(existsSync(join(box, "pane")), false, "later senders learn the wizard is gone");
});

/** A wizard that crashed with its plan as `ops` left it: its state dir, and a `/wizard` caller from another cwd. */
async function crashed(ops: object[], opts: { caller?: string; steps?: number; approve?: boolean } = {}) {
	const start = load();
	const repo = tmpDir("wizard-repo-");
	await start.tools.get("wizard_start").execute("id", { goal: "Goal", caller: opts.caller ?? "owner-x" }, undefined, undefined, ctx(repo));
	const wdir = join(start.root, "goal");
	const file = join(wdir, "plan.json");
	let plan = readPlan(file)!;
	const steps = Array.from({ length: opts.steps ?? 3 }, (_, i) => step(`${i + 1}`));
	const all: any[] = [{ op: "set", steps }, ...(opts.approve === false ? [] : [{ op: "approve" }]), ...ops];
	for (const op of all) plan = applyOp(plan, op);
	writePlan(file, plan);
	const wizardCommand = async (args: string, herdr: Parameters<typeof load>[0] = {}) => {
		const session = load({ ...herdr, root: start.root });
		const notes: string[] = [];
		await session.commands.get("wizard").handler(args, { ...ctx("/elsewhere"), ui: { notify: (m: string) => notes.push(m) } });
		return { notes: notes.join("\n"), calls: session.calls };
	};
	/** The restarted wizard agent's session. */
	const agent = () => {
		const session = load({ wizardDir: wdir, root: start.root });
		const call = (name: string, params: object, c: object = ctx("/w")) => session.tools.get(name).execute("id", params, undefined, undefined, c);
		const set = (id: string, status: string) => call("wizard_plan", { op: "status", id, status });
		const verify = (id: string, command = "true") => call("wizard_run", { id, command });
		return { call, set, verify, calls: session.calls };
	};
	const statuses = () => readPlan(file)!.steps.map((s) => `${s.id} ${s.status}`);
	return { root: start.root, repo, wdir, file, wizardCommand, agent, statuses };
}

const ran = (id: string, status = "done") => [{ op: "status", id, status: "running" }, { op: "status", id, status }];
const agentPrompt = (calls: Call[]) => calls.find((c) => c[1] === "agent" && c[2] === "prompt")![4];

test("resume rebuilds the tab from any cwd, re-verifies the last done step before anything else, then runs the next", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	const { calls, notes } = await w.wizardCommand("resume goal");
	assert.deepEqual(
		calls.map((c) => c.slice(0, 4).join(" ")),
		["herdr tab list", "herdr agent list", "herdr pane current", "herdr tab create --workspace", "herdr pane split w1:p0", "herdr pane run w1:p1", "herdr pane split w1:p1", "herdr agent start wizard-goal", "herdr agent prompt wizard-goal"],
	);
	assert.deepEqual(calls[3].slice(3), ["--workspace", "w1", "--cwd", w.repo, "--label", "wizard:goal", "--env", `PIBBI_WIZARD_DIR=${w.wdir}`]);
	assert.ok(agentPrompt(calls).startsWith(`Read ${join(w.wdir, "brief.md")} and ${SKILL} and ${w.file} first.`));
	assert.match(agentPrompt(calls), /resum[\s\S]*re-verify step 2/i);
	assert.match(notes, /wizard:goal/);
	assert.deepEqual(w.statuses(), ["1 done", "2 running", "3 pending"]);

	const a = w.agent();
	await assert.rejects(() => a.set("3", "running"), /step 2/);
	for (const status of ["done", "skipped", "pending"]) await assert.rejects(() => a.set("2", status), /verif/);
	await assert.rejects(() => a.set("3", "done"), /step 2/);
	await assert.rejects(() => a.set("3", "skipped"), /step 2/);
	await assert.rejects(() => a.verify("3"), /not running/);
	await assert.rejects(() => a.call("wizard_run", { id: "2", secret: "T", to: "cat" }), /verif/);
	await assert.rejects(() => a.call("wizard_done", { outcome: "ok" }), /step 2/);
	assert.match((await a.verify("2")).content[0].text, /^exit 0/);
	await a.set("2", "done");
	await a.set("3", "running");
	await a.verify("3");
	await a.set("3", "done");
	assert.deepEqual(w.statuses(), ["1 done", "2 done", "3 done"]);
});

test("a failed re-verify marks the step failed and takes the fix step flow", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	await w.wizardCommand("resume goal");
	const a = w.agent();
	assert.match((await a.verify("2", "exit 7")).content[0].text, /^exit 7[\s\S]*op fix/);
	assert.deepEqual(w.statuses(), ["1 done", "2 failed", "3 pending"]);
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
	await a.call("wizard_plan", { op: "fix", after: "2", step: { ...step("2a"), added: "gone" } }, user(["OK"]).ctx);
	for (const id of ["2a", "2"]) {
		await a.set(id, "running");
		await a.verify(id);
		await a.set(id, "done");
	}
	assert.deepEqual(w.statuses(), ["1 done", "2 done", "2a done", "3 pending"]);
});

test("the run tool returns only once the step no longer counts as running, not at its marker", async () => {
	const { call, wdir } = await runSession();
	const bin = tmpDir("wizard-bin-");
	// widens the gap between step.sh's marker and the end of its `running` file, past the call's deadline
	writeFileSync(join(bin, "rm"), '#!/bin/sh\ncase "$*" in *"/running") sleep 4 ;; esac\nPATH=${PATH#*:} exec rm "$@"\n', { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}:${path}`;
	try {
		await call("wizard_plan", { op: "status", id: "1", status: "running" });
		assert.match((await call("wizard_run", { id: "1", command: "true", timeout: 3 })).content[0].text, /^exit 0/);
		assert.equal(existsSync(join(wdir, "running")), false);
		// an abort in the gap: the step has not finished yet
		const stop = new AbortController();
		const run = call("wizard_run", { id: "1", command: "true" }, stop.signal);
		while (!existsSync(join(wdir, "steps", "1.done"))) await new Promise((r) => setTimeout(r, 20));
		stop.abort();
		assert.match((await run).content[0].text, /^stopped waiting/);
	} finally {
		process.env.PATH = path;
	}
});

test("a step left running is not taken as done or failed: after the re-verify, its own verify decides", async () => {
	for (const marker of [undefined, "0", "130"]) {
		const w = await crashed([...ran("1"), { op: "status", id: "2", status: "running" }]);
		mkdirSync(join(w.wdir, "steps"), { recursive: true });
		if (marker) writeFileSync(join(w.wdir, "steps", "2.done"), `${marker}\n`);
		writeFileSync(join(w.wdir, "running"), `2 ${process.pid}\n`);
		const { calls } = await w.wizardCommand("resume goal");
		assert.match(agentPrompt(calls), /step 2 was cut off/i);
		assert.deepEqual(w.statuses(), ["1 running", "2 pending", "3 pending"]);
		const a = w.agent();
		await assert.rejects(() => a.set("2", "running"), /step 1/);
		await a.verify("1");
		await a.set("1", "done");
		await assert.rejects(() => a.set("3", "running"), /step 2/);
		await assert.rejects(() => a.set("2", "done"), /verif/);
		await assert.rejects(() => a.set("2", "skipped"), /verif/);
		await a.set("2", "running");
		await assert.rejects(() => a.set("2", "done"), /verif/);
		await a.verify("2");
		await a.set("2", "done");
		assert.deepEqual(w.statuses(), ["1 done", "2 done", "3 pending"]);
	}
});

test("a crash during the re-verify: resume re-verifies the same step", async () => {
	const w = await crashed([...ran("1"), ...ran("2")]);
	await w.wizardCommand("resume goal");
	await w.wizardCommand("resume goal");
	assert.deepEqual(w.statuses(), ["1 done", "2 running", "3 pending"]);
});

test("resume of a step failed without a fix: the re-verify comes first, then the fix step dialog", async () => {
	const w = await crashed([...ran("1"), ...ran("2", "failed")]);
	const { calls } = await w.wizardCommand("resume goal");
	assert.match(agentPrompt(calls), /step 2 failed/i);
	assert.deepEqual(w.statuses(), ["1 running", "2 failed", "3 pending"]);
	const a = w.agent();
	await a.verify("1");
	await a.set("1", "done");
	await assert.rejects(() => a.verify("2"), /step 2 failed/);
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
});

test("resume of a failed step with an approved fix, cut off while it ran again: it stays stopped until it passes", async () => {
	const fix = { op: "fix", after: "2", step: { ...step("2a"), added: "x" } };
	const w = await crashed([...ran("1"), ...ran("2", "failed"), fix, ...ran("2a"), { op: "status", id: "2", status: "running" }]);
	await w.wizardCommand("resume goal");
	assert.deepEqual(w.statuses(), ["1 done", "2 failed", "2a running", "3 pending"]);
	const a = w.agent();
	await a.verify("2a");
	await a.set("2a", "done");
	await assert.rejects(() => a.set("3", "running"), /step 2 failed/);
	await a.set("2", "running");
	await assert.rejects(() => a.set("2", "done"), /verif/);
	await a.verify("2");
	await a.set("2", "done");
});

test("resume of a plan still in draft runs nothing and asks for approval again", async () => {
	const w = await crashed([], { approve: false });
	const before = readFileSync(w.file, "utf8");
	const { calls } = await w.wizardCommand("resume goal");
	assert.match(agentPrompt(calls), /draft[\s\S]*approve/i);
	assert.equal(readFileSync(w.file, "utf8"), before);
});

test("resume of a wizard whose tab is alive starts nothing and points at the tab", async () => {
	const w = await crashed(ran("1"));
	const before = readFileSync(w.file, "utf8");
	for (const herdr of [{ tabs: ["[3] wizard:goal"] }, { agents: ["wizard-goal"] }]) {
		const { calls, notes } = await w.wizardCommand("resume goal", herdr);
		assert.match(notes, /already open[\s\S]*wizard:goal/);
		assert.equal(calls.some((c) => c[2] === "create" || c[2] === "start"), false);
		assert.equal(readFileSync(w.file, "utf8"), before);
	}
	writeFileSync(w.file, before);
	// the start directory is gone: the caller's own one is used
	rmSync(w.repo, { recursive: true });
	assert.equal((await w.wizardCommand("resume goal")).calls.find((c) => c[2] === "create")![6], "/elsewhere");
	// herdr cannot say whether it lives: nothing is started
	const { calls, notes } = await w.wizardCommand("resume goal", { failOn: "tab list" });
	assert.match(notes, /tab list failed/);
	assert.equal(calls.some((c) => c[2] === "create"), false);
});

test("resume of an unknown, unreadable or finished wizard says so and opens nothing", async () => {
	const w = await crashed([...ran("1")], { steps: 1 });
	for (const slug of ["nope", "../goal"]) {
		const { notes, calls } = await w.wizardCommand(`resume ${slug}`);
		assert.match(notes, /no wizard/i);
		assert.deepEqual(calls, []);
	}
	assert.match((await w.wizardCommand("resume")).notes, /Usage/);
	await w.agent().call("wizard_done", { outcome: "VPN retired" });
	const done = await w.wizardCommand("resume goal");
	assert.match(done.notes, /finished[\s\S]*VPN retired/);
	assert.deepEqual(done.calls, []);
	mkdirSync(join(w.root, "torn"));
	writeFileSync(join(w.root, "torn", "plan.json"), "{ torn");
	assert.match((await w.wizardCommand("resume torn")).notes, /unreadable/);
});

test("list shows every unfinished wizard with goal, progress and whether its tab lives; a broken state dir does not break it", async () => {
	const w = await crashed([...ran("1")]);
	assert.match((await w.wizardCommand("list")).notes, /^goal {2}1\/3 {2}resumable {2}Goal$/m);
	assert.match((await w.wizardCommand("list", { tabs: ["wizard:goal"] })).notes, /^goal {2}1\/3 {2}running {2}Goal$/m);
	assert.match((await w.wizardCommand("list", { failOn: "tab list" })).notes, /^goal {2}1\/3 {2}unknown/m);
	for (const [name, content] of [["torn", "{ torn"], ["odd", "{}"], ["empty", undefined]]) {
		mkdirSync(join(w.root, name!));
		if (content) writeFileSync(join(w.root, name!, "plan.json"), content);
	}
	writeFileSync(join(w.root, "stray-file"), "");
	const { notes } = await w.wizardCommand("list");
	assert.match(notes, /^goal {2}1\/3/m);
	for (const name of ["torn", "odd", "empty"]) assert.match(notes, new RegExp(`^${name} {2}unreadable`, "m"));
	assert.doesNotMatch(notes, /stray/);
	writeFileSync(join(w.wdir, "finished"), "ok\n");
	assert.doesNotMatch((await w.wizardCommand("list")).notes, /^goal /m);
	for (const name of ["torn", "odd", "empty"]) rmSync(join(w.root, name), { recursive: true });
	assert.match((await w.wizardCommand("list")).notes, /no running or resumable/i);
});

test("an abort at a failed step mails the caller it was aborted, not done; state and tab stay", async () => {
	const w = await crashed([...ran("1", "failed")], { caller: "herr-nilsson-x" });
	const a = w.agent();
	await a.call("wizard_plan", { op: "fix", after: "1", step: fixStep }, user(["Abort"]).ctx);
	const mails = a.calls.filter((c) => c.includes("send"));
	assert.equal(mails.length, 1);
	assert.deepEqual(mails[0].slice(2, 4), ["send", "herr-nilsson-x"]);
	assert.match(mails[0][4], new RegExp(`^aborted: wizard goal at step 1, not finished\\b.*State: ${w.wdir}\\..*mail wizard-goal what you changed.*resume: goal`));
	assert.doesNotMatch(mails[0][4], /done:/);
	assert.deepEqual(closes(a.calls), []);

	const alone = await crashed([...ran("1", "failed")]);
	rmSync(join(alone.wdir, "caller")); // a wizard from before every one had a session in charge
	const b = alone.agent();
	const told = await b.call("wizard_plan", { op: "fix", after: "1", step: fixStep }, user(["Abort"]).ctx);
	assert.match(told.content[0].text, /until the session in charge mails you that it fixed the cause[\s\S]*does not know this: it has none\. Tell the user so\. Unsent: aborted: wizard goal/);
	assert.equal(b.calls.some((c) => c.includes("send")), false);
});

const mailed = (calls: Call[]) => calls.filter((c) => c.includes("send")).map((c) => c.slice(c.indexOf("send") + 1).join(" "));

test("a wizard needs a session in charge: wizard_start without a caller, or without exactly one of goal and resume, is refused", async () => {
	const { tools, root } = load();
	const start = (params: object) => tools.get("wizard_start").execute("id", params, undefined, undefined, ctx("/w"));
	await assert.rejects(() => start({ goal: "Goal" }), /give caller/);
	await assert.rejects(() => start({ goal: "Goal", caller: " " }), /give caller/);
	await assert.rejects(() => start({ caller: "owner-x" }), /either goal or resume/);
	await assert.rejects(() => start({ goal: "Goal", resume: "goal", caller: "owner-x" }), /either goal or resume/);
	assert.deepEqual(readdirSync(root), []);
});

test("wizard_start refuses a caller herdr does not know as a running agent, for a start and a resume alike", async () => {
	const w = await crashed([...ran("1")]);
	for (const params of [{ goal: "Other" }, { resume: "goal" }]) {
		const s = load({ root: w.root });
		await assert.rejects(() => s.tools.get("wizard_start").execute("id", { ...params, caller: "typo-owner" }, undefined, undefined, ctx("/w")), /no running agent is named "typo-owner"/);
		assert.equal(s.calls.some((c) => c[2] === "create"), false);
	}
	assert.deepEqual(readdirSync(w.root), ["goal"]);
	assert.equal(readFileSync(join(w.wdir, "caller"), "utf8"), "owner-x\n");
});

test("/wizard puts the session it is typed in in charge; one without a name gets one herdr accepts", async () => {
	for (const [agents, goal, caller] of [
		[["other", "spec7-owner"], "Goal", "spec7-owner"],
		[["other", ""], "Goal", "owner-goal"],
		[["owner-goal", ""], "Goal", "owner-goal-2"],
		[["other", ""], "Move the production DNS zone to Cloudflare", undefined],
	] as const) {
		const s = load({ agents: [...agents], env: { HERDR_PANE_ID: "w1:a1" } });
		await s.commands.get("wizard").handler(goal, ctx("/w"));
		const got = readFileSync(join(s.root, readdirSync(s.root)[0], "caller"), "utf8").trim();
		if (caller) assert.equal(got, caller);
		assert.match(got, /^[a-z][a-z0-9_-]{0,31}$/);
		assert.deepEqual(s.calls.filter((c) => c[2] === "rename"), agents[1] ? [] : [["herdr", "agent", "rename", "w1:a1", got]]);
	}
});

test("/wizard opens nothing when no session can be put in charge", async () => {
	// an agent without a pane id is not this session, also when this one's is not set
	for (const opts of [{ failOn: "agent list" }, { env: { HERDR_PANE_ID: "" } }, { agents: [""], failOn: "agent rename" }]) {
		const s = load(opts);
		const notes: string[] = [];
		await s.commands.get("wizard").handler("Goal", { ...ctx("/w"), ui: { notify: (m: string) => notes.push(m) } });
		assert.match(notes[0], /agent list failed|HERDR_PANE_ID|agent rename failed/);
		assert.deepEqual(readdirSync(s.root), []);
	}
});

test("/wizard resume leaves the wizard with its session while that one runs, else puts this one in charge", async () => {
	for (const [agents, caller, saved] of [[["me", "owner-x"], "owner-x", true], [["me"], "me", true], [["me", "owner-x"], "me", false]] as const) {
		const w = await crashed([...ran("1")]);
		if (!saved) rmSync(join(w.wdir, "caller")); // from before every wizard had a session in charge
		await w.wizardCommand("resume goal", { agents: [...agents] });
		assert.equal(readFileSync(join(w.wdir, "caller"), "utf8"), `${caller}\n`);
	}
});

test("a mail the session in charge did not get is handed to the wizard agent, to tell the user", async () => {
	const s = await runSession(undefined, undefined, undefined, true);
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	const failed = await s.call("wizard_run", { id: "1", command: "exit 4" });
	assert.match(failed.content[0].text, /herr-nilsson-x got no mail \(agent_blocked\)\. Tell the user so\. Unsent: failed: wizard goal at step 1/);
	const judged = await runSession(undefined, undefined, undefined, true);
	await judged.call("wizard_plan", { op: "status", id: "1", status: "running" });
	assert.match((await judged.call("wizard_plan", { op: "status", id: "1", status: "failed" })).content[0].text, /got no mail/);
});

test("a done: the session in charge did not get keeps the tab open once, so the user can read the outcome", async () => {
	for (const lost of [{ mailFails: true }, { agents: ["someone-else"] }]) {
		const w = await crashed([...ran("1")], { steps: 1 });
		const xdg = tmpDir("wizard-mail-");
		const pane = join(xdg, "herr-nilsson", "mail", "wizard-goal", "pane");
		mkdirSync(join(pane, "..", "new"), { recursive: true });
		writeFileSync(pane, "w1:p0\n");
		const s = load({ wizardDir: w.wdir, env: { HERDR_PANE_ID: "w1:p0", XDG_STATE_HOME: xdg }, ...lost });
		const done = () => s.tools.get("wizard_done").execute("id", { outcome: "verdict: approve" }, undefined, undefined, ctx("/w"));
		assert.match((await done()).content[0].text, /not closed[\s\S]*owner-x (got no mail|is no longer running)[\s\S]*verdict: approve/);
		assert.deepEqual(closes(s.calls), []);
		assert.equal(existsSync(join(w.wdir, "finished")), false, "it can still be resumed");
		assert.equal(readFileSync(pane, "utf8"), "w1:p0\n", "its inbox still takes mail");
		await done();
		assert.equal(closes(s.calls).length, 1);
		assert.ok(existsSync(join(w.wdir, "finished")));
	}
	// herdr cannot say who runs: a mail that was sent counts as delivered
	const w = await crashed([...ran("1")], { steps: 1 });
	const s = load({ wizardDir: w.wdir, failOn: "agent list" });
	await s.tools.get("wizard_done").execute("id", { outcome: "ok" }, undefined, undefined, ctx("/w"));
	assert.equal(closes(s.calls).length, 1);
});

test("a step that failed with nobody waiting for it is mailed at the wizard agent's next call", async () => {
	for (const next of [["wizard_plan", { op: "status", id: "2", status: "running" }], ["wizard_run", { id: "1", command: "true" }], ["wizard_done", { outcome: "ok" }]] as const) {
		const s = await runSession();
		await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
		assert.match((await s.call("wizard_run", { id: "1", command: "sleep 0.5; exit 3", timeout: 0.1 })).content[0].text, /timed out/);
		while (!existsSync(join(s.wdir, "steps", "1.done")) || existsSync(join(s.wdir, "running"))) await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual(mailed(s.calls), []);
		await assert.rejects(() => s.call(next[0], next[1]));
		assert.equal(mailed(s.calls).length, 1);
		assert.match(mailed(s.calls)[0], /failed: wizard goal at step 1/);

		const lost = await runSession(undefined, undefined, undefined, true);
		await lost.call("wizard_plan", { op: "status", id: "1", status: "running" });
		mkdirSync(join(lost.wdir, "steps"), { recursive: true });
		writeFileSync(join(lost.wdir, "steps", "1.done"), "3\n");
		await assert.rejects(() => lost.call(next[0], next[1]), /step 1 has failed meanwhile[\s\S]*got no mail[\s\S]*Tell the user so/);
		assert.deepEqual(lost.statuses(), ["1 failed", "2 pending"]);
	}
});

test("a failed step is mailed to the session in charge once, however it failed; a passed one is not", async () => {
	const ran = await runSession();
	await ran.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await ran.call("wizard_run", { id: "1", command: "true" });
	assert.deepEqual(mailed(ran.calls), []);
	await ran.call("wizard_run", { id: "1", command: "exit 4" });
	await ran.call("wizard_plan", { op: "status", id: "1", status: "failed" }).catch(() => {});
	assert.equal(mailed(ran.calls).length, 1);
	assert.match(mailed(ran.calls)[0], /^herr-nilsson-x failed: wizard goal at step 1 \(Step 1\)\. State: .*goal\..*mail wizard-goal what you changed$/);
	const judged = await runSession();
	await judged.call("wizard_plan", { op: "status", id: "1", status: "running" });
	await judged.call("wizard_plan", { op: "status", id: "1", status: "failed" });
	assert.equal(mailed(judged.calls).length, 1);
});

test("wizard_start with resume reopens a wizard whose tab or agent is gone, and takes charge of a live one without touching its tab", async () => {
	const w = await crashed([...ran("1", "failed")], { caller: "herr-nilsson-x" });
	const resume = async (opts: Parameters<typeof load>[0]) => {
		const s = load({ root: w.root, ...opts });
		const result = await s.tools.get("wizard_start").execute("id", { resume: "goal", caller: "new-owner" }, undefined, undefined, ctx("/w"));
		return { out: result.content[0].text, calls: s.calls };
	};
	const opened = (calls: Call[]) => calls.filter((c) => c[1] === "tab" && c[2] !== "list").map((c) => c[2]);
	// live by its name, or by its pane when it lost the name
	writeFileSync(join(w.wdir, "panes.json"), JSON.stringify({ agent: "w1:a1", plan: "w1:a2", io: "w1:p2", tab: "w1:t0" }));
	for (const agents of [["new-owner", "x", "y", "wizard-goal"], ["new-owner", ""]]) {
		const live = await resume({ tabs: ["wizard:goal"], agents });
		assert.match(live.out, /in charge of it now[\s\S]*wizard-goal/);
		assert.deepEqual(opened(live.calls), []);
		assert.equal(readFileSync(join(w.wdir, "caller"), "utf8"), "new-owner\n");
	}
	// the agent exited: its plan pane, an agent to herdr, does not count
	writeFileSync(join(w.wdir, "panes.json"), JSON.stringify({ agent: "w1:gone", plan: "w1:a1", io: "w1:p2", tab: "w1:t0" }));
	const exited = { tabs: ["wizard:goal"], agents: ["new-owner", ""] };
	const step1 = spawn("bash", [fileURLToPath(new URL("../extensions/wizard/step.sh", import.meta.url)), w.wdir, "1", "sleep 1"], { stdio: "ignore" });
	const ended = new Promise((r) => step1.on("exit", r));
	while (!existsSync(join(w.wdir, "running"))) await new Promise((r) => setTimeout(r, 10));
	await assert.rejects(() => resume(exited), /agent has exited, but step 1 still runs/);
	await ended;
	const replaced = await resume(exited);
	assert.match(replaced.out, /open again/);
	assert.deepEqual(opened(replaced.calls), ["close", "create"]);
	assert.deepEqual(replaced.calls.find((c) => c[2] === "close"), ["herdr", "tab", "close", "w1:t0"]);
	const gone = await resume({});
	assert.deepEqual(opened(gone.calls), ["create"]);
	assert.equal(existsSync(join(w.wdir, "opening")), false);
	// its tab is only just being opened: no agent yet, but not to be closed; a leftover of a dead session does not count
	writeFileSync(join(w.wdir, "opening"), "");
	await assert.rejects(() => resume(exited), /being opened right now/);
	utimesSync(join(w.wdir, "opening"), 1, 1);
	assert.deepEqual(opened((await resume(exited)).calls), ["close", "create"]);
	// two sessions at once: one opens it, the other is told to wait
	const both = await Promise.allSettled([resume({}), resume({})]);
	assert.deepEqual(both.map((r) => (r.status === "fulfilled" ? opened(r.value.calls) : /being opened right now/.test(r.reason.message))), [["create"], true]);
	// a tab that failed before panes.json was written has no agent either
	rmSync(join(w.wdir, "panes.json"));
	assert.deepEqual(opened((await resume(exited)).calls), ["close", "create"]);
});
