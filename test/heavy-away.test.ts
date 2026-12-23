/**
 * A heavy job runs on the other machine (spec #684): its code, output, exit code, checkout there and records.
 *   node --experimental-strip-types --test test/heavy-away.test.ts
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { git, machines, succeeded, write } from "./away-fake.ts";

const LIST = `const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else files.push(path.relative(".", file) + ((fs.statSync(file).mode & 0o111) ? "*" : "") + "=" + (file.endsWith("job.js") ? "" : fs.readFileSync(file, "utf8").trim()));
  }
})(".");
fs.writeFileSync(base + "/files", files.sort().join("\\n"));
fs.writeFileSync(base + "/status", cp.execSync("git status --porcelain").toString());
fs.writeFileSync(base + "/head", cp.execSync("git rev-parse HEAD refs/remotes/origin/main && git remote get-url origin").toString());`;

/** Everything of the caller's repo a move must leave alone. */
function state(checkout: string) {
	const objects: string[] = [];
	const walk = (dir: string) => readdirSync(dir, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(dir, e.name)) : objects.push(join(dir, e.name))));
	walk(join(checkout, ".git", "objects"));
	return {
		index: createHash("sha256").update(readFileSync(join(checkout, ".git", "index"))).digest("hex"),
		refs: git(checkout, "for-each-ref"),
		head: git(checkout, "rev-parse", "HEAD"),
		status: git(checkout, "--no-optional-locks", "status", "--porcelain"),
		objects: objects.sort(),
	};
}

test("the job sees the code it was started on and the caller's repo stays as it was", async (t) => {
	const m = machines(t, { files: { "kept.txt": "kept", "gone.txt": "gone", "changed.txt": "old" } });
	m.job(LIST);
	write(join(m.checkout, "changed.txt"), "new");
	write(join(m.checkout, "staged.txt"), "staged");
	git(m.checkout, "add", "staged.txt");
	write(join(m.checkout, "sub dir", "untracked.txt"), "untracked");
	write(join(m.checkout, "tool.sh"), "#!/bin/sh");
	chmodSync(join(m.checkout, "tool.sh"), 0o755);
	rmSync(join(m.checkout, "gone.txt"));
	write(join(m.checkout, "ignored.txt"), "secret");
	const before = state(m.checkout);

	succeeded(await m.run());

	assert.deepEqual(state(m.checkout), before);
	const files = m.read(join(m.base, "files")).split("\n");
	for (const file of ["changed.txt=new", "kept.txt=kept", "staged.txt=staged", "sub dir/untracked.txt=untracked", "tool.sh*=#!/bin/sh"]) assert.ok(files.includes(file), `${file} in ${files}`);
	assert.ok(!files.some((f) => f.startsWith("gone.txt") || f.startsWith("ignored.txt")), files.join());
	// The caller's HEAD, with the changes uncommitted.
	assert.equal(m.read(join(m.base, "head")), `${before.head}\n${before.head}\nhttps://github.com/daveHylde/Pibbi.git\n`);
	assert.match(m.read(join(m.base, "status")), /^ M changed\.txt$/m);
	assert.match(m.read(join(m.base, "status")), /^ D gone\.txt$/m);
});

test("output arrives while the job runs, stdout and stderr stay apart, paths are the caller's, and the exit code is the job's", async (t) => {
	const m = machines(t);
	m.job(`process.stdout.write("first\\n");
process.stderr.write("oops at " + process.cwd() + "/job.js\\n");
const at = setInterval(() => {
  if (!fs.existsSync(base + "/go")) return;
  clearInterval(at);
  const cwd = process.cwd();
  process.stdout.write("split " + cwd.slice(0, 9));
  setTimeout(() => { process.stdout.write(cwd.slice(9) + "/a.ts end/"); process.exit(7); }, 200);
}, 20);`);
	mkdirSync(join(m.checkout, "sub"));
	write(join(m.checkout, "sub", "keep"), "x");
	const sent = m.send("npm run test", { cwd: join(m.checkout, "sub") });
	await sent.until(() => sent.stdout.includes("first\n") && sent.stderr.includes("oops"));
	assert.equal(sent.child.exitCode, null);
	write(join(m.base, "go"), "");
	assert.equal(await sent.ended, 7);
	assert.ok(sent.messages.includes("done 7"), sent.messages.join());
	assert.match(sent.messages.join("\n"), /^ready\nstarted there \d+(\.\d+)?\ndone 7$/);
	assert.ok(sent.stderr.includes(`oops at ${m.checkout}/job.js\n`), sent.stderr);
	assert.ok(sent.stdout.includes(`split ${m.checkout}/a.ts end/`), sent.stdout);
	assert.ok(!sent.stdout.includes("oops") && !sent.stderr.includes("first"));
	assert.equal(m.log("heavy.log"), "size=S cmd=npm run test\n");
});

test("only the listed variables reach the job, and ssh gets none it could send", async (t) => {
	const m = machines(t);
	m.job(`fs.writeFileSync(base + "/env", JSON.stringify(process.env));`);
	succeeded(await m.run("npm run test", { env: { CI: "1", NO_COLOR: "1", TEST_CONCURRENCY: "3", NX_BASE: "abc", SECRET_TOKEN: "x", LANG: "nb_NO.UTF-8", GH_TOKEN: "y" } }));
	const env = JSON.parse(m.read(join(m.base, "env")));
	assert.deepEqual([env.CI, env.NO_COLOR, env.TEST_CONCURRENCY, env.NX_BASE], ["1", "1", "3", "abc"]);
	assert.deepEqual([env.SECRET_TOKEN, env.GH_TOKEN, env.LANG === "nb_NO.UTF-8", env.HEAVY_AWAY_SSH], [undefined, undefined, false, undefined]);
	assert.doesNotMatch(m.read(join(m.base, "ssh.env")), /SECRET_TOKEN|GH_TOKEN|^LANG=/m);
	assert.match(m.read(join(m.base, "ssh.log")), /BatchMode=yes .*StrictHostKeyChecking=yes/);
});

test("the run is recorded here with the other machine's name and the copying time", async (t) => {
	const m = machines(t);
	const sent = m.send("npm run test", { run: false });
	await sent.until("ready");
	sent.answer("run 42");
	assert.equal(await sent.ended, 0);
	const record = JSON.parse(m.read(join(m.here, "state", "heavy", "runs.jsonl")));
	assert.deepEqual([record.machine, record.cwd, record.repo, record.exit, record.run_s, record.size], ["there", m.checkout, "daveHylde/Pibbi", 0, 61, "S"]);
	assert.ok(record.waited_s >= 42, String(record.waited_s));
	assert.ok(record.copy_s > 0);
});

test("a second job reuses the worktree and installs again only when the lockfile changes; parallel jobs get their own", async (t) => {
	const m = machines(t, { files: { "package-lock.json": "one" } });
	write(join(m.there, "bin", "npm"), `#!/bin/bash\n[[ $1 != ci ]] || { echo ci >> "$HOME/npm.log"; mkdir -p node_modules; echo "$PWD" > node_modules/where; exit 0; }\nexec ${join(process.execPath, "..", "npm")} "$@"\n`, 0o755);
	m.job(`fs.appendFileSync(base + "/where", process.cwd() + " " + fs.existsSync("node_modules/where") + " " + fs.existsSync("extra.txt") + "\\n");`);
	write(join(m.checkout, "extra.txt"), "untracked once");
	succeeded(await m.run());
	rmSync(join(m.checkout, "extra.txt"));
	succeeded(await m.run());
	assert.equal(m.read(join(m.base, "where")), `${m.cache}/1 true true\n${m.cache}/1 true false\n`);
	assert.equal(m.log("npm.log"), "ci\n");
	assert.match(m.log("heavy.log"), /^size=S cmd=npm ci$/m);
	write(join(m.checkout, "package-lock.json"), "two");
	succeeded(await m.run());
	assert.equal(m.log("npm.log"), "ci\nci\n");

	rmSync(join(m.base, "where"));
	m.job(`fs.appendFileSync(base + "/where", process.cwd() + "\\n");
const at = setInterval(() => fs.readFileSync(base + "/where", "utf8").split("\\n").length > 2 && clearInterval(at), 20);`);
	const [a, b] = await Promise.all([m.run(), m.run()]);
	succeeded(a);
	succeeded(b);
	assert.deepEqual(m.read(join(m.base, "where")).trim().split("\n").sort(), [`${m.cache}/1`, `${m.cache}/2`]);
	assert.equal(m.read(join(m.base, "connections")), "there\n", "one shared connection for all jobs");
	assert.equal(git(join(m.cache, "repo.git"), "for-each-ref", "refs/heavy"), "", "the refs of ended jobs are gone");
});

test("old worktrees and repos are removed, one in use stays", async (t) => {
	const m = machines(t);
	m.job(`const at = setInterval(() => fs.existsSync(base + "/go") && clearInterval(at), 20);`);
	const first = m.send();
	await first.until("started");
	const second = m.send();
	await second.until("started");
	write(join(m.base, "go"), "");
	await Promise.all([first.ended, second.ended]);

	const old = new Date(Date.now() - 8 * 86_400_000);
	const ancient = new Date(Date.now() - 31 * 86_400_000);
	for (const n of [1, 2]) utimesSync(join(m.cache, `${n}.lock`), old, old);
	const unused = join(m.there, "cache", "heavy-away", "acme_unused");
	write(join(unused, "used"), "");
	utimesSync(join(unused, "used"), ancient, ancient);
	const holder = spawn("flock", [join(m.cache, "2.lock"), "bash", "-c", "echo; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
	t.after(() => void process.kill(-holder.pid!, "SIGKILL"));
	await new Promise((resolve) => holder.stdout!.once("data", resolve));

	m.job("");
	succeeded(await m.run());
	assert.ok(existsSync(join(m.cache, "2", "job.js")), "a held worktree stays");
	assert.ok(existsSync(join(m.cache, "1", "job.js")), "made anew for this job");
	assert.ok(Date.now() - statSync(join(m.cache, "1.lock")).mtimeMs < 60_000);
	assert.ok(!existsSync(unused));
});

test("an unused worktree is removed", async (t) => {
	const m = machines(t);
	m.job(`const at = setInterval(() => fs.existsSync(base + "/go") && clearInterval(at), 20);`);
	const jobs = [m.send(), m.send()];
	await Promise.all(jobs.map((j) => j.until("started")));
	write(join(m.base, "go"), "");
	await Promise.all(jobs.map((j) => j.ended));
	const old = new Date(Date.now() - 8 * 86_400_000);
	utimesSync(join(m.cache, "2.lock"), old, old);
	succeeded(await m.run());
	assert.ok(!existsSync(join(m.cache, "2")));
	assert.equal(git(join(m.cache, "repo.git"), "worktree", "list").split("\n").length, 2);
});

const JOBBI_STUB = `#!/bin/bash
[[ $1 != install ]] || exit 0
exec node job.js
`;

function jobbi(t: Parameters<typeof machines>[0]) {
	const m = machines(t, { repo: "WeAreWorkadvisor/Jobbi" });
	for (const tool of ["bun", "dotnet", "cargo"]) write(join(m.there, "bin", tool), tool === "bun" ? JOBBI_STUB : "#!/bin/sh\n", 0o755);
	const command = `bun nx affected -t lint --base=${git(m.checkout, "rev-parse", "HEAD")}`;
	return { ...m, command };
}

test("the files the list names come back into the caller's checkout; others do not", async (t) => {
	const m = jobbi(t);
	m.job(`for (const file of ["coverage/web/lcov.info", "coverage/web/other.txt", "ignored.info", "lcov.info"]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "SF:" + process.cwd() + "/a.ts\\n");
}`);
	succeeded(await m.run(m.command));
	assert.equal(m.read(join(m.checkout, "coverage/web/lcov.info")), `SF:${m.checkout}/a.ts\n`);
	for (const file of ["coverage/web/other.txt", "ignored.info", "lcov.info"]) assert.ok(!existsSync(join(m.checkout, file)), file);

	// The next job writes none: the earlier job's file in the reused worktree is not sent again.
	write(join(m.checkout, "coverage/web/lcov.info"), "mine");
	m.job("");
	succeeded(await m.run(m.command));
	assert.equal(m.read(join(m.checkout, "coverage/web/lcov.info")), "mine");
});

test("a result whose path leads out of the checkout through a symlink, or that git does not ignore, is refused", async (t) => {
	const m = jobbi(t);
	const outside = join(m.base, "outside");
	mkdirSync(join(outside, "web"), { recursive: true });
	symlinkSync(outside, join(m.checkout, "coverage"));
	m.job(`fs.mkdirSync("coverage/web", { recursive: true }); fs.writeFileSync("coverage/web/lcov.info", "x");`);
	const sent = await m.run(m.command);
	succeeded(sent);
	assert.match(sent.stderr, /coverage\/web\/lcov\.info not written/);
	assert.deepEqual(readdirSync(join(outside, "web")), []);

	rmSync(join(m.checkout, "coverage"));
	write(join(outside, "target"), "old");
	mkdirSync(join(m.checkout, "coverage/web"), { recursive: true });
	symlinkSync(join(outside, "target"), join(m.checkout, "coverage/web/lcov.info"));
	assert.match((await m.run(m.command)).stderr, /not written/);
	assert.equal(m.read(join(outside, "target")), "old");
	assert.ok(lstatSync(join(m.checkout, "coverage/web/lcov.info")).isSymbolicLink());

	rmSync(join(m.checkout, "coverage"), { recursive: true });
	write(join(m.checkout, ".gitignore"), "ignored*\nnode_modules\n");
	m.job(`fs.mkdirSync("coverage/web", { recursive: true }); fs.writeFileSync("coverage/web/lcov.info", "x");`);
	assert.match((await m.run(m.command)).stderr, /not written/);
	assert.ok(!existsSync(join(m.checkout, "coverage/web/lcov.info")));
});

test("a result there that is a symlink, or lies behind one, is not sent", async (t) => {
	const m = jobbi(t);
	write(join(m.there, "private", "lcov.info"), "private");
	m.job(`fs.mkdirSync("coverage/a", { recursive: true });
fs.symlinkSync(base + "/there/private/lcov.info", "coverage/a/lcov.info");
fs.symlinkSync(base + "/there/private", "coverage/b");`);
	const sent = await m.run(m.command);
	succeeded(sent);
	assert.equal(sent.stderr, "", "not even offered");
	assert.ok(!existsSync(join(m.checkout, "coverage")));
});

test("with a cache folder behind a symlink an earlier job's results do not stop the next", { timeout: 60_000 }, async (t) => {
	const m = jobbi(t);
	mkdirSync(join(m.there, "disk"));
	symlinkSync(join(m.there, "disk"), join(m.there, "cache"));
	m.job(`fs.mkdirSync("coverage/web", { recursive: true }); fs.writeFileSync("coverage/web/lcov.info", "x");`);
	succeeded(await m.run(m.command));
	succeeded(await m.run(m.command));
	assert.equal(m.read(join(m.checkout, "coverage/web/lcov.info")), "x");
});

test("the copying time leaves out the install there", async (t) => {
	const m = machines(t, { files: { "package-lock.json": "one" } });
	write(join(m.there, "bin", "npm"), '#!/bin/sh\n[ "$1" = run ] || exec sleep 4\n', 0o755);
	const sent = await m.run();
	succeeded(sent);
	assert.ok(JSON.parse(m.read(join(m.here, "state", "heavy", "runs.jsonl"))).copy_s < 4);
});

test("after the job has started, a result or a record that cannot be written is said on stderr, and `done` once", { timeout: 60_000 }, async (t) => {
	const m = jobbi(t);
	mkdirSync(join(m.checkout, "coverage/web/lcov.info"), { recursive: true }); // a directory where the file goes
	m.job(`fs.mkdirSync("coverage/web", { recursive: true }); fs.writeFileSync("coverage/web/lcov.info", "x"); process.exitCode = 3;`);
	const sent = m.send(m.command, { run: false });
	await sent.until("ready");
	mkdirSync(join(m.here, "state", "heavy", "runs.jsonl"), { recursive: true }); // nor can the record be appended
	sent.answer("run 0");
	assert.equal(await sent.ended, 3, sent.stderr);
	assert.deepEqual(sent.messages.filter((x) => !x.startsWith("started")), ["ready", "done 3"]);
	assert.match(sent.stderr, /coverage\/web\/lcov\.info not written/);
	assert.match(sent.stderr, /the run was not recorded/);
	assert.equal(m.log("heavy.log").match(/cmd=bun nx/g)?.length, 1);
});

test("an index.lock left in the worktree there does not block it", { timeout: 60_000 }, async (t) => {
	const m = machines(t);
	succeeded(await m.run());
	write(join(m.cache, "repo.git", "worktrees", "1", "index.lock"), ""); // as a power cut or a killed git leaves it
	succeeded(await m.run());
	assert.ok(!existsSync(join(m.cache, "2")));
});
