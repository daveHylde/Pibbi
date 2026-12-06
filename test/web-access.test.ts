/**
 * pi-web-access loaded through Pibbi's entry: its search stays, its page fetcher and source checker
 * never register (web_fetch is the one way to fetch a page), and its web_enable loader still works.
 */
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "web-access-"));
const { default: webAccess } = await import("../extensions/web-access.ts");

function load() {
	const tools: any[] = [];
	let active: string[] = ["read"];
	const known: Record<string, unknown> = {
		registerTool: (tool: any) => tools.push(tool),
		getAllTools: () => [{ name: "read" }, ...tools.map((t) => ({ name: t.name }))],
		getActiveTools: () => active,
		setActiveTools: (next: string[]) => (active = next),
		on: () => () => {},
	};
	// Every other ExtensionAPI method is a no-op: the test watches tools only.
	const pi = new Proxy(known, { get: (target, key: string) => target[key] ?? (() => {}) });
	webAccess(pi as any);
	return { tools, active: () => active };
}

test("pi-web-access registers search but not fetch_content or source_check", () => {
	const names = load().tools.map((t) => t.name);
	expect(names).toContain("web_search");
	expect(names).toContain("web_enable");
	expect(names).not.toContain("fetch_content");
	expect(names).not.toContain("source_check");
});

test("web_enable activates the search tools and names no dropped tool", async () => {
	const { tools, active } = load();
	const enable = tools.find((t) => t.name === "web_enable");
	expect(enable.promptSnippet).not.toMatch(/fetching|source checking/);
	const result = await enable.execute("id", {});
	expect(result.isError).toBeUndefined();
	expect(active()).toContain("web_search");
	expect(active()).not.toContain("fetch_content");
	expect(active()).not.toContain("source_check");
	expect(result.content[0].text).not.toMatch(/fetch_content|source_check/);
});
