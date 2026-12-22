/**
 * Every working agent on the machine holds an agent slot, a main session or a subagent, and waits in line when none is
 * free (spec #437, ticket #441). The rules are scripts/slots.ts's and slot-line.ts's: this extension only says when an
 * agent works, waits for its subagents or goes idle.
 *
 * - **Take**: in `context`, before every request, unless it holds one. Waiting stops on Esc.
 * - **Release**: on `agent_settled` and `session_shutdown`; a headless session (`print`, `json`) on `agent_end` too, as
 *   pi-subagents keeps its run open while its background children work. A killed process's slots free themselves.
 * - **Lend**: a session waiting for its subagents offers its slot to the first of them that needs one (the same process,
 *   found by the child's `parentSession`), from the start of an `Agent` call or a `get_subagent_result` with `wait`
 *   until the calls end. A call that returns at once (a background agent) gives it straight back. A slot no child takes
 *   within 2 seconds is released; `verify_gate` keeps its offer, for the reviewers it starts after its check. A child
 *   of a spec also needs its spec's spec slot (spec-slots.ts): with none to get, it releases the lent slot and waits in
 *   line holding nothing, so no child waits for one slot while it keeps another.
 * - **Never wait**: a turn the user typed in the TUI (agent mail typed into the pane is told apart by how it begins,
 *   scripts/agent-mail.ts), and herr-nilsson, whose slot is reserved.
 *
 * The slot command runs as its own process, so the screen stays live. When it fails, the agent works on without a slot
 * and says so once. `PIBBI_AGENT_SLOTS=off` turns the extension off. A subagent loads it only when its definition's
 * `extensions:` names it (or has none): one run with `isolated: true` or `extensions: false` is not counted.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { isAgentMail } from "../scripts/agent-mail.ts";

const SLOTS = fileURLToPath(new URL("../scripts/slots.ts", import.meta.url));
const STATUS_KEY = "agent-slots";

/** A waiting parent's slot, while a child of it may take it over. */
type Offer = { parent: string | undefined; id: string | undefined };
/** A subagent waiting for a slot, for its row (tool-rows.ts). */
type Waiting = { session: string; prompt: string; ahead: number };
/** Shared by every session in the process: each loads a module of its own. */
type Shared = { offers: Set<Offer>; wake: Set<() => void>; waiting: Map<string, Waiting>; warn?: (text: string) => void; warned?: boolean };

const shared: Shared = ((globalThis as any)[Symbol.for("pibbi:agent-slots")] ??= { offers: new Set(), wake: new Set(), waiting: new Map() });

export const waitText = (ahead: number) => `waiting for an agent slot${ahead > 0 ? ` (${ahead} ahead)` : ""}`;

/** What a waiting subagent's row says: the agent of pi session `session`, or the one whose prompt holds `prompt`. */
export function slotWait({ session, prompt }: { session?: string; prompt?: unknown }): string | undefined {
	for (const waiting of shared.waiting.values())
		if (session ? waiting.session === session : typeof prompt === "string" && prompt && waiting.prompt.includes(prompt)) return waitText(waiting.ahead);
	return undefined;
}

/** The right column of a running agent's row: that it waits for a slot, else a background agent's activity. */
export function waitOrActivity(
	row: { toolName: string; isPartial?: boolean; result?: unknown; args?: any },
	agentId: string | undefined,
	sessionOf: (agentId: string) => string | undefined,
	activity: (agentId: string) => string,
	muted: (text: string) => string,
): (() => string) | undefined {
	if (agentId) return () => {
		const waiting = slotWait({ session: sessionOf(agentId) });
		return waiting ? muted(waiting) : activity(agentId);
	};
	if (row.toolName !== "Agent" || (row.result && !row.isPartial)) return undefined;
	return () => muted(slotWait({ prompt: row.args?.prompt }) ?? "");
}

/** The text of the last user message: a subagent's task. */
function lastPrompt(messages: any[] | undefined): string {
	const content = messages?.findLast((m) => m?.role === "user")?.content;
	return typeof content === "string" ? content : (content ?? []).map((part: any) => part.text ?? "").join("\n");
}

export default function (pi: ExtensionAPI, opts: { env?: NodeJS.ProcessEnv; pollMs?: number; lendMs?: number } = {}) {
	const env = opts.env ?? process.env;
	if (env.PIBBI_AGENT_SLOTS === "off") return;

	/** The slot this session holds, by its id in the store. */
	let held: string | undefined;
	/** This run needs none: reserved, or the slot command failed. */
	let exempt = false;
	let typed = false;
	let dead = false;
	let headless = false;
	/** Grows at each release: a wait begun before it is over. */
	let run = 0;
	let offer: Offer | undefined;
	let expiry: NodeJS.Timeout | undefined;
	/** Tool calls in which this session waits for subagents. */
	const calls = new Set<string>();
	let queue: Promise<unknown> = Promise.resolve();
	/** Ends the current wait at once. */
	let stopWait: (() => void) | undefined;
	/** Makes the current wait try again now. */
	let poke: (() => void) | undefined;

	/** Runs the slot command, one at a time and in the order asked, so a release never overtakes its claim. */
	function command(args: string[], cwd?: string): Promise<string> {
		const result = queue.then(
			() =>
				new Promise<string>((resolve, reject) => {
					execFile(
						"node",
						["--experimental-strip-types", SLOTS, "agent", ...args, "--pid", String(process.pid)],
						{ env, cwd: cwd && existsSync(cwd) ? cwd : undefined, encoding: "utf8", timeout: 10_000 },
						(error, stdout, stderr) => (error ? reject(new Error(stderr.match(/^slots: .*/m)?.[0] ?? error.message)) : resolve(stdout.trim())),
					);
				}),
		);
		queue = result.catch(() => {});
		return result;
	}

	function fail(error: unknown): void {
		if (shared.warned) return;
		shared.warned = true;
		const text = `agent slots: working without a slot: ${(error as Error).message}`;
		try {
			(shared.warn ?? console.error)(text);
		} catch {
			console.error(text); // the session that could show it is gone
		}
	}

	const done = (id: string) => command(["done", "--id", id]).catch(fail);

	/** The offered slot, taken: undefined when it was taken or released already. */
	function claimOffer(from: Offer): string | undefined {
		const id = from.id;
		from.id = undefined;
		shared.offers.delete(from);
		return id;
	}

	function endOffer(): string | undefined {
		clearTimeout(expiry);
		const id = offer && claimOffer(offer);
		offer = undefined;
		return id;
	}

	/** Gives up everything: called when the session stops working. Reads no ctx. */
	async function release(): Promise<void> {
		run++;
		stopWait?.();
		const ids = [held, endOffer()];
		held = undefined;
		exempt = false;
		calls.clear();
		await Promise.all(ids.map((id) => id && done(id)));
	}

	async function acquire(event: any, ctx: any): Promise<void> {
		if (dead || held || exempt) return;
		const signal: AbortSignal | undefined = ctx.signal;
		if (signal?.aborted) return;
		headless = ctx.mode === "print" || ctx.mode === "json";
		const main = Boolean(ctx.hasUI);
		if (main) shared.warn = (text) => ctx.ui.notify(text, "warning");
		const parent: string | undefined = ctx.sessionManager?.getHeader?.()?.parentSession;
		const session: string = ctx.sessionManager?.getSessionId?.() ?? "";
		const cwd: string = ctx.cwd;

		const id = randomUUID();
		const began = run;
		let cancelled = false;
		let poked = false;
		let wakeSleep: (() => void) | undefined;
		let stop!: () => void;
		const stopped = new Promise<undefined>((resolve) => {
			stop = () => {
				cancelled = true;
				wakeSleep?.();
				resolve(undefined);
			};
		});
		const wake = () => {
			poked = true;
			wakeSleep?.();
		};
		const over = () => cancelled || dead || run !== began || signal?.aborted;
		stopWait = stop;
		poke = wake;
		shared.wake.add(wake);
		signal?.addEventListener("abort", stop, { once: true });

		let asked = false;
		let shown = false;
		try {
			while (!over()) {
				poked = false;
				// The parent session lends to its own children only.
				const lender = main ? undefined : [...shared.offers].find((o) => o.id && o.parent === parent);
				asked = true;
				if (lender) {
					const lent = claimOffer(lender)!;
					held = lent;
					const spec = await Promise.race([command(["take", "--id", id, "--lent"], cwd), stopped]);
					if (spec === "taken" && !over()) return;
					if (held === lent) {
						held = undefined;
						await done(lent);
					}
					continue;
				}
				const answer = await Promise.race([command(["take", "--id", id, ...(typed ? ["--typed"] : []), ...(main ? ["--main"] : [])], cwd), stopped]);
				if (answer === undefined || over()) return;
				if (answer === "taken") {
					held = id;
					return;
				}
				if (answer === "reserved") {
					exempt = true;
					return;
				}
				const ahead = Number(/^wait (\d+)$/.exec(answer)?.[1]);
				if (!Number.isInteger(ahead)) throw new Error(`the slot command answered "${answer}"`);
				shown = true;
				if (main) ctx.ui.setStatus(STATUS_KEY, waitText(ahead));
				else shared.waiting.set(id, { session, prompt: lastPrompt(event?.messages), ahead });
				if (!poked)
					await new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, opts.pollMs ?? 2000);
						wakeSleep = () => {
							clearTimeout(timer);
							resolve();
						};
					});
				wakeSleep = undefined;
			}
		} catch (error) {
			exempt = true;
			fail(error);
		} finally {
			shared.wake.delete(wake);
			signal?.removeEventListener("abort", stop);
			stopWait = poke = undefined;
			shared.waiting.delete(id);
			if (asked && held !== id) void done(id); // leaves the line, and gives back what a late answer took
			if (shown && main) {
				try {
					ctx.ui.setStatus(STATUS_KEY, undefined);
				} catch {} // the session was replaced meanwhile
			}
		}
	}

	pi.on("session_start", () => {
		dead = false;
	});

	pi.on("input", (event: any, ctx: any) => {
		try {
			const byUser = event.source === "interactive" && ctx.mode === "tui" && !isAgentMail(event.text ?? "");
			// A message into a running turn never makes it automatic.
			if (!event.streamingBehavior) typed = byUser;
			else if (byUser) typed = true;
			if (byUser) poke?.();
		} catch (error) {
			fail(error);
		}
	});

	pi.on("context", async (event: any, ctx: any) => {
		try {
			await acquire(event, ctx);
		} catch (error) {
			fail(error); // a stale ctx, or anything else: the request goes on
		}
	});

	pi.on("tool_execution_start", (event: any, ctx: any) => {
		const gate = event.toolName === "verify_gate";
		if (dead || !(gate || event.toolName === "Agent" || (event.toolName === "get_subagent_result" && event.args?.wait === true))) return;
		try {
			calls.add(event.toolCallId);
			if (!held || offer) return;
			const lent: Offer = { parent: ctx.sessionManager?.getSessionFile?.(), id: held };
			held = undefined;
			offer = lent;
			shared.offers.add(lent);
			if (!gate)
				expiry = setTimeout(() => {
					const id = claimOffer(lent);
					if (id) void done(id);
				}, opts.lendMs ?? 2000);
			for (const wake of shared.wake) wake();
		} catch (error) {
			fail(error);
		}
	});

	pi.on("tool_execution_end", (event: any) => {
		if (!calls.delete(event.toolCallId) || calls.size) return;
		// Nobody took it (the agent runs in the background): it stays this session's.
		const back = endOffer();
		if (back) held = back;
	});

	pi.on("agent_end", () => {
		// Not awaited: a background workflow that finishes during a slow `agent_end` is never told to the model
		// (pi-subagents' `agent_before_settle` drops it once nothing runs).
		if (headless) void release();
	});

	pi.on("agent_settled", async () => {
		typed = false;
		await release();
	});

	pi.on("session_shutdown", async () => {
		dead = true;
		await release();
		await queue;
	});
}
