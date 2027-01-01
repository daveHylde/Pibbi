import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import skillCommands from "../extensions/skill-commands.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import taskName from "../extensions/task-name.ts";
import issueMark from "../extensions/issue-mark.ts";
import { startedAt } from "../extensions/wizard/plan.ts";

const HOST = "desktop-jobbi";
const ON = "on:desktop";
const FORGE = path.resolve("scripts/bin/forge");
const temp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** An agent directory whose settings name the two machines. */
const AGENT = temp("issue-mark-agent-");
fs.writeFileSync(path.join(AGENT, "settings.json"), JSON.stringify({ pibbi: { machines: { "desktop-jobbi": "desktop", omarchy: "laptop" } } }));
const EMPTY_AGENT = temp("issue-mark-agent-");
const STATES: string[] = [];
test.after(() => {
	for (const dir of [AGENT, EMPTY_AGENT, ...STATES]) fs.rmSync(dir, { recursive: true, force: true });
});
const stateDir = () => {
	const dir = temp("issue-mark-state-");
	STATES.push(dir);
	return dir;
};

interface FakeIssue {
	title: string;
	state?: string;
	labels?: string[];
	/** Undefined: not on the board. */
	item?: { status?: string };
	/** The number is a pull request's. */
	pr?: boolean;
}

/** The repo's forge, answering the `forge` calls the extension makes, on GitHub or on Gitea. */
function forge(
	issues: Record<number, FakeIssue>,
	opts: { gitea?: boolean; working?: string; board?: boolean; labels?: string[]; others?: Record<string, Record<number, FakeIssue>> } = {},
) {
	const repo = opts.gitea ? "git.example.com/o/r" : "o/r";
	const ok = (stdout: unknown) => ({ code: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
	const fail = (stderr: string) => ({ code: 1, stdout: "", stderr: `${stderr}\n` });
	const labelled = (l: string[] = []) => l.map((name) => ({ name }));
	const fake = {
		issues,
		down: false,
		/** Fails only the calls whose arguments match. */
		broken: undefined as RegExp | undefined,
		/** Set to hold every call until it resolves. */
		hang: undefined as Promise<void> | undefined,
		repoLabels: new Set(opts.labels ?? []),
		writes: [] as string[],
		async answer(args: string[], _cwd?: string) {
			await fake.hang;
			const line = args.join(" ");
			if (fake.down || fake.broken?.test(line)) return fail("error connecting to api.github.com");
			const [a, b] = args;
			const flag = (name: string) => args[args.indexOf(name) + 1];
			if (a === "label" && b === "create") {
				fake.repoLabels.add(args[2]);
				fake.writes.push(`label ${args[2]}`);
				return ok("");
			}
			if (a === "issue" && b === "view") {
				const n = Number(args[2]);
				const at = args.includes("--repo") ? flag("--repo") : repo;
				const i = (at === repo ? issues : opts.others?.[at])?.[n];
				if (!i) return fail(opts.gitea ? `forge: GET /x: HTTP 404: {}` : `GraphQL: Could not resolve to an issue or pull request with the number of ${n}.`);
				const url = `https://${opts.gitea ? at : `github.com/${at}`}/${i.pr ? "pull" : "issues"}/${n}`;
				return ok({ title: i.title, state: i.state ?? "OPEN", labels: labelled(i.labels), url });
			}
			if (a === "issue" && b === "edit") {
				const i = (flag("--repo") === repo ? issues : opts.others![flag("--repo")])[Number(args[2])];
				const add = args.includes("--add-label");
				const name = flag(add ? "--add-label" : "--remove-label");
				if (!fake.repoLabels.has(name)) return fail(`failed to update: '${name}' not found`);
				i.labels = (i.labels ?? []).filter((l) => l !== name);
				if (add) i.labels.push(name);
				fake.writes.push(`${add ? "add" : "remove"} ${name} #${args[2]}`);
				return ok("");
			}
			assert.equal(`${a} ${b}`, "api graphql", line);
			assert.ok(!opts.gitea, "no board on Gitea");
			const vars: Record<string, string> = {};
			for (let k = 0; k < args.length; k++)
				if (args[k] === "-f" || args[k] === "-F") {
					const [key, ...value] = args[++k].split("=");
					vars[key] = value.join("=");
				}
			const q = vars.query;
			assert.doesNotMatch(q, /createProjectV2Field/);
			const data = (d: unknown) => ok({ data: d });
			const boards = opts.board === false ? [] : [
				{ id: "OLD", closed: true },
				{ id: "P", closed: false, field: { id: "F-status", options: ["Todo", opts.working ?? "In Progress", "Done"].map((name) => ({ id: `O-${name}`, name })) } },
			];
			const items = (n: number, i: FakeIssue) => (i.item ? [{ id: `I-${n}`, project: { id: "P" } }] : []);
			if (q.includes("addProjectV2ItemById")) {
				const n = Number(vars.content.slice(2));
				issues[n].item = {};
				fake.writes.push(`board #${n}`);
				return data({ addProjectV2ItemById: { item: { id: `I-${n}` } } });
			}
			if (q.includes("updateProjectV2ItemFieldValue")) {
				assert.equal(vars.field, "F-status", "only Status is ever set");
				const n = Number(vars.item.slice(2));
				issues[n].item!.status = vars.option.slice(2);
				fake.writes.push(`status #${n}`);
				return data({});
			}
			const n = Number(vars.n);
			return data({ repository: { projectsV2: { nodes: boards }, issue: { id: `C-${n}`, projectItems: { nodes: items(n, issues[n]) } } } });
		},
	};
	return fake;
}

type Forge = ReturnType<typeof forge>;

interface Opts {
	gh: Forge;
	state?: string;
	entries?: any[];
	mode?: string;
	hasUI?: boolean;
	pid?: number;
	cwd?: string;
	host?: string;
	agent?: string;
	/** herdr's agent name of this pane. */
	agentName?: string;
}

/** A Pi session with task-name and issue-mark loaded, as the package loads them. */
function session(opts: Opts) {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const state = opts.state ?? stateDir();
	const handlers: Record<string, ((event: any, ctx: any) => unknown)[]> = {};
	const listeners: Record<string, ((data: unknown) => void)[]> = {};
	const entries: any[] = opts.entries ?? [];
	const notes: string[] = [];
	const tab = { label: "shell" };
	/** Set after a reload: Pi then refuses every call on the old session's `pi` and `ctx`. */
	let stale = false;
	const live = () => assert.ok(!stale, "This extension ctx is stale");
	let name: string | undefined;
	const emit = async (event: string, payload: unknown) => {
		for (const handler of handlers[event] ?? []) await handler(payload, ctx);
	};
	const pi = {
		on: (event: string, h: any) => (handlers[event] ??= []).push(h),
		events: {
			on: (event: string, h: (data: unknown) => void) => (listeners[event] ??= []).push(h),
			emit: (event: string, data: unknown) => listeners[event]?.forEach((l) => l(data)),
		},
		exec: async (cmd: string, args: string[], options?: { cwd?: string }) => {
			live();
			const out = (stdout: string) => ({ code: 0, stdout, stderr: "" });
			if (cmd === "herdr") {
				const line = args.join(" ");
				const agents = opts.agentName ? [{ pane_id: "w1:p1", name: opts.agentName }] : [];
				if (line === "agent list") return out(JSON.stringify({ result: { agents } }));
				if (line === "pane current") return out(JSON.stringify({ result: { pane: { pane_id: "w1:p1", tab_id: "w1:t1" } } }));
				if (line.startsWith("tab rename")) tab.label = args[3];
				return out("");
			}
			assert.equal(cmd, FORGE);
			return opts.gh.answer(args, options?.cwd);
		},
		getSessionName: () => name,
		setSessionName: (n: string) => {
			name = n;
			void emit("session_info_changed", { name: n });
		},
		appendEntry: (customType: string, data: unknown) => {
			live();
			entries.push({ type: "custom", customType, data });
		},
	};
	const ctx = {
		hasUI: opts.hasUI ?? true,
		mode: opts.mode ?? "tui",
		cwd: opts.cwd ?? os.tmpdir(),
		model: undefined,
		ui: {
			notify: (message: string) => {
				live();
				notes.push(message);
			},
			onTerminalInput: () => () => {},
			getEditorText: () => "",
		},
		sessionManager: { getEntries: () => entries },
	};
	taskName(pi as never);
	issueMark(pi as never, {
		env: { XDG_STATE_HOME: state, PI_CODING_AGENT_DIR: opts.agent ?? AGENT },
		host: opts.host ?? HOST,
		pid: opts.pid ?? process.pid,
		shutdownMs: 50,
	});
	const settle = () => new Promise((r) => setTimeout(r, 60));
	const records = () => {
		try {
			return fs.readdirSync(path.join(state, "pibbi", "issue-mark"));
		} catch {
			return [];
		}
	};
	return {
		state,
		entries,
		notes,
		tab,
		records,
		settle,
		emit,
		getName: () => name,
		rename: (n: string) => pi.setSessionName(n),
		async start() {
			await emit("session_start", { reason: "startup" });
			await settle();
		},
		/** A user message reaching the agent, as Pi announces it. */
		async say(text: string, content: unknown = [{ type: "text", text }]) {
			await emit("message_start", { message: { role: "user", content } });
			await settle();
		},
		/** `/implement <args>`, expanded as Pi expands a skill. */
		async implement(args: string, skill = "implement") {
			await this.say(expanded(skill, args));
		},
		/** A bash call of the agent's own, run on the forge first unless it failed, as Pi announces its result. */
		async bash(command: string, edit?: string[], more: Record<string, unknown> = {}) {
			if (edit) assert.equal((await opts.gh.answer(["issue", "edit", ...edit])).code, 0);
			await emit("tool_result", { toolName: "bash", input: { command }, content: [], isError: false, ...more });
			await settle();
		},
		async stop(reason = "quit") {
			await emit("session_shutdown", { reason });
			stale = reason === "reload";
			await settle();
		},
	};
}

const expanded = (skill: string, args: string) =>
	`<skill name="${skill}" location="/s/${skill}/SKILL.md">\nReferences are relative to /s/${skill}.\n\nImplement #99.\n</skill>${args ? `\n\n${args}` : ""}`;

/** `/implement… <args>` as Pi expands Pibbi's own prompt template, with a number in the template's text. */
const templated = (skill: string, args: string) =>
	`${fs.readFileSync(`prompts/${skill}.md`, "utf8").replace(/^---\n[\s\S]*?\n---\n+/, "").replaceAll("$ARGUMENTS", args).trim()}\n- See issue 98 and #99.`;

const tiles = (more: Partial<FakeIssue> = {}) => ({ 5: { title: "Map tiles load slowly", ...more } });

/** A state directory holding what a session of this machine left. */
function leftover(record: Record<string, unknown> = {}) {
	const state = stateDir();
	fs.mkdirSync(path.join(state, "pibbi", "issue-mark"), { recursive: true });
	const full = { pid: 4_194_000, started: "1", host: HOST, repo: "o/r", issue: 5, label: ON, ...record };
	fs.writeFileSync(path.join(state, "pibbi", "issue-mark", `${full.pid}-o_r-${full.issue}.json`), JSON.stringify(full));
	return state;
}
const liveRecord = { pid: process.pid, started: startedAt(process.pid) };

test("/implement sets the machine label and Status, adds the issue to the board and names the tab", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.deepEqual(gh.issues[5].item, { status: "In Progress" });
	assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, "board #5", "status #5"]);
	assert.equal(s.tab.label, "#5 Map tiles");
	assert.equal(s.getName(), "#5 Map tiles");
	assert.deepEqual(s.notes, []);
});

test("the machine's name is the setting's, else the hostname up to its first dot", async () => {
	for (const [host, agent, label] of [["omarchy", AGENT, "on:laptop"], ["Box.lan", EMPTY_AGENT, "on:box"]]) {
		const gh = forge(tiles(), { labels: [label] });
		const s = session({ gh, host, agent });
		await s.start();
		await s.implement("5");
		assert.deepEqual(gh.issues[5].labels, [label]);
		assert.ok(!gh.writes.includes(`label ${label}`), "an existing label is not created again");
	}
});

test("the working status is Doing where the board calls it that, and a repo without a board only gets the label", async () => {
	const doing = forge(tiles({ item: {} }), { working: "Doing" });
	const a = session({ gh: doing });
	await a.start();
	await a.implement("5");
	assert.equal(doing.issues[5].item!.status, "Doing");

	const bare = forge(tiles(), { board: false });
	const b = session({ gh: bare });
	await b.start();
	await b.implement("5");
	assert.deepEqual(bare.issues[5].labels, [ON]);
	assert.equal(bare.issues[5].item, undefined);
	assert.deepEqual(b.notes, []);
});

test("on Gitea a start creates the label and leaves the board alone", async () => {
	const gh = forge(tiles(), { gitea: true });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.stop();
	assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, `remove ${ON} #5`]);
	assert.deepEqual(s.notes, []);
});

test("closing the session removes the label and keeps Status", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(gh.issues[5].item, { status: "In Progress" });
	assert.deepEqual(s.records(), []);
});

test("the label stays until the last session of this machine that has the issue closes", async () => {
	const gh = forge(tiles());
	const state = stateDir();
	const a = session({ gh, state });
	await a.start();
	await a.implement("5");
	// Another live process of this machine: the parent stands for it.
	const b = session({ gh, state, pid: process.ppid });
	await b.start();
	await b.implement("5");
	assert.match(b.notes.join("\n"), /another session/);
	await a.stop();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	await b.stop();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(b.records(), []);
});

test("a session that links while the label is being removed keeps it", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	const answer = gh.answer;
	gh.answer = async (args) => {
		const done = await answer(args);
		if (args.includes("--remove-label"))
			fs.writeFileSync(path.join(s.state, "pibbi", "issue-mark", "other.json"), JSON.stringify({ pid: process.ppid, started: startedAt(process.ppid), host: HOST, repo: "o/r", issue: 5, label: ON }));
		return done;
	};
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, [ON]);
});

test("a reload keeps the label, and a resume after a close puts it back without touching Status", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.stop("reload");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	const reloaded = session({ gh, state: s.state, entries: s.entries });
	await reloaded.start();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	await reloaded.stop();
	assert.deepEqual(gh.issues[5].labels, []);

	gh.issues[5].item!.status = "Todo";
	const resumed = session({ gh, state: s.state, entries: s.entries });
	await resumed.start();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(gh.issues[5].item!.status, "Todo");
	assert.equal(resumed.tab.label, "#5");
});

/** Holds the calls that match until `release`. */
function hold(gh: Forge, match: RegExp) {
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	const answer = gh.answer;
	gh.answer = async (args) => {
		if (match.test(args.join(" "))) await held;
		return answer(args);
	};
	return () => {
		gh.answer = answer;
		release();
	};
}

test("a reload while the forge is being called neither fails nor loses the link", async () => {
	for (const call of [/issue view/, /--add-label/, /graphql/]) {
		const gh = forge(tiles());
		const release = hold(gh, call);
		const s = session({ gh });
		await s.start();
		await s.implement("5");
		await s.stop("reload");
		const reloaded = session({ gh, state: s.state, entries: s.entries });
		release(); // what the old session still does fails: Pi refuses its calls
		await s.settle();
		await reloaded.start();
		assert.deepEqual(gh.issues[5].labels, [ON], String(call));
		assert.deepEqual(gh.issues[5].item, { status: "In Progress" }, String(call));
		assert.match(reloaded.tab.label, /^#5/);
		await reloaded.stop();
		assert.deepEqual(gh.issues[5].labels, [], String(call));
	}
});

test("a reload between two issues still takes the label off the first", async () => {
	const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	const release = hold(gh, /issue view 6/);
	await s.implement("6");
	await s.stop("reload");
	release();
	await s.settle();
	const reloaded = session({ gh, state: s.state, entries: s.entries });
	await reloaded.start();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(gh.issues[6].labels, [ON]);
});

test("a session closed during a forge call writes nothing more", async () => {
	const failing = forge(tiles());
	const fail = hold(failing, /issue view/);
	const a = session({ gh: failing });
	await a.start();
	await a.implement("5");
	await a.stop();
	failing.down = true;
	fail();
	await a.settle();
	assert.deepEqual(a.notes, []);
	assert.equal(a.tab.label, "shell");

	const leaving = forge({ ...tiles(), 6: { title: "Zoom" } });
	const b = session({ gh: leaving });
	await b.start();
	await b.implement("5");
	const left = hold(leaving, /--remove-label/);
	await b.implement("6");
	await b.stop();
	left();
	await b.settle();
	assert.deepEqual(leaving.issues[6].labels ?? [], []);
	assert.deepEqual(b.records(), []);

	const marking = forge(tiles());
	const c = session({ gh: marking });
	await c.start();
	const marked = hold(marking, /--add-label/);
	await c.implement("5");
	await c.stop();
	marked();
	await c.settle();
	assert.equal(marking.issues[5].item, undefined, "no Status for a closed session");
	assert.deepEqual(marking.issues[5].labels, []);
});

test("a resume says nothing of an issue closed since, and warns when another machine has it", async () => {
	const gh = forge(tiles(), { labels: ["on:laptop"] });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.stop();
	gh.issues[5].labels = ["on:laptop"];
	const taken = session({ gh, state: s.state, entries: s.entries });
	await taken.start();
	assert.match(taken.notes.join("\n"), /also marked on:laptop/);
	await taken.stop();

	gh.issues[5].state = "CLOSED";
	const closed = session({ gh, state: s.state, entries: s.entries });
	await closed.start();
	assert.deepEqual(closed.notes, []);
	assert.deepEqual(gh.issues[5].labels, ["on:laptop"]);
});

test("a start on a number that is no open issue leaves the session on the issue it had", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.implement("77");
	assert.match(s.notes.join("\n"), /#77 is not an open issue/);
	await s.stop();
	const resumed = session({ gh, state: s.state, entries: s.entries });
	await resumed.start();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.deepEqual(resumed.notes, []);
});

test("a label that cannot be set for another reason than missing is not created", async () => {
	const gh = forge(tiles());
	gh.broken = /--add-label/;
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	assert.deepEqual(gh.writes, []);
	assert.equal(s.notes.length, 1);
});

test("a board without a working Status is left alone", async () => {
	const gh = forge(tiles(), { working: "Started" });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(gh.issues[5].item, undefined);
	assert.deepEqual(s.notes, []);
});

test("starting a skill on another issue removes the label from the one it leaves", async () => {
	const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.implement("6", "implement-spec");
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(gh.issues[6].labels, [ON]);
	assert.equal(s.tab.label, "#6 Zoom");
	assert.equal(s.records().length, 1);
});

test("the tab keeps the issue's number through a /name, a prompt and a named herdr agent", async () => {
	const gh = forge(tiles());
	const s = session({ gh, agentName: "mine" });
	await s.start();
	await s.implement("5");
	assert.equal(s.tab.label, "#5 Map tiles");
	await s.emit("input", { text: "now something else", source: "interactive" });
	s.rename("#5 Map tiles");
	await s.settle();
	assert.equal(s.tab.label, "#5 Map tiles");

	const named = [{ type: "custom", customType: "pibbi-task-name", data: { manual: true, name: "fix #12 zoom now" } }];
	const t = session({ gh: forge(tiles()), entries: named });
	t.rename("fix #12 zoom now");
	await t.start();
	await t.implement("5");
	assert.equal(t.tab.label, "#5 fix zoom");
	assert.equal(t.getName(), "fix #12 zoom now");
});

test("a leftover of a crashed session is removed at the next start, one of another machine never", async () => {
	const gh = forge(tiles({ labels: [ON, "on:laptop"] }), { labels: [ON, "on:laptop"] });
	const s = session({ gh, state: leftover() });
	await s.start();
	assert.deepEqual(gh.issues[5].labels, ["on:laptop"]);
	assert.deepEqual(s.records(), []);

	const shared = forge(tiles({ labels: ["on:laptop"] }), { labels: ["on:laptop"] });
	const t = session({ gh: shared, state: leftover({ host: "omarchy", label: "on:laptop" }) });
	await t.start();
	assert.deepEqual(shared.writes, []);
	assert.equal(t.records().length, 1);
});

test("a leftover of an issue a live session has, or of a label that is gone, is only forgotten", async () => {
	const gh = forge(tiles({ labels: [ON] }), { labels: [ON] });
	const state = leftover();
	fs.writeFileSync(path.join(state, "pibbi", "issue-mark", "live.json"), JSON.stringify({ ...liveRecord, host: HOST, repo: "o/r", issue: 5, label: ON }));
	fs.writeFileSync(path.join(state, "pibbi", "issue-mark", "broken.json"), "{");
	const s = session({ gh, pid: process.ppid, state });
	await s.start();
	assert.deepEqual(gh.writes, []);
	assert.deepEqual(s.records().sort(), ["broken.json", "live.json"]);

	const gone = forge(tiles());
	const t = session({ gh: gone, state: leftover() });
	await t.start();
	assert.deepEqual(t.records(), []);
	assert.deepEqual(t.notes, []);
});

test("a leftover that cannot be removed is kept for the next start", async () => {
	const gh = forge(tiles({ labels: [ON] }), { labels: [ON] });
	gh.down = true;
	const s = session({ gh, state: leftover() });
	await s.start();
	assert.equal(s.records().length, 1);
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0], /not updated/);
});

test("a start warns about another machine's label, not about a leftover of its own", async () => {
	const elsewhere = forge(tiles({ labels: ["on:laptop"] }));
	const a = session({ gh: elsewhere });
	await a.start();
	await a.implement("5");
	assert.match(a.notes.join("\n"), /on:laptop/);

	const stale = forge(tiles({ labels: [ON] }), { labels: [ON] });
	const b = session({ gh: stale });
	await b.start();
	await b.implement("5");
	assert.deepEqual(b.notes, []);
});

test("subagents and print mode never read or write the forge", async () => {
	for (const opts of [{ hasUI: false }, { mode: "print" }, { mode: "json" }, { mode: "rpc" }]) {
		const gh = forge(tiles({ labels: [ON] }));
		gh.answer = async () => assert.fail("the forge was called");
		const s = session({ gh, state: leftover(), ...opts });
		await s.start();
		await s.implement("5");
				await s.stop();
		assert.equal(s.records().length, 1);
		assert.deepEqual(s.notes, []);
	}
});

test("with the forge unreachable the tab is still named, one line says so, and the next resume marks the issue", async () => {
	const gh = forge(tiles());
	gh.down = true;
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	assert.equal(s.tab.label, "#5");
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0], /#5 not updated/);
	assert.doesNotMatch(s.notes[0], /\n/);
	await s.stop();

	const stillDown = session({ gh, state: s.state, entries: s.entries });
	await stillDown.start();
	assert.equal(stillDown.tab.label, "#5");

	gh.down = false;
	const resumed = session({ gh, state: s.state, entries: s.entries });
	await resumed.start();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.deepEqual(gh.issues[5].item, { status: "In Progress" });
});

test("a board that cannot be written leaves the label and says so", async () => {
	const gh = forge(tiles());
	gh.broken = /graphql/;
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(s.notes.length, 1);
});

test("a label that cannot be removed from the issue left behind is kept for later", async () => {
	const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	gh.broken = /--remove-label/;
	await s.implement("6");
	assert.deepEqual(gh.issues[6].labels, [ON]);
	assert.equal(s.records().length, 2);
	gh.broken = undefined;
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(gh.issues[6].labels, []);
	assert.deepEqual(s.records(), []);
});

test("a slow forge delays neither the start, the command nor the close", async () => {
	const gh = forge(tiles());
	let release!: () => void;
	gh.hang = new Promise<void>((r) => (release = r));
	const s = session({ gh });
	await s.start();
	await s.implement("5");
	await s.stop();
	release();
	await s.settle();
	assert.deepEqual(gh.writes, [], "nothing is written for a closed session");
});

test("every way the skills reach the agent links once, and the prompt is left as it is", async () => {
	for (const text of [
		"/implement 5",
		"/implement-spec the 2 remaining tickets of #5",
		"/implement ticket 5",
		"/skill:implement #5 and keep it small",
		"/implement-spec 5 — started by another session for helper-jobbi, not 12",
		"/skill:implement-spec\nhttps://github.com/o/r/issues/5 then 6",
		expanded("implement", "Please do issue 5."),
		templated("implement", "5 — only the zoom, not #12"),
		templated("implement-spec", "https://github.com/o/r/issues/5"),
		expanded("implement-spec", "#5, v2 of 3.5 in docs/wip/7-x (https://github.com/o/r/pull/8)"),
	]) {
		const gh = forge(tiles());
		const s = session({ gh });
		await s.start();
		const content = [{ type: "text", text }];
		await s.say(text, content);
		assert.deepEqual(content, [{ type: "text", text }]);
		assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, "board #5", "status #5"], text);
		assert.equal(s.tab.label, "#5 Map tiles", text);
		assert.deepEqual(s.notes, [], text);
		await s.stop();
	}
	const s = session({ gh: forge(tiles()) });
	await s.start();
	await s.say("", "/implement 5"); // content as a plain string
	assert.equal(s.tab.label, "#5 Map tiles");
});

test("other skills, mentions and other messages never link, and nothing waits for the forge", async () => {
	const gh = forge(tiles());
	gh.answer = async () => assert.fail("the forge was called");
	const s = session({ gh });
	await s.start();
	for (const text of [
		"/tdd 5",
		"/implementation 5",
		"/skill:spec-branch 5",
		"please run /implement 5",
		"Why did /implement-spec 5 fail?",
		expanded("tdd", "/implement 5"),
		"5",
	])
		await s.say(text);
	await s.emit("message_start", { message: { role: "assistant", content: [{ type: "text", text: "/implement 5" }] } });
	await s.settle();
	assert.deepEqual(s.notes, []);
});

test("a start that names no issue only says that none was marked", async () => {
	const gh = forge(tiles());
	gh.answer = async () => assert.fail("the forge was called");
	for (const text of ["/implement", expanded("implement-spec", ""), templated("implement-spec", ""), templated("implement", "the zoom"), "/implement the v2 tiles, see https://github.com/o/r/pull/5", "/implement-spec the 5 remaining tickets"]) {
		const s = session({ gh });
		await s.start();
		await s.say(text);
		assert.equal(s.notes.length, 1, text);
		assert.match(s.notes[0], /no issue.*marked/, text);
		assert.equal(s.getName(), undefined);
	}
});

test("a URL of another repo's issue marks that repo's issue, on GitHub and on Gitea", async () => {
	for (const [gitea, url, name] of [
		[false, "https://github.com/a/b/issues/7#issuecomment-1", "a/b"],
		[true, "https://git.example.com/a/b/issues/7", "git.example.com/a/b"],
	] as const) {
		const theirs = { 7: { title: "Zoom" } as FakeIssue };
		const gh = forge(tiles(), { gitea, others: { [name]: theirs } });
		const s = session({ gh });
		await s.start();
		await s.implement(`${url} and 5`);
		assert.deepEqual(theirs[7].labels, [ON]);
		assert.equal(s.tab.label, "#7 Zoom");
		await s.stop("reload");
		const again = session({ gh, state: s.state, entries: s.entries });
		await again.start();
		await again.stop();
		assert.deepEqual(theirs[7].labels, []);
	}
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.implement("https://github.com/x/gone/issues/7");
	assert.match(s.notes[0], /not an open issue/);
	assert.deepEqual(gh.writes, []);
});

test("a closed, unknown or pull request number is not marked, and is said", async () => {
	for (const [n, more] of [["5", { state: "CLOSED" }], ["5", { pr: true }], ["99", {}]] as const) {
		const gh = forge(tiles(more));
		const s = session({ gh });
		await s.start();
		await s.implement(n);
		assert.match(s.notes[0], /not an open issue/);
		assert.deepEqual(gh.writes, []);
		assert.equal(s.getName(), undefined);
	}
});

test("/own links at the start only when its argument is nothing but an issue", async () => {
	const url = "https://github.com/o/r/issues/5";
	for (const text of ["/own 5", "/own #5 ", "/skill:own 5", `/own ${url}`, `/own ${url}#issuecomment-1`, expanded("own", "#5"), expanded("own", url)]) {
		const gh = forge(tiles());
		const s = session({ gh });
		await s.start();
		await s.say(text);
		assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, "board #5", "status #5"], text);
		assert.equal(s.tab.label, "#5 Map tiles", text);
		assert.deepEqual(s.notes, [], text);
		await s.stop();
		assert.deepEqual(gh.issues[5].labels, [], text);
	}
	const gh = forge(tiles());
	gh.answer = async () => assert.fail("the forge was called");
	const s = session({ gh });
	await s.start();
	for (const goal of ["", "something", "something nice for the tab bar", "issue 5 and #6", "#5 is done, now the zoom", "5 tabs at most", "finish " + url, "https://github.com/o/r/pull/5"])
		for (const text of [`/own ${goal}`, `/skill:own ${goal}`, expanded("own", goal)]) await s.say(text);
	assert.deepEqual(s.notes, []);
	assert.equal(s.getName(), undefined);
});

test("a session that puts this machine's label on an issue itself is linked to it, and its close takes the label off", async () => {
	for (const command of [
		`forge issue edit 5 --add-label ${ON}`,
		`forge issue edit --add-label="${ON}" '#5'`,
		`cd /tmp && /p/scripts/bin/forge issue edit 5 --add-label bug,${ON} --remove-label x > /dev/null; forge issue view 5`,
		`gh issue edit https://github.com/o/r/issues/5 --add-label bug --add-label ${ON}`,
	]) {
		const gh = forge(tiles(), { labels: [ON] });
		const s = session({ gh });
		await s.start();
		await s.say("/own something");
		await s.bash(command, ["5", "--repo", "o/r", "--add-label", ON], { parentToolCallId: "codemode-1" });
		assert.equal(s.tab.label, "#5 Map tiles", command);
		assert.deepEqual(gh.issues[5].item, { status: "In Progress" }, command);
		assert.equal(s.records().length, 1, command);
		const writes = gh.writes.length;
		await s.bash(command);
		assert.equal(gh.writes.length, writes, "linked once");
		await s.stop();
		assert.deepEqual(gh.issues[5].labels, [], command);
	}
});

test("the label put on an issue /own has linked already changes nothing", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.say("/own 5");
	const writes = gh.writes.length;
	await s.bash(`forge issue edit 5 --repo o/r --add-label ${ON}`);
	assert.equal(gh.writes.length, writes);
	assert.equal(s.records().length, 1);
	await s.stop("reload");
	const reloaded = session({ gh, state: s.state, entries: s.entries });
	await reloaded.start();
	assert.equal(reloaded.tab.label, "#5");
	assert.deepEqual(gh.issues[5].labels, [ON]);
});

test("a later label moves the link, in the repo the command names", async () => {
	const theirs = { 7: { title: "Zoom" } as FakeIssue };
	const gh = forge(tiles(), { others: { "a/b": theirs } });
	const s = session({ gh });
	await s.start();
	await s.say("/own 5");
	for (const flag of ["--repo a/b", "-R a/b", "--repo=a/b"]) {
		await s.bash(`forge issue edit 7 ${flag} --add-label ${ON}`, ["7", "--repo", "a/b", "--add-label", ON]);
		assert.deepEqual(gh.issues[5].labels, [], flag);
		assert.deepEqual(theirs[7].labels, [ON], flag);
		assert.equal(s.tab.label, "#7 Zoom", flag);
		await s.bash(`forge issue edit 5 --add-label ${ON}`, ["5", "--repo", "o/r", "--add-label", ON]);
		assert.deepEqual(theirs[7].labels, [], flag);
	}
});

test("only a label of this machine that is really put on links, and only in the interactive session", async () => {
	const add = `forge issue edit 5 --add-label ${ON}`;
	const quiet = async (command: string, more: Record<string, unknown> = {}, opts: Partial<Opts> = {}, labels: string[] = []) => {
		const gh = forge(tiles({ labels }), { labels: [ON, "on:laptop"] });
		const s = session({ gh, ...opts });
		await s.start();
		await s.bash(command, undefined, more);
		assert.deepEqual(gh.writes, [], command);
		assert.deepEqual(s.notes, [], command);
		assert.deepEqual(s.records(), [], command);
		assert.equal(s.tab.label, "shell", command);
	};
	await quiet(add, { isError: true }, {}, [ON]);
	await quiet(add, { toolName: "read" }, {}, [ON]);
	await quiet(`${add} || true`); // the edit failed, the command did not
	for (const command of [
		"forge issue edit 5 --add-label on:laptop",
		"forge issue edit 5 --add-label ready-for-agent",
		`forge issue edit 5 --remove-label ${ON}`,
		`forge issue list --label ${ON}`,
		`forge pr edit 5 --add-label ${ON}`,
		`echo '${add}'`,
		`forge issue edit $n --add-label ${ON}`,
		`forge issue edit 5 --repo "$repo" --add-label ${ON}`,
		`forge issue edit 5 --add-label ${ON} "`,
	])
		await quiet(command, {}, {}, [ON]);
	for (const opts of [{ hasUI: false }, { mode: "print" }, { mode: "json" }, { mode: "rpc" }]) await quiet(add, {}, opts, [ON]);
});

test("a label put on while the forge then goes away is linked at the next start", async () => {
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	gh.broken = /issue view/;
	await s.bash(`forge issue edit 5 --add-label ${ON}`, ["5", "--repo", "o/r", "--add-label", ON]);
	assert.equal(s.notes.length, 1);
	await s.stop();
	gh.broken = undefined;
	const resumed = session({ gh, state: s.state, entries: s.entries });
	await resumed.start();
	assert.equal(resumed.tab.label, "#5 Map tiles");
	await resumed.stop();
	assert.deepEqual(gh.issues[5].labels, []);
});

/** The bash call that claims `n`, which has really put the label on. */
const claim = (s: ReturnType<typeof session>, n: number, repo = "") =>
	s.bash(`forge issue edit ${n}${repo && ` --repo ${repo}`} --add-label ${ON}`, [String(n), "--repo", repo || "o/r", "--add-label", ON]);

/** Makes every record look like one of a process that is gone. */
function crash(s: ReturnType<typeof session>) {
	for (const name of s.records()) {
		const file = path.join(s.state, "pibbi", "issue-mark", name);
		fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), started: "1" }));
	}
}

test("the label of a claim that could not be checked goes when the session closes", async () => {
	for (const repo of ["", "o/r"]) {
		const gh = forge(tiles(), { labels: [ON] });
		const s = session({ gh });
		await s.start();
		gh.broken = /issue view/;
		await claim(s, 5, repo);
		assert.equal(s.records().length, 1);
		gh.broken = undefined;
		await s.stop();
		assert.deepEqual(gh.issues[5].labels, [], repo);
		assert.deepEqual(s.records(), [], repo);
	}
});

test("a claim on an issue the repo lacks is dropped once the forge says so, at once or at the close", async () => {
	for (const atClose of [false, true]) {
		const gh = forge(tiles(), { labels: [ON] });
		const calls: string[][] = [];
		const answer = gh.answer;
		gh.answer = (args, cwd) => {
			calls.push(args);
			return answer(args, cwd);
		};
		const s = session({ gh });
		await s.start();
		if (atClose) gh.broken = /issue view/;
		await s.bash(`forge issue edit 6 --add-label ${ON}`);
		assert.equal(s.notes.length, 1);
		assert.equal(s.records().length, atClose ? 1 : 0);
		gh.broken = undefined;
		await s.stop();
		assert.deepEqual(s.records(), []);
		assert.ok(calls.length > 0);
		assert.ok(calls.every((args) => args[1] === "view" && !args.includes(undefined as never)), JSON.stringify(calls));
	}
});

test("a claim on a closed issue is not linked, and its label goes when the session closes", async () => {
	const gh = forge(tiles({ state: "CLOSED" }), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	await claim(s, 5);
	assert.match(s.notes[0], /not an open issue/);
	assert.equal(s.tab.label, "shell");
	assert.equal(s.records().length, 1);
	assert.deepEqual(gh.issues[5].labels, [ON]);
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(s.records(), []);
});

test("the label of a claim goes when the session closes while it is checked", async () => {
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	const release = hold(gh, /issue view/);
	await claim(s, 5);
	await s.stop();
	release();
	await s.settle();
	assert.deepEqual(gh.issues[5].labels, []);
	assert.equal(gh.issues[5].item, undefined);
	assert.deepEqual(s.records(), []);
});

test("the next start takes off the label of a claim whose session crashed while it was checked, in that session's checkout", async () => {
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh, cwd: "/first" });
	await s.start();
	hold(gh, /issue view/);
	await claim(s, 5);
	crash(s);
	const after = forge(gh.issues, { labels: [ON] });
	const views: (string | undefined)[] = [];
	const answer = after.answer;
	after.answer = (args, cwd) => {
		if (args[1] === "view") views.push(cwd);
		return answer(args);
	};
	const next = session({ gh: after, state: s.state, pid: process.ppid, cwd: "/second" });
	await next.start();
	assert.deepEqual(after.issues[5].labels, []);
	assert.deepEqual(next.records(), []);
	assert.deepEqual(views, ["/first"]);
});

test("a crashed session's claim is linked when that session is resumed", async () => {
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	gh.broken = /issue view/;
	await claim(s, 5);
	crash(s);
	gh.broken = undefined;
	const resumed = session({ gh, state: s.state, entries: s.entries, pid: process.ppid });
	await resumed.start();
	assert.equal(resumed.tab.label, "#5 Map tiles");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(resumed.records().length, 1);
});

test("a claim on an issue another live session has is not linked, and leaves that session's label", async () => {
	for (const unchecked of [false, true]) {
		const gh = forge(tiles());
		const state = stateDir();
		const other = session({ gh, state, pid: process.ppid });
		await other.start();
		await other.implement("5");
		const s = session({ gh, state });
		await s.start();
		if (unchecked) gh.broken = /issue view/;
		await claim(s, 5);
		gh.broken = undefined;
		assert.equal(s.tab.label, "shell");
		assert.equal(s.notes.length, 1);
		if (!unchecked) assert.match(s.notes[0], /another session/);
		if (!unchecked) assert.equal(s.records().length, 1);
		await s.stop();
		assert.deepEqual(gh.issues[5].labels, [ON]);
		assert.equal(s.records().length, 1);
	}
});

test("a closing session leaves the label another live session has claimed but not checked yet", async () => {
	const gh = forge(tiles());
	const state = stateDir();
	const s = session({ gh, state });
	await s.start();
	await s.implement("5");
	const other = session({ gh, state, pid: process.ppid });
	await other.start();
	gh.broken = /issue view/;
	await claim(other, 5);
	gh.broken = undefined;
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	await other.stop();
	assert.deepEqual(gh.issues[5].labels, []);
});

test("a resumed claim whose label went at the close does not take a label someone has put on since", async () => {
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	gh.broken = /issue view/;
	await claim(s, 5);
	gh.broken = undefined;
	await s.stop();
	gh.issues[5].labels = [ON]; // a headless run's: it has no record
	const resumed = session({ gh, state: s.state, entries: s.entries });
	await resumed.start();
	await resumed.stop();
	assert.deepEqual(gh.issues[5].labels, [ON]);
});

test("a claim not checked yet hides neither the link nor the start before it", async () => {
	for (const [n, labelled] of [[5, true], [6, false]] as const)
		for (const reason of ["reload", "quit"]) {
			const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
			const s = session({ gh });
			await s.start();
			await s.say("/own 5");
			const release = hold(gh, /issue view/);
			if (labelled) await claim(s, n);
			else await s.bash(`forge issue edit ${n} --add-label ${ON} || true`);
			await s.stop(reason);
			release();
			await s.settle();
			const next = session({ gh, state: s.state, entries: s.entries });
			await next.start();
			assert.match(next.tab.label, /^#5/, `${n} ${reason}`);
			assert.deepEqual(gh.issues[5].labels, [ON], `${n} ${reason}`);
			assert.equal(next.records().length, 1, `${n} ${reason}`);
			await next.stop();
			assert.deepEqual(gh.issues[5].labels, []);
		}
	// The start itself had not been answered either.
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	const release = hold(gh, /issue view/);
	await s.say("/own 5");
	await claim(s, 5);
	await s.stop();
	release();
	await s.settle();
	const next = session({ gh, state: s.state, entries: s.entries });
	await next.start();
	assert.equal(next.tab.label, "#5 Map tiles");
	assert.deepEqual(gh.issues[5].labels, [ON]);
});

test("an option without a value, or with an empty one, does not swallow the number after it", async () => {
	for (const option of ["--remove-milestone", "--remove-parent", "--remove-type", "--remove-parent=true", "--body=", "--parent 6", "-m v1"]) {
		const gh = forge({ ...tiles(), 6: { title: "Zoom" } }, { labels: [ON] });
		const s = session({ gh });
		await s.start();
		await s.bash(`gh issue edit ${option} 5 --add-label ${ON}`, ["5", "--repo", "o/r", "--add-label", ON]);
		assert.equal(s.tab.label, "#5 Map tiles", option);
	}
});

test("a command that labels several issues links none and says so once", async () => {
	const one = (n: number) => `forge issue edit ${n} --add-label ${ON}`;
	for (const command of [`gh issue edit 5 6 --add-label ${ON}`, `${one(5)} && ${one(6)}`, `${one(5)}; ${one(5)} --repo a/b`]) {
		const gh = forge({ ...tiles(), 6: { title: "Zoom" }, 7: { title: "Pan" } }, { labels: [ON] });
		const s = session({ gh });
		await s.start();
		await s.implement("7");
		await s.bash(command, ["5", "--repo", "o/r", "--add-label", ON]);
		assert.equal(s.notes.length, 1, command);
		assert.match(s.notes[0], /several issues/);
		assert.equal(s.tab.label, "#7 Pan", command);
		assert.equal(s.records().length, 1, command);
	}
	const gh = forge(tiles(), { labels: [ON] });
	const s = session({ gh });
	await s.start();
	await s.bash(`${one(5)} || ${one(5)}`, ["5", "--repo", "o/r", "--add-label", ON]);
	assert.equal(s.tab.label, "#5 Map tiles", "the same issue twice is one");
});

/** A real Pi session with the three skills, skill-commands and issue-mark loaded; its model answers at once. */
async function piSession(gh: ReturnType<typeof forge>, commands: boolean, templates: string[] = []) {
	const dir = temp("issue-mark-pi-");
	STATES.push(dir);
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager: SettingsManager.inMemory(),
		noExtensions: true,
		noSkills: true,
		noContextFiles: true,
		noPromptTemplates: true,
		additionalPromptTemplatePaths: templates.map((file) => path.resolve(file)),
		additionalSkillPaths: ["engineering/implement", "engineering/implement-spec", "pibbi/own"].map((name) => path.join(import.meta.dirname, "..", "skills", name)),
		extensionFactories: [
			(pi) => {
				const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
				pi.registerProvider("stub", {
					baseUrl: "http://localhost",
					apiKey: "stub",
					api: "stub",
					streamSimple: ((model: any) => {
						const stream = createAssistantMessageEventStream();
						stream.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "ok" }], api: model.api, provider: model.provider, model: model.id, usage, stopReason: "stop", timestamp: Date.now() } });
						stream.end();
						return stream;
					}) as never,
					models: [{ id: "stub", name: "Stub", reasoning: false, input: ["text"], cost: usage.cost, contextWindow: 128_000, maxTokens: 1024 }],
				});
				skillCommands(pi as never);
				const faked = Object.create(pi, { exec: { value: async (_cmd: string, args: string[]) => gh.answer(args) } });
				issueMark(faked, { env: { XDG_STATE_HOME: stateDir(), PI_CODING_AGENT_DIR: AGENT }, host: HOST, pid: process.pid, shutdownMs: 50 });
			},
		],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager: SettingsManager.inMemory({ enableSkillCommands: commands }), sessionManager: SessionManager.inMemory(dir), noTools: "all" });
	await session.bindExtensions({ uiContext: { notify() {}, setStatus() {} } as never, mode: "tui" });
	await session.setModel(session.modelRuntime.getModel("stub", "stub")!);
	return session;
}

test("in a real Pi session each way of starting the skills links once, with the prompt as Pi would send it", async () => {
	for (const skill of ["implement", "implement-spec"]) {
		const gh = forge(tiles());
		const session = await piSession(gh, true, ["prompts/implement.md", "prompts/implement-spec.md"]);
		await session.prompt(`/${skill} 5`);
		await new Promise((r) => setTimeout(r, 200));
		assert.match(session.messages.flatMap((m: any) => (m.role === "user" ? [m.content[0].text] : [])).join(), /^Use the `implement/);
		assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, "board #5", "status #5"], `template ${skill}`);
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	for (const [commands, how, text] of [
		[true, "typed", "/implement 5"], // the command skill-commands registers, which forwards to /skill:
		[false, "typed", "/implement-spec #5"], // no command: the input hook rewrites the bare name
		[true, "typed", "/skill:implement-spec 5"],
		[true, "sent", "/implement 5"], // another extension's literal text, which Pi does not expand
		[true, "sent", expanded("implement", "5")],
		[true, "typed", "/own 5"],
		[false, "typed", "/own #5"],
		[true, "sent", "/own 5"],
	] as const) {
		const gh = forge(tiles());
		const session = await piSession(gh, commands);
		if (how === "typed") await session.prompt(text);
		else await session.sendUserMessage(text);
		await new Promise((r) => setTimeout(r, 200));
		const prompts = session.messages.flatMap((m: any) => (m.role === "user" ? [m.content.map((c: any) => c.text).join("")] : []));
		assert.equal(prompts.length, 1, text);
		if (how === "typed") assert.match(prompts[0], /^<skill name="(implement(-spec)?|own)" [\s\S]*<\/skill>\n\n#?5$/, text);
		else assert.equal(prompts[0], text);
		assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, "board #5", "status #5"], `${commands} ${text}`);
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
});
