/**
 * Doctor probe + consent gate, driven at the seam the spec names: a stubbed
 * PATH. Every test gives the probe its own temporary bin directory; nothing
 * here installs a package or runs a package manager — the install path is
 * exercised through the injected `exec`, which only touches the stub dir.
 */

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

import pibbiExtension from "../extensions/pibbi.ts";
import {
	DEPENDENCIES,
	TWINS,
	extensionLoadErrors,
	failedPiUnits,
	findPackageTwins,
	findSkillIssues,
	findTwins,
	planInstalls,
	probeDependencies,
	resolveExecutable,
	runDoctor,
	startupCheck,
	type DepStatus,
	type StartupCheckIO,
	type DoctorIO,
	type InstallStep,
} from "../extensions/doctor.ts";

const stubDirs: string[] = [];

/** A throwaway bin dir holding the named programs, executable unless told otherwise. */
async function stubPath(names: string[], options: { executable?: boolean } = {}): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-doctor-"));
	stubDirs.push(dir);
	for (const name of names) {
		const file = path.join(dir, name);
		await fs.writeFile(file, "#!/bin/sh\nexit 0\n");
		await fs.chmod(file, options.executable === false ? 0o644 : 0o755);
	}
	return dir;
}

after(async () => {
	await Promise.all(stubDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function statusOf(statuses: DepStatus[], id: string): DepStatus {
	const status = statuses.find((candidate) => candidate.id === id);
	assert.ok(status, `no status for ${id}`);
	return status;
}

test("the probe covers the six deps the ticket names", () => {
	assert.deepEqual(
		DEPENDENCIES.map((dep) => dep.id),
		["dlv", "gopls", "debugpy", "lldb-dap", "bash-language-server", "agent-browser"],
	);
});

test("a stubbed PATH decides found/missing and reports each path", async () => {
	const dir = await stubPath(["dlv", "gopls", "python3", "bash-language-server", "agent-browser"]);
	const statuses = probeDependencies({ PATH: dir }, { hasModule: () => true });

	assert.equal(statusOf(statuses, "dlv").found, true);
	assert.equal(statusOf(statuses, "dlv").path, path.join(dir, "dlv"));
	assert.equal(statusOf(statuses, "gopls").found, true);
	assert.equal(statusOf(statuses, "gopls").path, path.join(dir, "gopls"));
	assert.equal(statusOf(statuses, "bash-language-server").found, true);
	assert.equal(statusOf(statuses, "bash-language-server").path, path.join(dir, "bash-language-server"));

	const lldb = statusOf(statuses, "lldb-dap");
	assert.equal(lldb.found, false);
	assert.equal(lldb.path, null);
	assert.equal(statuses.filter((status) => !status.found).length, 1);
});

test("an empty PATH finds nothing and asks no interpreter", async () => {
	const statuses = probeDependencies(
		{ PATH: "" },
		{
			hasModule: () => {
				throw new Error("an absent interpreter must not be asked for a module");
			},
		},
	);
	assert.equal(statuses.length, 6);
	assert.ok(statuses.every((status) => !status.found && status.path === null));
});

test("a file on PATH without the executable bit does not count", { skip: process.platform === "win32" }, async () => {
	const dir = await stubPath(["dlv"], { executable: false });
	assert.equal(resolveExecutable("dlv", { PATH: dir }), null);
	assert.equal(statusOf(probeDependencies({ PATH: dir }, { hasModule: () => true }), "dlv").found, false);
});

test("debugpy needs the interpreter and the module", async () => {
	const dir = await stubPath(["python3"]);
	const missing = statusOf(probeDependencies({ PATH: dir }, { hasModule: () => false }), "debugpy");
	assert.equal(missing.found, false);
	assert.equal(missing.moduleMissing, true);
	assert.equal(missing.path, path.join(dir, "python3"), "the interpreter path is still reported");

	const found = statusOf(probeDependencies({ PATH: dir }, { hasModule: () => true }), "debugpy");
	assert.equal(found.found, true);
	assert.equal(found.moduleMissing, false);
});

test("the install plan picks the package manager that is on PATH", async () => {
	// Only the toolchains are installed, so all six deps are missing.
	const dir = await stubPath(["python3", "go", "npm"]);
	const statuses = probeDependencies({ PATH: dir }, { hasModule: () => false });
	const plan = planInstalls(statuses.filter((status) => !status.found), { PATH: dir });

	assert.deepEqual(
		plan.steps.map((step) => [step.id, step.manager, step.argv]),
		[
			["dlv", "go", ["go", "install", "github.com/go-delve/delve/cmd/dlv@latest"]],
			["gopls", "go", ["go", "install", "golang.org/x/tools/gopls@latest"]],
			["debugpy", "pip", ["python3", "-m", "pip", "install", "--user", "debugpy"]],
			["bash-language-server", "npm", ["npm", "install", "-g", "bash-language-server"]],
			["agent-browser", "npm", ["npm", "install", "-g", "agent-browser"]],
		],
	);
	assert.deepEqual(
		plan.manual.map((status) => status.id),
		["lldb-dap"],
		"no system package manager is on this PATH",
	);
});

test("sudo is prepended only for a root-requiring manager, and only when present", async () => {
	const missing = statusOf(probeDependencies({ PATH: "" }, { hasModule: () => true }), "lldb-dap");
	assert.deepEqual(planInstalls([missing], { PATH: "" }).steps, [], "no manager, nothing to run");

	const apt = await stubPath(["apt-get"]);
	assert.deepEqual(planInstalls([missing], { PATH: apt }).steps[0].argv, ["apt-get", "install", "-y", "lldb"]);

	const sudo = await stubPath(["apt-get", "sudo"]);
	assert.deepEqual(planInstalls([missing], { PATH: sudo }).steps[0].argv, [
		"sudo",
		"apt-get",
		"install",
		"-y",
		"lldb",
	]);

	const brew = await stubPath(["brew"]);
	assert.deepEqual(planInstalls([missing], { PATH: brew }).steps[0].argv, ["brew", "install", "llvm"]);
});

/** A fake installer: creates the program the real package manager would install. */
function fakeInstaller(dir: string, state: { debugpy: boolean }) {
	const calls: string[][] = [];
	const install = async (command: string, argv: string[]): Promise<{ code: number; stderr: string }> => {
		calls.push([command, ...argv]);
		const line = [command, ...argv].join(" ");
		if (line.startsWith("python3 -m pip")) {
			state.debugpy = true;
			return { code: 0, stderr: "" };
		}
		const program = line.includes("/cmd/dlv")
			? "dlv"
			: line.includes("gopls")
				? "gopls"
				: line.includes("bash-language-server")
					? "bash-language-server"
					: line.includes("agent-browser")
						? "agent-browser"
						: "lldb-dap";
		const file = path.join(dir, program);
		await fs.writeFile(file, "#!/bin/sh\nexit 0\n");
		await fs.chmod(file, 0o755);
		return { code: 0, stderr: "" };
	};
	return { calls, install };
}

test("with every dep found the doctor asks nothing and installs nothing", async () => {
	const dir = await stubPath(["dlv", "gopls", "python3", "lldb-dap", "bash-language-server", "agent-browser"]);
	let confirmations = 0;
	let installations = 0;
	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: true,
		probe: { hasModule: () => true },
		confirm: async () => {
			confirmations += 1;
			return true;
		},
		exec: async () => {
			installations += 1;
			return { code: 0 };
		},
	});

	assert.equal(confirmations, 0);
	assert.equal(installations, 0);
	assert.match(outcome.report, /6 of 6 machine dependencies found/);
	assert.match(outcome.report, /dlv\s+found\s+\S*dlv/);
});

test("no UI means no install, only the commands", async () => {
	const dir = await stubPath(["go", "npm", "python3"]);
	let installations = 0;
	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: false,
		probe: { hasModule: () => false },
		confirm: async () => true,
		exec: async () => {
			installations += 1;
			return { code: 0 };
		},
	});

	assert.equal(installations, 0, "nothing is ever installed without consent");
	assert.match(outcome.report, /nothing was installed/i);
	assert.match(outcome.report, /go install github\.com\/go-delve\/delve\/cmd\/dlv@latest/);
	assert.match(outcome.report, /0 of 6 machine dependencies found/);
});

test("a declined confirmation installs nothing", async () => {
	const dir = await stubPath(["go", "npm", "python3"]);
	let installations = 0;
	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: true,
		probe: { hasModule: () => false },
		confirm: async () => false,
		exec: async () => {
			installations += 1;
			return { code: 0 };
		},
	});

	assert.equal(installations, 0);
	assert.match(outcome.report, /Nothing installed/i);
	assert.match(outcome.report, /npm install -g bash-language-server/);
});

test("consent installs through the detected managers, then the probe reports them found", async () => {
	const dir = await stubPath(["go", "npm", "python3", "apt-get", "sudo"]);
	const state = { debugpy: false };
	const installer = fakeInstaller(dir, state);
	const steps: InstallStep[] = [];
	let confirmation = "";

	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: true,
		probe: { hasModule: () => state.debugpy },
		confirm: async (_title, message) => {
			confirmation = message;
			return true;
		},
		exec: installer.install,
		onInstall: (step) => steps.push(step),
	});

	assert.deepEqual(installer.calls, [
		["go", "install", "github.com/go-delve/delve/cmd/dlv@latest"],
		["go", "install", "golang.org/x/tools/gopls@latest"],
		["python3", "-m", "pip", "install", "--user", "debugpy"],
		["sudo", "apt-get", "install", "-y", "lldb"],
		["npm", "install", "-g", "bash-language-server"],
		["npm", "install", "-g", "agent-browser"],
	]);
	assert.deepEqual(
		steps.map((step) => step.id),
		["dlv", "gopls", "debugpy", "lldb-dap", "bash-language-server", "agent-browser"],
	);
	assert.match(confirmation, /go install github\.com\/go-delve\/delve\/cmd\/dlv@latest/);
	assert.match(confirmation, /sudo apt-get install -y lldb/);
	assert.match(outcome.report, /6 of 6 machine dependencies found/);
	assert.match(outcome.report, /Installed: dlv \(go\), gopls \(go\), debugpy \(pip\), lldb-dap \(apt-get\), bash-language-server \(npm\), agent-browser \(npm\)/);
	assert.equal(outcome.installed.length, 6);
});

test("a failed install is reported with the command to run by hand", async () => {
	const dir = await stubPath(["go", "npm", "python3"]);
	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: true,
		probe: { hasModule: () => false },
		confirm: async () => true,
		exec: async (command) =>
			command === "npm"
				? { code: 0, stderr: "" }
				: { code: 1, stderr: "go: permission denied\n" },
	});

	assert.match(outcome.report, /dlv install failed \(go, exit 1\)/);
	assert.match(outcome.report, /run: go install github\.com\/go-delve\/delve\/cmd\/dlv@latest/);
	assert.match(outcome.report, /Still missing after installing: dlv, gopls, debugpy, lldb-dap/);
});

test("the command registers /pibbi with doctor, role and profile subcommands and never installs without a UI", async () => {
	let registered:
		| {
				name: string;
				options: {
					description: string;
					getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
					handler: (args: string, ctx: any) => Promise<void>;
				};
		  }
		| undefined;
	let sent = "";
	let installations = 0;
	const notifications: string[] = [];

	pibbiExtension({
		registerCommand: (name, options) => {
			registered = { name, options };
		},
		exec: async () => {
			installations += 1;
			return { code: 0 };
		},
		sendMessage: (message) => {
			sent = message.content;
		},
		getSettings: () => ({}),
		setModel: async () => true,
		setThinkingLevel: () => undefined,
	});

	assert.equal(registered?.name, "pibbi");
	assert.deepEqual(registered?.options.getArgumentCompletions?.("do"), [{ value: "doctor", label: "doctor" }]);
	assert.equal(registered?.options.getArgumentCompletions?.("ro"), null, "roles moved to /role");
	assert.deepEqual(registered?.options.getArgumentCompletions?.("pr"), [
		{ value: "profile", label: "profile" },
		{ value: "prune", label: "prune" },
	]);

	const ctx = {
		hasUI: false,
		ui: {
			confirm: async () => true,
			notify: (message: string) => {
				notifications.push(message);
			},
		},
	};
	const key = process.env.REQUESTY_API_KEY;
	delete process.env.REQUESTY_API_KEY;
	// An empty agent dir, so the doctor never loads this machine's own extensions.
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-agent-"));
	stubDirs.push(process.env.PI_CODING_AGENT_DIR);
	try {
		await registered?.options.handler("doctor", ctx);
	} finally {
		if (key !== undefined) process.env.REQUESTY_API_KEY = key;
		if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = agentDir;
	}
	assert.equal(installations, 0, "a UI-less mode never installs");
	assert.match(sent, /^Pibbi doctor — \d of 6 machine dependencies found/);
	assert.match(sent, /^jev: disabled — REQUESTY_API_KEY is not set/m, "no key is reported as disabled, not missing");

	await registered?.options.handler("", ctx);
	assert.match(notifications[0] ?? "", /Usage: \/pibbi doctor/);
});

test("a twin is found by install name, whoever wrote it", () => {
	const listing = (dir: string) => {
		assert.equal(dir, "/agent/extensions");
		return ["tool-rows", "tool-rows.ts", "slim.mjs", "warning-box.ts", "index.ts"];
	};
	// Both are extensions Pi would load: a directory with an index.ts, and a file.
	const twins = findTwins("/agent/extensions", { list: listing, isExtension: () => true });
	assert.deepEqual(twins.map((twin) => path.basename(twin.path)), ["tool-rows", "tool-rows.ts", "slim.mjs"]);
	assert.match(twins[0].owns, /the built-in tools/);
	assert.match(twins[0].note, /fails the second extension/);
	// A leftover slim.ts from before Pibbi absorbed it registers enable_tools and /slim-sync a second time.
	assert.match(twins[2].owns, /enable_tools/);
	assert.match(twins[2].owns, /\/slim-sync/);
	// A directory the user does not have yet is simply no twins, not a crash.
	assert.deepEqual(
		findTwins("/agent/extensions", {
			list: () => {
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			},
		}),
		[],
	);
	assert.deepEqual(findTwins("/agent/extensions", { list: () => ["pi-lsp", "model-names.ts"] }), []);
	assert.ok(Object.hasOwn(TWINS, "tool-rows"));
	const jev = findTwins("/agent/extensions", { list: () => ["jev.ts"], isExtension: () => true });
	assert.deepEqual(jev.map((twin) => twin.owns), ["the jev tool"], "a local jev.ts collides with the shipped one");
});

test("only an entry Pi would load counts as a twin", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-twins-"));
	stubDirs.push(dir);
	// The real case this guards: the old extension deleted, its helper left behind
	// in a directory of the same name — nothing registers, so nothing collides.
	await fs.mkdir(path.join(dir, "tool-rows"), { recursive: true });
	await fs.writeFile(path.join(dir, "tool-rows", "lib.ts"), "export const x = 1;\n");
	assert.deepEqual(findTwins(dir), []);
	// With the entry point back, it is the twin that fails Pi's second registration.
	await fs.writeFile(path.join(dir, "tool-rows", "index.ts"), "export default () => {};\n");
	assert.deepEqual(findTwins(dir).map((twin) => twin.path), [path.join(dir, "tool-rows")]);
	await fs.writeFile(path.join(dir, "tool-rows.ts"), "export default () => {};\n");
	assert.deepEqual(
		findTwins(dir).map((twin) => path.basename(twin.path)),
		["tool-rows", "tool-rows.ts"],
	);
});

test("the doctor report names the twin and what it collides over", async () => {
	const dir = await stubPath(["dlv", "gopls", "python3", "lldb-dap", "bash-language-server", "agent-browser"]);
	const outcome = await runDoctor({
		env: { PATH: dir },
		hasUI: false,
		probe: { hasModule: () => true },
		confirm: async () => false,
		exec: async () => ({ code: 0 }),
		twins: [{ path: "/agent/extensions/tool-rows", owns: TWINS["tool-rows"].owns, note: "Pi keeps one registration per tool and fails the second extension — delete the stray copy; Pibbi ships it." }],
	});
	assert.match(outcome.report, /Twin: \/agent\/extensions\/tool-rows also registers the built-in tools/);
	assert.match(outcome.report, /delete the stray copy; Pibbi ships it\./);
	// With no twin installed (the normal case) the report says nothing about one.
	const clean = await runDoctor({
		env: { PATH: dir },
		hasUI: false,
		probe: { hasModule: () => true },
		confirm: async () => false,
		exec: async () => ({ code: 0 }),
	});
	assert.ok(!clean.report.includes("Twin:"));
});

test("a pi-starship beside Pibbi is the footer twin", () => {
	const twins = findTwins("/agent/extensions", { list: () => ["pi-starship"], isExtension: () => true });
	assert.equal(twins.length, 1);
	assert.match(twins[0].owns, /footer and the \/starship command/);
	// The wording is the footer's hazard, not the tool registration one.
	assert.match(twins[0].note, /\/starship:1/);
	assert.doesNotMatch(twins[0].note, /per tool/);
});

test("the npm package that also sets the footer is a twin too", () => {
	const twins = findPackageTwins({
		packages: ["npm:left-pad", "npm:@narumitw/pi-starship", "git:github.com/daveHylde/Pibbi", 7],
	});
	assert.deepEqual(
		twins.map((twin) => twin.path),
		["npm:@narumitw/pi-starship"],
	);
	assert.match(twins[0].owns, /footer and the \/starship command/);
	// The remedy names the command that removes it, because the copy is a package.
	assert.match(twins[0].note, /pi remove npm:@narumitw\/pi-starship/);

	// Pinned versions and the settings' object form are the same install.
	assert.equal(findPackageTwins({ packages: ["npm:@narumitw/pi-starship@0.68.1"] }).length, 1);
	assert.equal(findPackageTwins({ packages: [{ source: "npm:@narumitw/pi-starship" }] }).length, 1);

	// No packages key, a source that is not npm, and an entry that switches its
	// own extensions off all register nothing, so none is reported.
	assert.deepEqual(findPackageTwins(undefined), []);
	assert.deepEqual(findPackageTwins({}), []);
	assert.deepEqual(findPackageTwins({ packages: "npm:@narumitw/pi-starship" }), []);
	assert.deepEqual(findPackageTwins({ packages: [{ source: "npm:@narumitw/pi-starship", extensions: [] }] }), []);
});

test("the key-rotation fork Pibbi vendors is a twin, from npm or a local path", () => {
	const twins = findPackageTwins({
		packages: [
			"npm:@lnilluv/pi-opencode-go-rotation",
			"~/.pi/agent/vendor/pi-opencode-go-rotation",
			"/home/me/.pi/agent/vendor/pi-opencode-go-rotation/",
			"../repos/Pibbi",
		],
	});
	assert.deepEqual(
		twins.map((twin) => twin.path),
		[
			"npm:@lnilluv/pi-opencode-go-rotation",
			"~/.pi/agent/vendor/pi-opencode-go-rotation",
			"/home/me/.pi/agent/vendor/pi-opencode-go-rotation/",
		],
	);
	assert.match(twins[0].owns, /\/opencode/);
	assert.match(twins[1].note, /pi remove ~\/\.pi\/agent\/vendor\/pi-opencode-go-rotation/);
});

test("the npm ask-user package is a twin of Pibbi's card", () => {
	// Pi keeps the first extension's tool, so the npm copy silently owns the card.
	const twins = findPackageTwins({ packages: ["npm:@juicesharp/rpiv-ask-user-question", "npm:left-pad"] });
	assert.deepEqual(
		twins.map((twin) => twin.path),
		["npm:@juicesharp/rpiv-ask-user-question"],
	);
	assert.match(twins[0].owns, /ask_user_question/);
	assert.match(twins[0].note, /pi remove npm:@juicesharp\/rpiv-ask-user-question/);
	// A stray extension directory under the same name is the other way it comes back.
	const stray = findTwins("/agent/extensions", { list: () => ["rpiv-ask-user-question"], isExtension: () => true });
	assert.equal(stray.length, 1);
	assert.match(stray[0].note, /delete the stray copy/);
});

test("a package Pibbi bundles, installed beside it, is a twin", () => {
	const twins = findPackageTwins({ packages: ["npm:pi-web-access", "npm:@tintinweb/pi-subagents@0.26.3"] });
	assert.deepEqual(
		twins.map((twin) => twin.path),
		["npm:pi-web-access", "npm:@tintinweb/pi-subagents@0.26.3"],
	);
	assert.match(twins[0].note, /Pibbi bundles this package/);
});

test("a bare relative local path package counts by its directory name", () => {
	const twins = findPackageTwins({ packages: ["vendor/pi-opencode-go-rotation", "https://example.com/pi-opencode-go-rotation"] });
	assert.deepEqual(
		twins.map((twin) => twin.path),
		["vendor/pi-opencode-go-rotation"],
	);
});

async function skillTree(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-skills-"));
	stubDirs.push(dir);
	const skill = async (root: string, rel: string, name?: string) => {
		await fs.mkdir(path.join(dir, root, rel), { recursive: true });
		const front = name === undefined ? "" : `name: ${name}\n`;
		await fs.writeFile(path.join(dir, root, rel, "SKILL.md"), `---\n${front}description: d\n---\nbody\n`);
	};
	await skill("user", "grilling");
	await skill("pkg", "productivity/grilling", "grilling");
	await skill("pkg", "engineering/tdd");
	await skill("pkg", "node_modules/x/grilling");
	await skill("pkg", ".hidden/grilling");
	await fs.symlink(path.join(dir, "pkg", "engineering", "tdd"), path.join(dir, "user", "tdd-link"));
	await fs.symlink(path.join(dir, "gone", "old-skill"), path.join(dir, "user", "old-skill"));
	return dir;
}

test("doctor names a skill-name collision across roots and a broken link into a skill dir", async () => {
	const dir = await skillTree();
	const roots = [path.join(dir, "user"), path.join(dir, "pkg"), path.join(dir, "pkg", "engineering"), path.join(dir, "missing")];
	const notes = findSkillIssues(roots);
	assert.deepEqual(notes, [
		`Skill collision: "grilling" in ${path.join(dir, "user", "grilling")}, ${path.join(dir, "pkg", "productivity", "grilling")} — Pi loads only one; remove the others.`,
		`Broken skill link: ${path.join(dir, "user", "old-skill")} -> ${path.join(dir, "gone", "old-skill")} — remove it or restore its target.`,
	]);
});

/** A startup-check environment with nothing wrong, a fresh cache file and probe-call counting. */
async function startupIO(overrides: Partial<StartupCheckIO> = {}): Promise<{ io: StartupCheckIO; calls: { probes: number } }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-startup-"));
	stubDirs.push(dir);
	const calls = { probes: 0 };
	const io: StartupCheckIO = {
		cacheFile: path.join(dir, "pibbi-startup-check.json"),
		today: "2026-12-06",
		failedUnits: async () => {
			calls.probes += 1;
			return [];
		},
		extensionErrors: async () => [],
		skillIssues: () => [],
		ruleGaps: () => [],
		piVersion: async () => "1.8.0",
		...overrides,
	};
	return { io, calls };
}

test("the startup check warns in one line for each problem type", async () => {
	const cases: Array<[Partial<StartupCheckIO>, RegExp]> = [
		[{ failedUnits: async () => ["pi-gateway.service"] }, /1 failed pi-\* unit \(pi-gateway\.service\)/],
		[{ extensionErrors: async () => ["/agent/extensions/broken.ts"] }, /1 extension failed to load/],
		[{ skillIssues: () => ["Broken skill link: x", "Skill collision: y"] }, /2 skill issues/],
		[{ ruleGaps: () => ["Core rule off everywhere: output-style"] }, /1 disabled core rule missing from AGENTS\.md/],
		[{ piVersion: async () => "2.0.0" }, /pi 2\.0\.0 is outside Pibbi's tested range \^1\.7\.0/],
	];
	for (const [override, expected] of cases) {
		const { io } = await startupIO(override);
		const warning = await startupCheck(io);
		assert.ok(warning !== undefined, `no warning for ${expected}`);
		assert.match(warning, /^Pibbi doctor: /);
		assert.match(warning, expected);
		assert.match(warning, /run \/pibbi doctor\.$/);
		assert.ok(!warning.includes("\n"), "one line");
	}
});

test("the startup check is silent on a clean state", async () => {
	const { io } = await startupIO();
	assert.equal(await startupCheck(io), undefined);
	// A pi too old for the range is a problem too; an unknown version is not.
	assert.match((await startupCheck({ ...(await startupIO()).io, piVersion: async () => "1.6.9" })) ?? "", /pi 1\.6\.9/);
	assert.equal(await startupCheck({ ...(await startupIO()).io, piVersion: async () => undefined }), undefined);
});

test("a second start the same day reuses the cached result", async () => {
	const { io, calls } = await startupIO({ skillIssues: () => ["Broken skill link: x"] });
	const first = await startupCheck(io);
	assert.equal(calls.probes, 1);
	const second = await startupCheck({ ...io, skillIssues: () => assert.fail("probed again the same day") });
	assert.equal(calls.probes, 1, "no probe runs on the second start");
	assert.equal(second, first);

	// A clean result is cached too, and the next day probes afresh.
	const clean = await startupIO();
	await startupCheck(clean.io);
	assert.equal(await startupCheck(clean.io), undefined);
	assert.equal(clean.calls.probes, 1);
	await startupCheck({ ...clean.io, today: "2026-12-07" });
	assert.equal(clean.calls.probes, 2);
});

test("the doctor report carries the skill notes", async () => {
	const dir = await skillTree();
	const { report } = await runDoctor({
		env: { PATH: "" },
		hasUI: false,
		confirm: async () => true,
		exec: async () => ({ code: 0 }),
		probe: { isExecutable: () => true, hasModule: () => true },
		checks: findSkillIssues([path.join(dir, "user"), path.join(dir, "pkg")]),
	});
	assert.match(report, /Skill collision: "grilling"/);
	assert.match(report, /Broken skill link: .*old-skill/);
});

/** A bin dir of shell scripts (name → body) put first on PATH until the returned restore runs. */
async function scriptsOnPath(scripts: Record<string, string>): Promise<() => void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-bin-"));
	stubDirs.push(dir);
	for (const [name, body] of Object.entries(scripts)) {
		await fs.writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	}
	const previous = process.env.PATH;
	process.env.PATH = `${dir}${path.delimiter}${previous ?? ""}`;
	return () => {
		process.env.PATH = previous;
	};
}

const FAILED_UNIT = 'echo "pi-gateway.service loaded failed failed Pi gateway"; echo "other.service loaded failed failed Other"';
const BROKEN_EXTENSION = 'echo "Error: Failed to load extension \\"/agent/extensions/broken.ts\\": Failed to load extension: boom" >&2';

test("failedPiUnits lists only failed pi-* units; no systemctl means none", async () => {
	const restore = await scriptsOnPath({ systemctl: FAILED_UNIT });
	try {
		assert.deepEqual(await failedPiUnits(), ["pi-gateway.service"]);
	} finally {
		restore();
	}
	const previous = process.env.PATH;
	process.env.PATH = "";
	try {
		assert.deepEqual(await failedPiUnits(), []);
	} finally {
		process.env.PATH = previous;
	}
});

test("extensionLoadErrors asks a separate pi process from the agent dir, never loads extensions in-process", async () => {
	const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-agent-"));
	stubDirs.push(agentDir);
	const record = path.join(agentDir, "call.txt");
	const restore = await scriptsOnPath({
		pi: `printf '%s\\n' "$PWD" "$PI_CODING_AGENT_DIR" "$*" > "${record}"; ${BROKEN_EXTENSION}; echo "Warning: unrelated" >&2`,
	});
	try {
		assert.deepEqual(await extensionLoadErrors(agentDir), ["/agent/extensions/broken.ts: boom"]);
	} finally {
		restore();
	}
	const [cwd, dirEnv, args] = (await fs.readFile(record, "utf8")).trim().split("\n");
	assert.equal(await fs.realpath(cwd), await fs.realpath(agentDir), "runs from the agent dir, so no project extension loads");
	assert.equal(dirEnv, agentDir);
	assert.match(args, /--offline/);
	assert.match(args, /--list-models/);
	const previous = process.env.PATH;
	process.env.PATH = "";
	try {
		assert.deepEqual(await extensionLoadErrors(agentDir), [], "no pi on PATH reports nothing");
	} finally {
		process.env.PATH = previous;
	}
});

/** Loads Pibbi against a stub host with PI_CODING_AGENT_DIR set to a fresh dir; restores both after `body`. */
async function withPibbi(body: (host: { agentDir: string; startup(ctx: object): void; doctor(): Promise<void>; notes: string[]; reports: string[] }) => Promise<void>) {
	const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-agent-"));
	stubDirs.push(agentDir);
	let startup: ((event: { reason?: string }, ctx: any) => void) | undefined;
	let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
	const notes: string[] = [];
	const reports: string[] = [];
	pibbiExtension({
		on: (event: string, h: any) => {
			if (event === "session_start") startup = h;
		},
		registerCommand: (_name: string, options: any) => {
			handler = options.handler;
		},
		exec: async () => ({ code: 0 }),
		sendMessage: (message: { content: string }) => reports.push(message.content),
		getSettings: () => ({}),
		setModel: async () => true,
		setThinkingLevel: () => undefined,
	} as any);
	const ui = { confirm: async () => false, notify: (message: string) => notes.push(message) };
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		await body({
			agentDir,
			notes,
			reports,
			startup: (ctx) => startup?.({ reason: "startup" }, { cwd: agentDir, ui, ...ctx }),
			doctor: async () => handler?.("doctor", { hasUI: false, cwd: agentDir, ui }),
		});
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
}

async function until(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
	for (const start = Date.now(); !(await check()); ) {
		if (Date.now() - start > ms) assert.fail("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("an interactive startup runs the check in the background and warns once; other starts do not", async () => {
	const restore = await scriptsOnPath({ systemctl: FAILED_UNIT, pi: BROKEN_EXTENSION });
	try {
		await withPibbi(async (host) => {
			host.startup({ hasUI: false });
			await new Promise((resolve) => setTimeout(resolve, 50));
			assert.deepEqual(host.notes, [], "no UI, no check");
			host.startup({ hasUI: true });
			await until(() => host.notes.length > 0);
			assert.equal(host.notes.length, 1);
			assert.match(host.notes[0], /1 failed pi-\* unit \(pi-gateway\.service\)/);
			assert.match(host.notes[0], /1 extension failed to load/);
			assert.ok(await fs.stat(path.join(host.agentDir, "pibbi-startup-check.json")), "result cached");
		});
	} finally {
		restore();
	}
});

test("a manual /pibbi doctor refreshes the day's cache, so a fixed problem stops warning", async () => {
	await withPibbi(async (host) => {
		const today = new Date().toLocaleDateString("sv-SE");
		const cacheFile = path.join(host.agentDir, "pibbi-startup-check.json");
		await fs.writeFile(cacheFile, JSON.stringify({ date: today, warning: "Pibbi doctor: 1 failed pi-* unit (pi-old.service) — run /pibbi doctor." }));
		const restore = await scriptsOnPath({ systemctl: "true", pi: "true" });
		try {
			await host.doctor();
		} finally {
			restore();
		}
		const cached = JSON.parse(await fs.readFile(cacheFile, "utf8"));
		assert.equal(cached.date, today);
		assert.doesNotMatch(String(cached.warning), /pi-old\.service/);
	});
});

test("/pibbi doctor reports a disabled core rule the global AGENTS.md lacks, and the startup check warns", async () => {
	const restore = await scriptsOnPath({ systemctl: "true", pi: "true" });
	try {
		for (const [agentsMd, expected] of [["# rules\n", true], ["Military sitrep for every message.\n", false]] as const) {
			const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-agent-"));
			stubDirs.push(agentDir);
			await fs.writeFile(path.join(agentDir, "AGENTS.md"), agentsMd);
			let startup: ((event: { reason?: string }, ctx: any) => void) | undefined;
			let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
			let report = "";
			const notes: string[] = [];
			pibbiExtension({
				on: (_event: string, h: any) => (startup = h),
				registerCommand: (_name: string, options: any) => (handler = options.handler),
				exec: async () => ({ code: 0 }),
				sendMessage: (message: { content: string }) => (report = message.content),
				getSettings: () => ({ pibbi: { coreRules: { disabled: ["output-style"] } } }),
				setModel: async () => true,
				setThinkingLevel: () => undefined,
			} as any);
			const ui = { confirm: async () => false, notify: (message: string) => notes.push(message) };
			const previous = process.env.PI_CODING_AGENT_DIR;
			process.env.PI_CODING_AGENT_DIR = agentDir;
			try {
				await handler?.("doctor", { hasUI: false, cwd: agentDir, ui });
				assert.equal(/Core rule off everywhere: output-style/.test(report), expected, report);
				await fs.rm(path.join(agentDir, "pibbi-startup-check.json"), { force: true });
				startup?.({ reason: "startup" }, { hasUI: true, cwd: agentDir, ui });
				await until(async () => (await fs.stat(path.join(agentDir, "pibbi-startup-check.json")).catch(() => undefined)) !== undefined);
				await new Promise((resolve) => setTimeout(resolve, 20));
				assert.equal(notes.some((n) => /disabled core rule/.test(n)), expected, notes.join("|"));
			} finally {
				if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
				else process.env.PI_CODING_AGENT_DIR = previous;
			}
		}
	} finally {
		restore();
	}
});

test("/pibbi doctor lists the sessions on old code", async () => {
	const stateHome = await fs.mkdtemp(path.join(os.tmpdir(), "pibbi-state-"));
	stubDirs.push(stateHome);
	const sessions = path.join(stateHome, "pibbi", "sessions");
	await fs.mkdir(sessions, { recursive: true });
	const started = (await fs.readFile(`/proc/${process.pid}/stat`, "utf8")).split(") ").at(-1)!.split(" ")[19];
	await fs.writeFile(
		path.join(sessions, `${process.pid}.json`),
		JSON.stringify({ pid: process.pid, started, pane: "w1:p2", name: "worker-1", loaded: "a".repeat(40), installed: "b".repeat(40), safe: false, reasons: ["in a turn"] }),
	);
	const restore = await scriptsOnPath({ systemctl: "true", pi: "true" });
	const previous = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = stateHome;
	try {
		await withPibbi(async (host) => {
			await host.doctor();
			assert.match(host.reports.at(-1) ?? "", /Session worker-1 \(pane w1:p2\) runs old code \(loaded aaaaaaa, installed bbbbbbb\): not safe to restart: in a turn/);
		});
	} finally {
		if (previous === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = previous;
		restore();
	}
});
