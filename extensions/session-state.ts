/**
 * Each interactive session publishes `$XDG_STATE_HOME/pibbi/sessions/<pid>.json`, for processes outside it: the Pibbi
 * commit it loaded, the one installed, whether it is an agent session, since when it is idle, and whether a restart
 * would lose nothing (`safe`, with `reasons` when not). Written at session start, around every turn, on every event
 * that changes a reason, and every 10 s, so an idle session also notices an update; removed at shutdown. A reader
 * takes a file only when its `pid` still runs the process that started at `started`. `/pibbi doctor` lists the
 * sessions on old code.
 *
 * A session that opens also removes what restart.sh kept in `pibbi/failed/` to start its conversation again: it is back.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { staleSessionNote, staleSessionWatch } from "./host-setup.ts";
import { mailboxesFor, mailRoot } from "./nilsson-inbox.ts";
import { agentDirPath } from "./settings-file.ts";
import { VERIFY_GATE_RUNNING } from "./verify-gate/index.ts";
import { wizardOpenHere } from "./wizard/index.ts";
import { startedAt } from "./wizard/plan.ts";

const PACKAGE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLL_MS = 10_000;

export interface SessionState {
	pid: number;
	/** The process's start time, as a pid is used again. */
	started: string;
	pane: string | null;
	name: string | null;
	sessionFile: string | null;
	loaded: string | null;
	installed: string | null;
	agentSession: boolean;
	/** Epoch ms; null in a turn. */
	idleSince: number | null;
	safe: boolean;
	reasons: string[];
}

// A notification that has not come by now never will: pi-subagents evicts its record after ten minutes.
const RESULT_WAIT_MS = 10 * 60_000;

type Env = NodeJS.ProcessEnv;

const sessionsDir = (env: Env) => path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state"), "pibbi", "sessions");

/**
 * Which processes die when pi quits, by trial (pi 1.10.0, `/quit`): only the shells pi itself runs, a bash tool call
 * or a `!` command still running, each a direct child of pi leading its own process group. What a command left behind
 * (`&`, `nohup`, `setsid`, `disown`) was reparented and survived, as did everything an extension spawned. MCP and
 * language servers and provider bridges stay in pi's group. Pi's detached helpers run from its own directories, or
 * are clipboard and browser openers.
 */
function dyingJobs(env: Env): string[] {
	const own = [agentDirPath(env.PI_CODING_AGENT_DIR), PACKAGE_ROOT].map((dir) => dir + path.sep);
	const openers = new Set(["wl-copy", "xclip", "xsel", "pbcopy", "xdg-open"]);
	const jobs: string[] = [];
	for (const pid of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))) {
		let argv: string[];
		try {
			// `pid (comm) state ppid pgrp …`, where comm may hold spaces and parentheses.
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			const [state, ppid, pgrp] = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
			if (Number(ppid) !== process.pid || pgrp !== pid || state === "Z") continue;
			argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
		} catch {
			continue; // it ended meanwhile
		}
		if (argv.length === 0 || openers.has(path.basename(argv[0]))) continue;
		if (argv.slice(0, 2).some((arg) => own.some((dir) => arg.startsWith(dir)))) continue;
		jobs.push(argv.join(" ").replace(/\s+/g, " ").slice(0, 80));
	}
	return jobs;
}

/** What the session knows from events, beside what `ctx` and the machine say. */
export interface Tracked {
	/** A question or dialog waits for the user. */
	asking: boolean;
	verifying: boolean;
	/** Ids of running workflows. */
	workflows: Set<string>;
	/** Subagents and workflows whose result may not have reached the session, with when each ended; dropped here once read or old. */
	results: Map<string, number>;
}

const registry = () =>
	(globalThis as Record<symbol, unknown>)[Symbol.for("pi-subagents:manager")] as
		| { hasRunning(): boolean; getRecord?(id: string): { resultConsumed?: boolean } | undefined }
		| undefined;

/** Why a restart would lose something right now; empty when it is safe. A check that fails is a reason too. */
export function restartReasons(ctx: ExtensionContext, tracked: Tracked, env: Env = process.env): string[] {
	const reasons: string[] = [];
	const check = (what: string, reason: () => string | string[] | false | undefined) => {
		try {
			reasons.push(...[reason() || []].flat());
		} catch (error) {
			reasons.push(`could not check ${what}: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	check("the turn", () => !ctx.isIdle() && "in a turn");
	check("queued messages", () => ctx.hasPendingMessages() && "queued messages");
	check("questions", () => tracked.asking && "a question is open");
	check("the editor", () => ctx.ui.getEditorText().trim() !== "" && "unsent text in the editor");
	// herr-nilsson's peers.sh wizards looks for this reason, word for word.
	check("wizards", () => wizardOpenHere(env) && "a wizard is open");
	check("subagents", () => {
		// pi-subagents' registry answers for queued and running agents alike; absent, the session has none.
		return (registry()?.hasRunning() || tracked.workflows.size > 0) && "subagents are running";
	});
	check("subagent results", () => {
		// A finished agent is no longer running, but its notification may still wait to be sent.
		for (const [id, since] of tracked.results) {
			const old = !tracked.workflows.has(id) && Date.now() - since >= RESULT_WAIT_MS;
			if (old || registry()?.getRecord?.(id)?.resultConsumed) tracked.results.delete(id);
		}
		return tracked.results.size > 0 && "a subagent's result has not reached the session";
	});
	check("the verify gate", () => tracked.verifying && "the verify gate is running");
	check("background jobs", () => dyingJobs(env).map((job) => `a background job would die: ${job}`));
	return reasons;
}

/** The state files of the sessions that still run; a crashed session's file is not one. */
export function liveSessions(env: Env = process.env): SessionState[] {
	let files: string[];
	try {
		files = readdirSync(sessionsDir(env)).filter((file) => file.endsWith(".json"));
	} catch {
		return [];
	}
	return files.sort().flatMap((file) => {
		try {
			const state = JSON.parse(readFileSync(path.join(sessionsDir(env), file), "utf8")) as SessionState;
			return state.started && startedAt(state.pid) === state.started ? [state] : [];
		} catch {
			return [];
		}
	});
}

/** The doctor's lines: each running session on old code, and whether it can be restarted. */
export function sessionNotes(env: Env = process.env): string[] {
	const old = liveSessions(env).filter((s) => staleSessionNote(s.loaded ?? undefined, s.installed ?? undefined));
	if (old.length === 0) return ["Sessions: none publishes old code."];
	return old.map(
		(s) =>
			`Session ${s.name ?? `pid ${s.pid}`}${s.pane ? ` (pane ${s.pane})` : ""} runs old code (loaded ${s.loaded!.slice(0, 7)}, installed ${s.installed!.slice(0, 7)}): ` +
			(s.safe ? "safe to restart" : `not safe to restart: ${s.reasons.join("; ")}`),
	);
}

function forgetFailed(dir: string, session: string | undefined) {
	if (!session || !existsSync(dir)) return;
	for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
		try {
			if (JSON.parse(readFileSync(path.join(dir, name), "utf8")).session === session) rmSync(path.join(dir, name), { force: true });
		} catch {} // another process's file: gone or half written
	}
}

export default function sessionState(pi: ExtensionAPI, { env = process.env, root = PACKAGE_ROOT, pollMs = POLL_MS }: { env?: Env; root?: string; pollMs?: number } = {}) {
	const file = path.join(sessionsDir(env), `${process.pid}.json`);
	let ctx: ExtensionContext | undefined; // set only in a session with a user: subagents and `pi -p` publish nothing
	let timer: ReturnType<typeof setInterval> | undefined;
	let idleSince: number | null = null;
	const asking = new Set<string>(); // the sources that hold a question open
	const workflows = new Set<string>();
	let verifying = false;
	const results = new Map<string, number>();
	const reasonsNow = (context: ExtensionContext) => restartReasons(context, { asking: asking.size > 0, verifying, workflows, results }, env);
	const versions = staleSessionWatch((note) => ctx?.ui.notify(note, "warning"), root);

	const publish = () => {
		if (!ctx) return;
		try {
			const { loaded, installed } = versions();
			idleSince = ctx.isIdle() ? (idleSince ?? Date.now()) : null;
			const reasons = reasonsNow(ctx);
			const pane = env.HERDR_PANE_ID || null;
			// ci-watch.sh's box (ci-<pane>) is no name: any session that waits for CI gets one, David's own too.
			const mailbox = pane ? mailboxesFor(mailRoot(env), pane).find((dir) => !path.basename(dir).startsWith("ci-")) : undefined;
			const state: SessionState = {
				pid: process.pid,
				started: startedAt(process.pid)!,
				pane,
				name: mailbox ? path.basename(mailbox) : null,
				sessionFile: ctx.sessionManager.getSessionFile() ?? null,
				loaded: loaded ?? null,
				installed: installed ?? null,
				agentSession: mailbox !== undefined,
				idleSince,
				safe: reasons.length === 0,
				reasons,
			};
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`);
			renameSync(`${file}.tmp`, file);
		} catch {
			// A file that cannot be brought up to date must not keep saying "safe"; no file counts as not safe.
			try {
				rmSync(file, { force: true });
			} catch {}
		}
	};

	const hold = (source: string, open: boolean) => {
		open ? asking.add(source) : asking.delete(source);
		publish();
	};
	// A top-level agent's end; a nested or a workflow's one reports to its owner.
	const ended = (e: unknown) => {
		const { id, parentAgentId, workflowId } = e as { id: string; parentAgentId?: string; workflowId?: string };
		if (!parentAgentId && !workflowId) results.set(id, Date.now());
		publish();
	};
	const offs = [
		pi.events.on("subagents:completed", ended),
		pi.events.on("subagents:failed", ended),
		// restart-quit asks right before it quits pi; answered at once, in the same step.
		pi.events.on("pibbi:restart-reasons", (request) => {
			if (ctx) (request as { reasons?: string[] }).reasons = reasonsNow(ctx);
		}),
		...["herdr:blocked", "rpiv:ask-user:blocked"].map((name) => pi.events.on(name, (e) => hold(name, !!(e as { active?: boolean }).active))),
		pi.events.on(VERIFY_GATE_RUNNING, (e) => {
			verifying = (e as { running: boolean }).running;
			publish();
		}),
		pi.events.on("subagents:workflow_started", (e) => {
			workflows.add((e as { id: string }).id);
			publish();
		}),
		pi.events.on("subagents:workflow_settled", (e) => {
			const { id } = e as { id: string };
			workflows.delete(id);
			if (results.has(id)) results.set(id, Date.now());
			publish();
		}),
	];
	pi.on("ui_prompt_start", () => hold("ui_prompt", true));
	pi.on("ui_prompt_end", () => hold("ui_prompt", false));
	pi.on("session_start", (_event, context) => {
		if (!context.hasUI) return;
		ctx = context;
		publish();
		forgetFailed(path.join(sessionsDir(env), "../failed"), context.sessionManager.getSessionFile());
		clearInterval(timer);
		timer = setInterval(publish, pollMs);
		timer.unref();
	});
	pi.on("agent_start", () => {
		idleSince = null;
		publish();
	});
	pi.on("agent_settled", publish);
	pi.on("tool_result", (event) => {
		const id = event.toolName === "SubagentWorkflow" ? (event.details as { taskId?: string } | undefined)?.taskId : undefined;
		if (id) results.set(id, Date.now());
	});
	pi.on("message_start", (event) => {
		const message = event.message as { role: string; customType?: string; details?: { id?: string; others?: { id?: string }[] } };
		if (message.role !== "custom" || message.customType !== "subagent-notification") return;
		for (const one of [message.details, ...(message.details?.others ?? [])]) if (one?.id) results.delete(one.id);
		publish();
	});
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		for (const off of offs) off();
		if (!ctx) return;
		ctx = undefined;
		rmSync(file, { force: true });
	});
}
