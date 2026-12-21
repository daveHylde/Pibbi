/** `/account`: profile listing, prefix matching, the atomic switch and the command flow, on a temp home. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import claudeAccount from "../extensions/claude-account.ts";
import { listProfiles, matchProfile, runAccount, switchProfile, type AccountContext } from "../extensions/claude-account-lib.ts";

function home(names: string[], active?: string): string {
	const dir = mkdtempSync(join(tmpdir(), "claude-account-"));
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
	claudeAccount({ registerCommand: (name: string, options: never) => (registered = { name, options }) } as never);
	assert.equal(registered?.name, "account");
	const t = fakeCtx();
	await registered?.options.handler("zzz", t.ctx);
	assert.equal(t.notes[0][1], "error");
});
