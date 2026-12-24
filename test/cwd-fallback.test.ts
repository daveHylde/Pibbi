/**
 * The bash tool keeps working when the session cwd vanishes (a checkout renamed mid-session):
 * the call falls back to the nearest existing ancestor, prepends a one-line warning naming the
 * dead path and the fallback, and still runs the command. A live cwd runs untouched.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import { resolveFallbackCwd, withCwdFallback } from "../extensions/cwd-fallback-lib.ts";

const ctx = (cwd: string) =>
	({
		cwd,
		sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
		model: undefined,
		thinkingLevel: undefined,
	}) as never;

test("the fallback is the nearest existing ancestor", () => {
	const root = mkdtempSync(join(tmpdir(), "cwd-dead-"));
	mkdirSync(join(root, "live"));
	expect(resolveFallbackCwd(join(root, "live", "gone", "deeper"))).toBe(join(root, "live"));
	rmSync(root, { recursive: true, force: true });
});

test("the fallback ends at $HOME when no ancestor exists", () => {
	expect(resolveFallbackCwd("/nowhere/deeper", () => false)).toBe(homedir());
});

test("wrapped execute is untouched when the session cwd exists", async () => {
	const dir = mkdtempSync(join(tmpdir(), "cwd-ok-"));
	const execute = withCwdFallback(async () => ({ content: [{ type: "text", text: "PIBBI_OK" }] }));
	const result = await execute("id", {}, undefined, undefined, ctx(dir));
	expect(result.content[0].text).toBe("PIBBI_OK");
	rmSync(dir, { recursive: true, force: true });
});

test("wrapped execute warns and still runs when the session cwd is gone", async () => {
	const root = mkdtempSync(join(tmpdir(), "cwd-dead-"));
	const dead = join(root, "missing", "deeper");
	const bash = withCwdFallback(createBashTool(process.cwd()).execute as any);
	const result = await bash("id", { command: "echo PIBBI_OK" }, undefined, undefined, ctx(dead));
	const text: string = result.content[0].text;
	expect(text).toContain(`Warning: working directory ${dead} no longer exists; running in ${root}`);
	expect(text).toContain("PIBBI_OK");
	rmSync(root, { recursive: true, force: true });
});

test("a failing command keeps its error status under the fallback", async () => {
	const root = mkdtempSync(join(tmpdir(), "cwd-dead-"));
	const dead = join(root, "gone");
	const bash = withCwdFallback(createBashTool(process.cwd()).execute as any);
	const result = await bash("id", { command: "exit 3" }, undefined, undefined, ctx(dead));
	expect(result.isError).toBe(true);
	expect(String(result.content[0].text)).toContain("Command exited with code 3");
	rmSync(root, { recursive: true, force: true });
});

test("the fallback ctx keeps non-enumerable members, and a thrown error carries the warning", async () => {
	const root = mkdtempSync(join(tmpdir(), "cwd-dead-"));
	const dead = join(root, "gone");
	const live = ctx(dead);
	Object.defineProperty(live, "executeTool", { value: () => "PIBBI_TOOL", enumerable: false });
	let seen: any;
	const execute = withCwdFallback(async (_id, _params, _signal, _onUpdate, c) => {
		seen = c;
		throw new Error("aborted");
	});
	await assert.rejects(execute("id", {}, undefined, undefined, live), (error: Error) => {
		expect(error.message).toContain(`Warning: working directory ${dead} no longer exists; running in ${root}`);
		expect(error.message).toContain("aborted");
		return true;
	});
	expect(seen.cwd).toBe(root);
	expect(seen.executeTool()).toBe("PIBBI_TOOL");
	rmSync(root, { recursive: true, force: true });
});

test("a rerouted call is told to the recorder once; a live cwd is not", async () => {
	let rerouted = 0;
	const execute = withCwdFallback(async () => ({ content: [{ type: "text", text: "ok" }] }), () => rerouted++);
	await execute("id", {}, undefined, undefined, ctx(tmpdir()));
	expect(rerouted).toBe(0);
	await execute("id", {}, undefined, undefined, ctx("/nowhere/at/all"));
	expect(rerouted).toBe(1);
});
