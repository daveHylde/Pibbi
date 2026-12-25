// Run by command-cap.test.ts in a process of its own: the bash tool of a session that loads tool-rows, as JSON.
import { fileURLToPath } from "node:url";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";

// The tests may run below a heavy job's slice, where commands make no scope.
globalThis[Symbol.for("pibbi.command-cap")] = { tasks: 100, memory: 1024 ** 3, swap: 0, slice: "agents.slice", self: "/user.slice/pibbi-test.scope" };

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
const result = await bash.execute("call", { command: 'cat /proc/self/cgroup; echo "call=$PIBBI_TOOL_CALL"', reasoning: "test" });
process.stdout.write(result.content[0].text);
process.exit(0);
