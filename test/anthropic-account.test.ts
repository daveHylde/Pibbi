/**
 * Anthropic account indicator: where the account record is looked up
 * (`accountFiles`), what is read from it (`accountEmail`), and when the status
 * shows at all (the extension, driven through a stub `ctx.ui.setStatus`).
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import anthropicAccountExtension, { accountEmail, accountFiles, claudeConfigDir } from "../extensions/anthropic-account.ts";

function tempHome(): string {
	return mkdtempSync(join(tmpdir(), "pibbi-anthropic-account-"));
}

function writeAccount(dir: string, email: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
}

test("config dir honors CLAUDE_CONFIG_DIR", () => {
	assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/x/profile" }, "/home/u"), "/x/profile");
});

test("config dir falls back to ~/.claude when CLAUDE_CONFIG_DIR is unset or empty", () => {
	assert.equal(claudeConfigDir({}, "/home/u"), "/home/u/.claude");
	assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: "" }, "/home/u"), "/home/u/.claude");
});

test("account file is the config dir's .claude.json; default dir also tries ~/.claude.json", () => {
	assert.deepEqual(accountFiles({ CLAUDE_CONFIG_DIR: "/x/profile" }, "/home/u"), ["/x/profile/.claude.json"]);
	assert.deepEqual(accountFiles({}, "/home/u"), ["/home/u/.claude/.claude.json", "/home/u/.claude.json"]);
});

test("reads the email from the account record", () => {
	const home = tempHome();
	try {
		writeAccount(join(home, "profile"), "me@example.com");
		assert.equal(accountEmail({ CLAUDE_CONFIG_DIR: join(home, "profile") }, home), "me@example.com");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("default dir falls back to ~/.claude.json", () => {
	const home = tempHome();
	try {
		writeAccount(home, "home@example.com");
		assert.equal(accountEmail({}, home), "home@example.com");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("missing or unreadable account file yields no email, no throw", () => {
	const home = tempHome();
	try {
		assert.equal(accountEmail({ CLAUDE_CONFIG_DIR: join(home, "nope") }, home), null);
		mkdirSync(join(home, "bad"));
		writeFileSync(join(home, "bad", ".claude.json"), "{not json");
		assert.equal(accountEmail({ CLAUDE_CONFIG_DIR: join(home, "bad") }, home), null);
		writeFileSync(join(home, "bad", ".claude.json"), JSON.stringify({ oauthAccount: {} }));
		assert.equal(accountEmail({ CLAUDE_CONFIG_DIR: join(home, "bad") }, home), null);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

function drive(provider: string | undefined, configDir: string): Array<string | undefined> {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
	const statuses: Array<string | undefined> = [];
	const pi = { on: (event: string, handler: (event: unknown, ctx: unknown) => void) => handlers.set(event, handler) };
	const ctx = {
		model: provider ? { provider } : undefined,
		ui: { setStatus: (key: string, text: string | undefined) => key === "anthropic-account" && statuses.push(text) },
	};
	const saved = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = configDir;
	try {
		anthropicAccountExtension(pi as never);
		handlers.get("session_start")?.({}, ctx);
	} finally {
		if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
		else process.env.CLAUDE_CONFIG_DIR = saved;
	}
	return statuses;
}

test("shows the email for claude-bridge, hidden for every other provider", () => {
	const home = tempHome();
	try {
		writeAccount(join(home, "profile"), "me@example.com");
		const [shown] = drive("claude-bridge", join(home, "profile"));
		assert.ok(shown?.endsWith("me@example.com"), `got ${shown}`);
		assert.deepEqual(drive("anthropic", join(home, "profile")), [undefined]);
		assert.deepEqual(drive("openai", join(home, "profile")), [undefined]);
		assert.deepEqual(drive(undefined, join(home, "profile")), [undefined]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("claude-bridge with a missing account file stays hidden", () => {
	const home = tempHome();
	try {
		assert.deepEqual(drive("claude-bridge", join(home, "missing")), [undefined]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
