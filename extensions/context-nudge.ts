/**
 * Context budget nudge — hand-off nudges by context size.
 *
 * Hand-off is the main flow; compaction is the fallback, at 250k whatever the window (or pi's own
 * window − reserveTokens point when that is lower, e.g. 200K windows). Pi compacts natively only at
 * window − reserveTokens, so this extension starts the 250k compaction itself once a run settles
 * (compacting aborts a running agent). Footer shows `Nk/<compaction point>k` (warning ≥150k, error ≥175k), N being the context size
 * the provider (Anthropic via claude-bridge, OpenCode) last reported; `~Nk` is pi's estimate, shown
 * only until the first report after a compaction. Crossing 150k stores one hidden soft notice (hand
 * off at the next natural break); crossing 175k (and every further 25k, stronger wording) a firm one
 * telling the agent to run the auto-handoff skill. Each also notifies the user. Headless sessions (subagents,
 * workflows) get nothing: they cannot hand off.
 *
 * `/marathon` (user only — commands are not callable by the model) toggles the whole flow off
 * for this session: no nudges and no threshold compaction, so context runs to the full window
 * (overflow compaction still happens). Footer shows `Nk/<window>k marathon`.
 *
 * The notice is stored, not injected per request: a per-request message after the cache
 * breakpoint made every call past the line re-write the whole context to the prompt cache (~12×
 * the cost of a cache read). It never starts a turn of its own.
 *
 * A repo can bring its own nudge (e.g. a repo's own handoff): while any `/<name>-marathon`
 * command is loaded, this one stands down (no footer, toasts, notices or marathon) but still runs
 * the 250k compaction, unless the repo's marathon is on (it emits `context:marathon` on
 * `pi.events` with `true`/`false`).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compactionPoint, HANDOFF, nudgeLevel, piCompactionPoint, reportedTokens, type Settings, SOFT, STEP } from "./context-nudge-lib.ts";

const settingsFile = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json");
const readSettings = (): Settings => {
	try {
		return JSON.parse(readFileSync(settingsFile, "utf8"));
	} catch {
		return {};
	}
};

const SAFE_POINT =
	"wait for running subagents or workflows, run the check for an unverified edit, and write down an investigation in progress";

const nudgeText = (k: number, level: number) =>
	level === 1
		? `Context is at ${k}k tokens. At the next natural break (ticket done, PR opened, investigation written up), use the auto-handoff skill; do not interrupt a step for it.`
		: level === 2
		? `Context is at ${k}k tokens, past the 175k hand-off line. Finish the step in progress (${SAFE_POINT}), then use the auto-handoff skill.`
		: `Context is at ${k}k tokens and you have not handed off yet. Hand off with the auto-handoff skill at the next safe point (${SAFE_POINT}); do not start new work here.`;

export default function (pi: ExtensionAPI) {
	const repoNudge = () => pi.getCommands().some((c) => c.source === "extension" && c.name.endsWith("-marathon"));
	let settings = readSettings();
	let level = 0; // highest nudge level already sent
	let marathon = false;
	let repoMarathon = false; // a repo nudge's marathon, from `context:marathon`
	pi.events.on("context:marathon", (on) => {
		repoMarathon = on === true;
	});
	let compacting = false;
	let failedAt = 0; // context size of the last failed compaction; no retry until it grows a step

	const measure = (ctx: ExtensionContext) => {
		const usage = ctx.getContextUsage();
		// Tokens as Anthropic / OpenCode last reported them. Without a report since the last
		// compaction, fall back to pi's estimate, marked `~`; nothing at all counts as empty.
		const reported = reportedTokens(ctx.sessionManager.getBranch() as any);
		const tokens = reported ?? usage?.tokens ?? 0;
		const window = usage?.contextWindow ?? ctx.model?.contextWindow;
		const model = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
		const approx = reported === undefined && !!usage?.tokens ? "~" : "";
		return { tokens, window, model, approx };
	};

	// Pi compacts on its own only at window − reserveTokens; below that the 250k compaction is ours.
	// Started once the run settles: ctx.compact() aborts a running agent, so never mid-run.
	const maybeCompact = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || marathon || compacting || repoMarathon) return;
		const { tokens, window, model } = measure(ctx);
		if (!model || !window || tokens < failedAt + STEP) return;
		const point = compactionPoint(settings, model, window);
		if (tokens < point || point >= piCompactionPoint(settings, model, window)) return;
		compacting = true;
		ctx.compact({
			onComplete: () => {
				compacting = false;
				failedAt = 0;
			},
			onError: (error) => {
				compacting = false;
				if (/cancel|abort/i.test(error.message)) return; // e.g. a handoff replaced the session
				failedAt = tokens;
				try {
					ctx.ui.notify(`Compaction failed: ${error.message}`, "error");
				} catch {} // ctx gone stale with its session
			},
		});
	};

	const update = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		if (repoNudge()) return ctx.ui.setStatus("ctx-budget", undefined);
		const { tokens, window, model, approx } = measure(ctx);
		const point = model && window ? compactionPoint(settings, model, window) : undefined;
		const k = Math.round(tokens / 1000);
		const cap = marathon ? window : point;
		const color = tokens >= HANDOFF ? "error" : tokens >= SOFT ? "warning" : "dim";
		const label = `${approx}${k}k${cap ? `/${Math.round(cap / 1000)}k` : ""}${marathon ? " marathon" : ""}`;
		ctx.ui.setStatus("ctx-budget", ctx.ui.theme.fg(color, label));

		const now = nudgeLevel(tokens);
		if (now === 0) level = 0;
		if (marathon || now <= level) return;
		level = now;
		ctx.ui.notify(now === 1 ? `Context at ${k}k — hand off at the next break` : `Context at ${k}k — time to auto-handoff`, "warning");
		pi.sendMessage({ customType: "context-nudge", content: nudgeText(k, now), display: false }, { deliverAs: "steer" });
	};

	pi.registerCommand("marathon", {
		description: "Toggle marathon for this session: no hand-off nudges, no compaction until the window is full",
		handler: async (_args, ctx) => {
			const own = pi.getCommands().find((c) => c.source === "extension" && c.name.endsWith("-marathon"));
			if (own) return ctx.ui.notify(`This repo runs its own context nudge: use /${own.name}`, "info");
			marathon = !marathon;
			level = 0; // switching it off re-nudges right away if still past the line
			ctx.ui.notify(marathon ? "Marathon on: no nudges, no compaction until the window is full" : "Marathon off", "info");
			update(ctx);
		},
	});

	// Marathon skips threshold compaction only; overflow (window full) and manual /compact still run.
	pi.on("session_before_compact", (event) => (marathon && event.reason === "threshold" ? { cancel: true } : undefined));

	pi.on("session_start", (_e, ctx) => {
		compacting = false;
		failedAt = 0;
		update(ctx);
	});
	pi.on("turn_end", (_e, ctx) => update(ctx));
	pi.on("session_compact", (_e, ctx) => update(ctx));
	// Deferred past the other settle handlers: a run they request (handoff, a queued prompt) wins,
	// since compacting would abort it or reject its prompt. Not after Esc: the user is about to type.
	pi.on("agent_settled", (event, ctx) => {
		if (event.aborted) return;
		setTimeout(() => {
			try {
				if (ctx.isIdle() && !ctx.hasPendingMessages()) maybeCompact(ctx);
			} catch {} // session replaced meanwhile (handoff): its ctx is stale
		}, 0);
	});
	pi.on("model_select", (_e, ctx) => {
		settings = readSettings();
		update(ctx);
	});
}
