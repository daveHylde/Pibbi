import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import handoff from "../extensions/handoff.ts";
import { tmpDir } from "./sandbox.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A git repo on `branch`, with `.pi/settings.json` holding `pibbi.handoff` when given. */
function repo(branch: string, config?: object) {
	const dir = tmpDir("pibbi-handoff-");
	git(dir, "init", "-q", "-b", branch);
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	if (config) {
		mkdirSync(join(dir, ".pi"));
		writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ pibbi: { handoff: config } }));
	}
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--allow-empty", "-m", "init");
	return dir;
}

/**
 * Loads the extension against a stub pi; `handOff` calls handoff_session in `cwd`, settles,
 * runs the queued /handoff-to and returns the new session's kickoff message.
 */
async function handOff(cwd: string, params: { path?: string; focus?: string }) {
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const handlers = new Map<string, () => void>();
	const sent: string[] = [];
	const pi: any = {
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: (name: string, c: any) => commands.set(name, c),
		on: (name: string, fn: any) => handlers.set(name, fn),
		sendUserMessage: (m: string) => sent.push(m),
	};
	handoff(pi);
	const ctx: any = { cwd };
	const result = await tools.get("handoff_session").execute("id", params, undefined, undefined, ctx);
	handlers.get("agent_settled")!();
	assert.equal(sent.length, 1, "a /handoff-to is queued");
	const kicked: string[] = [];
	await commands.get("handoff-to").handler(sent[0].replace(/^\/handoff-to /, ""), {
		cwd,
		ui: { notify: () => {} },
		waitForIdle: async () => {},
		sessionManager: { getSessionFile: () => "parent.jsonl" },
		newSession: async (o: any) => o.withSession({ sendUserMessage: async (t: string) => kicked.push(t) }),
	});
	return { result, kickoff: kicked[0] };
}

test("without repo config the temp doc is handed off as today", async () => {
	const cwd = repo("main");
	const doc = join(tmpDir("handoff-"), "handoff-plain.md");
	writeFileSync(doc, "# notes\n");
	const { result, kickoff } = await handOff(cwd, { path: doc, focus: "ship it" });
	assert.equal(result.terminate, true);
	assert.equal(kickoff, `Read the handoff document at ${doc} and continue the work it describes. Focus: ship it`);
	assert.equal(result.details.handedOff, true, "usage stats count only a handoff that proceeded");
	assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1, "nothing committed");
});

test("with repo config the doc lands at the resolved path, is committed and kicked off with the repo text", async () => {
	const cwd = repo("feat/x", { path: "docs/wip/<branch>/RESUME.md", kickoff: "Read <doc> and continue the work it describes." });
	const doc = join(tmpDir("handoff-"), "handoff-config.md");
	writeFileSync(doc, "# resume\n");
	const { result, kickoff } = await handOff(cwd, { path: doc, focus: "tests" });
	const target = join(cwd, "docs/wip/feat-x/RESUME.md");
	assert.equal(result.terminate, true);
	assert.equal(readFileSync(target, "utf8"), "# resume\n");
	assert.equal(git(cwd, "status", "--porcelain"), "", "doc committed");
	assert.match(git(cwd, "log", "-1", "--name-only", "--format="), /docs\/wip\/feat-x\/RESUME\.md/);
	assert.equal(kickoff, `Read ${target} and continue the work it describes. Focus: tests`);
});

test("with repo config a doc already written at the resolved path needs no path argument", async () => {
	const cwd = repo("feat/x", { path: "docs/wip/<branch>/RESUME.md" });
	const target = join(cwd, "docs/wip/feat-x/RESUME.md");
	mkdirSync(join(cwd, "docs/wip/feat-x"), { recursive: true });
	writeFileSync(target, "# resume\n");
	const { kickoff } = await handOff(cwd, {});
	assert.equal(git(cwd, "status", "--porcelain"), "");
	assert.equal(kickoff, `Read the handoff document at ${target} and continue the work it describes.`);
});

test("on the default branch the doc is left untracked and the kickoff says so", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md", kickoff: "Read <doc> and continue the work it describes." });
	const doc = join(tmpDir("handoff-"), "handoff-default.md");
	writeFileSync(doc, "# resume\n");
	const { result, kickoff } = await handOff(cwd, { path: doc, focus: "tests" });
	const target = join(cwd, "docs/wip/main/RESUME.md");
	assert.equal(result.terminate, true);
	assert.equal(readFileSync(target, "utf8"), "# resume\n");
	assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1, "nothing committed on main");
	assert.match(git(cwd, "status", "--porcelain"), /^\?\? docs\//, "doc untracked");
	assert.match(result.content[0].text, /not committed/);
	assert.equal(
		kickoff,
		`Read ${target} and continue the work it describes. ${target} is untracked: main is the default branch, so the handoff did not commit it. Move it into your worktree's branch and commit it there. Focus: tests`,
	);
});

test("on the default branch the kickoff claims untracked only for the repo doc, and only while untracked", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md" });
	const other = join(tmpDir("handoff-"), "handoff-other.md");
	writeFileSync(other, "# other\n");
	const kickoffFor = async (doc: string) => {
		const kicked: string[] = [];
		const commands = new Map<string, any>();
		handoff({ registerTool: () => {}, registerCommand: (n: string, c: any) => commands.set(n, c), on: () => {} } as any);
		await commands.get("handoff-to").handler(doc, {
			cwd,
			waitForIdle: async () => {},
			sessionManager: { getSessionFile: () => "parent.jsonl" },
			newSession: async (o: any) => o.withSession({ sendUserMessage: async (t: string) => kicked.push(t) }),
		});
		return kicked[0];
	};
	assert.doesNotMatch(await kickoffFor(other), /untracked/, "a hand-picked other doc gets no note");
	const target = join(cwd, "docs/wip/main/RESUME.md");
	mkdirSync(join(cwd, "docs/wip/main"), { recursive: true });
	writeFileSync(target, "# resume\n");
	assert.match(await kickoffFor(target), /untracked/);
	git(cwd, "add", "--", target);
	git(cwd, "commit", "-q", "-m", "committed by the old tool");
	assert.doesNotMatch(await kickoffFor(target), /untracked/, "a doc already tracked is not called untracked");
});

test("the default branch is read from origin/HEAD", async () => {
	const cwd = repo("trunk", { path: "docs/wip/<branch>/RESUME.md" });
	git(cwd, "update-ref", "refs/remotes/origin/trunk", "HEAD");
	git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
	mkdirSync(join(cwd, "docs/wip/trunk"), { recursive: true });
	writeFileSync(join(cwd, "docs/wip/trunk/RESUME.md"), "# resume\n");
	await handOff(cwd, {});
	assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1, "nothing committed on trunk");
});

test("with repo config but no doc anywhere the handoff is refused", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md" });
	const tools = new Map<string, any>();
	handoff({ registerTool: (t: any) => tools.set(t.name, t), registerCommand: () => {}, on: () => {} } as any);
	const result = await tools.get("handoff_session").execute("id", {}, undefined, undefined, { cwd });
	assert.notEqual(result.terminate, true);
	assert.notEqual(result.details?.handedOff, true);
	assert.match(result.content[0].text, /docs\/wip\/main\/RESUME\.md/);
	assert.equal(existsSync(join(cwd, "docs")), false);
});
