/**
 * test/stub-provider.ts — smoke-test only, never shipped (not in the manifest's
 * `files`). Registers a local OpenAI-compatible provider so the load smoke can
 * run a real Pi run — hooks, prompt build, section injection — against the
 * canned SSE reply served by smoke.ts. No model, no network, no credentials.
 *
 *   PIBBI_SMOKE_PORT=<port>   port of the local stub server
 */

interface StubApi {
	registerProvider(name: string, config: unknown): void;
}

export default function stubProvider(pi: StubApi): void {
	const port = process.env.PIBBI_SMOKE_PORT;
	if (!port) throw new Error("PIBBI_SMOKE_PORT is not set");

	pi.registerProvider("pibbi-smoke", {
		name: "Pibbi Smoke Stub",
		baseUrl: `http://127.0.0.1:${port}/v1`,
		apiKey: "stub",
		api: "openai-completions",
		models: [
			{
				id: "stub",
				name: "Stub",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 1024,
			},
			{
				// Reasoning-capable, so a profile's thinking level survives Pi's clamp
				// and the smoke can read it back from the session state.
				id: "stub-2",
				name: "Stub 2",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 1024,
			},
		],
	});
}
