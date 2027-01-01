/**
 * Context budget — footer gauge, compaction at 150k, and a handoff when that no longer helps.
 *
 * Long sessions compact at 150k whatever the window (or pi's own window − reserveTokens point when
 * that is lower), with transparent-compact-pi as the compactor.
 * Pi compacts natively only at window − reserveTokens, so this extension starts the 150k compaction
 * itself once a run settles (compacting aborts a running agent).
 *
 * The summary is cumulative: it grows at each compaction. Whenever one leaves a summary over 65,000 chars, whoever
 * started it, the agent is told to hand off to a clean session (auto-handoff skill). Context size alone never does that.
 *
 * Footer shows `Nk/<compaction point>k` (yellow ≥100k, red ≥125k), N being the context size the
 * provider (e.g. Anthropic) last reported; `~Nk` is pi's estimate, shown only until the
 * first report after a compaction. Headless sessions (subagents, workflows) get neither footer, this threshold
 * compaction (only pi's own) nor the handoff message.
 *
 * `/marathon` (user only — commands are not callable by the model) skips the threshold compaction
 * for this session, so context runs to the full window (overflow compaction still happens), and the
 * handoff message. Footer shows `Nk/<window>k marathon`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ALERT, compactionPoint, piCompactionPoint, reportedTokens, type Settings, STEP, summaryTooLarge, WARN } from "./context-nudge-lib.ts";
import { idleSender } from "./send-when-idle.ts";

const readSettings = (): Settings => {
	const settingsFile = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json");
	try {
		return JSON.parse(readFileSync(settingsFile, "utf8"));
	} catch {
		return {};
	}
};

const handoffText = (chars: number) =>
	`[Pibbi, automatic] This session's compaction summary is now ${chars.toLocaleString("en-US")} characters and grows with each compaction, which leaves too little room to work. ` +
	"Follow the `auto-handoff` skill now: finish the step in progress with its check, wait for running subagents, write the state, then switch. Do not ask the user.";

export default function (pi: ExtensionAPI) {
	const sendWhenIdle = idleSender(pi);
	let settings = readSettings();
	let marathon = false;
	let compacting = false;
	// Context size a compaction failed at, or left with too large a summary: no new one until it grows a step. Without
	// this an agent that stays here, over 150k right after compacting, would compact and be told again forever.
	let heldAt = 0;
	let awaitingReport = false; // told to hand off; the next reported size becomes heldAt

	const measure = (ctx: ExtensionContext) => {
		const usage = ctx.getContextUsage();
		// Tokens as the provider last reported them. Without a report since the last
		// compaction, fall back to pi's estimate, marked `~`; nothing at all counts as empty.
		const reported = reportedTokens(ctx.sessionManager.getBranch() as any);
		const tokens = reported ?? usage?.tokens ?? 0;
		const window = usage?.contextWindow ?? ctx.model?.contextWindow;
		const model = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
		const approx = reported === undefined && !!usage?.tokens ? "~" : "";
		return { tokens, window, model, approx };
	};

	// Pi compacts on its own only at window − reserveTokens; below that the 150k compaction is ours.
	// Started once the run settles: ctx.compact() aborts a running agent, so never mid-run.
	const maybeCompact = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || marathon || compacting) return;
		const { tokens, window, model } = measure(ctx);
		if (!model || !window || tokens < heldAt + STEP) return;
		const point = compactionPoint(settings, model, window);
		if (tokens < point || point >= piCompactionPoint(settings, model, window)) return;
		compacting = true;
		ctx.compact({
			onComplete: () => {
				compacting = false;
			},
			onError: (error) => {
				compacting = false;
				if (/cancel|abort/i.test(error.message)) return; // e.g. a handoff replaced the session
				heldAt = tokens;
				try {
					ctx.ui.notify(`Compaction failed: ${error.message}`, "error");
				} catch {} // ctx gone stale with its session
			},
		});
	};

	const showFooter = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		const { tokens, window, model, approx } = measure(ctx);
		const point = model && window ? compactionPoint(settings, model, window) : undefined;
		const k = Math.round(tokens / 1000);
		const cap = marathon ? window : point;
		const color = tokens >= ALERT ? "error" : tokens >= WARN ? "warning" : "dim";
		const label = `${approx}${k}k${cap ? `/${Math.round(cap / 1000)}k` : ""}${marathon ? " marathon" : ""}`;
		ctx.ui.setStatus("ctx-budget", ctx.ui.theme.fg(color, label));
	};

	pi.registerCommand("marathon", {
		description: "Toggle marathon for this session: no compaction until the window is full",
		handler: async (_args, ctx) => {
			marathon = !marathon;
			if (marathon) sendWhenIdle.clear();
			ctx.ui.notify(marathon ? "Marathon on: no compaction until the window is full" : "Marathon off", "info");
			showFooter(ctx);
		},
	});

	// Marathon skips threshold compaction only; overflow (window full) and manual /compact still run.
	pi.on("session_before_compact", (event) => (marathon && event.reason === "threshold" ? { cancel: true } : undefined));

	pi.on("session_start", (_e, ctx) => {
		compacting = false;
		heldAt = 0;
		awaitingReport = false;
		showFooter(ctx);
	});
	pi.on("turn_end", (_e, ctx) => {
		const reported = awaitingReport && reportedTokens(ctx.sessionManager.getBranch() as any);
		if (reported) {
			heldAt = reported;
			awaitingReport = false;
		}
		showFooter(ctx);
	});
	pi.on("session_compact", (event, ctx) => {
		showFooter(ctx);
		heldAt = 0;
		const { summary } = event.compactionEntry;
		if (!ctx.hasUI || marathon || !summaryTooLarge(summary)) return;
		awaitingReport = true;
		const content = handoffText(summary.length);
		// "manual" (/compact, ctx.compact()) runs outside a run, and a turn started before it ends would be lost.
		// Pi's own compactions are part of a run, which goes on with what is steered into it.
		if (event.reason === "manual") sendWhenIdle(ctx, content);
		else pi.sendMessage({ customType: "context-nudge", content, display: true }, { triggerTurn: true, deliverAs: "steer" });
	});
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
		showFooter(ctx);
	});
}
