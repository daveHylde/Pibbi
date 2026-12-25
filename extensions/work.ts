/**
 * `/work`: link this session to an issue. The issue gets the label `on:<machine>` and the working Status, and the herdr
 * tab the issue's number (task-name keeps it there). `/work <n>` links, `/work` alone lists the open issues by Priority,
 * and a session on a branch `<n>-…` or `<type>/<n>-…` (`spec/12-…`) links itself.
 *
 * `<machine>` is `pibbi.machines["<hostname>"]` in the agent settings, else the hostname up to its first dot.
 *
 * Closing the session removes the label, unless another session on this machine has the issue. Each link is a file
 * `${XDG_STATE_HOME:-~/.local/state}/pibbi/work/<pid>-<repo>-<issue>.json`, so that the next start removes what a crash left.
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
import { addMark, type Forge, type Issue, MARK, openIssues, readIssue, removeMark, setWorking } from "./work-lib.ts";

const FORGE = join(fileURLToPath(import.meta.url), "../../scripts/bin/forge");
const ENTRY = "pibbi-work";
/** task-name listens: it names the session and keeps the number on the herdr tab. */
const WORK_EVENT = "pibbi:work";

interface Link {
	issue: number;
	/** The working Status has been set. */
	status: boolean;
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

export default function (pi: ExtensionAPI, { env = process.env, host = hostname(), pid = process.pid, shutdownMs = 2000 } = {}) {
	const dir = join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pibbi", "work");
	let held: Mark | undefined;
	let linked: number | undefined;
	let closed = false;
	let queue: Promise<unknown> = Promise.resolve();

	const interactive = (ctx: ExtensionContext) => ctx.hasUI && ctx.mode === "tui";
	const forgeIn =
		(ctx: ExtensionContext): Forge =>
		async (args) => {
			const done = await pi.exec(FORGE, args, { cwd: ctx.cwd, timeout: 15_000 });
			if (done.code !== 0) throw new Error(done.stderr.trim().split("\n")[0] || `forge ${args[0]} ${args[1]} failed`);
			return done.stdout;
		};
	const failed = (ctx: ExtensionContext, n: number, error: unknown) =>
		ctx.ui.notify(`work: #${n} not updated on the forge: ${(error as Error).message.split("\n")[0]}`, "warning");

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

	function record(link: Link) {
		pi.appendEntry(ENTRY, link);
	}

	/** `how`: `asked` by /work, the `branch`'s own, or `again` after a reload or resume. */
	async function link(ctx: ExtensionContext, n: number, how: "asked" | "branch" | "again", status: boolean) {
		const forge = forgeIn(ctx);
		const announce = (title?: string) => {
			linked = n;
			pi.events.emit(WORK_EVENT, { issue: n, title });
		};
		let found: Issue | undefined;
		try {
			found = await readIssue(forge, n);
		} catch (error) {
			if (how === "branch" || closed) return;
			// Unreachable: the session is linked and its tab named all the same; the forge hears of it at the next start.
			if (how === "asked") {
				announce("");
				record({ issue: n, status: false });
			}
			throw error;
		}
		if (closed) return;
		if (!found?.open) {
			if (how === "asked") ctx.ui.notify(`work: #${n} is not an open issue here`, "warning");
			return;
		}
		const mine: Mark = { pid, started: startedAt(pid), host, repo: found.repo, issue: n, label: label() };
		if (held && fileOf(held) !== fileOf(mine)) {
			const left = held;
			held = undefined;
			await release(forge, left).catch((error) => failed(ctx, left.issue, error));
			if (closed) return;
		}
		if (how !== "again") {
			announce(found.title);
			record({ issue: n, status });
			const there = found.labels.filter((l) => l.startsWith(MARK) && l !== mine.label);
			if (there.length) ctx.ui.notify(`work: #${n} is also marked ${there.join(", ")}`, "warning");
		}
		write(mine);
		held = mine;
		if (others(mine).length) ctx.ui.notify(`work: another session on this machine has #${n} too`, "warning");
		await addMark(forge, mine.repo, n, mine.label);
		if (status || closed) return;
		await setWorking(forge, mine.repo, n);
		record({ issue: n, status: true });
	}

	pi.on("session_start", async (_event, ctx) => {
		closed = false;
		held = undefined;
		linked = undefined;
		if (!interactive(ctx)) return;
		const forge = forgeIn(ctx);
		for (const left of marks().filter((m) => !alive(m))) enqueue(ctx, left.issue, () => release(forge, left));
		const last = ctx.sessionManager
			.getEntries()
			.filter((e) => e.type === "custom" && e.customType === ENTRY)
			.at(-1) as { data?: Link } | undefined;
		if (last?.data) {
			const { issue, status } = last.data;
			linked = issue;
			pi.events.emit(WORK_EVENT, { issue }); // at once: the tab keeps its number without the forge
			enqueue(ctx, issue, () => link(ctx, issue, "again", status));
			return;
		}
		enqueue(ctx, 0, async () => {
			const git = await pi.exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ctx.cwd, timeout: 5000 });
			const n = Number(/^(?:[a-z]+\/)?(\d+)-/.exec(git.stdout.trim())?.[1]);
			if (n && linked === undefined) await link(ctx, n, "branch", false);
		});
	});

	pi.registerCommand("work", {
		description: "Link this session to an issue: /work <number>, or /work to pick one by Priority",
		handler: async (args, ctx) => {
			if (!interactive(ctx)) return;
			let n = Number(/^\s*#?(\d+)\s*$/.exec(args)?.[1]);
			if (!n) {
				if (args.trim()) return ctx.ui.notify("work: /work <issue number>, or /work alone to pick one", "warning");
				let options: string[];
				try {
					options = (await openIssues(forgeIn(ctx))).map((i) => `#${i.number} ${i.priority ? `[${i.priority}] ` : ""}${i.title}`);
				} catch (error) {
					return ctx.ui.notify(`work: the issues could not be read: ${(error as Error).message}`, "warning");
				}
				if (!options.length) return ctx.ui.notify("work: no open issue is free", "info");
				const picked = await ctx.ui.select("Work on which issue?", options);
				if (!picked) return;
				n = Number(/^#(\d+)/.exec(picked)![1]);
			}
			linked = n;
			enqueue(ctx, n, () => link(ctx, n, "asked", false));
		},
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
