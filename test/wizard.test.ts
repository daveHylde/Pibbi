import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import wizard from "../extensions/wizard/index.ts";
import { readPlan } from "../extensions/wizard/plan.ts";

type Call = string[];

/**
 * The extension loaded against a stub pi whose `exec` is a fake herdr CLI, with a temp state root.
 * `wizardDir` makes it the wizard agent's own session (PIBBI_WIZARD_DIR set).
 */
function load(opts: { wizardDir?: string; failOn?: string } = {}) {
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
