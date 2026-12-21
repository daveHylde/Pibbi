import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { applyOp, newPlan, readPlan, renderPlan, runningStep, slugify, stateDir, writePlan, type Plan, type StepInput } from "../extensions/wizard/plan.ts";
import { watchPlan } from "../extensions/wizard/view.ts";
import { viewCommand } from "../extensions/wizard/index.ts";
import { tmpDir } from "./sandbox.ts";

const step = (id: string, extra: object = {}) => ({ id, title: `Step ${id}`, actor: "agent" as const, why: `why ${id}`, verify: `verify ${id}`, risk: `risk ${id}`, ...extra });
const drafted = (): Plan => applyOp(newPlan("Retire wg0"), { op: "set", steps: [step("1", { actor: "you" }), step("2"), step("3")] });
const approved = (): Plan => applyOp(drafted(), { op: "approve" });

test("a slug is the goal in lowercase words, and the state dir is under the overridable root", () => {
	assert.equal(slugify("Retire the  wg0 VPN!"), "retire-the-wg0-vpn");
	assert.equal(slugify("x".repeat(80)).length, 22, "wizard-<slug>-99 fits herdr's 32-character agent names");
	assert.equal(stateDir("a", { PIBBI_WIZARD_STATE: "/tmp/w" }), "/tmp/w/a");
	assert.match(stateDir("a", { HOME: "/h" }), /^\/h\/\.local\/state\/pibbi\/wizards\/a$/);
});

test("no step drives the password manager or asks for its master password; saying why not is fine", () => {
	const step = (over: Partial<StepInput>): StepInput => ({ id: "9", title: "T", actor: "you", why: "w", verify: "v", risk: "r", ...over });
	assert.throws(() => applyOp(newPlan("g"), { op: "set", steps: [step({ title: "Type the KeePass master password" })] }), /refused: step 9's title contains "master password"/);
	assert.throws(() => applyOp(approved(), { op: "add", after: "1", step: step({ added: "a", verify: "keepassxc-cli ls db" }) }), /refused: step 9's verify/);
	assert.equal(applyOp(newPlan("g"), { op: "set", steps: [step({ risk: "none: keepassxc-cli is never run" })] }).steps.length, 1);
});

test("set drafts every step as pending and unapproved; the plan round-trips through its file", () => {
	const plan = drafted();
	assert.deepEqual(plan.steps.map((s) => s.status), ["pending", "pending", "pending"]);
	assert.equal(plan.approved, undefined);
	const file = join(tmpDir("wizard-plan-"), "plan.json");
	assert.equal(readPlan(file), undefined);
	writePlan(file, plan);
	assert.deepEqual(readPlan(file), plan);
});

test("the plan tool rejects invalid writes and leaves the plan as it was", () => {
	const bad = (op: object, message: RegExp, plan = drafted()) => assert.throws(() => applyOp(plan, op as never), message);
	bad({ op: "set", steps: [] }, /at least one step/);
	bad({ op: "set", steps: [step("1"), step("1")] }, /duplicate step id "1"/);
	bad({ op: "set", steps: [step("1", { actor: "robot" })] }, /actor must be you or agent/);
	bad({ op: "set", steps: [step("1", { why: " " })] }, /why is required/);
	bad({ op: "set", steps: [step("1", { status: "done" })] }, /pending/);
	bad({ op: "set", steps: [step("1")] }, /already approved/, approved());
	bad({ op: "status", id: "9", status: "done" }, /no step "9"/, approved());
	bad({ op: "status", id: "1", status: "bogus" }, /status must be/, approved());
	bad({ op: "approve" }, /no steps/, newPlan("g"));
	bad({ op: "nope" }, /unknown op/);
});

test("no step can run until the plan is approved", () => {
	assert.throws(() => applyOp(drafted(), { op: "status", id: "1", status: "running" }), /not approved/);
	const running = applyOp(approved(), { op: "status", id: "1", status: "running" });
	assert.equal(running.steps[0].status, "running");
	assert.throws(() => applyOp(running, { op: "status", id: "2", status: "running" }), /step 1 is already running/);
	assert.equal(applyOp(running, { op: "status", id: "1", status: "done" }).steps[0].status, "done");
});

test("approval is recorded in the plan with a time", () => {
	const plan = applyOp(drafted(), { op: "approve" }, new Date("2026-12-21T10:00:00Z"));
	assert.equal(plan.approved, "2026-12-21T10:00:00.000Z");
});

test("a step added later carries its reason and sits after the step it follows", () => {
	const plan = applyOp(approved(), { op: "add", after: "2", step: step("2a", { added: "2 failed: disk full" }) });
	assert.deepEqual(plan.steps.map((s) => s.id), ["1", "2", "2a", "3"]);
	assert.equal(plan.steps[2].added, "2 failed: disk full");
	assert.throws(() => applyOp(approved(), { op: "add", after: "2", step: step("2a") }), /added reason/);
	assert.throws(() => applyOp(approved(), { op: "add", after: "9", step: step("9a", { added: "x" }) }), /no step "9"/);
	assert.throws(() => applyOp(approved(), { op: "add", after: "1", step: step("2", { added: "x" }) }), /duplicate step id "2"/);
});

test("render: a draft shows every step and that it awaits approval", () => {
	assert.equal(
		renderPlan(drafted()),
		[
			"Goal: Retire wg0",
			"DRAFT: waiting for your approval. Nothing runs before it.",
			"",
			"· 1  Step 1  [you]",
			"· 2  Step 2  [agent]",
			"· 3  Step 3  [agent]",
			"",
		].join("\n"),
	);
});

test("render: progress, markers and the current step's why, verify and risk", () => {
	let plan = approved();
	plan = applyOp(plan, { op: "status", id: "1", status: "done" });
	plan = applyOp(plan, { op: "status", id: "2", status: "running" });
	assert.equal(
		renderPlan(plan),
		[
			"Goal: Retire wg0",
			"Progress: 1/3",
			"",
			"✔ 1  Step 1  [you]",
			"▶ 2  Step 2  [agent]",
			"· 3  Step 3  [agent]",
			"",
			"Step 2: Step 2",
			"  why:    why 2",
			"  verify: verify 2",
			"  risk:   risk 2",
			"",
		].join("\n"),
	);
});

test("render: the next pending step is current when none runs; failed, skipped and added steps are marked", () => {
	let plan = applyOp(approved(), { op: "add", after: "1", step: step("1a", { added: "1 failed" }) });
	plan = applyOp(plan, { op: "status", id: "2", status: "skipped" });
	plan = applyOp(plan, { op: "status", id: "1", status: "failed" });
	const text = renderPlan(plan);
	assert.match(text, /✘ 1  Step 1  \[you\]/);
	assert.match(text, /· 1a  Step 1a  \[agent\]  \(added: 1 failed\)/);
	assert.match(text, /– 2  Step 2/);
	assert.match(text, /Step 1a: Step 1a\n {2}why: {4}why 1a/);
	plan = applyOp(plan, { op: "fix", after: "1", step: step("1b", { added: "1 failed" }) });
	const run = (p: Plan, id: string) => applyOp(applyOp(p, { op: "status", id, status: "running" }), { op: "status", id, status: "done" });
	const finished = ["1b", "1", "1a", "3"].reduce(run, plan);
	assert.doesNotMatch(renderPlan(finished), /why:/);
	assert.match(renderPlan(finished), /Progress: 4\/5/);
});

test("the viewer redraws whenever the plan file changes", async () => {
	const file = join(tmpDir("wizard-view-"), "plan.json");
	const drawn: string[] = [];
	const stop = watchPlan(file, (text) => drawn.push(text), 10);
	const wait = () => new Promise((r) => setTimeout(r, 60));
	await wait();
	assert.match(drawn.at(-1)!, /Waiting for the wizard agent/);
	writePlan(file, drafted());
	await wait();
	assert.match(drawn.at(-1)!, /DRAFT/);
	const count = drawn.length;
	await wait();
	assert.equal(drawn.length, count, "an unchanged plan is not redrawn");
	writePlan(file, approved());
	await wait();
	assert.match(drawn.at(-1)!, /Progress: 0\/3/);
	writeFileSync(file, "{ torn");
	await wait();
	assert.match(drawn.at(-1)!, /Progress: 0\/3/, "an unreadable plan keeps the last view");
	stop();
});

test("the viewer command prints the plan once with --once", () => {
	const file = join(tmpDir("wizard-view-"), "plan.json");
	writePlan(file, drafted());
	const view = fileURLToPath(new URL("../extensions/wizard/view.ts", import.meta.url));
	const out = execFileSync(process.execPath, ["--no-warnings", "--experimental-strip-types", view, file, "--once"], { encoding: "utf8" });
	assert.match(out, /Goal: Retire wg0/);
	assert.equal(readFileSync(file, "utf8").includes("Retire wg0"), true);
});

const failedAt = (id: string, plan = approved()) => applyOp(applyOp(plan, { op: "status", id, status: "running" }), { op: "status", id, status: "failed" });
const set = (plan: Plan, id: string, status: Plan["steps"][number]["status"]) => applyOp(plan, { op: "status", id, status });

test("a failed step stops the plan: nothing runs, finishes or is skipped until the user has answered on a fix step", () => {
	const plan = failedAt("2");
	for (const [id, status] of [["3", "running"], ["3", "done"], ["3", "skipped"], ["2", "running"], ["2", "done"], ["2", "skipped"], ["2", "pending"]] as const)
		assert.throws(() => set(plan, id, status), /step 2 failed/, `${id} ${status}`);
	assert.throws(() => applyOp(plan, { op: "add", after: "3", step: step("3a", { added: "x" }) }), /step 2 failed.*op fix/);
});

test("a fix step goes after the failed one, which runs again only once the fix is done", () => {
	assert.throws(() => applyOp(approved(), { op: "fix", after: "1", step: step("1a", { added: "x" }) }), /step 1 has not failed/);
	assert.throws(() => applyOp(failedAt("2"), { op: "fix", after: "2", step: step("2a") }), /added reason/);
	let plan = applyOp(failedAt("2"), { op: "fix", after: "2", step: step("2a", { added: "disk full" }) });
	assert.deepEqual(plan.steps.map((s) => s.id), ["1", "2", "2a", "3"]);
	assert.match(renderPlan(plan), /✘ 2 .*\n· 2a .*\(added: disk full\)/);
	assert.throws(() => applyOp(plan, { op: "fix", after: "2", step: step("2b", { added: "x" }) }), /already has the fix step 2a/);
	assert.throws(() => set(plan, "2", "running"), /step 2 failed/);
	assert.throws(() => set(plan, "3", "running"), /step 2 failed/);
	assert.throws(() => set(plan, "2a", "skipped"), /step 2 failed/);
	plan = set(set(plan, "2a", "running"), "2a", "done");
	assert.throws(() => set(plan, "2a", "running"), /step 2 failed/, "a done fix does not run again");
	assert.throws(() => set(plan, "3", "running"), /step 2 failed/);
	plan = set(set(plan, "2", "running"), "2", "done");
	assert.equal(set(plan, "3", "running").steps[3].status, "running");
});

test("a failed fix step needs its own fix, and a retry that fails again needs a new one", () => {
	let plan = applyOp(failedAt("2"), { op: "fix", after: "2", step: step("2a", { added: "a" }) });
	plan = set(set(plan, "2a", "running"), "2a", "failed");
	assert.throws(() => set(plan, "2", "running"), /failed/);
	plan = applyOp(plan, { op: "fix", after: "2a", step: step("2b", { added: "b" }) });
	for (const id of ["2b", "2a"]) plan = set(set(plan, id, "running"), id, "done");
	plan = set(set(plan, "2", "running"), "2", "failed");
	assert.throws(() => set(plan, "2", "running"), /step 2 failed/);
	assert.equal(applyOp(plan, { op: "fix", after: "2", step: step("2c", { added: "c" }) }).steps.some((s) => s.id === "2c"), true);
});

test("a failed step with an answered fix can be skipped, and a skipped fix lets a new one be proposed", () => {
	let plan = applyOp(failedAt("2"), { op: "fix", after: "2", step: step("2a", { added: "a" }) });
	plan = set(set(plan, "2a", "running"), "2a", "failed");
	plan = applyOp(plan, { op: "fix", after: "2a", step: step("2b", { added: "b" }) });
	plan = set(plan, "2a", "skipped");
	const again = applyOp(plan, { op: "fix", after: "2", step: step("2c", { added: "c" }) });
	assert.ok(again.steps.some((s) => s.id === "2c"));
});

test("a live pid that is not this wizard's step helper does not count as a running step", () => {
	const dir = tmpDir("wizard-running-");
	// after a reboot the pid of a stale `running` file may be anyone's
	writeFileSync(join(dir, "running"), `1 ${process.pid}\n`);
	assert.equal(runningStep(dir), undefined);
	const helper = (of: string) => spawn("bash", ["-c", "sleep 30; true", "/x/step.sh", of, "1"], { stdio: "ignore" });
	for (const [of, expected] of [["/another/wizard", undefined], [dir, "1"]] as const) {
		const child = helper(of);
		writeFileSync(join(dir, "running"), `1 ${child.pid}\n`);
		assert.equal(runningStep(dir), expected);
		child.kill();
	}
});

test("the plan pane runs its view through pi's own binary, which takes no node flags, or through node", () => {
	const pi = viewCommand("/s/it's/plan.json", "/usr/lib/pi-coding-agent/pi", true);
	assert.match(pi, /^BUN_BE_BUN=1 '\/usr\/lib\/pi-coding-agent\/pi' '[^']+\/extensions\/wizard\/view\.ts' '\/s\/it'\\''s\/plan\.json'$/);
	assert.match(viewCommand("/s/plan.json", "/usr/bin/node", false), /^'\/usr\/bin\/node' --no-warnings --experimental-strip-types '[^']+view\.ts' '\/s\/plan\.json'$/);
});
