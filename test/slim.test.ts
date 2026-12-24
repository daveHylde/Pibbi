import { test } from "node:test";
import { expect } from "./expect.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	hostNeutral,
	BASH_HEAD_LINES,
	BASH_MAX_BYTES,
	BASH_TAIL_LINES,
	capOutput,
	clip,
	driftKeys,
	driftReport,
	enabledGroups,
	readBaseline,
	replaceBlock,
	fillServers,
	hiddenSkill,
	isDevCheckout,
	matchesAny,
	resolveLazyGroups,
	shouldAutoSync,
	readAttempts,
	recordAttempt,
	slimBashContent,
	stripNoise,
	writeDrift,
	baselineDriftNotes,
} from "../extensions/slim-lib/lib.ts";

const seq = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1)).join("\n");
const P = "/tmp/full.log";

test("under the limit and exactly 80 lines are unchanged", () => {
	expect(capOutput(seq(10), 10, P)).toBeUndefined();
	expect(capOutput(seq(80), 80, P)).toBeUndefined();
});

test("81 lines are capped to head + marker + tail", () => {
	const out = capOutput(seq(81), 81, P)!;
	const lines = out.split("\n");
	expect(lines).toHaveLength(BASH_HEAD_LINES + 1 + BASH_TAIL_LINES);
	expect(lines[BASH_HEAD_LINES]).toContain("1 lines omitted");
});

test("many lines keep first 20 and last 60 with the omitted count and path", () => {
	const out = capOutput(seq(5000), 5000, P)!;
	const lines = out.split("\n");
	expect(lines.slice(0, 20)).toEqual(seq(20).split("\n"));
	expect(lines[20]).toBe(`[… 4920 lines omitted; full output: ${P} — grep/tail it rather than re-running]`);
	expect(lines.slice(21)).toEqual(Array.from({ length: 60 }, (_, i) => String(4941 + i)));
});

test("total line count comes from the argument, not the shown text", () => {
	const out = capOutput(seq(300), 9000, P)!;
	expect(out).toContain("8920 lines omitted");
});

test("byte limit trims the tail first, then the head, and always fits", () => {
	const long = "x".repeat(200);
	const text = Array.from({ length: 150 }, (_, i) => `${i}${long}`).join("\n");
	const out = capOutput(text, 150, P)!;
	expect(Buffer.byteLength(out)).toBeLessThanOrEqual(BASH_MAX_BYTES);
	expect(out.startsWith("0x")).toBe(true);
	expect(out).toContain("lines omitted");
	const huge = Array.from({ length: 60 }, (_, i) => `${i}${"y".repeat(2000)}`).join("\n");
	const out2 = capOutput(huge, 60, P)!;
	expect(Buffer.byteLength(out2)).toBeLessThanOrEqual(BASH_MAX_BYTES);
	expect(out2).toContain("lines omitted");
	const one = capOutput("z".repeat(20000), 1, P)!;
	expect(Buffer.byteLength(one)).toBeLessThanOrEqual(BASH_MAX_BYTES);
});

test("gh hint block is removed with its indented lines; later plain lines stay", () => {
	const text = "ok\nhint: do this\n  more detail\n\tand more\nnext line\nhint: second\ndone";
	expect(stripNoise(text)).toBe("ok\nnext line\ndone");
});

test("hint-like text mid-line is untouched", () => {
	const text = "a note: hint: keep\nsee hint: here";
	expect(stripNoise(text)).toBe(text);
});

test("ANSI codes are removed", () => {
	expect(stripNoise("\x1b[31mred\x1b[0m \x1b[1;32mgreen\x1b[0m")).toBe("red green");
});

const text = (t: string) => [{ type: "text", text: t }];

test("slimBashContent: short clean output returns undefined; 80 lines too", () => {
	expect(slimBashContent(text("hi"), undefined, "t1")).toBeUndefined();
	expect(slimBashContent(text(seq(80)), undefined, "t2")).toBeUndefined();
});

test("slimBashContent: noise-only change returns cleaned content", () => {
	expect(slimBashContent(text("\x1b[1mhi\x1b[0m"), undefined, "t3")).toEqual(text("hi"));
});

test("slimBashContent: image blocks are untouched and kept after the capped text", () => {
	const img = { type: "image", data: "abc", mimeType: "image/png" };
	expect(slimBashContent([img, ...text("ok")], undefined, "t4")).toBeUndefined();
	const out = slimBashContent([...text(seq(500)), img], undefined, `t5-${process.pid}`)!;
	rmSync(join(tmpdir(), `pi-bash-t5-${process.pid}.log`)); // the full output it saves
	expect(out[0].type).toBe("text");
	expect(out[1]).toBe(img);
});

test("slimBashContent: total comes from the full-output file when present", () => {
	const path = `/tmp/slim-test-${process.pid}.log`;
	writeFileSync(path, seq(5000) + "\n");
	const out = slimBashContent(text(seq(300)), { fullOutputPath: path }, "t6")!;
	expect(out[0].text).toContain("4920 lines omitted");
	expect(out[0].text).toContain(path);
	expect((out[0].text as string).startsWith("1\n2\n")).toBe(true);
});

test("slimBashContent: without a file, full output is saved to a temp file", () => {
	const out = slimBashContent(text(seq(500)), undefined, `t7-${process.pid}`)!;
	const m = /full output: (\S+)/.exec(out[0].text as string)!;
	expect(m[1]).toContain(`pi-bash-t7-${process.pid}.log`);
	const saved = readFileSync(m[1], "utf8");
	rmSync(m[1]);
	expect(saved.trimEnd()).toBe(seq(500));
});

const LONG = "This first sentence is comfortably longer than forty chars.";

test("clip: text within max is untouched", () => {
	expect(clip("Short. Text.", 50)).toBe("Short. Text.");
});

test("clip: cuts at the last sentence end that fits", () => {
	expect(clip(`${LONG} Second sentence runs on and on.`, 70)).toBe(LONG);
	expect(clip(`${LONG}\nSecond sentence runs on and on.`, 70)).toBe(LONG);
});

test("clip: abbreviations are not sentence ends", () => {
	expect(clip(`${LONG} Tools, e.g. bash, i.e. shell, etc. vs. more words here`, 100)).toBe(LONG);
	expect(clip("Pick a group of related tools, e.g. lsp or dbg or chrome, and more", 60)).toBe(
		"Pick a group of related tools, e.g. lsp or dbg or chrome, an…",
	);
});

test("clip: ? and ! end sentences", () => {
	expect(clip("Is this question longer than forty characters? Yes it is.", 50)).toBe(
		"Is this question longer than forty characters?",
	);
	expect(clip("This exclamation is longer than forty characters! Wow it is.", 55)).toBe(
		"This exclamation is longer than forty characters!",
	);
});

test("clip: hard cut with … when no sentence end past 40 chars", () => {
	expect(clip("Short. Then a long run of words without any end", 30)).toBe("Short. Then a long run of word…");
});

const result = (toolName: string, text: string, details?: unknown, isError = false) => ({
	type: "message",
	message: { role: "toolResult", toolName, content: [{ type: "text", text }], details, isError },
});

test("enabledGroups: rebuilds groups from enable_tools results on the branch", () => {
	const branch = [
		{ type: "model_change" },
		result("enable_tools", "Enabled lsp: lsp_hover", { names: ["lsp_hover"], group: "lsp" }),
		result("enable_tools", "Enabled chrome: chrome_tab", { names: ["chrome_tab"] }),
		result("bash", "Enabled dbg: x"),
		result("enable_tools", "Enabled jev: jev", { group: "jev" }, true),
		result("enable_tools", "Enabled bogus: ", { group: "bogus" }),
	];
	expect([...enabledGroups(branch, ["lsp", "chrome", "dbg", "jev"])].sort()).toEqual(["chrome", "lsp"]);
	expect(enabledGroups([], ["lsp"]).size).toBe(0);
});

test("readBaseline: missing file is created from current", () => {
	const path = `/tmp/slim-baseline-test-${process.pid}-a.json`;
	rmSync(path, { force: true });
	expect(readBaseline(path, { a: "1" })).toEqual({});
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ a: "1" });
});

test("readBaseline: existing file is returned", () => {
	const path = `/tmp/slim-baseline-test-${process.pid}-b.json`;
	writeFileSync(path, '{"a":"0"}');
	expect(readBaseline(path, { a: "1" })).toEqual({ baseline: { a: "0" } });
});

test("readBaseline: corrupt file reports an error and is not overwritten", () => {
	const path = `/tmp/slim-baseline-test-${process.pid}-c.json`;
	writeFileSync(path, "{oops");
	const out = readBaseline(path, { a: "1" });
	expect(out.baseline).toBeUndefined();
	expect(out.error).toBeString();
	expect(readFileSync(path, "utf8")).toBe("{oops");
	expect(existsSync(path)).toBe(true);
});

const MEM = /<memory-policy>[\s\S]*?<\/available-memory-tools>/;

test("replaceBlock: replaces a matching block", () => {
	expect(replaceBlock("a <memory-policy>x</available-memory-tools> b", "<memory-policy>", MEM, "M")).toEqual({ text: "a M b", stale: false });
});

test("replaceBlock: absent block is neither changed nor stale", () => {
	expect(replaceBlock("plain", "<memory-policy>", MEM, "M")).toEqual({ text: "plain", stale: false });
});

test("replaceBlock: block present but pattern unmatched is stale", () => {
	expect(replaceBlock("<memory-policy>x</memory-policy>", "<memory-policy>", MEM, "M")).toEqual({
		text: "<memory-policy>x</memory-policy>",
		stale: true,
	});
});

test("driftReport: no changes and no stale blocks means no drift", () => {
	expect(driftReport({ "desc:a": "1" }, { "desc:a": "1" }, { "desc:a": "A" }, [])).toBeUndefined();
});

test("driftReport: a changed hash reports the key with its current upstream text", () => {
	const upstream = { "desc:a": "new A", "rules:b": ["bullet"] };
	expect(driftReport({ "desc:a": "1", "rules:b": "2" }, { "desc:a": "9", "rules:b": "2" }, upstream, [])).toEqual({
		changed: { "desc:a": "new A" },
		stale: [],
	});
});

test("driftReport: a key missing from the baseline counts as changed; missing upstream text is null", () => {
	expect(driftReport({}, { "rules:b": "2" }, {}, [])).toEqual({ changed: { "rules:b": null }, stale: [] });
});

test("driftReport: without a baseline only stale blocks count", () => {
	expect(driftReport(undefined, { "desc:a": "9" }, { "desc:a": "A" }, [])).toBeUndefined();
	expect(driftReport(undefined, { "desc:a": "9" }, { "desc:a": "A" }, new Set(["<memory-policy>"]))).toEqual({
		changed: {},
		stale: ["<memory-policy>"],
	});
});

test("writeDrift writes the report and deletes the file when there is none", () => {
	const path = "/tmp/slim-drift-test.json";
	rmSync(path, { force: true });
	writeDrift(path, undefined);
	expect(existsSync(path)).toBe(false);
	writeDrift(path, { changed: { "desc:a": "A" }, stale: [] });
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ changed: { "desc:a": "A" }, stale: [] });
	writeDrift(path, undefined);
	expect(existsSync(path)).toBe(false);
});

test("driftKeys sorts changed keys and stale tags into one identity", () => {
	expect(driftKeys({ changed: { "rules:bash": [], "desc:Agent": "A" }, stale: ["<memory-policy>"] })).toEqual([
		"<memory-policy>",
		"desc:Agent",
		"rules:bash",
	]);
	expect(driftKeys({ changed: {}, stale: [] })).toEqual([]);
});

test("shouldAutoSync never starts without drift", () => {
	expect(shouldAutoSync(undefined, {}, 1e12, 1000)).toBe(false);
});

test("shouldAutoSync starts once per drift set, and again after the cooldown", () => {
	const drift = { changed: { "desc:Agent": "A" }, stale: [] };
	const now = 1e12;
	expect(shouldAutoSync(drift, {}, now, 1000)).toBe(true);
	const attempts = recordAttempt({}, drift, now, 1000);
	expect(shouldAutoSync(drift, attempts, now + 999, 1000)).toBe(false);
	expect(shouldAutoSync(drift, attempts, now + 1001, 1000)).toBe(true);
});

test("readAttempts takes the old one-entry shape, and nothing from junk", () => {
	expect(readAttempts({ key: "desc:Agent", at: 5 })).toEqual({ "desc:Agent": 5 });
	expect(readAttempts({ "desc:a": 1, "desc:b": "x" })).toEqual({ "desc:a": 1 });
	for (const junk of [undefined, null, 3, "x"]) expect(readAttempts(junk)).toEqual({});
});

const KNOWN_GROUPS = ["chrome", "workflow", "jev", "memory", "lsp", "dbg"];

test("by default every known group but lsp starts lazy; a default group this load lacks drops out", () => {
	const lazy = [...resolveLazyGroups(undefined, KNOWN_GROUPS)].sort();
	expect(lazy).toEqual(["chrome", "dbg", "jev", "memory", "workflow"]);
});

test("a host lazyGroups list replaces the default and drops unknown names", () => {
	const lazy = [...resolveLazyGroups(["lsp", "nope"], KNOWN_GROUPS)];
	expect(lazy).toEqual(["lsp"]);
});

test("host tool groups start lazy by default, beside the shipped lazy set", () => {
	const lazy = [...resolveLazyGroups(undefined, [...KNOWN_GROUPS, "extra"], ["extra"])].sort();
	expect(lazy).toEqual([...KNOWN_GROUPS.filter((g) => g !== "lsp"), "extra"].sort());
});

test("matchesAny: exact names and `prefix*` patterns", () => {
	expect(matchesAny("chrome_click", ["chrome_*"])).toBe(true);
	expect(matchesAny("jev", ["jev"])).toBe(true);
	expect(matchesAny("jevx", ["jev"])).toBe(false);
	expect(matchesAny("x", [])).toBe(false);
});

const NO_HOST = { hiddenSkills: [], hiddenSkillsByPath: [], hiddenSkillsOutside: [] };

test("hiddenSkill: the shipped list and the host's lists, with `prefix*` patterns", () => {
	expect(hiddenSkill("btw", "/w", ["btw"], NO_HOST)).toBe(true);
	expect(hiddenSkill("wizard", "/w", ["btw"], NO_HOST)).toBe(false);
	expect(hiddenSkill("triage-a", "/w", [], { ...NO_HOST, hiddenSkills: ["triage*"] })).toBe(true);
});

test("hiddenSkill: hiddenSkillsByPath hides only inside the checkout", () => {
	const host = { ...NO_HOST, hiddenSkillsByPath: [{ path: "/repos/acme", skills: ["mail"] }] };
	expect(hiddenSkill("mail", "/repos/acme/sub", [], host)).toBe(true);
	expect(hiddenSkill("mail", "/repos/acme2", [], host)).toBe(false);
	const worktrees = { ...NO_HOST, hiddenSkillsByPath: [{ path: "/repos/acme*", skills: ["mail"] }] };
	expect(hiddenSkill("mail", "/repos/acme.feature/x", [], worktrees)).toBe(true);
	expect(hiddenSkill("mail", "/repos/other", [], worktrees)).toBe(false);
});

test("hiddenSkill: hiddenSkillsOutside hides everywhere but the named paths", () => {
	const host = { ...NO_HOST, hiddenSkillsOutside: [{ paths: ["/cfg", "/dots"], skills: ["desk*"] }] };
	expect(hiddenSkill("desk-theme", "/repos/acme", [], host)).toBe(true);
	expect(hiddenSkill("desk-theme", "/cfg", [], host)).toBe(false);
	expect(hiddenSkill("desk-theme", "/dots/pi", [], host)).toBe(false);
});

test("fillServers: the upstream server list replaces {servers}; none drops it", () => {
	const upstream = "MCP gateway — install.\n\nServers: alpha, beta\n\nUsage:\n";
	expect(fillServers("MCP gateway{servers}. Rest.", upstream)).toBe("MCP gateway (servers: alpha, beta). Rest.");
	expect(fillServers("MCP gateway{servers}. Rest.", "MCP gateway — install.\n")).toBe("MCP gateway. Rest.");
	expect(fillServers("MCP gateway{servers}. Rest.", undefined)).toBe("MCP gateway. Rest.");
});

test("isDevCheckout: a git checkout or worktree, never a plain install", () => {
	const dir = mkdtempSync(join(tmpdir(), "slim-dev-"));
	expect(isDevCheckout(dir)).toBe(false);
	writeFileSync(join(dir, ".git"), "gitdir: /elsewhere\n");
	expect(isDevCheckout(dir)).toBe(true);
	rmSync(dir, { recursive: true, force: true });
});

test("baselineDriftNotes reports a stale baseline from slim-drift.json, nothing without one", () => {
	const dir = mkdtempSync(join(tmpdir(), "slim-doctor-"));
	const path = join(dir, "slim-drift.json");
	expect(baselineDriftNotes(path)).toEqual([]);
	writeDrift(path, { changed: { "rules:bash": "x", "desc:a": "A" }, stale: ["chrome"] });
	expect(baselineDriftNotes(path)).toEqual(["Slim baseline stale: upstream changed chrome, desc:a, rules:bash — run /slim-sync, or update Pibbi."]);
	writeFileSync(path, "{");
	expect(baselineDriftNotes(path)[0]).toContain("Slim baseline: cannot read");
	rmSync(dir, { recursive: true, force: true });
});

test("hostNeutral: agent dir, home, agent types and MCP servers do not change the hash input", () => {
	const text = (dir: string, types: string, servers: string) =>
		`Launch. Agent types:\n${types}\n\nCustom agents: ${dir}/agents/<name>.md.\n\nServers: ${servers}\n\nSearch-mode servers (${servers}): wake.\nEnd ${dir}`;
	const a = hostNeutral(text("/home/a/.pi/agent", "- Explore", "context7"), "/home/a/.pi/agent", "/home/a");
	const b = hostNeutral(text("/home/b/.pi/agent", "- Explore\n- Mine", "slack, jira"), "/home/b/.pi/agent", "/home/b");
	expect(a).toBe(b);
	expect(a).toBe("Launch. Agent types:\n<types>\n\nCustom agents: <agentDir>/agents/<name>.md.\n\n\nEnd <agentDir>");
	expect(hostNeutral(undefined, "/x", "/y")).toBe(undefined);
	// A list that ends the text (SubagentWorkflow's) is masked too.
	expect(hostNeutral("Run.\n\nAgent types for agent(prompt, {agentType}):\n- a\n- Mine", "/x", "/y")).toBe(
		"Run.\n\nAgent types for agent(prompt, {agentType}):\n<types>",
	);
});

test("hostNeutral: disabled MCP servers and degenerate home paths do not change the hash input", () => {
	const text = (disabled: string) => `A\nDisabled servers (enable with mcp): ${disabled}\nB /home/ab/x`;
	expect(hostNeutral(text("jira"), "/home/a/.pi/agent", "/home/a")).toBe("A\nB /home/ab/x");
	expect(hostNeutral("a/b /home/a/c", "", "/")).toBe("a/b /home/a/c");
});

test("hostNeutral: where a package is installed does not change the hash input", () => {
	const read = (root: string) => `read \`${root}/node_modules/@tintinweb/pi-subagents/skills/x/SKILL.md\` first`;
	expect(hostNeutral(read("/home/a/.pi/agent/npm"), "/home/a/.pi/agent", "/home/a")).toBe(
		hostNeutral(read("/home/b/repos/Pibbi.wt"), "/home/b/.pi/agent", "/home/b"),
	);
});

test("no Pibbi extension points at pi-subagents' workflow-authoring skill", async () => {
	const { readdirSync } = await import("node:fs");
	const dir = join(import.meta.dirname, "..", "extensions");
	const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.(ts|js|mjs)$/.test(f));
	expect(files.filter((f) => readFileSync(join(dir, f), "utf8").includes("workflow-authoring"))).toEqual([]);
});
