/** The rolling update's other sessions: David's own, herr-nilsson and tingfinn, restarted around the agent sessions. The fake install: rollout-fleet.ts. */

import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { fleet, own, until } from "./rollout-fleet.ts";

// Each test has its own install. More at a time gains nothing in CI: they are limited by the CPU.
describe("rollout watchers", { concurrency: 2 }, () => {
	test("one of David's own is restarted while an agent session still drains", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "davids", own: true, busy: true }]);
		const next = o.commit("success");
		const done = o.look(own);
		await until(() => o.drains().includes("spec2-owner"), "spec2 to drain");
		o.free("davids");
		await until(() => o.events().includes("started davids"), "davids' restart");
		assert.ok(!o.events().includes("quit spec2-owner"));
		o.free("spec2-owner");
		assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.state("davids")!.loaded, next);
	});

	test("herr-nilsson waits for the first session to be confirmed back", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner", busy: true }], "new");
		const next = o.commit("success");
		assert.equal(await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "unfinished");
		assert.deepEqual(o.events(), []);
		o.free("spec1-owner");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["spec1-owner", "herr-nilsson-x", "tingfinn"].flatMap((n) => [`quit ${n}`, `started ${n}`]));
		assert.equal(o.state("herr-nilsson-x")!.loaded, next);
	});

	test("a tingfinn with unsent text stays and alone is tried again at the next look", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "draft");
		o.commit("success");
		const pid = o.boardPid();
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "unfinished");
		assert.match(o.status()!.sessions.tingfinn.error!, /unsent text/);
		assert.equal(o.boardPid(), pid);
		assert.deepEqual(o.mailed("herr-nilsson-x"), []);
		o.remove("events.log");
		fs.writeFileSync(`${o.T}/board`, "new");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit tingfinn", "started tingfinn"]);
		assert.equal(o.status()!.phase, "done");
		assert.equal(o.status()!.sessions.tingfinn.status, "restarted");
	});

	test("a tingfinn too old to be asked is reported, not a failure, and not tried again", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "old");
		o.commit("success");
		const pid = o.boardPid();
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "done");
		assert.equal(o.status()!.sessions.tingfinn.status, "too-old");
		assert.match(o.status()!.sessions.tingfinn.error!, /too old to be asked to quit: restart it by hand/);
		assert.match(o.read("state/pibbi/rollout.log"), /tingfinn: too-old: .*restart it by hand/);
		assert.equal(o.status()!.failed, null);
		assert.deepEqual(o.mailed("herr-nilsson-x"), []);
		assert.equal(o.boardPid(), pid);
		o.remove("gh.log");
		assert.equal(await o.look(), 0);
		assert.deepEqual(o.lines("gh.log"), []);
	});

	test("a tingfinn that does not build stays, stops the rollout and is mailed once", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }], "new");
		const bad = o.commit("success");
		o.touch("broken");
		const pid = o.boardPid();
		assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "failed");
		assert.deepEqual(o.status()!.failed, { version: bad, names: ["tingfinn"] });
		assert.equal(o.boardPid(), pid);
		assert.equal(o.mailed("herr-nilsson-x").length, 1);
		assert.match(o.mailed("herr-nilsson-x")[0], /tingfinn: the build of tingfinn failed; the running one stays/);
		o.remove("broken");
		o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.status()!.failed!.names, []);
		assert.notEqual(o.boardPid(), pid);
	});

	test("own sessions follow the first agent session: idle long enough, safe, unfocused and in herdr, never drained or prompted", async (t) => {
		const o = await fleet(t, [
			{ name: "davids", own: true },
			{ name: "writing", own: true },
			{ name: "asked", own: true },
			{ name: "working", own: true, busy: true },
			{ name: "elsewhere", own: true, outside: true },
			{ name: "spec1-owner" },
		]);
		o.touch(`focused-${o.paneOf("writing")}`);
		o.touch(`question-${o.paneOf("asked")}`);
		await until(() => o.state("asked")?.safe === false, "the question");
		const next = o.commit("success");
		// Idle for seconds, not for the ten minutes it takes.
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit spec1-owner", "started spec1-owner"]);
		o.remove("events.log");

		// No new update: what has become ready is taken at the next look, the rest is left without waiting.
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit davids", "started davids"]);
		assert.equal(o.state("davids")!.loaded, next);
		assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", davids: "restarted" });
		assert.equal(o.status()!.phase, "done");
		assert.equal(o.lines("pi.log").length, 1);
		assert.deepEqual(o.drains(), []);
		assert.equal(o.read("prompts.log"), "");

		o.remove(`focused-${o.paneOf("writing")}`);
		o.remove(`question-${o.paneOf("asked")}`);
		o.free("working");
		await until(() => o.state("asked")?.safe === true && o.state("working")?.safe === true, "both at rest");
		o.remove("events.log");
		await o.look(own);
		for (const name of ["writing", "asked", "working"]) assert.equal(o.state(name)!.loaded, next, name);
		assert.ok(!o.events().some((e) => e.endsWith("elsewhere")), o.events().join());
		assert.equal(o.state("elsewhere")!.loaded, o.first);

		// With nothing left to restart, a look asks GitHub nothing.
		o.remove("gh.log");
		await o.look(own);
		assert.deepEqual(o.lines("gh.log"), []);
	});

	test("an own session that is not ready holds back neither herr-nilsson nor tingfinn, and alone is taken by a later look", async (t) => {
		const o = await fleet(t, [{ name: "davids", own: true }, { name: "herr-nilsson-x" }], "new");
		// Focus arrives just before the quit, so the one own session is refused.
		o.touch(`focus-late-${o.paneOf("davids")}`);
		const next = o.commit("success");
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit herr-nilsson-x", "started herr-nilsson-x", "quit tingfinn", "started tingfinn"]);
		assert.equal(o.statuses().davids, "refused");
		assert.equal(o.state("davids")!.loaded, o.first);

		o.remove(`focus-late-${o.paneOf("davids")}`);
		o.remove("events.log");
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit davids", "started davids"]);
		assert.equal(o.state("davids")!.loaded, next);
		assert.equal(o.status()!.phase, "done");
	});

	test("own sessions wait until an agent session is confirmed back", async (t) => {
		const o = await fleet(t, [{ name: "davids", own: true }, { name: "spec1-owner" }]);
		o.touch(`question-${o.paneOf("spec1-owner")}`);
		await until(() => o.state("spec1-owner")?.safe === false, "the question");
		o.commit("success");
		assert.equal(await o.look({ ...own, PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" }), 0);
		assert.deepEqual(o.events(), []);
		assert.equal(o.status()!.phase, "unfinished");
	});

	test("with only own sessions one goes first, and focus that comes just before the quit keeps the session", async (t) => {
		const o = await fleet(t, [{ name: "davids", own: true }]);
		const next = o.commit("success");
		o.touch(`focus-late-${o.paneOf("davids")}`);
		assert.equal(await o.look(own), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), []);
		assert.equal(o.statuses().davids, "refused");
		assert.match(o.status()!.sessions.davids.error!, /is focused/);
		o.remove(`focus-late-${o.paneOf("davids")}`);
		await o.look(own);
		assert.deepEqual(o.events(), ["quit davids", "started davids"]);
		assert.equal(o.state("davids")!.loaded, next);
		assert.equal(o.lines("pi.log").length, 1);
	});
});
