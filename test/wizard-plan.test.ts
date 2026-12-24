import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyOp, newPlan, readPlan, renderPlan, runningStep, slugify, stateDir, writePlan, type Plan, type StepInput } from "../extensions/wizard/plan.ts";
import { fakeStep } from "./fake-step.ts";
import { tmpDir } from "./sandbox.ts";

const step = (id: string, extra: object = {}) => ({ id, title: `Step ${id}`, actor: "agent" as const, intro: `intro ${id}`, clicks: [`click ${id}`], verify: `verify ${id}`, ...extra });
const drafted = (): Plan => applyOp(newPlan("Retire wg0"), { op: "set", steps: [step("1", { actor: "you" }), step("2"), step("3")] });

test("a slug is the goal in lowercase words, and the state dir is under the overridable root", () => {
	assert.equal(slugify("Retire the  wg0 VPN!"), "retire-the-wg0-vpn");
	assert.equal(slugify("x".repeat(80)).length, 22, "wizard-<slug>-99 fits herdr's 32-character agent names");
	assert.equal(stateDir("a", { PIBBI_WIZARD_STATE: "/tmp/w" }), "/tmp/w/a");
	assert.match(stateDir("a", { HOME: "/h" }), /^\/h\/\.local\/state\/pibbi\/wizards\/a$/);
});

test("no step drives the password manager or asks for its master password; saying why not is fine", () => {
	const step = (over: Partial<StepInput>): StepInput => ({ id: "9", title: "T", actor: "you", intro: "w", clicks: ["c"], verify: "v", ...over });
	assert.throws(() => applyOp(newPlan("g"), { op: "set", steps: [step({ title: "Type the KeePass master password" })] }), /refused: step 9's title contains "master password"/);
	assert.throws(() => applyOp(drafted(), { op: "add", after: "1", step: step({ added: "a", verify: "keepassxc-cli ls db" }) }), /refused: step 9's verify/);
	assert.equal(applyOp(newPlan("g"), { op: "set", steps: [step({ title: "T", verify: "v" })] }).steps.length, 1);
	for (const over of [{ intro: "Unlock your keepassxc-cli" }, { clicks: ["Type the master password"] }]) assert.throws(() => applyOp(newPlan("g"), { op: "set", steps: [step(over)] }), /refused: step 9's (intro|click 1)/);
});

test("what a new step's card says is checked: the intro, the clicks and the page", () => {
	const draft = (over: object) => () => applyOp(newPlan("g"), { op: "set", steps: [step("1", { actor: "you", ...over })] });
	const signoff = { actor: "agent", signoff: "production", target: "t", undo: "no" };
	for (const over of [{ intro: undefined }, { intro: " " }, { ...signoff, intro: undefined }]) assert.throws(draft(over), /step 1: intro is required/);
	assert.throws(draft({ intro: "One. Two. Three. Four." }), /step 1's intro is more than 3 sentences/);
	assert.doesNotThrow(draft({ intro: "One, e.g. this. Two? Three!" }));
	for (const clicks of [["a", "b", "c", "d", "e"], ["a", " "], [1], "a"]) assert.throws(draft({ clicks }), /step 1's clicks are one to 4 lines/);
	for (const clicks of [undefined, []]) assert.throws(draft({ clicks }), /step 1: clicks are required/);
	for (const url of ["file:///etc/passwd", "ftp://example.test/", "example.test", "https://a b", "https://"]) assert.throws(draft({ url }), /step 1's url must be an http or https address/);
	assert.equal(draft({ url: " https://example.test/keys " })().steps[0].url, "https://example.test/keys");
});

test("set drafts every step as pending; the plan round-trips through its file", () => {
	const plan = drafted();
	assert.deepEqual(plan.steps.map((s) => s.status), ["pending", "pending", "pending"]);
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
	bad({ op: "set", steps: [step("1", { verify: " " })] }, /verify is required/);
	bad({ op: "set", steps: [step("1", { status: "done" })] }, /pending/);
	bad({ op: "set", steps: [step("1")] }, /has run something/, applyOp(drafted(), { op: "status", id: "1", status: "running" }));
	bad({ op: "status", id: "9", status: "done" }, /no step "9"/, drafted());
	bad({ op: "status", id: "1", status: "bogus" }, /status must be/, drafted());
	bad({ op: "approve" }, /only a withdrawn wizard/, drafted());
	bad({ op: "nope" }, /unknown op/);
});

test("a drafted plan runs at once; a new set replaces it only while nothing of it has run", () => {
	const redrafted = applyOp(drafted(), { op: "set", steps: [step("9")] });
	assert.deepEqual(redrafted.steps.map((s) => s.id), ["9"]);
	const running = applyOp(drafted(), { op: "status", id: "1", status: "running" });
	assert.equal(running.steps[0].status, "running");
	assert.throws(() => applyOp(running, { op: "status", id: "2", status: "running" }), /step 1 is already running/);
	assert.equal(applyOp(running, { op: "status", id: "1", status: "done" }).steps[0].status, "done");
	// set pending again, it has still run
	const back = applyOp(running, { op: "status", id: "1", status: "pending" });
	assert.throws(() => applyOp(back, { op: "set", steps: [step("9")] }), /has run something/);
});

const gate = { signoff: "production", target: "the prod zone", undo: "no" };

test("a step that needs a sign-off names production or irreversible, with target and undo; risky is gone", () => {
	const one = (extra: object) => applyOp(newPlan("g"), { op: "set", steps: [step("1", extra)] }).steps[0];
	for (const signoff of ["production", "irreversible"]) assert.equal(one({ ...gate, signoff }).signoff, signoff);
	assert.throws(() => one({ ...gate, signoff: "staging" }), /signoff is production or irreversible/);
	for (const field of ["target", "undo"]) assert.throws(() => one({ ...gate, [field]: " " }), new RegExp(`${field} is required`));
	assert.throws(() => one({ risky: true, target: "t", undo: "no" }), /risky is gone: .*signoff/);
});

test("an agent step that applies to prod is refused without a sign-off, when drafted, added or proposed as a fix", () => {
	const prod = { applies: [{ issue: 7, stage: "prod" }] };
	const refused = /step 9 applies to prod: .*signoff/;
	assert.throws(() => applyOp(newPlan("g"), { op: "set", steps: [step("9", prod)] }), refused);
	assert.throws(() => applyOp(drafted(), { op: "add", after: "1", step: step("9", { ...prod, added: "a" }) }), refused);
	assert.throws(() => applyOp(failedAt("2"), { op: "fix", after: "2", step: step("9", { ...prod, added: "a" }) }), refused);
	for (const extra of [{ ...prod, ...gate }, { ...prod, actor: "you" }, { applies: [{ issue: 7, stage: "staging" }] }])
		applyOp(newPlan("g"), { op: "set", steps: [step("9", extra)] });
});

test("a skipped step keeps why it was skipped; taken up again, it loses that", () => {
	for (const reason of [undefined, " "]) assert.throws(() => applyOp(drafted(), { op: "status", id: "2", status: "skipped", reason }), /reason/);
	assert.throws(() => applyOp(drafted(), { op: "status", id: "2", status: "skipped", reason: "x".repeat(201) }), /reason is 201 characters/);
	const plan = applyOp(drafted(), { op: "status", id: "2", status: "skipped", reason: "already set" });
	assert.equal(plan.steps[1].skipped, "already set");
	assert.match(renderPlan(plan), /– 2 {2}Step 2 {2}\[agent\] {2}\(skipped: already set\)/);
	assert.equal(applyOp(plan, { op: "status", id: "2", status: "pending" }).steps[1].skipped, undefined);
});

test("a step names the issues it applies, each with a stage; a missing or unknown one refuses the plan", () => {
	const set = (applies: unknown) => applyOp(newPlan("g"), { op: "set", steps: [step("1", { actor: "you", applies: applies as never })] });
	assert.deepEqual(set([{ issue: 7, stage: "staging" }]).steps[0].applies, [{ issue: 7, stage: "staging" }]);
	assert.equal(set([]).steps[0].applies, undefined);
	for (const applies of [[{ issue: 7 }], [{ issue: 7, stage: "production" }], [{ stage: "prod" }], [{ issue: 0, stage: "prod" }], [{ issue: 1.5, stage: "prod" }], [null], { issue: 7, stage: "prod" }])
		assert.throws(() => set(applies), /step 1: applies names each issue by its number with a stage, staging or prod/);
	assert.match(renderPlan(set([{ issue: 7, stage: "prod" }])), /· 1  Step 1  \[you\]  \(asks you first\)  \(applies #7 prod\)/);
});

test("a step added later carries its reason and sits after the step it follows", () => {
	const plan = applyOp(drafted(), { op: "add", after: "2", step: step("2a", { added: "2 failed: disk full" }) });
	assert.deepEqual(plan.steps.map((s) => s.id), ["1", "2", "2a", "3"]);
	assert.equal(plan.steps[2].added, "2 failed: disk full");
	assert.throws(() => applyOp(drafted(), { op: "add", after: "2", step: step("2a") }), /added reason/);
	assert.throws(() => applyOp(drafted(), { op: "add", after: "9", step: step("9a", { added: "x" }) }), /no step "9"/);
	assert.throws(() => applyOp(drafted(), { op: "add", after: "1", step: step("2", { added: "x" }) }), /duplicate step id "2"/);
});

test("a withdrawn wizard is held until its redraft is approved or carries a new question id", () => {
	const held = applyOp(applyOp(drafted(), { op: "question", question: "q1" }), { op: "withdraw", by: "hn", reason: "changed" });
	const redraft = (plan: Plan) => applyOp(plan, { op: "set", steps: [step("1")] });
	const question = (plan: Plan, id: string) => applyOp(plan, { op: "question", question: id });
	// a new id alone releases nothing that was withdrawn
	assert.ok(question(held, "q2").withdrawn);
	assert.ok(redraft(held).withdrawn);
	assert.ok(question(redraft(held), "q1").withdrawn, "the withdrawn id is no new one");
	assert.equal(question(redraft(held), "q2").withdrawn, undefined);
	assert.equal(redraft(question(held, "q2")).withdrawn, undefined);
	assert.equal(applyOp(redraft(held), { op: "approve" }).withdrawn, undefined);
	assert.throws(() => applyOp(held, { op: "approve" }), /withdrawn/);
});

test("render: progress, markers and the current step's verify", () => {
	let plan = drafted();
	assert.throws(() => applyOp(plan, { op: "status", id: "1", status: "done" }), /step 1 is not running/);
	plan = applyOp(plan, { op: "status", id: "1", status: "running" });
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
			"  verify: verify 2",
			"",
		].join("\n"),
	);
});

test("render: the next pending step is current when none runs; failed, skipped and added steps are marked", () => {
	let plan = applyOp(drafted(), { op: "add", after: "1", step: step("1a", { added: "1 failed" }) });
	plan = applyOp(plan, { op: "status", id: "2", status: "skipped", reason: "r" });
	plan = applyOp(plan, { op: "status", id: "1", status: "failed" });
	const text = renderPlan(plan);
	assert.match(text, /✘ 1  Step 1  \[you\]/);
	assert.match(text, /· 1a  Step 1a  \[agent\]  \(added: 1 failed\)/);
	assert.match(text, /– 2  Step 2/);
	assert.match(text, /Step 1a: Step 1a\n {2}verify: verify 1a/);
	plan = applyOp(plan, { op: "fix", after: "1", step: step("1b", { added: "1 failed" }) });
	const run = (p: Plan, id: string) => applyOp(applyOp(p, { op: "status", id, status: "running" }), { op: "status", id, status: "done" });
	const finished = ["1b", "1", "1a", "3"].reduce(run, plan);
	assert.doesNotMatch(renderPlan(finished), /verify:/);
	assert.match(renderPlan(finished), /Progress: 4\/5/);
});

const failedAt = (id: string, plan = drafted()) => applyOp(applyOp(plan, { op: "status", id, status: "running" }), { op: "status", id, status: "failed" });
const set = (plan: Plan, id: string, status: Plan["steps"][number]["status"]) => applyOp(plan, { op: "status", id, status, reason: "r" });

test("a failed step stops the plan: nothing runs, finishes or is skipped until its fix step is added", () => {
	const plan = failedAt("2");
	for (const [id, status] of [["3", "running"], ["3", "done"], ["3", "skipped"], ["2", "running"], ["2", "done"], ["2", "skipped"], ["2", "pending"]] as const)
		assert.throws(() => set(plan, id, status), /step 2 failed/, `${id} ${status}`);
	assert.throws(() => applyOp(plan, { op: "add", after: "3", step: step("3a", { added: "x" }) }), /step 2 failed.*op fix/);
});

test("a fix step goes after the failed one, which runs again only once the fix is done", () => {
	assert.throws(() => applyOp(drafted(), { op: "fix", after: "1", step: step("1a", { added: "x" }) }), /step 1 has not failed/);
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

test("a failed step with a fix can be skipped, and a skipped fix lets a new one be proposed", () => {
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
	for (const [of, expected] of [["/another/wizard", undefined], [dir, "1"]] as const) {
		const child = fakeStep(of, "1");
		writeFileSync(join(dir, "running"), `1 ${child.pid}\n`);
		assert.equal(runningStep(dir), expected);
		child.kill();
	}
});
