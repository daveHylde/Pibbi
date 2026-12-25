import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import taskName from "../extensions/task-name.ts";
import work from "../extensions/work.ts";
import { startedAt } from "../extensions/wizard/plan.ts";

const HOST = "desktop-jobbi";
const ON = "on:desktop";
const FORGE = path.resolve("scripts/bin/forge");
const temp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** An agent directory whose settings name the two machines. */
const AGENT = temp("work-agent-");
fs.writeFileSync(path.join(AGENT, "settings.json"), JSON.stringify({ pibbi: { machines: { "desktop-jobbi": "desktop", omarchy: "laptop" } } }));
const EMPTY_AGENT = temp("work-agent-");
const STATES: string[] = [];
test.after(() => {
	for (const dir of [AGENT, EMPTY_AGENT, ...STATES]) fs.rmSync(dir, { recursive: true, force: true });
});
const stateDir = () => {
	const dir = temp("work-state-");
	STATES.push(dir);
	return dir;
};

interface FakeIssue {
	title: string;
	state?: string;
	labels?: string[];
	priority?: string;
	/** An issue field's Priority, which wins over the project field's. */
	own?: string;
	created?: string;
	blockedBy?: string[];
	/** Undefined: not on the board. */
	item?: { status?: string };
	/** The number is a pull request's. */
	pr?: boolean;
}

/** The repo's forge, answering the `forge` calls the extension makes, on GitHub or on Gitea. */
function forge(issues: Record<number, FakeIssue>, opts: { gitea?: boolean; working?: string; board?: boolean; labels?: string[] } = {}) {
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
		async answer(args: string[]) {
			await fake.hang;
			const line = args.join(" ");
			if (fake.down || fake.broken?.test(line)) return fail("error connecting to api.github.com");
			const [a, b] = args;
			const flag = (name: string) => args[args.indexOf(name) + 1];
			if (line === "repo gitea") return ok(opts.gitea ? `${repo}\n` : "\n");
			if (a === "label" && b === "create") {
				fake.repoLabels.add(args[2]);
				fake.writes.push(`label ${args[2]}`);
				return ok("");
			}
			if (a === "issue" && b === "view") {
				const n = Number(args[2]);
				const i = issues[n];
				if (!i) return fail(opts.gitea ? `forge: GET /x: HTTP 404: {}` : `GraphQL: Could not resolve to an issue or pull request with the number of ${n}.`);
				const url = `https://${opts.gitea ? repo : `github.com/${repo}`}/${i.pr ? "pull" : "issues"}/${n}`;
				return ok({ title: i.title, state: i.state ?? "OPEN", labels: labelled(i.labels), url });
			}
			if (a === "issue" && b === "edit") {
				assert.equal(flag("--repo"), repo);
				const i = issues[Number(args[2])];
				const add = args.includes("--add-label");
				const name = flag(add ? "--add-label" : "--remove-label");
				if (!fake.repoLabels.has(name)) return fail(`failed to update: '${name}' not found`);
				i.labels = (i.labels ?? []).filter((l) => l !== name);
				if (add) i.labels.push(name);
				fake.writes.push(`${add ? "add" : "remove"} ${name} #${args[2]}`);
				return ok("");
			}
			if (a === "issue" && b === "list") {
				assert.ok(opts.gitea);
				return ok(
					Object.entries(issues)
						.filter(([, i]) => (i.state ?? "OPEN") === "OPEN")
						.map(([n, i]) => ({
							number: Number(n),
							title: i.title,
							createdAt: i.created ?? "2026-01-01T00:00:00Z",
							labels: labelled(i.labels),
							blockedBy: { nodes: (i.blockedBy ?? []).map((state) => ({ state })) },
						})),
				);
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
			for (const placeholder of ["owner={owner}", "name={repo}"])
				if (args.includes(placeholder)) assert.equal(args[args.indexOf(placeholder) - 1], "-F", "gh fills it in only there");
			const data = (d: unknown) => ok(args.includes("--slurp") ? [{ data: d }] : { data: d });
			const boards = opts.board === false ? [] : [
				{ id: "OLD", closed: true },
				{ id: "P", closed: false, field: { id: "F-status", options: ["Todo", opts.working ?? "In Progress", "Done"].map((name) => ({ id: `O-${name}`, name })) } },
			];
			const items = (n: number, i: FakeIssue) => (i.item ? [{ id: `I-${n}`, project: { id: "P" }, fieldValueByName: i.priority ? { name: i.priority } : null }] : []);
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
			if (q.includes("issues(first")) {
				const nodes = Object.entries(issues)
					.filter(([, i]) => (i.state ?? "OPEN") === "OPEN")
					.map(([n, i]) => ({
						number: Number(n),
						title: i.title,
						createdAt: i.created ?? "2026-01-01T00:00:00Z",
						labels: { nodes: labelled(i.labels) },
						issueFieldValues: { nodes: i.own ? [{ name: i.own, field: { name: "Priority" } }] : [] },
						blockedBy: { nodes: (i.blockedBy ?? []).map((state) => ({ state })) },
						projectItems: { nodes: items(Number(n), i) },
					}));
				return data({ repository: { projectsV2: { nodes: boards }, issues: { pageInfo: { hasNextPage: false }, nodes } } });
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
	branch?: string;
	mode?: string;
	hasUI?: boolean;
	pid?: number;
	host?: string;
	agent?: string;
	/** herdr's agent name of this pane. */
	agentName?: string;
	pick?: (options: string[]) => string | undefined;
}

/** A Pi session with task-name and work loaded, as the package loads them. */
function session(opts: Opts) {
	process.env.HERDR_ENV = "1";
	process.env.HERDR_PANE_ID = "w1:p1";
	process.env.HERDR_TAB_ID = "w1:t1";
	const state = opts.state ?? stateDir();
	const handlers: Record<string, ((event: any, ctx: any) => unknown)[]> = {};
	const listeners: Record<string, ((data: unknown) => void)[]> = {};
	const commands: Record<string, (args: string, ctx: any) => Promise<void>> = {};
	const entries: any[] = opts.entries ?? [];
	const notes: string[] = [];
	const offered: string[][] = [];
	const tab = { label: "shell" };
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
		registerCommand: (command: string, def: any) => (commands[command] = def.handler),
		exec: async (cmd: string, args: string[]) => {
			const out = (stdout: string) => ({ code: 0, stdout, stderr: "" });
			if (cmd === "git") return out(`${opts.branch ?? "main"}\n`);
			if (cmd === "herdr") {
				const line = args.join(" ");
				const agents = opts.agentName ? [{ pane_id: "w1:p1", name: opts.agentName }] : [];
				if (line === "agent list") return out(JSON.stringify({ result: { agents } }));
				if (line === "pane current") return out(JSON.stringify({ result: { pane: { pane_id: "w1:p1", tab_id: "w1:t1" } } }));
				if (line.startsWith("tab rename")) tab.label = args[3];
				return out("");
			}
			assert.equal(cmd, FORGE);
			return opts.gh.answer(args);
		},
		getSessionName: () => name,
		setSessionName: (n: string) => {
			name = n;
			void emit("session_info_changed", { name: n });
		},
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
	};
	const ctx = {
		hasUI: opts.hasUI ?? true,
		mode: opts.mode ?? "tui",
		cwd: os.tmpdir(),
		model: undefined,
		ui: {
			notify: (message: string) => notes.push(message),
			select: async (_title: string, options: string[]) => (offered.push(options), opts.pick?.(options)),
			onTerminalInput: () => () => {},
			getEditorText: () => "",
		},
		sessionManager: { getEntries: () => entries },
	};
	taskName(pi as never);
	work(pi as never, {
		env: { XDG_STATE_HOME: state, PI_CODING_AGENT_DIR: opts.agent ?? AGENT },
		host: opts.host ?? HOST,
		pid: opts.pid ?? process.pid,
		shutdownMs: 50,
	});
	const settle = () => new Promise((r) => setTimeout(r, 60));
	const records = () => {
		try {
			return fs.readdirSync(path.join(state, "pibbi", "work"));
		} catch {
			return [];
		}
	};
	return {
		state,
		entries,
		notes,
		offered,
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
		async work(args: string) {
			await commands.work(args, ctx);
			await settle();
		},
		async stop(reason = "quit") {
			await emit("session_shutdown", { reason });
			await settle();
		},
	};
}

const tiles = (more: Partial<FakeIssue> = {}) => ({ 5: { title: "Map tiles load slowly", ...more } });

/** A state directory holding what a session of this machine left. */
function leftover(record: Record<string, unknown> = {}) {
	const state = stateDir();
	fs.mkdirSync(path.join(state, "pibbi", "work"), { recursive: true });
	const full = { pid: 4_194_000, started: "1", host: HOST, repo: "o/r", issue: 5, label: ON, ...record };
	fs.writeFileSync(path.join(state, "pibbi", "work", `${full.pid}-o_r-${full.issue}.json`), JSON.stringify(full));
	return state;
}
const liveRecord = { pid: process.pid, started: startedAt(process.pid) };

test("/work sets the machine label and Status, adds the issue to the board and names the tab", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.work("5");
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
		await s.work("5");
		assert.deepEqual(gh.issues[5].labels, [label]);
		assert.ok(!gh.writes.includes(`label ${label}`), "an existing label is not created again");
	}
});

test("the working status is Doing where the board calls it that, and a repo without a board only gets the label", async () => {
	const doing = forge(tiles({ item: {} }), { working: "Doing" });
	const a = session({ gh: doing });
	await a.start();
	await a.work("#5");
	assert.equal(doing.issues[5].item!.status, "Doing");

	const bare = forge(tiles(), { board: false });
	const b = session({ gh: bare });
	await b.start();
	await b.work("5");
	assert.deepEqual(bare.issues[5].labels, [ON]);
	assert.equal(bare.issues[5].item, undefined);
	assert.deepEqual(b.notes, []);
});

test("on Gitea /work creates the label and leaves the board alone", async () => {
	const gh = forge(tiles(), { gitea: true });
	const s = session({ gh });
	await s.start();
	await s.work("5");
	await s.stop();
	assert.deepEqual(gh.writes, [`label ${ON}`, `add ${ON} #5`, `remove ${ON} #5`]);
	assert.deepEqual(s.notes, []);
});

test("closing the session removes the label and keeps Status", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.work("5");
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
	await a.work("5");
	// Another live process of this machine: the parent stands for it.
	const b = session({ gh, state, pid: process.ppid });
	await b.start();
	await b.work("5");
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
	await s.work("5");
	const answer = gh.answer;
	gh.answer = async (args) => {
		const done = await answer(args);
		if (args.includes("--remove-label"))
			fs.writeFileSync(path.join(s.state, "pibbi", "work", "other.json"), JSON.stringify({ pid: process.ppid, started: startedAt(process.ppid), host: HOST, repo: "o/r", issue: 5, label: ON }));
		return done;
	};
	await s.stop();
	assert.deepEqual(gh.issues[5].labels, [ON]);
});

test("a reload keeps the label, and a resume after a close puts it back without touching Status", async () => {
	const gh = forge(tiles());
	const s = session({ gh });
	await s.start();
	await s.work("5");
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

test("/work on another issue removes the label from the one it leaves", async () => {
	const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
	const s = session({ gh });
	await s.start();
	await s.work("5");
	await s.work("6");
	assert.deepEqual(gh.issues[5].labels, []);
	assert.deepEqual(gh.issues[6].labels, [ON]);
	assert.equal(s.tab.label, "#6 Zoom");
	assert.equal(s.records().length, 1);
});

test("the tab keeps the issue's number through a /name, a prompt and a named herdr agent", async () => {
	const gh = forge(tiles());
	const s = session({ gh, agentName: "mine" });
	await s.start();
	await s.work("5");
	assert.equal(s.tab.label, "#5 Map tiles");
	await s.emit("input", { text: "now something else", source: "interactive" });
	s.rename("#5 Map tiles");
	await s.settle();
	assert.equal(s.tab.label, "#5 Map tiles");

	const named = [{ type: "custom", customType: "pibbi-task-name", data: { manual: true, name: "fix #12 zoom now" } }];
	const t = session({ gh: forge(tiles()), entries: named });
	t.rename("fix #12 zoom now");
	await t.start();
	await t.work("5");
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
	fs.writeFileSync(path.join(state, "pibbi", "work", "live.json"), JSON.stringify({ ...liveRecord, host: HOST, repo: "o/r", issue: 5, label: ON }));
	fs.writeFileSync(path.join(state, "pibbi", "work", "broken.json"), "{");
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

test("a session on an issue's branch links itself; a closed, unknown or pull request number does not", async () => {
	const gh = forge(tiles());
	const s = session({ gh, branch: "5-map-tiles" });
	await s.start();
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(gh.issues[5].item!.status, "In Progress");
	for (const branch of ["spec/5-map-tiles", "feat/5-map-tiles"]) {
		const typed = forge(tiles());
		await session({ gh: typed, branch }).start();
		assert.deepEqual(typed.issues[5].labels, [ON], branch);
	}
	assert.equal(s.tab.label, "#5 Map tiles");

	for (const [branch, more] of [["5-x", { state: "CLOSED" }], ["5-x", { pr: true }], ["99-gone", {}], ["main", {}], ["fix/prod-triage-5", {}], ["a/b/5-x", {}]] as const) {
		const fake = forge(tiles(more));
		const other = session({ gh: fake, branch });
		await other.start();
		assert.deepEqual(fake.writes, [], branch);
		assert.deepEqual(other.notes, [], branch);
		assert.equal(other.getName(), undefined, branch);
	}
});

test("/work warns about another machine's label, not about a leftover of its own", async () => {
	const elsewhere = forge(tiles({ labels: ["on:laptop"] }));
	const a = session({ gh: elsewhere });
	await a.start();
	await a.work("5");
	assert.match(a.notes.join("\n"), /on:laptop/);

	const stale = forge(tiles({ labels: [ON] }), { labels: [ON] });
	const b = session({ gh: stale });
	await b.start();
	await b.work("5");
	assert.deepEqual(b.notes, []);
});

test("/work alone offers open issues by the project's Priority, then oldest, without blocked and marked ones", async () => {
	const gh = forge({
		1: { title: "none" },
		2: { title: "low", priority: "Low", item: {} },
		3: { title: "high, new", priority: "High", item: {}, created: "2026-03-01T00:00:00Z" },
		4: { title: "high, old", own: "High", priority: "Low", item: {}, created: "2026-02-01T00:00:00Z" },
		5: { title: "blocked", priority: "Urgent", item: {}, blockedBy: ["OPEN"] },
		6: { title: "unblocked", priority: "Urgent", item: {}, blockedBy: ["CLOSED"] },
		7: { title: "taken", priority: "Urgent", item: {}, labels: ["on:laptop"] },
		9: { title: "closed", priority: "Urgent", state: "CLOSED" },
	});
	const s = session({ gh, pick: (options) => options[0] });
	await s.start();
	await s.work("");
	assert.deepEqual(s.offered[0].map((o) => Number(/^#(\d+)/.exec(o)![1])), [6, 4, 3, 2, 1]);
	assert.equal(s.offered[0][0], "#6 [Urgent] unblocked");
	assert.deepEqual(gh.issues[6].labels, [ON]);
	assert.deepEqual(gh.writes.filter((w) => !/#6|label/.test(w)), []);
});

test("on Gitea Priority is read from the priority labels", async () => {
	const gh = forge(
		{
			1: { title: "none", labels: ["bug"] },
			2: { title: "medium", labels: ["priority:medium"] },
			3: { title: "urgent", labels: ["Priority:Urgent"] },
			4: { title: "blocked", labels: ["priority:urgent"], blockedBy: ["OPEN"] },
			5: { title: "taken", labels: ["on:laptop"] },
		},
		{ gitea: true },
	);
	const s = session({ gh });
	await s.start();
	await s.work("");
	assert.deepEqual(s.offered[0], ["#3 [Urgent] urgent", "#2 [Medium] medium", "#1 none"]);
	assert.deepEqual(gh.writes, [], "nothing was picked");
});

test("/work says when nothing is free, the list cannot be read, or its argument is no number", async () => {
	const none = session({ gh: forge({}) });
	await none.work("");
	await none.work("tiles");
	assert.match(none.notes[0], /no open issue/);
	assert.match(none.notes[1], /issue number/);

	const gh = forge(tiles());
	gh.down = true;
	const s = session({ gh });
	await s.work("");
	assert.match(s.notes[0], /could not be read/);

	const closed = forge(tiles({ state: "CLOSED" }));
	const t = session({ gh: closed });
	await t.start();
	await t.work("5");
	assert.match(t.notes[0], /not an open issue/);
	assert.deepEqual(closed.writes, []);
});

test("subagents and print mode never read or write the forge", async () => {
	for (const opts of [{ hasUI: false }, { mode: "print" }, { mode: "json" }, { mode: "rpc" }]) {
		const gh = forge(tiles({ labels: [ON] }));
		gh.answer = async () => assert.fail("the forge was called");
		const s = session({ gh, branch: "5-map-tiles", state: leftover(), ...opts });
		await s.start();
		await s.work("5");
		await s.work("");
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
	await s.work("5");
	assert.equal(s.tab.label, "#5");
	assert.equal(s.notes.length, 1);
	assert.match(s.notes[0], /#5 not updated/);
	assert.doesNotMatch(s.notes[0], /\n/);
	await s.stop();

	const stillDown = session({ gh, state: s.state, entries: s.entries, branch: "5-x" });
	await stillDown.start();
	assert.equal(stillDown.tab.label, "#5");
	const offline = session({ gh, branch: "5-x" });
	await offline.start();
	assert.deepEqual(offline.notes, [], "a branch link needs the forge, and says nothing without it");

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
	await s.work("5");
	assert.deepEqual(gh.issues[5].labels, [ON]);
	assert.equal(s.notes.length, 1);
});

test("a label that cannot be removed from the issue left behind is kept for later", async () => {
	const gh = forge({ ...tiles(), 6: { title: "Zoom" } });
	const s = session({ gh });
	await s.start();
	await s.work("5");
	gh.broken = /--remove-label/;
	await s.work("6");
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
	const s = session({ gh, branch: "5-map-tiles" });
	await s.start();
	await s.work("5");
	await s.stop();
	release();
	await s.settle();
	assert.deepEqual(gh.writes, [], "nothing is written for a closed session");
});
