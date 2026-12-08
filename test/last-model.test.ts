import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import lastModel from "../extensions/last-model.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<void>;

async function selectModel(source: string, mode = "tui"): Promise<void> {
	const handlers: Handler[] = [];
	lastModel({ on: (_name: string, handler: Handler) => handlers.push(handler) } as never);
	for (const handler of handlers) await handler({ source, model: { provider: "pibbi-smoke", id: "stub" } }, { mode });
}

/** A temp HOME with real-looking settings and a temp PI_CODING_AGENT_DIR; returns both settings paths. */
function agentDirs(t: TestContext): { homeSettings: string; agentSettings: string } {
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
	return { homeSettings, agentSettings: join(agentDir, "settings.json") };
}

test("a model switch writes PI_CODING_AGENT_DIR's settings, never the home one", async (t) => {
	const { homeSettings, agentSettings } = agentDirs(t);

	await selectModel("set");

	assert.equal(readFileSync(homeSettings, "utf8"), '{"defaultProvider":"real","defaultModel":"model"}\n');
	const written = JSON.parse(readFileSync(agentSettings, "utf8"));
	assert.equal(written.defaultProvider, "pibbi-smoke");
	assert.equal(written.defaultModel, "stub");
});

test("a model set by an RPC or print-mode run leaves the default alone", async (t) => {
	const { agentSettings } = agentDirs(t);

	await selectModel("set", "rpc");
	await selectModel("set", "print");
	await selectModel("set", "json");

	assert.equal(readFileSync(agentSettings, "utf8"), "{}\n");
});
