/** `/account`: profile listing, prefix matching, the atomic switch and the command flow, on a temp home. */
import assert from "node:assert/strict";
import { mkdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import claudeAccount from "../extensions/claude-account.ts";
import { autoSwap, listProfiles, matchProfile, pinProfile, runAccount, switchProfile, type AccountContext } from "../extensions/claude-account-lib.ts";
import { tmpDir } from "./sandbox.ts";

function home(names: string[], active?: string): string {
	const dir = tmpDir("claude-account-");
	for (const name of names) {
		mkdirSync(join(dir, `.claude-pi-${name}`));
		if (name !== "blank") writeFileSync(join(dir, `.claude-pi-${name}`, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@x.no` } }));
	}
	if (active) symlinkSync(join(dir, `.claude-pi-${active}`), join(dir, ".claude-pi"));
	return dir;
}

function fakeCtx(pick?: string) {
	const notes: Array<[string, string | undefined]> = [];
	const shown: string[][] = [];
	let reloads = 0;
	const ctx: AccountContext = {
		ui: {
			select: async (_title, options) => {
				shown.push(options);
				return pick === undefined ? undefined : options.find((o) => o.includes(pick));
			},
			notify: (message, kind) => notes.push([message, kind]),
		},
		reload: async () => {
			reloads++;
		},
	};
	return { ctx, notes, shown, reloads: () => reloads };
}

test("lists profiles with their email and the active one marked; a profile without a login has no email", () => {
	const h = home(["itf", "jobbi", "blank"], "jobbi");
	symlinkSync(join(h, "gone"), join(h, ".claude-pi-dangling"));
	assert.deepEqual(listProfiles(h), [
		{ name: "blank", email: null, active: false },
		{ name: "itf", email: "itf@x.no", active: false },
		{ name: "jobbi", email: "jobbi@x.no", active: true },
	]);
});

test("matches an exact name, else a unique prefix, else nothing", () => {
	const profiles = listProfiles(home(["jobbi", "naia@jobbi.no", "itf"]));
	assert.equal(matchProfile(profiles, "itf")?.name, "itf");
	assert.equal(matchProfile(profiles, "naia")?.name, "naia@jobbi.no");
	assert.equal(matchProfile(profiles, "x"), undefined);
	assert.equal(matchProfile(listProfiles(home(["ab", "ac"])), "a"), undefined);
});

test("switching repoints the link", () => {
	const h = home(["a", "b"], "a");
	switchProfile("b", h);
	assert.equal(readlinkSync(join(h, ".claude-pi")), join(h, ".claude-pi-b"));
});

test("/account <prefix> switches and reloads", async () => {
	const h = home(["jobbi", "naia@jobbi.no"], "jobbi");
	const t = fakeCtx();
	await runAccount("naia", t.ctx, h);
	assert.equal(readlinkSync(join(h, ".claude-pi")), join(h, ".claude-pi-naia@jobbi.no"));
	assert.match(t.notes[0][0], /Switched to naia@jobbi\.no@x\.no/);
	assert.equal(t.reloads(), 1);
});

test("an unknown name errors with the valid names and changes nothing", async () => {
	const h = home(["jobbi", "itf"], "jobbi");
	const t = fakeCtx();
	await runAccount("zzz", t.ctx, h);
	assert.deepEqual(t.notes, [["No profile matches 'zzz'. Valid names: itf, jobbi", "error"]]);
	assert.equal(readlinkSync(join(h, ".claude-pi")), join(h, ".claude-pi-jobbi"));
	assert.equal(t.reloads(), 0);
	await runAccount("zzz", t.ctx, home([]));
	assert.match(t.notes[1][0], /Valid names: none/);
});

test("no args shows a picker with the active one marked; picking switches, cancelling does not", async () => {
	const h = home(["itf", "jobbi"], "jobbi");
	const picked = fakeCtx("itf");
	await runAccount("", picked.ctx, h);
	assert.deepEqual(picked.shown[0], ["  itf  itf@x.no", "* jobbi  jobbi@x.no"]);
	assert.equal(readlinkSync(join(h, ".claude-pi")), join(h, ".claude-pi-itf"));
	assert.equal(picked.reloads(), 1);

	const cancelled = fakeCtx();
	await runAccount("", cancelled.ctx, h);
	assert.equal(cancelled.reloads(), 0);
	assert.deepEqual(cancelled.notes, []);
});

test("choosing the active profile only says so", async () => {
	const h = home(["jobbi"], "jobbi");
	const t = fakeCtx();
	await runAccount("jobbi", t.ctx, h);
	assert.deepEqual(t.notes, [["Already on jobbi@x.no", "info"]]);
	assert.equal(t.reloads(), 0);
});

test("registers /account", async () => {
	let registered: { name: string; options: { handler: (args: string, ctx: AccountContext) => unknown } } | undefined;
	claudeAccount({ on: () => {}, registerCommand: (name: string, options: never) => (registered = { name, options }) } as never);
	assert.equal(registered?.name, "account");
	const t = fakeCtx();
	await registered?.options.handler("zzz", t.ctx);
	assert.equal(t.notes[0][1], "error");
});

const NOW = Date.parse("2026-12-22T12:00:00Z");
const LATER = "2026-12-22T15:00:00Z";
const EARLIER = "2026-12-22T11:00:00Z";

/** An agent directory with the swap setting and each profile's shared usage cache. */
function agentDir(usage: Record<string, unknown>, accountSwap: unknown = { accounts: ["jobbi@x.no", "naia@x.no"] }): string {
	const dir = tmpDir("claude-account-agent-");
	mkdirSync(join(dir, "tmp"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ pibbi: { accountSwap } }));
	for (const [name, value] of Object.entries(usage)) writeFileSync(join(dir, "tmp", `usage-claude-bridge-claude-pi-${name}.json`), JSON.stringify({ usage: value }));
	return dir;
}
const five = (utilization: number, resets_at = LATER) => ({ five_hour: { utilization, resets_at } });
const active = (h: string) => listProfiles(h).find((p) => p.active)?.name;

test("auto swap leaves the account below 98% and swaps at 98%", () => {
	const h = home(["itf", "jobbi", "naia"], "jobbi");
	assert.equal(autoSwap(agentDir({ jobbi: five(97) }), h, NOW), undefined);
	assert.equal(active(h), "jobbi");
	assert.equal(autoSwap(agentDir({ jobbi: five(98) }), h, NOW)?.name, "naia");
	assert.equal(active(h), "naia");
});

test("auto swap counts the 7-day limit and honours atPercent", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	assert.equal(autoSwap(agentDir({ jobbi: { ...five(1), seven_day: { utilization: 99, resets_at: LATER } } }), h, NOW)?.name, "naia");
	assert.equal(autoSwap(agentDir({ naia: five(80) }, { accounts: ["jobbi@x.no", "naia@x.no"], atPercent: 80 }), h, NOW)?.name, "jobbi");
});

test("auto swap stays when the other account is full too, until that one's window has reset", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	assert.equal(autoSwap(agentDir({ jobbi: five(99), naia: five(98) }), h, NOW), undefined);
	assert.equal(autoSwap(agentDir({ jobbi: five(99), naia: five(100, EARLIER) }), h, NOW)?.name, "naia");
});

test("auto swap never leaves or picks an account that is not listed, and is off without the setting", () => {
	const h = home(["itf", "jobbi", "naia"], "itf");
	assert.equal(autoSwap(agentDir({ itf: five(100) }), h, NOW), undefined);
	switchProfile("jobbi", h);
	assert.equal(autoSwap(agentDir({ jobbi: five(100) }, { accounts: ["jobbi@x.no"] }), h, NOW), undefined);
	for (const setting of [null, { atPercent: 90 }, { accounts: "jobbi@x.no" }]) assert.equal(autoSwap(agentDir({ jobbi: five(100) }, setting), h, NOW), undefined);
	const list = agentDir({ jobbi: five(100) });
	writeFileSync(join(list, "settings.json"), "[]");
	assert.equal(autoSwap(list, h, NOW), undefined);
	assert.equal(autoSwap(tmpDir("claude-account-none-"), h, NOW), undefined);
	assert.equal(active(h), "jobbi");
});

test("an account whose usage was never fetched counts as having room", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const dir = agentDir({ jobbi: five(98) });
	writeFileSync(join(dir, "tmp", "usage-claude-bridge-claude-pi-naia.json"), JSON.stringify({ fetchedAt: 0, backoffUntil: 1 }));
	assert.equal(autoSwap(dir, h, NOW)?.name, "naia");
});

test("pinning resolves the link or an earlier pin to the active profile, and otherwise leaves the directory", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const pinned = (dir?: string) => {
		const env: NodeJS.ProcessEnv = dir ? { CLAUDE_CONFIG_DIR: dir } : {};
		pinProfile(h, env);
		return env.CLAUDE_CONFIG_DIR;
	};
	assert.equal(pinned(join(h, ".claude-pi")), join(h, ".claude-pi-jobbi"));
	assert.equal(pinned(join(h, ".claude-pi-naia")), join(h, ".claude-pi-jobbi"));
	assert.equal(pinned(join(h, ".claude-work")), join(h, ".claude-work"));
	assert.equal(pinned(), undefined);
	const bare = home(["jobbi"]);
	const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: join(bare, ".claude-pi") };
	pinProfile(bare, env);
	assert.equal(env.CLAUDE_CONFIG_DIR, join(bare, ".claude-pi"), "no link: unchanged");
});

/** The extension on a fake Pi: `tick` is the minute check. */
function loaded(h: string, dir: string, provider = "claude-bridge") {
	const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
	const emitted: string[] = [];
	const t = fakeCtx();
	const pi = {
		registerCommand: () => {},
		on: (name: string, handler: (event: unknown, ctx: unknown) => void) => (handlers[name] = handler),
		events: { emit: (name: string) => emitted.push(name) },
	};
	let tick = () => {};
	let stopped = 0;
	let idle = true;
	const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: join(h, ".claude-pi") };
	claudeAccount(pi as never, {
		home: h,
		agentDir: dir,
		env,
		every: (fn) => {
			tick = fn;
			return () => stopped++;
		},
	});
	handlers.session_start({}, { ...t.ctx, model: { provider }, isIdle: () => idle });
	return {
		...t,
		emitted,
		dir: () => env.CLAUDE_CONFIG_DIR,
		busy: (value: boolean) => (idle = !value),
		prompt: () => handlers.before_agent_start({}, {}),
		tick: () => tick(),
		stop: () => handlers.session_shutdown({}, {}),
		stopped: () => stopped,
	};
}
const full = () => agentDir({ jobbi: { five_hour: { utilization: 98, resets_at: new Date(Date.now() + 3_600_000).toISOString() } } });

test("the minute check swaps without a reload, says so and announces the switch once", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const s = loaded(h, full());
	s.tick();
	s.tick();
	assert.equal(active(h), "naia");
	assert.deepEqual(s.notes, [["Claude usage limit near: switched to naia@x.no", "info"]]);
	assert.deepEqual(s.emitted, ["pibbi:account-switched"]);
	assert.equal(s.reloads(), 0);
	s.stop();
	assert.equal(s.stopped(), 1);
});

test("a switch made by another session is announced too, but not to a session on another provider", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const same = loaded(h, agentDir({}));
	const other = loaded(h, full(), "other");
	other.tick();
	assert.equal(active(h), "jobbi");
	switchProfile("naia", h);
	same.tick();
	other.tick();
	assert.deepEqual(same.emitted, ["pibbi:account-switched"]);
	assert.deepEqual(same.notes, []);
	assert.deepEqual(other.emitted, []);
});

test("a running turn stays on its account; the switch reaches the session when the turn has ended", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const s = loaded(h, full());
	s.busy(true);
	s.tick();
	assert.equal(active(h), "naia");
	assert.equal(s.dir(), join(h, ".claude-pi-jobbi"));
	assert.deepEqual(s.emitted, []);
	s.busy(false);
	s.tick();
	assert.equal(s.dir(), join(h, ".claude-pi-naia"));
	assert.deepEqual(s.emitted, ["pibbi:account-switched"]);
});

test("a turn started before the next check already uses the new account", () => {
	const h = home(["jobbi", "naia"], "jobbi");
	const s = loaded(h, agentDir({}));
	switchProfile("naia", h);
	s.prompt();
	assert.equal(s.dir(), join(h, ".claude-pi-naia"));
});

test("a broken settings file warns once instead of crashing the session", () => {
	const dir = tmpDir("claude-account-bad-");
	writeFileSync(join(dir, "settings.json"), "{");
	const s = loaded(home(["jobbi"], "jobbi"), dir);
	s.tick();
	s.tick();
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0][0], /^Account auto-swap: /);
	assert.equal(s.notes[0][1], "warning");
});

test("the check runs every minute until the session ends", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const h = home(["jobbi", "naia"], "jobbi");
	const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
	const pi = { registerCommand: () => {}, on: (name: string, handler: never) => (handlers[name] = handler), events: { emit: () => {} } };
	claudeAccount(pi as never, { home: h, agentDir: full(), env: {} });
	handlers.session_start({}, { ...fakeCtx().ctx, model: { provider: "claude-bridge" }, isIdle: () => true });
	t.mock.timers.tick(59_999);
	assert.equal(active(h), "jobbi");
	t.mock.timers.tick(1);
	assert.equal(active(h), "naia");
	handlers.session_shutdown({}, {});
	switchProfile("jobbi", h);
	t.mock.timers.tick(120_000);
	assert.equal(active(h), "jobbi");
});
