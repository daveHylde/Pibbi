/**
 * The hint widget renders one tick after a key. `/reload` makes the session's ctx
 * stale within that tick, so a shut-down session must neither render nor listen.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import slashArgHint from "../extensions/slash-arg-hint.ts";

/** Loads the extension against a stub pi; each `start` is a session with its own ctx. */
function harness() {
	const handlers = new Map<string, (event: any, ctx: any) => unknown>();
	slashArgHint({
		on: (name: string, fn: any) => handlers.set(name, fn),
		getCommands: () => [],
		getSettings: () => ({}),
	} as any);
	const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
	const start = () => {
		const session = { stale: false, touchedStale: 0, listeners: new Set<() => void>(), press: () => {} };
		const use = () => {
			if (!session.stale) return;
			session.touchedStale++;
			throw new Error("This extension ctx is stale after session replacement or reload");
		};
		const ui = {
			getEditorText: () => (use(), "/model "),
			setWidget: () => use(),
			onTerminalInput: (listener: () => void) => {
				session.listeners.add(listener);
				return () => session.listeners.delete(listener);
			},
		};
		session.press = () => session.listeners.forEach((listener) => listener());
		handlers.get("session_start")!(
			{},
			{
				get cwd() {
					return use(), "/nonexistent";
				},
				get hasUI() {
					return use(), true;
				},
				get ui() {
					return use(), ui;
				},
			},
		);
		return session;
	};
	const shutdown = () => handlers.get("session_shutdown")?.({ reason: "reload" }, {});
	return { start, shutdown, tick };
}

test("a key pressed right before a reload renders nothing on the stale ctx", async () => {
	const { start, shutdown, tick } = harness();
	const session = start();
	session.press(); // Enter on `/reload`
	shutdown();
	session.stale = true;
	await tick();
	assert.equal(session.touchedStale, 0);
	assert.equal(session.listeners.size, 0);
});

test("a repeated session_start cancels the previous session's pending render", async () => {
	const { start, tick } = harness();
	const first = start();
	first.press();
	start();
	first.stale = true;
	await tick();
	assert.equal(first.touchedStale, 0);
	assert.equal(first.listeners.size, 0);
});
