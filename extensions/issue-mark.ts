/**
 * Starting `/implement` or `/implement-spec` on an issue links this session to it: the issue gets the label
 * `on:<machine>` and the working Status, and the herdr tab the issue's number (task-name keeps it there).
 *
 * A start is recognised where its user message reaches the agent, so it is handled once however it was typed or sent:
 * the text of Pibbi's prompt templates (`prompts/implement*.md`), which is what a typed `/implement…` becomes, a
 * `<skill name="implement…">` block, or an unexpanded `/implement…` or `/skill:implement…` at the message's start. The
 * first issue its arguments name (`123`, `#123` or an issue's URL; see ISSUE) is the one.
 *
 * `<machine>` is `pibbi.machines["<hostname>"]` in the agent settings, else the hostname up to its first dot.
 *
 * Closing the session removes the label, unless another session on this machine has the issue. Each link is a file
 * `${XDG_STATE_HOME:-~/.local/state}/pibbi/issue-mark/<pid>-<repo>-<issue>.json`, so that the next start removes what a
 * crash left.
 *
 * Only the interactive session writes: subagents and `pi -p` runs are left alone. Forge calls run in the background.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { agentDirPath, isRecord, pibbiSettings } from "./settings-file.ts";
import { startedAt } from "./wizard/plan.ts";
import { addMark, type Forge, type Issue, MARK, readIssue, removeMark, repoOf, setWorking } from "./issue-mark-lib.ts";

const FORGE = join(fileURLToPath(import.meta.url), "../../scripts/bin/forge");
const ENTRY = "pibbi-issue-mark";
/** task-name listens: it names the session and keeps the number on the herdr tab. */
const LINK_EVENT = "pibbi:issue-mark";

interface Ref {
	issue: number;
	/** Set where a URL named it: it may be another repo's than the checkout's. */
	repo?: string;
}
interface Link extends Ref {
	/** The working Status has been set. */
	status: boolean;
	/** Asked for, but the forge has not answered yet: a session reloaded or closed before then starts it over. */
	pending?: boolean;
}
interface Mark {
	pid: number;
	started: string | undefined;
	host: string;
	repo: string;
	issue: number;
	label: string;
	/** Its session is closed: the label is only waiting to be removed. */
	released?: boolean;
}

// Anchored: a message that only mentions a skill starts none. A skill's own text never holds `\n</skill>`.
const START = /^\s*(?:<skill name="(implement(?:-spec)?)"[^>]*>[\s\S]*?\n<\/skill>|\/(?:skill:)?(implement(?:-spec)?)(?=\s|$))([\s\S]*)$/;
/** The templates' first line; what follows its paragraph is the template's own text, whose numbers name no issue. */
const TEMPLATE = /^\s*Use the `(implement(?:-spec)?)` skill: read its `SKILL\.md` and follow it\. Context:((?:(?!\n\s*\n)[\s\S])*)/;
/** An issue's URL or `#123` anywhere, a plain number only first or after issue, spec or ticket: "the 2 tickets" names none. */
const ISSUE = /(https?:\/\/[^\s<>()]+?\/issues\/(\d+))(?!\w)|https?:\/\/\S+|(?:(?<![\w./-])#|^\s*|\b(?:issue|spec|ticket)\s+)(\d+)(?![\w/-]|\.\d)/gi;

/** The skill this message starts and the first issue its arguments name; undefined when it starts neither skill. */
function started(text: string): { skill: string; ref?: Ref } | undefined {
	const [, block, name, args] = START.exec(text) ?? [];
	const [, template, context] = TEMPLATE.exec(text) ?? [];
	const skill = block ?? name ?? template;
	if (!skill) return undefined;
	for (const [, url, ofUrl, bare] of (args ?? context).matchAll(ISSUE)) {
		if (url) return { skill, ref: { issue: Number(ofUrl), repo: repoOf(new URL(url)) } };
		if (bare) return { skill, ref: { issue: Number(bare) } };
	}
	return { skill };
}

export default function (pi: ExtensionAPI, { env = process.env, host = hostname(), pid = process.pid, shutdownMs = 2000 } = {}) {
	const dir = join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pibbi", "issue-mark");
	let held: Mark | undefined;
	/** The last link that is no longer pending. */
	let linked: Link | undefined;
	let closed = false;
	let queue: Promise<unknown> = Promise.resolve();

	const interactive = (ctx: ExtensionContext) => ctx.hasUI && ctx.mode === "tui";
	const forgeIn =
		({ cwd }: ExtensionContext): Forge =>
		async (args) => {
			const done = await pi.exec(FORGE, args, { cwd, timeout: 15_000 });
			if (done.code !== 0) throw new Error(done.stderr.trim().split("\n")[0] || `forge ${args[0]} ${args[1]} failed`);
			return done.stdout;
		};
	function failed(ctx: ExtensionContext, n: number, error: unknown) {
		try {
			ctx.ui.notify(`issue-mark: #${n} not updated on the forge: ${(error as Error).message.split("\n")[0]}`, "warning");
		} catch {
			// The session was reloaded or replaced meanwhile, and Pi refuses the old one's calls: the next start goes on.
		}
	}

	function label(): string {
		const short = host.split(".")[0];
		let machines: unknown;
		try {
			const file = join(agentDirPath(env.PI_CODING_AGENT_DIR), "settings.json");
			machines = pibbiSettings(JSON.parse(readFileSync(file, "utf8"))).machines;
		} catch {
			// no settings, or unreadable ones: the hostname serves
		}
		const name = isRecord(machines) ? (machines[host] ?? machines[short]) : undefined;
		return MARK + (typeof name === "string" && name.trim() ? name.trim() : short.toLowerCase());
	}

	const fileOf = (m: Mark) => join(dir, `${m.pid}-${m.repo.replaceAll("/", "_")}-${m.issue}.json`);
	const write = (m: Mark) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(fileOf(m), JSON.stringify(m));
	};
	function marks(): Mark[] {
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch {
			return [];
		}
		return names.flatMap((name) => {
			try {
				const m = JSON.parse(readFileSync(join(dir, name), "utf8")) as Mark;
				return m.host === host ? [m] : []; // a state directory shared between machines: each removes only its own
			} catch {
				return [];
			}
		});
	}
	const alive = (m: Mark) => !m.released && m.started !== undefined && startedAt(m.pid) === m.started;
	const others = (mine: Mark) =>
		marks().filter((m) => fileOf(m) !== fileOf(mine) && m.repo === mine.repo && m.issue === mine.issue && m.label === mine.label && alive(m));

	/** Removes the mark's label unless another live session of this machine has the issue, and then its file. */
	async function release(forge: Forge, mark: Mark) {
		write({ ...mark, released: true });
		if (!others(mark).length) {
			await removeMark(forge, mark.repo, mark.issue, mark.label);
			// One that linked while the label was being removed still has the issue.
			if (others(mark).length) await addMark(forge, mark.repo, mark.issue, mark.label);
		}
		rmSync(fileOf(mark), { force: true });
	}

	/** One forge job after the other, in the background; a failed one is said in one line. */
	function enqueue(ctx: ExtensionContext, n: number, job: () => Promise<void>) {
		queue = queue.then(job).catch((error) => failed(ctx, n, error));
	}

	function record(link: Link | undefined) {
		if (!link?.pending) linked = link;
		pi.appendEntry(ENTRY, link);
	}

	/** `again`: the link was made before a reload or resume, else a skill has been started on it. */
	async function link(ctx: ExtensionContext, { issue: n, repo }: Ref, again: boolean, status: boolean) {
		const forge = forgeIn(ctx);
		const announce = (title: string) => pi.events.emit(LINK_EVENT, { issue: n, title });
		let found: Issue | undefined;
		try {
			found = await readIssue(forge, n, repo);
		} catch (error) {
			if (closed) return;
			// Unreachable: the session is linked and its tab named all the same; the forge hears of it at the next start.
			if (!again) {
				announce("");
				record({ issue: n, repo, status: false });
			}
			throw error;
		}
		if (closed) return;
		if (!found?.open) {
			if (again) return;
			record(linked);
			ctx.ui.notify(`issue-mark: #${n} is not an open issue of ${repo ?? "this repo"}: not marked`, "warning");
			return;
		}
		const mine: Mark = { pid, started: startedAt(pid), host, repo: found.repo, issue: n, label: label() };
		if (held && fileOf(held) !== fileOf(mine)) {
			const left = held;
			held = undefined;
			await release(forge, left).catch((error) => failed(ctx, left.issue, error));
			if (closed) return;
		}
		if (!again) {
			announce(found.title);
			record({ issue: n, repo, status });
		}
		const there = found.labels.filter((l) => l.startsWith(MARK) && l !== mine.label);
		if (there.length) ctx.ui.notify(`issue-mark: #${n} is also marked ${there.join(", ")}`, "warning");
		write(mine);
		held = mine;
		if (others(mine).length) ctx.ui.notify(`issue-mark: another session on this machine has #${n} too`, "warning");
		await addMark(forge, mine.repo, n, mine.label);
		if (status || closed) return;
		await setWorking(forge, mine.repo, n);
		record({ issue: n, repo, status: true });
	}

	pi.on("session_start", async (_event, ctx) => {
		closed = false;
		if (!interactive(ctx)) return;
		held = marks().find((m) => m.pid === pid && alive(m)); // from before a reload
		const forge = forgeIn(ctx);
		for (const left of marks().filter((m) => !alive(m))) enqueue(ctx, left.issue, () => release(forge, left));
		const links = ctx.sessionManager.getEntries().flatMap((e) => (e.type === "custom" && e.customType === ENTRY ? [e.data as Link | undefined] : []));
		linked = links.filter((l) => !l?.pending).at(-1);
		const last = links.at(-1);
		if (!last) return;
		const { status, pending, ...ref } = last;
		if (pending) return enqueue(ctx, ref.issue, () => link(ctx, ref, false, false));
		pi.events.emit(LINK_EVENT, { issue: ref.issue }); // at once: the tab keeps its number without the forge
		enqueue(ctx, ref.issue, () => link(ctx, ref, true, status));
	});

	// Where every start arrives, however it was typed or sent. Nothing is awaited: the prompt goes on as it is.
	pi.on("message_start", (event, ctx) => {
		const { message } = event;
		if (!interactive(ctx) || message.role !== "user") return;
		const { content } = message;
		const start = started(typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join(""));
		if (!start) return;
		const { skill, ref } = start;
		if (!ref) return ctx.ui.notify(`issue-mark: /${skill} names no issue: none marked`, "info");
		record({ ...ref, status: false, pending: true });
		enqueue(ctx, ref.issue, () => link(ctx, ref, false, false));
	});

	pi.on("session_shutdown", async (event, ctx) => {
		closed = true;
		if (!interactive(ctx) || event.reason === "reload") return; // a reload keeps the label: the next instance has it
		const forge = forgeIn(ctx);
		const mine = marks().filter((m) => m.pid === pid); // one whose removal failed earlier is tried again
		// Marked at once: should the process end before the label is off, the next start removes it.
		for (const mark of mine) write({ ...mark, released: true });
		held = undefined;
		for (const mark of mine) enqueue(ctx, mark.issue, () => release(forge, mark));
		let timer: NodeJS.Timeout | undefined;
		await Promise.race([queue, new Promise((done) => (timer = setTimeout(done, shutdownMs)))]);
		clearTimeout(timer);
	});
}
