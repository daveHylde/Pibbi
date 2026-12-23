/**
 * When a heavy job does not run on the other machine (spec #684): `no`, `skip` and `full`, with nothing run.
 *   node --experimental-strip-types --test test/heavy-away-stays.test.ts
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Wire } from "../scripts/away-wire.ts";
import { fakeServe, git, machines, PIBBI, SCOPES, succeeded, write } from "./away-fake.ts";

type Machines = ReturnType<typeof machines>;

/** It says `no` and exits without having connected. */
async function never(m: Machines, reason: RegExp, command?: string, options?: Parameters<Machines["run"]>[1]) {
	const sent = await m.run(command, options);
	assert.equal(sent.messages.length, 1, sent.messages.join(" | ") + sent.stderr);
	assert.match(sent.messages[0]!, /^no /);
	assert.match(sent.messages[0]!, reason);
	assert.equal(sent.code, 0);
	assert.equal(m.read(join(m.base, "ssh.log")), "", "ssh was not run");
}

const record = (run_s: number, exit = 0) => JSON.stringify({ run_s, exit, repo: "daveHylde/Pibbi", cwd: "/x/Pibbi", cmd: ["npm", "run", "test"] });

test("without the setting, off the list, naming a path of this machine, or short, it never moves", async (t) => {
	await never(machines(t, { away: null }), /off/);
	const m = machines(t);
	await never(m, /not on the list/, "npm run lint");
	await never(m, /no runtime directory/, "npm run test", { env: { XDG_RUNTIME_DIR: join(m.base, "none") } });
	await never(m, /not on the list/, "npm run test", { repo: "acme/one" });
	await never(m, /path of this machine/, "node --test --test-name-pattern=/etc/x test/a.test.ts");
	await never(m, /path of this machine/, "node --test --test-name-pattern ~x test/a.test.ts");
	write(join(m.here, "state", "heavy", "runs.jsonl"), `${[record(3), record(19), record(90)].join("\n")}\n`);
	await never(m, /median 19 s/);
	writeFileSync(join(m.here, "state", "heavy", "runs.jsonl"), `${[record(3), record(25), record(90), record(1, 1), record(1, 1)].join("\n")}\n`);
	succeeded(await m.run());
});

test("outside a git repo, or with one git is told to leave out, it never moves", async (t) => {
	const outside = machines(t);
	rmSync(join(outside.checkout, ".git"), { recursive: true });
	await never(outside, /git repo/);

	await never(machines(t), /GIT_DIR/, "npm run test", { env: { GIT_DIR: ".git" } });

	for (const [flag, reason] of [["--skip-worktree", /skip-worktree/], ["--assume-unchanged", /assume-unchanged/]] as const) {
		const m = machines(t);
		git(m.checkout, "update-index", flag, "job.js");
		await never(m, reason);
	}
	const sparse = machines(t);
	git(sparse.checkout, "config", "core.sparseCheckout", "true");
	await never(sparse, /sparse/);

	const nested = machines(t);
	const inner = join(nested.checkout, "inner");
	write(join(inner, "a"), "a");
	git(inner, "init", "-q");
	git(inner, "add", "a");
	git(inner, "commit", "-qm", "a");
	await never(nested, /submodules or nested repos/);

	const empty = machines(t);
	write(join(empty.checkout, "inner", "a"), "a");
	git(join(empty.checkout, "inner"), "init", "-q");
	await never(empty, /git/);

	const unborn = machines(t);
	rmSync(join(unborn.checkout, ".git"), { recursive: true });
	git(unborn.checkout, "init", "-q");
	await never(unborn, /a git repo without a commit/);
});

test("a --base that is no ancestor of HEAD stays here", async (t) => {
	const m = machines(t, { repo: "WeAreWorkadvisor/Jobbi" });
	const aside = git(m.checkout, "commit-tree", "HEAD^{tree}", "-m", "aside");
	await never(m, /--base is no ancestor of HEAD/, `bun nx affected -t lint --base=${aside}`);
});

/** What a `serve` there answers to a job `send` would never write. */
async function answered(m: Machines, job: object) {
	write(join(m.base, "master"), ""); // the fake ssh's shared connection
	const child = spawn(join(m.base, "ssh"), ["there", `exec node --experimental-strip-types '${join(PIBBI, "scripts", "heavy-away.ts")}' serve`], { stdio: ["pipe", "pipe", "inherit"] });
	const wire = new Wire(child.stdout!, child.stdin!);
	wire.send({ t: "job", repo: "daveHylde/Pibbi", argv: ["npm", "run", "test"], sub: "", root: "/x", size: "S", env: {}, id: "1", ...job });
	await wire.message(); // hello
	const answer = await wire.message();
	wire.close();
	child.stdin!.end();
	await new Promise((resolve) => child.on("close", resolve));
	return [answer?.t, answer?.reason];
}

test("`serve` refuses a job whose repo, id, folder or size would name a path, or that its list does not name", async (t) => {
	const m = machines(t);
	for (const job of [{ repo: "daveHylde" }, { repo: "../Pibbi" }, { repo: "daveHylde/.." }, { repo: "a/b/c" }, { id: "../x" }, { id: "" }, { sub: "../out" }, { sub: "a/../.." }, { sub: "/etc" }, { size: "XS" }])
		assert.deepEqual(await answered(m, job), ["skip", "a job it cannot read"], JSON.stringify(job));
	assert.deepEqual(await answered(m, { argv: ["npm", "run", "lint"] }), ["skip", "not on the list there"]);
	assert.ok(!existsSync(join(m.there, "cache", "heavy-away", "daveHylde_Pibbi")), "nothing was made");
});

test("a result the list does not name is not written, whatever the other end sends", async (t) => {
	const m = machines(t);
	fakeServe(m, { run: `wire.send({ t: "started" }); wire.send({ t: "file", path: "ignored.txt" }); wire.write("r", Buffer.from("x")); wire.send({ t: "done", code: 0 });` });
	const sent = await m.run();
	succeeded(sent);
	assert.match(sent.stderr, /ignored\.txt not written: the list does not name it/);
	assert.ok(!existsSync(join(m.checkout, "ignored.txt")));
});

test("an .env file that would be sent stops the move; an example or an ignored one does not", async (t) => {
	for (const file of [".env", "apps/web/.env.local"]) {
		const m = machines(t);
		write(join(m.checkout, file), "TOKEN=1");
		await never(m, /\.env/);
	}
	const tracked = machines(t, { files: { ".env.production": "x" } });
	await never(tracked, /\.env/);

	// Committed and removed again, but not pushed: its content would travel with the history.
	const history = machines(t);
	write(join(history.checkout, ".env"), "TOKEN=1");
	git(history.checkout, "add", ".env");
	git(history.checkout, "commit", "-qm", "oops");
	git(history.checkout, "rm", "-q", ".env");
	git(history.checkout, "commit", "-qm", "gone");
	await never(history, /\.env/);

	const fine = machines(t, { files: { ".gitignore": ".env\n.env.local\n" } });
	for (const file of [".env.example", ".env.default", ".env.sample", ".env.template", ".env", ".env.local"]) write(join(fine.checkout, file), "x");
	succeeded(await fine.run());
});

/** It skips with the reason, said once, and nothing runs there. */
async function skips(m: Machines, reason: RegExp, command?: string) {
	const sent = m.send(command);
	await sent.until("skip");
	await new Promise((resolve) => setTimeout(resolve, 2500));
	assert.equal(sent.messages.length, 1, sent.messages.join(" | "));
	assert.match(sent.messages[0]!, /^skip there /);
	assert.match(sent.messages[0]!, reason);
	assert.equal(sent.child.exitCode, null, "it goes on trying");
	assert.doesNotMatch(m.log("heavy.log"), /npm run test/);
	sent.hangUp();
	await sent.ended;
}

test("a missing tool, another version or a failed install there is a skip, said once", async (t) => {
	const tool = machines(t);
	rmSync(join(tool.there, "bin", "heavy"));
	await skips(tool, /missing heavy/);

	const jobbi = machines(t, { repo: "WeAreWorkadvisor/Jobbi" });
	// Only bun is sure to be missing: dotnet is in /usr/bin on GitHub's runners.
	await skips(jobbi, /missing bun/, `bun nx affected -t lint --base=${git(jobbi.checkout, "rev-parse", "HEAD")}`);

	const old = machines(t);
	const scripts = join(old.there, "other", "scripts");
	write(join(scripts, "heavy-away.ts"), `const body = Buffer.from(JSON.stringify({ t: "hello", v: 999 })); const head = Buffer.alloc(5); head.write("c"); head.writeUInt32BE(body.length, 1); process.stdout.write(Buffer.concat([head, body])); process.stdin.resume();\n`);
	const pibbi = join(old.there, ".pi/agent/git/github.com/daveHylde/Pibbi");
	rmSync(pibbi);
	symlinkSync(join(old.there, "other"), pibbi);
	await skips(old, /another version/);

	const none = machines(t);
	rmSync(join(none.there, ".pi/agent/git/github.com/daveHylde/Pibbi"));
	await skips(none, /no answer/);

	const install = machines(t, { files: { "package-lock.json": "one" } });
	write(join(install.there, "bin", "npm"), "#!/bin/sh\necho 'no network' >&2\nexit 1\n", 0o755);
	await skips(install, /install failed.*no network/);
});

test("an unreachable machine is a skip, remembered for every job, and tried again later", async (t) => {
	const m = machines(t, { unit: 20 });
	write(join(m.base, "unreachable"), "");
	const first = m.send();
	await first.until("skip");
	assert.match(first.messages[0]!, /^skip there unreachable.*No route to host/);
	rmSync(join(m.base, "unreachable"));
	const second = m.send();
	await second.until("skip");
	assert.equal(m.read(join(m.base, "connections")), "", "the failed start is remembered");
	await first.until("done");
	assert.equal(first.messages.filter((x) => x.startsWith("skip")).length, 1);
	await second.until("done");
});

test("a heavy that cannot start the job there is a `skip` with its reason, not a wait for room", async (t) => {
	const m = machines(t);
	const sent = m.send("npm run test", { run: false });
	await sent.until("ready");
	write(join(m.there, "broken"), "");
	sent.answer("run 0");
	await sent.until("skip");
	assert.deepEqual(sent.messages, ["ready", "full", "skip there heavy could not start it there (1): heavy: No space left on device"]);
	sent.child.kill("SIGTERM");
	await sent.ended;
});

test("without room there it waits and runs once there is; a room gone at the start is `full`", async (t) => {
	const m = machines(t);
	write(join(m.there, "machine.json"), JSON.stringify({ spec: 9, agent: 9, heavy: 0, unfinishedSpecs: 9 }));
	const sent = m.send();
	await new Promise((resolve) => setTimeout(resolve, 3000));
	assert.equal(sent.messages.length, 0, sent.messages.join());
	write(join(m.there, "full"), "");
	write(join(m.there, "machine.json"), JSON.stringify({ spec: 9, agent: 9, heavy: 2, unfinishedSpecs: 9 }));
	await sent.until("full");
	assert.deepEqual(sent.messages, ["ready", "full"]);
	assert.equal(sent.stderr, "", "nothing of it is shown");
	write(join(m.checkout, "job.js"), "console.log('later code')");
	rmSync(join(m.there, "full"));
	await sent.until("done");
	assert.equal(await sent.ended, 0);
	assert.deepEqual(sent.messages.filter((x) => !x.startsWith("started")), ["ready", "full", "ready", "done 0"]);
	assert.match(sent.stdout, /later code/);
});

test("no room there for the install: it waits, and runs once there is", async (t) => {
	const m = machines(t, { files: { "package-lock.json": "one" } });
	write(join(m.there, "bin", "npm"), '#!/bin/sh\n[ "$1" != run ] || exec node job.js\n', 0o755);
	write(join(m.there, "full"), "");
	const sent = m.send();
	await sent.until(() => m.log("heavy.log").includes("cmd=npm"));
	// Without a size it would count as L, and never fit where only the job's own size does.
	assert.match(m.log("heavy.log"), /size=S.*cmd=npm/);
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal(sent.messages.length, 0, sent.messages.join(" | "));
	rmSync(join(m.there, "full"));
	assert.equal(await sent.ended, 0);
	assert.deepEqual(sent.messages.filter((x) => !x.startsWith("started")), ["ready", "done 0"]);
});

test("a connection lost between `ready` and `run`: that `run` does not start the next try", { timeout: 60_000 }, async (t) => {
	const m = machines(t);
	const sent = m.send("npm run test", { run: false });
	await sent.until("ready");
	process.kill(Number(m.read(join(m.base, "serve.pids")).trim().split("\n").at(-1)), "SIGKILL");
	await new Promise((resolve) => setTimeout(resolve, 1000));
	sent.answer("run 1");
	await sent.until(() => sent.messages.length === 4);
	assert.deepEqual([...sent.messages], ["ready", "full", "skip there connection lost", "ready"]);
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal(sent.messages.length, 4, "it waits for its own answer");
	assert.equal(m.log("heavy.log"), "");
	sent.answer("run 2");
	assert.equal(await sent.ended, 0);
	assert.equal(sent.messages.at(-1), "done 0");
	assert.equal(m.log("heavy.log").match(/npm run test/g)?.length, 1);
});

test("a worktree where the install left something that cannot be ended starts no job", { skip: !SCOPES }, async (t) => {
	const m = machines(t, { unit: 20, files: { "package-lock.json": "one" } });
	write(join(m.there, "bin", "npm"), "#!/bin/sh\n", 0o755);
	write(join(m.there, "scope"), "");
	write(join(m.there, "bin", "systemctl"), "#!/bin/sh\n[ \"$2\" != show ] || echo active\n", 0o755);
	const sent = m.send();
	await sent.until("skip");
	assert.deepEqual(sent.messages.slice(0, 3), ["ready", "full", "skip there the worktree there is still in use"]);
	assert.doesNotMatch(m.log("heavy.log"), /npm run test/);
	sent.hangUp();
	await sent.ended;
});

test("code the other machine does not take is a skip", async (t) => {
	const m = machines(t);
	succeeded(await m.run());
	git(join(m.cache, "repo.git"), "config", "transfer.hideRefs", "refs/heavy");
	const sent = m.send();
	await sent.until("skip");
	assert.match(sent.messages[0]!, /^skip there the code could not be copied: /);
	sent.hangUp();
	await sent.ended;
});

test("an .env file that appears while the job waits for room there keeps it here", async (t) => {
	const m = machines(t);
	const room = (heavy: number) => write(join(m.there, "machine.json"), JSON.stringify({ spec: 9, agent: 9, heavy, unfinishedSpecs: 9 }));
	room(0);
	const sent = m.send();
	await sent.until(() => existsSync(join(m.cache, "repo.git")));
	write(join(m.checkout, ".env"), "TOKEN=1");
	room(2);
	assert.equal(await sent.ended, 0);
	assert.equal(sent.messages.length, 1, sent.messages.join(" | "));
	assert.match(sent.messages[0]!, /^no .*\.env/);
	assert.equal(git(join(m.cache, "repo.git"), "count-objects"), "0 objects, 0 kilobytes", "nothing of it was sent");
});

test("without a known branch of origin the whole history is looked at", async (t) => {
	const m = machines(t);
	git(m.checkout, "symbolic-ref", "-d", "refs/remotes/origin/HEAD");
	git(m.checkout, "update-ref", "-d", "refs/remotes/origin/main");
	succeeded(await m.run());
	write(join(m.checkout, ".env"), "TOKEN=1");
	git(m.checkout, "add", ".env");
	git(m.checkout, "commit", "-qm", "oops");
	git(m.checkout, "rm", "-q", ".env");
	git(m.checkout, "commit", "-qm", "gone");
	const sent = await m.run();
	assert.match(sent.messages.join(" | "), /^no [^|]*\.env[^|]*$/);
});

test("other arguments are refused", () => {
	for (const args of [[], ["send", "--size", "S", "--repo", "a/b"], ["send", "--size", "XS", "--repo", "a/b", "--", "x"], ["serve", "x"]])
		assert.equal(spawnSync(process.execPath, ["--experimental-strip-types", join(PIBBI, "scripts", "heavy-away.ts"), ...args]).status, 2, args.join(" "));
});

test("a heavy that starts the job here instead hangs up, and nothing runs there", async (t) => {
	const m = machines(t);
	const sent = m.send("npm run test", { run: false });
	await sent.until("ready");
	sent.hangUp();
	await sent.ended;
	assert.ok(!existsSync(join(m.there, "heavy.log")));
});
