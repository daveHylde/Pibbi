import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import handoff from "../extensions/handoff.ts";
import { tmpDir } from "./sandbox.ts";
import { fakeIssue, ticketRepo } from "./ticket-repo.ts";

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

const SESSION = "0199c0de-0000-7000-8000-00001111aaaa";
const OTHER = "0199c0de-0000-7000-8000-00002222bbbb";
const sessionManager = (id = SESSION) => ({ getSessionId: () => id, getSessionFile: () => "parent.jsonl" });

/** A temp handoff doc holding `text`. */
function tempDoc(text: string) {
	const doc = join(tmpDir("handoff-"), "handoff-doc.md");
	writeFileSync(doc, text);
	return doc;
}

/** Writes `text` at the repo-relative `file`, creating its directory. */
function put(cwd: string, file: string, text: string) {
	mkdirSync(dirname(join(cwd, file)), { recursive: true });
	writeFileSync(join(cwd, file), text);
	return join(cwd, file);
}

/** handoff_session alone: the result, with nothing settled or kicked off. */
async function callTool(cwd: string, params: { path?: string; issue?: number }, id?: string) {
	const tools = new Map<string, any>();
	handoff({ registerTool: (t: any) => tools.set(t.name, t), registerCommand: () => {}, on: () => {} } as any);
	return tools.get("handoff_session").execute("id", params, undefined, undefined, { cwd, sessionManager: sessionManager(id) });
}

/**
 * Loads the extension against a stub pi; `handOff` calls handoff_session in `cwd`, settles,
 * runs the queued /handoff-to and returns the new session's kickoff message.
 */
async function handOff(cwd: string, params: { path?: string; issue?: number; focus?: string }, id?: string) {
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
	const ctx: any = { cwd, sessionManager: sessionManager(id) };
	const result = await tools.get("handoff_session").execute("id", params, undefined, undefined, ctx);
	handlers.get("agent_settled")!();
	assert.equal(sent.length, 1, "a /handoff-to is queued");
	const kicked: string[] = [];
	await commands.get("handoff-to").handler(sent[0].replace(/^\/handoff-to /, ""), {
		cwd,
		ui: { notify: () => {} },
		waitForIdle: async () => {},
		sessionManager: sessionManager(id),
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

test("on the default branch the doc is left untracked and the kickoff identifies the note path", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md", kickoff: "Read <doc> and continue the work it describes." });
	const doc = join(tmpDir("handoff-"), "handoff-default.md");
	writeFileSync(doc, "# resume\n");
	const { result, kickoff } = await handOff(cwd, { path: doc, focus: "tests" });
	const target = join(cwd, "docs/wip/main/RESUME-1111aaaa.md");
	assert.equal(result.terminate, true);
	assert.equal(readFileSync(target, "utf8"), "# resume\n");
	assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1, "nothing committed on main");
	assert.match(git(cwd, "status", "--porcelain"), /^\?\? docs\//, "doc untracked");
	assert.match(result.content[0].text, /not committed/);
	assert.ok(kickoff.includes(target), "the kickoff identifies the note path");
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
	assert.doesNotMatch(await kickoffFor(put(cwd, "docs/wip/main/RESUME.md", "# shared\n")), /untracked/, "the shared path is no session's note");
	assert.doesNotMatch(await kickoffFor(put(cwd, "docs/wip/main/RESUME-of-the-release.md", "# other\n")), /untracked/);
	const target = put(cwd, "docs/wip/main/RESUME-2222bbbb.md", "# resume\n");
	assert.match(await kickoffFor(target), /untracked/, "another session's note, run by hand");
	git(cwd, "add", "--", target);
	git(cwd, "commit", "-q", "-m", "committed by the old tool");
	assert.doesNotMatch(await kickoffFor(target), /untracked/, "a doc already tracked is not called untracked");
});

test("the default branch is read from origin/HEAD", async () => {
	const cwd = repo("trunk", { path: "docs/wip/<branch>/RESUME.md" });
	git(cwd, "update-ref", "refs/remotes/origin/trunk", "HEAD");
	git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
	mkdirSync(join(cwd, "docs/wip/trunk"), { recursive: true });
	writeFileSync(join(cwd, "docs/wip/trunk/RESUME-1111aaaa.md"), "# resume\n");
	await handOff(cwd, {});
	assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1, "nothing committed on trunk");
});

test("with repo config but no doc anywhere the handoff is refused", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md" });
	const result = await callTool(cwd, {});
	assert.notEqual(result.terminate, true);
	assert.notEqual(result.details?.handedOff, true);
	assert.match(result.content[0].text, /docs\/wip\/main\/RESUME-1111aaaa\.md/);
	assert.equal(existsSync(join(cwd, "docs")), false);
});

test("on the default branch a note at the shared path is not read, overwritten or deleted", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md" });
	const shared = put(cwd, "docs/wip/main/RESUME.md", "# someone else's\n");
	const refused = await callTool(cwd, {});
	assert.notEqual(refused.terminate, true, "the shared note is not this session's");
	assert.match(refused.content[0].text, /write it to \S+RESUME-1111aaaa\.md/);
	await handOff(cwd, { path: tempDoc("# mine\n") });
	assert.equal(readFileSync(shared, "utf8"), "# someone else's\n");
});

test("on the default branch every session keeps its own note and replaces only that", async () => {
	const cwd = repo("main", { path: "docs/wip/<branch>/RESUME.md" });
	const first = join(cwd, "docs/wip/main/RESUME-1111aaaa.md");
	await handOff(cwd, { path: tempDoc("# first\n") });
	await handOff(cwd, { path: tempDoc("# second\n") }, OTHER);
	assert.equal(readFileSync(first, "utf8"), "# first\n");
	assert.equal(readFileSync(join(cwd, "docs/wip/main/RESUME-2222bbbb.md"), "utf8"), "# second\n");
	const { kickoff } = await handOff(cwd, { path: tempDoc("# first, again\n") });
	assert.equal(readFileSync(first, "utf8"), "# first, again\n");
	assert.match(kickoff, /RESUME-1111aaaa\.md is untracked/);
});

test("on a work branch an uncommitted note is committed before it is replaced", async () => {
	const cwd = repo("feat/x", { path: "docs/wip/<branch>/RESUME.md" });
	const file = "docs/wip/feat-x/RESUME.md";
	const target = put(cwd, file, "# untracked\n");
	await handOff(cwd, { path: tempDoc("# next\n") });
	assert.equal(git(cwd, "show", `HEAD~1:${file}`), "# untracked");
	writeFileSync(target, "# edited\n");
	await handOff(cwd, { path: tempDoc("# last\n") });
	assert.equal(git(cwd, "show", `HEAD~1:${file}`), "# edited");
	assert.equal(git(cwd, "show", `HEAD:${file}`), "# last");
});

test("on a work branch a note that cannot be committed is not overwritten and nothing is handed off", async () => {
	const cwd = repo("feat/x", { path: "docs/wip/<branch>/RESUME.md" });
	const target = put(cwd, "docs/wip/feat-x/RESUME.md", "# only copy\n");
	const hook = put(cwd, ".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n");
	chmodSync(hook, 0o755);
	const result = await callTool(cwd, { path: tempDoc("# next\n") });
	assert.equal(readFileSync(target, "utf8"), "# only copy\n");
	assert.notEqual(result.terminate, true);
	assert.notEqual(result.details?.handedOff, true);
	assert.match(result.content[0].text, /not overwritten.*no handoff queued/i);
});

test("on a work branch a failed commit of the new note is reported and the handoff goes on", async () => {
	const cwd = repo("feat/x", { path: "docs/wip/<branch>/RESUME.md" });
	chmodSync(put(cwd, ".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n"), 0o755);
	const result = await callTool(cwd, { path: tempDoc("# next\n") });
	assert.equal(result.terminate, true);
	assert.match(result.content[0].text, /Commit of \S+RESUME\.md failed/);
});

test("a session folder that is gone by the time it is read hides none of the other docs", () => {
	const systemTmp = tmpDir("system-tmp-");
	const cache = tmpDir("cache-");
	const root = join(cache, "pibbi", "tmp");
	mkdirSync(join(root, "there"), { recursive: true });
	// Listed among the session folders, and nothing is there when it is read.
	symlinkSync(join(cache, "removed"), join(root, "gone"));
	const docs = [join(systemTmp, "handoff-in-tmp.md"), join(root, "there", "handoff-in-a-folder.md")];
	for (const doc of docs) writeFileSync(doc, "");

	let complete: (prefix: string) => { label: string }[] | null = () => null;
	handoff({ registerTool: () => {}, on: () => {}, registerCommand: (_name: string, c: any) => (complete = c.getArgumentCompletions) } as any, { env: { XDG_CACHE_HOME: cache }, systemTmp });
	assert.deepEqual(complete("")!.map((i) => i.label).sort(), [...docs].sort());
});

/** Runs `body` with issue 7, holding `text`, on the forge. */
async function withIssue(text: string, body: () => Promise<void>) {
	const before = process.env.PATH;
	process.env.PATH = fakeIssue(7, text).PATH;
	try {
		await body();
	} finally {
		process.env.PATH = before;
	}
}

const TICKET = { pibbi: { handoff: { state: "ticket", path: "docs/wip/<branch>/RESUME.md" } } };

test("with the state on the ticket the new session starts from the issue and no doc enters the repo", () =>
	withIssue("## State\n\n- **Branch:** `main`\n- **Next:** test it.\n", async () => {
		const cwd = ticketRepo(TICKET);
		const { result, kickoff } = await handOff(cwd, { path: tempDoc("# notes\n"), issue: 7, focus: "the tests" });
		assert.equal(result.terminate, true);
		assert.equal(result.details.handedOff, true);
		assert.match(kickoff, /forge issue view 7\b.*## State.* Focus: the tests$/);
		assert.equal(git(cwd, "status", "--porcelain"), "");
		assert.equal(git(cwd, "log", "--oneline").split("\n").length, 1);
	}));

test("with the state on the ticket /handoff-to by hand is refused as the tool is", () =>
	withIssue("What to do.", async () => {
		const cwd = ticketRepo(TICKET);
		const commands = new Map<string, any>();
		handoff({ registerTool: () => {}, registerCommand: (n: string, c: any) => commands.set(n, c), on: () => {} } as any);
		const said: string[] = [];
		for (const args of ["#7 the tests", tempDoc("# notes\n")])
			await commands.get("handoff-to").handler(args, {
				cwd,
				ui: { notify: (text: string) => said.push(text) },
				newSession: async () => assert.fail("no session may start"),
			});
		assert.match(said[0], /#7 has no .*## State/);
		assert.match(said[1], /issue is required/);
	}));

test("with the state on the ticket a handoff without an issue, or with one that fails the check, is refused", () =>
	withIssue("What to do.", async () => {
		const cwd = ticketRepo(TICKET);
		const without = await callTool(cwd, { path: tempDoc("# notes\n") });
		assert.match(without.content[0].text, /issue is required/);
		const stateless = await callTool(cwd, { issue: 7 });
		assert.match(stateless.content[0].text, /#7 has no .*## State/);
		for (const refused of [without, stateless]) {
			assert.notEqual(refused.terminate, true);
			assert.notEqual(refused.details?.handedOff, true);
		}
	}));
