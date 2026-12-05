/**
 * Resume picker: the command registration (recording fake of the extension
 * API), the metadata loader (temp session files) and the picker list (driven
 * by keystrokes, rendered to plain lines).
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import resumePickerExtension, {
	COMMAND_NAME,
	loadSessionMetas,
	SessionPicker,
	type PickerContext,
	type PickerKeybindings,
	type ResumePickerPi,
} from "../extensions/resume-picker/index.ts";
import type { SessionRow } from "../extensions/resume-picker/session-index.ts";

/** The host surface, recorded: every command the extension registers. */
function recordingPi() {
	const commands: Array<{ name: string; description: string; handler: (args: string, ctx: PickerContext) => unknown }> = [];
	const pi: ResumePickerPi = {
		registerCommand: (name, options) => {
			commands.push({ name, description: options.description, handler: options.handler });
		},
	};
	return { pi, commands };
}

/** Keys as the default bindings send them. */
const KEYS = { up: "\x1b[A", down: "\x1b[B", enter: "\r", escape: "\x1b" };
const keybindings: PickerKeybindings = {
	matches: (data, id) =>
		({
			"tui.select.up": KEYS.up,
			"tui.select.down": KEYS.down,
			"tui.select.confirm": KEYS.enter,
			"tui.select.cancel": KEYS.escape,
		})[id] === data,
};
const plainTheme = { fg: (_color: string, text: string) => text };

/** Writes a session file: one JSON entry per line, mtime set to `modified` (ms). */
function writeSession(dir: string, file: string, entries: unknown[], modified = 1_700_000_000_000): string {
	const path = join(dir, file);
	writeFileSync(path, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
	utimesSync(path, modified / 1000, modified / 1000);
	return path;
}

const header = (extra: object = {}) => ({ type: "session", version: 3, id: "id", timestamp: "t", cwd: "/repo", ...extra });
const userMessage = (content: unknown) => ({ type: "message", id: "m", message: { role: "user", content } });
const sessionName = (name: string) => ({ type: "session_info", id: "n", name });

test("extension_Registered_UnderSessionsBecauseBuiltinResumeWinsTheName", () => {
	const { pi, commands } = recordingPi();
	resumePickerExtension(pi);
	assert.deepEqual(
		commands.map((c) => c.name),
		["sessions"],
	);
	assert.equal(COMMAND_NAME, "sessions");
});

test("command_RowPicked_SwitchesToThatSession", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		const path = writeSession(dir, "a.jsonl", [header(), userMessage("fix the bug")]);
		const { pi, commands } = recordingPi();
		resumePickerExtension(pi);
		const switched: string[] = [];
		let shownRows: string[] = [];
		const ctx: PickerContext = {
			hasUI: true,
			sessionManager: { getSessionDir: () => dir },
			ui: {
				notify: () => undefined,
				custom: async (factory) => {
					let result: unknown;
					const picker = factory({ requestRender: () => undefined }, plainTheme, keybindings, (r) => {
						result = r;
					});
					shownRows = picker.render(80);
					picker.handleInput?.(KEYS.enter);
					return result as never;
				},
			},
			switchSession: async (p) => {
				switched.push(p);
				return { cancelled: false };
			},
		};
		await commands[0]!.handler("", ctx);
		assert.ok(shownRows.some((line) => line.includes("fix the bug")));
		assert.deepEqual(switched, [path]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("command_PickerCancelled_DoesNotSwitch", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		writeSession(dir, "a.jsonl", [header(), userMessage("fix the bug")]);
		const { pi, commands } = recordingPi();
		resumePickerExtension(pi);
		const switched: string[] = [];
		const ctx: PickerContext = {
			hasUI: true,
			sessionManager: { getSessionDir: () => dir },
			ui: { notify: () => undefined, custom: async () => undefined as never },
			switchSession: async (p) => {
				switched.push(p);
				return { cancelled: false };
			},
		};
		await commands[0]!.handler("", ctx);
		assert.deepEqual(switched, []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("command_NoMainSessions_NotifiesInsteadOfOpeningPicker", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		const { pi, commands } = recordingPi();
		resumePickerExtension(pi);
		const notices: string[] = [];
		let opened = false;
		const ctx: PickerContext = {
			hasUI: true,
			sessionManager: { getSessionDir: () => dir },
			ui: {
				notify: (message) => {
					notices.push(message);
				},
				custom: async () => {
					opened = true;
					return undefined as never;
				},
			},
			switchSession: async () => ({ cancelled: false }),
		};
		await commands[0]!.handler("", ctx);
		assert.equal(opened, false);
		assert.deepEqual(notices, ["No sessions to resume in this folder."]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadSessionMetas_SessionFiles_ReadsHeaderNameFirstUserMessageAndMtime", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		const main = writeSession(
			dir,
			"main.jsonl",
			[
				header(),
				{ type: "message", id: "s", message: { role: "system", content: "system prompt" } },
				userMessage([
					{ type: "text", text: "fix" },
					{ type: "image", data: "x" },
					{ type: "text", text: "the bug" },
				]),
				userMessage("second message"),
				sessionName("first name"),
				{ type: "message", id: "a", message: { role: "assistant", content: 'says "type":"session_info"' } },
				sessionName("renamed later"),
			],
			1_700_000_100_000,
		);
		const child = writeSession(dir, "child.jsonl", [header({ parentSession: main }), sessionName("Explore#68aefe9a")]);
		writeFileSync(join(dir, "notes.txt"), "not a session");
		writeSession(dir, "broken.jsonl", [{ type: "message" }]);

		const metas = await loadSessionMetas(dir);
		const byPath = new Map(metas.map((m) => [m.path, m]));
		assert.equal(metas.length, 2);
		assert.deepEqual(byPath.get(main), {
			path: main,
			name: "renamed later",
			parentSessionPath: undefined,
			modified: 1_700_000_100_000,
			firstMessage: "fix the bug",
		});
		assert.equal(byPath.get(child)?.parentSessionPath, main);
		assert.equal(byPath.get(child)?.name, "Explore#68aefe9a");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadSessionMetas_FirstUserMessageWithoutText_UsesNextOneWithText", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		const path = writeSession(dir, "a.jsonl", [header(), userMessage([{ type: "image", data: "x" }]), userMessage("describe it")]);
		const [meta] = await loadSessionMetas(dir);
		assert.equal(meta?.path, path);
		assert.equal(meta?.firstMessage, "describe it");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadSessionMetas_LargeSession_NameAndMessagePastFirstMegabytesFound", async () => {
	const dir = mkdtempSync(join(tmpdir(), "resume-picker-"));
	try {
		const filler = (id: string) => ({ type: "message", id, message: { role: "assistant", content: "z".repeat(700_000) } });
		writeSession(dir, "big.jsonl", [
			header(),
			filler("f1"),
			filler("f2"),
			userMessage("late first message"),
			filler("f3"),
			sessionName("late name"),
			filler("f4"),
		]);
		const [meta] = await loadSessionMetas(dir);
		assert.equal(meta?.firstMessage, "late first message");
		assert.equal(meta?.name, "late name");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loadSessionMetas_MissingDirectory_Empty", async () => {
	assert.deepEqual(await loadSessionMetas(join(tmpdir(), "resume-picker-does-not-exist")), []);
});

const rows: SessionRow[] = [
	{ path: "/s/new.jsonl", title: "newest work", modified: 1_000_000 - 5 * 60_000 },
	{ path: "/s/old.jsonl", title: "older work", modified: 1_000_000 - 3 * 3_600_000 },
];

test("SessionPicker_Render_ShowsTitleAndAgePerRow", () => {
	const picker = new SessionPicker(rows, 1_000_000, plainTheme, keybindings, () => undefined);
	const lines = picker.render(60);
	const newest = lines.find((l) => l.includes("newest work"));
	const older = lines.find((l) => l.includes("older work"));
	assert.ok(newest?.trimEnd().endsWith("5m"), newest);
	assert.ok(older?.trimEnd().endsWith("3h"), older);
	assert.ok(lines.indexOf(newest!) < lines.indexOf(older!));
});

test("SessionPicker_LongTitle_CutToRowWidth", () => {
	const long: SessionRow[] = [{ path: "/s/a.jsonl", title: "x".repeat(200), modified: 1_000_000 }];
	const picker = new SessionPicker(long, 1_000_000, plainTheme, keybindings, () => undefined);
	for (const line of picker.render(40)) assert.ok(visibleWidth(line) <= 40, line);
	assert.ok(picker.render(40).some((l) => l.includes("x…")));
});

test("SessionPicker_WideCharacterTitle_FitsTerminalColumns", () => {
	const wide: SessionRow[] = [{ path: "/s/a.jsonl", title: "修复登录错误".repeat(10), modified: 1_000_000 }];
	const picker = new SessionPicker(wide, 1_000_000, plainTheme, keybindings, () => undefined);
	for (const line of picker.render(40)) assert.ok(visibleWidth(line) <= 40, line);
});

test("SessionPicker_NarrowerThanAge_FitsWidth", () => {
	const picker = new SessionPicker(rows, 1_000_000, plainTheme, keybindings, () => undefined);
	for (const line of picker.render(3)) assert.ok(visibleWidth(line) <= 3, JSON.stringify(line));
});

test("SessionPicker_DownThenEnter_PicksSecondRow", () => {
	const picked: Array<string | undefined> = [];
	const picker = new SessionPicker(rows, 1_000_000, plainTheme, keybindings, (p) => picked.push(p));
	picker.handleInput(KEYS.down);
	picker.handleInput(KEYS.enter);
	assert.deepEqual(picked, ["/s/old.jsonl"]);
});

test("SessionPicker_UpAtTop_StaysOnFirstRow", () => {
	const picked: Array<string | undefined> = [];
	const picker = new SessionPicker(rows, 1_000_000, plainTheme, keybindings, (p) => picked.push(p));
	picker.handleInput(KEYS.up);
	picker.handleInput(KEYS.enter);
	assert.deepEqual(picked, ["/s/new.jsonl"]);
});

test("SessionPicker_Escape_PicksNothing", () => {
	const picked: Array<string | undefined> = [];
	const picker = new SessionPicker(rows, 1_000_000, plainTheme, keybindings, (p) => picked.push(p));
	picker.handleInput(KEYS.escape);
	assert.deepEqual(picked, [undefined]);
});
