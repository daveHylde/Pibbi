import { ROOT, tmpDir } from "./sandbox.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// `forge` where no Gitea is needed: what reaches `gh`, and what fails before any forge is asked. The Gitea side is in
// forge.test.ts.
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bin");
const FORGE = path.join(BIN, "forge");

const which = (program: string) => execFileSync("sh", ["-c", `command -v ${program}`], { encoding: "utf8", timeout: 60_000 }).trim();

/** A PATH with git and node only: no gh, no tea. */
const bare = tmpDir("bare-");
for (const program of ["git", "node", "readlink"]) fs.symlinkSync(program === "node" ? process.execPath : which(program), path.join(bare, program));

const fake = tmpDir("fake-gh-");
fs.writeFileSync(
	path.join(fake, "gh"),
	`#!/bin/sh
printf '%s\\0' "$@" >"$HOME/args"
[ "$1" = wait ] && { trap 'echo stopped; exit 7' TERM; echo ready $$; while :; do /bin/sleep 0.1; done; }
[ -n "$HOLD" ] && { trap 'echo stopped >&2; exit 7' TERM; echo ready $$ >&2; while :; do /bin/sleep 0.1; done; }
/bin/cat >"$HOME/stdin"
printf 'out\\n\\001'
echo err >&2
exit 3
`,
	{ mode: 0o755 },
);

function repo(remotes: Record<string, string>): string {
	const dir = tmpDir("repo-");
	execFileSync("git", ["init", "-q", dir], { timeout: 60_000 });
	for (const [name, url] of Object.entries(remotes)) execFileSync("git", ["-C", dir, "remote", "add", name, url], { timeout: 60_000 });
	return dir;
}

const env = (PATH: string, more: Record<string, string> = {}) => ({ ...process.env, PATH, ...more });

function forge(cwd: string, args: string[], { PATH = `${fake}:${bare}`, input = "", more = {}, bin = FORGE } = {}) {
	fs.rmSync(path.join(ROOT, "args"), { force: true });
	const done = spawnSync(bin, args, { cwd, env: env(PATH, more), input, encoding: "utf8", timeout: 60_000 });
	const file = path.join(ROOT, "args");
	const gh = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\0").slice(0, -1) : undefined;
	return { ...done, gh };
}

const ARGS = ["issue", "create", "--title", "a b", "--body", "- x\n$(y)", "", "--unknown-to-forge"];

function assertPassed(done: ReturnType<typeof forge>, args: string[]) {
	assert.deepEqual(done.gh, args, done.stderr);
	assert.equal(done.status, 3);
	assert.equal(done.stdout, "out\n\x01");
	assert.equal(done.stderr, "err\n");
}

test("given a GitHub remote, when any command runs, then gh gets the same arguments and input and its output and exit code come back", () => {
	for (const url of ["https://github.com/o/r.git", "git@github.com:o/r.git", "ssh://git@ssh.github.com:443/o/r.git"]) {
		assertPassed(forge(repo({ origin: url }), ARGS, { input: "the body" }), ARGS);
		assert.equal(fs.readFileSync(path.join(ROOT, "stdin"), "utf8"), "the body");
	}
});

test("an SSH alias for github.com is GitHub", () => {
	const dir = tmpDir("fake-ssh-");
	fs.writeFileSync(path.join(dir, "ssh"), `#!/bin/sh\n[ "$1" = -G ] && echo "hostname github.com"\n`, { mode: 0o755 });
	assertPassed(forge(repo({ origin: "git@work:o/r.git" }), ["pr", "list"], { PATH: `${fake}:${dir}:${bare}` }), ["pr", "list"]);
});

test("without a remote that names a host, the call is GitHub's", () => {
	for (const cwd of [tmpDir("no-repo-"), repo({}), repo({ origin: "/srv/git/r.git" }), repo({ origin: "file:///srv/git/r.git" })])
		assertPassed(forge(cwd, ["gist", "list"]), ["gist", "list"]);
});

test("upstream goes before origin, as in gh", () => {
	assertPassed(forge(repo({ origin: "https://git.example.test/o/r.git", upstream: "https://github.com/o/r.git" }), ["pr", "list"]), ["pr", "list"]);
});

test("origin goes first when its host has a tea login: a former GitHub remote beside it is an old copy", () => {
	const tea = tmpDir("fake-tea-");
	const login = { name: "own", url: "https://git.example.test", ssh_host: "git.example.test" };
	// Any request fails: only the login list may be needed.
	fs.writeFileSync(path.join(tea, "tea"), `#!/bin/sh\n[ "$1 $2" = "login list" ] || exit 1\necho '${JSON.stringify([login])}'\n`, { mode: 0o755 });
	const PATH = `${fake}:${tea}:${bare}`;
	const old = { upstream: "https://github.com/o/old.git", github: "https://github.com/o/old.git" };
	for (const origin of ["https://git.example.test/o/r.git", "git@git.example.test:o/r.git"])
		assert.equal(forge(repo({ origin, ...old }), ["repo", "gitea"], { PATH }).stdout, "git.example.test/o/r\n");
	for (const origin of ["https://github.com/me/r.git", "https://git.example.test:3000/o/r.git", "https://git.nowhere.test/o/r.git", "git@git.nowhere.test:o/r.git", "/srv/git/r.git"])
		assertPassed(forge(repo({ origin, ...old }), ["pr", "list"], { PATH }), ["pr", "list"]);
	// Without an origin, the order is gh's.
	assertPassed(forge(repo({ ...old, other: "https://git.example.test/o/r.git" }), ["pr", "list"], { PATH }), ["pr", "list"]);
});

test("an explicit repo argument with a host wins over the remote", () => {
	const elsewhere = repo({ origin: "https://git.example.test/o/r.git" });
	for (const args of [
		["issue", "list", "-R", "github.com/o/r"],
		["issue", "list", "--repo=https://github.com/o/r"],
		["issue", "view", "https://github.com/o/r/issues/1"],
		["api", "--hostname", "github.com", "/user"],
	])
		assertPassed(forge(elsewhere, args), args);
	assertPassed(forge(elsewhere, ["pr", "list"], { more: { GH_REPO: "github.com/o/r" } }), ["pr", "list"]);
});

test("installed under node_modules, as from npm, forge runs: Node strips no types there on its own", () => {
	const scripts = path.join(tmpDir("npm-"), "node_modules/pibbi/scripts");
	fs.cpSync(path.join(BIN, ".."), scripts, { recursive: true });
	assertPassed(forge(repo({ origin: "https://github.com/o/r.git" }), ARGS, { bin: path.join(scripts, "bin/forge") }), ARGS);
});

test("an option's value is never read as the repository", () => {
	const elsewhere = repo({ origin: "https://git.example.test/o/r.git" });
	for (const args of [
		["issue", "comment", "1", "--body", "-Rgithub.com/o/r"],
		["issue", "create", "-b", "--repo=github.com/o/r"],
		["issue", "comment", "1", "--body", "https://github.com/o/r/issues/1"],
	]) {
		const done = forge(elsewhere, args);
		assert.equal(done.gh, undefined, args.join(" "));
		assert.match(done.stderr, /git\.example\.test/);
	}
	// A URL among the arguments still names it, after options too.
	const args = ["issue", "view", "--json", "comments", "https://github.com/o/r/issues/1"];
	assertPassed(forge(elsewhere, args), args);
});

test("the calls a script makes reach gh unchanged, --paginate and all", () => {
	const cwd = repo({ origin: "https://github.com/o/r.git" });
	for (const args of [
		["--version"],
		["auth", "status"],
		["workflow", "run", "cd.yaml", "-f", "tag=v1"],
		["run", "download", "1", "-n", "a", "-D", "d"],
		["run", "view", "1", "--log", "--attempt", "2"],
		["api", "--paginate", "--slurp", "repos/{owner}/{repo}/commits/abc/statuses?per_page=100"],
	])
		assertPassed(forge(cwd, args), args);
});

test("a link to scripts/bin/forge, as in ~/.local/bin, runs it", () => {
	const link = path.join(tmpDir("local-bin-"), "forge");
	fs.symlinkSync(FORGE, link);
	// A relative link to that link too.
	const again = path.join(path.dirname(link), "again");
	fs.symlinkSync("forge", again);
	for (const bin of [link, again]) assertPassed(forge(repo({}), ARGS, { bin }), ARGS);
});

for (const held of [false, true]) test(`a signal to forge reaches gh${held ? ", right after gh started" : ""}`, async () => {
	// Holds forge for a second right after it started gh, so the signal comes then.
	const hold = `import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
		const { spawn } = cp;
		cp.spawn = (...args) => { const child = spawn(...args); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); return child; };
		syncBuiltinESMExports();`;
	const more: Record<string, string> = held ? { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(hold)}` } : {};
	const child = spawn(FORGE, ["wait"], { cwd: repo({}), env: env(`${fake}:${bare}`, more), stdio: ["ignore", "pipe", "ignore"] });
	let out = "";
	const exit = new Promise((done) => child.on("close", done));
	// A gh that forge left running holds the output open, so at the limit it is killed as well.
	const limit = setTimeout(() => {
		child.kill("SIGKILL");
		const gh = /ready (\d+)/.exec(out)?.[1];
		if (gh) process.kill(Number(gh), "SIGKILL");
	}, 30_000);
	await Promise.race([exit, new Promise<void>((ready) => child.stdout.on("data", (d) => /ready \d+\n/.test((out += d)) && ready()))]);
	if (!held) await new Promise((r) => setTimeout(r, 300)); // forge is waiting for gh by now
	child.kill("SIGTERM");
	const code = await exit;
	clearTimeout(limit);
	assert.match(out, /stopped/, "gh got the signal");
	assert.equal(code, 7);
});

test("a signal to forge reaches the gh of a thread write", async () => {
	const child = spawn(FORGE, ["pr", "resolve", "PRRT_1"], { cwd: repo({}), env: env(`${fake}:${bare}`, { HOLD: "1" }), stdio: ["ignore", "ignore", "pipe"] });
	let err = "";
	const exit = new Promise((done) => child.on("close", done));
	const limit = setTimeout(() => {
		child.kill("SIGKILL");
		const gh = /ready (\d+)/.exec(err)?.[1];
		if (gh) process.kill(Number(gh), "SIGKILL");
	}, 30_000);
	await Promise.race([exit, new Promise<void>((ready) => child.stderr.on("data", (d) => /ready \d+\n/.test((err += d)) && ready()))]);
	child.kill("SIGTERM");
	const code = await exit;
	clearTimeout(limit);
	assert.match(err, /stopped/, "gh got the signal");
	assert.equal(code, 7);
});

test("text after an option only gh knows that starts with -R is not read as the repository", () => {
	for (const body of ["-Reply to @bob: done", "-R http://[ broke"]) {
		const args = ["pr", "review", "1", "--comment", "--body", body];
		assertPassed(forge(repo({ origin: "https://github.com/o/r.git" }), args), args);
	}
});

test("nothing after -- is read as the repository", () => {
	const args = ["pr", "review", "1", "--", "-Rgit.example.test/o/r"];
	assertPassed(forge(repo({ origin: "https://github.com/o/r.git" }), args), args);
});

test("gh missing is said", () => {
	const done = forge(repo({}), ["pr", "list"], { PATH: bare });
	assert.equal(done.status, 1);
	assert.match(done.stderr, /gh is not installed/);
});

test("a host that is not GitHub, with tea missing, says how to install it", () => {
	const done = forge(repo({ origin: "https://user:s3cret@git.example.test/o/r.git" }), ["issue", "list"]);
	assert.equal(done.status, 1);
	assert.match(done.stderr, /git\.example\.test/);
	assert.match(done.stderr, /tea is not installed.*gitea\.com\/gitea\/tea/s);
	assert.match(done.stderr, /tea login add/);
	assert.doesNotMatch(done.stderr, /s3cret/);
	assert.equal(done.gh, undefined);
});

test("a session has forge on its PATH, once", async () => {
	const { default: extension } = await import("../extensions/forge-path.ts");
	const before = process.env.PATH;
	extension();
	extension();
	assert.deepEqual(process.env.PATH!.split(":").filter((dir) => path.resolve(dir) === path.resolve(BIN)).length, 1);
	assert.equal(which("forge"), path.resolve(FORGE));
	process.env.PATH = before;
	const pkg = JSON.parse(fs.readFileSync(path.join(BIN, "../../package.json"), "utf8"));
	assert.ok(pkg.pi.extensions.includes("./extensions/forge-path.ts"));
});

const GITHUB = { origin: "https://github.com/o/r.git" };
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Runs forge with its cache in `cache`; gives what it wrote and the files it keeps. */
function cached(cache: string) {
	const done = spawnSync(FORGE, ARGS, {
		cwd: repo(GITHUB),
		env: env(`${fake}:${bare}`, { XDG_CACHE_HOME: cache }),
		encoding: "utf8",
		timeout: 60_000,
	});
	assert.equal(done.stdout, "out\n\x01", done.stderr);
	const kept = path.join(cache, "pibbi/forge");
	const files = fs.existsSync(kept) ? fs.readdirSync(kept).map((f) => path.join(kept, f)) : [];
	return { stderr: done.stderr, kept, files };
}

test("forge keeps its stripped sources and runs them in the next call", () => {
	const cache = tmpDir("cache-");
	const { kept, files } = cached(cache);
	assert.ok(files.length > 5, files.join(" "));
	assert.deepEqual(files.filter((f) => !/^[0-9a-f]{64}$/.test(path.basename(f))), []);
	assert.equal(fs.statSync(kept).mode & 0o777, 0o700);
	for (const f of files) {
		const source = `${fs.readFileSync(f, "utf8").slice(65)}\nprocess.stderr.write("kept ");`;
		fs.writeFileSync(f, `${sha256(source)}\n${source}`);
	}
	assert.match(cached(cache).stderr, /^(kept ){6,}/);
});

test("forge makes a damaged kept source again", () => {
	const cache = tmpDir("cache-");
	const { files } = cached(cache);
	const whole = files.map((f) => fs.readFileSync(f, "utf8"));
	files.forEach((f, i) => fs.writeFileSync(f, i % 2 ? "" : whole[i].slice(0, -20)));
	assert.equal(cached(cache).stderr, "err\n");
	assert.deepEqual(files.map((f) => fs.readFileSync(f, "utf8")), whole);
});

test("forge works with a cache it cannot write, and leaves no temporary file", () => {
	const blocked = path.join(tmpDir("cache-"), "file");
	fs.writeFileSync(blocked, "");
	assert.equal(cached(blocked).stderr, "err\n");

	// A directory stands where each kept source should go, so the rename fails.
	const cache = tmpDir("cache-");
	const { files } = cached(cache);
	for (const f of files) {
		fs.rmSync(f);
		fs.mkdirSync(f);
	}
	const again = cached(cache);
	assert.equal(again.stderr, "err\n");
	assert.deepEqual(again.files.sort(), files.sort());
});

test("forge keeps nothing in the directory it is called in", () => {
	for (const more of [{ XDG_CACHE_HOME: "rel", HOME: "" }, { XDG_CACHE_HOME: "", HOME: "" }]) {
		const cwd = repo(GITHUB);
		const done = spawnSync(FORGE, ["repo", "key", "o/r"], { cwd, env: env(bare, more), encoding: "utf8", timeout: 60_000 });
		assert.equal(done.stdout, "o_r\n", done.stderr);
		assert.deepEqual(fs.readdirSync(cwd), [".git"]);
	}
});

test("forge repo gitea says nothing in a GitHub checkout, without asking gh", () => {
	const done = spawnSync(FORGE, ["repo", "gitea"], { cwd: repo(GITHUB), env: env(bare, {}), encoding: "utf8", timeout: 60_000 });
	assert.deepEqual([done.status, done.stdout], [0, "\n"], done.stderr);
});
