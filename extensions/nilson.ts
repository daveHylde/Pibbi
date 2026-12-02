/**
 * Hr. Nilson — Pibbi's animated mascot monkey.
 *
 * A widget above the editor that draws a little ASCII monkey with big round
 * ears and a curly tail. He sits and blinks while the agent is idle, and
 * swings from a branch with both arms while the agent is working
 * (`agent_start` … `agent_end`). While busy, the spinner slot gets a matching
 * tiny monkey face, so the whole status row stays in character.
 *
 * The interfaces below mirror the host extension API this file uses
 * (`pi.on`, `ctx.ui.setWidget`, `ctx.ui.setWorkingIndicator`) so the file
 * typechecks without the host package installed.
 */

/** TUI handle: request a repaint when a frame advances. */
interface NilsonTui {
	requestRender(): void;
}

/** Theme handle: color text with the active theme's palette. */
interface NilsonTheme {
	fg(color: string, text: string): string;
}

interface NilsonUi {
	setWidget(key: string, factory: (tui: NilsonTui, theme: NilsonTheme) => NilsonComponent): void;
	setWorkingIndicator(spec: { frames: string[]; intervalMs?: number }): void;
}

export interface NilsonEvent {
	type: string;
}

export interface NilsonContext {
	ui: NilsonUi;
}

interface NilsonPi {
	on(event: string, handler: (event: NilsonEvent, ctx: NilsonContext) => Promise<void> | void): void;
}

const IDLE_INTERVAL_MS = 500;
const WORK_INTERVAL_MS = 180;

/** Sitting: tail swish right, tail swish left, blink. */
export const IDLE_FRAMES: string[][] = [
	[
		"      ∧∧      ∿ ",
		"     (ö‿ö)     ∿",
		"    <(   )>     ",
		"     J   L      ",
		"                ",
	],
	[
		"      ∧∧        ",
		"     (ö‿ö)      ",
		"    <(   )> ∿   ",
		"     J   L  ∿   ",
		"                ",
	],
	[
		"      ∧∧      ∿ ",
		"     (˘‿˘)     ∿",
		"    <(   )>     ",
		"     J   L      ",
		"                ",
	],
];

/** Working: hanging from a branch, swinging left/right. */
export const WORK_FRAMES: string[][] = [
	[
		" ═══════╤═══   ",
		"        ∧∧     ",
		"       (ö‿ö)   ",
		"        | |    ",
		"        J L    ",
	],
	[
		" ═══════╤═══   ",
		"     ∧∧        ",
		"    (ö‿ö)      ",
		"     | |       ",
		"     J L       ",
	],
];

export const INDICATOR_FRAMES = ["(ö‿ö)", "(ö-ö)", "(ö‿ö)", "(öoö)"];

export class NilsonComponent {
	private readonly tui: NilsonTui;
	private readonly theme: NilsonTheme;
	private frames: string[][];
	private intervalMs: number;
	private pos = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	private dead = false;
	private cachedLines: string[] | null = null;
	private cachedWidth = 0;
	private cachedPos = -1;

	constructor(tui: NilsonTui, theme: NilsonTheme, mode: "idle" | "work" = "idle") {
		this.tui = tui;
		this.theme = theme;
		this.frames = mode === "idle" ? IDLE_FRAMES : WORK_FRAMES;
		this.intervalMs = mode === "idle" ? IDLE_INTERVAL_MS : WORK_INTERVAL_MS;
		this.start();
	}

	/** Host teardown hook (Component & { dispose?(): void }) — also used by tests. */
	dispose(): void {
		this.dead = true;
		this.stop();
	}

	/** True once dispose() ran; the extension re-registers after this. */
	get disposed(): boolean {
		return this.dead;
	}

	/** Stop the animation timer. */
	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	setMode(mode: "idle" | "work"): void {
		if (this.dead) return;
		const frames = mode === "idle" ? IDLE_FRAMES : WORK_FRAMES;
		const intervalMs = mode === "idle" ? IDLE_INTERVAL_MS : WORK_INTERVAL_MS;
		if (frames === this.frames) return;
		this.frames = frames;
		this.intervalMs = intervalMs;
		this.pos = 0;
		this.cachedLines = null;
		this.restart();
	}

	frame(): string[] {
		return this.frames[this.pos % this.frames.length]!;
	}

	render(width: number): string[] {
		if (width === this.cachedWidth && this.cachedPos === this.pos && this.cachedLines) {
			return this.cachedLines;
		}
		const lines = this.frame();
		this.cachedLines = lines.map((line) =>
			this.theme.fg("accent", line.slice(0, width).padEnd(width)),
		);
		this.cachedLines.push(this.theme.fg("dim", "Hr. Nilson".slice(0, width).padEnd(width)));
		this.cachedWidth = width;
		this.cachedPos = this.pos;
		return this.cachedLines;
	}

	invalidate(): void {
		this.cachedLines = null;
	}

	private start(): void {
		if (this.dead) return;
		this.timer = setInterval(() => {
			this.pos++;
			this.cachedLines = null;
			this.tui.requestRender();
		}, this.intervalMs);
	}

	private restart(): void {
		this.stop();
		this.start();
	}
}

export default function nilsonExtension(pi: NilsonPi): void {
	let component: NilsonComponent | null = null;

	pi.on("session_start", (_event, ctx) => {
		// The host clears widgets (and re-emits session_start) on /new, /resume,
		// /fork and /reload — re-register whenever the current one is gone.
		if (component && !component.disposed) return;
		ctx.ui.setWidget("nilson", (tui, theme) => {
			component?.dispose(); // host may rebuild the widget; don't orphan the old timer
			component = new NilsonComponent(tui, theme);
			return component;
		});
		ctx.ui.setWorkingIndicator({ frames: INDICATOR_FRAMES, intervalMs: 220 });
	});
	pi.on("agent_start", () => {
		component?.setMode("work");
	});
	pi.on("agent_end", () => {
		component?.setMode("idle");
	});
}
