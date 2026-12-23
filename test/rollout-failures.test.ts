/** The rolling update when a session does not come back, is closed or is quit: what stops, what is retried and who is told. The fake install: rollout-fleet.ts. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import rollout from "../extensions/rollout.ts";
import { fleet, own, REPO, SCRIPTS, tick, until } from "./rollout-fleet.ts";

// Each test has its own install. More at a time gains nothing in CI: they are limited by the CPU.
describe("rollout failures", { concurrency: 2 }, () => {
	test("the first failure stops the rollout, calls off drains, mails once, and the next green main starts with the session that failed", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner" }, { name: "spec3-owner", busy: true }, { name: "spec4-owner", busy: true }]);
		const bad = o.commit("success");
		o.touch(`start-fails-${o.paneOf("spec2-owner")}`);
		assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
		assert.equal(o.status()!.phase, "failed");
		assert.deepEqual(o.status()!.failed, { version: bad, names: ["spec2-owner"] });
		assert.deepEqual(o.statuses(), { "spec1-owner": "restarted", "spec2-owner": "failed", "spec3-owner": "refused", "spec4-owner": "refused" });
		// No tingfinn runs here to tell the user.
		assert.match(o.read("notify.log"), /Pibbi rollout stopped.*spec2-owner is not back/s);
		assert.match(o.status()!.notice!, /spec2-owner is not back/);
		assert.match(o.status()!.sessions["spec3-owner"].error!, /called off/);
		assert.deepEqual(o.drains().filter((name) => name === "spec3-owner"), []);
		const mail = o.mailed("herr-nilsson-x");
		assert.equal(mail.length, 1);
		assert.match(mail[0], new RegExp(`rollout of ${bad.slice(0, 7)} stopped.*spec2-owner: spec2-owner is not back\\. Missing: a ready agent.*resume by hand: cd `, "s"));
		assert.ok(!o.events().some((e) => e.includes("herr-nilsson")), o.events().join());

		// The same commit is not tried again.
		o.remove("gh.log");
		o.free("spec3-owner");
		assert.equal(await o.look(), 0);
		assert.deepEqual(o.lines("gh.log"), []);
		assert.equal(o.events().filter((e) => e === "quit spec3-owner").length, 0);

		// Somebody brings the failed one back (on the broken version); the fix is merged.
		o.remove(`start-fails-${o.paneOf("spec2-owner")}`);
		o.free("spec4-owner");
		await o.open("spec2-owner");
		await until(() => o.state("spec2-owner") !== undefined, "spec2's state");
		o.remove("events.log");
		const fix = o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.events()[0], "quit spec2-owner");
		assert.equal(o.events()[1], "started spec2-owner");
		for (const name of ["spec1-owner", "spec2-owner", "spec3-owner", "spec4-owner"]) assert.equal(o.state(name)!.loaded, fix, name);
		assert.equal(o.status()!.failed!.names.length, 0);
	});

	test("the next green main starts the session again that the last rollout did not get back", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
		o.commit("success");
		o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
		assert.equal(await o.look(), 1);
		o.remove(`start-fails-${o.paneOf("spec1-owner")}`);
		o.remove("events.log");
		// The user types in its pane, and the other one is not done.
		o.touch(`focused-${o.paneOf("spec1-owner")}`);
		o.commit("success");
		await o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0", PIBBI_ROLLOUT_DRAIN_WAIT: "1" });
		assert.deepEqual(o.events(), []);
		assert.match(o.status()!.sessions["spec1-owner"].error!, /is focused/);
		o.remove(`focused-${o.paneOf("spec1-owner")}`);
		o.free("spec2-owner");
		const fix = o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["started spec1-owner", "quit spec2-owner", "started spec2-owner"]);
		for (const name of ["spec1-owner", "spec2-owner"]) assert.equal(o.state(name)!.loaded, fix, name);
		assert.deepEqual(fs.readdirSync(`${o.T}/state/pibbi/failed`), []);
	});

	test("a lost session whose old pi still quits or whose pane is focused is started by a later look at the same commit", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		o.remove("events.log");
		// Its pi hangs in the quit: nothing published any more, but the process is there.
		const { pid, sessionFile } = JSON.parse(JSON.stringify(o.state("spec1-owner"))) as { pid: number; sessionFile: string };
		const lost = `${o.T}/state/pibbi/failed/spec1-owner.json`;
		const { cwd } = o.world("spec1-owner") as unknown as { cwd: string };
		process.kill(pid, "SIGSTOP");
		fs.rmSync(`${o.T}/state/pibbi/sessions/${pid}.json`);
		fs.mkdirSync(path.dirname(lost), { recursive: true });
		fs.writeFileSync(lost, JSON.stringify({ name: "spec1-owner", pane_id: o.paneOf("spec1-owner"), cwd, session: sessionFile, pid, carryOn: false, retries: 0, flags: [] }));
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.match(o.read("state/pibbi/rollout.log"), /still quitting: spec1-owner/);
		assert.deepEqual([o.events(), fs.existsSync(lost)], [[], true]);

		process.kill(pid, "SIGKILL");
		o.touch(`focused-${o.paneOf("spec1-owner")}`);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.match(o.status()!.sessions["spec1-owner"].error!, /is focused/);
		assert.deepEqual([o.events(), fs.existsSync(lost)], [[], true]);

		o.remove(`focused-${o.paneOf("spec1-owner")}`);
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual([o.events(), fs.existsSync(lost)], [["started spec1-owner"], false]);
	});

	test("a session that came back by hand and was closed again is not reopened", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }]);
		o.commit("success");
		o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
		assert.equal(await o.look(), 1);
		o.remove(`start-fails-${o.paneOf("spec1-owner")}`);
		await o.open("spec1-owner");
		await until(() => o.state("spec1-owner") !== undefined, "its state");
		process.kill(o.world("spec1-owner").pid, "SIGKILL");
		o.remove("events.log");
		o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), []);
	});

	test("a restart command killed before the quit is no failure, and the drains end with a killed rollout", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner", busy: true }]);
		const next = o.commit("success");
		const drainer = () => execFileSync("bash", ["-c", `pgrep -f "^bash ${o.install}/.*restart.sh --drain" || true`], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
		const done = o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0" });
		await until(() => o.drains().length === 1, "the drain");
		process.kill(drainer()[0], "SIGKILL");
		assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.statuses()["spec1-owner"], "refused");

		fs.rmSync(`${o.T}/state/pibbi/drain/spec1-owner.json`); // expired
		const second = o.look({ PIBBI_ROLLOUT_IDLE_WAIT: "0" });
		await until(() => o.drains().length === 1, "the second drain");
		process.kill(o.looks.at(-1)!, "SIGKILL");
		await second;
		// The lock is free at once, also while that drain is still ending.
		execFileSync("flock", ["-n", `${o.T}/state/pibbi/rollout.lock`, "true"]);
		await until(() => o.drains().length === 0 && drainer().length === 0, "the drain to end");
		o.free("spec1-owner");
		await until(() => o.state("spec1-owner")?.safe === true, "the end of the turn");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.state("spec1-owner")!.loaded, next);
	});

	test("a session that fails twice more, or whose name is taken, stops no later rollout; one started with a key is left alone", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "keyed", key: true }]);
		o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
		for (let i = 0; i < 3; i++) {
			assert.equal(fs.existsSync(`${o.T}/state/pibbi/failed/spec1-owner.json`), i > 0);
			o.commit("success");
			assert.equal(await o.look(), 1, o.read("state/pibbi/rollout.log"));
		}
		assert.equal(fs.existsSync(`${o.T}/state/pibbi/failed/spec1-owner.json`), false);
		// Kept again, but another session took the name.
		fs.writeFileSync(`${o.T}/state/pibbi/failed/spec2-owner.json`, JSON.stringify({ name: "spec2-owner", pane_id: o.paneOf("spec1-owner"), session: "/gone.jsonl" }));
		o.free("spec2-owner");
		const last = o.commit("success");
		assert.equal(await o.look(), 0, o.read("state/pibbi/rollout.log"));
		assert.match(o.read("state/pibbi/rollout.log"), /nothing to retry: spec2-owner/);
		assert.equal(o.state("spec2-owner")!.loaded, last);
		assert.equal(o.state("keyed")!.loaded, o.first);
	});

	test("a session the user quits while it drains is no failure, and the others go on", async (t) => {
		const o = await fleet(t, [{ name: "herr-nilsson-x" }, { name: "spec1-owner" }, { name: "spec2-owner", busy: true }, { name: "spec3-owner", busy: true }]);
		const next = o.commit("success");
		const done = o.look();
		await until(() => o.drains().join() === "spec2-owner,spec3-owner", "both to drain");
		process.kill(o.world("spec2-owner").pid, "SIGKILL");
		await until(() => o.statuses()["spec2-owner"] === "refused", "spec2's refusal");
		assert.deepEqual(o.drains(), ["spec3-owner"]);
		o.free("spec3-owner");
		assert.equal(await done, 0, o.read("state/pibbi/rollout.log"));
		assert.equal(o.state("spec3-owner")!.loaded, next);
		assert.equal(o.status()!.failed, null);
		assert.deepEqual(o.mailed("herr-nilsson-x"), []);
	});

	test("a first session that does not come back means no other is touched", async (t) => {
		const o = await fleet(t, [{ name: "spec1-owner" }, { name: "spec2-owner", busy: true }]);
		o.commit("success");
		o.touch(`start-fails-${o.paneOf("spec1-owner")}`);
		assert.equal(await o.look(), 1);
		assert.deepEqual(o.events(), ["quit spec1-owner"]);
		assert.deepEqual(o.drains(), []);
		assert.deepEqual(o.statuses(), { "spec1-owner": "failed" });
	});

	test("a first own session that does not come back stops the rollout, and the failure reaches herr-nilsson on another machine", async (t) => {
		const o = await fleet(t, [{ name: "davids", own: true }, { name: "other", own: true }], "new");
		o.touch("machines");
		const theirs = `${o.T}/desktop`;
		const install = `${theirs}/.pi/agent/git/github.com/daveHylde/Pibbi`;
		fs.mkdirSync(install, { recursive: true });
		fs.symlinkSync(`${REPO}/skills`, `${install}/skills`);
		execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", "herr-nilsson-y"], { env: { ...o.env, XDG_STATE_HOME: `${theirs}/state`, HERDR_PANE_ID: "w9:p1" } });
		execFileSync("bash", [`${REPO}/${SCRIPTS}/mail.sh`, "claim", "herr-nilsson-y"], { env: { ...o.env, HERDR_PANE_ID: "w0:p1" } });
		const bad = o.commit("success");
		o.touch(`start-fails-${o.paneOf("davids")}`);
		assert.equal(await o.look(own), 1, o.read("state/pibbi/rollout.log"));
		assert.deepEqual(o.events(), ["quit davids"]);
		assert.deepEqual(o.status()!.failed, { version: bad, names: ["davids"] });
		const box = `${theirs}/state/herr-nilsson/mail/herr-nilsson-y/new`;
		// One mail there all the same: the mailbox left here by the same name is mailed here only.
		const mail = fs.readdirSync(box).map((f) => fs.readFileSync(`${box}/${f}`, "utf8"));
		assert.equal(mail.length, 1);
		assert.match(mail[0], new RegExp(`rollout of ${bad.slice(0, 7)} stopped.*davids: davids is not back`, "s"));
		assert.match(o.read("ssh.log"), /desktop\.internal/);
		assert.equal(o.read("notify.log"), "");
		assert.equal(o.status()!.notice, null);
		// Not tried again.
		await o.look(own);
		assert.deepEqual(o.events(), ["quit davids"]);
	});

	test("a failure that reaches no herr-nilsson is a desktop notification and one notice in every live session", async (t) => {
		const o = await fleet(t, [{ name: "davids", own: true }]);
		o.touch("machines");
		o.touch("ssh-fails");
		o.commit("success");
		o.touch(`start-fails-${o.paneOf("davids")}`);
		assert.equal(await o.look(own), 1, o.read("state/pibbi/rollout.log"));
		assert.match(o.read("notify.log"), /Pibbi rollout stopped.*davids is not back/s);
		assert.match(o.status()!.notice!, /davids is not back/);

		const notices: string[] = [];
		const stops = [1, 2].map(() => {
			const handlers: Record<string, (e: unknown, ctx: unknown) => void> = {};
			// The install has no rollout.sh here: only the notice is looked at.
			const root = `${o.T}/agent/git/none`;
			fs.writeFileSync(`${o.T}/agent/settings.json`, '{"pibbi":{"rollout":true}}');
			rollout({ on: (name: string, h: (e: unknown, ctx: unknown) => void) => (handlers[name] = h) } as never, { env: o.env, root, intervalMs: 30 });
			handlers.session_start({}, { hasUI: true, ui: { notify: (note: string) => notices.push(note) } });
			return () => handlers.session_shutdown({}, {});
		});
		await tick(300);
		for (const stop of stops) stop();
		assert.equal(notices.length, 2);
		assert.equal(notices[0], o.status()!.notice);
	});
});
