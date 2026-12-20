/**
 * Context budget — footer gauge and compaction at 150k.
 *
 * Long sessions compact at 150k whatever the window (or pi's own window − reserveTokens point when
 * that is lower), with pi-vcc as the compactor (config/pi-vcc-config.json overrides pi's default).
 * Pi compacts natively only at window − reserveTokens, so this extension starts the 150k compaction
 * itself once a run settles (compacting aborts a running agent). Handing off is not nudged
 * here: it is for the move from planning to implementation (auto-handoff skill); orchestrators
 * (past 40k) and implementation sessions reporting to herr-nilsson (past 130k) are told to by nilsson-inbox.
 *
 * Footer shows `Nk/<compaction point>k` (yellow ≥100k, red ≥125k), N being the context size the
 * provider (e.g. Anthropic, OpenCode) last reported; `~Nk` is pi's estimate, shown only until the
 * first report after a compaction. Headless sessions (subagents, workflows) get neither.
 *
 * `/marathon` (user only — commands are not callable by the model) skips the threshold compaction
 * for this session, so context runs to the full window (overflow compaction still happens). Footer
 * shows `Nk/<window>k marathon`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ALERT, compactionPoint, piCompactionPoint, reportedTokens, type Settings, STEP, WARN } from "./context-nudge-lib.ts";

const readSettings = (): Settings => {
	const settingsFile = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json");
	try {
		return JSON.parse(readFileSync(settingsFile, "utf8"));
	} catch {
		return {};
	}
};

export default function (pi: ExtensionAPI) {
	let settings = readSettings();
	let marathon = false;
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

	// Pi compacts on its own only at window − reserveTokens; below that the 150k compaction is ours.
	// Started once the run settles: ctx.compact() aborts a running agent, so never mid-run.
	const maybeCompact = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || marathon || compacting) return;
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
			ctx.ui.notify(marathon ? "Marathon on: no compaction until the window is full" : "Marathon off", "info");
			showFooter(ctx);
		},
	});

	// Marathon skips threshold compaction only; overflow (window full) and manual /compact still run.
	pi.on("session_before_compact", (event) => (marathon && event.reason === "threshold" ? { cancel: true } : undefined));

	pi.on("session_start", (_e, ctx) => {
		compacting = false;
		failedAt = 0;
		showFooter(ctx);
	});
	pi.on("turn_end", (_e, ctx) => showFooter(ctx));
	pi.on("session_compact", (_e, ctx) => showFooter(ctx));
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
