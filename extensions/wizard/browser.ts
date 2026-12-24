/**
 * The wizard's own browser, driven with `agent-browser` on a profile in the wizard's state directory, which only the
 * user can read. {@link signIn} opens it as a window for the user to sign in and, once the sign is seen, relaunches it
 * headless with what the window had; the sign is no proof of a sign-in; the agent's commands reach it through {@link browserEnv}. {@link removeBrowser} ends it with its profile.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkLength, refuseMasterPassword } from "./plan.ts";

type Exec = ExtensionAPI["exec"];

export interface Signin {
	url: string;
	/** The sign to wait for: a text on the page, or what the address starts with. */
	text?: string;
	address?: string;
	/** What the user does in their own browser, should the hidden one be of no use. */
	clicks: string[];
}

/** An address sign seen this soon after the page is open was there before the user could have signed in. */
const AT_ONCE_MS = 2000;
/** How long a headless page gets to send a lost sign-in elsewhere before its address counts. */
const SETTLE_MS = 2000;
const PASSWORD_SHOWN = `[...document.querySelectorAll("input[type=password]")].some((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))`;
/** What {@link signIn} returns then: the agent takes another sign, and nothing is handed to the user. */
export const UNPROVEN = "the address already matched as the window opened, before the user can have signed in, so it proves nothing";

const HIDDEN = "w";
/** Looks at the window without opening it anew once the user has closed it, as any command of its own session would. */
const PROBE = "probe";

const profileOf = (dir: string) => join(dir, "browser");
const configOf = (dir: string) => join(profileOf(dir), "agent-browser.json");
// short: it is part of the daemon's socket path
const namespaceOf = (dir: string) => `wz-${createHash("sha256").update(dir).digest("hex").slice(0, 10)}`;
const flags = (dir: string, session: string) => ["--namespace", namespaceOf(dir), "--session", session, "--config", configOf(dir), "--no-auto-connect"];
const launch = (dir: string, headed: boolean) => [...flags(dir, HIDDEN), "--profile", profileOf(dir), "--headed", `${headed}`, "--idle-timeout", "0"];

/** Whether the wizard of `dir` has a profile; a symlink in its place is none. */
function hasProfile(dir: string): boolean {
	try {
		return lstatSync(profileOf(dir)).isDirectory();
	} catch {
		return false;
	}
}

/** The environment of a command of the wizard of `dir`: with a profile, `agent-browser` drives its hidden browser. */
export function browserEnv(dir: string): Record<string, string> | undefined {
	if (!hasProfile(dir)) return undefined;
	return {
		AGENT_BROWSER_NAMESPACE: namespaceOf(dir),
		AGENT_BROWSER_SESSION: HIDDEN,
		AGENT_BROWSER_CONFIG: configOf(dir),
		AGENT_BROWSER_PROFILE: profileOf(dir),
		AGENT_BROWSER_HEADED: "false",
		AGENT_BROWSER_IDLE_TIMEOUT_MS: "0",
	};
}

/** The pid of the browser that runs on the profile: the one its lock names, if that process still is it. */
function chromeOf(dir: string): number | undefined {
	try {
		const pid = Number(readlinkSync(join(profileOf(dir), "SingletonLock")).split("-").at(-1));
		if (!(pid > 1)) return undefined;
		const args = execFileSync("ps", ["-ww", "-o", "args=", "-p", `${pid}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		return `${args.trim()} `.includes(`--user-data-dir=${profileOf(dir)} `) ? pid : undefined;
	} catch {
		return undefined;
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** This process's environment without its `agent-browser` settings: they beat the flags, and can point at the user's own Chrome. */
export const withoutBrowserSettings = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_BROWSER_")));

/** Runs `agent-browser` without them; `exec` takes no environment, so `env` removes them. */
function cli(exec: Exec, args: string[], timeout: number) {
	const kept = withoutBrowserSettings();
	const unset = Object.keys(process.env).filter((name) => !(name in kept)).flatMap((name) => ["-u", name]);
	return unset.length ? exec("env", [...unset, "agent-browser", ...args], { timeout }) : exec("agent-browser", args, { timeout });
}

async function run(exec: Exec, args: string[]): Promise<any> {
	const r = await cli(exec, ["--json", ...args], 60000);
	const reply = r.code === 0 ? JSON.parse(r.stdout) : undefined;
	if (!reply?.success) throw new Error("agent-browser failed");
	return reply.data;
}

/** Ends the browser of `session`, and whatever still runs on the profile. */
async function end(exec: Exec, dir: string, session: string): Promise<void> {
	await run(exec, [...flags(dir, session), "close"]).catch(() => {});
	if (session !== HIDDEN) return;
	for (const signal of ["SIGTERM", "SIGKILL"] as const) {
		const pid = chromeOf(dir);
		if (!pid) return;
		try {
			process.kill(pid, signal);
		} catch {
			return; // gone meanwhile
		}
		for (let n = 0; n < 30 && chromeOf(dir); n++) await sleep(100);
	}
}

export async function removeBrowser(exec: Exec, dir: string): Promise<void> {
	if (!hasProfile(dir)) return;
	await end(exec, dir, PROBE);
	await end(exec, dir, HIDDEN);
	rmSync(profileOf(dir), { recursive: true, force: true, maxRetries: 3 });
}

const web = (url: string, where: string) => {
	if (/\s/.test(url) || !/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new Error(`${where} must be an http or https address`);
};

/** Throws unless `signin` can be run and, failing that, shown as a card. */
export function checkSignin({ url, text, address, clicks }: Signin): void {
	web(url, "signin url");
	if (!text?.trim() === !address?.trim()) throw new Error("signin takes one sign to wait for: text or address");
	if (address) {
		web(address, "signin address");
		if ([url, new URL(url).href].some((page) => page.startsWith(address))) throw new Error("signin address is one the url itself starts with, so it proves no sign-in: give text, or a narrower address");
	}
	if (!clicks.length || clicks.length > 4) throw new Error("signin clicks: one to four lines of what the user does, should the hidden browser be of no use");
	for (const click of clicks) checkLength(click.trim(), "click", "signin click");
	for (const value of [url, text, address, ...clicks]) if (value) refuseMasterPassword(value, "signin");
}

export async function hasBrowserCli(exec: Exec): Promise<boolean> {
	return (await cli(exec, ["--version"], 15000).catch(() => undefined))?.code === 0;
}

/** Whether the page the browser of `session` shows has the sign. */
async function signed(exec: Exec, session: string[], { text, address }: Signin): Promise<boolean> {
	if (text) return (await run(exec, [...session, "eval", `!!document.body?.innerText.includes(${JSON.stringify(text)})`])).result === true;
	const { tabs } = await run(exec, [...session, "tab", "list"]);
	return (tabs as { url: string }[]).some((tab) => tab.url.startsWith(address!));
}

/** Whether the hidden browser still shows the sign. An address may be answered by a login page, so it must show no password field. */
async function stillSigned(exec: Exec, session: string[], signin: Signin): Promise<boolean> {
	if (!(await signed(exec, session, signin))) return false;
	return !!signin.text || (await run(exec, [...session, "eval", PASSWORD_SHOWN])).result === false;
}

/**
 * Opens the sign-in window, waits for the sign and leaves a hidden browser with what the window had. `halted` says why to give up.
 * Returns why it did not work, after which no window is left and the hidden browser is as it was.
 */
export async function signIn(exec: Exec, dir: string, signin: Signin, seconds: number, halted: () => string | undefined): Promise<string | undefined> {
	const profile = profileOf(dir);
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	chmodSync(profile, 0o700);
	writeFileSync(configOf(dir), "{}\n");
	// a profile keeps no session cookie over a relaunch: a saved state carries them, and is removed at once
	const state = join(profile, "state.json");
	const hidden = launch(dir, false);
	const window = launch(dir, true);
	const probe = flags(dir, PROBE);
	const restore = async () => {
		await run(exec, [...hidden, "open", "about:blank"]);
		await run(exec, [...hidden, "state", "load", state]);
	};
	/** A hidden browser ran already: it is put back should this fail. */
	let prior = false;
	let why: string | undefined = "the browser failed";
	try {
		if (chromeOf(dir)) {
			await run(exec, [...hidden, "state", "save", state]);
			prior = true;
			await end(exec, dir, HIDDEN);
		}
		await run(exec, [...window, "open", "about:blank"]);
		if (prior) await run(exec, [...window, "state", "load", state]);
		why = "the page could not be opened";
		await run(exec, [...window, "open", signin.url]);
		why = "the browser failed";
		const { cdpUrl } = await run(exec, [...window, "get", "cdp-url"]);
		const attached = [...probe, "--cdp", cdpUrl as string];
		const opened = Date.now();
		const deadline = opened + seconds * 1000;
		/** A look has answered: the first one sees the page as it opened, however long it took. */
		let looked = false;
		for (;;) {
			why = halted();
			if (why) return why;
			// a page that is loading answers nothing
			const asked = Date.now();
			const seen = await signed(exec, attached, signin).catch(() => undefined);
			if (seen) {
				if (signin.address && (!looked || asked - opened < AT_ONCE_MS)) return (why = UNPROVEN);
				break;
			}
			looked ||= seen === false;
			why = !chromeOf(dir) ? "the window was closed" : Date.now() >= deadline ? `the sign of a sign-in was not seen within ${seconds}s` : undefined;
			if (why) return why;
			await sleep(500);
		}
		why = "the browser failed";
		// the address may carry a one-time code
		const seen = signin.address ?? String((await run(exec, [...attached, "eval", "location.href"])).result).replace(/[?#].*$/, "");
		await run(exec, [...window, "state", "save", state]);
		await end(exec, dir, PROBE);
		await end(exec, dir, HIDDEN);
		why = "the sign-in did not survive the change to a hidden browser";
		await restore();
		await run(exec, [...hidden, "open", seen]);
		if (signin.address) await sleep(SETTLE_MS);
		for (let n = 0; n < 10; n++) {
			if (await stillSigned(exec, hidden, signin).catch(() => false)) return (why = undefined);
			await sleep(500);
		}
		return why;
	} catch {
		return why;
	} finally {
		if (why) {
			await end(exec, dir, PROBE);
			await end(exec, dir, HIDDEN);
			if (prior) await restore().catch(() => end(exec, dir, HIDDEN));
		}
		rmSync(state, { force: true });
	}
}
