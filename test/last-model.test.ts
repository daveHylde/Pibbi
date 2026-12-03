import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import lastModel from "../extensions/last-model.ts";

type Handler = (event: unknown) => Promise<void>;

function selectModel(source: string): void {
	const handlers: Handler[] = [];
	lastModel({ on: (_name: string, handler: Handler) => handlers.push(handler) } as never);
	for (const handler of handlers) void handler({ source, model: { provider: "pibbi-smoke", id: "stub" } });
}

test("a model switch writes PI_CODING_AGENT_DIR's settings, never the home one", (t) => {
	const home = mkdtempSync(join(tmpdir(), "last-model-home-"));
	const agentDir = mkdtempSync(join(tmpdir(), "last-model-agent-"));
	const homeSettings = join(home, ".pi", "agent", "settings.json");
	mkdirSync(join(home, ".pi", "agent"), { recursive: true });
	writeFileSync(homeSettings, '{"defaultProvider":"real","defaultModel":"model"}\n');
	writeFileSync(join(agentDir, "settings.json"), "{}\n");
	const saved = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
	t.after(() => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	process.env.HOME = home;
	process.env.PI_CODING_AGENT_DIR = agentDir;

	selectModel("set");

	assert.equal(readFileSync(homeSettings, "utf8"), '{"defaultProvider":"real","defaultModel":"model"}\n');
	const written = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
	assert.equal(written.defaultProvider, "pibbi-smoke");
	assert.equal(written.defaultModel, "stub");
});
