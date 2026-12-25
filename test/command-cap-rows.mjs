// Run by command-cap.test.ts in a process of its own: the bash tool of a session that loads tool-rows. With a command as
// argument it is left in the background, and what the session is told and whether the call's processes run is printed as
// JSON.
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";

// The tests may run below a heavy job's slice, where commands make no scope.
globalThis[Symbol.for("pibbi.command-cap")] = { tasks: process.argv[2] ? 20 : 100, memory: 1024 ** 3, swap: 0, slice: "agents.slice", self: "/user.slice/pibbi-test.scope" };

const dir = process.cwd();
const settingsManager = SettingsManager.inMemory({});
const resourceLoader = new DefaultResourceLoader({
	cwd: dir,
	agentDir: dir,
	settingsManager,
	noExtensions: true,
	additionalExtensionPaths: [fileURLToPath(new URL("../extensions/tool-rows.ts", import.meta.url))],
	noSkills: true,
	noContextFiles: true,
	noPromptTemplates: true,
	noThemes: true,
});
await resourceLoader.reload();
const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(dir) });
await session.bindExtensions({ uiContext: {}, mode: "print" });
const bash = session.agent.state.tools.find((tool) => tool.name === "bash");
if (process.argv[2]) {
	const { markedCalls } = await import("../extensions/tool-rows-lib.ts");
	const faux = fauxProvider();
	session.modelRuntime.registerNativeProvider(faux.provider);
	await session.setModel(faux.getModel());
	faux.setResponses([fauxAssistantMessage("noted")]);
	const messages = () => session.messages.filter((message) => message.customType === "command-cap").map((message) => message.content);
	await bash.execute("call-bg", { command: `{ sleep 1; ${process.argv[2]}; } >/dev/null 2>&1 &`, reasoning: "test" });
	const running = (await markedCalls()).has("call-bg");
	for (let tries = 0; tries < 100 && !messages().length; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
	await session.waitForIdle();
	for (let tries = 0; tries < 100 && (await markedCalls()).has("call-bg"); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
	process.stdout.write(JSON.stringify({ running, after: (await markedCalls()).has("call-bg"), messages: messages() }));
	process.exit(0);
}
const result = await bash.execute("call", { command: 'cat /proc/self/cgroup; echo "call=$PIBBI_TOOL_CALL"', reasoning: "test" });
process.stdout.write(result.content[0].text);
process.exit(0);
