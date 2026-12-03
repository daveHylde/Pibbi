/**
 * jev: the key gate, the host-config endpoint, and one answered request.
 *
 * No key means no tool and a "disabled" doctor note, never an error. With a key the tool registers
 * against the endpoint `pibbi-host.json` names (or the documented default) and translates the SDK's
 * call into the Requesty chat-completions shape and back. Network is a stubbed `fetch`; the usage
 * ledger lands in a temporary agent dir.
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { parseHostConfig } from "../extensions/host-config.ts";
import jevExtension, { DEFAULT_ENDPOINT, DEFAULT_MODEL, jevDoctorNotes, jevSetup, KEY_ENV } from "../extensions/jev.ts";

type Tool = { name: string; execute(id: string, params: unknown, signal?: AbortSignal): Promise<{ details: { answers: Record<string, unknown>; model: string } }> };

function fakePi() {
	const tools: Tool[] = [];
	return { tools, pi: { registerTool: (tool: Tool) => tools.push(tool), registerEntryRenderer: () => {} } };
}

const saved = { env: { ...process.env }, fetch: globalThis.fetch };
afterEach(() => {
	process.env = { ...saved.env };
	globalThis.fetch = saved.fetch;
});

async function host(config: unknown): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "pibbi-jev-"));
	const file = join(dir, "pibbi-host.json");
	await writeFile(file, JSON.stringify(config));
	process.env.PI_PIBBI_HOST = file;
	process.env.PI_CODING_AGENT_DIR = dir;
	return dir;
}

test("jevSetup: no key disables, the default endpoint applies, host config overrides it", () => {
	const empty = parseHostConfig({});
	assert.deepEqual(jevSetup(empty, {}), { enabled: false, endpoint: DEFAULT_ENDPOINT, model: DEFAULT_MODEL });
	assert.deepEqual(jevSetup(empty, { [KEY_ENV]: "  " }).enabled, false, "a blank key is no key");
	const configured = parseHostConfig({ jev: { endpoint: "https://router.example.test/", model: "typesafe/jev-9" } });
	assert.deepEqual(jevSetup(configured, { [KEY_ENV]: "k" }), { enabled: true, endpoint: "https://router.example.test", model: "typesafe/jev-9" });
});

test("parseHostConfig: jev keeps string endpoint/model only and is absent when unset", () => {
	assert.equal("jev" in parseHostConfig({}), false);
	assert.deepEqual(parseHostConfig({ jev: { endpoint: "https://x", model: 3 } }).jev, { endpoint: "https://x" });
});

test("no key: the tool does not register and doctor reports jev disabled", async () => {
	await host({});
	delete process.env[KEY_ENV];
	const { pi, tools } = fakePi();
	jevExtension(pi as never);
	assert.equal(tools.length, 0);
	const notes = jevDoctorNotes();
	assert.equal(notes.length, 1);
	assert.match(notes[0], /^jev: disabled/);
	assert.match(notes[0], new RegExp(KEY_ENV));
});

test("key present: the tool registers, calls the host endpoint and answers", async () => {
	await host({ jev: { endpoint: "https://router.example.test" } });
	process.env[KEY_ENV] = "test-key";
	assert.deepEqual(jevDoctorNotes(), [], "an enabled jev is not a finding");
	const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		const bodyText = typeof init?.body === "string" ? init.body : input instanceof Request ? await input.text() : "{}";
		calls.push({ url, body: JSON.parse(bodyText), auth: headers.get("authorization") });
		return new Response(
			JSON.stringify({
				model: DEFAULT_MODEL,
				choices: [{ message: { content: JSON.stringify({ urgent: { type: "noul", noul: 0.9 } }) } }],
				usage: { prompt_tokens: 12, completion_tokens: 3 },
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	}) as typeof fetch;
	const { pi, tools } = fakePi();
	jevExtension(pi as never);
	assert.deepEqual(tools.map((t) => t.name), ["jev"]);
	const result = await tools[0].execute("1", {
		state: { message: "help today" },
		questions: { urgent: { type: "noul", instructions: "Does the sender want help today?" } },
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://router.example.test/v1/chat/completions");
	assert.equal(calls[0].auth, "Bearer test-key");
	assert.equal(calls[0].body.model, DEFAULT_MODEL);
	assert.equal((calls[0].body.response_format as { type: string }).type, "questions");
	assert.deepEqual(result.details.answers.urgent, { type: "noul", noul: 0.9 });
});
