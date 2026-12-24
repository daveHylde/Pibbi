/**
 * `wizard_run` with `signin`: the window on the user's Go, the hidden browser on the same profile, and that profile
 * gone with the wizard. The browser CLI is faked as the real one behaved (agent-browser 0.45.1): a profile keeps no
 * session cookie over a relaunch, only a saved state does, and a command after the window was closed opens it again.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import wizard from "../extensions/wizard/index.ts";
import { startedAt } from "../extensions/wizard/plan.ts";
import { ASK_USER_OPEN_EVENT, type AskUserOpenRequest } from "../vendor/rpiv-ask-user-question/open-request.ts";
import { tmpDir } from "./sandbox.ts";

const PAGE = "https://app.example.com/login";
const INSIDE = "https://app.example.com/dashboard?code=SECRETCODE";

type Reply = string | { choice: string; note: string } | undefined;
type Card = { question: string; options: { label: string }[] };

interface Opts {
	root?: string;
	session?: string;
	/** What the user does in the window: signs in, closes it, or nothing. */
	user?: "signs" | "closes" | "waits";
	/** How long they take over it, in milliseconds. */
	after?: number;
	/** The address the page is at as soon as it is open, signed in or not: the login page redirects there. */
	redirect?: string;
	/** Where the user's part in the window ends up, when not {@link INSIDE}. */
	inside?: string;
	/** The pages answer no look for this long after the window opened one, in milliseconds. */
	blind?: number;
	/** The sign-in does not survive the change to headless. */
	lost?: boolean;
	noCli?: boolean;
	/** The window cannot open the page. */
	refused?: boolean;
	/** Headless, a script of the page sends it back to the login page a moment after it is open. */
	bounce?: boolean;
	/** Headless, the page at the address is a login form. */
	loginForm?: boolean;
	/** Which look at the pages is slow, counted from the first, and by how many milliseconds. */
	slow?: { look: number; ms: number };
	/** What the shell of a pane has in its environment, as herdr starts it with its own. */
	paneShell?: Record<string, string>;
}

interface Browser {
	headed: boolean;
	profile: string;
	url: string;
	/** The sites it holds a session cookie for. */
	cookies: Set<string>;
	chrome: ChildProcess;
	/** When it last opened a page. */
	opened?: number;
}

/** A live process that looks like Chrome on `profile`, named by the lock file Chrome leaves in it. */
function fakeChrome(profile: string): ChildProcess {
	const child = spawn("bash", ["-c", "sleep 30; true", "chrome", `--user-data-dir=${profile}`], { stdio: "ignore" });
	child.unref();
	const deadline = Date.now() + 5000;
	while (!readFileSync(`/proc/${child.pid}/cmdline`, "utf8")) if (Date.now() > deadline) throw new Error("the fake chrome shows no command line");
	rmSync(join(profile, "SingletonLock"), { force: true });
	symlinkSync(`${hostname()}-${child.pid}`, join(profile, "SingletonLock"));
	return child;
}

const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null && !!startedAt(child.pid!) && !/\) Z /.test(readFileSync(`/proc/${child.pid}/stat`, "utf8"));

function fakeBrowser(opts: Opts) {
	const sessions = new Map<string, Browser>();
	/** Every browser ever launched. */
	const launched: Browser[] = [];
	const reply = (data: object) => ({ code: 0, stdout: JSON.stringify({ success: true, data }), stderr: "" });
	const failed = (stderr: string) => ({ code: 1, stdout: "", stderr });
	const signedIn = (b: Browser) => b.cookies.has(new URL(b.url).host) && !(opts.lost && !b.headed);
	const run = (args: string[]) => {
		if (opts.noCli) return failed("agent-browser: command not found");
		if (args[0] === "--version") return { code: 0, stdout: "agent-browser 0.45.1", stderr: "" };
		const flags: Record<string, string> = {};
		const words: string[] = [];
		for (let i = 0; i < args.length; i++) {
			if (args[i] === "--json" || args[i] === "--no-auto-connect") continue;
			if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
			else words.push(args[i]);
		}
		const [command, a, b] = words;
		const name = `${flags.namespace}/${flags.session}`;
		let browser = sessions.get(name);
		if (flags.cdp) {
			browser = [...sessions.values()].find((s) => `ws://${s.chrome.pid}` === flags.cdp);
			if (!browser) return failed("CDP connection failed");
		}
		if (command === "close") {
			browser?.chrome.kill("SIGKILL");
			sessions.delete(name);
			return reply({});
		}
		if (command === "get" && a === "cdp-url") return browser ? reply({ cdpUrl: `ws://${browser.chrome.pid}` }) : failed("Browser not launched");
		// any other command launches a browser that is not there
		if (!browser) {
			const profile = flags.profile;
			mkdirSync(profile, { recursive: true });
			browser = { headed: flags.headed === "true", profile, url: "about:blank", cookies: new Set(), chrome: fakeChrome(profile) };
			sessions.set(name, browser);
			launched.push(browser);
		}
		if (command === "open") {
			if (opts.refused && a !== "about:blank") return failed("Navigation failed: net::ERR_BLOCKED_BY_CLIENT");
			browser.url = a;
			browser.opened = Date.now();
			if (browser.headed && a !== "about:blank") {
				const window = browser;
				const at = new URL(a).host;
				setTimeout(() => {
					if (opts.user === "closes") {
						window.chrome.kill("SIGKILL");
						sessions.delete(name);
					} else if ((opts.user ?? "signs") === "signs") {
						window.cookies.add(at);
						window.url = (opts.inside ?? INSIDE).replace("app.example.com", at);
					}
				}, opts.after ?? 50);
			}
			return reply({});
		}
		if (command === "state") {
			if (a === "save") writeFileSync(b, JSON.stringify([...browser.cookies]));
			else for (const host of JSON.parse(readFileSync(b, "utf8")) as string[]) browser.cookies.add(host);
			return reply({});
		}
		if (command === "eval") {
			if (a === "location.href") return reply({ result: browser.url });
			if (a.includes("password")) return reply({ result: !!opts.loginForm && !browser.headed });
			return reply({ result: signedIn(browser) });
		}
		if (command === "tab" && opts.blind && Date.now() - browser.opened! < opts.blind) return failed("the page is loading");
		if (command === "tab" && opts.bounce && !browser.headed && Date.now() - browser.opened! > 300) return reply({ tabs: [{ url: PAGE }] });
		if (command === "tab") return reply({ tabs: [{ url: opts.redirect ?? (signedIn(browser) ? browser.url : PAGE) }] });
		return failed(`unknown command ${words.join(" ")}`);
	};
	const only = () => [...sessions.values()];
	return { run, sessions, launched, running: only };
}

function load(opts: Opts = {}) {
	const root = opts.root ?? tmpDir("signin-state-");
	const xdg = tmpDir("signin-xdg-");
	const env = { PIBBI_WIZARD_STATE: root, HERDR_PANE_ID: "w1:p0", PI_CODING_AGENT_DIR: tmpDir("signin-agent-"), XDG_STATE_HOME: xdg };
	const tools = new Map<string, any>();
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const browser = fakeBrowser(opts);
	const cards: string[] = [];
	const pages: string[] = [];
	const cli: string[][] = [];
	const blocked: boolean[] = [];
	/** The browser settings of this process that a call of the CLI saw. */
	const inherited: string[] = [];
	let looks = 0;
	const pi = {
		getActiveTools: () => [] as string[],
		setActiveTools: () => {},
		events: {
			on: () => {},
			emit: (n: string, e: any) => {
				if (n === "herdr:blocked") blocked.push(e.active);
				if (n === ASK_USER_OPEN_EVENT) e.result = answer(e);
			},
		},
		registerTool: (t: any) => tools.set(t.name, t),
		registerCommand: () => {},
		on: (n: string, h: (e: unknown, ctx: unknown) => unknown) => handlers.set(n, h),
		sendUserMessage: () => {},
		exec: async (command: string, args: string[]) => {
			const seen = { ...process.env };
			if (command === "env") {
				for (; args[0] === "-u"; args = args.slice(2)) delete seen[args[1]];
				[command, ...args] = args;
			}
			if (command === "agent-browser") {
				cli.push(args);
				inherited.push(...Object.keys(seen).filter((name) => name.startsWith("AGENT_BROWSER_")));
				if (args.includes("tab") && ++looks === opts.slow?.look) await new Promise((r) => setTimeout(r, opts.slow!.ms));
				return browser.run(args);
			}
			if (command === "sh") pages.push(args.at(-1)!);
			// a pane's command runs to its end at once, without a terminal
			if (command === "herdr" && args[1] === "split") return { code: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p1" } } }), stderr: "" };
			if (command === "herdr" && args[1] === "run") spawnSync("bash", ["-c", args[3]], { env: { ...process.env, ...opts.paneShell }, stdio: "ignore" });
			return { code: 0, stdout: "", stderr: "" };
		},
	};
	wizard(pi as never, env);
	async function answer({ params, ctx }: AskUserOpenRequest) {
		const card = params.questions[0] as Card;
		cards.push(card.question);
		const reply = await (ctx as unknown as { user: (c: Card) => Reply }).user(card);
		const label = typeof reply === "string" ? reply : reply?.choice;
		if (label) assert.ok(card.options.some((o) => o.label === label), `no option ${label} on ${card.question}`);
		const answers = label ? [{ questionIndex: 0, question: card.question, kind: "option", answer: label, ...(typeof reply === "object" ? { notes: reply.note } : {}) }] : [];
		return { content: [], details: { answers, cancelled: !label } } as never;
	}
	const ctx = (user: (card: Card) => Reply = (card) => (card.options.some((o) => o.label === "Done") ? "Done" : "Go")) => ({
		cwd: "/tmp",
		user,
		hasUI: true,
		mode: "tui",
		isIdle: () => true,
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => opts.session ?? "s1" },
		executeTool: async () => ({ isError: true, result: { content: [] } }),
		ui: { notify: () => {}, setWidget: () => {} },
	});
	const call = async (name: string, params: object, c: object = ctx(), signal?: AbortSignal): Promise<string> => (await tools.get(name).execute("id", params, signal, undefined, c)).content[0].text;
	const emit = (name: string, event: object = {}) => handlers.get(name)!(event, ctx());
	return { root, xdg, env, browser, cards, pages, cli, inherited, blocked, call, ctx, emit, tools };
}

const step = (more: object = {}) => ({ id: "1", title: "Make the key", actor: "agent", intro: "We need a new key.", verify: "v", ...more });
const signin = (more: object = {}) => ({ url: PAGE, text: "Signed in as", clicks: ["Click \"Create key\""], ...more });

/** A session whose wizard runs a step. */
async function running(opts: Opts = {}, more: object = {}) {
	const s = load(opts);
	await s.call("wizard_start", { goal: "Goal" });
	await s.call("wizard_plan", { op: "set", steps: [step(more), { ...step(), id: "2" }] });
	await s.call("wizard_plan", { op: "status", id: "1", status: "running" });
	const dir = join(s.root, "goal");
	const profile = join(dir, "browser");
	const run = (params: object = {}, c?: object, signal?: AbortSignal) => s.call("wizard_run", { id: "1", signin: signin(), ...params }, c, signal);
	return { ...s, dir, profile, run };
}

/** No window and no browser is left, and nothing of the sign-in but what the profile itself keeps. */
function none(s: Awaited<ReturnType<typeof running>>) {
	assert.deepEqual(s.browser.running(), []);
	assert.ok(s.browser.launched.every((b) => !alive(b.chrome)));
	assert.ok(!existsSync(join(s.profile, "state.json")));
}

test("on Go a window opens on a profile of the wizard's own, closes once the sign is seen, and the hidden browser goes on with the sign-in", async () => {
	const s = await running();
	const said = await s.run();
	assert.deepEqual(s.cards, ["We need a new key."]);
	assert.deepEqual(s.browser.launched.map((b) => [b.headed, b.profile]), [[true, s.profile], [false, s.profile]]);
	const [window, hidden] = s.browser.launched;
	assert.ok(!alive(window.chrome), "the window is closed");
	assert.deepEqual(s.browser.running(), [hidden]);
	assert.ok(hidden.cookies.has("app.example.com"), "a session cookie is carried over");
	assert.equal(statSync(s.profile).mode & 0o777, 0o700);
	assert.ok(!existsSync(join(s.profile, "state.json")), "the saved cookies do not stay on disk");
	assert.match(said, /sign was seen/i);
	assert.doesNotMatch(said, /SECRETCODE|dashboard|Signed in as/, "nothing of the page reaches the agent");
	assert.ok(!existsSync(join(s.dir, "stage.log")), "nor the log");
	assert.deepEqual(s.blocked.slice(-2), [true, false], "herdr shows the session waiting while the window is open");

	// a later command of the step drives that browser, by its environment alone
	const env = await s.call("wizard_run", { id: "1", verify: true, command: 'echo "$AGENT_BROWSER_NAMESPACE/$AGENT_BROWSER_SESSION $AGENT_BROWSER_PROFILE $AGENT_BROWSER_HEADED $AGENT_BROWSER_IDLE_TIMEOUT_MS"; cat "$AGENT_BROWSER_CONFIG"' });
	const [name] = [...s.browser.sessions.keys()];
	assert.ok(env.includes(`${name} ${s.profile} false 0\n{}`), env);
});

test("an address is a sign too, and only the page it starts", async () => {
	// the user takes longer over it than a page takes to open
	const s = await running({ after: 2500 });
	assert.match(await s.run({ signin: signin({ text: undefined, address: "https://app.example.com/dashboard" }) }), /sign was seen/i);
	assert.equal(s.browser.launched.length, 2);
});

test("an address the page is at as the window opens proves nothing: no sign-in and no card, and the agent takes another sign", async () => {
	const s = await running({ redirect: "https://sso.example.org/login", user: "waits" });
	const said = await s.run({ signin: signin({ text: undefined, address: "https://sso.example.org/" }) });
	assert.match(said, /proves nothing[\s\S]*signin\.text[\s\S]*narrower/);
	assert.doesNotMatch(said, /sign was seen/i);
	assert.equal(s.cards.length, 1, "only the Go: the step is not handed over");
	assert.deepEqual(s.pages, []);
	assert.equal(s.browser.launched.length, 1);
	none(s);
});

for (const [which, opts] of [
	["the first look, however long it takes", { redirect: "https://sso.example.org/login", user: "waits", slow: { look: 1, ms: 2100 } }],
	["a later look that starts within the first two seconds", { slow: { look: 2, ms: 2100 } }],
] as [string, Opts][])
	test(`an address seen by ${which}, was there as the window opened`, async () => {
		const s = await running(opts);
		const address = opts.redirect ? "https://sso.example.org/" : "https://app.example.com/dashboard";
		assert.match(await s.run({ signin: signin({ text: undefined, address }) }), /proves nothing/);
		none(s);
		await s.call("wizard_plan", { op: "stop" });
	});

test("a sign seen on a page that asks for a code is not reported as a sign-in, and the agent is told to look", async () => {
	const s = await running({ inside: "https://app.example.com/dashboard/2fa", after: 2500 });
	const said = await s.run({ signin: signin({ text: undefined, address: "https://app.example.com/dashboard" }) });
	assert.doesNotMatch(said, /user signed in|browser is signed in/i);
	assert.match(said, /\blook\b[\s\S]*agent-browser/i);
});

test("a first answer that already has the address proves nothing, however late the pages answer", async () => {
	const s = await running({ redirect: "https://sso.example.org/login", user: "waits", blind: 2300 });
	assert.match(await s.run({ signin: signin({ text: undefined, address: "https://sso.example.org/" }) }), /proves nothing/);
	none(s);
	await s.call("wizard_plan", { op: "stop" });
});

test("an address that proves nothing leaves an earlier sign-in as it was", async () => {
	const opts: Opts = {};
	const s = await running(opts);
	await s.run();
	Object.assign(opts, { redirect: "https://sso.example.org/login", user: "waits" });
	assert.match(await s.run({ signin: signin({ text: undefined, address: "https://sso.example.org/" }) }), /proves nothing/);
	const [hidden, ...more] = s.browser.running();
	assert.deepEqual(more, []);
	assert.ok(!hidden.headed && hidden.cookies.has("app.example.com"));
	assert.ok(!existsSync(join(s.profile, "state.json")));
});

test("no call of the browser CLI sees a browser setting the session inherited: it would beat the wizard's own profile", async (t) => {
	// either would send the sign-in to another browser, the user's own among them
	Object.assign(process.env, { AGENT_BROWSER_CDP: "9222", AGENT_BROWSER_PROVIDER: "remote" });
	t.after(() => {
		delete process.env.AGENT_BROWSER_CDP;
		delete process.env.AGENT_BROWSER_PROVIDER;
	});
	const s = await running();
	assert.match(await s.run(), /sign was seen/i);
	await s.call("wizard_plan", { op: "stop" });
	assert.ok(s.cli.some((args) => args[0] === "--version") && s.cli.length > 3);
	assert.deepEqual(s.inherited, []);
});

test("a pane drives the hidden browser, whatever browser settings its shell has of its own", async () => {
	const s = await running({ paneShell: { AGENT_BROWSER_CDP: "9222", AGENT_BROWSER_PROVIDER: "remote" } });
	await s.run();
	const seen = join(tmpDir("signin-pane-"), "env");
	await s.call("wizard_run", { id: "1", interactive: `env | grep '^AGENT_BROWSER_' | cut -d= -f1 | LC_ALL=C sort >'${seen}'`, tell: "Look" });
	assert.deepEqual(readFileSync(seen, "utf8").trim().split("\n"), ["AGENT_BROWSER_CONFIG", "AGENT_BROWSER_HEADED", "AGENT_BROWSER_IDLE_TIMEOUT_MS", "AGENT_BROWSER_NAMESPACE", "AGENT_BROWSER_PROFILE", "AGENT_BROWSER_SESSION"]);
	await s.call("wizard_plan", { op: "stop" });
});

test("only a plain Go opens a window", async () => {
	for (const reply of ["Later", { choice: "Go", note: "wait" }, undefined] as Reply[]) {
		const s = await running();
		await s.run({}, s.ctx(() => reply));
		assert.deepEqual(s.browser.launched, [], JSON.stringify(reply));
		assert.deepEqual(s.pages, []);
	}
});

test("a sign-in takes an http page, one sign and the clicks to do it by hand", async () => {
	const s = await running();
	for (const [params, error] of [
		[{ signin: signin({ url: "file:///etc/passwd" }) }, /http or https/],
		[{ signin: signin({ url: "--headed" }) }, /http or https/],
		[{ signin: signin({ text: undefined }) }, /one sign/],
		[{ signin: signin({ address: INSIDE }) }, /one sign/],
		[{ signin: signin({ text: undefined, address: "https://app.example.com/" }) }, /url itself starts with/],
		[{ signin: signin({ url: "https://APP.example.com", text: undefined, address: "https://app.example.com/" }) }, /url itself starts with/],
		[{ signin: signin({ text: undefined, address: "javascript:1" }) }, /http or https/],
		[{ signin: signin({ clicks: [] }) }, /clicks/],
		[{ signin: signin({ text: "the master password" }) }, /master password/],
		[{ command: "true" }, /exactly one of/],
	] as const)
		await assert.rejects(() => s.run(params), error, JSON.stringify(params));
	assert.deepEqual(s.cards, []);
	assert.deepEqual(s.browser.launched, []);
});

/** The step was handed over as a normal card with the page in the user's own browser. */
function byHand(s: Awaited<ReturnType<typeof running>>, said: string, why: RegExp) {
	const [go, done] = s.cards.slice(-2);
	assert.match(go, why);
	assert.match(go, /1\. Click "Create key"/);
	assert.match(done, /1\. Click "Create key"/);
	assert.deepEqual(s.pages, [PAGE]);
	assert.match(said, /The user answered Done/);
	none(s);
}

test("a closed window leaves no browser, and the step goes on as a normal card", async () => {
	const s = await running({ user: "closes" });
	byHand(s, await s.run(), /window was closed/);
	assert.equal(s.browser.launched.length, 1, "the closed window is not opened again");
});

test("a page the hidden browser's window cannot open is a normal card", async () => {
	const s = await running({ refused: true });
	byHand(s, await s.run(), /could not be opened/);
});

test("a sign not seen in time leaves no browser, and the step goes on as a normal card", async () => {
	const s = await running({ user: "waits" });
	byHand(s, await s.run({ timeout: 0.3 }), /not seen within/);
});

test("a sign-in that does not survive the change to headless is a normal card", async () => {
	const s = await running({ lost: true });
	byHand(s, await s.run(), /sign was not there in the hidden browser/);
});

for (const [how, lost] of [["a script sends the page back to the login page", { bounce: true }], ["the address shows a login form", { loginForm: true }]] as const)
	test(`with an address sign, a sign-in is lost headless when ${how}`, async () => {
		// the user takes longer over it than a page takes to open
		const s = await running({ ...lost, after: 2500 });
		byHand(s, await s.run({ signin: signin({ text: undefined, address: "https://app.example.com/dashboard" }) }), /sign was not there in the hidden browser/);
	});

test("without the browser CLI no window is offered: a normal card", async () => {
	const s = await running({ noCli: true });
	byHand(s, await s.run(), /agent-browser is not installed/);
	assert.equal(s.cards.length, 2);
	assert.deepEqual(s.cli, [["--version"]]);
});

test("a stopped call leaves no browser", async () => {
	const s = await running({ user: "waits" });
	const stop = new AbortController();
	setTimeout(() => stop.abort(), 200);
	assert.match(await s.run({}, undefined, stop.signal), /stopped/);
	assert.equal(s.cards.length, 1);
	none(s);
});

test("a withdrawal while the window is open closes it", async () => {
	const s = await running({ user: "waits" });
	await s.call("wizard_plan", { op: "question", question: "q17" });
	setTimeout(() => {
		mkdirSync(join(s.xdg, "herr-nilsson", "mail-ids"), { recursive: true });
		writeFileSync(join(s.xdg, "herr-nilsson", "mail-ids", "withdrawn"), "q17\tboss\tnot needed\n");
	}, 200);
	assert.match(await s.run(), /withdrawn by boss/);
	assert.equal(s.cards.length, 1);
	none(s);
});

test("a second sign-in keeps the first", async () => {
	const s = await running();
	await s.run();
	await s.run({ signin: signin({ url: "https://other.example.com/login" }) });
	const [hidden] = s.browser.running();
	assert.deepEqual([...hidden.cookies].sort(), ["app.example.com", "other.example.com"]);
	assert.equal(s.browser.running().length, 1);
});

test("a second sign-in that fails leaves the first with the hidden browser", async () => {
	const opts: Opts = {};
	const s = await running(opts);
	await s.run();
	opts.user = "closes";
	await s.run({ signin: signin({ url: "https://other.example.com/login" }) });
	const [hidden] = s.browser.running();
	assert.equal(s.browser.running().length, 1);
	assert.ok(!hidden.headed && hidden.cookies.has("app.example.com"));
	assert.ok(!existsSync(join(s.profile, "state.json")));
	await s.call("wizard_plan", { op: "stop" });
});

test("the profile and its browser are gone when the wizard is done, stopped or set to Later, and when its session ends", async () => {
	const ends: [string, (s: Awaited<ReturnType<typeof running>>) => Promise<unknown>][] = [
		["stop", (s) => s.call("wizard_plan", { op: "stop" })],
		["Later", (s) => s.run({}, s.ctx(() => "Later"))],
		["done", async (s) => {
			for (const id of ["1", "2"]) {
				await s.call("wizard_plan", { op: "status", id, status: "running" });
				await s.call("wizard_plan", { op: "status", id, status: "done" });
			}
			await s.call("wizard_done", { outcome: "ok" });
		}],
		["quit", async (s) => await s.emit("session_shutdown", { reason: "quit" })],
	];
	for (const [how, end] of ends) {
		const s = await running();
		await s.run();
		const [hidden] = s.browser.running();
		await end(s);
		assert.ok(!existsSync(s.profile), how);
		assert.ok(!alive(hidden.chrome), how);
		assert.deepEqual(s.browser.running(), [], how);
	}
	const s = await running();
	await s.run();
	await s.emit("session_shutdown", { reason: "reload" });
	assert.ok(existsSync(s.profile), "a reload keeps the wizard, and its sign-in");
	assert.equal(s.browser.running().length, 1);
	await s.call("wizard_plan", { op: "stop" });
});

test("a browser whose daemon does not close it is ended by the lock in its own profile", async () => {
	const s = await running();
	await s.run();
	const [hidden] = s.browser.running();
	s.browser.sessions.clear(); // the daemon is gone, its browser is not
	await s.call("wizard_plan", { op: "stop" });
	await new Promise((r) => setTimeout(r, 100));
	assert.ok(!alive(hidden.chrome));
	assert.ok(!existsSync(s.profile));
});

test("a browser that ends by itself just before it is killed does not keep its profile", async (t) => {
	const s = await running();
	await s.run();
	const [hidden] = s.browser.running();
	s.browser.sessions.clear(); // the daemon is gone, its browser is not
	const kill = process.kill.bind(process);
	let late = 0;
	t.mock.method(process, "kill", (pid: number, signal?: string | number) => {
		if (pid !== hidden.chrome.pid || !signal) return kill(pid, signal);
		late++;
		hidden.chrome.kill("SIGKILL");
		throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
	});
	await s.call("wizard_plan", { op: "stop" });
	assert.equal(late, 1);
	assert.ok(!existsSync(s.profile));
});

/** A wizard left on disk with a profile; `owner`, if any, is written as its owner file. */
function left(root: string, slug: string, owner?: object) {
	const dir = join(root, slug);
	mkdirSync(join(dir, "browser"), { recursive: true });
	writeFileSync(join(dir, "plan.json"), '{"goal":"g","steps":[]}\n');
	if (owner) writeFileSync(join(dir, "owner"), JSON.stringify(owner));
	return join(dir, "browser");
}

test("the next session removes the profile of every wizard whose owner is gone, and never a live one's", async () => {
	const root = tmpDir("signin-state-");
	const gone = spawn("true");
	await new Promise((r) => gone.on("exit", r));
	const me = { pid: process.pid, started: startedAt(process.pid), session: "other" };
	const live = left(root, "live", me);
	const dead = left(root, "dead", { pid: gone.pid, started: "1", session: "x" });
	const reused = left(root, "reused", { ...me, started: "1" });
	const released = left(root, "released");
	const torn = left(root, "torn");
	writeFileSync(join(root, "torn", "owner"), "{");
	const finished = left(root, "finished");
	writeFileSync(join(root, "finished", "finished"), "ok\n");
	const s = load({ root });
	await s.emit("session_start");
	assert.deepEqual(
		{ live: existsSync(live), dead: existsSync(dead), reused: existsSync(reused), released: existsSync(released), torn: existsSync(torn), finished: existsSync(finished) },
		{ live: true, dead: false, reused: false, released: false, torn: true, finished: false },
	);
});

test("an owner saved without a start time is gone once its pid is", async () => {
	const root = tmpDir("signin-state-");
	const gone = spawn("true");
	await new Promise((r) => gone.on("exit", r));
	const live = left(root, "live", { pid: process.pid, session: "other" });
	const dead = left(root, "dead", { pid: gone.pid, started: "", session: "x" });
	const s = load({ root });
	await s.emit("session_start");
	assert.deepEqual({ live: existsSync(live), dead: existsSync(dead) }, { live: true, dead: false });
});

test("removing a profile follows no symlink and ends no process but its own browser", async () => {
	const root = tmpDir("signin-state-");
	const elsewhere = tmpDir("signin-precious-");
	writeFileSync(join(elsewhere, "keep"), "x");
	mkdirSync(join(root, "linked"), { recursive: true });
	writeFileSync(join(root, "linked", "plan.json"), '{"goal":"g","steps":[]}\n');
	symlinkSync(elsewhere, join(root, "linked", "browser"));
	const profile = left(root, "dead");
	// the pid in the lock was used again, by a process that is not this profile's browser
	const other = fakeChrome(tmpDir("signin-other-"));
	symlinkSync(`${hostname()}-${other.pid}`, join(profile, "SingletonLock"));
	const s = load({ root });
	await s.emit("session_start");
	assert.ok(existsSync(join(elsewhere, "keep")));
	assert.equal(readlinkSync(join(root, "linked", "browser")), elsewhere);
	assert.ok(!existsSync(profile));
	assert.ok(alive(other));
	other.kill("SIGKILL");
});
