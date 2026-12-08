/**
 * tool-rows' row geometry and schema helpers. Everything here is pure: the
 * renderers themselves need the pi runtime, so they are pinned by `npm run
 * smoke` (the extension loads in a real session and its tools carry their
 * `reasoning` argument); this file pins what a session sees once rendered.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MARK_HANG, transformStatusMarks } from "../extensions/status-icons.ts";
import {
	RED,
	REASONING_PROPERTY,
	agentNoticeRow,
	noteRows,
	SEP,
	buildRow,
	buildTurnDiffBlock,
	composeTool,
	expandClipboardLabels,
	fillMissingReasoning,
	formatDuration,
	frame,
	gutterText,
	labelClipboardImages,
	layout,
	mainArg,
	MISSING_REASONING_ERROR,
	placeImage,
	draftImages,
	thumbRow,
	THUMB,
	placeNotice,
	placeReply,
	placeUser,
	captureCodemodeDefinition,
	scriptReasoning,
	skillRow,
	startOf,
	statLine,
	stripReasoning,
	summarize,
	withReasoning,
} from "../extensions/tool-rows-lib.ts";

// SEP (head | right-aligned summary) reads as " → " here.
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(SEP, " → ");
const text = (t: string, details?: unknown) => ({ content: [{ type: "text", text: t }], details });
const sum = (name: string, result: any, opts: { isError?: boolean; args?: any; ms?: number } = {}) =>
	plain(summarize(name, result, opts.isError ?? false, opts.args ?? {}, opts.ms ?? 0));

test("summaries per tool", () => {
	assert.equal(sum("read", text("a\nb\nc")), "3 lines");
	assert.equal(sum("write", text("ok"), { args: { content: "x\ny\n" } }), "2 lines");
	assert.equal(sum("write", text("ok"), { args: { content: "" } }), "0 lines");
	assert.equal(sum("edit", text("ok", { diff: "+1 a\n+2 b\n-3 c\n 4 d" })), "+2/-1");
	assert.equal(sum("edit", text("ok")), "applied");
	assert.equal(sum("bash", text("out"), { ms: 3200 }), "3s");
	assert.equal(sum("bash", text("out\n\nCommand exited with code 2"), { isError: true, ms: 3200 }), "exit 2 in 3s");
	assert.equal(sum("bash", text("aborted"), { isError: true, ms: 500 }), "error in <1s");
	assert.equal(sum("grep", text("a.ts:1: x\na.ts:4: y\nb.ts:2: z")), "3 matches in 2 files");
	assert.equal(sum("grep", text("No matches found")), "0 matches in 0 files");
	assert.equal(sum("find", text("a\nb\n")), "2 files");
	assert.equal(sum("ls", text("a/\n")), "1 entry");
	assert.equal(sum("read", text("ENOENT: no such file\nstack"), { isError: true }), "ENOENT: no such file");
});

test("row: icon, reasoning, summary; no tool name", () => {
	const [row, ...rest] = buildRow("read", { reasoning: "find  the\nentry point", path: "/x/a.ts" }, text("1\n2"));
	assert.equal(plain(row), "󰭣  find the entry point → 2 lines");
	assert.deepEqual(rest, []);
});

test("row: empty reasoning falls back to dim arg detail", () => {
	const row = buildRow("bash", { reasoning: "", command: "ls\n-la" }, text("x"), { elapsedMs: 1000 })[0];
	assert.equal(plain(row), "󱐌  ls -la → 1s");
	assert.ok(row.includes("\x1b[2mls -la"));
	assert.equal(plain(buildRow("grep", { pattern: "foo", path: "src" }, text("a:1: foo"))[0]), "󰭣  foo in src → 1 match in 1 file");
});

test("other tools: error, else N lines of text, else nothing", () => {
	assert.equal(sum("mcp", text("a\nb\n")), "2 lines");
	assert.equal(sum("mcp", { content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] }), "2 lines");
	assert.equal(sum("todo", { content: [] }), "");
	assert.equal(sum("todo", text("  \n")), "");
	assert.equal(sum("Agent", text("boom\nstack"), { isError: true }), "error");
	assert.ok(summarize("Agent", text("boom"), true).includes(RED));
});

test("other tools: reasoning, else tool name and main arg; expand shows the full text", () => {
	assert.equal(mainArg({ agent_id: "a1", verbose: true }), "a1");
	assert.equal(mainArg({ server: "slack", tool: "search", args: { q: "x" } }), "search");
	assert.equal(mainArg({ questions: [{ question: "Pick\none?", options: [] }] }), "Pick one?");
	assert.equal(mainArg({ count: 3 }), "3");
	assert.equal(mainArg({}), "");
	const row = buildRow("get_subagent_result", { agent_id: "a1" }, text("r1\nr2"));
	assert.equal(plain(row[0]), "󰆧  get_subagent_result a1 → 2 lines");
	assert.ok(row[0].includes("\x1b[2mget_subagent_result a1"));
	assert.equal(plain(buildRow("mcp", { reasoning: "find threads", tool: "search" }, text("x"))[0]), "󰆧  find threads → 1 line");
	assert.deepEqual(buildRow("mcp", { tool: "t" }, text("x\ny"), { expanded: true }).slice(1).map(plain), ["   x", "   y"]);
});

test("skills: one row; full text only when expanded; skill loads never expand", () => {
	assert.deepEqual(skillRow("tdd", "# TDD\nbody", false).map(plain), ["󰌶  skill tdd"]);
	assert.deepEqual(skillRow("tdd", "# TDD\nbody\n", true).map(plain), ["󰌶  skill tdd", "   # TDD", "   body"]);
	assert.equal(buildRow("read", { reasoning: "r", path: "/s/tdd/SKILL.md" }, text("a\nb"), { expanded: true }).length, 1);
	assert.equal(buildRow("bash", { reasoning: "r", command: "cat ~/s/SKILL.md" }, text("a"), { expanded: true }).length, 1);
	assert.equal(buildRow("read", { reasoning: "r", path: "/s/NOTSKILL.md.bak" }, text("a"), { expanded: true }).length, 2);
});

test("row: running shows elapsed", () => {
	assert.equal(plain(buildRow("edit", { reasoning: "fix", path: "a" }, {}, { isPartial: true, elapsedMs: 65_000 })[0]), "󰲶  fix → 1m 05s");
});

test("expanded: bash command and output, write content, edit diff", () => {
	const bash = buildRow("bash", { reasoning: "r", command: "echo a\necho b" }, text("a\nb"), { expanded: true }).map(plain);
	assert.deepEqual(bash.slice(1), ["   $ echo a", "     echo b", "   a", "   b"]);
	const write = buildRow("write", { reasoning: "r", path: "f", content: "x\ny\n" }, text("ok", { diff: "+1 x" }), { expanded: true }).map(plain);
	assert.deepEqual(write.slice(1), ["   1 x", "   2 y"]);
	const edit = buildRow("edit", { reasoning: "r", path: "f" }, text("ok", { diff: "-1 a\n+1 b" }), { expanded: true });
	assert.deepEqual(edit.slice(1).map(plain), ["   -1 a", "   +1 b"]);
	assert.ok(edit[1].includes("\x1b[31m"));
	assert.equal(buildRow("edit", { path: "f" }, text("ok", { diff: "+1 b" }), { expanded: true, isPartial: true }).length, 1);
});

test("schema injection puts required reasoning first", () => {
	const schema = withReasoning({ type: "object", properties: { path: { type: "string" } }, required: ["path"] });
	assert.deepEqual(Object.keys(schema.properties), ["reasoning", "path"]);
	assert.equal(schema.properties.reasoning, REASONING_PROPERTY);
	assert.deepEqual(schema.required, ["reasoning", "path"]);
	assert.equal(schema.type, "object");
});

test("a call without reasoning fails validation, with the documented message", () => {
	// The schema is the whole enforcement for the built-in tools: `reasoning` is a
	// required string whose description says what to write, so Pi's own validation
	// rejects a call that omits it and tells the model how to fix it.
	const composed = composeTool(
		{
			name: "read",
			parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
			execute: async () => text("ok"),
		},
		() => false,
	);
	const parameters = composed.parameters as { properties: Record<string, { type?: string; description?: string }>; required: string[] };
	assert.deepEqual(parameters.required, ["reasoning", "path"]);
	assert.equal(parameters.properties.reasoning.type, "string");
	const contract = parameters.properties.reasoning.description ?? "";
	assert.match(contract, /^Goal of this call \(≤12 words\), not its target/);
	// Repeated on every composed tool, so it stays one short line.
	assert.ok(contract.length <= 130, `${contract.length} chars`);
	// Codemode scripts cannot carry a `reasoning` argument at all (the tools they
	// call are not model-visible), so they state one in a comment instead and the
	// script tool rejects the call with one message, not two.
	assert.match(MISSING_REASONING_ERROR, /^codemode scripts must start with a "\/\/ @reasoning: <goal>" line/);
	assert.match(MISSING_REASONING_ERROR, /stating the GOAL of the script\..*Re-issue the call with that line\.$/);
});

test("strip and fill reasoning", () => {
	assert.deepEqual(stripReasoning({ reasoning: "g", path: "a" }), { reasoning: "g", rest: { path: "a" } });
	assert.deepEqual(stripReasoning({ path: "a" }), { rest: { path: "a" } });
	assert.deepEqual(fillMissingReasoning({ path: "a" }), { path: "a", reasoning: "" });
	assert.deepEqual(fillMissingReasoning({ path: "a", reasoning: "g" }), { path: "a", reasoning: "g" });
	assert.deepEqual(fillMissingReasoning([1]), [1]);
});

test("composeTool strips before execute and fills only when tolerated", async () => {
	let seen: any;
	const source = {
		name: "read",
		parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
		execute: async (_id: string, params: any) => {
			seen = params;
			return text("ok");
		},
	};
	let codemode = false;
	const tool = composeTool(source, () => codemode);
	await tool.execute("1", { reasoning: "g", path: "a" });
	assert.deepEqual(seen, { path: "a" });
	assert.deepEqual(tool.parameters.required, ["reasoning", "path"]);
	assert.deepEqual(tool.prepareArguments!({ path: "a" }), { path: "a" });
	codemode = true;
	assert.deepEqual(tool.prepareArguments!({ path: "a" }), { path: "a", reasoning: "" });
	assert.throws(() => composeTool({ ...source, parameters: { properties: { reasoning: {} } } }, () => false));
});

test("turn diff recap block", () => {
	const lines = buildTurnDiffBlock(
		[
			{ tool: "edit", path: "/h/u/a.ts", diff: "-1 old\n+1 new\n" },
			{ tool: "write", path: "/tmp/b.md", diff: "" },
		],
		"/h/u",
	);
	assert.deepEqual(lines.map(plain), [
		"󰢪  last turn diff (2 files)",
		"󰲶  ~/a.ts",
		"   -1 old",
		"   +1 new",
		"",
		"󰲶  /tmp/b.md",
		"   (new file / full overwrite — no line diff)",
	]);
	assert.ok(lines[2].includes("\x1b[31m"));
	assert.ok(lines[3].includes("\x1b[32m"));
	assert.equal(plain(buildTurnDiffBlock([{ tool: "edit", path: "/h/u", diff: "+x" }], "/h/u")[0]), "󰢪  last turn diff (1 file)");
});

test("layout: icon+center block centered on the page, clear of gutter and right column", () => {
	assert.deepEqual(layout(80), { gutter: 0, icon: 3, centerStart: 4, center: 75, right: 0 });
	assert.deepEqual(layout(100), { gutter: 14, icon: 3, centerStart: 22, center: 75, right: 0 });
	assert.deepEqual(layout(130), { gutter: 14, icon: 3, centerStart: 22, center: 71, right: 36 });
	// A row (icon + center + 1-cell pad) always ends before the right column.
	for (let W = 130; W <= 260; W++) {
		const L = layout(W);
		assert.ok(L.centerStart + L.center + 1 <= W - L.right, `W=${W}`);
	}
	assert.deepEqual(layout(160), { gutter: 14, icon: 3, centerStart: 44, center: 75, right: 36 });
	assert.deepEqual(layout(240), { gutter: 14, icon: 3, centerStart: 84, center: 75, right: 36 });
	assert.deepEqual(layout(40), { gutter: 0, icon: 3, centerStart: 3, center: 37, right: 0 });
	assert.deepEqual(frame(78, 1), { iconStart: 0, text: 74, inner: 76 });
});

// Terminal cells before the first non-space after `icon` cells (pictographs 2, VS16 0).
const OSC = /\x1b\][^\x07]*\x07/g;
const cells = (s: string) => [...s].reduce((n, c) => n + (c === "\uFE0F" ? 0 : /\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0);
const columns = (line: string) => {
	const s = plain(line.replace(OSC, ""));
	const icon = s.search(/\S/);
	const after = [...s.slice(icon)];
	const i = after.findIndex((c, k) => k > 0 && /[\s\u00a0]/.test(after[k - 1]) && /[^\s\u00a0]/.test(c));
	return { icon: cells(s.slice(0, icon)), text: cells(s.slice(0, icon)) + cells(after.slice(0, i).join("")) };
};

test("icon column: replies, user messages and tool rows share icon and text columns", () => {
	const W = 160;
	const { iconStart, inner } = frame(W, 1);
	const pad = (l: string) => l + " ".repeat(Math.max(0, inner - cells(plain(l))));
	// status-icons.ts's own output, so a drift in its spacing breaks the shared columns here.
	const status = transformStatusMarks("\u2714 ");
	const reply = placeReply(
		[
			pad(` ${status}done thing`),
			// status-icons.ts hangs detail lines with no-break spaces (Pi's Markdown strips plain ones).
			pad(` ${MARK_HANG}hanging line`),
			"",
			pad(" plain paragraph"),
			`\x1b]133;B\x07\x1b]133;C\x07${pad(` ${status}last`)}`,
		],
		W,
		1,
	);
	const bg = (t: string) => `\x1b[48;5;236m${t}\x1b[49m`;
	const user = placeUser([`\x1b]133;A\x07${bg(pad(""))}`, bg(pad(" hello there")), `\x1b]133;B\x07${bg(pad(""))}`], W, 1);
	const row = " ".repeat(iconStart) + buildRow("edit", { reasoning: "fix it", path: "a" }, text("ok"))[0];
	const diff = " ".repeat(iconStart) + buildTurnDiffBlock([{ tool: "edit", path: "/x", diff: "" }], "/h")[0];
	const text0 = iconStart + 3;
	for (const line of [reply[0], reply[4], row, diff]) assert.deepEqual(columns(line), { icon: iconStart, text: text0 });
	// User messages are full-width bands: padding lines kept, text in the center column, marks at column 0.
	assert.equal(user.length, 3);
	for (const line of user) assert.equal(cells(plain(line.replace(OSC, ""))), W);
	assert.equal(plain(user[1]).startsWith(`${" ".repeat(iconStart)}\u{f0142}  hello there`), true);
	assert.equal(plain(user[0]).includes("→"), false);
	assert.equal(user[0].startsWith("\x1b]133;A\x07\x1b[48;5;236m"), true);
	assert.equal(user[2].startsWith("\x1b]133;B\x07"), true);
	assert.equal(plain(reply[1]).search(/\S/), text0);
	assert.equal(plain(reply[3]).search(/\S/), text0);
	assert.equal(reply[2], "");
	for (const line of [...reply, ...user]) assert.ok(cells(plain(line.replace(OSC, ""))) <= W);
});

test("a status hang after a reopened style keeps the head's text column", () => {
	const W = 160;
	const { iconStart, inner } = frame(W, 1);
	const pad = (l: string) => l + " ".repeat(Math.max(0, inner - cells(plain(l))));
	const status = transformStatusMarks("✔ ");
	// Pi's Markdown reopens a bold head wrapped onto the next line before its hang.
	const reply = placeReply(
		[
			pad(` ${status}\x1b[1mlong bold head`),
			pad(` \x1b[1m${MARK_HANG}head continued\x1b[22m`),
			pad(` ${MARK_HANG}\x1b[2mdetail line\x1b[22m`),
		],
		W,
		1,
	);
	const firstInk = (line: string) => plain(line).search(/[^\s ]/);
	assert.equal(firstInk(reply[0]), iconStart);
	assert.equal(firstInk(reply[1]), iconStart + 3);
	assert.equal(firstInk(reply[2]), iconStart + 3);
});

test("a progress note's paragraph takes its icon's blue; mark replies keep their colours", () => {
	const note = transformStatusMarks("Moving floor logic.");
	const mark = transformStatusMarks("\u2714 done.");
	const blue = "\x1b[34m";
	const reply = placeReply([` ${note.split("\n")[0]}`, " session-handoff \x1b[33mcode\x1b[39m keeps UI.", "", ` ${mark}`], 160, 1);
	const afterIcon = (line: string) => line.slice(line.indexOf("\u00a0") + 1);
	assert.ok(afterIcon(reply[0]).startsWith(blue), "note text opens blue");
	assert.ok(reply[1].includes(`code\x1b[39m${blue} keeps UI.`), "blue reopens after an inline style");
	assert.ok(reply[1].endsWith("\x1b[39m"), "and closes at the line end");
	assert.equal(reply[2], "");
	assert.ok(!afterIcon(reply[3]).startsWith(blue), "a mark line after the note is untouched");
});

test("a tool row's label is drawn in its icon's colour, the summary is not", () => {
	const [row] = buildRow("edit", { reasoning: "fix it", path: "a" }, text("ok"));
	const yellow = row.match(/^(\x1b\[[0-9;]*m)/)![1];
	assert.ok(row.includes(`${yellow}fix it\x1b[0m`), JSON.stringify(row));
});

test("images sit centered in the center column", () => {
	const kitty = "\x1b_Ga=T,f=100,c=25,r=10;AAAA\x1b\\";
	const [first, rest] = placeImage([kitty, ""], 160, () => 0, (l) => l);
	assert.equal(first, " ".repeat(44 + 25) + kitty);
	assert.equal(rest, "");
	assert.equal(placeImage(["\x1b]1337;File=inline=1;width=75:AAAA\x07"], 160, () => 0, (l) => l)[0].search(/\S|\x1b/), 44);
	assert.equal(placeImage(["[image 10x10]"], 80, (l) => l.length, (l) => l)[0], " ".repeat(4 + 31) + "[image 10x10]");
	assert.equal(placeImage(["x".repeat(90)], 80, (l) => l.length, (l, w) => l.slice(0, w))[0], " ".repeat(4) + "x".repeat(76));
});

test("gutter duration: 4 cells at most", () => {
	assert.deepEqual([400, 3200, 59_999, 64_000, 599_000, 720_000, 3_599_000, 7_500_000, 50_400_000].map(formatDuration), [
		"0s",
		"3s",
		"59s",
		"1m04",
		"9m59",
		"12m",
		"59m",
		"2h05",
		"14h",
	]);
});

test("gutter: HH:MM:SS, two spaces, right-aligned duration; unknown parts blank", () => {
	const t = new Date(2026, 0, 1, 14, 2, 31).getTime();
	assert.equal(plain(gutterText(t, 3000)), "14:02:31    3s");
	assert.equal(plain(gutterText(t, 64_000)), "14:02:31  1m04");
	assert.equal(plain(gutterText(undefined, 3000)), "            3s");
	assert.equal(plain(gutterText(t)).length, 14);
});

test("start time: persisted, else result timestamp minus elapsed, else blank", () => {
	assert.equal(startOf({ startedAt: 1000, piTidyElapsedMs: 5 }, 9000), 1000);
	assert.equal(startOf({ piTidyElapsedMs: 3000 }, 9000), 6000);
	assert.equal(startOf({ piTidyElapsedMs: 3000 }), undefined);
	assert.equal(startOf({}, 9000), undefined);
	assert.equal(startOf(undefined, 9000), undefined);
	assert.equal(startOf({ startedAt: "", piTidyElapsedMs: "5" }, 9000), undefined);
});

test("with gutter durations leave the summary; without it they return", () => {
	const row = (r: any, o: any) => plain(buildRow("bash", { reasoning: "run", command: "x" }, r, o)[0]);
	assert.equal(row(text("out"), { elapsedMs: 3200, gutter: true }), "󱐌  run → ");
	assert.equal(row(text("Command exited with code 2"), { isError: true, elapsedMs: 3200, gutter: true }), "󱐌  run → exit 2");
	assert.equal(row(text("aborted"), { isError: true, elapsedMs: 3200, gutter: true }), "󱐌  run → error");
	assert.equal(row({}, { isPartial: true, elapsedMs: 3200, gutter: true }), "󱐌  run");
	assert.equal(row(text("out"), { elapsedMs: 3200 }), "󱐌  run → 3s");
	assert.equal(row({}, { isPartial: true, elapsedMs: 3200 }), "󱐌  run → 3s");
});

test("right column: file name when the diff changed lines, else nothing", () => {
	assert.equal(statLine("/home/u/p/extensions/wrap-75.ts", "+1 a\n-2 b\n 3 c"), "wrap-75.ts");
	assert.equal(statLine("a.ts", ""), "");
	assert.equal(statLine("a.ts", " 1 same"), "");
	assert.equal(statLine("a.ts", undefined), "");
});

test("codemode directive: leading comment block only, after @options", () => {
	assert.equal(scriptReasoning("// @options: {}\n// @reasoning: count files\nconst x = 1;"), "count files");
	assert.equal(scriptReasoning("\n  // @reasoning:   trim me  \n"), "trim me");
	assert.equal(scriptReasoning("const x = 1;\n// @reasoning: too late"), undefined);
	assert.equal(scriptReasoning("// @reasoning:\nx"), undefined);
	assert.equal(scriptReasoning(undefined), undefined);
	assert.ok(MISSING_REASONING_ERROR.includes("// @reasoning: <goal>"));
});

test("codemode capture records only the codemode tool and forwards the rest", () => {
	const seen: string[] = [];
	const pi = { registerTool: () => seen.push("real"), on: (e: string) => seen.push(e) };
	const tool = captureCodemodeDefinition(
		pi,
		() => (p: any) => {
			p.on("session_start");
			p.registerTool({ name: "codemode", parameters: "S" });
			p.registerTool({ name: "other" });
		},
	);
	assert.deepEqual(tool, { name: "codemode", parameters: "S" });
	assert.deepEqual(seen, ["session_start"]);
	assert.equal(captureCodemodeDefinition(pi, undefined), undefined);
});

test("codemode row: goal, N calls, nested calls, short output; expanded script", () => {
	const code = "// @reasoning: list things\nawait tools.ls({});";
	const result = {
		content: [
			{ type: "text", text: "Script completed\nWall time 1.2 seconds\nOutput:\n" },
			{ type: "text", text: "two" },
		],
		details: {
			calls: [
				{ name: "ls", args: "{}", status: "ok", durationMs: 2400 },
				{ name: "mcp", status: "error", error: "boom" },
			],
		},
	};
	const rows = buildRow("codemode", { code }, result, { elapsedMs: 3000 }).map(plain);
	assert.deepEqual(rows, ["󰅩  list things → 2 calls in 3s", "   󰄬 ls 2s {}", "   󰅖 mcp", "   two"]);
	assert.equal(plain(buildRow("codemode", { code }, result, { gutter: true })[0]), "󰅩  list things → 2 calls");
	const failed = buildRow("codemode", { code: "x()" }, text(MISSING_REASONING_ERROR), { isError: true, gutter: true }).map(plain);
	assert.equal(failed[0], "󰅩  x() → failed (0 calls)");
	assert.ok(failed[1].includes("codemode scripts must start with"));
	assert.equal(failed.length, 2);
	const expanded = buildRow("codemode", { code }, result, { expanded: true, gutter: true }).map(plain);
	assert.deepEqual(expanded.slice(4), ["   󰅖 mcp: boom", "   // @reasoning: list things", "   await tools.ls({});"]);
	assert.equal(plain(buildRow("codemode", { code }, {}, { isPartial: true, gutter: true })[0]), "󰅩  list things");
});

test("labelClipboardImages: numbers pasted image paths in first-seen order, keeps other text", () => {
	const seen = new Map<string, number>();
	const a = "/tmp/pi-clipboard-1eae5f2a-3711-4f78-85d2-bd86a645d8c3.png";
	const b = "/tmp/pi-clipboard-429885dc-a10a-41a9-abad-0c2e73a8ef41.jpg";
	assert.equal(labelClipboardImages(`${a} look`, seen), "[img1] look");
	assert.equal(labelClipboardImages(`${b} vs ${a}, /tmp/x.png`, seen), "[img2] vs [img1], /tmp/x.png");
	assert.equal(expandClipboardLabels("[img2] vs [img1] and [img9]", seen), `${b} vs ${a} and [img9]`);
});

test("icon column: a plain-text notice's leading mark takes the icon column", () => {
	const W = 160;
	const { iconStart, inner } = frame(W, 0);
	const pad = (l: string) => l + " ".repeat(Math.max(0, inner - cells(plain(l))));
	const notice = placeNotice(
		["", pad("\x1b[33m\u2713\x1b[39m Merge done"), pad("  4 tool uses"), pad("    \u23bf  preview"), pad("/tmp/wrapped")],
		W,
		0,
	);
	const text0 = iconStart + 3;
	assert.equal(notice[0], "");
	assert.deepEqual(columns(notice[1]), { icon: iconStart, text: text0 });
	assert.equal(plain(notice[2]).search(/\S/), text0);
	assert.equal(plain(notice[3]).search(/\S/), text0 + 2);
	assert.equal(plain(notice[4]).search(/\S/), text0);
	// No leading symbol: placed exactly as a reply.
	const words = [pad("a plain notice")];
	assert.deepEqual(placeNotice(words, W, 0), placeReply(words, W, 0));
	for (const line of notice) assert.ok(cells(plain(line)) <= W);
});

test("draft thumbnails: the labels a draft still holds, once, in order", () => {
	const seen = new Map([["/tmp/pi-clipboard-a.png", 1], ["/tmp/pi-clipboard-b.png", 2], ["/tmp/pi-clipboard-c.png", 3]]);
	assert.deepEqual(draftImages("see [img3], [img1] and [img3] again, [img9]", seen), [
		{ label: "[img1]", path: "/tmp/pi-clipboard-a.png" },
		{ label: "[img3]", path: "/tmp/pi-clipboard-c.png" },
	]);
	assert.deepEqual(draftImages("no images", seen), []);
});

test("draft thumbnails: pictures side by side in the text column, labels under them", () => {
	const W = 160;
	const kitty = (id: number) => `\x1b_Ga=T,i=${id};AAAA\x1b\\`;
	const width = (s: string) => plain(s).length;
	const fit = (s: string, w: number) => s.slice(0, w);
	const rows = thumbRow(
		[
			{ label: "[img1]", lines: [kitty(1), "", ""] },
			{ label: "[img2]", lines: [kitty(2), ""] },
		],
		W,
		width,
		fit,
	);
	const text0 = frame(W, 0).iconStart + 3;
	const step = THUMB.cols + THUMB.gap;
	assert.equal(rows.length, 4);
	assert.equal(rows[0], `${" ".repeat(text0)}${kitty(1)}${" ".repeat(step)}${kitty(2)}`);
	assert.deepEqual(rows.slice(1, 3), ["", ""]);
	assert.equal(plain(rows[3]), `${" ".repeat(text0)}[img1]${" ".repeat(step - 6)}[img2]`);
	assert.deepEqual(thumbRow([], W, width, fit), []);
});

test("draft thumbnails: more pictures than fit wrap to the next row", () => {
	const W = 80;
	const width = (s: string) => plain(s).length;
	const fit = (s: string, w: number) => (width(s) <= w ? s : plain(s).slice(0, w));
	const thumbs = [1, 2, 3, 4, 5].map((n) => ({ label: `[img${n}]`, lines: [`picture ${n}`] }));
	const rows = thumbRow(thumbs, W, width, fit);
	const perRow = Math.floor((W - (frame(W, 0).iconStart + 3) + THUMB.gap) / (THUMB.cols + THUMB.gap));
	assert.equal(rows.length, 2 * Math.ceil(5 / perRow));
	for (const row of rows) assert.ok(width(row) <= W, `${width(row)} > ${W}`);
	assert.match(plain(rows.at(-1)!), /\[img5\]$/);
});

test("backgroundLead: a dim pulse, two cells wide", async () => {
	const { BACKGROUND_PULSE, backgroundLead } = await import("../extensions/tool-rows-lib.ts");
	const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
	assert.equal(plain(backgroundLead(0)), `${BACKGROUND_PULSE[0]} `);
	assert.equal(plain(backgroundLead(0)).length, 2);
});

test("markedCalls: holds a call's id while a process carrying its marker lives", async () => {
	const { spawn } = await import("node:child_process");
	const { BACKGROUND_MARKER, markedCalls } = await import("../extensions/tool-rows-lib.ts");
	const id = `test-${process.pid}-${Date.now()}`;
	assert.equal((await markedCalls()).has(id), false);
	const child = spawn("sleep", ["30"], { env: { ...process.env, [BACKGROUND_MARKER]: id }, stdio: "ignore", detached: true });
	await new Promise((r) => setTimeout(r, 100));
	try {
		const live = await markedCalls();
		assert.equal(live.has(id), true);
		assert.equal(live.has(`${id}x`), false);
	} finally {
		child.kill();
	}
	await new Promise((r) => child.on("exit", r));
	assert.equal((await markedCalls()).has(id), false);
});

test("mayBackground: a lone & or nohup/setsid/disown; not && or redirections", async () => {
	const { mayBackground } = await import("../extensions/tool-rows-lib.ts");
	for (const c of ["sleep 5 &", "cmd > /tmp/x.log 2>&1 & pid=$!", "nohup srv", "setsid x", "a & b"]) assert.equal(mayBackground(c), true, c);
	for (const c of ["a && b", "cmd 2>&1 | tail", "cmd &> log", "cmd >& log", "echo hi"]) assert.equal(mayBackground(c), false, c);
});

test("logTarget: the last stdout redirect's file; not 2>&1, stderr or /dev/null", async () => {
	const { logTarget } = await import("../extensions/tool-rows-lib.ts");
	assert.equal(logTarget("cmd > /tmp/x.log 2>&1 & pid=$!"), "/tmp/x.log");
	assert.equal(logTarget("(sleep 20; echo done) >/tmp/a.log 2>&1 &"), "/tmp/a.log");
	assert.equal(logTarget("srv >> out.log &"), "out.log");
	assert.equal(logTarget("srv &> all.log &"), "all.log");
	assert.equal(logTarget("a > first.log; b > second.log &"), "second.log");
	for (const c of ["sleep 5 &", "srv 2> err.log &", "srv > /dev/null 2>&1 &"]) assert.equal(logTarget(c), undefined, c);
});

test("lastLine: the last non-blank line, whitespace collapsed", async () => {
	const { lastLine } = await import("../extensions/tool-rows-lib.ts");
	assert.equal(lastLine("one\n  two   three \n\n"), "two three");
	assert.equal(lastLine("\n \n"), undefined);
	assert.equal(lastLine(undefined), undefined);
	assert.equal(lastLine("10%\r50%\r90%"), "90%");
	assert.equal(lastLine("\x1b[32mready\x1b[0m\x1b[K\n"), "ready");
});

test("agentActivity: the tool a subagent starts, or the last line it thinks or writes", async () => {
	const { agentActivity } = await import("../extensions/tool-rows-lib.ts");
	assert.equal(agentActivity({ type: "tool_execution_start", toolName: "grep", args: { reasoning: "find the widget" } }), "grep · find the widget");
	assert.equal(agentActivity({ type: "tool_execution_start", toolName: "Agent", args: {} }), "Agent");
	const update = (block: unknown) => ({ type: "message_update", message: { content: [{ type: "text", text: "old" }, block] } });
	assert.equal(agentActivity(update({ type: "thinking", thinking: "Look at\nthe feed rows" })), "thinking… the feed rows");
	assert.equal(agentActivity(update({ type: "thinking", thinking: "" })), "thinking…");
	assert.equal(agentActivity(update({ type: "text", text: "It is a TypeScript project." })), "It is a TypeScript project.");
	assert.equal(agentActivity(update({ type: "toolCall", name: "grep" })), undefined);
	assert.equal(agentActivity({ type: "turn_end" }), undefined);
});

test("agentStats: coins and tokens in thousands, hammer and tool calls", async () => {
	const { ICONS, agentStats } = await import("../extensions/tool-rows-lib.ts");
	assert.equal(agentStats(12_345, 31), `${ICONS.tokens} 12k ${ICONS.toolUses} 31`);
	assert.equal(agentStats(400, 0), `${ICONS.tokens} 0k ${ICONS.toolUses} 0`);
});

test("activityPhase: four steps of the bounce, one per ACTIVITY_MS, then repeats", async () => {
	const { ACTIVITY_MS, activityPhase } = await import("../extensions/tool-rows-lib.ts");
	assert.deepEqual([0, 1, 2, 3, 4].map((i) => activityPhase(i * ACTIVITY_MS + 1)), [0, 1, 2, 3, 0]);
});

test("activityIcons: three icons ending at home, each followed by a space, shaded bright, mid, faint; width kept", async () => {
	const { ACTIVITY_LEAD, ACTIVITY_SHADES, RESET, activityIcons, iconCell } = await import("../extensions/tool-rows-lib.ts");
	const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
	const line = `${iconCell("X", "\x1b[33m")}read it`;
	const [bright, mid, faint] = ACTIVITY_SHADES.map((shade) => `\x1b[33m${shade}X${RESET}`);
	const icons = activityIcons(line, 1);
	assert.equal(plain(icons.lead), " X X ");
	assert.equal(plain(icons.line), plain(line));
	assert.equal(icons.lead, ` ${mid} ${bright} `);
	assert.ok(icons.line.startsWith(faint));
	assert.equal(activityIcons(line, 0).lead, ` ${bright} ${mid} `);
	assert.ok(activityIcons(line, 0).line.startsWith(faint));
	assert.equal(activityIcons(line, 2).lead, ` ${faint} ${mid} `);
	assert.ok(activityIcons(line, 2).line.startsWith(bright));
	// Bouncing back from home: the middle icon is brightest again, home trails.
	assert.equal(activityIcons(line, 3).lead, ` ${faint} ${bright} `);
	assert.ok(activityIcons(line, 3).line.startsWith(mid));
	assert.deepEqual(activityIcons("\u{1F600} hi", 0), { lead: " ".repeat(ACTIVITY_LEAD), line: "\u{1F600} hi" });
});

test("backgroundRun: a background launch runs and counts up until its agent completes, then holds the final duration", async () => {
	const { backgroundRun } = await import("../extensions/tool-rows-lib.ts");
	const launch = { status: "background", agentId: "a1", durationMs: 0 };
	assert.equal(backgroundRun({ status: "completed", agentId: "a1", durationMs: 5 }, { startedAt: 0 }, undefined, 9_000), undefined);
	assert.equal(backgroundRun(undefined, undefined, undefined, 9_000), undefined);
	assert.deepEqual(backgroundRun(launch, { startedAt: 1_000 }, undefined, 9_000), { agentId: "a1", running: true, elapsedMs: 8_000 });
	assert.deepEqual(backgroundRun(launch, { startedAt: 1_000, completedAt: 4_000 }, undefined, 9_000), { agentId: "a1", running: false, elapsedMs: 3_000 });
	assert.deepEqual(backgroundRun(launch, undefined, 7_000, 9_000), { agentId: "a1", running: false, elapsedMs: 7_000 });
	// The launch's own end wins over the record, which a later resume of the agent reuses.
	assert.deepEqual(backgroundRun(launch, { startedAt: 1_000 }, 7_000, 9_000), { agentId: "a1", running: false, elapsedMs: 7_000 });
	assert.deepEqual(backgroundRun(launch, { startedAt: 8_000, completedAt: 8_500 }, 7_000, 9_000), { agentId: "a1", running: false, elapsedMs: 7_000 });
	// A launch from a reloaded session whose agent is gone: settled, duration unknown.
	assert.deepEqual(backgroundRun(launch, undefined, undefined, 9_000), { agentId: "a1", running: false, elapsedMs: undefined });
});

test("activityDots: working-indicator frames bounce three dots like a running row's icons", async () => {
	const { ACTIVITY_SHADES, RESET, activityDots } = await import("../extensions/tool-rows-lib.ts");
	const paint = (s: string) => `<${s}>`;
	const [b, m, f] = ACTIVITY_SHADES.map((shade) => `<${shade}●>${RESET}`);
	assert.deepEqual(activityDots(paint), [`${b}${m}${f}`, `${m}${b}${f}`, `${f}${m}${b}`, `${f}${b}${m}`]);
});

test("layout: at every width with a gutter, a full gutter still leaves room for a running row's lead", async () => {
	const { ACTIVITY_LEAD, frame, layout } = await import("../extensions/tool-rows-lib.ts");
	for (let W = 95; W <= 240; W++) {
		const free = frame(W, 1).iconStart - layout(W).gutter;
		assert.ok(free >= ACTIVITY_LEAD, `width ${W}: ${free} cells free`);
	}
});

test("noteRows: a lone progress note sheds its blank lines and keeps its zone marks; other replies stay", () => {
	const note = transformStatusMarks("Retry once more.").split("\n")[0];
	const zone = "\x1b]133;A\x07";
	const placed = placeReply([zone, "", ` ${note}`, " wraps on.", ""], 160, 1);
	const rows = noteRows(placed)!;
	assert.equal(rows.length, 2, "only the note's own lines");
	assert.ok(rows[0].startsWith(zone), "the dropped line's zone mark moves onto the note");
	assert.match(plain(rows[1]), /wraps on\./);
	const reply = transformStatusMarks("\u2714 done.").split("\n")[0];
	assert.equal(noteRows(placeReply(["", ` ${reply}`], 160, 1)), undefined, "a mark reply is no note");
	assert.equal(noteRows(placeReply([` ${note}`, "", " more."], 160, 1)), undefined, "a note with a second paragraph stays a reply");
});

test("agentNoticeRow: one row per finished agent, result and transcript only when expanded", () => {
	const notice = { description: "Explore agent smoke", status: "completed", resultPreview: "There are 7 agents.\nMore.", outputFile: "/tmp/a.output" };
	const shut = agentNoticeRow(notice, false).map(plain);
	assert.equal(shut.length, 1, "collapsed: one row");
	assert.match(shut[0], /^\S\s+Explore agent smoke completed$/u);
	const open = agentNoticeRow(notice, true).map(plain);
	assert.equal(open.length, 4);
	assert.match(open[3], /transcript: \/tmp\/a\.output/);
	assert.ok(agentNoticeRow({ ...notice, status: "error" }, false)[0].includes(RED), "a failed agent's row is red");
	assert.match(plain(agentNoticeRow({ ...notice, status: "steered" }, false)[0]), /completed \(steered\)/);
});
