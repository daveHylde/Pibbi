/**
 * command-cap — each bash command runs in a systemd user scope of its own with a **cap** on processes and memory
 * (#760). A command that reaches it is stopped with everything it started, and its result says so; one left in the
 * background that is stopped after its call returned sends its session a message instead (#761). Only this module
 * knows about systemd: callers take `cappedBashOperations` as Pi's `BashOperations`, or, where they spawn their own
 * processes, `scopedSpawn` (#762: group-exec.ts, wizard/cap-run.ts).
 *
 * Pi's own exec still runs the command, so output, exit code, timeout, abort and idle-pipe waiting stay Pi's. Its shell
 * `exec`s `systemd-run`, so the pid Pi spawned stays the leader of the process group it kills. The scope's first shell
 * prints a mark with its cgroup before the command: no mark, nothing ran, and the command runs as without a cap.
 *
 * Importing it gives every session's plain bash tool and `!` the cap, `isolated` subagents included: they load no
 * extensions, but share `AgentSession` with the session that started them.
 *
 * While a command runs it also watches /tmp, a tmpfs (#797): at 90% of its space or files, a command that made most of
 * its recent growth and a quarter of the room there was, as the memory.stat of its scope and heavy jobs tells, is
 * stopped; with no such command the sessions of those running are warned.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statfsSync, watch, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { AgentSession, type BashOperations, createBashToolDefinition, createLocalBashOperations, getAgentDir } from "@earendil-works/pi-coding-agent";
import { isDisposed } from "./send-when-idle.ts";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

interface Cap {
	/** Processes and threads. */
	tasks: number;
	memory: number;
	swap: number;
}

/** The tmpfs that is watched while commands run. */
interface Tmp {
	path: string;
	/** The share of its space, or of its files, at which it is full enough to act. */
	full: number;
	/** Between two looks, in ms. */
	period: number;
	statfs(path: string): { type: number; bsize: number; blocks: number; bfree: number; files: number; ffree: number };
}

interface Settings extends Cap {
	tmp?: Partial<Tmp>;
	slice: string;
	/** Stands for this process's cgroup path. */
	self?: string;
	/**
	 * Told what each of a session's commands used (#781, heavy-in-front.ts): its time, and the CPU time of its scope, read
	 * every `period` ms while it ran, so at most that much short. A `heavy` job has a scope of its own and is not in it.
	 */
	ran?: { period: number; tell(command: string, cwd: string, ms: number, cpuUs: number, session: object): void };
	/** What runs instead of a bash tool call's command (#781, heavy-in-front.ts). */
	rewrite?(command: string, session: object): string;
}

// The caps are fixed; only tests set others. On globalThis: pi loads every extension as its own module instance.
export const capSettings: Settings = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.command-cap")] ??= {
	tasks: 2048,
	memory: 12 * GB,
	swap: 2 * GB,
	slice: "agents.slice",
}) as Settings;

/** The session of each session manager: what a tool call knows of its session, across a reload too. */
const sessions: WeakMap<object, any> = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.command-cap.sessions")] ??= new WeakMap()) as WeakMap<object, any>;

/** The environments of the calls whose command was rewritten: a timeout of theirs says what it counted. */
const rewritten: WeakSet<object> = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.command-cap.rewritten")] ??= new WeakSet()) as WeakSet<object>;

const WAIT_NOTE = "\nheavy: the timeout counts any wait for a slot too (`heavy` was added to this command). Put `timeout` inside the command, before the test or build: `timeout 600 npm test`.\n";

/** The `spawnHook` of a session's bash tool, `marks` added to the environment. Only the tool's calls pass it, not `!`. */
export const bashSpawnHook = (sessionManager: object | undefined, marks?: NodeJS.ProcessEnv) => (spawn: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => {
	const session = sessionManager && sessions.get(sessionManager);
	const command = (session && capSettings.rewrite?.(spawn.command, session)) || spawn.command;
	const env = { ...spawn.env, ...marks };
	if (command !== spawn.command) rewritten.add(env);
	return { ...spawn, command, env };
};

/** In a unit's description, so that a later process can tell whether the one that reads why it failed still lives. */
const OWNER = "Pibbi command of process ";

/** A longer command does not fit in the environment variable that carries it to the scope. */
const MAX_COMMAND_BYTES = 131_000;

const TMPFS = 0x01021994;
/** What a tmpfs file adds to its writer's `slab_unreclaimable`, measured. */
const SLAB_PER_FILE = 730;
/** The looks that make up the recent past: 10 s. */
const WINDOW = 10;

/** Bytes and files. */
type Use = Record<"bytes" | "files", number>;
const RESOURCES = { bytes: "space", files: "files" } as const;

interface Filler {
	message: string | undefined;
	/** Whose command it is, where a session is to be warned. */
	owner?: { session: object; command: string };
	sample(tmp: Use): void;
	/** Whether this command is clearly what fills `resource`, of which /tmp has room for `total`. */
	fills(resource: keyof Use, total: number): boolean;
	stopFilling(message: string): void;
}

// One look for all of this process's scopes, whichever module instance made them.
const tmpWatch = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.command-cap.tmp")] ??= { scopes: new Set(), warned: new WeakSet(), quiet: 0, heavy: new Map() }) as {
	scopes: Set<Filler>;
	/** The sessions warned since /tmp was last well below full. */
	warned: WeakSet<object>;
	/** Looks left without a warning, after a stop: the stopped command's files are still there. */
	quiet: number;
	/** The unit each heavy job's scope is bound to, by its directory; empty until known, or with none. */
	heavy: Map<string, string>;
	poll?: ReturnType<typeof setInterval>;
};

const tmpSettings = (): Tmp => ({ path: "/tmp", full: 0.9, period: 1000, statfs: statfsSync, ...capSettings.tmp });

/** How full /tmp is, where it is a tmpfs. */
function readTmp(): { used: Use; total: Use } | undefined {
	const { path, statfs } = tmpSettings();
	try {
		const { type, bsize, blocks, bfree, files, ffree } = statfs(path);
		if (type !== TMPFS) return;
		return { used: { bytes: (blocks - bfree) * bsize, files: files - ffree }, total: { bytes: blocks * bsize, files } };
	} catch {
		// No such directory: nothing to watch.
	}
}

/** The directories of the heavy jobs that the command in scope `unit` started: each has a scope bound to it. */
function heavyJobs(unit: string, dir: string): string[] {
	const slice = join(dirname(dir), "agents-heavy.slice");
	let names: string[] = [];
	try {
		names = readdirSync(slice).filter((name) => name.endsWith(".scope"));
	} catch {
		// No heavy job runs.
	}
	const { heavy } = tmpWatch;
	const dirs = names.map((name) => join(slice, name));
	for (const known of heavy.keys()) if (!dirs.includes(known)) heavy.delete(known);
	for (const [i, job] of dirs.entries()) {
		if (heavy.has(job)) continue;
		heavy.set(job, "");
		void systemctl("show", names[i]!, "-pBindsTo", "--value").then((bound) => heavy.has(job) && heavy.set(job, bound.trim()));
	}
	return dirs.filter((job) => heavy.get(job) === unit);
}

/** Stops the command that fills /tmp, or warns the sessions of those running that it is nearly full. */
function lookAtTmp(): void {
	const tmp = readTmp();
	if (!tmp) return;
	const { full, path } = tmpSettings();
	const scopes = [...tmpWatch.scopes];
	for (const scope of scopes) scope.sample(tmp.used);
	const over = (share: number) => (["bytes", "files"] as const).filter((resource) => tmp.used[resource] / tmp.total[resource] >= share);
	const [resource] = over(full);
	const quiet = tmpWatch.quiet > 0;
	if (quiet) tmpWatch.quiet--;
	if (!resource) {
		if (!over(full - 0.05).length) tmpWatch.warned = new WeakSet();
		return;
	}
	const percent = `${Math.round(full * 100)}%`;
	for (const filled of over(full)) {
		const culprit = scopes.find((scope) => !scope.message && scope.fills(filled, tmp.total[filled]));
		if (!culprit) continue;
		culprit.stopFilling(`Stopped: the command was filling ${path}, which reached ${percent} of its ${RESOURCES[filled]}. All its processes were killed. Its files are still there: delete them.`);
		const session = culprit.owner && sessions.get(culprit.owner.session);
		if (session) tmpWatch.warned.add(session);
		tmpWatch.quiet = WINDOW;
	}
	if (quiet || tmpWatch.quiet) return;
	for (const { message, owner } of scopes) {
		const session = owner && sessions.get(owner.session);
		if (message || !session || tmpWatch.warned.has(session)) continue;
		tmpWatch.warned.add(session);
		void wake(
			session,
			`${path} is nearly full: over ${percent} of its ${RESOURCES[resource]} is in use. No running command is clearly what fills it, so none was stopped. Delete what is no longer needed there.\nRunning command: ${shorten(owner.command)}`,
		);
	}
}

// The scope's first shell. No single quotes: it is quoted with them. Descriptor `stderr` holds the command's, so what
// systemd-run says never reaches the output. The mark goes to descriptor `mark`; `run` then runs the command.
const inner = (stderr: number, mark: number, run: string[]) =>
	[
		`exec 2>&${stderr} ${stderr}>&-`,
		'echo "$_pibbi_oom" 2>/dev/null >/proc/self/oom_score_adj',
		"read -r _pibbi_cgroup </proc/self/cgroup",
		// Without the mark written the command must not run: it would run again.
		`printf "\\001%s %s\\n" "$_pibbi_mark" "\${_pibbi_cgroup#0::}" >&${mark} || exit 125`,
		'if [ -n "${_pibbi_bash_env+x}" ]; then export BASH_ENV="$_pibbi_bash_env"; fi',
		'if [ -n "${_pibbi_invocation+x}" ]; then export INVOCATION_ID="$_pibbi_invocation"; else unset INVOCATION_ID; fi',
		...run,
	].join("\n");
const UNSET = "unset _pibbi_cgroup _pibbi_oom _pibbi_mark _pibbi_bash_env _pibbi_invocation _pibbi_command";
// A bash command, taken from the environment; its mark is in the output.
const BASH_INNER = inner(3, 1, ['set -- "$_pibbi_command"', UNSET, 'exec "$0" -c "$1"']);

/** Above the session's and herdr's, so the kernel takes a command first. */
function oomScore(): number {
	const own = Number(readFileSync("/proc/self/oom_score_adj", "utf8"));
	return Math.min(1000, Math.max(500, own + 100));
}

/** The slice and scope to bind to, or nothing where this process makes no command scope. */
function place(): { bind?: string } | undefined {
	let own = capSettings.self;
	try {
		own ??= /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1];
	} catch {} // coverage-ignore: no /proc, so not Linux
	if (!own) return;
	const parts = own.split("/");
	// Inside a capped command its cap is shared. A heavy job has a scope and caps of its own.
	if (parts.some((part) => part === "agents-heavy.slice" || /^pibbi-cmd-[a-z0-9]+\.scope$/.test(part))) return;
	const last = parts.at(-1)!;
	return { bind: process.env.HERDR_PANE_ID && last.endsWith(".scope") ? last : undefined };
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The bash line that runs `script` in the scope, with `params` as its arguments. */
function scopeCommand(unit: string, cap: Cap, bind: string | undefined, stderr: number, script: string, params = ""): string {
	const properties = [`TasksMax=${cap.tasks}`, `MemoryMax=${cap.memory}`, `MemorySwapMax=${cap.swap}`, "OOMPolicy=kill"];
	if (bind) properties.push(`BindsTo=${bind}`, `After=${bind}`);
	const args = ["--user", "--scope", "--quiet", "--expand-environment=no", `--slice=${capSettings.slice}`, `--unit=${unit}`, `--description=${OWNER}${process.pid}`];
	for (const property of properties) args.push("-p", property);
	return `exec ${stderr}>&2; exec systemd-run ${args.map(quote).join(" ")} -- "$0" -c ${quote(script)} "$0"${params} 2>/dev/null`;
}

/** The scope one command is to get. */
function newScope() {
	const cap: Cap = { tasks: capSettings.tasks, memory: capSettings.memory, swap: capSettings.swap };
	const id = randomBytes(8).toString("hex");
	// Made right before the launch, so this is what /tmp held without the command.
	return { cap, id, unit: `pibbi-cmd-${id}.scope`, tmp: readTmp()?.used };
}

/** `source` for the shell that makes the scope, what must reach the command but not the shells before it set aside. */
function heldEnv(source: NodeJS.ProcessEnv, id: string): NodeJS.ProcessEnv {
	const { BASH_ENV, INVOCATION_ID, ...env } = source;
	Object.assign(env, { _pibbi_mark: id, _pibbi_oom: String(oomScore()) });
	if (BASH_ENV !== undefined) env._pibbi_bash_env = BASH_ENV;
	if (INVOCATION_ID !== undefined) env._pibbi_invocation = INVOCATION_ID;
	return env;
}

/** Takes what arrives until the mark: then the watch on the scope it names, and what else had arrived. */
function markReader({ cap, id, unit, tmp }: ReturnType<typeof newScope>) {
	const mark = `\x01${id} `;
	let held = Buffer.alloc(0);
	return (data: Buffer) => {
		held = Buffer.concat([held, data]);
		const start = held.indexOf(mark);
		const newline = start < 0 ? -1 : held.indexOf("\n", start);
		if (newline < 0) return;
		const scope = watchScope(unit, join("/sys/fs/cgroup", held.toString("utf8", start + mark.length, newline)), cap, tmp);
		return { scope, rest: Buffer.concat([held.subarray(0, start), held.subarray(newline + 1)]) };
	};
}

/** Pi's shell environment, for a caller that gives none. */
function shellEnv(): NodeJS.ProcessEnv {
	const bin = join(getAgentDir(), "bin");
	const path = process.env.PATH ?? "";
	return { ...process.env, PATH: path.split(delimiter).includes(bin) ? path : [bin, path].join(delimiter) };
}

const size = (bytes: number) => (bytes >= GB ? `${bytes / GB} GB` : `${bytes / MB} MB`);
const stopped = (limit: string) => `Stopped: the command reached its limit of ${limit}. All its processes were killed.`;
const MACHINE_FULL = "Stopped: the machine ran out of memory, so the system killed the command. All its processes were killed.";

const systemctl = (...args: string[]) =>
	new Promise<string>((resolve) => execFile("systemctl", ["--user", ...args], (_error, stdout) => resolve(stdout)));

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM"; // coverage-ignore: the number is another user's process now
	}
}

/**
 * Clears the failed units of processes that have exited: a command left in the background that ran out of memory after
 * its Pi was gone. A live process reads why its own failed, and clears it.
 */
async function sweep(): Promise<void> {
	const failed = await systemctl("list-units", "--state=failed", "--plain", "--no-legend", "--full", "pibbi-cmd-*.scope");
	const left = failed.split("\n").flatMap((line) => {
		const [, unit, pid] = new RegExp(`^\\s*(\\S+\\.scope)\\s.*${OWNER}(\\d+)`).exec(line) ?? [];
		return unit && !alive(Number(pid)) ? [unit] : [];
	});
	if (left.length) await systemctl("reset-failed", ...left);
}
let swept = false;

const shorten = (command: string) => (command.length > 500 ? `${command.slice(0, 500)} …` : command);

/**
 * Tells `session` of a command it has running, as that it was stopped: a turn of its own when idle, else at the working run's
 * next request. An idle subagent (subagents.ts marks its session) gets it without a turn, which nobody would see and a
 * resume would run into: it reads it when it goes on. A session that was disposed gets nothing.
 */
async function wake(session: any, content: string): Promise<void> {
	try {
		// A compaction outside a run: a turn started during it would be lost.
		if (!session.isStreaming) await session.waitForIdle();
		if (isDisposed(session)) return;
		// A working session needs `triggerTurn` too: without it Pi holds the message back until the turn has ended.
		const triggerTurn = session.isStreaming || !session.pibbiSubagent;
		await session.sendCustomMessage({ customType: "command-cap", content, display: true }, { triggerTurn, deliverAs: "steer" });
	} catch {} // coverage-ignore: a session with no model to start a turn with
}

/** Why the ended scope was killed for memory, if it was. Clears the failed unit that tells it. */
async function memoryStop(unit: string, cap: Cap, hitOwnMax: boolean): Promise<string | undefined> {
	let unitState: Record<string, string> = {};
	for (let tries = 0; tries < 50; tries++) {
		const shown = await systemctl("show", unit, "-pActiveState", "-pResult", "-pMemoryPeak");
		unitState = Object.fromEntries(shown.split("\n").map((line) => line.split("=")));
		if (unitState.ActiveState !== "active" && unitState.ActiveState !== "deactivating") break;
		// Holds the process: a bare Node one (cap-run.ts) would else exit 0 here, before it has told of the stop.
		await new Promise((resolve) => setTimeout(resolve, 100));
	} // coverage-ignore: left this way only by a scope that never ends
	if (unitState.Result !== "oom-kill") return;
	await systemctl("reset-failed", unit);
	// The kernel also kills a scope below its cap, when memory runs out elsewhere. Older systemd keeps no peak.
	const peak = Number(unitState.MemoryPeak);
	const own = Number.isFinite(peak) ? peak >= cap.memory * 0.99 : hitOwnMax;
	return own ? stopped(`${size(cap.memory)} of memory`) : MACHINE_FULL;
}

/**
 * Watches a command's scope until it is gone, which can be long after the call that made it: kills it when the kernel
 * refuses it a process, and reads why a scope that ran out of memory ended.
 */
function watchScope(unit: string, dir: string, cap: Cap, before: Use | undefined) {
	const watchers: ReturnType<typeof watch>[] = [];
	let done = false;
	let poll: ReturnType<typeof setInterval> | undefined;
	let memoryEvent = false;
	let hitOwnMax = false;
	let asked: Promise<void> | undefined;
	let end!: () => void;
	const gone = new Promise<void>((resolve) => (end = resolve));
	let tell!: (message: string) => void;
	const stoppedAtCap = new Promise<string>((resolve) => (tell = resolve));
	/** The first reason stands. */
	const stop = (message: string | undefined) => {
		if (!message || scope.message) return;
		scope.message = message;
		tell(message);
	};
	const read = (file: string, from = dir) => {
		try {
			return readFileSync(join(from, file), "utf8");
		} catch {
			return "";
		}
	};
	const kill = () => {
		try {
			writeFileSync(join(dir, "cgroup.kill"), "1");
		} catch {
			// Already gone.
		}
	};
	/** What the command and its heavy jobs hold in every tmpfs. The files are an estimate, right only as a difference. */
	const holds = (): Use => {
		const stats = [read("memory.stat"), ...heavyJobs(unit, dir).map((job) => read("memory.stat", job))];
		const sum = (name: string) => stats.reduce((all, stat) => all + Number(new RegExp(`^${name} (\\d+)`, "m").exec(stat)?.[1] ?? 0), 0);
		return { bytes: sum("shmem"), files: sum("slab_unreclaimable") / SLAB_PER_FILE };
	};
	// The first look is from before the launch: what the command writes until the watch is armed is its own too.
	const looks: { tmp: Use; own: Use }[] = before ? [{ tmp: before, own: { bytes: 0, files: 0 } }] : [];
	const scope = {
		owner: undefined as Filler["owner"],
		sample(tmp: Use) {
			looks.push({ tmp, own: holds() });
			if (looks.length > WINDOW + 1) looks.shift();
		},
		// Lately it made more than half of what /tmp grew, and that took a quarter of the room there was: a slow one gets
		// there as the room shrinks. `shmem` counts every tmpfs, so a command that grew far more than /tmp did wrote
		// elsewhere, as in /dev/shm: not clearly this one.
		fills(resource: keyof Use, total: number) {
			const first = looks[0]!;
			const last = looks.at(-1)!;
			const grown = last.tmp[resource] - first.tmp[resource];
			const made = last.own[resource] - first.own[resource];
			return made > grown / 2 && made < grown * 2 && made >= (total - first.tmp[resource]) / 4;
		},
		stopFilling(message: string) {
			stop(message);
			kill();
		},
		/** The CPU time of everything that has run in the scope, in µs; 0 once it is gone. */
		cpu: () => Number(/^usage_usec (\d+)/m.exec(read("cpu.stat"))?.[1] ?? 0),
		/** The message, once the command was stopped at its cap or for filling /tmp. */
		message: undefined as string | undefined,
		/** Resolves with `message` when there is one. */
		stopped: stoppedAtCap,
		gone,
		kill,
		/** Asks systemd why the gone scope ended. */
		ask: () => (asked ??= memoryStop(unit, cap, hitOwnMax).then(stop)),
		check,
	};
	function refuse() {
		stop(stopped(`${cap.tasks} processes and threads`));
		kill();
	}
	function check() {
		if (done) return;
		if (/^max [1-9]/m.test(read("pids.events"))) refuse();
		if (existsSync(dir) && !/^populated 0/m.test(read("cgroup.events"))) return;
		done = true;
		clearInterval(poll);
		tmpWatch.scopes.delete(scope);
		if (!tmpWatch.scopes.size) {
			clearInterval(tmpWatch.poll);
			tmpWatch.poll = undefined;
		}
		for (const watcher of watchers) watcher.close();
		end();
		// The notices come in no order, so the one of the memory may be still to come. The count is final in an empty
		// scope; where its file is gone too, systemd knows.
		const memory = read("memory.events");
		hitOwnMax ||= /^max [1-9]/m.test(memory);
		if (memoryEvent || !/^oom_kill 0$/m.test(memory)) void scope.ask();
	}
	for (const file of ["pids.events", "memory.events", "cgroup.events"]) {
		try {
			const watcher = watch(join(dir, file), (type) => {
				// "change" is the kernel's notice, "rename" the removal. A notice counts even when the file is already gone.
				if (type === "change" && file === "pids.events") refuse();
				if (type === "change" && file === "memory.events") {
					memoryEvent = true;
					hitOwnMax ||= /^max [1-9]/m.test(read(file));
				}
				check();
			});
			watcher.on("error", () => {});
			watcher.unref();
			watchers.push(watcher);
		} catch {
			// The scope ended before it could be watched, or the user's watches are used up. No memory event is seen then,
			// so ask systemd why it ended.
			memoryEvent = true;
		}
	}
	// A notice can fail to come: the kernel may remove a scope before it counts it empty, and then tells nobody. So the
	// scope is looked at on an interval too.
	poll = setInterval(() => {
		hitOwnMax ||= /^max [1-9]/m.test(read("memory.events"));
		check();
	}, 500).unref();
	tmpWatch.scopes.add(scope);
	tmpWatch.poll ??= setInterval(lookAtTmp, tmpSettings().period).unref();
	// A refusal before the watch was armed is in the file.
	check();
	return scope;
}

/**
 * Pi's local bash operations, each command in a capped scope where one can be made. `session` is the calling session's
 * manager, which is told of a stop that comes after the call; `commandPrefix` is left out of that message.
 */
export function cappedBashOperations(options?: { shellPath?: string; session?: object; commandPrefix?: string }): BashOperations {
	const local = createLocalBashOperations(options);
	const capped: BashOperations = {
		async exec(command, cwd, run) {
			const at = place();
			if (!at || Buffer.byteLength(command) > MAX_COMMAND_BYTES) return local.exec(command, cwd, run);
			if (!swept) {
				swept = true;
				void sweep();
			}
			const made = newScope();
			const env = heldEnv(run.env ?? shellEnv(), made.id);
			env._pibbi_command = command;

			let scope: ReturnType<typeof watchScope> | undefined;
			const read = markReader(made);
			const prefix = options?.commandPrefix ? `${options.commandPrefix}\n` : "";
			const own = command.startsWith(prefix) ? command.slice(prefix.length) : command;
			const measure = options?.session ? capSettings.ran : undefined;
			const started = Date.now();
			let cpu = 0;
			let sampler: ReturnType<typeof setInterval> | undefined;
			const sample = () => (cpu = Math.max(cpu, scope?.cpu() ?? 0));
			const onData = (data: Buffer) => {
				if (scope) return run.onData(data);
				// The mark may share a chunk with the command's stderr.
				const marked = read(data);
				if (!marked) return;
				scope = marked.scope;
				if (options?.session) scope.owner = { session: options.session, command: own };
				if (measure) sampler = setInterval(sample, measure.period).unref();
				if (marked.rest.length) run.onData(marked.rest);
			};
			const tell = () => {
				if (scope?.message) run.onData(Buffer.from(`\n${scope.message}\n`));
			};
			// Pi kills the process group; the scope also holds what left it, and a heavy job is bound to the scope.
			const kill = () => scope?.kill();
			run.signal?.addEventListener("abort", kill, { once: true });
			// Just after Pi's own timeout: output from a process outside the group would keep Pi waiting for ever.
			const timer = run.timeout ? setTimeout(kill, run.timeout * 1000 + 200).unref() : undefined;
			try {
				const result = await local.exec(scopeCommand(made.unit, made.cap, at.bind, 3, BASH_INNER), cwd, { ...run, env, onData });
				// systemd-run failed, so nothing ran.
				if (!scope) return await local.exec(command, cwd, run);
				await stopMessage(scope, result.exitCode === 137);
				tell();
				if (scope.message) return { exitCode: 137 };
				// Nothing was told, so a stop from here on is told to the session, once.
				const session = options?.session && sessions.get(options.session);
				if (session) void scope.stopped.then((stop) => wake(session, `A command you left running in the background was stopped.\nCommand: ${shorten(own)}\n${stop}`));
				return result;
			} catch (error) {
				kill();
				tell();
				throw error;
			} finally {
				clearTimeout(timer);
				clearInterval(sampler);
				const session = options?.session && sessions.get(options.session);
				sample();
				if (measure && session && scope) measure.tell(command, cwd, Date.now() - started, cpu, session);
				run.signal?.removeEventListener("abort", kill);
			}
		},
	};
	return {
		async exec(command, cwd, run) {
			try {
				return await capped.exec(command, cwd, run);
			} catch (error) {
				if (run.env && rewritten.has(run.env) && String((error as Error).message).startsWith("timeout:")) run.onData(Buffer.from(WAIT_NOTE));
				throw error;
			}
		},
	};
}

/** The message, if the command that just ended was stopped. `killed`: its shell was (SIGKILL), as one is for memory. */
async function stopMessage(scope: ReturnType<typeof watchScope>, killed: boolean): Promise<string | undefined> {
	if (killed) await ended(scope);
	else {
		await new Promise(setImmediate);
		scope.check();
	}
	return scope.message;
}

/**
 * `command args` in a capped scope, for a caller that spawns its own processes; nothing where this process makes none.
 * The caller spawns `file` with `args` and `env`, detached or not as it would the command, with a pipe at descriptor
 * `markFd` (3 or higher, below 9) whose data it gives to `mark`. Ended without `ran`: nothing ran.
 */
export function scopedSpawn(command: string, args: string[], markFd: number, env: NodeJS.ProcessEnv = process.env) {
	const at = place();
	if (!at) return;
	const made = newScope();
	const read = markReader(made);
	let scope: ReturnType<typeof watchScope> | undefined;
	const script = inner(9, markFd, [`exec ${markFd}>&-`, UNSET, 'exec "$@"']);
	return {
		file: "bash",
		args: ["-c", scopeCommand(made.unit, made.cap, at.bind, 9, script, ' "$@"'), "bash", command, ...args],
		env: heldEnv(env, made.id),
		mark: (data: Buffer) => void (scope ??= read(data)?.scope),
		get ran() {
			return !!scope;
		},
		kill: () => scope?.kill(),
		stopped: async (killed: boolean) => scope && stopMessage(scope, killed),
	};
}

/** Waits a little for a killed command's scope to go, and then for why. */
async function ended(scope: ReturnType<typeof watchScope>): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const gone = await Promise.race([
		scope.gone.then(() => true),
		new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 2000, false))),
	]);
	clearTimeout(timer);
	if (gone) await scope.ask();
}

const proto = AgentSession.prototype as any;

// Pi builds the plain bash tool of a session in `_buildRuntime` and puts it in the registry here.
proto.__pibbiRefreshToolRegistry ??= proto._refreshToolRegistry;
proto._refreshToolRegistry = function (options: unknown) {
	sessions.set(this.sessionManager, this);
	const bash = this._baseToolDefinitions.get("bash");
	if (bash && !bash.pibbiCapped && !this._baseToolsOverride) {
		const shellPath = this.settingsManager.getShellPath();
		const commandPrefix = this.settingsManager.getShellCommandPrefix();
		const definition = createBashToolDefinition(this._cwd, {
			commandPrefix,
			shellPath,
			operations: cappedBashOperations({ shellPath, session: this.sessionManager, commandPrefix }),
			spawnHook: bashSpawnHook(this.sessionManager),
		});
		this._baseToolDefinitions.set("bash", Object.assign(definition, { pibbiCapped: true }));
	}
	return proto.__pibbiRefreshToolRegistry.call(this, options);
};

// `!` runs through `executeBash`, on Pi's local operations unless a `user_bash` handler gave others, which are kept.
proto.__pibbiExecuteBash ??= proto.executeBash;
proto.executeBash = function (command: string, onChunk: unknown, options?: { operations?: BashOperations }) {
	const operations = options?.operations ?? cappedBashOperations({ shellPath: this.settingsManager.getShellPath() });
	return proto.__pibbiExecuteBash.call(this, command, onChunk, { ...options, operations });
};

/** Nothing to register: loading it is what caps the sessions. */
export default function () {}
