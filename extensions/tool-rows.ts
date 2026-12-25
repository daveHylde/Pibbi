/**
 * tool-rows — one icon-led row per built-in tool call (`<icon> <reasoning>  <summary>`, summary right-aligned), with a
 * required `reasoning` argument the row shows. ctrl+o expands bash command+output, write content
 * and edit/write diffs. `/diff` and ctrl+shift+o post the last turn's edit/write diffs.
 * Behaviour and look: README "Transcript".
 *
 * Ported from @mobrienv/pi-tidy-tools 0.5.4 (MIT, Michael O'Brien) — see THIRD-PARTY.md.
 *
 * This file imports runtime values from the host (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`):
 * a renderer cannot be mirrored as types the way the rest of `extensions/` does it, so this file sits
 * outside `tsc` (see tsconfig.json) and `npm run smoke` is what proves the host still exports what it
 * imports. Keep `tool-rows-lib.ts` pure: it is typechecked and unit-tested.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import * as host from "@earendil-works/pi-coding-agent";
import {
	AssistantMessageComponent,
	CustomMessageComponent,
	type ExtensionAPI,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
	createBashTool,
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createReadTool,
	createWriteTool,
	generateDiffString,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	Editor,
	Image,
	Text,
	deleteKittyImage,
	getCapabilities,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import {
	BUILTIN_TOOLS,
	CODEMODE_REASONING_GUIDELINE,
	CODEMODE_TOOL,
	MISSING_REASONING_ERROR,
	captureCodemodeDefinition,
	scriptReasoning,
	DIM,
	SEP,
	ICON_COL,
	RESET,
	type TurnDiff,
	buildRow,
	buildTurnDiffBlock,
	composeTool,
	frame,
	gutterText,
	layout,
	placeImage,
	draftImages,
	THUMB,
	thumbRow,
	placeNotice,
	placeReply,
	placeUser,
	labelClipboardImages,
	expandClipboardLabels,
	skillRow,
	SPIN_MS,
	activityIcons,
	ACTIVITY_MS,
	activityDots,
	activityPhase,
	agentNoticeRow,
	agentStats,
	noteRows,
	GUTTER_GAP,
	BACKGROUND_MARKER,
	agentActivity,
	backgroundLead,
	backgroundRun,
	lastLine,
	logTarget,
	markedCalls,
	mayBackground,
	startOf,
	statLine,
} from "./tool-rows-lib.ts";
import { cappedBashOperations } from "./command-cap.ts"; // coverage-ignore: tool-rows.ts runs only inside pi
import { waitOrActivity as agentRight } from "./agent-slots.ts"; // coverage-ignore: tool-rows.ts runs only inside pi
import { withCwdFallback } from "./cwd-fallback-lib.ts";
import { recordGuard } from "./usage-stats.ts"; // coverage-ignore: tool-rows.ts runs only inside pi

// Replies and user messages render in the shared icon column + center (lib.ts `frame`). Patch the
// shared prototypes once; keep the originals across /reload so they are never wrapped twice.
// Their pasted clipboard image paths show as [imgN], numbered per session (the model still gets the path).
const clipboardImages = new Map<string, number>();
// The input editor gets the label too when Pi pastes a clipboard image; the input handler expands it on submit.
const editorProto = Editor.prototype as any;
editorProto.__origInsertTextAtCursor ??= editorProto.insertTextAtCursor;
editorProto.insertTextAtCursor = function (text: string) {
	if (text.includes("pi-clipboard-")) draftEditor = this;
	return editorProto.__origInsertTextAtCursor.call(this, labelClipboardImages(text, clipboardImages));
};
// The editor an image was last pasted into: the thumbnail widget reads its draft on every frame.
let draftEditor: { getText(): string } | undefined;
for (const [component, place] of [
	[AssistantMessageComponent, placeReply],
	[UserMessageComponent, placeUser],
] as const) {
	const proto = component.prototype as any;
	proto.__origRender ??= proto.render;
	proto.render = function (width: number): string[] {
		const pad = this.outputPad ?? 1;
		if (component === UserMessageComponent && typeof this.text === "string" && this.text.includes("pi-clipboard-")) {
			this.text = labelClipboardImages(this.text, clipboardImages);
			this.rebuild();
		}
		return place(proto.__origRender.call(this, frame(width, pad).inner), width, pad);
	};
}
// Images (tool results) sit centered in the center column.
const imageProto = Image.prototype as any;
imageProto.__origRender ??= imageProto.render;
imageProto.render = function (width: number): string[] {
	return placeImage(imageProto.__origRender.call(this, frame(width, 0).text + 2), width, visibleWidth, (l, w) =>
		truncateToWidth(l, w, "…"),
	);
};

// Draft thumbnails, one Image per pasted file: a stable Image keeps its kitty id, so a frame
// that redraws the row replaces the placement instead of stacking a new one.
const draftThumbs = new Map<string, Image | null>();
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
function draftThumb(path: string): Image | null {
	if (!draftThumbs.has(path)) {
		let thumb: Image | null = null;
		try {
			const mime = MIME[path.split(".").pop()!.toLowerCase()];
			if (mime) {
				thumb = new Image(readFileSync(path).toString("base64"), mime, { fallbackColor: (s: string) => `\x1b[2m${s}\x1b[22m` }, {
					maxWidthCells: THUMB.cols,
					maxHeightCells: THUMB.rows,
				});
			}
		} catch {
			// Deleted or unreadable: no thumbnail, the label still goes out.
		}
		draftThumbs.set(path, thumb);
	}
	return draftThumbs.get(path) ?? null;
}
// Kitty ids the widget drew last frame. pi-tui deletes only the first id on a changed line, and a
// row holds several, so the widget deletes the ones that went itself.
let drawnThumbIds = new Set<number>();
let writeTerminal: ((data: string) => void) | undefined;
/** Above the editor: a thumbnail per image the draft still holds, so the prompt is checked before it goes. */
const draftImagesWidget = {
	render(width: number): string[] {
		const draft = draftImages(draftEditor?.getText() ?? "", clipboardImages);
		const kept = new Set(draft.map((d) => d.path));
		for (const path of draftThumbs.keys()) if (!kept.has(path)) draftThumbs.delete(path);
		const ids = new Set([...draftThumbs.values()].flatMap((t) => t?.getImageId() ?? []));
		const gone = [...drawnThumbIds].filter((id) => !ids.has(id));
		if (gone.length) writeTerminal?.(gone.map(deleteKittyImage).join(""));
		drawnThumbIds = ids;
		// A terminal that shows no images would only repeat the labels as fallback text.
		const images = getCapabilities().images;
		if (!images) return [];
		const thumbs = draft.flatMap(({ label, path }) => {
			const thumb = draftThumb(path);
			// The unpatched render: the row places each picture itself, not centered.
			return thumb ? [{ label, lines: imageProto.__origRender.call(thumb, THUMB.cols + 2) as string[] }] : [];
		});
		const fit = (l: string, w: number) => truncateToWidth(l, w, "…");
		// iTerm2 draws from the last row and moves the cursor, so pictures cannot share a row there.
		if (images === "iterm2") return thumbs.flatMap((t) => thumbRow([t], width, visibleWidth, fit));
		return thumbRow(thumbs, width, visibleWidth, fit);
	},
	invalidate() {},
};

/** Custom message type of the `/diff` recap; name kept so old sessions render. */
const DIFF_MSG_TYPE = "minimal-turn-diff";

/** Fit a line to `width`; a `head SEP summary` row keeps the summary, right-aligned, and trims the head. */
function fitRow(line: string, width: number): string {
	const max = Math.max(1, width);
	const sep = line.indexOf(SEP);
	if (sep < 0) return visibleWidth(line) <= max ? line : truncateToWidth(line, max, "…");
	const tail = line.slice(sep + 1);
	const tailWidth = visibleWidth(tail);
	if (tailWidth + 2 > max) return truncateToWidth(tail, max, "…");
	const head = truncateToWidth(line.slice(0, sep).trimEnd(), max - tailWidth - 1, "…");
	return head + " ".repeat(max - visibleWidth(head) - tailWidth) + tail;
}

/**
 * Lines that start with the icon column, placed in the icon column + center and fitted to it
 * (never wrapped), painted with a square row background over the block, its right pad and, with
 * room, two cells left of the icon column. A `lead` (the background pulse) goes left of that
 * when there is room right of the gutter; `phase` (a running row) makes such a lead of the first
 * line's icon instead: three icons in a row, the brightest at that phase.
 * `gutter` text goes in the gutter of the first line when the layout has one; a function `source`
 * gets whether it does. Several `gutter` texts are fallbacks, longest first: the first that leaves
 * `GUTTER_GAP` cells before the icon column, else the last. `right(cells)` text goes in the right column of the first line when the
 * layout has one, after a 2-cell gap. `live` rows rerender every time.
 */
class Rows {
	private cache?: { width: number; gutter: string; lines: string[] };
	constructor(
		private readonly source: string[] | ((gutter: boolean) => string[]),
		private readonly opts: {
			background?: (text: string) => string;
			/** Dim the row text (tool rows: quieter than the replies around them). */
			dim?: boolean;
			pad?: number;
			lead?: string;
			phase?: number;
			gutter?: () => string | string[];
			right?: (cells: number) => string;
			live?: boolean;
		} = {},
	) {}
	invalidate(): void {
		this.cache = undefined;
	}
	render(width: number): string[] {
		const { background, pad = 1, phase, live = false } = this.opts;
		const hasGutter = layout(width).gutter > 0;
		const { iconStart, text } = frame(width, pad);
		const candidates = hasGutter && this.opts.gutter ? [this.opts.gutter()].flat() : [];
		const gutter = candidates.find((g, i) => i === candidates.length - 1 || iconStart - visibleWidth(g) >= GUTTER_GAP) ?? "";
		if (!live && this.cache?.width === width && this.cache.gutter === gutter) return this.cache.lines;
		const fit = ICON_COL + text;
		const gutterWidth = visibleWidth(gutter);
		let lines = typeof this.source === "function" ? this.source(hasGutter) : this.source;
		const left = gutter && iconStart >= gutterWidth ? gutter : "";
		const used = left ? gutterWidth : 0;
		// Background cells left of the icon column: on every line, or none, so the block keeps one edge.
		const deco = background && iconStart - used >= 2 ? 2 : 0;
		let lead = this.opts.lead ?? "";
		if (phase !== undefined && lines.length) {
			const moved = activityIcons(lines[0]!, phase);
			lead = moved.lead;
			// Without room for the lead the icon stays home.
			if (iconStart - used - deco >= visibleWidth(lead)) lines = [moved.line, ...lines.slice(1)];
		}
		const leadWidth = visibleWidth(lead);
		const before = leadWidth && iconStart - used - deco >= leadWidth ? lead : "";
		const rendered = lines.map((line, i) => {
			const margin =
				i === 0
					? left + " ".repeat(iconStart - used - deco - (before ? leadWidth : 0)) + before
					: " ".repeat(iconStart - deco);
			if (!background) {
				const fitted = fitRow(line, fit);
				// Every RESET also ends the dim: reopen it after each one.
				return margin + (this.opts.dim ? `${DIM}${fitted.split(RESET).join(`${RESET}${DIM}`)}${RESET}` : fitted);
			}
			const fitted = fitRow(line, fit);
			const padded = " ".repeat(deco) + fitted + " ".repeat(Math.max(0, fit + pad - visibleWidth(fitted)));
			// Foreground RESETs also clear the background: paint each reset-delimited segment.
			const painted = padded
				.split(RESET)
				.map((segment) => background(`${segment}${RESET}`))
				.join("");
			return margin + painted;
		});
		const { right } = layout(width);
		const stat = right > 2 && this.opts.right && rendered.length ? truncateToWidth(this.opts.right(right - 2), right - 2, "…") : "";
		const rowWidth = stat ? visibleWidth(rendered[0]) : 0;
		if (stat && rowWidth <= width - right) rendered[0] += " ".repeat(width - right + 2 - rowWidth) + stat;
		if (!live) this.cache = { width, gutter, lines: rendered };
		return rendered;
	}
}

const paint = (theme: any, name: string) => (text: string) => {
	try {
		return theme?.bg ? theme.bg(name, text) : text;
	} catch {
		return text;
	}
};

/** Session state the prototype patches below read; the extension fills it. */
const shared = {
	ui: undefined as any,
	started: new Map<string, number>(),
	/** Tool calls whose background work (a background subagent) has not ended, by its agent id. */
	background: new Map<string, string>(),
	/** Tool rows drawn with a spinner on their last render. */
	spinning: new Set<any>(),
	/** Bash calls whose background processes still run, with their row's redraw once it rendered. */
	backgroundBash: new Map<string, (() => void) | undefined>(),
	/** Right-column text of a running background row: a subagent's activity by agent id, a bash job's log tail by call id. */
	activity: new Map<string, string>(),
	/** Session subscriptions feeding `activity`, by agent id. */
	agentWatches: new Map<string, () => void>(),
	/** The log file each background bash call redirects to, by call id. */
	bashLogs: new Map<string, string>(),
	/** Final token and tool-call totals of subagents that ended, by agent id, once their record is gone. */
	agentTotals: new Map<string, { tokens: number; toolUses: number }>(),
	/** Final duration of each background subagent launch that ended, by its tool call id. */
	backgroundFinal: new Map<string, number>(),
};

/** A subagent's tokens (input + output + cache writes, as pi-subagents counts them) and tool calls so far. */
function agentTotals(agentId: string): { tokens: number; toolUses: number } | undefined {
	const record = agentRecord(agentId);
	if (!record) return shared.agentTotals.get(agentId);
	const u = record.lifetimeUsage ?? {};
	return { tokens: (u.input ?? 0) + (u.output ?? 0) + (u.cacheWrite ?? 0), toolUses: record.toolUses ?? 0 };
}

/** The last line of a file's final 4 KB; undefined when unreadable. */
function tailLine(path: string): string | undefined {
	try {
		// A FIFO without a writer would block the render thread on open; tail regular files only.
		const stat = statSync(path);
		if (!stat.isFile()) return undefined;
		const size = stat.size;
		const length = Math.min(size, 4096);
		const buffer = Buffer.alloc(length);
		const fd = openSync(path, "r");
		try {
			readSync(fd, buffer, 0, length, size - length);
		} finally {
			closeSync(fd);
		}
		return lastLine(buffer.toString("utf8"));
	} catch {
		return undefined;
	}
}

/** pi-subagents' cross-package registry: `getRecord(id)` is a live agent's record; its `session` streams events. */
const SUBAGENTS = Symbol.for("pi-subagents:manager");
const agentRecord = (agentId: string): any => (globalThis as any)[SUBAGENTS]?.getRecord?.(agentId);
/** Feeds a background subagent's live activity into its row's right column; retried each render until its session exists. */
function watchAgent(agentId: string): void {
	if (shared.agentWatches.has(agentId)) return;
	const session = agentRecord(agentId)?.session;
	if (typeof session?.subscribe !== "function") return;
	shared.agentWatches.set(
		agentId,
		session.subscribe((event: any) => {
			const line = agentActivity(event);
			if (line) shared.activity.set(agentId, line);
		}),
	);
}

/** Ticks of the background pulse; every third one also checks which background processes ended. */
const PULSE_MS = SPIN_MS * 3;
let pulseTimer: ReturnType<typeof setInterval> | undefined;

/** Keeps a bash call's row pulsing while a process it left behind runs. */
async function watchBackground(id: string, command: string): Promise<void> {
	if (!mayBackground(command) || !(await markedCalls()).has(id)) return;
	shared.backgroundBash.set(id, undefined);
	const log = logTarget(command);
	if (log) shared.bashLogs.set(id, log.startsWith("~/") ? `${process.env.HOME}${log.slice(1)}` : log);
	if (pulseTimer) return;
	let tick = 0;
	let checking = false;
	pulseTimer = setInterval(() => {
		if (++tick % 3 === 0 && !checking) {
			checking = true;
			// Only calls watched before the scan read /proc may be judged by it.
			const scanned = [...shared.backgroundBash.keys()];
			void markedCalls().then((live) => {
				checking = false;
				for (const callId of scanned)
					if (!live.has(callId) && shared.backgroundBash.has(callId)) {
						const redraw = shared.backgroundBash.get(callId);
						shared.backgroundBash.delete(callId);
						shared.bashLogs.delete(callId);
						shared.activity.delete(callId);
						redraw?.();
					}
			});
		}
		for (const [callId, path] of shared.bashLogs) {
			const line = tailLine(path);
			if (line) shared.activity.set(callId, line);
		}
		for (const redraw of shared.backgroundBash.values()) redraw?.();
		if (!shared.backgroundBash.size) {
			clearInterval(pulseTimer);
			pulseTimer = undefined;
		}
	}, PULSE_MS);
	pulseTimer.unref?.();
}
let spinTimer: ReturnType<typeof setInterval> | undefined;

/** Redraws spinning rows each frame; stops once a render draws none. */
function spin(row: any): void {
	shared.spinning.add(row);
	if (spinTimer) return;
	spinTimer = setInterval(() => {
		if (!shared.spinning.size) {
			clearInterval(spinTimer);
			spinTimer = undefined;
			return;
		}
		const uis = new Set<any>();
		for (const c of shared.spinning) {
			c.invalidate?.();
			uis.add(c.ui);
		}
		for (const ui of uis) ui?.requestRender?.();
	}, SPIN_MS);
	spinTimer.unref?.();
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
/** Gutter text in the theme's `dim` color, as Pi's footer and the quota labels use; faint without a theme. */
const muted = (text: string): string => {
	try {
		if (shared.ui?.theme?.fg) return shared.ui.theme.fg("dim", text);
	} catch {}
	return `${DIM}${text}${RESET}`;
};

/** Tools that keep their own renderers: tool-rows' built-ins and codemode. */
const SELF_RENDERED = new Set<string>([...BUILTIN_TOOLS, CODEMODE_TOOL]);

// Every other tool (other extensions', MCP) renders as one row too, built from the component's
// own state; its result images still follow it.
const toolProto = ToolExecutionComponent.prototype as any;
toolProto.__origRender ??= toolProto.render;
toolProto.render = function (width: number): string[] {
	if (!ownsRender(this)) return toolProto.__origRender.call(this, width);
	if (this.argsPending) this.updateDisplay();
	if (this.hideComponent) return [];
	const result = this.result;
	const isPartial = this.isPartial || !result;
	const isError = !isPartial && Boolean(result.isError);
	// A background subagent launch settles at once; its row runs on from the agent's record until the agent ends.
	const details = isPartial ? undefined : result.details;
	const run = backgroundRun(details, agentRecord(String(details?.agentId)), shared.backgroundFinal.get(this.toolCallId), Date.now());
	const agentId = run?.running ? run.agentId : undefined;
	if (agentId) {
		shared.background.set(agentId, this.toolCallId);
		watchAgent(agentId);
	}
	const spawned = details?.agentId;
	const totals = typeof spawned === "string" ? agentTotals(spawned) : undefined;
	const working = isPartial || agentId !== undefined;
	if (working) spin(this);
	else shared.spinning.delete(this);
	const started: number | undefined = shared.started.get(this.toolCallId);
	const elapsedMs = isPartial
		? started === undefined
			? undefined
			: Date.now() - started
		: run
			? run.elapsedMs
			: finite(result.durationMs)
				? result.durationMs
				: undefined;
	const start = started ?? (!isPartial && finite(result.timestamp) && finite(result.durationMs) ? result.timestamp - result.durationMs : undefined);
	const rows = new Rows(
		(gutter) => buildRow(this.toolName, this.args ?? {}, result, { isError, isPartial, expanded: this.expanded, elapsedMs: elapsedMs ?? 0, gutter }),
		{
			dim: true,
			pad: this.outputPad,
			lead: !isPartial && working ? backgroundLead(Date.now()) : "",
			phase: isPartial ? activityPhase(Date.now()) : undefined,
			gutter: () => {
				const time = gutterText(start, elapsedMs, muted);
				return totals ? [`${time}  ${muted(agentStats(totals.tokens, totals.toolUses))}`, time] : time;
			},
			right: agentRight(this, agentId, (id) => agentRecord(id)?.session?.sessionId, (id) => muted(shared.activity.get(id) ?? ""), muted), // coverage-ignore: tool-rows.ts runs only inside pi; the row was read in a real one
		},
	);
	const lines = ["", ...rows.render(width)];
	this.imageComponents.forEach((image: any, i: number) => {
		if (this.imageSpacers[i]) lines.push(...this.imageSpacers[i].render(width));
		lines.push(...image.render(width));
	});
	return lines;
};

// Their lines are not the children's, so a left click anywhere on the row toggles expansion (once settled).
const ownsRender = (c: any) => !(SELF_RENDERED.has(c.toolName) && c.hasRendererDefinition() && c.getRenderShell() === "self");
toolProto.__origHandleMouse ??= toolProto.handleMouse;
toolProto.handleMouse = function (event: any) {
	if (!ownsRender(this)) return toolProto.__origHandleMouse.call(this, event);
	if (!this.result || event.type !== "click" || event.button !== "left") return;
	this.setExpanded(!this.expanded);
	return { handled: true };
};

// Skill invocations: one `skill <name>` row, the full skill only when expanded.
const skillProto = SkillInvocationMessageComponent.prototype as any;
skillProto.__origRender ??= skillProto.render;
skillProto.render = function (width: number): string[] {
	const block = this.skillBlock ?? {};
	return new Rows(skillRow(String(block.name ?? ""), String(block.content ?? ""), this.expanded), {
		background: paint(shared.ui?.theme, "customMessageBg"),
		gutter: () => gutterText(finite(this.timestamp) ? this.timestamp : undefined, undefined, muted),
	}).render(width);
};
skillProto.__origHandleMouse ??= skillProto.handleMouse;
skillProto.handleMouse = function (event: any) {
	if (event.type !== "click" || event.button !== "left") return;
	this.setExpanded(!this.expanded);
	return { handled: true };
};

/** pi-subagents' message for finished background agents (several that finish together share one). */
const AGENT_NOTICE_TYPE = "subagent-notification";

/** A finished-agents message as rows: one per agent, its time, duration and spend in the gutter. */
function agentNoticeRows(component: any, width: number): string[] {
	const details = component.message.details;
	const ended = finite(component.timestamp) ? component.timestamp : undefined;
	return [details, ...(details.others ?? [])].flatMap((notice: any) => {
		const duration = finite(notice.durationMs) ? notice.durationMs : undefined;
		// Start time beside the duration, as on tool rows.
		const start = ended !== undefined && duration !== undefined ? ended - duration : ended;
		return new Rows(agentNoticeRow(notice, Boolean(component._expanded)), {
			dim: true,
			pad: component.outputPad,
			gutter: () => {
				const time = gutterText(start, duration, muted);
				return [`${time}  ${muted(agentStats(Number(notice.totalTokens) || 0, Number(notice.toolUses) || 0))}`, time];
			},
		}).render(width);
	});
}

// The transcript container (the one holding messages and tool calls): Pi's plain notices
// (warnings, errors, statuses) and extension messages a renderer draws as plain text sit in the
// center column like replies. Finished-agent notices and progress notes are rows too, and a row
// right after another loses its blank line so consecutive rows stack.
const isPlainText = (c: any) => c?.constructor === Text || c?.constructor?.name === "ThemedText";
const isTranscriptPart = (c: unknown) =>
	c instanceof ToolExecutionComponent || c instanceof AssistantMessageComponent || c instanceof UserMessageComponent;
const containerProto = Container.prototype as any;
containerProto.__origRender ??= containerProto.render;
containerProto.render = function (width: number): string[] {
	this.__transcript ||= this.children.some(isTranscriptPart);
	if (!this.__transcript) return containerProto.__origRender.call(this, width);
	let previousIsRow = false;
	const parts = this.children.map((child: any) => {
		let part: string[];
		let isRow = child instanceof ToolExecutionComponent;
		const text = isPlainText(child)
			? child
			: child instanceof CustomMessageComponent && isPlainText((child as any).customComponent)
				? (child as any).customComponent
				: undefined;
		if (child instanceof CustomMessageComponent && (child as any).message?.customType === AGENT_NOTICE_TYPE && (child as any).message.details) {
			part = ["", ...agentNoticeRows(child, width)];
			isRow = true;
		} else if (text) {
			const pad = text.paddingX ?? 1;
			part = (text === child ? placeReply : placeNotice)(child.render(frame(width, pad).inner), width, pad);
		} else {
			part = child.render(width);
			const note = child instanceof AssistantMessageComponent ? noteRows(part) : undefined;
			if (note) {
				part = ["", ...note];
				isRow = true;
			}
		}
		if (!part.length) return part;
		if (isRow && previousIsRow && part[0] === "") part = part.slice(1);
		previousIsRow = isRow;
		return part;
	});
	const entries = parts.map((lines) => ({ kind: "lines", lines })); // coverage-ignore: pi-tui 1.11 reads these, 1.10 `parts`; tool-rows-mouse.test.ts runs it in a child process
	this.childLines = { width, children: [...this.children], parts, entries, lines: parts.flat() }; // coverage-ignore: tool-rows-mouse.test.ts runs it in a child process
	return this.childLines.lines;
};

/** Pi's bash tool, each command capped (command-cap.ts), marking each call's processes so the row can tell when its background jobs end, and rerouting to a fallback cwd when the session cwd has vanished. */
function createMarkedBashTool(pi: ExtensionAPI, cwd: string) { // coverage-ignore: tool-rows.ts runs only inside pi
	const source = createBashTool(cwd);
	return {
		...source,
		async execute(id: string, params: any, ...more: any[]) {
			const tool = createBashTool(cwd, { operations: cappedBashOperations({ session: more[2]?.sessionManager }), spawnHook: (spawn: any) => ({ ...spawn, env: { ...spawn.env, [BACKGROUND_MARKER]: id } }) }); // coverage-ignore: tool-rows.ts runs only inside pi
			const execute = withCwdFallback((id2, params2, ...rest) => (tool.execute as any).call(tool, id2, params2, ...rest), () => recordGuard(pi, "cwd-fallback")); // coverage-ignore: tool-rows.ts runs only inside pi
			// A failed or aborted call's processes are killed with it: watch only calls that returned.
			const result = await execute(id, params, ...more);
			await watchBackground(id, String(params?.command ?? ""));
			return result;
		},
	};
}

/** Pi's write tool, capturing a per-call `details.diff` through its operations seam. */
function createDiffingWriteTool(cwd: string) {
	const source = createWriteTool(cwd);
	return {
		...source,
		async execute(id: string, params: any, signal: any, onUpdate: any, context: any) {
			let diff = "";
			const tool = createWriteTool(cwd, {
				operations: {
					mkdir: async (dir: string) => {
						await mkdir(dir, { recursive: true });
					},
					writeFile: async (path: string, content: string) => {
						let previous = "";
						try {
							previous = await readFile(path, "utf8");
						} catch (error: any) {
							if (error?.code !== "ENOENT") throw error;
						}
						await mkdir(dirname(path), { recursive: true });
						await writeFile(path, content, "utf8");
						diff = generateDiffString(previous, content).diff;
					},
				},
			});
			const result: any = await (tool.execute as any).call(tool, id, params, signal, onUpdate, context);
			return { ...result, details: { ...(result?.details ?? {}), diff } };
		},
	};
}

export default function (pi: ExtensionAPI) {
	const cwd = process.cwd();
	const owned = new Set<string>(BUILTIN_TOOLS);
	const startedAt = new Map<string, number>();
	// Result timestamps of the session's tool calls, for start times of results saved before `details.startedAt`.
	const resultTimestamps = new Map<string, number>();
	const timers = new Map<string, ReturnType<typeof setInterval>>();
	const stopTimer = (id: string) => {
		clearInterval(timers.get(id));
		timers.delete(id);
	};
	const stopAll = () => {
		for (const timer of timers.values()) clearInterval(timer);
		timers.clear();
	};
	const codemodeActive = () => {
		try {
			return pi.getActiveTools().includes("codemode");
		} catch {
			return false;
		}
	};

	/** renderCall draws only while running, renderResult only once settled: one owner per phase. */
	const renderers = (name: string) => ({
		renderShell: "self" as const,
		renderCall(args: any, theme: any, context: any) {
			if (!context?.isPartial) return new Container();
			const id = context.toolCallId ?? "";
			if (!startedAt.has(id)) startedAt.set(id, Date.now());
			if (context.invalidate && !timers.has(id)) {
				const timer = setInterval(() => context.invalidate(), SPIN_MS);
				timer.unref?.();
				timers.set(id, timer);
			}
			const elapsed = () => Date.now() - (startedAt.get(id) ?? Date.now());
			return new Rows((gutter) => buildRow(name, context.args ?? args ?? {}, {}, { isPartial: true, elapsedMs: elapsed(), gutter }), {
				dim: true,
				pad: context.outputPad,
				phase: activityPhase(Date.now()),
				gutter: () => gutterText(startedAt.get(id), elapsed(), muted),
				live: true,
			});
		},
		renderResult(result: any, options: any, theme: any, context: any) {
			if (options?.isPartial ?? context?.isPartial) return new Container();
			const id = context?.toolCallId ?? "";
			stopTimer(id);
			const started = startedAt.get(id);
			const persisted = Number(result?.details?.piTidyElapsedMs);
			const elapsedMs = Number.isFinite(persisted)
				? persisted
				: typeof context?.durationMs === "number"
					? context.durationMs
					: started === undefined
						? undefined
						: Date.now() - started;
			const isError = context?.isError ?? result?.isError ?? false;
			const expanded = options?.expanded ?? context?.expanded;
			const args = context?.args ?? {};
			const inBackground = shared.backgroundBash.has(id);
			if (inBackground && context?.invalidate) shared.backgroundBash.set(id, () => context.invalidate());
			return new Rows((gutter) => buildRow(name, args, result, { isError, expanded, elapsedMs, gutter }), {
				dim: true,
				pad: context?.outputPad,
				lead: inBackground ? backgroundLead(Date.now()) : undefined,
				live: inBackground,
				gutter: () => gutterText(startOf(result?.details, resultTimestamps.get(id)) ?? started, elapsedMs, muted),
				right: inBackground
					? () => muted(shared.activity.get(id) ?? "")
					: !isError && (name === "edit" || name === "write") && typeof args.path === "string"
						? () => muted(statLine(args.path, result?.details?.diff))
						: undefined,
			});
		},
	});

	const sources: Record<string, any> = {
		read: createReadTool(cwd),
		write: createDiffingWriteTool(cwd),
		edit: createEditTool(cwd),
		bash: createMarkedBashTool(pi, cwd), // coverage-ignore: tool-rows.ts runs only inside pi
		grep: createGrepTool(cwd),
		find: createFindTool(cwd),
		ls: createLsTool(cwd),
	};
	for (const name of BUILTIN_TOOLS) pi.registerTool({ ...composeTool(sources[name], codemodeActive), ...renderers(name) } as any);

	// Pi's own codemode (Pi >= 0.99) with the row renderers and a required `// @reasoning:` line. The
	// schema object stays Pi's: the MCP adapter recognizes codemode by schema identity. Registered at
	// session_start, not during load, so Pi does not drop its built-in codemode extension with a warning.
	let codemodeRegistered = false;
	pi.on("session_start", async () => {
		if (codemodeRegistered) return;
		const source = captureCodemodeDefinition(pi, (host as Record<string, unknown>).createCodemodeExtension);
		if (!source) return;
		codemodeRegistered = true;
		owned.add(CODEMODE_TOOL);
		pi.registerTool({
			...source,
			promptGuidelines: [...(source.promptGuidelines ?? []), CODEMODE_REASONING_GUIDELINE],
			async execute(id: string, params: any, ...more: any[]) {
				if (!scriptReasoning(params?.code)) throw new Error(MISSING_REASONING_ERROR);
				return source.execute.call(source, id, params, ...more);
			},
			...renderers(CODEMODE_TOOL),
		} as any);
	});

	let currentTurn: TurnDiff[] = [];
	let lastTurn: TurnDiff[] = [];
	const pathByCallId = new Map<string, string>();
	const isFileChange = (name: string) => name === "edit" || name === "write";

	// Pi's working indicator in the editor border marks the model at work, as three dots bouncing like a
	// running row's icons; while tools run, their rows animate instead.
	let toolsRunning = 0;
	const showWorking = (visible: boolean) => {
		try {
			const theme = shared.ui?.theme;
			if (visible)
				shared.ui?.setWorkingIndicator?.({
					frames: activityDots((text) => (theme?.fg ? theme.fg("accent", text) : text)),
					intervalMs: ACTIVITY_MS,
				});
			else shared.ui?.setWorkingIndicator?.({ frames: [] });
		} catch {}
	};
	const resetWorking = () => {
		toolsRunning = 0;
		showWorking(true);
	};
	pi.on("tool_execution_start", async (e: any) => {
		if (toolsRunning++ === 0) showWorking(false);
		if (owned.has(e.toolName) && !startedAt.has(e.toolCallId)) startedAt.set(e.toolCallId, Date.now());
		if (!owned.has(e.toolName)) shared.started.set(e.toolCallId, Date.now());
		if (isFileChange(e.toolName) && typeof e.args?.path === "string") pathByCallId.set(e.toolCallId, e.args.path);
	});
	pi.on("tool_execution_end", async (e: any) => {
		if (toolsRunning > 0 && --toolsRunning === 0) showWorking(true);
		stopTimer(e.toolCallId);
		if (!isFileChange(e.toolName)) return;
		const path = pathByCallId.get(e.toolCallId);
		pathByCallId.delete(e.toolCallId);
		if (!e.isError) currentTurn.push({ tool: e.toolName, path: path ?? "(unknown)", diff: String(e.result?.details?.diff ?? "") });
	});
	// Persist elapsed time so rows in reloaded sessions keep it (key kept from the original port).
	pi.on("tool_result", async (e: any) => {
		if (!owned.has(e.toolName)) return;
		const started = startedAt.get(e.toolCallId);
		if (started === undefined) return;
		return { details: { ...(e.details ?? {}), startedAt: started, piTidyElapsedMs: Math.max(0, Date.now() - started) } };
	});
	pi.on("input", async (e: any) => {
		const text = expandClipboardLabels(e.text, clipboardImages);
		return text === e.text ? { action: "continue" } : { action: "transform", text };
	});
	pi.on("session_start", async (_e: any, ctx: any) => {
		shared.ui = ctx.ui;
		resetWorking();
		shared.started.clear();
		shared.background.clear();
		shared.backgroundBash.clear();
		for (const unsubscribe of shared.agentWatches.values()) unsubscribe();
		shared.agentWatches.clear();
		shared.activity.clear();
		shared.bashLogs.clear();
		shared.agentTotals.clear();
		shared.backgroundFinal.clear();
		shared.spinning.clear();
		clipboardImages.clear();
		draftThumbs.clear();
		draftEditor = undefined;
		ctx.ui.setWidget?.("pibbi-draft-images", (tui: any) => {
			writeTerminal = (data) => tui.terminal?.write(data);
			return draftImagesWidget;
		});
		resultTimestamps.clear();
		for (const entry of ctx.sessionManager.getEntries()) {
			const m = entry?.type === "message" ? entry.message : undefined;
			if (m?.role === "toolResult" && typeof m.timestamp === "number") resultTimestamps.set(m.toolCallId, m.timestamp);
		}
	});
	// "Last turn" is the last agent run (one user prompt); Pi's turn_end fires per LLM call.
	pi.on("agent_start", async () => {
		currentTurn = [];
		pathByCallId.clear();
	});
	pi.on("agent_end", async () => {
		resetWorking();
		lastTurn = currentTurn;
		currentTurn = [];
	});
	pi.on("turn_end", async () => {
		startedAt.clear();
		stopAll();
	});
	pi.on("session_shutdown", async () => {
		stopAll();
		shared.spinning.clear();
	});
	const backgroundEnded = (info: any) => {
		if (typeof info?.id !== "string") return;
		shared.agentTotals.set(info.id, { tokens: info.tokens?.total ?? 0, toolUses: info.toolUses ?? 0 });
		const callId = shared.background.get(info.id);
		if (callId === undefined) return;
		shared.background.delete(info.id);
		shared.backgroundFinal.set(callId, finite(info.durationMs) ? info.durationMs : 0);
		shared.agentWatches.get(info.id)?.();
		shared.agentWatches.delete(info.id);
		shared.activity.delete(info.id);
		for (const row of shared.spinning) row.ui?.requestRender?.();
	};
	pi.events.on("subagents:completed", backgroundEnded);
	pi.events.on("subagents:failed", backgroundEnded);

	pi.registerMessageRenderer(DIFF_MSG_TYPE, (message: any) => new Rows(message.details?.rows ?? String(message.content ?? "").split("\n"), { pad: 1 }));
	const showLastTurnDiff = (ctx: any) => {
		if (!lastTurn.length) {
			ctx.ui.notify("No file changes recorded in the last turn.", "info");
			return;
		}
		const rows = buildTurnDiffBlock(lastTurn);
		pi.sendMessage({ customType: DIFF_MSG_TYPE, content: rows.join("\n"), display: true, details: { rows } });
	};
	pi.registerCommand("diff", {
		description: "Show file changes (edit/write diffs) from the last turn",
		handler: async (_args, ctx) => showLastTurnDiff(ctx),
	});
	pi.registerShortcut("ctrl+shift+o", {
		description: "Show file changes from the last turn",
		handler: async (ctx) => showLastTurnDiff(ctx),
	});
}
