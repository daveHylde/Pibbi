/**
 * Hr. Nilson: the seams worth pinning are the frame art (uniform dimensions so
 * the widget never jitters) and the mode wiring (session_start installs the
 * widget and the spinner, agent_start/agent_end switch the pose).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import nilsonExtension, {
	NilsonComponent,
	IDLE_FRAMES,
	WORK_FRAMES,
	INDICATOR_FRAMES,
	type NilsonEvent,
	type NilsonContext,
} from "../extensions/nilson.ts";

function uniform(frames: string[][]): void {
	assert.ok(frames.length > 0);
	for (const frame of frames) {
		assert.ok(frame.length > 0);
		assert.ok(new Set(frame.map((line) => line.length)).size === 1, "frame rows must align");
	}
}

test("frame art is uniform and non-empty", () => {
	uniform(IDLE_FRAMES);
	uniform(WORK_FRAMES);
	assert.equal(IDLE_FRAMES[0]!.length, WORK_FRAMES[0]!.length, "poses must share row count");
	assert.ok(INDICATOR_FRAMES.every((f) => f.length > 0));
});

test("component cycles frames and pads to width", () => {
	const component = new NilsonComponent({ requestRender() {} }, { fg: (_c, t) => t });
	try {
		assert.equal(component.frame(), IDLE_FRAMES[0]);
		const lines = component.render(20);
		assert.equal(lines.length, IDLE_FRAMES[0].length + 1, "monkey plus nameplate");
		assert.ok(lines.slice(0, -1).every((line) => line.length === 20), "render pads monkey rows to width");
		assert.ok(lines.at(-1)!.includes("Hr. Nilson"), "nameplate under the monkey");
	} finally {
		component.stop();
	}
});

test("component switches pose with mode", () => {
	const component = new NilsonComponent({ requestRender() {} }, { fg: (_c, t) => t });
	try {
		component.setMode("work");
		assert.equal(component.frame(), WORK_FRAMES[0]);
		component.setMode("idle");
		assert.equal(component.frame(), IDLE_FRAMES[0]);
	} finally {
		component.stop();
	}
});

interface Recording {
	factories: ((
		tui: { requestRender(): void },
		theme: { fg(color: string, text: string): string },
	) => NilsonComponent)[];
	indicator?: { frames: string[]; intervalMs?: number };
	handlers: Map<string, (event: NilsonEvent, ctx: NilsonContext) => void>;
}

function recordingPi(): { pi: Parameters<typeof nilsonExtension>[0]; rec: Recording } {
	const rec: Recording = { handlers: new Map(), factories: [] };
	const pi = {
		on(event: string, handler: () => void) {
			rec.handlers.set(event, handler);
		},
	} as Parameters<typeof nilsonExtension>[0];
	return { pi, rec };
}

test("disposed component is inert: no timer resurrection via setMode", () => {
	const component = new NilsonComponent({ requestRender() {} }, { fg: (_c, t) => t });
	component.dispose();
	assert.equal(component.disposed, true);
	component.setMode("work");
	assert.equal(component.frame(), IDLE_FRAMES[0], "pose frozen after dispose");
});

test("session_start re-registers after the host clears the widget", () => {
	const { pi, rec } = recordingPi();
	nilsonExtension(pi);
	const ui = {
		setWidget(
			_key: string,
			factory: (tui: { requestRender(): void }, theme: { fg(color: string, text: string): string }) => NilsonComponent,
		) {
			rec.factories.push(factory);
		},
		setWorkingIndicator(spec: { frames: string[]; intervalMs?: number }) {
			rec.indicator = spec;
		},
	};
	const ctx = { ui } as NilsonContext;

	rec.handlers.get("session_start")!({ type: "session_start" } as NilsonEvent, ctx);
	const first = rec.factories[0]!({ requestRender() {} }, { fg: (_c, t) => t });
	first.dispose(); // host teardown on /new, /resume, /fork, /reload

	rec.handlers.get("session_start")!({ type: "session_start" } as NilsonEvent, ctx);
	assert.equal(rec.factories.length, 2, "widget re-installed after teardown");
	const second = rec.factories[1]!({ requestRender() {} }, { fg: (_c, t) => t });
	try {
		assert.equal(second.disposed, false, "replacement alive");
	} finally {
		second.stop();
	}
	first.stop();
});

test("session_start installs widget and spinner, events switch pose", () => {
	const { pi, rec } = recordingPi();
	nilsonExtension(pi);
	assert.ok(rec.handlers.has("session_start") && rec.handlers.has("agent_start") && rec.handlers.has("agent_end"));

	const ui = {
		setWidget(
			_key: string,
			factory: (tui: { requestRender(): void }, theme: { fg(color: string, text: string): string }) => NilsonComponent,
		) {
			rec.factories.push(factory);
		},
		setWorkingIndicator(spec: { frames: string[]; intervalMs?: number }) {
			rec.indicator = spec;
		},
	};

	rec.handlers.get("session_start")!({ type: "session_start" } as NilsonEvent, { ui } as NilsonContext);
	assert.equal(rec.factories.length, 1, "widget installed");
	assert.deepEqual(rec.indicator?.frames, INDICATOR_FRAMES);

	const component = rec.factories[0]!({ requestRender() {} }, { fg: (_c: string, t: string) => t });
	try {
		assert.equal(component.frame(), IDLE_FRAMES[0], "idle while no agent is running");

		rec.handlers.get("agent_start")!({ type: "agent_start" } as NilsonEvent, { ui } as NilsonContext);
		assert.equal(component.frame(), WORK_FRAMES[0], "swinging while working");

		rec.handlers.get("agent_end")!({ type: "agent_end" } as NilsonEvent, { ui } as NilsonContext);
		assert.equal(component.frame(), IDLE_FRAMES[0], "back to sitting");
	} finally {
		component.stop();
	}
});
