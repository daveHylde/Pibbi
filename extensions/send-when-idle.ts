/**
 * Sends a user message only while the session is idle with nothing queued, else holds it until then. Pi puts what it
 * has queued for a busy session in the input field on an interrupt or the dequeue key, so we queue nothing there (#461).
 */

interface IdleContext {
	isIdle(): boolean;
	hasPendingMessages(): boolean;
}

/**
 * One extension's sender. Held messages go one per tick, oldest first, so each starts its own run. A session replaced
 * meanwhile makes `ctx` stale, which throws: what waited is dropped.
 */
export function idleSender<O>(pi: { sendUserMessage(text: string, options?: O): void }, intervalMs = 200) {
	const held: { text: string; options?: O }[] = [];
	let timer: ReturnType<typeof setInterval> | undefined;
	let latest: IdleContext;
	const free = () => latest.isIdle() && !latest.hasPendingMessages();
	const flush = () => {
		try {
			if (!free()) return;
			const next = held.shift()!;
			pi.sendUserMessage(next.text, next.options);
		} catch {
			held.length = 0;
		}
		if (held.length) return;
		clearInterval(timer);
		timer = undefined;
	};
	return (ctx: IdleContext, text: string, options?: O): void => {
		latest = ctx;
		if (!held.length && free()) return pi.sendUserMessage(text, options);
		held.push({ text, options });
		timer ??= setInterval(flush, intervalMs);
		timer.unref();
	};
}
