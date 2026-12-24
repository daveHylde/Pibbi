/**
 * `heavy-away.ts serve` (spec #684): runs one moved job for the `send` on the other end of stdin and stdout.
 *
 * In `${XDG_CACHE_HOME:-~/.cache}/heavy-away/<owner_name>/`: `repo.git`, a bare repo `send` pushes to; worktrees `1`,
 * `2`, …, each taken by one job at a time through the flock on `<n>.lock` and kept with its dependencies (`<n>.stamp`:
 * the lockfile they were installed from; `<n>.now`, `heavy`'s --now file with the job's scope, and `<n>.pid`, the process
 * it was started as); `jobs/<id>.lock`, held while the job's `refs/heavy/<id>` is needed; `used`. Those two marks stay
 * after every job. A `serve` that was killed, or could not stop its job, also leaves the worktree's lock free with the job
 * running: what the marks name is ended before the worktree is used again or deleted, and a worktree where it still runs
 * is passed over.
 * Each start removes free worktrees unused for 7 days, repos unused for 30 and the refs of ended jobs. Nothing whose
 * lock is held goes.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

import { git } from "./away-code.ts";
import { ENV, type Listed, listed, matches } from "./away-jobs.ts";
import { PROTOCOL, replacer, second, sleep, Wire, type Message } from "./away-wire.ts";
import { locked } from "./lock.ts";
import { isSize } from "./room.ts";
import { fits, startTime } from "./slots.ts";

const DAY = 86_400_000;
const WORKTREE_DAYS = 7;
const REPO_DAYS = 30;
/** Seconds between two looks for room, and from TERM to KILL. */
const ASK = 15;
const KILL_AFTER = 5;

interface Job {
	repo: string;
	argv: string[];
	/** The folder the job runs in, from the repo's root. */
	sub: string;
	/** The caller's root: it replaces the worktree's in what comes back. */
	root: string;
	size: string;
	env: Record<string, string>;
	id: string;
}

/** An open file holding its flock, or nothing when another holds it. */
function tryLock(file: string): number | undefined {
	const fd = openSync(file, "a");
	if (spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", fd] }).status === 0) return fd;
	closeSync(fd);
	return undefined;
}

const touch = (file: string) => utimesSync(file, new Date(), new Date());
const age = (file: string) => (existsSync(file) ? Date.now() - statSync(file).mtimeMs : Number.POSITIVE_INFINITY);

/** Deletes only what lies under the cache root. */
function remove(root: string, path: string) {
	if (!resolve(path).startsWith(`${resolve(root)}${sep}`)) throw new Error(`not under ${root}: ${path}`); // coverage-ignore: every caller joins its path under root
	rmSync(path, { recursive: true, force: true });
}

const bare = (dir: string, ...args: string[]) => execFileSync("git", ["--git-dir", join(dir, "repo.git"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Removes what nobody needs, of every repo. Only with the root's lock held. */
function cleanUp(root: string) {
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dir = join(root, entry.name);
		let busy = false;
		/** True when nobody holds the lock file. */
		const free = (file: string) => {
			const fd = tryLock(file);
			if (fd === undefined) return !(busy = true);
			closeSync(fd);
			return true;
		};
		const jobs = join(dir, "jobs");
		for (const name of existsSync(jobs) ? readdirSync(jobs) : []) if (free(join(jobs, name))) remove(root, join(jobs, name));
		const trees = readdirSync(dir).filter((name) => /^\d+\.lock$/.test(name)).map((name) => name.slice(0, -5));
		const unused = trees.filter((n) => free(join(dir, `${n}.lock`)));
		if (!busy && age(join(dir, "used")) > REPO_DAYS * DAY && unused.every((n) => endLeftover(join(dir, n)))) {
			remove(root, dir);
			continue;
		}
		let removed = false;
		for (const n of unused) {
			if (age(join(dir, `${n}.lock`)) <= WORKTREE_DAYS * DAY || !endLeftover(join(dir, n))) continue;
			for (const file of [n, `${n}.stamp`, `${n}.lock`]) remove(root, join(dir, file));
			removed = true;
		}
		if (!existsSync(join(dir, "repo.git"))) continue;
		if (removed) bare(dir, "worktree", "prune");
		for (const ref of bare(dir, "for-each-ref", "--format=%(refname)", "refs/heavy").split("\n").filter(Boolean))
			if (!existsSync(join(jobs, `${ref.slice("refs/heavy/".length)}.lock`))) bare(dir, "update-ref", "-d", ref);
	}
}

const onPath = (tool: string) =>
	(process.env.PATH ?? "").split(":").some((dir) => {
		try {
			accessSync(join(dir, tool), constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});

/** The files in `tree` that `glob` names, none of them reached through a symlink out of it. */
function named(tree: string, glob: string): string[] {
	const parts = glob.split("/");
	let found = [""];
	for (const [i, part] of parts.entries()) {
		found = found.flatMap((at) => {
			let names = [part];
			if (part.includes("*")) {
				try {
					names = readdirSync(join(tree, at));
				} catch {
					return [];
				}
			}
			return names.map((name) => (at ? `${at}/${name}` : name)).filter((path) => matches(path, parts.slice(0, i + 1).join("/")));
		});
	}
	return found.filter((path) => {
		try {
			return lstatSync(join(tree, path)).isFile() && realpathSync(join(tree, path)) === join(tree, path);
		} catch {
			return false;
		}
	});
}

/**
 * Every process below `pid` or in the group it leads, with the start time that tells it from a later one of the same
 * number.
 */
function family(pid: number): Map<number, string> {
	const parents = new Map<number, number>();
	const members: number[] = [];
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const stat = readFileSync(`/proc/${name}/stat`, "utf8");
			const [, parent, group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
			parents.set(Number(name), parent!);
			if (group === pid) members.push(Number(name));
		} catch {} // it has ended
	}
	const found = new Map<number, string>();
	const walk = (of: number) => {
		const start = startTime(of);
		if (start) found.set(of, start);
		for (const [child, parent] of parents) if (parent === of) walk(child);
	};
	for (const of of [pid, ...members]) walk(of);
	return found;
}

const scopeRuns = (unit: string) => /^(active|activating|deactivating|reloading)$/m.test(spawnSync("systemctl", ["--user", "show", "-p", "ActiveState", "--value", unit], { encoding: "utf8", timeout: 5000 }).stdout ?? "");

const bootId = () => readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

/** The scope `heavy` named in its --now file. */
function scopeIn(file: string): string | undefined {
	const unit = existsSync(file) ? readFileSync(file, "utf8").split("\n")[0]! : "";
	return unit.endsWith(".scope") ? unit : undefined;
}

/**
 * Ends what an earlier job left running in the worktree `tree`, going by its marks, which go with it. False while some of
 * it runs. Without a scope, only what is still below `heavy` there or in its process group is found.
 */
function endLeftover(tree: string): boolean {
	const marks = [`${tree}.now`, `${tree}.pid`];
	const [boot, leader, start] = existsSync(marks[1]!) ? readFileSync(marks[1]!, "utf8").split(" ") : [];
	const pid = Number(leader);
	// After another boot, or with its number on a later process, nothing below it is the job's; a scope's name may come
	// again after a boot too.
	const pids = boot === bootId() && (startTime(pid) ?? start) === start ? family(pid) : new Map<number, string>();
	const scope = boot === undefined || boot === bootId() ? scopeIn(marks[0]!) : undefined;
	const gone = () => [...pids].every(([of, at]) => startTime(of) !== at) && !(scope && scopeRuns(scope));
	const nap = new Int32Array(new SharedArrayBuffer(4));
	if (!gone()) {
		if (scope) spawnSync("systemctl", ["--user", "kill", "--signal=SIGKILL", scope], { stdio: "ignore", timeout: 5000 });
		for (const [of, at] of pids)
			try {
				if (startTime(of) === at) process.kill(of, "SIGKILL");
			} catch {} // gone already
		for (const until = Date.now() + KILL_AFTER * second(); !gone() && Date.now() < until; ) Atomics.wait(nap, 0, 0, 20);
		if (!gone()) return false;
	}
	for (const mark of marks) rmSync(mark, { force: true });
	return true;
}

/** Stops the job: its scope, also what left the process group, then TERM and after 5 seconds KILL. True once gone. */
async function stop(child: ChildProcess, file: string): Promise<boolean> {
	const scope = scopeIn(file);
	const pids = child.exitCode === null && child.signalCode === null ? family(child.pid!) : new Map<number, string>();
	const left = () => [...pids].filter(([pid, start]) => startTime(pid) === start).map(([pid]) => pid);
	const gone = () => left().length === 0 && !(scope && scopeRuns(scope));
	for (const signal of ["SIGTERM", "SIGKILL"] as const) {
		if (scope) spawnSync("systemctl", ["--user", "kill", `--signal=${signal}`, scope], { stdio: "ignore", timeout: 5000 });
		for (const pid of [-child.pid!, ...left()])
			try {
				process.kill(pid, signal);
			} catch {} // gone already
		for (const until = Date.now() + KILL_AFTER * second(); Date.now() < until; await sleep(20)) if (gone()) return true;
	}
	return gone();
}

interface Ran {
	/** `heavy` gave up: nothing of it ran. */
	full: boolean;
	code: number;
	record?: object;
	stopped: boolean;
}

/** `heavy --now` in the worktree `tree`, which it marks; its output is passed on once the job has started. */
async function heavy(argv: string[], { tree, size, cwd, env, signal, started, output }: { tree: string; size: string; cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; started?: () => void; output: (stream: "o" | "e", chunk: Buffer) => void }): Promise<Ran> {
	if (!endLeftover(tree)) throw new Skip("the worktree there is still in use"); // by its install
	const file = `${tree}.now`;
	const child = spawn("heavy", ["--now", file, "--size", size, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
	const began = child.pid && startTime(child.pid);
	if (began) writeFileSync(`${tree}.pid`, `${bootId()} ${child.pid} ${began}`);
	let running = false;
	const early: ["o" | "e", Buffer][] = [];
	const begin = () => {
		if (running || !existsSync(file) || !readFileSync(file, "utf8").includes("\n")) return;
		running = true;
		started?.();
		for (const [stream, chunk] of early.splice(0)) output(stream, chunk);
	};
	for (const [stream, from] of [["o", child.stdout!], ["e", child.stderr!]] as const)
		from.on("data", (chunk: Buffer) => {
			begin();
			if (running) output(stream, chunk);
			else early.push([stream, chunk]);
		});
	const poll = setInterval(begin, 50);
	let stopping: Promise<boolean> | undefined;
	const abort = () => (stopping ??= stop(child, file));
	signal.addEventListener("abort", abort);
	if (signal.aborted) abort();
	const code = await new Promise<number>((done) => {
		child.on("error", () => done(127));
		child.on("exit", (status, by) => done(status ?? 128 + (by === "SIGKILL" ? 9 : by === "SIGINT" ? 2 : 15)));
	});
	// A process the job left behind may hold the pipes; `heavy` here would not wait for it either.
	const closed = new Promise<void>((done) => child.on("close", () => done()));
	await Promise.race([closed, sleep(2 * second())]);
	const stopped = stopping ? await stopping : false;
	signal.removeEventListener("abort", abort);
	clearInterval(poll);
	begin();
	// 75: no room. Else `heavy` could not start it, for instance with a full disk, and waiting for room would not help.
	if (!running && code !== 75 && !signal.aborted) {
		const said = Buffer.concat(early.map(([, chunk]) => chunk)).toString().trim().split("\n").at(-1);
		throw new Skip(`heavy could not start it there (${code}): ${said}`);
	}
	child.stdout!.destroy();
	child.stderr!.destroy();
	let record: object | undefined;
	try {
		record = JSON.parse(readFileSync(file, "utf8").split("\n")[1]!);
	} catch {}
	return { full: !running, code, record, stopped };
}

/** The worktree `path` as the commit's caller had its folder: the changes uncommitted on their HEAD. */
async function checkOut(dir: string, path: string, commit: string, stamp: string, root: string) {
	if (!existsSync(join(path, ".git"))) {
		remove(root, path);
		remove(root, stamp);
		bare(dir, "worktree", "prune");
		await git(join(dir, "repo.git"), ["worktree", "add", "-f", "--detach", "--no-checkout", path, commit]);
	}
	// Left by a power cut or a killed git; the worktree's lock is held, so nobody is at work in it.
	rmSync((await git(path, ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"])).trim(), { force: true });
	await git(path, ["checkout", "-f", "-q", "--detach", commit]);
	await git(path, ["clean", "-ffd", "-q"]); // ignored files stay: dependencies and build caches
	await git(path, ["reset", "-q", `${commit}^`]);
}

class Skip extends Error {}

export async function serve(): Promise<void> {
	const wire = new Wire(process.stdin, process.stdout);
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => wire.close());
	const signal = wire.stop.signal;
	const held: number[] = [];
	let jobLock: { file: string; dir: string; ref: string } | undefined;
	let tree: { path: string; lock: string } | undefined;
	let stopped = true;
	try {
		if ((await wire.message())?.v !== PROTOCOL) return;
		const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "heavy-away");
		mkdirSync(cache, { recursive: true, mode: 0o700 });
		const root = realpathSync(cache); // as the paths compared with it are
		const rootLock = join(root, "lock");
		locked(rootLock, () => cleanUp(root));

		const message = await wire.message();
		if (message?.t !== "job") return;
		const job = message as unknown as Job;
		const [owner, name, ...more] = job.repo.split("/");
		const part = (word: string | undefined) => !!word && /^[\w.-]+$/.test(word) && !/^\.+$/.test(word);
		if (!part(owner) || !part(name) || more.length || !isSize(job.size) || !/^[\w-]+$/.test(job.id) || isAbsolute(job.sub) || job.sub.split("/").includes("..")) throw new Skip("a job it cannot read");
		const entry: Listed | undefined = listed(job.repo, job.argv);
		if (!entry) throw new Skip("not on the list there");
		const missing = [...entry.tools, "heavy"].filter((tool) => !onPath(tool));
		if (missing.length) throw new Skip(`missing ${missing.join(", ")}`);

		const dir = join(root, `${owner}_${name}`);
		const repo = join(dir, "repo.git");
		locked(rootLock, () => {
			mkdirSync(join(dir, "jobs"), { recursive: true });
			writeFileSync(join(dir, "used"), "");
			const file = join(dir, "jobs", `${job.id}.lock`);
			const fd = tryLock(file);
			if (fd === undefined) throw new Skip("the job is running there already");
			held.push(fd);
			jobLock = { file, dir, ref: `refs/heavy/${job.id}` };
			if (!existsSync(join(repo, "HEAD"))) execFileSync("git", ["init", "-q", "--bare", repo]);
			bare(dir, "config", "core.hooksPath", "/dev/null");
			// So that `heavy` there records the job under the same repo.
			bare(dir, "config", "remote.origin.url", `https://github.com/${job.repo}.git`);
		});
		wire.send({ t: "repo", path: repo });

		const env: NodeJS.ProcessEnv = { ...process.env };
		for (const key of ["HEAVY_SLOT", "HEAVY_CORES", "HEAVY_AWAY"]) delete env[key];
		for (const key of ENV) if (typeof job.env[key] === "string") env[key] = job.env[key];
		let full = false;
		for (let next: Message | undefined; !signal.aborted && (next = await wire.message()); ) {
			if (next.t === "wait") {
				if (full) await sleep(ASK * second(), signal);
				while (!signal.aborted && !fits(job.size)) await sleep(ASK * second(), signal);
				wire.send({ t: "room" });
			} else if (next.t === "code") {
				full = false;
				const commit = String(next.commit);
				if (!tree) {
					for (let n = 1; !tree; n++) {
						const path = join(dir, String(n));
						const lock = `${path}.lock`;
						const fd = locked(rootLock, () => tryLock(lock));
						if (fd === undefined) continue;
						if (!endLeftover(path)) {
							closeSync(fd);
							continue;
						}
						held.push(fd);
						touch(lock);
						tree = { path, lock };
					}
				}
				const { path } = tree!;
				const stamp = `${path}.stamp`;
				await checkOut(dir, path, commit, stamp, root);
				const lockfile = join(path, entry.lockfile);
				const hash = existsSync(lockfile) ? createHash("sha256").update(readFileSync(lockfile)).digest("hex") : undefined;
				if (hash && !(existsSync(stamp) && readFileSync(stamp, "utf8") === hash)) {
					rmSync(stamp, { force: true });
					let said = "";
					const ran = await heavy(entry.install, { tree: path, size: job.size, cwd: path, env, signal, output: (_, chunk) => (said = (said + chunk).slice(-2000)) });
					stopped = !signal.aborted || ran.stopped;
					if (signal.aborted) break;
					if (ran.full) {
						full = true;
						wire.send({ t: "full" });
						continue;
					}
					if (ran.code !== 0) throw new Skip(`install failed (${ran.code}): ${said.trim().split("\n").at(-1)}`);
					writeFileSync(stamp, hash);
				}
				wire.send({ t: "ready" });
			} else if (next.t === "run" && tree) {
				const path = realpathSync(tree.path);
				// An earlier job's results are ignored files, so the checkout kept them.
				for (const glob of entry.results) for (const file of named(path, glob)) remove(root, join(path, file));
				const cwd = join(path, job.sub);
				mkdirSync(cwd, { recursive: true });
				const streams = { o: replacer(path, job.root), e: replacer(path, job.root) };
				const pass = (stream: "o" | "e", chunk: Buffer) => chunk.length && wire.write(stream, chunk);
				const ran = await heavy(job.argv, { tree: tree.path, size: job.size, cwd, env, signal, started: () => wire.send({ t: "started" }), output: (stream, chunk) => pass(stream, streams[stream].push(chunk)) });
				stopped = !signal.aborted || ran.stopped;
				if (signal.aborted) break;
				if (ran.full) {
					full = true;
					wire.send({ t: "full" });
					continue;
				}
				for (const stream of ["o", "e"] as const) pass(stream, streams[stream].end());
				for (const glob of entry.results)
					for (const file of named(path, glob)) {
						wire.send({ t: "file", path: file });
						const whole = replacer(path, job.root);
						const body = readFileSync(join(path, file));
						wire.write("r", Buffer.concat([whole.push(body), whole.end()]));
					}
				wire.send({ t: "done", code: ran.code, record: ran.record });
				break;
			}
		}
		// `send` asked for the stop and waits to hear that the job is gone.
		if (signal.aborted && stopped) wire.send({ t: "stopped" });
	} catch (error) {
		wire.send({ t: "skip", reason: error instanceof Skip ? error.message : String((error as Error).message).split("\n")[0] });
	} finally {
		if (tree) touch(tree.lock);
		if (jobLock) {
			try {
				bare(jobLock.dir, "update-ref", "-d", jobLock.ref);
			} catch {} // never pushed
			rmSync(jobLock.file, { force: true });
		}
		for (const fd of held) closeSync(fd);
		wire.close();
		process.stdin.destroy();
	}
}
