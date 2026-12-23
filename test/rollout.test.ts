/** The rolling update's order, CI and update: when a rollout starts, what it waits for and which sessions it takes. The fake install: rollout-fleet.ts. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import rollout from "../extensions/rollout.ts";
import { fleet, own, SCRIPTS, tick, until } from "./rollout-fleet.ts";
import { tmpDir } from "./sandbox.ts";

/** A session of David's on this machine with a wizard open, as it publishes it; this test process stands for it. */
const wizardState = (T: string) => {
	const file = `${T}/state/pibbi/sessions/wizard.json`;
	const started = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
	return { file, text: JSON.stringify({ pid: process.pid, started, pane: null, name: null, loaded: null, reasons: ["a wizard is open"] }) };
};

// Each test has its own install. More at a time gains nothing in CI: they are limited by the CPU.
describe("rollout", { concurrency: 2 }, () => {
	test("a green main is rolled out: Pibbi alone is updated, one idle session first, then the others drain at once, herr-nilsson and tingfinn last; others are left alone", async (t) => {
		const o = await fleet(t, [
			{ name: "spec1-owner", busy: true },
			{ name: "spec2-owner" },
			{ name: "spec3-owner", busy: true },
			{ name: "herr-nilsson-x" },
			{ name: "davids", own: true },
			{ name: "ancient", old: true },
		], "new");
		const before = { pid: o.boardPid(), command: o.boardCommand() };
		const next = o.commit("success");
		const done = o.look();
		await until(() => o.drains().join() === "spec1-owner,spec3-owner", "both busy sessions to drain");
		assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
		// Merged during the rollout: not taken by this one.
		const later = o.commit("success");
		o.free("spec1-owner");
		await until(() => o.events().includes("started spec1-owner"), "spec1's restart");
		// One still waits: herr-nilsson and tingfinn do too.
		await tick(600);
		assert.ok(!o.events().some((e) => /herr-nilsson|tingfinn/.test(e)), o.events().join());
		o.free("spec3-owner");
		assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.lines("pi.log"), ["update --extension git:github.com/daveHylde/Pibbi --no-approve"]);
		for (const name of ["spec1-owner", "spec2-owner", "spec3-owner", "herr-nilsson-x"]) assert.equal(o.state(name)!.loaded, next, name);
		assert.equal(o.state("davids")!.loaded, o.first);
		assert.ok(!o.events().some((e) => /davids|ancient/.test(e)), o.events().join());
		assert.deepEqual(o.events().slice(-4), ["quit herr-nilsson-x", "started herr-nilsson-x", "quit tingfinn", "started tingfinn"]);
		assert.notEqual(o.boardPid(), before.pid);
		assert.ok(o.lines("keys.log").includes("w9:t ctrl+u"));
		assert.deepEqual(o.boardCommand(), before.command);
		assert.match(o.read("state/pibbi/rollout.log"), /publishes no state: ancient \(pane w1:p6\)/);
		assert.equal(o.status()!.phase, "done");
		assert.equal(o.status()!.version, next);
		assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "restarted", "spec3-owner": "restarted", ancient: "no-state", "herr-nilsson-x": "restarted", tingfinn: "restarted" });
		assert.equal(o.status()!.failed, null);

		// The next look takes the later merge.
		await o.look();
		assert.equal(o.lines("pi.log").length, 2);
		assert.equal(o.state("spec3-owner")!.loaded, later);
	});

	test("a rollout leaves a parked session alone and still finishes; dropped from parked, the next look takes it (#457)", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner" }, { name: "davids", own: true }]);
		const park = (names: string[]) => {
			fs.mkdirSync(`${o.T}/agent/herr-nilsson`, { recursive: true });
			fs.writeFileSync(`${o.T}/agent/herr-nilsson/o_x.decisions.json`, JSON.stringify({ version: 1, parked: names.map((name) => ({ name, reason: "later" })) }));
		};
		park(["spec1-owner", "davids"]);
		const next = o.commit("success");
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
		assert.deepEqual(o.drains(), []);
		assert.equal(o.status()!.phase, "done");

		park([]);
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.state("spec1-owner")!.loaded, next);
		assert.equal(o.state("davids")!.loaded, next);
	});

	test("a parked session an earlier rollout did not get back is neither retried nor a reason for a new rollout (#457)", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		fs.mkdirSync(`${o.T}/agent/herr-nilsson`, { recursive: true });
		fs.writeFileSync(`${o.T}/agent/herr-nilsson/o_x.decisions.json`, JSON.stringify({ version: 1, parked: [{ name: "spec9-owner", reason: "later" }] }));
		const lost = `${o.T}/state/pibbi/failed/spec9-owner.json`;
		fs.mkdirSync(`${o.T}/state/pibbi/failed`, { recursive: true });
		fs.writeFileSync(lost, JSON.stringify({ name: "spec9-owner", pane_id: "w1:p9", session: "/gone.jsonl", pid: 999999 }));

		// Nothing else is on old code: the parked one starts no rollout of the installed main.
		assert.equal(await o.look(), 0);
		assert.equal(o.status(), null);

		o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "done");
		assert.ok(!o.read("state/pibbi/rollout.log").includes("spec9-owner"), o.read("state/pibbi/rollout.log"));
		assert.ok(fs.existsSync(lost));
	});

	test("a red, running or unreadable CI changes nothing, and looks share one result through the stamp", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		for (const ci of ["failure", "running", "unreadable", undefined]) {
			o.commit(ci);
			assert.equal(await o.look(), 0);
		}
		assert.equal(o.lines("gh.log").length, 4);
		assert.match(o.lines("gh.log")[0], /^run list --commit [0-9a-f]{40} --branch main --workflow smoke\.yml /);
		assert.deepEqual(o.lines("pi.log"), []);
		assert.deepEqual(o.events(), []);
		o.commit("success");
		await o.look({ PIBBI_ROLLOUT_STAMP_S: "270" });
		assert.equal(o.lines("gh.log").length, 4);
		await o.look();
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	});

	test("two looks at once make one rollout; main moving during the update holds every restart until that commit is green", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		fs.writeFileSync(`${o.T}/moved`, "");
		fs.writeFileSync(
			`${o.T}/during-update`,
			`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && git rev-parse HEAD > ${o.T}/moved && printf running > ${o.T}/ci/$(cat ${o.T}/moved)\n`,
		);
		const both = [o.look(), o.look()];
		await until(() => o.status()?.phase === "waiting-ci", "the wait for CI");
		await tick(600);
		assert.deepEqual(o.events(), []);
		const moved = o.read("moved").trim();
		assert.equal(o.status()!.version, moved);
		fs.writeFileSync(`${o.T}/ci/${moved}`, "success");
		assert.deepEqual(await Promise.all(both), [0, 0]);
		assert.equal(o.lines("pi.log").length, 1);
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
		assert.equal(o.state("spec1-owner")!.loaded, moved);
	});

	test("a red commit that main moved to ends the rollout", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		fs.writeFileSync(
			`${o.T}/during-update`,
			`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && printf failure > ${o.T}/ci/$(git rev-parse HEAD)\n`,
		);
		assert.equal(await o.look(), 0);
		assert.equal(o.status()!.phase, "ci-red");
		await o.look();
		assert.deepEqual(o.events(), []);
		assert.equal(o.lines("pi.log").length, 1);
	});

	test("with no idle session the first to become safe goes first, alone", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner", busy: true }, { name: "spec2-owner", busy: true }]);
		o.commit("success");
		const done = o.look();
		await until(() => o.status()?.phase === "first", "the wait for a first session");
		await tick(600);
		assert.deepEqual(o.drains(), []);
		o.free("spec2-owner");
		await until(() => o.drains().join() === "spec1-owner", "the other to drain");
		assert.deepEqual(o.events(), ["quit spec2-owner", "started spec2-owner"]);
		o.free("spec1-owner");
		assert.equal(await done, 0);
		assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "restarted" });
	});

	test("a safe session with mail waiting does not go first, and a session whose pane is closed meanwhile is no failure", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner" }, { name: "spec3-owner", busy: true }]);
		fs.writeFileSync(`${o.T}/state/herr-nilsson/mail/spec1-owner/new/1.msg`, "news");
		o.commit("success");
		const done = o.look();
		await until(() => o.drains().includes("spec3-owner"), "spec3 to drain");
		assert.deepEqual(o.events().slice(0, 2), ["quit spec2-owner", "started spec2-owner"]);
		const { pid } = o.world("spec3-owner");
		o.remove(`world/${o.paneOf("spec3-owner")}.json`);
		process.kill(pid, "SIGKILL");
		assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.statuses()["spec3-owner"], "refused");
		assert.equal(o.statuses()["spec1-owner"], "restarted");
		assert.deepEqual(o.mailed("herr-nilsson-x"), []);
	});

	test("a session that is never safe is refused, not failed: no mail, and the next look takes it without another update", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }]);
		o.touch(`question-${o.paneOf("spec1-owner")}`);
		await until(() => o.state("spec1-owner")?.safe === false, "the question");
		const next = o.commit("success");
		assert.equal(await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "unfinished");
		assert.match(o.status()!.sessions["spec1-owner"].error!, /not safe within 1s \(a question is open\)/);
		assert.equal(o.status()!.failed, null);
		assert.deepEqual(o.mailed("herr-nilsson-x"), []);
		assert.deepEqual(o.events(), []);
		o.remove(`question-${o.paneOf("spec1-owner")}`);
		await until(() => o.state("spec1-owner")?.safe === true, "the answer");
		await o.look();
		assert.equal(o.state("spec1-owner")!.loaded, next);
		assert.equal(o.lines("pi.log").length, 1);
		assert.equal(o.status()!.phase, "done");
	});

	test("the drained sessions quit one at a time, each once the one before is back", async (t) => {
		const o = await fleet(t, [1, 2, 3, 4].map((n) => ({ name: `spec${n}-owner` })));
		o.touch(`slow-start-${o.paneOf("spec3-owner")}`);
		o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		const events = o.events();
		assert.equal(events.length, 8, events.join());
		for (let i = 0; i < 8; i += 2) assert.equal(events[i + 1], events[i].replace("quit", "started"), events.join());
	});

	test("an install pi left incomplete is updated again before any restart, a fresh one is left to finish", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		const marker = `${path.dirname(o.install)}/.Pibbi.pi-update-incomplete`;
		fs.writeFileSync(marker, "");
		o.commit("success");
		assert.equal(await o.look(), 0);
		assert.deepEqual(o.lines("pi.log"), []);
		const old = Date.now() / 1000 - 3600;
		fs.utimesSync(marker, old, old);
		// This update does not complete it either.
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "update-failed");
		assert.deepEqual(o.events(), []);
		fs.writeFileSync(`${o.T}/during-update`, `rm "${marker}"\n`);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.lines("pi.log").length, 2);
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	});

	test("a failed update or a CI that never ends restarts nobody, and the next look tries again", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		const next = o.commit("success");
		o.touch("update-fails");
		assert.equal(await o.look(), 0);
		assert.equal(o.status()!.phase, "update-failed");
		assert.match(o.status()!.error!, /pi update failed/);
		o.remove("update-fails");
		fs.writeFileSync(
			`${o.T}/during-update`,
			`cd ${o.T}/work && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved && git push -q origin main && printf running > ${o.T}/ci/$(git rev-parse HEAD)\n`,
		);
		assert.equal(await o.look({ PIBBI_ROLLOUT_CI_WAIT: "1" }), 0);
		assert.equal(o.status()!.phase, "ci-timeout");
		assert.deepEqual(o.events(), []);
		const moved = o.status()!.version;
		assert.notEqual(moved, next);
		fs.writeFileSync(`${o.T}/ci/${moved}`, "success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.state("spec1-owner")!.loaded, moved);
	});

	test("the rollout goes on when the session that started it is restarted", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
		const next = o.commit("success");
		o.env.PIBBI_ROLLOUT_STAMP_S = "600";
		fs.writeFileSync(`${o.T}/agent/settings.json`, JSON.stringify({ pibbi: { rollout: true } }));
		await until(() => o.drains().join() === "spec2-owner", "spec1 restarted and spec2 draining");
		assert.equal(o.state("spec1-owner")!.loaded, next);
		o.free("spec2-owner");
		await until(() => o.status()!.phase === "done", "the end of the rollout");
		assert.equal(o.state("spec2-owner")!.loaded, next);
	});

	test("off by default: nothing is started until pibbi.rollout is true, and only from an installed Pibbi", async (t) => {
		const dir = tmpDir("rollout-ext-");
		const agent = `${dir}/agent`;
		const root = `${agent}/git/github.com/daveHylde/Pibbi`;
		fs.mkdirSync(`${root}/${SCRIPTS}`, { recursive: true });
		fs.writeFileSync(`${root}/${SCRIPTS}/rollout.sh`, `echo look >>"${dir}/looks"\n`);
		const session = (packageRoot: string) => {
			const handlers: Record<string, (e: unknown, ctx: unknown) => void> = {};
			rollout({ on: (name: string, h: (e: unknown, ctx: unknown) => void) => (handlers[name] = h) } as never, {
				env: { ...process.env, PI_CODING_AGENT_DIR: agent, HOME: dir },
				root: packageRoot,
				intervalMs: 30,
			});
			handlers.session_start({}, { hasUI: true });
			return () => handlers.session_shutdown({}, {});
		};
		const looks = () => (fs.existsSync(`${dir}/looks`) ? fs.readFileSync(`${dir}/looks`, "utf8").length : 0);
		const stop = session(root);
		await tick(200);
		for (const settings of ["{}", '{"pibbi":{"rollout":"yes"}}']) {
			fs.writeFileSync(`${agent}/settings.json`, settings);
			await tick(200);
		}
		assert.equal(looks(), 0);
		fs.writeFileSync(`${agent}/settings.json`, '{"pibbi":{"rollout":true}}');
		await until(() => looks() > 0, "a look");
		stop();
		await tick(200);
		const after = looks();
		await tick(200);
		assert.equal(looks(), after);

		fs.mkdirSync(`${dir}/checkout/${SCRIPTS}`, { recursive: true });
		fs.writeFileSync(`${dir}/checkout/${SCRIPTS}/rollout.sh`, `echo checkout >>"${dir}/looks"\n`);
		const other = session(`${dir}/checkout`);
		await tick(300);
		other();
		assert.equal(looks(), after);
	});

	test("an open wizard holds the update, logged once, until it is closed", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		const wizard = wizardState(o.T);
		fs.writeFileSync(wizard.file, wizard.text);
		assert.equal(await o.look(), 0);
		assert.equal(await o.look(), 0);
		assert.deepEqual(o.lines("pi.log"), []);
		assert.deepEqual(o.events(), []);
		assert.equal(o.lines("state/pibbi/rollout.log").filter((line) => line.includes("a wizard is open")).length, 1, o.read("state/pibbi/rollout.log"));

		fs.rmSync(wizard.file);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.lines("pi.log").length, 1);
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
	});

	test("a wizard opened during the update holds the restarts, and the next looks too", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		const wizard = wizardState(o.T);
		fs.writeFileSync(`${o.T}/wizard.state`, wizard.text);
		fs.writeFileSync(`${o.T}/during-update`, `cp ${o.T}/wizard.state ${wizard.file}\n`);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.lines("pi.log").length, 1);
		assert.equal(o.status()!.phase, "unfinished");
		assert.equal(await o.look(), 0);
		assert.deepEqual(o.events(), []);

		fs.rmSync(wizard.file);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.lines("pi.log").length, 1);
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
		assert.equal(o.status()!.phase, "done");
	});
});
