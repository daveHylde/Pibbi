#!/usr/bin/env -S node --experimental-strip-types
/**
 * Runs a waiting heavy job on the other machine (spec #684, docs/adr/0004-jobs-move-and-only-listed-ones.md).
 *
 *   heavy-away.ts send --size <s> --repo <owner/name> -- <cmd> <args…>   here; dotfiles' `heavy` starts it
 *   heavy-away.ts serve                                                 there; `send` starts it over ssh (away-serve.ts)
 *
 * The other machine is the machine file's `away` (slots.ts); the jobs that may move are away-jobs.ts's list; the code
 * is a commit of the working tree (away-code.ts); the connection speaks away-wire.ts's frames.
 *
 * `send` runs in the job's folder and its stdout and stderr are the job's. It talks with `heavy` over descriptor 3,
 * which it writes, and 4, which it reads, one line per message:
 *
 *   no <reason>                  this job never moves; send exits
 *   skip <host> <reason>         not now: unreachable, a tool missing, the install failed. Said once; it goes on trying
 *   ready                        the code is there and there is room; answer `run <seconds waited>`
 *   full                         after `run`: the room was gone; it goes on trying
 *   started <host> <copy secs>   the job runs there
 *   done <code>                  the job's exit code, which send exits with
 *   lost <host>                  the connection was lost while the job ran; send exits
 *
 * A closed descriptor 4, TERM, INT or HUP stops the job there, waits at most 10 seconds for the confirmation and exits.
 *
 * A moved job is recorded in this machine's runs.jsonl as `heavy` there recorded it, with `machine` and `copy_s`; a lost
 * one with `exit: null`.
 *
 * All jobs share one ssh connection per host, started on its own, since the firewalls refuse a 6th new one in 30
 * seconds. HEAVY_AWAY_SSH names another command than `ssh` (tests).
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";

import { checkoutRoot, git, snapshot, type Snapshot, Stays } from "./away-code.ts";
import { ENV, type Listed, listed, matches } from "./away-jobs.ts";
import { serve } from "./away-serve.ts";
import { PROTOCOL, second, sleep, Wire, type Message } from "./away-wire.ts";
import { type Size, usualRunS } from "./heavy-size.ts";
import { locked } from "./lock.ts";
import { isSize } from "./room.ts";
import { machine } from "./slots.ts";

/** Jobs that usually end sooner than this are not worth the copying. */
const SHORT_S = 20;
/** Seconds until the next try after a skip, and after one that will not have mended by itself soon. */
const SOON = 15;
const LATER = 300;
/** Seconds to wait for the other machine's word that the job is gone. */
const STOP_WAIT = 10;

/** `$HOME` there: Pibbi's install, as `heavy` finds it. */
const SERVE = `"$HOME/.pi/agent/git/github.com/daveHylde/Pibbi/scripts/heavy-away.ts"`;
// Through a login shell, for the other machine's own PATH; whatever its profile prints stays off the connection.
const REMOTE = `exec bash -lc 'exec node --experimental-strip-types ${SERVE} serve >&3 3>&-' 3>&1 >/dev/null`;

const OPTIONS = ["-a", "-x", "-T", ...["BatchMode=yes", "ConnectTimeout=3", "StrictHostKeyChecking=yes", "ServerAliveInterval=5", "ServerAliveCountMax=6", "SetEnv=HEAVY_AWAY=1", "ClearAllForwardings=yes", "PermitLocalCommand=no", "RemoteCommand=none"].flatMap((o) => ["-o", o])];

/**
 * What ssh may see. The user's config may name variables to send (`SendEnv`), which no option here takes back, so ssh
 * gets none of them to send.
 */
function sshEnv(): NodeJS.ProcessEnv {
	const keep = ["HOME", "PATH", "USER", "LOGNAME", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR", "NODE_V8_COVERAGE"];
	return Object.fromEntries(keep.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])));
}

const ssh = () => process.env.HEAVY_AWAY_SSH || "ssh";
const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

class Skip extends Error {
	later: number;
	constructor(reason: string, later = SOON) {
		super(reason);
		this.later = later;
	}
}

const socketDir = () => join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}`, "heavy-away");

/** The options that send a command over the shared connection to `host`, starting it when there is none. */
function connect(host: string): string[] {
	const dir = socketDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const socket = join(dir, createHash("sha256").update(host).digest("hex").slice(0, 16));
	const path = ["-o", `ControlPath=${socket}`];
	const failed = `${socket}.failed`;
	locked(`${socket}.lock`, () => {
		if (spawnSync(ssh(), ["-O", "check", ...path, host], { env: sshEnv(), stdio: "ignore", timeout: 10_000 }).status === 0) return;
		if (existsSync(failed) && Date.now() - statSync(failed).mtimeMs < LATER * second()) throw new Skip(readFileSync(failed, "utf8"), LATER);
		rmSync(socket, { force: true }); // one left behind would keep the new connection from being shared
		const errors = openSync(`${socket}.log`, "w");
		// A file, not a pipe: what goes on in the background keeps it.
		const started = spawnSync(ssh(), ["-fN", "-o", "ControlMaster=yes", ...path, "-o", "ControlPersist=600", ...OPTIONS, host], { env: sshEnv(), stdio: ["ignore", "ignore", errors], timeout: 20_000 });
		closeSync(errors);
		if (started.status === 0) return rmSync(failed, { force: true });
		const reason = `unreachable: ${lastLine(readFileSync(`${socket}.log`, "utf8"))}`;
		writeFileSync(failed, reason);
		throw new Skip(reason, LATER);
	});
	// Without the shared connection it fails rather than open one of its own.
	return [...OPTIONS, "-o", "ControlMaster=no", ...path, "-o", "ProxyCommand=false"];
}

const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

/** A line to `heavy`. */
function say(line: string) {
	try {
		writeSync(3, `${line.replaceAll("\n", " ")}\n`);
	} catch {} // it is gone, and descriptor 4 says so
}

interface Job {
	host: string;
	size: Size;
	repo: string;
	argv: string[];
	cwd: string;
	root: string;
	entry: Listed;
}

/** The job, or a `Stays` saying why it never moves. */
async function movable(size: Size, repo: string, argv: string[]): Promise<Job> {
	const host = machine().away;
	if (!host) throw new Stays("off: no \"away\" in the machine file");
	const entry = listed(repo, argv);
	if (!entry) throw new Stays("not on the list");
	if (argv.some((word) => /(^|[=:,\s'"(])[/~]/.test(word))) throw new Stays("an argument names a path of this machine");
	const cwd = realpathSync(process.cwd());
	const root = await checkoutRoot(cwd);
	const runs = join(stateDir(), "runs.jsonl");
	const usual = usualRunS(argv, { repo, cwd, file: runs });
	if (usual !== undefined && usual < SHORT_S) throw new Stays(`short: a median ${Math.round(usual)} s`);
	if (entry.base) await git(root, ["merge-base", "--is-ancestor", entry.base, "HEAD"]).catch(() => Promise.reject(new Stays("--base is no ancestor of HEAD")));
	if (!existsSync(dirname(socketDir()))) throw new Stays("no runtime directory for the connection");
	(await snapshot(root)).dispose();
	return { host, size, repo, argv, cwd, root, entry };
}

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "heavy");

/** Never throws: the job has started, so nothing here may send it again. */
function record(job: Job, fields: object) {
	const file = join(stateDir(), "runs.jsonl");
	const line = JSON.stringify({ ...fields, repo: job.repo, cwd: job.cwd, cmd: job.argv, machine: job.host });
	try {
		mkdirSync(dirname(file), { recursive: true });
		locked(file, () => appendFileSync(file, `${line}\n`)); // the flock `heavy` takes to append
	} catch (error) {
		process.stderr.write(`heavy-away: the run was not recorded: ${(error as Error).message}\n`);
	}
}

/** Writes a file the job left, only where the list names it, git ignores it and no symlink leads there. Never throws. */
function writeResult(job: Job, path: string, body: Buffer) {
	const refuse = (why: string) => void process.stderr.write(`heavy-away: ${path} not written: ${why}\n`);
	if (!job.entry.results.some((glob) => matches(path, glob))) return refuse("the list does not name it");
	const parts = path.split("/");
	for (let i = 1; i <= parts.length; i++) {
		try {
			if (lstatSync(join(job.root, ...parts.slice(0, i))).isSymbolicLink()) return refuse(`${parts.slice(0, i).join("/")} is a symlink`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return refuse((error as Error).message);
			break;
		}
	}
	if (spawnSync("git", ["-C", job.root, "check-ignore", "-q", "--", path]).status !== 0) return refuse("git does not ignore it");
	try {
		mkdirSync(dirname(join(job.root, path)), { recursive: true });
		writeFileSync(join(job.root, path), body);
	} catch (error) {
		refuse((error as Error).message);
	}
}

/** `heavy`'s side of the two descriptors, and what a stop has to do. */
class Caller {
	/** Set while the job may run there. */
	wire: Wire | undefined;
	cancelled: number | undefined;
	#input: Socket;
	#answers: number[] = [];
	#wake: (() => void) | undefined;

	constructor() {
		let line = "";
		this.#input = new Socket({ fd: 4, readable: true, writable: false });
		this.#input.on("data", (chunk) => {
			line += chunk;
			const lines = line.split("\n");
			line = lines.pop()!;
			for (const answer of lines) {
				const waited = /^run (\d+(\.\d+)?)$/.exec(answer);
				if (waited) this.#answers.push(Number(waited[1]));
			}
			this.#wake?.();
		});
		for (const event of ["end", "error", "close"]) this.#input.on(event, () => this.cancel(143));
		for (const [signal, number] of [["SIGHUP", 1], ["SIGINT", 2], ["SIGTERM", 15]] as const) process.on(signal, () => this.cancel(128 + number));
		process.stdout.on("error", () => this.cancel(141));
		process.stderr.on("error", () => this.cancel(141));
	}

	cancel(code: number) {
		if (this.cancelled !== undefined) return;
		this.cancelled = code;
		// Before `run` nothing of the job has run: going away is enough, and the other end sees it.
		if (!this.wire || this.wire.gone) return process.exit(code);
		this.wire.send({ t: "cancel" });
		// It holds nothing open: with the job confirmed gone, send ends at once.
		setTimeout(() => process.exit(code), STOP_WAIT * second()).unref();
	}

	/** The seconds `heavy` had waited when it said `run`. */
	async run(wire: Wire): Promise<number | undefined> {
		while (!this.#answers.length && !wire.gone) {
			const lost = () => this.#wake?.();
			wire.stop.signal.addEventListener("abort", lost, { once: true });
			await new Promise<void>((resolve) => (this.#wake = resolve));
			wire.stop.signal.removeEventListener("abort", lost);
		}
		return this.#answers.shift();
	}

	done() {
		this.cancelled ??= 0;
		this.#input.destroy();
	}
}

/** A `skip` from the other end, or its silence, as one. */
function expect(message: Message | undefined, type: string, errors: () => string): Message {
	if (message?.t === type) return message;
	if (message?.t === "skip") throw new Skip(String(message.reason), /^(missing|install failed)/.test(String(message.reason)) ? LATER : SOON);
	throw new Skip(`connection lost${errors() ? `: ${errors()}` : ""}`);
}

/**
 * One connection to the other end, until the job has run there (its exit code), was lost (0) or could not be sent for
 * now (a `Skip`).
 */
async function session(job: Job, caller: Caller): Promise<number> {
	const options = connect(job.host);
	// A group of its own: what stops `heavy`'s group must not cut the line the stop goes over.
	const child: ChildProcess = spawn(ssh(), [...options, job.host, REMOTE], { env: sshEnv(), stdio: ["pipe", "pipe", "pipe"], detached: true });
	child.on("error", () => {});
	let stderr = "";
	child.stderr!.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
	const errors = () => lastLine(stderr);
	const wire = new Wire(child.stdout!, child.stdin!);
	let copy: Snapshot | undefined;
	try {
		const hello = await wire.message();
		if (!hello) {
			await sleep(100); // its complaint may come after its end of the connection
			throw new Skip(`no answer from heavy-away there: ${errors()}`, LATER);
		}
		if (hello.v !== PROTOCOL) throw new Skip("another version of heavy-away there", LATER);
		const id = `${Date.now()}-${process.pid}-${randomBytes(4).toString("hex")}`;
		const env = Object.fromEntries(ENV.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])));
		wire.send({ t: "job", repo: job.repo, argv: job.argv, sub: relative(job.root, job.cwd), root: job.root, size: job.size, env, id });
		const repo = String(expect(await wire.message(), "repo", errors).path);

		for (;;) {
			wire.send({ t: "wait" });
			expect(await wire.message(), "room", errors);
			const from = Date.now();
			copy = await snapshot(job.root);
			await push(job, copy, `${job.host}:${repo}`, options, id);
			copy.dispose();
			wire.send({ t: "code", commit: copy.commit });
			const answer = await wire.message();
			if (answer?.t === "full") continue;
			expect(answer, "ready", errors);
			const copySeconds = Math.max(0.001, (Date.now() - from) / 1000);
			say("ready");
			const waited = await caller.run(wire);
			if (waited === undefined) throw new Skip("connection lost");
			const asked = Date.now();
			caller.wire = wire;
			wire.send({ t: "run" });
			let first = await wire.message();
			if (caller.cancelled !== undefined) {
				// `started` may be on its way while the job there is still being stopped.
				while (first && first.t !== "stopped") first = await wire.message();
				return caller.cancelled;
			}
			if (first?.t !== "started") {
				caller.wire = undefined;
				say("full");
				if (first?.t === "full") continue;
				expect(first, "started", errors);
			}
			say(`started ${job.host} ${copySeconds.toFixed(1)}`);
			const began = Date.now();
			const waitedS = waited + (began - asked) / 1000;
			let path: string | undefined;
			for (let frame = await wire.next(); frame; frame = await wire.next()) {
				if (frame.type === "o") process.stdout.write(frame.body);
				else if (frame.type === "e") process.stderr.write(frame.body);
				else if (frame.type === "r") {
					if (path !== undefined && caller.cancelled === undefined) writeResult(job, path, frame.body);
					path = undefined;
				} else if (frame.message.t === "file") path = String(frame.message.path);
				else if (frame.message.t === "stopped") return caller.cancelled ?? 0;
				else if (frame.message.t === "done") {
					const code = Number(frame.message.code);
					if (frame.message.record) record(job, { ...(frame.message.record as object), waited_s: Math.round(waitedS * 1000) / 1000, copy_s: copySeconds });
					say(`done ${code}`);
					return code;
				} else if (frame.message.t === "skip") break;
			}
			if (caller.cancelled !== undefined) return caller.cancelled;
			record(job, {
				start: new Date(began).toISOString(),
				run_s: (Date.now() - began) / 1000,
				waited_s: Math.round(waitedS * 1000) / 1000,
				exit: null,
				cores: null,
				cores_peak: null,
				mem_bytes: null,
				size: job.size,
				held_back: null,
				copy_s: copySeconds,
			});
			say(`lost ${job.host}`);
			return 0;
		}
	} finally {
		copy?.dispose();
		caller.wire = undefined;
		wire.close();
		child.stdin!.end();
		child.stdout!.destroy();
		child.stderr!.destroy();
		child.kill();
		child.unref();
	}
}

/** Only what the other side lacks travels. */
async function push(job: Job, copy: Snapshot, to: string, options: string[], id: string) {
	const command = [ssh(), ...options].map(quote).join(" ");
	const { GIT_INDEX_FILE: _, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES } = copy.env;
	const env = { ...sshEnv(), GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_SSH_COMMAND: command, GIT_SSH_VARIANT: "ssh" };
	const refs = [`+${copy.commit}:refs/heavy/${id}`, ...(copy.branch ? [`+${copy.branch}:${copy.branch}`] : [])];
	await git(job.root, ["push", "--quiet", "--no-verify", "--no-follow-tags", "--no-signed", to, ...refs], env).catch((error: { stderr?: string; message: string }) => {
		throw new Skip(`the code could not be copied: ${lastLine(error.stderr ?? error.message)}`);
	});
}

async function send(size: Size, repo: string, argv: string[]) {
	// First: from here every way out is `process.exit` or the end of this function, and both remove the snapshot.
	const caller = new Caller();
	let job: Job;
	try {
		job = await movable(size, repo, argv);
	} catch (error) {
		say(`no ${error instanceof Stays ? error.message : `it could not be looked at: ${(error as Error).message}`}`);
		caller.done();
		return;
	}
	const told = new Set<string>();
	for (;;) {
		try {
			process.exitCode = await session(job, caller);
			break;
		} catch (error) {
			if (error instanceof Stays) {
				say(`no ${error.message}`);
				break;
			}
			const reason = (error as Error).message.replaceAll("\n", " ");
			if (!told.has(reason)) say(`skip ${job.host} ${reason}`);
			told.add(reason);
			await sleep((error instanceof Skip ? error.later : SOON) * second());
		}
	}
	caller.done();
}

const USAGE = "usage: heavy-away.ts send --size <S|M|L|XL|XXL> --repo <owner/name> -- <cmd> <args…> | serve";

async function main([command, ...args]: string[]) {
	const end = args.indexOf("--");
	const flags = new Map<string, string>();
	for (let i = 0; i < end; i += 2) flags.set(args[i]!, args[i + 1]!);
	const size = flags.get("--size");
	const repo = flags.get("--repo");
	const argv = args.slice(end + 1);
	if (command === "serve" && !args.length) return serve();
	if (command === "send" && end >= 0 && isSize(size) && repo !== undefined && argv.length) return send(size, repo, argv);
	console.error(USAGE);
	process.exitCode = 2;
}

await main(process.argv.slice(2));
