import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// The approval record (scripts/approvals.ts), through its command as dispatch.sh and start.sh run it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../scripts/approvals.ts");

function store() {
	const T = tmpDir("approvals-");
	const file = path.join(T, "herr-nilsson", "dispatch", "o_x.approvals.json");
	const run = (...args: string[]) => {
		const r = spawnSync(SCRIPT, [...args, "--repo", "o/X"], { cwd: T, env: { ...process.env, XDG_STATE_HOME: T }, encoding: "utf8" });
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const read = () => JSON.parse(run("read").out);
	const write = (text: string) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
	};
	return { file, run, read, write };
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;

test("no record reads as not there; approve creates it with the date and how it was given, one active entry per issue", () => {
	const s = store();
	assert.deepEqual(s.read(), { repo: "o/X", file: s.file, present: false, entries: [] });
	assert.equal(s.run("approve", "--how", "his card", "12", "#14").code, 0);
	assert.equal(s.run("approve", "--how", "again", "12").code, 0);
	const { present, entries } = s.read();
	assert.equal(present, true);
	assert.deepEqual(entries.map((e: any) => [e.issue, e.how]), [[12, "his card"], [14, "his card"]]);
	assert.match(entries[0].approved, ISO);
	assert.equal(JSON.parse(fs.readFileSync(s.file, "utf8")).version, 1);
});

test("an entry that ended stays as history, and the issue needs a new one; started is recorded once", () => {
	const s = store();
	s.run("approve", "12", "14");
	assert.equal(s.run("started", "12").code, 0);
	const started = s.read().entries[0].started;
	assert.match(started, ISO);
	s.run("started", "12");
	assert.equal(s.read().entries[0].started, started);
	assert.equal(s.run("withdraw", "14").code, 0);
	assert.equal(s.run("finish", "12").code, 0);
	assert.deepEqual(s.read().entries.map((e: any) => [e.issue, e.end]), [[12, "finished"], [14, "withdrawn"]]);
	assert.equal(s.run("approve", "12").code, 0);
	assert.deepEqual(s.read().entries.map((e: any) => [e.issue, e.end]), [[12, "finished"], [14, "withdrawn"], [12, undefined]]);
});

test("withdraw and finish change nothing when one of the issues has no active approval", () => {
	const s = store();
	s.run("approve", "12");
	const before = fs.readFileSync(s.file, "utf8");
	for (const command of ["withdraw", "finish"]) {
		const r = s.run(command, "12", "14");
		assert.equal(r.code, 1, command);
		assert.match(r.err, /#14 has no approval/);
	}
	assert.equal(fs.readFileSync(s.file, "utf8"), before);
});

test("adopt records only issues with no entry at all, as started, and creates the record even for none", () => {
	const s = store();
	assert.equal(s.run("adopt").code, 0);
	assert.deepEqual(s.read().entries, []);
	assert.equal(s.read().present, true);
	s.run("approve", "12");
	s.run("withdraw", "12");
	assert.equal(s.run("adopt", "12", "14").code, 0);
	const { entries } = s.read();
	assert.deepEqual(entries.map((e: any) => [e.issue, e.how, !!e.started, e.end]), [[12, "given to --approve", false, "withdrawn"], [14, "was running", true, undefined]]);
});

test("a malformed record is an error for every reader and writer, and is left as it is", () => {
	const entry = { issue: 12, approved: "2026-12-22T08:00:00.000Z", how: "x" };
	const file = (entries: unknown, more = {}) => JSON.stringify({ version: 1, repo: "o/X", entries, ...more });
	for (const text of [
		"",
		"{",
		file([], { version: 2 }),
		file({}),
		file([{ ...entry, issue: "12" }]),
		file([{ ...entry, approved: "yesterday" }]),
		file([{ issue: 12, approved: entry.approved }]),
		file([{ ...entry, end: "finished" }]),
		file([{ ...entry, ended: entry.approved, end: "done" }]),
		file([entry, entry]),
	]) {
		const s = store();
		s.write(text);
		for (const args of [["read"], ["approve", "14"], ["adopt"], ["withdraw", "12"]]) assert.equal(s.run(...args).code, 1, `${args[0]} ${text}`);
		assert.equal(fs.readFileSync(s.file, "utf8"), text);
	}
});

test("a command it does not know, one without an issue and a number that is none are refused with the usage", () => {
	const s = store();
	for (const args of [[], ["nonsense", "12"], ["approve"], ["withdraw", "#0"], ["finish", "x"], ["read", "12"]]) {
		const r = s.run(...args);
		assert.equal(r.code, 2, args.join(" "));
		assert.match(r.err, /^usage: approvals\.ts/);
	}
	assert.equal(fs.existsSync(s.file), false);
});
