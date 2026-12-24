/**
 * auto-continue — when a run stops on a rate/usage limit, wait for the reset and send "continue".
 *
 * Reset time comes from the 429 response headers (anthropic-ratelimit-unified-reset, retry-after)
 * or the error text. Without one it retries on a backoff. A switched account resumes at once.
 * Typing anything cancels the pending resume.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ACCOUNT_SWITCHED, isLimitError, resetAt } from "./lib.ts";
import { recordGuard } from "../usage-stats.ts";

const STATUS_KEY = "auto-continue";
const SLACK_MS = 5_000;
const BACKOFF_MIN = [5, 10, 20, 30, 30, 30, 60, 60]; // ~4h total, then give up
const MESSAGE = "continue";
const MAX_RESUMES = 20; // consecutive resumes that hit the limit again, reset time known or not

type Ctx = {
	isIdle(): boolean;
	ui: { setStatus(key: string, text: string | undefined): void; notify(msg: string, level: string): void };
};

export default function (pi: ExtensionAPI) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let resume = () => {};
	let headers: Record<string, string> | undefined;
	let lastError: string | undefined;
	let guesses = 0; // consecutive resumes with no known reset time
	let resumes = 0; // consecutive resumes of any kind, so a short retry-after cannot loop forever

	const cancel = (ctx?: Ctx) => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		try {
			ctx?.ui.setStatus(STATUS_KEY, undefined);
		} catch {}
	};

	pi.on("after_provider_response", (event) => {
		if (event.status === 429) headers = event.headers as Record<string, string>;
	});

	pi.on("agent_end", (event) => {
		const last = [...event.messages].reverse().find((m) => m.role === "assistant") as
			| { stopReason?: string; errorMessage?: string }
			| undefined;
		lastError = last?.stopReason === "error" ? (last.errorMessage ?? "") : undefined;
		if (last && last.stopReason !== "error") guesses = resumes = 0;
	});

	pi.on("agent_settled", (event, c) => {
		const ctx = c as unknown as Ctx;
		const msg = lastError;
		const hdrs = headers;
		lastError = headers = undefined;
		if (event.aborted || msg === undefined || !isLimitError(msg)) return;

		if (resumes >= MAX_RESUMES) {
			guesses = resumes = 0;
			return ctx.ui.notify(`auto-continue: limit hit ${MAX_RESUMES} times in a row, giving up.`, "warning");
		}
		const now = Date.now();
		let at = resetAt(hdrs, msg, now);
		let how = "limit reset";
		if (at === undefined) {
			if (guesses >= BACKOFF_MIN.length) {
				guesses = 0;
				return ctx.ui.notify("auto-continue: limit still not lifted, giving up.", "warning");
			}
			at = now + BACKOFF_MIN[guesses++] * 60_000;
			how = "no reset time, retry";
		}
		at = Math.max(at, now) + SLACK_MS;

		cancel(ctx);
		const when = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		ctx.ui.setStatus(STATUS_KEY, `⏸ continue @ ${when}`);
		ctx.ui.notify(`auto-continue: ${how} at ${new Date(at).toLocaleString()}. Type anything to cancel.`, "info");
		resume = () => {
			cancel(ctx);
			if (!ctx.isIdle()) return;
			resumes++;
			recordGuard(pi, "auto-continue");
			pi.sendUserMessage(MESSAGE);
		};
		timer = setTimeout(() => resume(), at - now);
		timer.unref?.();
	});

	pi.events.on(ACCOUNT_SWITCHED, () => {
		if (timer) resume();
	});

	// Anything the user types (or a run started elsewhere) takes over.
	pi.on("input", (event, c) => {
		if (event.source !== "extension" && timer) {
			cancel(c as unknown as Ctx);
			guesses = resumes = 0;
		}
	});
	pi.on("session_shutdown", (_e, c) => cancel(c as unknown as Ctx));
}
