// What the tests of the automatic retro's script share: stats files in a temp agent dir, the models (`pi`) and `gh` faked on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { tmpDir } from "./sandbox.ts";

export const HERE = path.dirname(fileURLToPath(import.meta.url));

export const SCRIPT = path.resolve(HERE, "../scripts/retro-check.ts");
export const DAY = 24 * 60;
export const START = "2026-12-22T08:00:00Z";
export const later = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000).toISOString();
export type Line = { at?: number; session?: string; kind?: string; name?: string; detail?: string; error?: string; findings?: unknown };
export const BROKEN = { detail: "wt switch --create x", error: "error: cannot lock ref refs/heads/x Command exited with code 1" };

export function box() {
	const T = tmpDir("retro-");
	const bin = path.join(T, "bin");
	const agent = path.join(T, "agent");
	const home = path.join(T, "home");
	const board = path.join(agent, "herr-nilsson");
	const replies = path.join(T, "replies");
	for (const d of [bin, agent, board, replies, path.join(home, "repos")]) fs.mkdirSync(d, { recursive: true });
	const checkout = (dir: string, origin: string) => {
		const at = path.join(home, "repos", dir);
		spawnSync("git", ["init", "-q", at]);
		spawnSync("git", ["-C", at, "remote", "add", "origin", origin]);
		return at;
	};
	const repo = checkout("x", "git@github.com:o/x.git");
	const other = checkout("tools", "https://github.com/o/tools.git");
	checkout("vendor", "git@github.com:stranger/vendor.git");
	fs.writeFileSync(
		path.join(agent, "settings.json"),
		JSON.stringify({ pibbi: { retroRepos: ["o/x", "o/tools"], profile: "mine", profiles: { mine: { provider: "relay", model: "big" } } } }),
	);
	fs.writeFileSync(
		path.join(bin, "pi"),
		`#!/usr/bin/env bash
n=$(ls "${T}"/call-* 2>/dev/null | wc -l); n=$((n + 1))
printf '%s\\0' "$@" >"${T}/call-$n"
[ -t 0 ] || cat >"${T}/stdin-\$n"
echo "\${HERDR_PANE_ID:-none}" >"${T}/pane-$n"
[ -f "${T}/during" ] && . "${T}/during"
[ -f "${replies}/$n" ] || { echo "usage limit" >&2; exit 1; }
cat "${replies}/$n"
`,
		{ mode: 0o755 },
	);
	fs.writeFileSync(
		path.join(bin, "gh"),
		`#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${T}/gh.log"
# like GitHub, only a label that was created can be put on an issue
repo= label= prev=
for a in "$@"; do case "$prev" in -R) repo=$a ;; --label|--add-label) label=$a ;; esac; prev=$a; done
[ -z "$label" ] || [ "$1" != issue ] || [ "$2" = list ] || grep -qxF "label create $label -R $repo" "${T}/gh.log" || { echo "could not add label: '$label' not found" >&2; exit 1; }
case "$1 $2" in
  "issue list") echo '[{"number":7,"title":"An open issue about locks"}]' ;;
  "label create") ;;
  "pr list") cat "${T}/prs.json" 2>/dev/null || exit 1 ;;
  "repo view") [ -f "${T}/view-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; echo "{\\"isPrivate\\":$(grep -qxF "$3" "${T}/private" 2>/dev/null && echo true || echo false)}" ;;
  "api user") [ -f "${T}/user-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; echo o ;;
  "api user/orgs") ;;
  # forge reads an issue of GitHub over REST
  "api repos/{owner}/{repo}/issues/"*) jq -c '{node_id: "I_430", title: (.title // ""), state: (.state | ascii_downcase), labels, body, html_url: "https://github.com/o/x/issues/\\(.number // '"\${2##*/}"')"}' "${T}/view.json" ;;
  "search issues") [ -f "${T}/search-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; cat "${T}/notes.json" 2>/dev/null || echo '[]' ;;
  "issue create") [ -f "${T}/create-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; cat >"${T}/issue-body"; echo "https://github.com/o/x/issues/430" ;;
  "issue view") case "$*" in *"--json comments"*) cat "${T}/comments" 2>/dev/null; exit 0 ;; *state*) cat "${T}/view.json" ;; *) echo '{"id":"I_430"}' ;; esac ;;
  "issue edit") case "$*" in
      *--body-file*) cat >"${T}/issue-body"; jq --rawfile b "${T}/issue-body" '.body = $b | .labels += [{name: "ready-for-agent"}]' "${T}/view.json" >"${T}/view.tmp" && mv "${T}/view.tmp" "${T}/view.json" ;;
      *) [ -f "${T}/unlabel-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; exit 0 ;;
    esac ;;
  "issue comment") [ -f "${T}/comment-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }
    cat >>"${T}/comments"; echo x >>"${T}/posts"
    [ -f "${T}/crash" ] && kill -9 $PPID; exit 0 ;;
  "api graphql") case "$*" in
      *setIssueFieldValue*) [ -f "${T}/set-fail" ] && { echo "gh: no" >&2; exit 1; }; echo '{}' ;;
      *CLOSED_EVENT*) cat "${T}/closed.json" ;;
      *) [ -f "${T}/fields-fail" ] && { echo "gh: no fields" >&2; exit 1; }; cat "${T}/fields.json" 2>/dev/null || echo '{"data":{"repository":{"issueFields":{"nodes":[]}}}}' ;;
    esac ;;
  *) exit 1 ;;
esac
`,
		{ mode: 0o755 },
	);
	const state = path.join(board, "retro.json");
	const stats = path.join(agent, "pibbi-stats.jsonl");
	/** The log of a session, by which its repo is known. */
	const session = (id: string, cwd = repo) => {
		const logs = path.join(agent, "sessions", "--work--");
		fs.mkdirSync(logs, { recursive: true });
		const log = path.join(logs, `2026-12-22_${id}.jsonl`);
		if (!fs.existsSync(log)) fs.writeFileSync(log, `${JSON.stringify({ type: "session", id, cwd })}\n`);
	};
	const record = (...lines: Line[]) => {
		for (const line of lines) session(line.session ?? "s1");
		fs.appendFileSync(
			stats,
			lines.map(({ at = 1, session = "s1", kind = "tool_error", name = "bash", ...rest }) => `${JSON.stringify({ ts: later(at), session, kind, name, ...rest })}\n`).join(""),
		);
	};
	fs.mkdirSync(path.join(T, "tmp"), { recursive: true });
	let minute = 0;
	const spawn = (program: string, args: string[]) => {
		const r = spawnSync(program, args, {
			cwd: repo,
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: path.join(T, "tmp"), PI_CODING_AGENT_DIR: agent, XDG_STATE_HOME: path.join(home, "state"), HERDR_PANE_ID: "w1:p2", DISPATCH_NOW: String(Date.parse(later(minute)) / 1000) },
			encoding: "utf8",
		});
		return { code: r.status, out: r.stdout.trim(), err: r.stderr };
	};
	const run = (...args: string[]) => spawn("node", ["--experimental-strip-types", SCRIPT, ...args]);
	/** The command of `prompts/retro.md` that starts so, its placeholders filled in, run in a shell as the session does. */
	const prompted = (start: string, values: Record<string, string> = {}) => {
		const text = fs.readFileSync(path.resolve(HERE, "../prompts/retro.md"), "utf8");
		const script = "node --experimental-strip-types <retro skill dir>/../../../scripts/retro-check.ts ";
		const found = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).find((c) => c.startsWith(script + start));
		assert.ok(found, `no command in prompts/retro.md starts \`${script}${start}\``);
		const filled = { "<retro skill dir>": path.resolve(HERE, "../skills/engineering/retro"), ...values };
		return spawn("bash", ["-c", Object.entries(filled).reduce((c, [key, value]) => c.replaceAll(key, value), found)]);
	};
	const at = (m: number) => {
		minute = m;
	};
	const check = () => {
		const r = run("check", "--state", state, "--checkout", repo);
		assert.equal(r.code, 0, r.err);
		return r.out;
	};
	/** `run`, after some work just now. */
	const retro = () => {
		record({ at: minute, kind: "tool", session: "work" });
		return run("run", "--state", state, "--checkout", repo);
	};
	const answer = (...args: string[]) => run("answer", "--state", state, "--home", "o/x", ...args);
	const read = () => JSON.parse(fs.readFileSync(state, "utf8"));
	const measure = () => run("measure", "--state", state);
	const reply = (...texts: (string | object)[]) => {
		const made = calls().length;
		texts.forEach((t, i) => fs.writeFileSync(path.join(replies, String(made + i + 1)), typeof t === "string" ? t : JSON.stringify(t)));
	};
	const calls = () =>
		fs
			.readdirSync(T)
			.filter((f) => f.startsWith("call-"))
			.sort()
			// the arguments, and last the prompt from stdin
			.map((f) => [...fs.readFileSync(path.join(T, f), "utf8").split("\0").slice(0, -1), fs.readFileSync(path.join(T, f.replace("call", "stdin")), "utf8")]);
	const gh = () => (fs.existsSync(path.join(T, "gh.log")) ? fs.readFileSync(path.join(T, "gh.log"), "utf8") : "");
	// what the first check saves, without a process for it: the high-water mark
	fs.writeFileSync(state, JSON.stringify({ since: Date.parse(START), handled: {}, history: [] }));
	return { T, bin, repo, other, state, session, record, run, prompted, at, check, retro, answer, measure, read, reply, calls, gh };
}

export const suggestion = (over: object = {}) => ({
	title: "Say that a branch lock is stale",
	repo: "o/x",
	kind: "doc",
	problems: [1],
	what: "Sessions trip over a stale ref lock.",
	cause: "Nothing says how to clear it.",
	fix: "One line in the worktree docs.",
	risk: "Low.",
	numbers: "2 failures in 2 sessions.",
	number: "Tool errors naming a ref lock per week.",
	loosens: "",
	cost: "",
	gain: { hours: 1, tokens: 1000, from: "2 failures a week at half an hour each" },
	...over,
});

export const twice = (b: ReturnType<typeof box>, a = "s1", c = "s2") => b.record({ ...BROKEN, session: a }, { ...BROKEN, session: c, at: 2 });
export const SHIPPED = 8 * DAY;
export const DUE = SHIPPED + 7 * DAY;
export type Box = ReturnType<typeof box>;

/** An accepted suggestion, its issue 430; the statistics start at minute 1. */
export function accepted(over: object = {}) {
	const b = box();
	twice(b);
	b.at(3);
	b.reply(suggestion(over), { agree: true });
	assert.equal(b.retro().code, 0);
	assert.equal(b.answer("yes").code, 0);
	return b;
}

export const issueIs = (b: Box, state: string, closer: object | null = null) =>
	fs.writeFileSync(path.join(b.T, "closed.json"), JSON.stringify({ data: { repository: { issue: { state, timelineItems: { nodes: state === "OPEN" ? [] : [{ closer }] } } } } }));

export const mergedPr = (at = SHIPPED) => ({ number: 440, url: "https://github.com/o/x/pull/440", merged: true, mergedAt: later(at) });
export const ship = (b: Box, at = SHIPPED) => issueIs(b, "CLOSED", { __typename: "PullRequest", ...mergedPr(at) });

/** `seen` failures and `calls` tool calls, all at one minute. */
export const week = (b: Box, at: number, seen: number, calls: number) =>
	b.record(...Array.from({ length: seen }, () => ({ ...BROKEN, at })), ...Array.from({ length: calls }, () => ({ at, kind: "tool" })));

export const comments = (b: Box) => (fs.existsSync(path.join(b.T, "comments")) ? fs.readFileSync(path.join(b.T, "comments"), "utf8") : "");
export const posts = (b: Box) => (fs.existsSync(path.join(b.T, "posts")) ? fs.readFileSync(path.join(b.T, "posts"), "utf8").trim().split("\n").length : 0);
export const last = (b: Box) => b.read().history.at(-1);

export const note = (number: number, over: { repo?: string; title?: string; body?: string; labels?: string[] } = {}) => ({
	repository: { nameWithOwner: over.repo ?? "o/x" },
	number,
	title: over.title ?? `Note ${number}`,
	body: over.body ?? `**Kind:** doc\n**Seen:** 1\n**Big:** no\n\nThe snag of note ${number}.`,
	labels: (over.labels ?? ["needs-triage"]).map((name) => ({ name })),
});

export const notes = (b: Box, ...list: ReturnType<typeof note>[]) => {
	b.record({ kind: "tool", session: "work" });
	fs.writeFileSync(path.join(b.T, "notes.json"), JSON.stringify(list));
};

export const searches = (b: Box) => b.gh().split("\n").filter((l) => l.startsWith("search issues"));
export const fromNote = (over: object = {}) => suggestion({ note: "o/x#7", problems: [], ...over });
export const NOTE = "**Kind:** doc\n**Seen:** 3\n\nThe snag of note 7.";

/** A suggestion from note o/x#7 waiting for its answer; `view` is what GitHub then says of the note. */
export function suggested(view: object = {}, over: object = {}) {
	const b = box();
	twice(b);
	notes(b, note(7, { body: NOTE }));
	b.at(3);
	b.reply(fromNote(over), { agree: true });
	assert.equal(b.retro().code, 0);
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", labels: [{ name: "needs-triage" }], body: NOTE, ...view }));
	return b;
}

export const edits = (b: Box) => b.gh().split("\n").filter((l) => l.startsWith("issue edit"));

// The next suggestion comes when the last is answered (#608).
export const candidate = (title: string, hours: number, tokens = 0, over: object = {}) =>
	suggestion({ title, problems: [], gain: { hours, tokens, from: `${title} as the report counts it` }, ...over });

export const candidates = (...list: object[]) => ({ candidates: list });
export const agree = { agree: true };

/** One run whose card must be `title`, answered with no. */
export function refuse(b: Box, title: string) {
	const r = b.retro();
	assert.equal(r.code, 0, r.err);
	assert.equal(b.read().suggestion?.title, title);
	assert.equal(b.check(), "card");
	assert.equal(b.answer("no").code, 0);
}

/** What `/retro` (`repo`) or `/retro all` reads first. */
export function review(b: ReturnType<typeof box>, repo?: string) {
	const file = path.join(b.T, "review.txt");
	const r = repo ? b.prompted("review --checkout . --repo", { "<repo>": repo, "<file>": file }) : b.prompted("review --checkout . >", { "<file>": file });
	assert.equal(r.code, 0, r.err);
	const text = fs.readFileSync(file, "utf8");
	return { text, area: /<texts area="([^"]+)">/.exec(text)?.[1] };
}

export const day = (days: number) => new Date(Date.parse(START) + days * DAY * 60_000).toISOString();

/** A session log with the skills and tools it was given, and the tool calls it made. */
export function log(b: Box, id: string, at: string, calls: { name: string; arguments: object }[] = []) {
	const dir = path.join(b.T, "agent", "sessions", "--parts--");
	fs.mkdirSync(dir, { recursive: true });
	const catalog = `<available_skills>\n  <skill>\n    <name>wait-what</name>\n    <description>Recap.</description>\n    <location>/s/skills/wait-what/SKILL.md</location>\n  </skill>\n</available_skills>`;
	const entries = [
		{ type: "session", id, cwd: b.repo, timestamp: at },
		{ type: "message", id: `${id}-a`, timestamp: at, message: { role: "system", content: "", sections: { skills: catalog }, toolsAdded: [{ name: "verify_gate", description: "d", parameters: {} }] } },
		{ type: "message", id: `${id}-b`, timestamp: at, message: { role: "assistant", content: calls.map((c, i) => ({ type: "toolCall", id: `${id}-${i}`, ...c })), usage: { input: 1, cacheRead: 0 } } },
	];
	fs.writeFileSync(path.join(dir, `${at.replace(/[:.]/g, "-")}_${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}

export const removal = (part: string) => suggestion({ title: `Load ${part.split(":")[1]} on demand`, kind: "skill", problems: [], remove: part });

/** An approval record to add to, as a repo the dispatcher serves has, and what the urgent fix wrote. */
export function ownBox() {
	const b = box();
	const state = path.join(b.T, "home", "state");
	const approvals = path.join(state, "herr-nilsson", "dispatch", "o_x.approvals.json");
	fs.mkdirSync(path.dirname(approvals), { recursive: true });
	fs.writeFileSync(approvals, JSON.stringify({ version: 1, repo: "o/x", entries: [] }));
	fs.writeFileSync(path.join(b.T, "view.json"), JSON.stringify({ state: "OPEN", labels: [], body: "" }));
	// herr-nilsson's claimed inbox, and no real herdr
	const inbox = path.join(state, "herr-nilsson", "mail", "herr-nilsson");
	for (const dir of ["tmp", "new", "cur", "read"]) fs.mkdirSync(path.join(inbox, dir), { recursive: true });
	fs.writeFileSync(path.join(inbox, "pane"), "w9:p9\n");
	fs.writeFileSync(path.join(b.bin, "herdr"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	const json = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined);
	const mail = () => {
		const dir = path.join(inbox, "new");
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n") : "";
	};
	const gh = () => (fs.existsSync(path.join(b.T, "gh.log")) ? fs.readFileSync(path.join(b.T, "gh.log"), "utf8") : "");
	fs.mkdirSync(path.join(b.repo, "docs"), { recursive: true });
	const write = (file: string, text: string) => fs.writeFileSync(path.join(b.repo, file), text);
	write("docs/new.md", "# Guide\n");
	write("docs/kept.md", "# Kept\n");
	write("package.json", JSON.stringify({ scripts: { typecheck: "tsc" } }));
	write("README.md", `Read the [guide](docs/old.md) first.\nSee [kept](docs/kept.md).\nRun \`bun run typechek\` then.\n${REPEATED}\nOnce only, this line stands alone.\n${REPEATED}\n`);
	return {
		...b,
		approved: () => json(approvals).entries.map((e: { issue: number }) => e.issue),
		marked: () => (json(path.join(state, "pibbi", "next.json"))?.marks ?? []).map((m: { issue: number }) => m.issue),
		mail,
		filed: () => (gh().match(/^issue create .*$/gm) ?? []).length,
		body: () => fs.readFileSync(path.join(b.T, "issue-body"), "utf8"),
	};
}

export const REPEATED = "Run the typecheck before every commit you make.";
