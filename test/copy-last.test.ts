/**
 * Copy-last: the two seams worth pinning are the ones that decide what gets
 * copied and through which tool — `assistantText` (what counts as the model's
 * answer) and `clipboardCommand` (which tool this session offers).
 *
 * The clipboard itself is stubbed through the injected spawn: no test spawns a
 * real clipboard tool, and no test waits for one, which is the whole point of
 * awaiting `spawn` rather than the process exit.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import copyLastExtension, {
	assistantText,
	clipboardCommand,
	copyToClipboard,
	NOTICES,
	type ClipboardEnvironment,
	type CopyLastContext,
	type CopyLastPi,
	type CopyLastUi,
	type SpawnLike,
} from "../extensions/copy-last.ts";

/** A spawn stub that reports the events the module waits for, and records the write. */
function stubSpawn(outcome: "spawn" | "error") {
	const calls: Array<{ command: string; args: string[] }> = [];
	const written: string[] = [];
	let unrefs = 0;
	const spawnImpl = ((command: string, args: string[]) => {
		calls.push({ command, args });
		return {
			stdin: {
				end: (text?: string) => {
					written.push(text ?? "");
				},
				on: () => undefined,
			},
			once: (event: string, listener: (error?: Error) => void) => {
				if (event === outcome) queueMicrotask(() => listener(new Error("stub")));
				return undefined;
			},
			unref: () => {
				unrefs++;
			},
		};
	}) as unknown as SpawnLike;
	return { spawnImpl, calls, written, unrefs: () => unrefs };
}

/** The host surface, recorded: every registration the extension makes. */
function recordingPi() {
	const commands: Array<{ name: string; description: string; handler: (args: string, ctx: CopyLastContext) => unknown }> = [];
	const shortcuts: Array<{ shortcut: string; description: string; handler: (ctx: CopyLastContext) => unknown }> = [];
	const handlers: Array<(event: { message?: unknown }) => unknown> = [];
	const pi: CopyLastPi = {
		on: (_event, handler) => {
			handlers.push(handler);
		},
		registerCommand: (name, options) => {
			commands.push({ name, description: options.description, handler: options.handler });
		},
		registerShortcut: (shortcut, options) => {
			shortcuts.push({ shortcut, description: options.description, handler: options.handler });
		},
	};
	return { pi, commands, shortcuts, handlers };
}

/** A UI that records notifications and answers the editor with `answer`. */
function recordingUi(answer?: string) {
	const notices: Array<{ message: string; kind?: string }> = [];
	const edits: Array<{ title: string; text: string }> = [];
	const ui: CopyLastUi = {
		notify: (message, kind) => {
			notices.push({ message, kind });
		},
		editor: async (title, text) => {
			edits.push({ title, text });
			return answer;
		},
	};
	return { ui, notices, edits };
}

test("assistantText takes the text of an assistant reply", () => {
	assert.equal(assistantText({ role: "assistant", content: "all done" }), "all done");
	assert.equal(
		assistantText({
			role: "assistant",
			content: [
				{ type: "thinking", text: "hmm" },
				{ type: "text", text: "first" },
				{ type: "toolCall", id: "1" },
				{ type: "text", text: "second" },
			],
		}),
		"first\nsecond",
	);
});

test("assistantText ignores anything that is not the model's answer", () => {
	assert.equal(assistantText({ role: "user", content: "do the thing" }), null);
	assert.equal(assistantText({ role: "assistant", content: "   " }), null);
	assert.equal(assistantText({ role: "assistant", content: [{ type: "thinking", text: "only thinking" }] }), null);
	assert.equal(assistantText(undefined), null);
	assert.equal(assistantText({ role: "assistant", content: 42 }), null);
});

test("clipboardCommand picks the tool this session offers", () => {
	const cases: Array<[string, ClipboardEnvironment, string | undefined, string[] | null]> = [
		["macOS", { DISPLAY: ":0" }, "darwin", ["pbcopy"]],
		["Termux", { TERMUX_VERSION: "0.118", WAYLAND_DISPLAY: "wayland-0" }, "linux", ["termux-clipboard-set"]],
		["WSL (WSLg sets DISPLAY)", { WSL_DISTRO_NAME: "Ubuntu", DISPLAY: ":0" }, "linux", ["clip.exe"]],
		["WSL without a distro name", { WSLENV: "", DISPLAY: ":0" }, "linux", ["clip.exe"]],
		["Wayland", { WAYLAND_DISPLAY: "wayland-1" }, "linux", ["wl-copy", "--type", "text/plain"]],
		["X11", { DISPLAY: ":0" }, "linux", ["xclip", "-selection", "clipboard"]],
		["headless", {}, "linux", null],
	];
	for (const [name, env, platform, expected] of cases) {
		assert.deepEqual(clipboardCommand(env, platform), expected, name);
	}
});

test("copyToClipboard feeds a started tool and lets go of it", async () => {
	const stub = stubSpawn("spawn");
	const result = await copyToClipboard("hello", {
		env: { WAYLAND_DISPLAY: "wayland-1" },
		platform: "linux",
		spawnImpl: stub.spawnImpl,
	});
	assert.deepEqual(result, { copied: true, command: ["wl-copy", "--type", "text/plain"] });
	assert.deepEqual(stub.calls, [{ command: "wl-copy", args: ["--type", "text/plain"] }]);
	assert.deepEqual(stub.written, ["hello"]);
	assert.equal(stub.unrefs(), 1, "a started tool is unref'd so Pi can exit");
});

test("copyToClipboard reports a tool that will not start instead of throwing", async () => {
	const stub = stubSpawn("error");
	const result = await copyToClipboard("hello", {
		env: { DISPLAY: ":0" },
		platform: "linux",
		spawnImpl: stub.spawnImpl,
	});
	assert.deepEqual(result, { copied: false, why: "spawn-failed", command: ["xclip", "-selection", "clipboard"] });
	assert.equal(stub.unrefs(), 0);
});

test("copyToClipboard says so when the session has no clipboard tool", async () => {
	const stub = stubSpawn("spawn");
	const result = await copyToClipboard("hello", { env: {}, platform: "linux", spawnImpl: stub.spawnImpl });
	assert.deepEqual(result, { copied: false, why: "no-tool" });
	assert.equal(stub.calls.length, 0);
});

test("the extension registers both commands and both shortcuts", () => {
	const { pi, commands, shortcuts } = recordingPi();
	copyLastExtension(pi);
	assert.deepEqual(
		commands.map((command) => command.name),
		["copy-last", "edit-last"],
	);
	assert.deepEqual(
		shortcuts.map((shortcut) => shortcut.shortcut),
		["ctrl+shift+y", "ctrl+shift+e"],
	);
	for (const entry of [...commands, ...shortcuts]) assert.ok(entry.description.length > 0, "every entry is described");
});

test("nothing captured yet answers 'No output yet.'", async () => {
	const { pi, commands, shortcuts } = recordingPi();
	copyLastExtension(pi);
	const { ui, notices } = recordingUi();
	await commands[0].handler("", { ui });
	await shortcuts[0].handler({ ui });
	assert.deepEqual(
		notices.map((notice) => notice.message),
		[NOTICES.empty, NOTICES.empty],
	);
	assert.deepEqual(
		notices.map((notice) => notice.kind),
		["warning", "warning"],
	);
});

test("the capture ignores user turns, so they are never copied", async () => {
	const { pi, handlers, commands } = recordingPi();
	copyLastExtension(pi);
	const { ui, notices } = recordingUi();
	await handlers[0]({ message: { role: "user", content: "my own words" } });
	await commands[0].handler("", { ui });
	assert.deepEqual(
		notices.map((notice) => notice.message),
		[NOTICES.empty],
	);
});
