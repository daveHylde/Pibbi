import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's pages.sh (#416): the limits of the ledger and the standing orders, and the one command that shortens
// either, moving every line it drops to an archive first.
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/pibbi/herr-nilsson/pages.sh");
const TODAY = "2026-12-22";

function board() {
	const dir = tmpDir("pages-");
	const base = path.join(dir, "o_x");
	const draft = path.join(tmpDir("pages-draft-"), "draft.md");
	const run = (args: string[], env: Record<string, string> = {}) => {
		const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...process.env, PAGES_TODAY: TODAY, ...env }, encoding: "utf8" });
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const read = (ext: string) => fs.readFileSync(`${base}${ext}`, "utf8");
	const write = (ext: string, text: string) => fs.writeFileSync(`${base}${ext}`, text);
	const put = (kind: string, text: string, env?: Record<string, string>) => {
		fs.writeFileSync(draft, text);
		return run(["put", base, kind, draft], env);
	};
	return { dir, base, draft, run, read, write, put, check: () => run(["check", base]), files: () => fs.readdirSync(dir).sort() };
}

test("check passes missing pages and pages at the limit, and names a page one byte over", () => {
	const b = board();
	assert.deepEqual(b.check(), { code: 0, out: "", err: "" });
	b.write(".md", "x".repeat(8192));
	b.write(".orders.md", "- rule: be brief\n");
	assert.deepEqual(b.check(), { code: 0, out: "", err: "" });
	b.write(".md", "é".repeat(4096) + "x"); // bytes, not characters
	const over = b.check();
	assert.equal(over.code, 1);
	assert.equal(over.out, "o_x.md is 8193 bytes, over 8192\n");
});

test("check holds the standing orders to one short line per rule, whole and per line; pause and hold lines pass as they are", () => {
	const b = board();
	b.write(".orders.md", `- rule: ${"r".repeat(492)}\n\n- pause: until the user is back\n* hold: infra/** ${"h".repeat(600)} (until the release)\n- hold-spec: #12 waits\n- order: #9 #12 one schema\n`);
	assert.deepEqual(b.check(), { code: 0, out: "", err: "" });
	b.write(".orders.md", `- rule: ${"r".repeat(493)}\n  its second line\n`);
	assert.equal(b.check().out, "o_x.orders.md line 1: 501 bytes, over 500 for a rule\no_x.orders.md line 2: not a `- rule:`, `- pause:`, `- hold:`, `- hold-spec:` or `- order:` line\n");
	b.write(".orders.md", `- rule: ${"r".repeat(400)}\n`.repeat(21));
	assert.equal(b.check().out, "o_x.orders.md is 8589 bytes, over 8192\n");
});

test("check reports an expired line from the day after its end date, and a rule whose end date it cannot read", () => {
	const b = board();
	b.write(
		".orders.md",
		[
			"- rule: ends today (until 2026-12-22)",
			"- rule: over (until 2026-12-21)",
			"- rule: over too (picks until 2026-12-01, or #12 done).",
			"- hold: infra/** frozen (until 2026-12-20)",
			"- rule: no date (until #12 is done)",
			"- rule: no such day (until 2026-02-31)",
			"- rule: (until 2026-12-01) is not last",
			"- rule: wait until 2026-01-01 was a date in the text",
		].join("\n"), // no newline at the end
	);
	const r = b.check();
	assert.equal(r.code, 1);
	assert.deepEqual(r.out.trimEnd().split("\n"), [
		"o_x.orders.md line 5: end it in `(until YYYY-MM-DD)` or `(until YYYY-MM-DD, or <event>)`",
		"o_x.orders.md line 6: end it in `(until YYYY-MM-DD)` or `(until YYYY-MM-DD, or <event>)`",
		"o_x.orders.md line 7: end it in `(until YYYY-MM-DD)` or `(until YYYY-MM-DD, or <event>)`",
		"o_x.orders.md line 2 expired on 2026-12-21: - rule: over (until 2026-12-21)",
		"o_x.orders.md line 3 expired on 2026-12-01: - rule: over too (picks until 2026-12-01, or #12 done).",
		"o_x.orders.md line 4 expired on 2026-12-20: - hold: infra/** frozen (until 2026-12-20)",
	]);
});

test("a merge order or hold without a reason is reported, and put says so without refusing the draft (#506)", () => {
	const b = board();
	const bare = [
		"- order: #9 #12",
		"- order: #9, #12 live: cluster",
		"- order: #9 #12 (until 2026-12-30)",
		"- hold: infra/** k8s/**",
		"* hold: `infra/` **/.env (until 2026-12-30, or the release)",
		"- hold:",
		"- hold-spec: #12",
	];
	const reasoned = [
		"- order: #9 #12 one schema",
		"- order: #9, #12 live: cluster it deletes the pool",
		"- hold: infra/** no applies before the release",
		"- hold: nothing merges today",
		"- hold-spec: #12 waits",
		"- pause:",
	];
	const report = bare.map((line, i) => `o_x.orders.md line ${i + 1}: a merge order or hold without a reason: ${line}\n`).join("");
	b.write(".orders.md", [...bare, ...reasoned].join("\n"));
	assert.deepEqual(b.check(), { code: 1, out: report, err: "" });
	const put = b.put("orders", [...bare, ...reasoned, ""].join("\n"));
	assert.equal(put.code, 0, put.err);
	assert.ok(put.out.endsWith(report), put.out);
});

test("put moves an oversized ledger to the archive with nothing lost, then the short page takes its place", () => {
	const b = board();
	const old = `# Ledger\n\n## Run\n- goal: ship\n\n## Decisions\n${Array.from({ length: 1500 }, (_, i) => `- decision ${i}: ${"w".repeat(80)}`).join("\n")}\n- kept`;
	b.write(".md", old);
	const page = "# Ledger\n\n## Run\n- goal: ship\n\n## Decisions\n- kept\n- new\n";
	const r = b.put("ledger", page);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /^o_x\.md: \d+ of 8192 bytes; what it dropped is in o_x\.archive\.md\n$/);
	assert.equal(b.read(".md"), page);
	const archive = b.read(".archive.md");
	const have = new Set([...archive.split("\n"), ...page.split("\n")]);
	for (const line of old.split("\n")) assert.ok(have.has(line), line);
	// Dated, under the heading its lines stood under, without what the page kept.
	assert.match(archive, /^# Archived \d{4}-\d\d-\d\d \d\d:\d\d from o_x\.md\n## Decisions\n- decision 0: /);
	assert.doesNotMatch(archive, /goal: ship/);
	assert.deepEqual(b.files(), ["o_x.archive.md", "o_x.md"], "no temp file is left");
});

test("put is safe to run twice, also after a stop between the archive and the page, and appends to what is there", () => {
	const b = board();
	b.write(".md", "- a\n- b\n");
	b.put("ledger", "- b\n- c\n");
	const first = b.read(".archive.md");
	assert.match(b.put("ledger", "- b\n- c\n").out, /unchanged/);
	assert.equal(b.read(".archive.md"), first);
	b.write(".md", "- a\n- b\n"); // stopped before the page was replaced
	assert.equal(b.put("ledger", "- b\n- c\n").code, 0);
	assert.equal(b.read(".archive.md"), first);
	assert.equal(b.read(".md"), "- b\n- c\n");
	b.put("ledger", "- c\n");
	assert.ok(b.read(".archive.md").startsWith(first));
	assert.match(b.read(".archive.md").slice(first.length), /^# Archived [^\n]*\n- b\n$/);
});

test("put that drops nothing writes no archive, and a first page needs none", () => {
	const b = board();
	assert.equal(b.put("ledger", "- a\n").code, 0);
	assert.equal(b.put("ledger", "- a\n- b\n").code, 0);
	assert.deepEqual(b.files(), ["o_x.md"]);
});

test("put keeps old orders wording in its own archive, tells of an expired rule, and leaves a pause line a pause", () => {
	const b = board();
	b.write(".orders.md", "- rule: a long old wording\n- pause: release\n");
	const r = b.put("orders", "- rule: short\n- pause: release\n- rule: old (until 2026-12-01)\n");
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /line 3 expired on 2026-12-01/);
	assert.match(b.read(".orders.archive.md"), /from o_x\.orders\.md\n- rule: a long old wording\n$/);
	assert.match(b.read(".orders.md"), /^- pause: release$/m);
	assert.deepEqual(b.files(), ["o_x.orders.archive.md", "o_x.orders.md"]);
});

test("put refuses a draft over a limit, an empty or a missing one, and changes nothing", () => {
	const b = board();
	b.write(".md", "- a\n");
	b.write(".orders.md", "- rule: a\n");
	const over = b.put("ledger", "x".repeat(8193));
	assert.equal(over.code, 1);
	assert.match(over.err, /draft\.md is 8193 bytes, over 8192/);
	assert.match(b.put("orders", `- rule: ${"r".repeat(600)}\n`).err, /line 1: 608 bytes, over 500 for a rule/);
	assert.equal(b.put("ledger", "").code, 1);
	assert.equal(b.run(["put", b.base, "ledger", `${b.draft}.gone`]).code, 1);
	assert.equal(b.read(".md"), "- a\n");
	assert.deepEqual(b.files(), ["o_x.md", "o_x.orders.md"]);
});

test("put leaves the page alone when a dropped line did not reach the archive, or the archive cannot be written", () => {
	const b = board();
	b.write(".md", "- a\n- b\n");
	const bin = tmpDir("pages-bin-");
	fs.writeFileSync(path.join(bin, "diff"), "#!/bin/sh\necho '-- a'\n", { mode: 0o755 }); // loses `- b`
	const lost = b.put("ledger", "- c\n", { PATH: `${bin}:${process.env.PATH}` });
	assert.equal(lost.code, 1);
	assert.match(lost.err, /did not reach the archive.*nothing was changed/);
	assert.deepEqual(b.files(), ["o_x.md"]);
	fs.mkdirSync(`${b.base}.archive.md`);
	assert.equal(b.put("ledger", "- c\n").code, 1);
	assert.equal(b.read(".md"), "- a\n- b\n");
	assert.deepEqual(b.files(), ["o_x.archive.md", "o_x.md"]);
});

test("wrong arguments print the usage", () => {
	const b = board();
	for (const args of [[], ["check"], ["put", b.base, "ledger"], ["put", b.base, "notes", b.draft], ["drop", b.base]]) {
		const r = b.run(args);
		assert.equal(r.code, 2);
		assert.match(r.err, /pages\.sh check <board base>/);
	}
});
