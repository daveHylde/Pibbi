/**
 * A throwaway Gitea in Docker for one test file:
 *
 *   const gitea = noDocker ? undefined : await startGitea();   // in before()
 *   await gitea?.stop();                                        // in after()
 *
 * with `{ skip: noDocker }` on its tests. It runs on a port Docker picks, under `heavy --max S` where there is a `heavy`, with two
 * accounts (`tester`, an admin, and `reviewer`) logged in with a pinned tea in a temporary config, never the user's.
 * `await gitea.runner()` adds an Actions runner for `runs-on: ubuntu-latest`, in a container of its own.
 * The containers, their volumes and the config are removed by a process of its own as soon as this one is gone, so a failed,
 * stopped or killed run leaves nothing behind either.
 */
import { spawn, spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";
import { HEAVY_REFUSAL, outsideHeavy } from "../scripts/lib/find-heavy.ts";

if (outsideHeavy()) {
	console.error(`gitea: ${HEAVY_REFUSAL}`);
	process.exit(1);
}

export const IMAGE = "gitea/gitea:28.5.0";
const RUNNER_IMAGE = "gitea/runner:6.2.1";
/** What the Gitea says its SSH address is: another host and port than its web address. */
export const SSH_HOST = "git.ssh.test";
export const SSH_PORT = 2222;
const TEA_VERSION = "0.16.0";
const TEA_SHA256: Record<string, string> = {
	"linux-amd64": "9c142c8a0b31485eea2387031c1c404f12b7141075eb4ffbd7ced49441590636",
	"linux-arm64": "0e14a036322eeb1fc55e266acafeb8490e523ed99f9232034ae74861e2339879",
	"darwin-amd64": "792fd7866a79ebb74d6cdbc01af0d8263e1814a0354911cf1e210fbec16f5bfb",
	"darwin-arm64": "f7f70f57dac1616d17edc0d010469648222642bf3462e09c05bca26b38f3dfdb",
};
const USERS = ["tester", "reviewer"] as const;
export type User = (typeof USERS)[number];

// The real home: docker's contexts and heavy's log live there, and the sandbox points HOME elsewhere.
const HOME = os.userInfo().homedir;
const hostEnv = () => ({ ...process.env, HOME });

// No wait is without a limit: a test run that hangs says nothing, one that fails names what it waited for.
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** `spawnSync` that fails, naming `what`, instead of waiting longer than `ms`. */
function bounded(what: string, ms: number, command: string, args: string[], options: SpawnSyncOptions = {}) {
	const done = spawnSync(command, args, { encoding: "utf8", ...options, timeout: ms, killSignal: "SIGKILL" });
	if ((done.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw new Error(`${what} did not finish within ${ms / SECOND} s`);
	return done as SpawnSyncReturns<string>;
}

/** `waited`, or a failure naming `what` after `ms`. */
async function within<T>(what: string, ms: number, waited: Promise<T>): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`${what} did not finish within ${ms / SECOND} s`)), ms)));
	try {
		return await Promise.race([waited, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** `fetch` with a limit on the whole answer. */
const request = (url: string, ms: number, init: RequestInit = {}) =>
	fetch(url, { ...init, signal: AbortSignal.timeout(ms) }).catch((error: Error) => {
		throw new Error(`${init.method ?? "GET"} ${url}: ${error.name === "TimeoutError" ? `no answer within ${ms / SECOND} s` : (error.cause ?? error.message)}`);
	});
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bin");

/** Why the Docker tests are skipped, or false. CI never skips them. */
export const noDocker: string | false =
	process.env.CI || spawnSync("docker", ["version"], { env: hostEnv(), stdio: "ignore", timeout: 30_000 }).status === 0
		? false
		: "skipped: no Docker here";
if (noDocker) process.stderr.write(`Gitea tests ${noDocker}\n`);

export interface Gitea {
	/** The web address, `http://127.0.0.1:<port>`. */
	url: string;
	container: string;
	volume: string;
	/** The directory of the temporary tea config. */
	config: string;
	/** For `forge` and `tea`: the temporary config, the pinned tea and `forge` on PATH, the login names are the user names. */
	env: Record<string, string>;
	tokens: Record<User, string>;
	/** An API request as `user`; throws on an HTTP error. */
	api<T = any>(method: string, apiPath: string, body?: unknown, user?: User): Promise<T>;
	/** A new repository of tester's, and a local git directory whose origin is `remote` (its HTTP URL without one). */
	repo(name: string, remote?: (url: string) => string): Promise<string>;
	/** Registers a runner; its jobs run inside its own container, which shares the Gitea's network. */
	runner(): Promise<void>;
	stop(): Promise<void>;
}

/** The pinned tea, downloaded once per machine and checked against its checksum. */
async function tea(): Promise<string> {
	const platform = `${process.platform}-${process.arch === "x64" ? "amd64" : process.arch}`;
	const sum = TEA_SHA256[platform];
	if (!sum) throw new Error(`no pinned tea for ${platform}`);
	const dir = path.join(HOME, ".cache/pibbi-test", `tea-${TEA_VERSION}-${platform}`);
	const file = path.join(dir, "tea");
	const matches = (data: Buffer) => createHash("sha256").update(data).digest("hex") === sum;
	if (fs.existsSync(file) && matches(fs.readFileSync(file))) return dir;
	const response = await request(`https://dl.gitea.com/tea/${TEA_VERSION}/tea-${TEA_VERSION}-${platform}`, 2 * MINUTE);
	const data = Buffer.from(await response.arrayBuffer());
	if (!response.ok || !matches(data)) throw new Error(`tea ${TEA_VERSION}: HTTP ${response.status}, or not the pinned checksum`);
	fs.mkdirSync(dir, { recursive: true });
	// Renamed into place: test files download side by side.
	const part = `${file}.${process.pid}`;
	fs.writeFileSync(part, data, { mode: 0o755 });
	fs.renameSync(part, file);
	return dir;
}

/**
 * Removes the container, its volume and `config` once its stdin ends, which this process's death does too. It reads the pid
 * of the starting command first, so that one still waiting for a heavy slot is stopped. Without a `done` the container may
 * still be on its way, so it looks again.
 */
const REAPER = `read -r pid; read -r done
[ "$done" = done ] || kill "$pid" 2>/dev/null
docker rm -f -v "$1-runner" "$1" >/dev/null 2>&1
[ "$done" = done ] || { sleep 5; docker rm -f -v "$1-runner" "$1" >/dev/null 2>&1; }
rm -rf "$2"`;

const docker = (...args: string[]) => bounded(`docker ${args.slice(0, 2).join(" ")}`, MINUTE, "docker", args, { env: hostEnv() });

/** Pulled before the start, so that the wait for the container is not the wait for its image. */
function pull(image: string): void {
	if (docker("image", "inspect", image).status === 0) return;
	const done = bounded(`docker pull ${image}`, 10 * MINUTE, "docker", ["pull", "-q", image], { env: hostEnv() });
	if (done.status !== 0) throw new Error(`docker pull ${image}: ${done.stderr}`);
}

export async function startGitea(): Promise<Gitea> {
	const teaDir = await tea();
	pull(IMAGE);
	const container = `pibbi-test-gitea-${process.pid}-${randomBytes(4).toString("hex")}`;
	const config = tmpDir("tea-");

	// Detached and with PATH alone: a Ctrl-C for the test run, or the sandbox's clean-up, must not take it along.
	const reaper = spawn("sh", ["-c", REAPER, "reaper", container, config], {
		detached: true,
		stdio: ["pipe", "ignore", "ignore"],
		// The same daemon as the run's docker: a context lives under the real home.
		env: Object.fromEntries(Object.entries(hostEnv()).filter(([k]) => ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT"].includes(k))),
	});
	const reaped = new Promise((done) => reaper.on("close", done));
	reaper.unref();
	(reaper.stdin as unknown as { unref(): void }).unref();

	const settings = {
		security__INSTALL_LOCK: "true",
		database__DB_TYPE: "sqlite3",
		server__SSH_DOMAIN: SSH_HOST,
		server__SSH_PORT: String(SSH_PORT),
	};
	// Attached, so that heavy's slot is held for as long as the Gitea runs. Under an outer heavy it passes straight through.
	// An S whatever the records say: heavy does not see what runs in the container, and a test file waits for each one.
	const run = [
		"docker", "run", "--name", container, "-p", "127.0.0.1::3000",
		...Object.entries(settings).flatMap(([k, v]) => ["-e", `GITEA__${k}=${v}`]),
		IMAGE,
	];
	const heavy = bounded("command -v heavy", MINUTE, "sh", ["-c", "command -v heavy"], { stdio: "ignore" }).status === 0;
	const [command, ...args] = heavy ? ["heavy", "--max", "S", ...run] : run;
	const server = spawn(command, args, { env: hostEnv(), stdio: ["ignore", "ignore", "pipe"] });
	reaper.stdin!.write(`${server.pid}\n`);
	let stderr = "";
	server.stderr!.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
	let ended = false;
	const exited = new Promise<void>((done) => server.on("close", () => ((ended = true), done())));
	server.unref();
	(server.stderr as unknown as { unref(): void }).unref();

	const stop = async () => {
		reaper.ref();
		reaper.stdin!.end("done\n");
		await within(`removing the container ${container}`, 2 * MINUTE, reaped);
		server.ref();
		await within(`the end of docker run for ${container}`, MINUTE, exited);
	};
	const exec = (...args: string[]) => {
		const done = docker("exec", "-u", "git", container, "gitea", ...args);
		if (done.status !== 0) throw new Error(`gitea ${args.slice(0, 3).join(" ")}: ${done.stderr}`);
		return done.stdout.trim();
	};

	// The wait for a heavy slot comes first; the two minutes start once the container is there.
	let port = "";
	const slot = heavy && !process.env.HEAVY_SLOT ? 60 * MINUTE : 2 * MINUTE;
	let deadline = Date.now() + slot;
	for (;;) {
		if (ended || Date.now() > deadline) {
			const logs = docker("logs", "--tail", "20", container).stdout;
			await stop();
			throw new Error(`Gitea did not start${ended ? "" : port ? ": no answer within 120 s of its container" : `: no container within ${slot / SECOND} s (heavy slot, docker run)`}:\n${stderr}\n${logs}`);
		}
		port = /:(\d+)\s*$/m.exec(docker("port", container, "3000").stdout ?? "")?.[1] ?? "";
		if (port) {
			deadline = Math.min(deadline, Date.now() + 120_000);
			if (await request(`http://127.0.0.1:${port}/api/v1/version`, 5 * SECOND).then((r) => r.ok, () => false)) break;
		}
		await new Promise((r) => setTimeout(r, 300));
	}
	const url = `http://127.0.0.1:${port}`;
	const volume = docker("inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}', container).stdout.trim();

	const env: Record<string, string> = {
		PATH: [BIN, teaDir, process.env.PATH].join(path.delimiter),
		HOME: config,
		XDG_CONFIG_HOME: config,
		GIT_CONFIG_NOSYSTEM: "1",
		...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
	};
	const tokens = {} as Record<User, string>;
	for (const user of USERS) {
		exec("admin", "user", "create", "--username", user, "--password", randomBytes(12).toString("hex"), "--email", `${user}@example.com`, "--must-change-password=false", ...(user === "tester" ? ["--admin"] : []));
		tokens[user] = exec("admin", "user", "generate-access-token", "--username", user, "--token-name", "test", "--scopes", "all", "--raw");
		// The token goes in the environment, not the arguments.
		const login = bounded(`tea login add ${user}`, MINUTE, "tea", ["login", "add", "--name", user, "--url", url], { env: { ...env, GITEA_SERVER_TOKEN: tokens[user] } });
		if (login.status !== 0) throw new Error(`tea login add ${user}: ${login.stderr}`);
	}

	const api = async <T>(method: string, apiPath: string, body?: unknown, user: User = "tester"): Promise<T> => {
		const response = await request(`${url}/api/v1${apiPath}`, MINUTE, {
			method,
			headers: { Authorization: `token ${tokens[user]}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		if (!response.ok) throw new Error(`${method} ${apiPath}: HTTP ${response.status} ${text}`);
		return (text ? JSON.parse(text) : undefined) as T;
	};

	const repo = async (name: string, remote: (url: string) => string = (u) => `${u}/tester/${name}.git`) => {
		await api("POST", "/user/repos", { name, auto_init: true });
		const dir = tmpDir(`${name}-`);
		for (const args of [["init", "-q"], ["remote", "add", "origin", remote(url)]]) bounded(`git ${args[0]}`, MINUTE, "git", args, { cwd: dir, env });
		return dir;
	};

	const runner = async () => {
		pull(RUNNER_IMAGE);
		// The token goes in the environment, not the arguments. No Docker socket: the jobs run in the runner's container.
		const started = bounded(
			"docker run of the Gitea runner",
			MINUTE,
			"docker",
			["run", "-d", "--name", `${container}-runner`, "--network", `container:${container}`, "-e", "GITEA_INSTANCE_URL=http://localhost:3000", "-e", "GITEA_RUNNER_REGISTRATION_TOKEN", "-e", "GITEA_RUNNER_LABELS=ubuntu-latest:host", RUNNER_IMAGE],
			{ env: { ...hostEnv(), GITEA_RUNNER_REGISTRATION_TOKEN: exec("actions", "generate-runner-token") } },
		);
		if (started.status !== 0) throw new Error(`the Gitea runner did not start: ${started.stderr}`);
		for (const limit = Date.now() + 2 * MINUTE; !/declare successfully|runner: .* declared/i.test(docker("logs", `${container}-runner`).stderr); ) {
			if (Date.now() > limit) throw new Error(`the Gitea runner did not register within 120 s:\n${docker("logs", "--tail", "20", `${container}-runner`).stderr}`);
			await new Promise((r) => setTimeout(r, 300));
		}
	};

	return { url, container, volume, config, env, tokens, api, repo, runner, stop };
}
