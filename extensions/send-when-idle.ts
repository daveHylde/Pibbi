/**
 * User messages that are neither queued nor lost. Pi puts what it has queued for a busy session in the input field on
 * an interrupt or the dequeue key, so we queue nothing there (#461). And `pi.sendUserMessage` can fail unseen: a
 * session stays "idle" while async `input` handlers run, so a second send is refused, and while `agent_settled`
 * handlers run (the verify gate), when a send only waits in memory. So a send counts once the session has it.
 *
 * Pi tells an extension neither, so `AgentSession.prototype.sendUserMessage` is wrapped: it sees the settling session
 * and the send's promise. AsyncLocalStorage ties the user message that starts (`message_start`) to our send, whatever
 * `input` handlers did to its text. Each session has one of our sends in flight at most.
 *
 * Pi runs a prompt on in a closed session, so a closed one acknowledges nothing. `session_shutdown` tells the sending
 * extension before pi disposes; the wrapped `dispose` covers a sender a reload replaced, which hears no later shutdown.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { AgentSession } from "@earendil-works/pi-coding-agent";

/** "received": the session has the message, or an `input` handler took it. "busy": not sent. "rejected": refused. */
export type Outcome = "received" | "busy" | "rejected";

interface Attempt {
	taken: boolean;
	session?: object;
	release(): void;
	done(outcome: Outcome): void;
}

interface Shared {
	attempts: AsyncLocalStorage<Attempt>;
	inFlight: WeakSet<object>;
	disposed: WeakSet<object>;
}

// pi loads every extension as its own module instance, so what they share lives on globalThis.
const shared: Shared = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pibbi.send")] ??= {
	attempts: new AsyncLocalStorage<Attempt>(),
	inFlight: new WeakSet<object>(),
	disposed: new WeakSet<object>(),
}) as Shared;

/** Whether `session` has been disposed: the one record of it, as two wrappers of `dispose` would drop one another. */
export const isDisposed = (session: object): boolean => shared.disposed.has(session);

const proto = AgentSession.prototype as any;
proto.__pibbiDispose ??= proto.dispose;
proto.dispose = function (): void {
	shared.disposed.add(this);
	return proto.__pibbiDispose.call(this);
};
proto.__pibbiSendUserMessage ??= proto.sendUserMessage;
proto.sendUserMessage = function (content: unknown, options: unknown): Promise<void> {
	const attempt = shared.attempts.getStore();
	// A send made from inside our run inherits the store: only the first call is ours.
	if (!attempt || attempt.taken) return proto.__pibbiSendUserMessage.call(this, content, options);
	attempt.taken = true;
	if (this._isEmittingAgentSettled || !this.isIdle || this.pendingMessageCount || shared.inFlight.has(this)) {
		attempt.done("busy");
		return Promise.resolve();
	}
	shared.inFlight.add(this);
	attempt.session = this;
	attempt.release = () => shared.inFlight.delete(this);
	const sent: Promise<void> = proto.__pibbiSendUserMessage.call(this, content, options);
	// Resolved with no user message: an `input` handler took it, and sending it again would only repeat that.
	sent.then(
		() => attempt.done("received"),
		() => attempt.done("rejected"),
	);
	return sent;
};

const BACKOFF_MS = 100;
const BACKOFF_MAX_MS = 60_000;

interface SendingPi<O> {
	on(event: "message_start", handler: (event: { message: { role: string } }) => void): unknown;
	on(event: "session_shutdown", handler: (event: { reason: string }) => void): unknown;
	sendUserMessage(text: string, options?: O): void;
}

/**
 * One extension's tracked send: `done` hears once how it went. After a refusal the next ones are "busy" for a time that
 * doubles with each, so a lasting one (no API key) does not fill the session with errors.
 */
export function trackedSend<O>(pi: SendingPi<O>) {
	let refusals = 0;
	let retryAt = 0;
	let closed = false;
	// A reload keeps the session, so what is in flight still counts.
	pi.on("session_shutdown", (event) => {
		if (event.reason !== "reload") closed = true;
	});
	pi.on("message_start", (event) => {
		if (event.message.role === "user") shared.attempts.getStore()?.done("received");
	});
	return (text: string, options: O | undefined, done: (outcome: Outcome) => void): void => {
		if (Date.now() < retryAt) return done("busy");
		let settled = false;
		const attempt: Attempt = {
			taken: false,
			release() {},
			done(outcome) {
				if (settled || !this.taken) return;
				settled = true;
				this.release();
				if (closed || (this.session && shared.disposed.has(this.session))) outcome = "busy";
				if (outcome === "received") refusals = 0;
				if (outcome === "rejected") retryAt = Date.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** refusals++);
				done(outcome);
			},
		};
		shared.attempts.run(attempt, () => pi.sendUserMessage(text, options));
		// No pi session behind `pi` (a test's stand-in): sent is all there is to know.
		if (!attempt.taken) {
			attempt.taken = true;
			attempt.done("received");
		}
	};
}

interface IdleContext {
	isIdle(): boolean;
	hasPendingMessages(): boolean;
}

/**
 * One extension's sender: holds each message until the session has it, oldest first, one run each. A session replaced
 * meanwhile makes `ctx` stale, which throws: what waited is dropped. `clear` drops it on request.
 */
export function idleSender<O>(pi: SendingPi<O>, intervalMs = 200) {
	const send = trackedSend<O>(pi);
	const held: { text: string; options?: O }[] = [];
	let timer: ReturnType<typeof setInterval> | undefined;
	let latest: IdleContext;
	let sending = false;
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
	};
	const flush = () => {
		try {
			if (sending || !held.length || !latest.isIdle() || latest.hasPendingMessages()) return;
			const next = held[0];
			sending = true;
			send(next.text, next.options, (outcome) => {
				sending = false;
				if (outcome === "received" && held[0] === next) held.shift();
				if (!held.length) stop();
			});
		} catch {
			sending = false;
			held.length = 0;
			stop();
		}
	};
	const hold = (ctx: IdleContext, text: string, options?: O): void => {
		latest = ctx;
		held.push({ text, options });
		timer ??= setInterval(flush, intervalMs);
		timer.unref();
		flush();
	};
	const clear = () => {
		held.length = 0;
		stop();
	};
	return Object.assign(hold, { clear });
}
