import test from "node:test";
import assert from "node:assert/strict";
import taskName, { meshSlug, parseAnswer, namingPrompt, shortName } from "../extensions/task-name.ts";

test("meshSlug makes a remote-pi-safe lowercase slug of at most 32 characters", () => {
	assert.equal(meshSlug("#212 Herdr tab naming"), "212-herdr-tab-naming");
	assert.equal(meshSlug("  Fix: the / broker @ bug  "), "fix-the-broker-bug");
	assert.ok(meshSlug("a very long task name that goes on and on forever").length <= 32);
	assert.equal(meshSlug("!!!"), "");
});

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

function harness(opts: { reply: string; idle?: boolean; remotePi?: boolean; entries?: unknown[]; name?: string }) {
	const handlers = new Map<string, (event: any, ctx: any) => Promise<void>>();
	const execs: string[][] = [];
	const sent: string[] = [];
	const entries: unknown[] = opts.entries ?? [];
	let name: string | undefined = opts.name;
	let idle = opts.idle ?? true;
	const pi = {
		on: (n: string, h: any) => handlers.set(n, h),
		exec: async (cmd: string, args: string[]) => {
			execs.push([cmd, ...args]);
			return { code: 0, stdout: "", stderr: "" };
		},
		getSessionName: () => name,
		setSessionName: (n: string) => {
			name = n;
			void handlers.get("session_info_changed")!({ type: "session_info_changed", name: n }, ctx);
		},
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
		getCommands: () => (opts.remotePi === false ? [] : [{ name: "remote-pi" }]),
		sendUserMessage: (m: string) => sent.push(m),
	};
	const ctx = {
		hasUI: true,
		mode: "tui",
		model: { provider: "p", id: "m" },
		isIdle: () => idle,
		sessionManager: { getEntries: () => entries },
		modelRegistry: {
			streamSimple: () => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: opts.reply }] }) }),
		},
	};
	taskName(pi as never);
	const fire = (n: string, event: any) => handlers.get(n)!(event, ctx);
	const settle = () => new Promise((r) => setTimeout(r, 10));
	return { fire, settle, execs, sent, entries, ctx, getName: () => name, setIdle: (v: boolean) => (idle = v), pi };
}

test("a new task names the session, labels the herdr pane and tab, and renames the mesh agent", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "#7 Herdr naming" });
	await h.fire("session_start", {});
	await h.fire("input", { text: "rename herdr tabs, #7", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "#7 Herdr naming");
	assert.deepEqual(h.execs, [
		["herdr", "pane", "rename", "w1:p1", "#7 Herdr naming"],
		["herdr", "tab", "rename", "w1:t1", "#7 Herdr naming"],
	]);
	assert.deepEqual(h.sent, ["/remote-pi rename 7-herdr-naming"]);
});

test("the mesh rename waits until the agent settles", async () => {
	const h = harness({ reply: "Herdr naming", idle: false });
	await h.fire("session_start", {});
	await h.fire("input", { text: "rename herdr tabs", source: "interactive" });
	await h.settle();
	assert.deepEqual(h.sent, []);
	h.setIdle(true);
	await h.fire("agent_settled", {});
	assert.deepEqual(h.sent, ["/remote-pi rename herdr-naming"]);
});

test("SAME keeps the name; no remote-pi means no mesh rename", async () => {
	const h = harness({ reply: "SAME", remotePi: false });
	await h.fire("session_start", {});
	await h.fire("input", { text: "yes", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), undefined);
	h.pi.setSessionName("Manual");
	await h.settle();
	assert.deepEqual(h.sent, []);
});

test("a /name set by the user stops auto-naming, also after a restart", async () => {
	const h = harness({ reply: "Auto name" });
	await h.fire("session_start", {});
	h.pi.setSessionName("My name"); // what /name does
	await h.settle();
	await h.fire("input", { text: "something new", source: "interactive" });
	await h.settle();
	assert.equal(h.getName(), "My name");
	assert.deepEqual(h.entries.at(-1), { type: "custom", customType: "pibbi-task-name", data: { manual: true } });

	const restarted = harness({ reply: "Auto name", entries: h.entries, name: "My name" });
	await restarted.fire("session_start", {});
	await restarted.fire("input", { text: "something else", source: "interactive" });
	await restarted.settle();
	assert.equal(restarted.getName(), "My name");
});

test("a long /name still gives herdr a three-word label", async () => {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const h = harness({ reply: "SAME" });
	await h.fire("session_start", {});
	h.pi.setSessionName("Review the folio of all the worktrees");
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
