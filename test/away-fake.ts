/**
 * Two machines in temp folders for `heavy-away.ts`: `here` with a throwaway checkout, `there` with its own HOME and XDG
 * folders, a stub `heavy` that does `--now <file>`, and a fake ssh (HEAVY_AWAY_SSH) that runs the command on this
 * machine as `there`. No real ssh, no real queue.
 */
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { removeCoverage } from "./coverage.ts";
export { alive } from "./coverage.ts";

export const PIBBI = join(import.meta.dirname, "..");
const SEND = join(PIBBI, "scripts", "heavy-away.ts");
const NODE = dirname(process.execPath);

/** Whether this machine can make a systemd user scope; without one only the process tree is stopped. */
export const SCOPES = spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"]).status === 0;

export function write(file: string, content: string, mode?: number) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
	if (mode) chmodSync(file, mode);
}

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

const STUB_HEAVY = `#!/bin/bash
[[ $1 == --now ]] || exit 64
file=$2; shift 2
size=
[[ \${1:-} == --size ]] && { size=$2; shift 2; }
echo "size=$size cmd=$*" >> "$HOME/heavy.log"
[[ -e $HOME/broken ]] && { echo "heavy: No space left on device" >&2; exit 1; }
[[ -e $HOME/full ]] && { echo "heavy: no room" >&2; exit 75; }
export HEAVY_SLOT=1
unit=
[[ -e $HOME/scope ]] && unit=heavy-away-test-$$-$RANDOM.scope
echo "$unit" > "$file"
if [[ -n $unit ]]; then systemd-run --user --scope --quiet --collect --unit="$unit" -- "$@"; else "$@"; fi
rc=$?
printf '{"start":"2026-12-23T00:00:00.000+01:00","run_s":61,"waited_s":0,"exit":%s,"repo":null,"cwd":"%s","cmd":["npm","run","test"],"cores":1,"mem_bytes":1,"size":"%s","held_back":null}\\n' "$rc" "$PWD" "$size" >> "$file"
exit $rc
`;

export interface Sent {
	child: ChildProcess;
	/** What it said on descriptor 3. */
	messages: string[];
	stdout: string;
	stderr: string;
	/** Resolves with the exit code, or the signal's name. */
	ended: Promise<number | string>;
	/** Waits for a message starting with `start`, or for `test` to be true. */
	until(what: string | (() => boolean)): Promise<string>;
	answer(line: string): void;
	/** Closes descriptor 4, as a `heavy` that is gone does. */
	hangUp(): void;
}

export interface SendOptions {
	size?: string;
	repo?: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	/** Answers `ready` with `run 0`; default true. */
	run?: boolean;
}

export function machines(t: TestContext, { away = "there" as string | null, unit = 100, files = {} as Record<string, string>, repo = "daveHylde/Pibbi" } = {}) {
	const base = mkdtempSync(join(tmpdir(), "aw-"));
	const here = join(base, "here");
	const there = join(base, "there");
	const checkout = join(here, "checkout");
	const children: ChildProcess[] = [];
	t.after(async () => {
		const killed = children.filter((child) => child.exitCode === null && child.signalCode === null);
		await Promise.all(killed.map(async (child) => {
			const closed = new Promise((resolve) => child.once("close", resolve));
			child.kill("SIGKILL");
			await closed;
			if (child.pid !== undefined) removeCoverage(child.pid);
		}));
		// Their other ends see the pipes close and stop the jobs.
		await new Promise((resolve) => setTimeout(resolve, 300));
		rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	});

	const numbers = { heavy: 2 };
	const room = { cores: 16, memoryGb: 32, small: { cores: 4, memoryGb: 4 } };
	const machineFile = (file: string, extra: object) => write(file, JSON.stringify({ ...numbers, ...extra }));
	machineFile(join(here, "machine.json"), away === null ? {} : { away });
	machineFile(join(there, "machine.json"), { room });

	mkdirSync(join(here, "run"), { recursive: true });
	mkdirSync(join(there, "run"), { recursive: true });
	mkdirSync(join(there, "heavy"), { recursive: true });
	for (let i = 1; i <= 8; i++) write(join(there, "heavy", `slot.${i}`), "");
	mkdirSync(join(there, ".pi/agent/git/github.com/daveHylde"), { recursive: true });
	symlinkSync(PIBBI, join(there, ".pi/agent/git/github.com/daveHylde/Pibbi"));
	write(join(there, "bin", "heavy"), STUB_HEAVY, 0o755);
	write(join(there, ".profile"), `export PATH=${there}/bin:${NODE}:$PATH\n`);
	write(join(there, ".npmrc"), "update-notifier=false\n");

	const remote: Record<string, string> = {
		HOME: there,
		PATH: `${there}/bin:${NODE}:/usr/bin:/bin`,
		XDG_CACHE_HOME: join(there, "cache"),
		XDG_CONFIG_HOME: join(there, "config"),
		XDG_STATE_HOME: join(there, "state"),
		XDG_RUNTIME_DIR: join(there, "run"),
		SLOTS_MACHINE_FILE: join(there, "machine.json"),
		SLOTS_HEAVY_DIR: join(there, "heavy"),
		HEAVY_AWAY_SECOND_MS: String(unit),
		DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus`,
		...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
	};
	// `systemd-run --user` finds the user's systemd under the runtime directory.
	if (SCOPES) symlinkSync(`/run/user/${process.getuid!()}/systemd`, join(remote.XDG_RUNTIME_DIR, "systemd"));
	write(
		join(base, "ssh"),
		`#!/bin/bash
base='${base}'
printf '%q ' "$@" >> "$base/ssh.log"; echo >> "$base/ssh.log"
env > "$base/ssh.env"
master= check=
while [[ $1 == -* ]]; do
  case $1 in
    -o) shift 2 ;;
    -O) check=1; shift 2 ;;
    -*N*) master=1; shift ;;
    *) shift ;;
  esac
done
host=$1; shift
if [[ -n $check ]]; then [[ -e $base/master ]]; exit; fi
[[ -e $base/unreachable ]] && { echo "ssh: connect to host $host: No route to host" >&2; exit 255; }
if [[ -n $master ]]; then echo "$host" >> "$base/connections"; : > "$base/master"; exit 0; fi
[[ -e $base/master ]] || exit 255
cd '${there}'
serve() { exec env -i ${Object.entries(remote).map(([k, v]) => `${k}='${v}'`).join(" ")} bash -c "$*"; }
[[ $* == *heavy-away.ts* ]] || serve "$@"
# As with ssh, a signal here does not reach the command there: it sees its input end.
serve "$@" <&0 &
echo $! >> "$base/serve.pids"
wait $!
`,
		0o755,
	);

	mkdirSync(checkout, { recursive: true });
	git(checkout, "init", "-q");
	const committed: Record<string, string> = { "package.json": '{"scripts":{"test":"node job.js"}}', "job.js": "console.log('ran')", ".gitignore": "ignored*\nnode_modules\ncoverage\n", ...files };
	for (const [name, content] of Object.entries(committed)) write(join(checkout, name), content);
	git(checkout, "add", "-A");
	git(checkout, "commit", "-qm", "first");
	git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
	git(checkout, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");

	const env: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: here,
		XDG_CONFIG_HOME: join(here, "config"),
		XDG_STATE_HOME: join(here, "state"),
		XDG_RUNTIME_DIR: join(here, "run"),
		SLOTS_MACHINE_FILE: join(here, "machine.json"),
		HEAVY_AWAY_SSH: join(base, "ssh"),
		HEAVY_AWAY_SECOND_MS: String(unit),
		...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
	};

	/** The job of `npm run test`: a module that may use `fs`, `path` and `base`. */
	const job = (code: string) => write(join(checkout, "job.js"), `const fs = require("fs"), path = require("path"), cp = require("child_process"), base = ${JSON.stringify(base)};\n${code}\n`);

	function send(command = "npm run test", { size = "S", repo: name = repo, cwd = checkout, env: more = {}, run = true }: SendOptions = {}): Sent {
		const child = spawn(process.execPath, ["--experimental-strip-types", SEND, "send", "--size", size, "--repo", name, "--", ...command.split(" ")], {
			cwd,
			env: { ...env, ...more },
			stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
		});
		children.push(child);
		const waiting: (() => void)[] = [];
		const poke = () => waiting.splice(0).forEach((check) => check());
		const sent: Sent = {
			child,
			messages: [],
			stdout: "",
			stderr: "",
			ended: new Promise((resolve) => child.on("close", (code, signal) => resolve(code ?? signal!))),
			answer: (line) => (child.stdio[4] as NodeJS.WritableStream).write(`${line}\n`),
			hangUp: () => void (child.stdio[4] as NodeJS.WritableStream).end(),
			until(what) {
				return new Promise((resolve, reject) => {
					const found = () => (typeof what === "string" ? sent.messages.find((m) => m === what || m.startsWith(`${what} `)) : what() ? "" : undefined);
					const limit = setTimeout(() => {
						clearInterval(every);
						reject(new Error(`never ${what}; said ${JSON.stringify(sent.messages)}, stderr ${sent.stderr}`));
					}, 30_000);
					const every = setInterval(() => check(), 50);
					function check() {
						const hit = found();
						if (hit === undefined) return;
						clearTimeout(limit);
						clearInterval(every);
						resolve(hit);
					}
					waiting.push(check);
					check();
				});
			},
		};
		(child.stdio[4] as NodeJS.WritableStream).on("error", () => {});
		let line = "";
		(child.stdio[3] as NodeJS.ReadableStream).on("data", (chunk) => {
			line += chunk;
			const lines = line.split("\n");
			line = lines.pop()!;
			for (const message of lines) {
				sent.messages.push(message);
				if (message === "ready" && run) sent.answer("run 0");
			}
			poke();
		});
		child.stdout!.on("data", (chunk) => ((sent.stdout += chunk), poke()));
		child.stderr!.on("data", (chunk) => ((sent.stderr += chunk), poke()));
		return sent;
	}

	/** Sends the job and waits for its end. */
	async function run(command?: string, options?: SendOptions) {
		const sent = send(command, options);
		const code = await sent.ended;
		return { ...sent, code, messages: sent.messages, stdout: sent.stdout, stderr: sent.stderr };
	}

	const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
	return { base, here, there, checkout, env, send, run, job, read, cache: join(there, "cache", "heavy-away", repo.replace("/", "_")), log: (name: string) => read(join(there, name)) };
}

export function succeeded(sent: { code: number | string; stderr: string; messages: string[] }) {
	assert.equal(sent.code, 0, `${sent.messages.join(" | ")}\n${sent.stderr}`);
	assert.ok(sent.messages.includes("done 0"), sent.messages.join(" | "));
}

/**
 * Puts another `serve` there, which speaks the frames itself: room and ready at once, then `run` on the caller's `run` and
 * `cancel` on its cancel, both bodies of code with `wire`, `fs` and `base`.
 */
export function fakeServe(m: { base: string; there: string }, { run = "", cancel = "" }) {
	const other = join(m.there, "other");
	const repo = join(m.there, "fake.git");
	write(
		join(other, "scripts", "heavy-away.ts"),
		`import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { Wire } from ${JSON.stringify(join(PIBBI, "scripts", "away-wire.ts"))};
const base = ${JSON.stringify(m.base)}, repo = ${JSON.stringify(repo)};
const wire = new Wire(process.stdin, process.stdout);
for (let message; (message = await wire.message()); ) {
	if (message.t === "job") {
		execFileSync("git", ["init", "-q", "--bare", repo]);
		wire.send({ t: "repo", path: repo });
	} else if (message.t === "wait") wire.send({ t: "room" });
	else if (message.t === "code") wire.send({ t: "ready" });
	else if (message.t === "run") { ${run} }
	else if (message.t === "cancel") { ${cancel} }
}
`,
	);
	const pibbi = join(m.there, ".pi/agent/git/github.com/daveHylde/Pibbi");
	rmSync(pibbi);
	symlinkSync(other, pibbi);
}
