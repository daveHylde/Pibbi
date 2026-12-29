import test from "node:test";
import assert from "node:assert/strict";
import taskName, { parseAnswer, namingPrompt, shortName } from "../extensions/task-name.ts";

test("parseAnswer reads SAME as unchanged and strips quotes", () => {
	assert.equal(parseAnswer("SAME"), undefined);
	assert.equal(parseAnswer(" same.\n"), undefined);
	assert.equal(parseAnswer('"#12 Herdr naming"'), "#12 Herdr naming");
	assert.equal(parseAnswer(""), undefined);
});

test("task names are at most three words, an issue number counting as one", () => {
	assert.equal(parseAnswer("#212 Herdr tab naming rules"), "#212 Herdr tab");
	assert.equal(parseAnswer("Footer gauge colours"), "Footer gauge colours");
	assert.equal(shortName("  Fix   the broker  "), "Fix the broker");
	assert.match(namingPrompt(undefined, "rename tabs"), /1 to 3 words/);
});

test("namingPrompt offers SAME only when the session already has a name", () => {
	assert.match(namingPrompt("Herdr naming", "also fix tabs"), /reply exactly SAME/);
	assert.doesNotMatch(namingPrompt(undefined, "rename tabs"), /SAME/);
});

function harness(opts: { reply: string; entries?: unknown[]; name?: string; agents?: unknown[] | "fail"; current?: unknown }) {
	const handlers = new Map<string, (event: any, ctx: any) => Promise<void>>();
	const execs: string[][] = [];
	const levels: unknown[] = [];
	const entries: unknown[] = opts.entries ?? [];
	let name: string | undefined = opts.name;
	let editor = "";
	const keyListeners: ((data: string) => unknown)[] = [];
	const pi = {
		on: (n: string, h: any) => handlers.set(n, h),
		events: { on: () => {} },
		exec: async (cmd: string, args: string[]) => {
			// `herdr agent list` and `pane current` answer from opts and are not logged: execs holds the renames.
			if (cmd === "herdr" && args.join(" ") === "agent list")
				return opts.agents === "fail"
					? { code: 1, stdout: "", stderr: "herdr down" }
					: { code: 0, stdout: JSON.stringify({ result: { agents: opts.agents ?? [] } }), stderr: "" };
			if (cmd === "herdr" && args.join(" ") === "pane current")
				return opts.current
					? { code: 0, stdout: JSON.stringify({ result: { pane: opts.current } }), stderr: "" }
					: { code: 1, stdout: "", stderr: "no pane" };
			execs.push([cmd, ...args]);
			return { code: 0, stdout: "", stderr: "" };
		},
		getSessionName: () => name,
		setSessionName: (n: string) => {
			name = n;
			void handlers.get("session_info_changed")!({ type: "session_info_changed", name: n }, ctx);
		},
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
	};
	const ctx = {
		hasUI: true,
		mode: "tui",
		ui: {
			onTerminalInput: (l: (data: string) => unknown) => (keyListeners.push(l), () => {}),
			getEditorText: () => editor,
		},
		model: { provider: "p", id: "m" },
		sessionManager: { getEntries: () => entries },
		modelRegistry: {
			streamSimple: (_model: unknown, _context: unknown, options: { reasoning?: string }) => {
				levels.push(options.reasoning);
				return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: opts.reply }] }) };
			},
		},
	};
	taskName(pi as never);
	const fire = (n: string, event: any) => handlers.get(n)!(event, ctx);
	const settle = () => new Promise((r) => setTimeout(r, 10));
	/** What typing `/name <n>` and pressing Enter does: the keypress sees the text, then Pi clears it and sets the name. */
	const typeName = (n: string) => {
		editor = `/name ${n}`;
		for (const l of keyListeners) l("\r");
		editor = "";
		pi.setSessionName(n);
	};
	return { fire, settle, execs, levels, entries, ctx, getName: () => name, pi, typeName };
}

test("a new task names the session and labels the herdr pane and tab", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "#7 Herdr naming" });
	await h.fire("session_start", {});
	await h.fire("input", { text: "rename herdr tabs, #7", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "#7 Herdr naming");
	assert.deepEqual(h.levels, ["low"], "minimal is a level Mistral Flash lacks");
	assert.deepEqual(h.execs, [
		["herdr", "pane", "rename", "w1:p1", "#7 Herdr naming"],
		["herdr", "tab", "rename", "w1:t1", "#7 Herdr naming"],
	]);
});

test("a named herdr agent keeps its labels: merge-watch-<repo> stays merge-watch-<repo> whatever the task", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "Merge train watch", agents: [{ pane_id: "w1:p1", name: "merge-watch-pibbi" }, { pane_id: "w1:p2" }] });
	await h.fire("session_start", {});
	await h.fire("input", { text: "watch the merge train", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "Merge train watch");
	assert.deepEqual(h.execs, []);
});

test("a moved pane labels the tab it sits in now, not the one its env names", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "Login fix", current: { pane_id: "w2:p4", tab_id: "w2:t3" } });
	await h.fire("session_start", {});
	await h.fire("input", { text: "fix the login", source: "interactive" });
	await h.settle();
	assert.deepEqual(h.execs, [
		["herdr", "pane", "rename", "w2:p4", "Login fix"],
		["herdr", "tab", "rename", "w2:t3", "Login fix"],
	]);
});

test("when herdr cannot list agents, the labels stay: a named agent's tab is never relabelled by mistake", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "Login fix", agents: "fail" });
	await h.fire("session_start", {});
	await h.fire("input", { text: "fix the login", source: "interactive" });
	await h.settle();
	assert.deepEqual(h.execs, []);
});

test("SAME keeps the name", async () => {
	const h = harness({ reply: "SAME" });
	await h.fire("session_start", {});
	await h.fire("input", { text: "yes", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), undefined);
});

test("a /name set by the user stops auto-naming, also after a restart", async () => {
	const h = harness({ reply: "Auto name" });
	await h.fire("session_start", {});
	h.typeName("My name");
	await h.settle();
	await h.fire("input", { text: "something new", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "My name");
	assert.deepEqual(h.entries.at(-1), {
		type: "custom",
		customType: "pibbi-task-name",
		data: { manual: true, name: "My name" },
	});

	const restarted = harness({ reply: "Auto name", entries: h.entries, name: "My name" });
	await restarted.fire("session_start", {});
	await restarted.fire("input", { text: "something else", source: "interactive" });
	await restarted.settle();
	assert.equal(restarted.getName(), "My name");
});

test("a name another extension sets is not a /name: auto-naming carries on and herdr keeps its labels", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "Footer gauge" });
	h.pi.setSessionName("main"); // a project extension naming the session after its git branch
	await h.fire("session_start", {});
	await h.settle();
	assert.deepEqual(h.execs, []);
	assert.deepEqual(h.entries, []);

	await h.fire("input", { text: "fix the footer gauge", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "Footer gauge");
	assert.deepEqual(h.execs, [
		["herdr", "pane", "rename", "w1:p1", "Footer gauge"],
		["herdr", "tab", "rename", "w1:t1", "Footer gauge"],
	]);

	const restarted = harness({ reply: "Other task", entries: h.entries, name: "main" });
	await restarted.fire("session_start", {});
	assert.deepEqual(restarted.execs, []);
	await restarted.fire("input", { text: "now something else", source: "interactive" });
	await restarted.settle();
	assert.equal(restarted.getName(), "Other task");
});

test("/name still wins over an extension-set name", async () => {
	const h = harness({ reply: "Auto name" });
	h.pi.setSessionName("main");
	await h.fire("session_start", {});
	h.typeName("My name");
	await h.settle();
	await h.fire("input", { text: "something new", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "My name");
	assert.deepEqual(h.entries.at(-1), {
		type: "custom",
		customType: "pibbi-task-name",
		data: { manual: true, name: "My name" },
	});
});

test("a long /name still gives herdr a three-word label", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "SAME" });
	await h.fire("session_start", {});
	h.typeName("Review the folio of all the worktrees");
	await h.settle();
	assert.equal(h.getName(), "Review the folio of all the worktrees");
	assert.deepEqual(h.execs.slice(-2), [
		["herdr", "pane", "rename", "w1:p1", "Review the folio"],
		["herdr", "tab", "rename", "w1:t1", "Review the folio"],
	]);
});

test("headless sessions are left alone", async () => {
	const h = harness({ reply: "Auto name" });
	(h.ctx as { hasUI: boolean }).hasUI = false;
	await h.fire("input", { text: "do a thing", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), undefined);
});
