import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startTime } from "../scripts/slots.ts";
import { tmpDir } from "./sandbox.ts";
import { inParts } from "./parts.ts";

const test = inParts(3); // also run by dispatch.part*.test.ts

// herr-nilsson's dispatch.sh, one round at a time (--once), with herdr and gh faked on PATH, the real slots.ts
// (slots, order) behind it and the real mail.sh delivering into a temp state dir, where herr-nilsson's inbox is read back.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../skills/pibbi/herr-nilsson/dispatch.sh");
const SLOTS = path.resolve(HERE, "../scripts/slots.ts");
const NILSSON = "herr-nilsson-x";

type Agent = { name?: string; workspace_id?: string; tab_id?: string; pane_id?: string };
type Kid = { name: string; role?: string; machine?: string; repo?: string; issue?: number; branch?: string; pr?: number; tab?: string; inbox?: string; title?: string; state: string };
// `items` and `parentItems`: the issue's (its parent's) items by project, each with its Priority on that board or null.
type Items = Record<string, string | null>;
type IssueRef = number | `${string}#${number}`;
type Open = { n: number; title?: string; on?: string[]; priority?: boolean; parent?: number; parentPriority?: boolean; items?: Items; parentItems?: Items };
// A linked project; `priority` is its Priority field's values, when it has one.
type Project = { id: string; number?: number; closed?: boolean; priority?: string[] };
type Pr = { number: number; headRefName: string; state: "OPEN" | "MERGED" | "CLOSED"; closedAt?: string };
type Entry = { issue: number; approved: string; how: string; started?: string; ended?: string; end?: string };
const LONG_AGO = "2026-01-01T00:00:00.000Z";
// An open issue as the order reads it: ready-for-agent unless `labels` says else; `tickets` are its open sub-issues.
type Work = { n: number; title?: string; labels?: string[]; priority?: string; parent?: number; blockedBy?: number[]; tickets?: number[] };

// The heavy slots go on tmpfs where there is one: on btrfs stat's device differs from /proc/locks', so a held slot reads free.
const SHM = fs.existsSync("/dev/shm") ? fs.mkdtempSync("/dev/shm/pibbi-dispatch-") : undefined;
if (SHM) process.on("exit", () => fs.rmSync(SHM, { recursive: true, force: true }));

function org() {
	const T = tmpDir("dispatch-");
	const bin = path.join(T, "bin");
	const repo = path.join(T, "repo");
	const state = path.join(T, "state");
	const agentDir = path.join(T, "agent");
	const board = path.join(agentDir, "herr-nilsson");
	const heavy = SHM ? fs.mkdtempSync(path.join(SHM, "heavy-")) : path.join(T, "heavy");
	for (const d of [bin, repo, board, heavy, path.join(state, "slots"), path.join(state, "herr-nilsson", "dispatch"), path.join(state, "herr-nilsson", "mail", NILSSON, "new"), path.join(state, "herr-nilsson", "mail", NILSSON, "tmp"), path.join(state, "herr-nilsson", "mail", NILSSON, "cur")]) fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(state, "herr-nilsson", "mail", NILSSON, "pane"), "w1:p1\n");
	for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/o/x.git"]]) assert.equal(spawnSync("git", args, { cwd: repo }).status, 0);
	const decisions = path.join(board, "o_x.decisions.json");
	const sessions = path.join(board, "o_x.sessions.json");
	const calls = path.join(T, "herdr.log");
	fs.writeFileSync(
		path.join(bin, "herdr"),
		`#!/usr/bin/env bash
case "$1 $2" in
  "agent list") [ ! -f "${T}/list-fail" ] || exit 1; cat "${T}/agents.json" ;;
  "workspace list") echo '{"result":{"workspaces":[{"workspace_id":"w1","label":"[1] X"},{"workspace_id":"w2","label":"other"}]}}' ;;
  "tab list") echo '{"result":{"tabs":[{"tab_id":"w1:t1","label":"[1] herr-nilsson-x"},{"tab_id":"w1:t3","label":"[3] kid tab"},{"tab_id":"w1:t4","label":"grill search"},{"tab_id":"w1:t5","label":"[5] spec12-owner"}]}}' ;;
  "tab create") printf '%s\\n' "$*" >>"${calls}"; n=9; until (set -C; : >"${T}/taken-$n") 2>/dev/null; do n=$((n + 1)); done; mkdir "${T}/pane-$n" # w1:t9 first
    # Not mkdir as the lock: uutils mkdir can report success to two starts for one directory.
    echo "{\\"result\\":{\\"tab\\":{\\"tab_id\\":\\"w1:t$n\\"},\\"root_pane\\":{\\"pane_id\\":\\"w1:p$n\\"}}}" ;;
  "agent start") printf '%s\\n' "$*" >>"${calls}"; [ -f "${T}/start-fail" ] && { echo "pane is not at a shell prompt" >&2; exit 1; }
    for _ in $(seq 600); do [ -f "${T}/hold-starts" ] || break; sleep 0.05; done
    # "slow-<name>" holds the start until the start of the name in it has begun, then fails it: serial starts never get there.
    if [ -f "${T}/slow-$3" ]; then for _ in $(seq 100); do grep -q "^agent start $(cat "${T}/slow-$3") " "${calls}" && { echo "timed out waiting for a turn" >&2; exit 1; }; sleep 0.05; done; echo "the other starts did not begin" >&2; exit 1; fi
    if [ -f "${T}/stop-now" ]; then # tingfinn asks the dispatcher, the topmost dispatch.sh above this, to stop; not a runner with its path as an argument
      p=$$ top=''; while [ "$p" -gt 1 ]; do tr '\\0' ' ' <"/proc/$p/cmdline" | grep -Eq '^[^ ]*bash [^ ]*dispatch\\.sh ' && top=$p; p=$(ps -o ppid= -p "$p" | tr -d ' '); done
      kill -USR1 "$top" && touch "${T}/stop-sent"; sleep 0.3
    fi
    rm -f "${T}/prompted-$3"; echo "$3" >"${T}/pane-\${7#w1:p}/name" ;;
  "agent get") name=$(cat "${T}/pane-\${3#w1:p}/name" 2>/dev/null) || exit 1 # the started agent, working once it has its prompt
    status=idle; [ -f "${T}/prompted-$name" ] && status=working
    echo "{\\"result\\":{\\"agent\\":{\\"agent\\":\\"pi\\",\\"name\\":\\"$name\\",\\"agent_status\\":\\"$status\\"}}}" ;;
  "agent prompt") [ ! -f "${T}/prompt-fail" ] || exit 1; touch "${T}/prompted-$3"; printf '%s\\n' "$*" >>"${calls}" ;;
  *) printf '%s\\n' "$*" >>"${calls}" ;;
esac
`,
		{ mode: 0o755 },
	);
	fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${T}/gh.log"
case "$1 $2" in
  "pr list") [ -f "${T}/gh-warns" ] && echo "A new release of gh is available" >&2
    case "$*" in *"-R o/tools"*) cat "${T}/prs-tools.json" 2>/dev/null || echo "[]" ;; *) cat "${T}/prs.json" ;; esac ;;
  "api repos/"*"/issues?state=closed"*) [ ! -f "${T}/closed-fail" ] || { echo "gh: HTTP 502" >&2; exit 1; }
    cat "${T}/closed.json" 2>/dev/null || echo '[]' ;;
  "api repos/"*"/issues/"*) [ ! -f "${T}/issue-fail" ] || { echo "gh: HTTP 502" >&2; exit 1; }
    [ -f "${T}/gh-warns" ] && echo "A new release of gh is available" >&2 # REST: GraphQL's quota runs out
    cat "${T}/issue-\${2##*/}.json" 2>/dev/null || echo '{"state":"open","labels":[],"issue_dependencies_summary":{"blocked_by":0}}' ;;
  "api graphql") # the order's two queries first, then the board add and the sweep
    # GitHub refuses a query whose braces do not pair up, so the fake does too.
    for a in "$@"; do case "$a" in query=*) grep -o '[{}]' <<<"$a" | awk '{ d += $0 == "{" ? 1 : -1 } d < 0 { bad = 1 } END { exit bad || d != 0 }' || { echo "gh: Expected one of SCHEMA" >&2; exit 1; } ;; esac; done
    case "$*" in
      *'blockedBy(first:50)'*) [ -f "${T}/work-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }; cat "${T}/work.json" ;;
      *'query:"spec/"'*) cat "${T}/branches.json" ;;
      *'pullRequest(number:'*'closingIssuesReferences'*) # GitHub: an alias that is no issue is null, with the data and exit 1
        [ -f "${T}/issues.json" ] || { echo "gh: HTTP 502" >&2; exit 1; }; cat "${T}/issues.json"
        if grep -q ':null' "${T}/issues.json"; then echo "gh: Could not resolve to an Issue" >&2; exit 1; fi ;;
      *addProjectV2ItemById*) [ -f "${T}/add-fail" ] && grep -qw "content=I_$(cat "${T}/add-fail")" <<<"$*" && { echo "gh: was submitted too quickly" >&2; exit 1; }; echo '{}' ;;
      *) [ -f "${T}/sweep-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }
        cat "${T}/sweep.json" 2>/dev/null || echo '{"data":{"repository":{"issueFields":{"nodes":[]},"projectsV2":{"nodes":[]},"issues":{"nodes":[]}}}}' ;;
    esac ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
	// The automatic retro's script, faked: what \`check\` answers is retro-verdict; its other calls are logged.
	const retro = path.join(T, "retro.sh");
	fs.writeFileSync(retro, `#!/usr/bin/env bash
echo "$*" >>"${T}/retro.log"
case $1 in
  check) [ ! -f "${T}/check-err" ] || cat "${T}/check-err" >&2; cat "${T}/retro-verdict" 2>/dev/null || echo none ;;
  measure) while [ -f "${T}/measure-slow" ]; do sleep 0.05; done; [ ! -f "${T}/measure-fail" ] || { echo "o/x#430: HTTP 502" >&2; exit 1; } ;;
  opened) [ ! -f "${T}/card-taken" ] || exit 1 ;;
  repo-dir) [ -d "${T}/tools" ] && echo "${T}/tools" ;;
esac
`, { mode: 0o755 });
	const slotsFile = path.join(T, "machine.json");
	// What this machine may run: free slots are all that decide.
	const machine = (m: { spec?: number; agent?: number; heavy?: number; unfinishedSpecs?: number } = {}) => fs.writeFileSync(slotsFile, JSON.stringify({ spec: 5, agent: 12, heavy: 2, unfinishedSpecs: 10, ...m }));
	const orders = path.join(board, "o_x.orders.md");
	// The approval record of a repo (scripts/approvals.ts), and the marker that this dispatcher is taken into use.
	const dispatched = path.join(state, "herr-nilsson", "dispatch");
	const record = (repo = "o/x") => path.join(dispatched, `${repo.replace("/", "_")}.approvals.json`);
	const taken = path.join(dispatched, `${NILSSON}.taken`);
	// The open or last proposal. A test starts with one that keeps the next back; `room` takes it away.
	const proposal = path.join(dispatched, "o_x.proposal.json");
	const proposed = () => (fs.existsSync(proposal) ? JSON.parse(fs.readFileSync(proposal, "utf8")) : undefined);
	const room = () => fs.rmSync(proposal, { force: true });
	const entries = (repo = "o/x"): Entry[] => (fs.existsSync(record(repo)) ? JSON.parse(fs.readFileSync(record(repo), "utf8")).entries : []);
	const writeRecord = (list: Entry[], repo = "o/x") => fs.writeFileSync(record(repo), JSON.stringify({ version: 1, repo, entries: list }));
	// David's yes, long before any PR of these tests, for each issue that has no entry yet.
	const approve = (issues: number[], repo = "o/x") => writeRecord([...entries(repo), ...issues.filter((n) => !entries(repo).some((e) => e.issue === n)).map((issue) => ({ issue, approved: LONG_AGO, how: "test" }))], repo);
	// The open issues and the spec branches, as the order reads them. They are approved unless `approved: false`.
	const work = (issues: Work[], { branches = [] as string[], approved = true } = {}) => {
		if (approved) approve(issues.map((i) => i.n));
		const list = <T>(nodes: T[]) => ({ totalCount: nodes.length, nodes });
		const labels = (i?: Work) => list((i?.labels ?? ["ready-for-agent"]).map((name) => ({ name })));
		const values = (i?: Work) => list(i?.priority ? [{ name: i.priority, field: { name: "Priority" } }] : []);
		const all: Work[] = [...issues, ...issues.flatMap((i) => (i.tickets ?? []).map((n) => ({ n, parent: i.n })))];
		const by = new Map(all.map((i) => [i.n, i]));
		const nodes = all.map((i) => ({
			number: i.n,
			title: i.title ?? `issue ${i.n}`,
			createdAt: new Date(Date.UTC(2026, 0, 1) + i.n * 60_000).toISOString(),
			subIssuesSummary: { total: 0 },
			labels: labels(i),
			issueFieldValues: values(i),
			projectItems: list([]),
			parent: i.parent ? { number: i.parent, state: "OPEN", repository: { nameWithOwner: "o/x" }, labels: labels(by.get(i.parent)), issueFieldValues: values(by.get(i.parent)), projectItems: list([]) } : null,
			blockedBy: list((i.blockedBy ?? []).map((number) => ({ number, state: "OPEN", repository: { nameWithOwner: "o/x" } }))),
		}));
		const page = (repository: object) => JSON.stringify([{ data: { repository } }]);
		fs.writeFileSync(path.join(T, "work.json"), page({ nameWithOwner: "o/x", issueFields: { nodes: all.some((i) => i.priority) ? [{ name: "Priority" }] : [] }, projectsV2: list([]), issues: { pageInfo: { hasNextPage: false }, nodes } }));
		fs.writeFileSync(path.join(T, "branches.json"), page({ refs: { pageInfo: { hasNextPage: false }, nodes: branches.map((name) => ({ name, all: { totalCount: 0 }, open: { totalCount: 0 } })) } }));
	};
	const set = (s: { agents?: Agent[]; prs?: Pr[]; adopted?: Kid[]; kids?: Kid[]; owners?: Record<string, string> }) => {
		if (s.agents) fs.writeFileSync(path.join(T, "agents.json"), JSON.stringify({ result: { agents: s.agents.map((a) => ({ agent: "pi", workspace_id: "w1", tab_id: "w1:t3", pane_id: "w1:p3", ...a })) } }));
		if (s.prs) fs.writeFileSync(path.join(T, "prs.json"), JSON.stringify(s.prs));
		if (s.adopted) fs.writeFileSync(decisions, JSON.stringify({ version: 1, repo: "o/x", waiting: [], plan: [], adopted: s.adopted }));
		for (const k of s.kids ?? []) if (k.role === "implementation" && k.issue) approve([k.issue], k.repo);
		if (s.kids) fs.writeFileSync(sessions, `${JSON.stringify({ version: 1, repo: "o/x", updated_at: "2026-12-20T10:00:00Z", kids: s.kids, owners: s.owners ?? { "45": "spec7-owner" } }, null, 2)}\n`);
	};
	const env = () => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, XDG_CONFIG_HOME: path.join(T, "config"), PI_CODING_AGENT_DIR: agentDir, SLOTS_MACHINE_FILE: slotsFile, SLOTS_HEAVY_DIR: heavy, DISPATCH_RETRO: retro, TZ: "UTC", DISPATCH_NOW: String(Date.parse(`${clock}Z`) / 1000) });
	const run = (args: string[] = ["--notify", NILSSON, "--decisions", decisions, "--sessions", sessions, "--once"]) => {
		const r = spawnSync("bash", [SCRIPT, ...args], {
			cwd: repo,
			env: env(),
			encoding: "utf8",
		});
		return { code: r.status, out: r.stdout, err: r.stderr };
	};
	const herdr = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : []);
	const inbox = () => {
		const dir = path.join(state, "herr-nilsson", "mail", NILSSON, "new");
		return fs
			.readdirSync(dir)
			.sort()
			.map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
	};
	const read = () => JSON.parse(fs.readFileSync(sessions, "utf8"));
	// The dispatcher's clock, UTC: before the daily card's 10:00 unless a test moves it.
	let clock = "2026-12-22T08:00:00";
	const at = (t: string) => {
		clock = t;
	};
	// What the sweep answers: the open issues (in pages), the linked projects and the issue field Priority's values.
	const sweep = (s: { issues?: Open[]; pages?: Open[][]; projects?: Project[]; values?: string[]; picked?: string }) => {
		const items = (on: string[], of: Items = {}) => ({ pageInfo: { hasNextPage: false }, nodes: [...on.map((id) => [id, null] as const), ...Object.entries(of)].map(([id, v]) => ({ project: id === "hidden" ? null : { id }, fieldValueByName: v ? { name: v } : null })) });
		const node = (i: Open) => ({
			id: `I_${i.n}`,
			number: i.n,
			title: i.title ?? `issue ${i.n}`,
			projectItems: items(i.on ?? [], i.items),
			issueFieldValues: { nodes: i.priority ? [{}, { field: { name: "Priority" } }] : [{}] },
			parent: i.parent ? { number: i.parent, issueFieldValues: { nodes: i.parentPriority ? [{ field: { name: "Priority" } }] : [] }, projectItems: items([], i.parentItems) } : null,
		});
		const single = (id: string, values: string[]) => ({ id, name: "Priority", options: values.map((name) => ({ id: `O_${name}`, name, description: null })) });
		const project = (p: Project) => ({ number: 1, closed: false, ...p, fields: { nodes: [{}, ...(p.priority ? [single(`F_${p.id}`, p.priority)] : [])] } });
		const field = s.values ? [single("F_prio", s.values)] : [];
		const pages = (s.pages ?? [s.issues ?? []]).map((page) =>
			JSON.stringify({ data: { repository: { issueFields: { nodes: [{}, ...field] }, projectsV2: { nodes: (s.projects ?? []).map(project) }, ...(s.picked ? { picked: project({ id: s.picked }) } : {}), issues: { nodes: page.map(node) } } } }),
		);
		fs.writeFileSync(path.join(T, "sweep.json"), pages.join("\n"));
	};
	const ghLog = () => (fs.existsSync(path.join(T, "gh.log")) ? fs.readFileSync(path.join(T, "gh.log"), "utf8") : "");
	const added = () => [...ghLog().matchAll(/content=I_(\d+)/g)].map((m) => Number(m[1]));
	const card = path.join(board, "o_x.priority-card.json");
	set({ agents: [{ name: NILSSON, tab_id: "w1:t1", pane_id: "w1:p1" }], prs: [] });
	machine();
	work([]);
	writeRecord([]);
	fs.writeFileSync(taken, "");
	fs.writeFileSync(proposal, JSON.stringify({ opened: "2999-01-01T00:00:00.000Z", issue: 999 }));
	const started = () => herdr().filter((c) => c.startsWith("agent start")).map((c) => c.split(" ")[2]);
	const slots = (...args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", SLOTS, ...args], { cwd: repo, env: env(), encoding: "utf8" });
	const specSlots = () => {
		const file = path.join(state, "slots", "specs.json");
		return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { spec: number }[]).map((h) => h.spec) : [];
	};
	// Every one of the machine's agent slots, held by this test's process.
	const fillAgents = () => {
		machine({ agent: 1 });
		assert.equal(slots("claim", "agent", "--pid", String(process.pid), "--id", "full").status, 0);
	};
	const pause = () => fs.writeFileSync(orders, "- pause: the user said stop\n");
	const issue = (n: number, i: { state?: string; labels?: string[]; blockedBy?: string[]; parent?: number }) =>
		fs.writeFileSync(path.join(T, `issue-${n}.json`), JSON.stringify({ state: (i.state ?? "open").toLowerCase(), labels: (i.labels ?? []).map((name) => ({ name })),
			issue_dependencies_summary: { blocked_by: (i.blockedBy ?? []).filter((s) => s === "OPEN").length, total_blocked_by: (i.blockedBy ?? []).length },
			...(i.parent ? { parent_issue_url: `https://api.github.com/repos/o/r/issues/${i.parent}` } : {}) }));
	// What the lookup of PRs' issues answers: each alias (p<pr>, i<issue>) with its parent's and closed issues'
	// numbers, `owner/name#n` for another repo's. This repo's nodes differ from its own name in case only.
	const issuesOf = (aliases: Record<string, { parent?: IssueRef; closes?: [IssueRef, IssueRef?][] } | null>) => {
		const issue = (ref: IssueRef, parent?: IssueRef): object => {
			const [repo, number] = typeof ref === "number" ? ["O/X", ref] : [ref.split("#")[0], Number(ref.split("#")[1])];
			return { number, repository: { nameWithOwner: repo }, parent: parent ? issue(parent) : null };
		};
		const nodes = Object.entries(aliases).map(([alias, i]) => [alias, !i ? null : alias.startsWith("p") ? { closingIssuesReferences: { nodes: (i.closes ?? []).map(([n, parent]) => issue(n, parent)) } } : issue(Number(alias.slice(1)), i.parent)]);
		fs.writeFileSync(path.join(T, "issues.json"), JSON.stringify({ data: { repository: { nameWithOwner: "o/x", ...Object.fromEntries(nodes) } } }));
	};
	const lookups = () => ghLog().split("\n").filter((l) => l.includes("closingIssuesReferences(first:20)")).length;
	return { issuesOf, lookups, env, at, sweep, added, ghLog, card, started, state, T, heavy, repo, sessions, decisions, set, run, herdr, inbox, read, work, machine, orders, record, taken, proposal, proposed, room, entries, writeRecord, approve, slots, specSlots, fillAgents, pause, issue, failStart: () => fs.writeFileSync(path.join(T, "start-fail"), "") };
}

const live = (...names: string[]) => [{ name: NILSSON, tab_id: "w1:t1" }, ...names.map((name) => ({ name, tab_id: "w1:t9" }))];
const owners = (...n: number[]) => n.map((i) => `spec${i}-owner`);
const args = (o: ReturnType<typeof org>, ...extra: string[]) => ["--notify", NILSSON, "--decisions", o.decisions, "--sessions", o.sessions, ...extra, "--once"];

test("dispatch.sh starts a ready spec when a spec slot and an agent slot are free: a tab, the agent, the kickoff, a spec slot, the sessions file", () => {
	const o = org();
	o.work([{ n: 12, title: "Snapshot view of the archive", tickets: [13] }]);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	const calls = o.herdr();
	assert.equal(calls[0], `tab create --workspace w1 --cwd ${o.repo} --label #12 Snapshot view of --no-focus`, "the title's first 3 words");
	assert.equal(calls[1], "agent start spec12-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
	assert.match(calls[2], /^agent prompt spec12-owner \/implement-spec 12 — started by the dispatcher for herr-nilsson-x: /);
	assert.doesNotMatch(calls[2], /130k|hand off|takes that over/);
	assert.match(calls[2], /mail\.sh claim spec12-owner/);
	assert.match(calls[2], /you report to herr-nilsson-x with \/\S+\/mail\.sh send herr-nilsson-x 'from spec12-owner: …'/);
	assert.match(calls[2], /a decision that is the user's you open yourself as a card \(ask_user_question\) in your own tab/);
	assert.match(calls[2], /decide: is for what herr-nilsson-x can settle/);
	assert.doesNotMatch(calls[2], /never ask the user/);
	assert.equal(calls.length, 3);
	assert.deepEqual(o.specSlots(), [12]);
	const s = o.read();
	assert.equal(s.version, 1);
	assert.equal(s.repo, "o/x");
	assert.deepEqual(s.kids, [{ name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view of the archive", tab: "#12 Snapshot view of", inbox: "spec12-owner", state: "working" }]);
	assert.match(s.updated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

	o.set({ agents: live("spec12-owner") });
	assert.equal(o.run().code, 0);
	assert.equal(o.herdr().length, 3, "a live one is not started again");
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh starts three ready specs into three free spec slots in one round, in the calculated order", () => {
	const o = org();
	o.machine({ spec: 3 });
	o.work([
		{ n: 12, priority: "Low", tickets: [13] },
		{ n: 14, priority: "Urgent", tickets: [15] },
		{ n: 16, priority: "High", tickets: [17] },
		{ n: 18, priority: "Low", tickets: [19] },
	]);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started().sort(), owners(12, 14, 16));
	assert.deepEqual(o.specSlots(), [14, 16, 12], "claimed in the order's order");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.issue), [14, 16, 12]);
	assert.match(r.out, /o\/x#18 waits: no free spec slot/);
});

test("the fake herdr gives parallel starts separate panes, though mkdir reports success for one that exists", () => {
	const o = org();
	// uutils mkdir (CI's Ubuntu) can exit 0 when another process has just made the directory. Here it always does for
	// an existing pane-9, after the winner's agent is named there, so the loser takes the pane over.
	const real = spawnSync("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).stdout.trim();
	fs.writeFileSync(path.join(o.T, "bin", "mkdir"), `#!/usr/bin/env bash
if [ "$*" = "${o.T}/pane-9" ] && [ -d "$1" ]; then for _ in $(seq 100); do [ -f "$1/name" ] && break; sleep 0.05; done; exit 0; fi
exec ${real} "$@"
`, { mode: 0o755 });
	o.work([{ n: 12, tickets: [13] }, { n: 14, tickets: [15] }, { n: 16, tickets: [17] }]);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	const panes = o.herdr().filter((c) => c.startsWith("agent start")).map((c) => / --pane (\S+)/.exec(c)?.[1]);
	assert.deepEqual(panes.sort(), ["w1:p10", "w1:p11", "w1:p9"], o.inbox().join(""));
	assert.deepEqual(o.specSlots().sort(), [12, 14, 16]);
});

test("dispatch.sh starts no more than the free agent slots in one round, counting its own starts", () => {
	const o = org();
	o.machine({ agent: 3 });
	assert.equal(o.slots("claim", "agent", "--pid", String(process.pid), "--id", "someone").status, 0);
	o.work([{ n: 12, tickets: [13] }, { n: 14, tickets: [15] }, { n: 16 }]);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), owners(12, 14), "two of three slots are free");
	assert.deepEqual(o.specSlots(), [12, 14], "no spec slot is taken for what does not start");
});

test("dispatch.sh starts nothing with no free agent slot, and no spec with no free spec slot, though a lone ticket needs none", () => {
	const full = org();
	full.fillAgents();
	full.work([{ n: 12, tickets: [13] }, { n: 14 }]);
	assert.equal(full.run().code, 0);
	assert.deepEqual(full.herdr(), []);
	assert.deepEqual(full.specSlots(), []);

	const o = org();
	o.machine({ spec: 1 });
	fs.writeFileSync(path.join(o.state, "slots", "specs.json"), JSON.stringify([{ repo: "o/x", spec: 99, at: Date.now() }]));
	o.work([{ n: 12, tickets: [13] }, { n: 14 }]);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /o\/x#12 waits: no free spec slot/);
	assert.deepEqual(o.started(), owners(14), "#14 has no tickets: work of its own");
	assert.deepEqual(o.specSlots(), [99]);
});

test("dispatch.sh starts a spec while a heavy job waits and every heavy slot is busy", async () => {
	const o = org();
	o.machine({ heavy: 1 });
	const slot = path.join(o.heavy, "slot.1");
	fs.writeFileSync(slot, "");
	const busy = spawn("flock", [slot, "sleep", "30"]);
	try {
		for (let i = 0; i < 100 && spawnSync("flock", ["-n", slot, "true"]).status === 0; i++) await new Promise((done) => setTimeout(done, 20));
		const now = Date.now();
		fs.writeFileSync(path.join(o.state, "slots", "line.json"), JSON.stringify([{ kind: "heavy", pid: process.pid, id: "h", start: startTime(process.pid), since: now, seen: now, who: "own" }]));
		assert.match(o.slots("status").stdout, /heavy 1\/1/);
		o.work([{ n: 12, tickets: [13] }]);
		assert.equal(o.run().code, 0);
		assert.deepEqual(o.started(), owners(12));
	} finally {
		busy.kill();
	}
});

test("dispatch.sh starts a ready spec, never its ready tickets as sessions of their own", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13, 14] }]);
	assert.equal(o.run().code, 0);
	o.set({ agents: live("spec12-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(12));
});

test("dispatch.sh does not start an issue that waits: on-hold, blocked, held by a standing order, or without a Priority", () => {
	const o = org();
	o.work([
		{ n: 12, priority: "High", labels: ["ready-for-agent", "on-hold"] },
		{ n: 14, priority: "High", blockedBy: [12] },
		{ n: 16, priority: "High" },
		{ n: 18 },
		{ n: 20, priority: "High" },
	]);
	fs.writeFileSync(o.orders, "- hold-spec: #16 waits for the new schema\n");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(20));
	fs.rmSync(o.orders);
	o.set({ agents: live("spec20-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(20, 16));
});

test("dispatch.sh starts no work that has a session of that name or a merged spec PR", () => {
	const o = org();
	o.work([{ n: 14 }, { n: 16 }, { n: 18 }]);
	o.set({ prs: [{ number: 40, headRefName: "spec/14-done", state: "MERGED" }], agents: live("spec16-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(18));
});

test("dispatch.sh starts nothing new on a pause line, neither work, a card nor the retro, and still restarts a dead session", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }, { n: 14 }]);
	o.sweep({ issues: UNSET, values: VALUES });
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "card");
	o.at("2026-12-22T10:00:00");
	o.pause();
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.herdr(), []);
	assert.deepEqual(o.specSlots(), []);
	o.set({ kids: [{ name: "spec30-owner", role: "implementation", issue: 30, state: "working" }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(30), "started work is not new work");
	fs.rmSync(o.orders);
	o.set({ agents: live("spec30-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), [CARD, "ask-retro-x", ...owners(12, 14, 30)].sort());
});

test("dispatch.sh starts nothing whose order it cannot read, says why, and restarts a dead session all the same", () => {
	const o = org();
	o.work([{ n: 12 }]);
	o.set({ kids: [{ name: "spec30-owner", role: "implementation", issue: 30, state: "working" }] });
	fs.writeFileSync(path.join(o.T, "work-fail"), "");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /could not read the order: .*HTTP 502/);
	assert.deepEqual(o.started(), owners(30));
});

test("dispatch.sh mails a failed start, gives its spec slot back and retries it later; the sessions file is rewritten whole", () => {
	const o = org();
	o.failStart();
	o.work([{ n: 12, tickets: [13] }]);
	o.set({ kids: [], prs: [{ number: 44, headRefName: "spec/7-snapshot", state: "OPEN" }] });
	const ino = fs.statSync(o.sessions).ino;
	assert.equal(o.run().code, 0);
	const mail = o.inbox();
	assert.equal(mail.length, 1);
	assert.match(mail[0], /^from dispatcher: could not start spec12-owner for #12: agent start: pane is not at a shell prompt$/);
	assert.ok(o.herdr().includes("tab close w1:t9"), "the half-made tab is closed");
	assert.deepEqual(o.specSlots(), []);
	assert.deepEqual(o.read().kids, []);
	assert.ok(!fs.existsSync(o.decisions), "the dispatcher never writes the decisions file");
	// The sessions file was untouched (nothing changed); a later change replaces it whole by rename.
	assert.equal(fs.statSync(o.sessions).ino, ino);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "grill-x", tab_id: "w1:t4" }] });
	o.run();
	assert.notEqual(fs.statSync(o.sessions).ino, ino);
	assert.equal(o.inbox().length, 1, "a failed start is not retried, and mailed, every round");
	fs.rmSync(path.join(o.T, "start-fail"));
	o.at("2026-12-22T08:11:00");
	o.run();
	assert.deepEqual(o.started(), owners(12, 12, 12), "start.sh tries the failing start twice, then the later round once");
	assert.deepEqual(o.specSlots(), [12]);
});

test("dispatch.sh asked to stop during a start waits for it and records it as started", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }]);
	fs.writeFileSync(path.join(o.T, "stop-now"), "");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.ok(fs.existsSync(path.join(o.T, "stop-sent")));
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), owners(12));
	assert.deepEqual(o.specSlots(), [12]);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh starts the round's sessions side by side: a slow, failing one neither blocks nor fails the others", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }, { n: 14, tickets: [15] }]);
	fs.writeFileSync(path.join(o.T, "slow-spec12-owner"), "spec14-owner");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(o.inbox().join(), /could not start spec12-owner for #12: agent start: timed out waiting for a turn/);
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), owners(14));
	assert.deepEqual(o.specSlots(), [14]);
});

test("dispatch.sh tells a new and a restarted session to read the standing orders first, naming the file before it exists too", () => {
	const o = org();
	const orders = o.orders.replaceAll(".", "\\.");
	const kickoff = () => o.herdr().filter((c) => c.startsWith("agent prompt")).at(-1)!;
	const first = new RegExp(`^agent prompt spec12-owner .*: first read the standing orders in ${orders} if it exists \\([^)]*\\), then run \\S+/mail\\.sh claim spec12-owner`);
	o.work([{ n: 12 }]);
	assert.equal(o.run().code, 0);
	assert.match(kickoff(), first);
	assert.equal(o.run().code, 0); // spec12-owner is not among the live agents: restarted
	assert.equal(o.herdr().filter((c) => c.startsWith("agent prompt spec12-owner")).length, 2);
	assert.match(kickoff(), first);
});

test("dispatch.sh restarts a dead session before new work, and drops one whose spec PR merged", () => {
	const o = org();
	o.set({
		kids: [
			{ name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view", tab: "spec12-owner", inbox: "spec12-owner", state: "working" },
			{ name: "spec7-owner", role: "implementation", issue: 7, pr: 44, state: "working" },
		],
		prs: [
			{ number: 50, headRefName: "spec/12-snapshot-view", state: "OPEN" },
			{ number: 44, headRefName: "spec/7-search", state: "MERGED" },
		],
	});
	o.machine({ agent: 2 });
	o.work([{ n: 20 }, { n: 22 }]);
	assert.equal(o.run().code, 0);
	const calls = o.herdr();
	assert.equal(calls[0], "tab close w1:t5", "the dead session's old tab is closed first");
	assert.deepEqual(o.started().sort(), owners(12, 20), "the restart takes one of the two free agent slots");
	assert.ok(calls.some((c) => / --label #12 Snapshot view --no-focus$/.test(c)), "relabelled from its title");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), owners(12, 20));
	assert.deepEqual(o.read().kids[0], { name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view", branch: "spec/12-snapshot-view", pr: 50, tab: "#12 Snapshot view", inbox: "spec12-owner", state: "working" });
	// Each kid's PR is recorded in owners, so the train still finds who to tell "merged #N" once the kid is dropped.
	assert.deepEqual(o.read().owners, { "45": "spec7-owner", "50": "spec12-owner", "44": "spec7-owner" }, "owners are kept, and kid PRs added");
});

test("dispatch.sh records a kid's PR in owners without overriding an entry herr-nilsson set", () => {
	const o = org();
	o.set({
		kids: [
			{ name: "spec7-owner", role: "implementation", issue: 7, state: "working" },
			{ name: "spec8-owner", role: "implementation", issue: 8, state: "working" },
		],
		owners: { "45": "herr-nilsson" },
		agents: live("spec7-owner", "spec8-owner"),
		prs: [
			{ number: 44, headRefName: "spec/7-search", state: "OPEN" },
			{ number: 45, headRefName: "spec/8-other", state: "OPEN" },
		],
	});
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.read().owners, { "44": "spec7-owner", "45": "herr-nilsson" });
});

const spec = (name: string, issue: number): Kid => ({ name, role: "implementation", issue, state: "working" });

test("dispatch.sh records a spec session's separate PR for one of its tickets as its own, leaving the session's spec PR and keeping it when that PR merges (#494)", () => {
	const o = org();
	const prs: Pr[] = [
		{ number: 480, headRefName: "spec/484-board", state: "OPEN" },
		{ number: 481, headRefName: "spec/484-board-follow-up", state: "OPEN" },
		{ number: 492, headRefName: "spec/427-reload-crash", state: "OPEN" },
	];
	o.set({ kids: [spec("spec484-owner", 484)], owners: {}, agents: live("spec484-owner"), prs });
	o.issuesOf({ p492: {}, i427: { parent: 484 } });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.read().owners, { "480": "spec484-owner", "481": "spec484-owner", "492": "spec484-owner" });
	assert.equal(o.read().kids[0].pr, 480);
	assert.equal(o.read().kids[0].branch, "spec/484-board");
	assert.equal(o.lookups(), 1);
	assert.match(o.ghLog(), /p492:pullRequest\(number:492\)/);
	assert.match(o.ghLog(), /i427:issue\(number:427\)/);
	assert.doesNotMatch(o.ghLog(), /pullRequest\(number:48[01]\)/, "a session's spec PR is not looked up");

	o.set({ agents: live(), prs: [prs[0], prs[1], { ...prs[2], state: "MERGED" }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec484-owner"], "the ticket PR's merge ends no session");
	assert.equal(o.read().kids[0].pr, 480);
	assert.equal(o.lookups(), 1, "no unowned open PR, no query");
});

test("dispatch.sh matches a PR by the issue it closes, keeps an owners entry, and leaves a PR of nobody's unowned (#494)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484), { ...spec("spec900-tools-owner", 900), repo: "o/tools" }],
		owners: { "495": "herr-nilsson" },
		agents: live("spec484-owner", "spec900-tools-owner"),
		prs: [
			{ number: 493, headRefName: "fix/reload", state: "OPEN" },
			{ number: 494, headRefName: "999-nothing", state: "OPEN" },
			{ number: 495, headRefName: "427-taken", state: "OPEN" },
			{ number: 496, headRefName: "900-elsewhere", state: "OPEN" },
			{ number: 497, headRefName: "427-merged", state: "MERGED" },
		],
	});
	o.issuesOf({ p493: { closes: [[427, 484]] }, p494: {}, i999: null, p496: {}, i900: {} });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.read().owners, { "493": "spec484-owner", "495": "herr-nilsson" });
	assert.equal(o.lookups(), 1);
	assert.doesNotMatch(o.ghLog(), /pullRequest\(number:49[57]\)/);
});

test("dispatch.sh matches no session by another repo's issue of the same number, closed or parent (#494)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484)],
		owners: {},
		agents: live("spec484-owner"),
		prs: [
			{ number: 493, headRefName: "fix/closes-foreign", state: "OPEN" },
			{ number: 494, headRefName: "fix/foreign-parent", state: "OPEN" },
			{ number: 495, headRefName: "427-foreign-parent", state: "OPEN" },
			{ number: 496, headRefName: "fix/local-parent", state: "OPEN" },
		],
	});
	o.issuesOf({ p493: { closes: [["o/other#484"]] }, p494: { closes: [[427, "o/other#484"]] }, p495: {}, i427: { parent: "o/other#484" }, p496: { closes: [["o/other#7", 484]] } });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.read().owners, { "496": "spec484-owner" });
	assert.equal(o.lookups(), 1);
	assert.match(o.ghLog(), /nodes\{number repository\{nameWithOwner\} parent\{number repository\{nameWithOwner\}\}\}/);
	assert.match(o.ghLog(), /i427:issue\(number:427\)\{number parent\{number repository\{nameWithOwner\}\}\}/);
});

test("dispatch.sh leaves a PR an adopted session lists to that session (#494)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484)],
		owners: {},
		agents: live("spec484-owner"),
		prs: [{ number: 492, headRefName: "427-reload", state: "OPEN" }],
		adopted: [{ name: "kid-b", pr: 492, state: "working" }],
	});
	o.issuesOf({ p492: {}, i427: { parent: 484 } });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.read().owners?.["492"], undefined);
	assert.equal(o.lookups(), 0);
});

test("dispatch.sh leaves a session's other spec PR to the adopted session listing it, but not the session's own PR (#494)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484)],
		owners: {},
		agents: live("spec484-owner"),
		prs: [
			{ number: 480, headRefName: "spec/484-board", state: "OPEN" },
			{ number: 481, headRefName: "spec/484-follow-up", state: "OPEN" },
		],
		adopted: [{ name: "kid-a", pr: 480, state: "working" }, { name: "kid-b", pr: 481, state: "working" }],
	});
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.read().owners, { "480": "spec484-owner" });
});

test("dispatch.sh takes a PR number an adopted session of another repo lists as no claim on this repo's PR (#532)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484)],
		owners: {},
		agents: live("spec484-owner"),
		prs: [
			{ number: 481, headRefName: "spec/484-a", state: "OPEN" },
			{ number: 480, headRefName: "spec/484-b", state: "OPEN" },
		],
		adopted: [{ name: "kid-b", repo: "o/tools", pr: 481, state: "working" }],
	});
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.read().kids[0].pr, 481);
});

test("dispatch.sh takes a session's own spec PR over a newer one an adopted session lists (#532)", () => {
	const o = org();
	o.set({
		kids: [spec("spec484-owner", 484)],
		owners: {},
		agents: live("spec484-owner"),
		// Newest first, as gh lists them.
		prs: [
			{ number: 481, headRefName: "spec/484-follow-up", state: "OPEN" },
			{ number: 480, headRefName: "spec/484-board", state: "OPEN" },
		],
		adopted: [{ name: "kid-b", pr: 481, state: "working" }],
	});
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.read().kids[0].pr, 480);
	assert.deepEqual(o.read().owners, { "480": "spec484-owner" });
});

test("dispatch.sh looks up no PR's issues when no session of this repo could match (#494)", () => {
	const o = org();
	o.set({
		kids: [{ ...spec("spec900-tools-owner", 900), repo: "o/tools" }],
		owners: {},
		agents: live("spec900-tools-owner"),
		prs: [{ number: 492, headRefName: "427-reload", state: "OPEN" }],
	});
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.equal(o.lookups(), 0);
});

test("dispatch.sh goes on with its round when the lookup of a PR's issues fails (#494)", () => {
	const o = org();
	o.set({ kids: [spec("spec484-owner", 484)], owners: {}, agents: live("spec484-owner"), prs: [{ number: 492, headRefName: "427-reload", state: "OPEN" }] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /could not look up the issues of the open PRs: gh: HTTP 502/);
	assert.equal(o.read().owners?.["492"], undefined);
});

test("dispatch.sh drops a dead session with no spec PR once its issue is closed, and holds it while the issue is on-hold or unreadable", () => {
	const o = org();
	o.set({
		kids: [
			{ name: "spec30-owner", role: "implementation", issue: 30, tab: "#30 Kept label", state: "working" },
			{ name: "spec31-owner", role: "implementation", issue: 31, state: "working" },
			{ name: "spec32-owner", role: "implementation", issue: 32, state: "working" },
			{ name: "spec33-owner", role: "implementation", issue: 33, state: "working" },
		],
	});
	o.issue(31, { state: "closed" });
	o.issue(32, { labels: ["ready-for-agent", "on-hold"] });
	fs.writeFileSync(path.join(o.T, "issue-33.json"), "not JSON");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), owners(30));
	assert.ok(o.herdr().some((c) => c.endsWith("--label #30 Kept label --no-focus")), "its own tab's label");
	assert.match(r.out, /could not read #33, not restarting spec33-owner/);
	assert.match(o.ghLog(), /^api repos\/\{owner\}\/\{repo\}\/issues\/31$/m, "read over REST");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), owners(30, 32, 33));
	o.issue(32, {});
	o.set({ agents: live("spec30-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(30, 32), "off hold: it resumes");
	assert.ok(o.herdr().some((c) => c.endsWith("--label #32 --no-focus")), "no label, no title: the bare #<n>");
});

test("dispatch.sh restarts another repo's session in that repo's checkout, judged by that repo's issue and PRs", () => {
	const o = org();
	const other = path.join(o.T, "tools");
	const kid = { name: "spec12-tools-owner", role: "implementation", issue: 12, repo: "o/tools", title: "Stale lock", state: "working" };
	o.set({ kids: [kid], owners: {} });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), [], "no checkout of o/tools");
	assert.match(o.inbox().join(), /could not start spec12-tools-owner .*no checkout of o\/tools/);
	assert.match(o.ghLog(), /^api repos\/o\/tools\/issues\/12$/m);

	fs.mkdirSync(other);
	for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/o/tools.git"]]) spawnSync("git", args, { cwd: other });
	fs.rmSync(path.join(o.state, "herr-nilsson", "dispatch", `${NILSSON}.failed`));
	o.run();
	assert.ok(o.herdr().includes(`tab create --workspace w1 --cwd ${other} --label #12 Stale lock --no-focus`));
	assert.match(o.herdr().at(-1)!, /^agent prompt spec12-tools-owner \/implement-spec 12 — .*o\/tools#12.*mail\.sh claim spec12-tools-owner/);

	// Its PR is that repo's: merged and the session gone, it is dropped, and never an owner entry of this repo's train.
	fs.writeFileSync(path.join(o.T, "prs-tools.json"), JSON.stringify([{ number: 45, headRefName: "spec/12-lock", state: "MERGED" }]));
	o.run();
	assert.deepEqual(o.read().kids, []);
	assert.equal(o.read().owners?.["45"], undefined);
	assert.equal(o.started().length, 1);
});

test("dispatch.sh leaves an agent on neither board file to tingfinn, which owns the tabs: it mails nothing (#353)", () => {
	const o = org();
	o.set({
		agents: [
			{ name: NILSSON, tab_id: "w1:t1" },
			{ name: "kid-a", tab_id: "w1:t3" },
			{ name: "kid-b", tab_id: "w1:t3" },
			{ name: "spec7-owner" },
			{ name: "elsewhere", workspace_id: "w2" },
			{ name: "grill-search", tab_id: "w1:t4" },
		],
		adopted: [{ name: "kid-b", state: "working" }],
		kids: [{ name: "spec7-owner", role: "implementation", issue: 7, state: "working" }],
	});
	assert.equal(o.run().code, 0);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.inbox(), []);
	// A spec session herr-nilsson started is listed, not reported.
	assert.deepEqual(o.read().kids.at(-1), { name: "grill-search", role: "spec", title: "search", tab: "grill search", state: "grilling" });
});

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;
const yes = (issue: number, more: Partial<Entry> = {}): Entry => ({ issue, approved: "2026-12-20T08:00:00.000Z", how: "test", ...more });
const impl = (issue: number, more: Partial<Kid> = {}): Kid => ({ name: `spec${issue}-owner`, role: "implementation", issue, state: "working", ...more });
const rounds = (o: ReturnType<typeof org>, n = 3) => {
	for (let i = 0; i < n; i++) assert.equal(o.run().code, 0);
};

test("dispatch.sh never starts what David has not approved: not Urgent, not marked next, not with an old .start-approved file (#686)", () => {
	const o = org();
	o.work([{ n: 12, priority: "Urgent", tickets: [13] }, { n: 14, priority: "Urgent" }], { approved: false });
	fs.mkdirSync(path.join(o.state, "pibbi"), { recursive: true });
	fs.writeFileSync(path.join(o.state, "pibbi", "next.json"), JSON.stringify({ version: 1, marks: [{ repo: "o/x", issue: 12, at: "2026-12-22T07:00:00Z" }] }));
	fs.writeFileSync(path.join(o.state, "herr-nilsson", "dispatch", "o_x.start-approved"), "Approved 2026-12-01T00:00:00Z\n");
	rounds(o);
	assert.deepEqual(o.herdr(), []);
	assert.deepEqual(o.specSlots(), []);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh does not start an issue opened after another was approved (#686)", () => {
	const o = org();
	o.work([{ n: 12, priority: "Low" }]);
	o.work([{ n: 12, priority: "Low" }, { n: 14, priority: "Urgent" }], { approved: false });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(12));
});

test("dispatch.sh starts nothing on a missing, unreadable or malformed approval record, and says so once until it was fine again (#686)", () => {
	const breaks: [string, (file: string) => void][] = [
		["missing", () => {}],
		["unreadable", (file) => fs.mkdirSync(file)],
		["malformed", (file) => fs.writeFileSync(file, '{"version":1,"entries":[{"issue":12}]}')],
	];
	for (const [what, breakIt] of breaks) {
		const o = org();
		o.work([{ n: 12, tickets: [13] }]);
		o.set({ kids: [impl(30)] });
		const good = fs.readFileSync(o.record(), "utf8");
		const broken = () => {
			fs.rmSync(o.record(), { recursive: true });
			breakIt(o.record());
		};
		broken();
		rounds(o);
		assert.deepEqual(o.started(), [], `${what}: neither new work nor a restart`);
		assert.deepEqual(o.specSlots(), [], what);
		assert.equal(o.inbox().length, 1, `${what}: ${o.inbox().join("\n")}`);
		assert.match(o.inbox()[0], /^from dispatcher: starting and restarting nothing in o\/x: .*o_x\.approvals\.json/, what);

		fs.rmSync(o.record(), { recursive: true, force: true });
		fs.writeFileSync(o.record(), good);
		assert.equal(o.run().code, 0);
		assert.deepEqual(o.started().sort(), owners(12, 30), `${what}: fine again`);
		assert.equal(o.inbox().length, 1, what);
		o.set({ agents: live("spec12-owner", "spec30-owner") });
		broken();
		rounds(o, 2);
		assert.equal(o.inbox().length, 2, `${what}: told again after it was fine in between`);
	}
});

test("dispatch.sh starts an approved spec and an approved standalone ticket; an approved but blocked, held or paused one waits (#686)", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }, { n: 14 }, { n: 16, blockedBy: [14] }, { n: 18 }]);
	fs.writeFileSync(o.orders, "- hold-spec: #18 not yet\n");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), owners(12, 14));
	assert.deepEqual(o.entries().map((e) => [e.issue, ISO.test(e.started ?? "")]).sort(), [[12, true], [14, true], [16, false], [18, false]], "a start is recorded");
	const paused = org();
	paused.work([{ n: 12 }]);
	paused.pause();
	rounds(paused);
	assert.deepEqual(paused.started(), []);
});

test("dispatch.sh records no start for one that failed (#686)", () => {
	const o = org();
	o.work([{ n: 12 }]);
	o.failStart();
	assert.equal(o.run().code, 0);
	assert.equal(o.entries()[0].started, undefined);
});

test("dispatch.sh --approve records several at once, which all start; one withdrawn before the start does not (#686)", () => {
	const o = org();
	o.work([{ n: 12, title: "Snapshot", tickets: [13] }, { n: 14, title: "Search" }, { n: 16, title: "Export" }], { approved: false });
	const r = o.run(["--approve", "12", "#14", "16", "--how", "all three, he said"]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /#12 Snapshot/);
	assert.match(r.out, /#14 Search/);
	assert.deepEqual(o.entries().map((e) => [e.issue, e.how]), [[12, "all three, he said"], [14, "all three, he said"], [16, "all three, he said"]]);
	assert.match(o.entries()[0].approved, ISO);
	assert.deepEqual(o.herdr(), [], "approving starts nothing itself");

	const w = o.run(["--withdraw", "16"]);
	assert.equal(w.code, 0, w.err);
	assert.equal(o.entries()[2].end, "withdrawn");
	assert.equal(o.run(["--withdraw", "16"]).code, 1, "nothing to withdraw");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), owners(12, 14));
});

test("dispatch.sh --approve records nothing without a number, an order, or for one that is not in it; a pause line does not stop it (#686)", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }, { n: 14, blockedBy: [12] }, { n: 16, labels: [] }], { approved: false });
	o.issue(13, { parent: 12 });
	const nothing = (args: string[], code: number, message: RegExp) => {
		const r = o.run(["--approve", ...args]);
		assert.equal(r.code, code, `${args} ${r.out} ${r.err}`);
		assert.match(r.err, message);
		assert.deepEqual(o.entries(), [], `${args}`);
	};
	nothing([], 2, /--approve <n>/);
	nothing(["12", "16"], 1, /#16 .*ready-for-agent/);
	nothing(["13"], 1, /#13 is a ticket of #12: approve #12/);
	nothing(["99"], 1, /#99/);
	fs.writeFileSync(path.join(o.T, "work-fail"), "");
	nothing(["12"], 1, /order/);
	assert.equal(o.run(["--list"]).code, 1);
	fs.rmSync(path.join(o.T, "work-fail"));

	o.pause();
	const r = o.run(["--approve", "12", "14"]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /#14 issue 14.*blocked by #12/);
	assert.match(r.out, /paused: the user said stop/);
	const before = fs.readFileSync(o.record(), "utf8");
	assert.equal(o.run(["--approve", "12"]).code, 0);
	assert.deepEqual(o.entries(), JSON.parse(before).entries, "approving an approved one changes nothing");
});

test("dispatch.sh --list shows the approved in order, the approved that wait and why, and what waits for a yes (#686)", () => {
	const o = org();
	o.work([{ n: 12, title: "Snapshot", priority: "High" }, { n: 14, title: "Search", priority: "High", blockedBy: [16] }, { n: 16, title: "Export", priority: "Low" }, { n: 18, title: "Running", priority: "Low" }], { approved: false });
	o.approve([12, 14]);
	o.set({ kids: [impl(18)] });
	const before = [o.record(), o.sessions].map((f) => fs.readFileSync(f, "utf8"));
	const r = o.run(["--list"]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /^Approved, in the order the dispatcher starts them[^\n]*\n 1\. #12 Snapshot[^\n]*\nApproved, waiting\n {2}#14 Search[^\n]*blocked by #16[^\n]*\nWaiting for David's yes[^\n]*\n {2}#16 Export/);
	assert.doesNotMatch(r.out, /#18/);
	assert.deepEqual([o.record(), o.sessions].map((f) => fs.readFileSync(f, "utf8")), before);
	assert.deepEqual(o.herdr(), []);
});

test("dispatch.sh starts an approved item that a branch shows as started but no session works on (#686)", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }, { n: 14 }, { n: 16 }], { branches: ["spec/12-begun", "spec/14-begun", "spec/16-begun"], approved: false });
	o.writeRecord([yes(12), yes(14), yes(16)]);
	o.set({
		adopted: [{ name: "davids", issue: 14, state: "working" }],
		prs: [{ number: 40, headRefName: "spec/12-first-try", state: "MERGED", closedAt: "2026-12-01T00:00:00Z" }],
		agents: live("spec16-owner"),
	});
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(12), "a PR merged before the approval does not exclude it");
});

test("dispatch.sh restarts a dead session with approved, unfinished work without a new yes (#686)", () => {
	const o = org();
	o.work([{ n: 12, tickets: [13] }]);
	o.writeRecord([yes(12, { started: "2026-12-21T08:00:00.000Z" })]);
	o.set({ kids: [impl(12)], prs: [{ number: 41, headRefName: "spec/12-x", state: "OPEN" }] });
	o.issue(12, { blockedBy: ["OPEN"], labels: ["on-hold"] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(12), "with a spec PR, neither a blocker nor on-hold holds it");
	assert.equal(o.entries()[0].started, "2026-12-21T08:00:00.000Z");
});

test("dispatch.sh ends a finished item's approval and does not start it again: merged or closed PR, closed issue, --finish (#686)", () => {
	const o = org();
	const closedAt = "2026-12-21T09:00:00Z";
	o.work([{ n: 12 }, { n: 14 }, { n: 16 }, { n: 18 }]);
	o.writeRecord([yes(12), yes(14), yes(16), yes(18)]);
	o.set({
		kids: [impl(12), impl(14), impl(16), impl(18)],
		prs: [
			{ number: 41, headRefName: "spec/12-x", state: "MERGED", closedAt },
			{ number: 42, headRefName: "spec/14-x", state: "CLOSED", closedAt },
			{ number: 43, headRefName: "spec/16-x", state: "OPEN" },
		],
	});
	o.issue(16, { state: "CLOSED" });
	assert.equal(o.run(["--finish", "18"]).code, 0);
	rounds(o);
	assert.deepEqual(o.started(), []);
	assert.deepEqual(o.read().kids, []);
	assert.deepEqual(o.entries().map((e) => [e.issue, e.end]), [[12, "finished"], [14, "finished"], [16, "finished"], [18, "finished"]]);
	// A new yes starts it again.
	o.work([{ n: 18 }], { approved: false });
	assert.equal(o.run(["--approve", "18"]).code, 0);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(18));
});

test("dispatch.sh ends the approval of an item with no session when its PR or issue closed, so a reopened issue needs a new yes (#686)", () => {
	const o = org();
	o.writeRecord([yes(12), yes(14), yes(16)]);
	o.issue(14, { state: "CLOSED" });
	o.set({ prs: [{ number: 41, headRefName: "spec/12-x", state: "MERGED", closedAt: "2026-12-21T09:00:00Z" }, { number: 42, headRefName: "spec/16-x", state: "MERGED", closedAt: "2026-12-01T00:00:00Z" }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.entries().map((e) => [e.issue, e.end]), [[12, "finished"], [14, "finished"], [16, undefined]], "a PR closed before the approval ends nothing");
	o.issue(14, {});
	o.work([{ n: 14 }], { approved: false });
	rounds(o, 2);
	assert.deepEqual(o.started(), []);
});

test("dispatch.sh does not restart a dead session whose approval is withdrawn or that is parked or held by the standing orders, PR or not (#686)", () => {
	const o = org();
	o.writeRecord([yes(12, { ended: "2026-12-21T08:00:00.000Z", end: "withdrawn" }), yes(14), yes(16), yes(18)]);
	o.set({ adopted: [], kids: [impl(12), impl(14), impl(16), impl(18)], prs: [{ number: 41, headRefName: "spec/18-x", state: "OPEN" }] });
	const decided = JSON.parse(fs.readFileSync(o.decisions, "utf8"));
	fs.writeFileSync(o.decisions, JSON.stringify({ ...decided, parked: [{ name: "spec14-owner", reason: "later" }] }));
	fs.writeFileSync(o.orders, "- hold-spec: #16 wait\n- hold-spec: #18 wait\n");
	rounds(o);
	assert.deepEqual(o.started(), []);
	assert.deepEqual(o.read().kids.map((k: Kid) => k.issue), [14, 16, 18], "the withdrawn one is dropped, the held ones kept");
	fs.rmSync(o.orders);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), owners(16, 18));
});

test("dispatch.sh holds a dead session with no spec PR while it has an open blocker or is labelled on-hold (#686)", () => {
	const o = org();
	o.set({ kids: [impl(12), impl(14), impl(16)] });
	o.issue(12, { blockedBy: ["OPEN"] });
	o.issue(14, { labels: ["on-hold"] });
	o.issue(16, { blockedBy: ["CLOSED"] });
	rounds(o, 1);
	assert.deepEqual(o.started(), owners(16));
	o.issue(12, { blockedBy: ["CLOSED"] });
	o.issue(14, {});
	o.set({ agents: live("spec16-owner") });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), owners(12, 14, 16));
});

test("dispatch.sh keeps a dead session nobody approved, and restarts it once David does (#686)", () => {
	const o = org();
	o.set({ kids: [impl(12)] });
	o.writeRecord([]);
	o.work([{ n: 12 }], { approved: false });
	rounds(o);
	assert.deepEqual(o.started(), []);
	assert.equal(o.read().kids.length, 1);
	assert.equal(o.run(["--approve", "12"]).code, 0);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(12));
});

test("dispatch.sh starts nothing over several rounds for a blocked, paused issue without a PR whose dead session is listed (#566, #686)", () => {
	const o = org();
	o.work([{ n: 559 }, { n: 566, blockedBy: [559], tickets: [567] }], { approved: false });
	o.approve([566]);
	o.set({ kids: [impl(566)] });
	o.issue(566, { blockedBy: ["OPEN"] });
	fs.writeFileSync(o.orders, "- hold-spec: #566 paused until #559 is in\n");
	rounds(o, 4);
	assert.deepEqual(o.started(), []);
	assert.deepEqual(o.specSlots(), []);
	assert.equal(o.read().kids.length, 1);
	assert.equal(o.entries()[0].end, undefined);
});

test("dispatch.sh judges another repo's session by that repo's approval record (#686)", () => {
	const o = org();
	const tools = path.join(o.T, "tools");
	fs.mkdirSync(tools);
	for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/o/tools.git"]]) assert.equal(spawnSync("git", args, { cwd: tools }).status, 0);
	o.set({ kids: [impl(5, { name: "spec5-owner", repo: "o/tools" })] });
	o.writeRecord([], "o/tools");
	o.writeRecord([yes(5)]);
	rounds(o, 2);
	assert.deepEqual(o.started(), [], "this repo's #5 is another issue");
	o.writeRecord([yes(5)], "o/tools");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(5));
});

test("dispatch.sh records the running work once when the gate is taken into use, and nothing unstarted, parked, held or dead (#686)", () => {
	const o = org();
	fs.rmSync(o.taken);
	fs.rmSync(o.record());
	o.work([{ n: 12 }, { n: 14 }, { n: 16 }, { n: 18 }, { n: 20 }, { n: 22 }, { n: 24 }, { n: 26 }], { approved: false });
	o.set({ adopted: [] });
	const decided = JSON.parse(fs.readFileSync(o.decisions, "utf8"));
	fs.writeFileSync(o.decisions, JSON.stringify({ ...decided, parked: [{ name: "spec14-owner", reason: "later" }] }));
	// Written past `set`, which approves what it lists.
	const kids = [impl(12), impl(14), impl(16), impl(18), impl(20), impl(22, { name: "old-name" })];
	fs.writeFileSync(o.sessions, JSON.stringify({ version: 1, repo: "o/x", kids, owners: {} }));
	o.set({
		prs: [{ number: 41, headRefName: "spec/18-x", state: "MERGED", closedAt: "2026-12-21T09:00:00Z" }],
		// #20 has no live agent: dead. #24 lives, listed by no session yet.
		agents: [...live("spec12-owner", "spec14-owner", "spec16-owner", "spec18-owner", "old-name"), { name: "spec24-owner", tab_id: "w1:t9" }, { name: "spec26-owner", workspace_id: "w2" }],
	});
	fs.writeFileSync(o.orders, "- hold-spec: #16 wait\n");
	o.issue(22, { labels: ["on-hold"] });
	rounds(o, 2);
	assert.deepEqual(o.entries().map((e) => [e.issue, e.how, ISO.test(e.started ?? "")]).sort(), [[12, "was running", true], [24, "was running", true]]);
	assert.equal(o.inbox().length, 1, o.inbox().join("\n"));
	assert.match(o.inbox()[0], /^from dispatcher: from now on nothing new starts in o\/x without David's yes.*#12, #24/s);
	assert.deepEqual(o.started(), [], "neither the unstarted nor the dead one");

	// A record lost later is missing, not taken into use again.
	fs.rmSync(o.record());
	rounds(o, 2);
	assert.ok(!fs.existsSync(o.record()));
	assert.match(o.inbox()[1], /starting and restarting nothing in o\/x/);
});

test("dispatch.sh neither restarts nor takes into use while the standing orders cannot be read (#686)", () => {
	const dead = org();
	dead.set({ kids: [impl(12)] });
	fs.mkdirSync(dead.orders);
	rounds(dead, 2);
	assert.deepEqual(dead.started(), []);
	fs.rmdirSync(dead.orders);
	assert.equal(dead.run().code, 0);
	assert.deepEqual(dead.started(), owners(12));

	const first = org();
	fs.rmSync(first.taken);
	fs.rmSync(first.record());
	first.set({ agents: live("spec12-owner") });
	fs.mkdirSync(first.orders);
	rounds(first, 2);
	assert.ok(!fs.existsSync(first.record()) && !fs.existsSync(first.taken));
	assert.equal(first.inbox().length, 1);
});

test("dispatch.sh mails once that a bad record keeps the gate from being taken into use (#686)", () => {
	const o = org();
	fs.rmSync(o.taken);
	fs.writeFileSync(o.record(), "{");
	rounds(o);
	assert.ok(!fs.existsSync(o.taken));
	assert.equal(o.inbox().length, 1, o.inbox().join("\n"));
	assert.match(o.inbox()[0], /starting and restarting nothing in .*o_x\.approvals\.json/);
});

test("dispatch.sh sends the list of what it took into use again until the mail goes out (#686)", () => {
	const o = org();
	fs.rmSync(o.taken);
	fs.rmSync(o.record());
	o.set({ agents: live("spec12-owner") });
	const box = path.join(o.state, "herr-nilsson", "mail", NILSSON);
	fs.renameSync(box, `${box}.away`);
	fs.writeFileSync(path.join(o.T, "prompt-fail"), "");
	o.run();
	assert.ok(fs.existsSync(o.taken));
	fs.rmSync(path.join(o.T, "prompt-fail"));
	fs.rmSync(box, { recursive: true, force: true });
	fs.renameSync(`${box}.away`, box);
	rounds(o, 2);
	assert.equal(o.inbox().length, 1, o.inbox().join("\n"));
	assert.match(o.inbox()[0], /from now on nothing new starts.*#12/s);
});

test("dispatch.sh writes the record even with nothing running, and takes nothing into use while it cannot read an issue (#686)", () => {
	const o = org();
	fs.rmSync(o.taken);
	fs.rmSync(o.record());
	o.set({ agents: live("spec12-owner") });
	fs.writeFileSync(path.join(o.T, "issue-12.json"), "no json");
	rounds(o, 2);
	assert.ok(!fs.existsSync(o.record()) && !fs.existsSync(o.taken));
	o.issue(12, { state: "CLOSED" });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.entries(), []);
	assert.ok(fs.existsSync(o.record()) && fs.existsSync(o.taken));
});

test("dispatch.sh counts a session with a live restart mark as alive: not dropped, restarted or started twice, until it expires", () => {
	const o = org();
	const mark = (name: string, expires: number) => {
		const dir = path.join(o.state, "pibbi", "restarting");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ name, expires }));
	};
	const now = Date.parse("2026-12-22T08:00:00Z");
	o.set({
		kids: [
			{ name: "spec12-owner", role: "implementation", issue: 12, tab: "spec12-owner", state: "working" },
			{ name: "spec7-owner", role: "implementation", issue: 7, pr: 44, state: "working" },
			{ name: "grill-search", role: "spec", tab: "grill search", state: "grilling" },
		],
		prs: [{ number: 44, headRefName: "spec/7-search", state: "MERGED" }],
	});
	for (const name of ["spec12-owner", "spec7-owner", "grill-search"]) mark(name, now + 60_000);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.herdr(), [], "nothing closed or started");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec12-owner", "spec7-owner", "grill-search"], "nothing dropped");

	for (const name of ["spec12-owner", "spec7-owner", "grill-search"]) mark(name, now - 1);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), ["spec12-owner"], "restarted as before");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec12-owner"], "the merged and the gone are dropped");
});

// A state file as a session publishes it (extensions/session-state.ts), by default of this test's own, live process.
const publish = (o: ReturnType<typeof org>, file: string, state: { name: string | null; pid?: number; started?: string }) => {
	const dir = path.join(o.state, "pibbi", "sessions");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, file), `${JSON.stringify({ pid: process.pid, started: startTime(process.pid), ...state })}\n`);
};
// What a session of an earlier boot, or one that died, leaves: its pid runs nothing, or another process.
const publishStale = (o: ReturnType<typeof org>, name: string) => {
	publish(o, "1111.json", { name, pid: spawnSync("true").pid });
	publish(o, "2222.json", { name, started: "1" });
	publish(o, "5555.json", { name, pid: spawnSync("true").pid, started: "" });
};
const listed = (n: number): Kid => ({ name: `spec${n}-owner`, role: "implementation", issue: n, tab: "kid tab", state: "working" });

test("published.sh reads all the state files with one jq and prints only those of live processes (#682)", () => {
	const T = tmpDir("published-");
	const root = path.join(T, "pibbi");
	const dir = path.join(root, "sessions");
	const jq = spawnSync("bash", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim();
	fs.writeFileSync(path.join(T, "jq"), `#!/usr/bin/env bash\necho >>"${T}/jq.log"\nexec ${jq} "$@"\n`, { mode: 0o755 });
	const run = () => {
		fs.rmSync(path.join(T, "jq.log"), { force: true });
		const r = spawnSync("bash", ["-c", 'source "$1"; live_states "$2"', "_", path.join(path.dirname(SCRIPT), "published.sh"), root], {
			env: { ...process.env, PATH: `${T}:${process.env.PATH}` },
			encoding: "utf8",
		});
		assert.equal(r.status, 0, r.stderr);
		assert.equal(r.stderr, "");
		assert.equal(fs.readFileSync(path.join(T, "jq.log"), "utf8"), "\n", "one jq");
		return r.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line).name);
	};
	assert.deepEqual(run(), [], "no directory");
	fs.mkdirSync(dir, { recursive: true });
	assert.deepEqual(run(), [], "no files");
	const live = { pid: process.pid, started: startTime(process.pid) };
	const files = {
		"00": '{"pid":', // no newline: must not take the next file with it
		"01": `${JSON.stringify({ ...live, name: "a b\\n" })}\n`,
		"02": "",
		"03": "[1]\n",
		"04": "3\n",
		"05": "{broken\n",
		"06": `${JSON.stringify({ ...live, pid: spawnSync("true").pid, name: "dead" })}\n`,
		"07": `${JSON.stringify({ ...live, started: "1", name: "reused" })}\n`,
		"08": `${JSON.stringify({ ...live, started: "", name: "empty" })}\n`,
		"09": `${JSON.stringify({ pid: process.pid, name: "missing" })}\n`,
		"10": `${JSON.stringify({ ...live, name: "last" })}\n`,
	};
	for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${file}.json`), text);
	assert.deepEqual(run(), ["a b\\n", "last"]);
});

test("dispatch.sh starts, closes and drops nothing for sessions both named in herdr and published (#682)", () => {
	const o = org();
	o.set({ kids: [listed(12)], agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec12-owner", tab_id: "w1:t3" }] });
	publish(o, "3333.json", { name: "spec12-owner" });
	publish(o, "4444.json", { name: NILSSON });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.herdr(), [], "nothing closed or started");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec12-owner"]);
});

test("dispatch.sh counts a session whose published process lives as alive, though herdr has no agent of its name (#682)", () => {
	const o = org();
	o.set({ kids: [listed(12)] });
	publish(o, "3333.json", { name: "spec12-owner" });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.herdr(), [], "nothing closed or started");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec12-owner"], "not dropped");
});

test("dispatch.sh starts no second session after a reboot: herdr's agent has no name, the new process has published one, beside the earlier boot's files (#682)", () => {
	const o = org();
	o.set({ kids: [listed(12)], agents: [{ name: NILSSON, tab_id: "w1:t1" }, { tab_id: "w1:t3" }] });
	publishStale(o, "spec12-owner");
	publish(o, "3333.json", { name: "spec12-owner" });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.herdr(), [], "nothing closed or started");
});

test("dispatch.sh neither starts nor lists as about to start approved work whose session is live only in a published file (#682)", () => {
	const o = org();
	o.work([{ n: 12, title: "Snapshot" }, { n: 13, title: "Search" }]);
	publish(o, "3333.json", { name: "spec12-owner" });
	const list = o.run(["--list"]);
	assert.equal(list.code, 0, list.err);
	assert.match(list.out, /1\. #13 Search/);
	assert.doesNotMatch(list.out, /#12/);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), owners(13));
});

test("dispatch.sh restarts a session of which only stale published files are left (#682)", () => {
	const o = org();
	o.set({ kids: [listed(12)] });
	publishStale(o, "spec12-owner");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), owners(12));
});

test("dispatch.sh goes on with its round over a broken, an empty and a nameless published file (#682)", () => {
	const o = org();
	o.set({ kids: [listed(12)] });
	publish(o, "3333.json", { name: null });
	fs.writeFileSync(path.join(o.state, "pibbi", "sessions", "1.json"), '{"pid":');
	fs.writeFileSync(path.join(o.state, "pibbi", "sessions", "2.json"), "");
	fs.writeFileSync(path.join(o.state, "pibbi", "sessions", "4.json"), "[1]\n");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), owners(12));
});

test("dispatch.sh leaves a parked session alone: not restarted, dropped or started anew, until it is dropped from parked (#457)", () => {
	const o = org();
	const park = (names: string[]) => fs.writeFileSync(o.decisions, JSON.stringify({ version: 1, repo: "o/x", waiting: [], plan: [],
		parked: [...names.map((name) => ({ name, reason: "later", since: "2026-12-22T08:00:00Z" })), { name: "spec13-owner", machine: "laptop", reason: "later" }] }));
	o.set({
		kids: [
			{ name: "spec12-owner", role: "implementation", issue: 12, tab: "#12 x", state: "working" },
			{ name: "spec7-owner", role: "implementation", issue: 7, pr: 44, state: "working" },
			{ name: "grill-search", role: "spec", tab: "grill search", state: "grilling" },
		],
		prs: [{ number: 44, headRefName: "spec/7-search", state: "MERGED" }],
	});
	o.work([{ n: 9, priority: "High" }]);
	park(["spec9-owner", "spec12-owner", "spec7-owner", "grill-search"]);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.herdr(), [], "nothing closed or started");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), ["spec12-owner", "grill-search"], "only the merged one is dropped");

	park([]);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started().sort(), ["spec12-owner", "spec9-owner"], "restarted and started as before");
});

test("a session parked with a machine holds back its issue, by its name or by the entry on that machine (#457)", () => {
	const o = org();
	o.work([{ n: 13, title: "Snapshot" }, { n: 14, title: "Search" }, { n: 16, title: "Export" }]);
	o.set({ adopted: [{ name: "davids", machine: "laptop", issue: 14, state: "working" }, { name: "davids", issue: 16, state: "working" }] });
	const decided = JSON.parse(fs.readFileSync(o.decisions, "utf8"));
	fs.writeFileSync(o.decisions, JSON.stringify({ ...decided, parked: ["spec13-owner", "davids"].map((name) => ({ name, machine: "laptop", reason: "later" })) }));
	const r = o.run(["--list"]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /1\. #16 Export/);
	assert.doesNotMatch(r.out, /#13|#14/);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(16));
});

test("dispatch.sh starts no second card session while the last one is being restarted", () => {
	const o = org();
	o.at("2026-12-22T11:00:00");
	o.sweep({ issues: [{ n: 2 }], values: VALUES });
	fs.mkdirSync(path.join(o.state, "pibbi", "restarting"), { recursive: true });
	fs.writeFileSync(path.join(o.state, "pibbi", "restarting", "ask-priorities-x.json"), JSON.stringify({ name: "ask-priorities-x", expires: Date.parse("2026-12-22T11:01:00Z") }));
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), []);
	fs.rmSync(path.join(o.state, "pibbi"), { recursive: true });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), ["ask-priorities-x"]);
});

test("dispatch.sh refuses bad arguments with exit 2, and a second dispatcher for the same orchestrator with exit 3", () => {
	const o = org();
	assert.equal(o.run(["--notify", NILSSON]).code, 2);
	assert.equal(o.run(["--bogus"]).code, 2);
	const lock = spawnSync("bash", ["-c", `mkdir -p "$(dirname "$1")"; exec 9>"$1"; flock -n 9; bash "$2" --notify ${NILSSON} --decisions "$3" --sessions "$4" --once; exit $?`, "_", path.join(o.T, "state", "herr-nilsson", "dispatch", `${NILSSON}.lock`), SCRIPT, o.decisions, o.sessions], {
		cwd: o.repo,
		env: { ...process.env, XDG_STATE_HOME: path.join(o.T, "state") },
		encoding: "utf8",
	});
	assert.equal(lock.status, 3, lock.stderr);
});

const mails = (o: ReturnType<typeof org>) => o.inbox().map((m) => m.match(/from dispatcher: .*/)![0]);

test("dispatch.sh's card leaves out an issue that inherits a Priority from the work it blocks", () => {
	const o = org();
	o.work([{ n: 2, labels: [] }, { n: 5, labels: [] }, { n: 8, priority: "High", blockedBy: [2] }]);
	o.sweep({ issues: [{ n: 2 }, { n: 5 }], values: VALUES });
	o.at("2026-12-22T10:00:00");
	assert.equal(o.run().code, 0);
	assert.deepEqual(JSON.parse(fs.readFileSync(o.card, "utf8")).issues.map((i: { number: number }) => i.number), [5]);
});

test("dispatch.sh's card covers a repo with only the project field, and names the board an answer is set on", () => {
	const o = org();
	o.sweep({ projects: [{ id: "P_3", number: 3, priority: VALUES }], issues: [
		{ n: 2, title: "Two", items: { P_3: null } },
		{ n: 3, items: { P_3: "Now" } },
		{ n: 4, parent: 3, parentItems: { P_3: "Now" } },
		{ n: 5, title: "Five", parent: 2, items: { P_5: "Now" }, parentItems: { P_3: null } },
		{ n: 6, items: { hidden: "Now" } },
	] });
	o.at("2026-12-22T10:00:00");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	const data = JSON.parse(fs.readFileSync(o.card, "utf8"));
	assert.equal(data.field.project, "P_3");
	assert.equal(data.field.id, "F_P_3");
	assert.deepEqual(data.field.options.map((v: { id: string }) => v.id), ["O_Now", "O_Soon", "O_Someday"]);
	assert.deepEqual(data.issues.map((i: { number: number }) => i.number), [2, 5], "#6 is unread, not unset");
	assert.ok(o.herdr().some((c) => c.includes("The repo's Priority values: Now, Soon, Someday.")));
});

test("dispatch.sh logs the issues the card cannot read, and leaves the day open until it has read them all", () => {
	const o = org();
	const projects = [{ id: "P_3", number: 3, priority: VALUES }];
	const two = { n: 2, title: "Two", items: { P_3: null } };
	const hidden = { n: 6, items: { hidden: "Now" } };
	const asked = () => JSON.parse(fs.readFileSync(o.card, "utf8")).issues.map((i: { number: number }) => i.number);
	const said = (r: { out: string; err: string }) => r.out + r.err;
	const idle = () => o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }] });
	o.at("2026-12-22T10:00:00");
	o.sweep({ projects, issues: [hidden] });
	assert.match(said(o.run()), /could not read the Priority of #6: /);
	assert.equal(cards(o), 0);
	assert.ok(!fs.existsSync(o.card), "the day is not marked done");

	o.sweep({ projects, issues: [two, hidden] });
	o.run();
	assert.equal(cards(o), 1, "a card for the one known to be unset");
	assert.deepEqual(asked(), [2]);
	idle();
	o.run();
	assert.equal(cards(o), 1, "not asked again the same day");

	o.sweep({ projects, issues: [two, { n: 6, items: { P_3: null } }] });
	o.run();
	assert.equal(cards(o), 2, "the one that could be read now");
	assert.deepEqual(asked(), [6]);
	idle();
	o.sweep({ projects, issues: [two, { n: 6, items: { P_3: null } }, { n: 7, items: { P_3: null } }] });
	o.run();
	assert.equal(cards(o), 2, "all read by then: the day was done");
});

test("dispatch.sh logs unread issues once while they stay the same, not every round", async () => {
	const o = org();
	o.sweep({ projects: [{ id: "P_3", number: 3, priority: VALUES }], issues: [{ n: 6, items: { hidden: "Now" } }] });
	const child = spawn("bash", [SCRIPT, "--notify", NILSSON, "--decisions", o.decisions, "--sessions", o.sessions, "--interval", "1"], { cwd: o.repo, env: o.env() });
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.stderr.on("data", (d) => (out += d));
	const rounds = () => o.ghLog().split("\n").filter((l) => l.includes("issues(first:100") && l.includes("parent{number ...v}")).length;
	try {
		for (let i = 0; i < 1200 && rounds() < 3; i++) await new Promise((done) => setTimeout(done, 50)); // up to 60 s: a loaded machine takes over 10
	} finally {
		child.kill();
	}
	assert.ok(rounds() >= 3);
	assert.equal(out.match(/could not read the Priority of #6: /g)?.length, 1);
});

const P3 = [{ id: "P_3", number: 3 }, { id: "P_5", number: 5 }];
const VALUES = ["Now", "Soon", "Someday"];

test("dispatch.sh adds each open issue missing from the lowest-numbered open linked project, at most 10 a round, and sets no Priority", () => {
	const o = org();
	const issues = Array.from({ length: 12 }, (_, i) => ({ n: 100 + i }));
	o.sweep({ projects: [{ id: "P_1", number: 1, closed: true }, ...P3], pages: [[{ n: 1, on: ["P_3"] }, { n: 2, on: ["P_5"] }], issues], values: VALUES });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.added(), [2, 100, 101, 102, 103, 104, 105, 106, 107, 108], "both pages; #1 is on it; #2 is only on another project");
	assert.match(o.ghLog(), /-f project=P_3 /);
	assert.match(o.ghLog(), /--paginate .*issues\(first:100,after:\$endCursor,states:OPEN\)/, "open issues only, which excludes PRs");
	assert.doesNotMatch(o.ghLog(), /setIssueFieldValue|updateIssueFieldValue/);
});

test("dispatch.sh adds nothing in a repo with no open linked project, and uses the project tingfinn was given with --project", () => {
	const o = org();
	o.sweep({ projects: [{ id: "P_1", number: 1, closed: true }], issues: [{ n: 2 }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.added(), []);
	o.sweep({ projects: P3, picked: "P_7", issues: [{ n: 2, on: ["P_3"] }, { n: 4, on: ["P_7"] }] });
	assert.equal(o.run(args(o, "--project", "7")).code, 0);
	assert.deepEqual(o.added(), [2]);
	assert.match(o.ghLog(), /picked:projectV2\(number:7\)/);
	assert.match(o.ghLog(), /-f project=P_7 /);
});

test("dispatch.sh logs a failed add and retries it later, and neither it nor a failed sweep holds up the starts", () => {
	const o = org();
	o.sweep({ projects: P3, issues: [{ n: 2 }, { n: 4 }] });
	fs.writeFileSync(path.join(o.T, "add-fail"), "2");
	o.work([{ n: 12 }]);
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /could not add #2 to the project board: gh: was submitted too quickly/);
	assert.deepEqual(o.started(), ["spec12-owner"]);
	assert.deepEqual(o.added(), [2], "the round's adding stops at a failure");
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec12-owner" }] });
	o.run();
	assert.deepEqual(o.added(), [2, 4], "#2 waits its retry time, #4 does not wait for it");
	fs.rmSync(path.join(o.T, "add-fail"));
	o.at("2026-12-22T08:11:00");
	o.sweep({ projects: P3, issues: [{ n: 2 }, { n: 4, on: ["P_3"] }] });
	o.run();
	assert.deepEqual(o.added(), [2, 4, 2]);

	fs.writeFileSync(path.join(o.T, "sweep-fail"), "");
	o.work([{ n: 12 }, { n: 14 }]);
	const failed = o.run();
	assert.equal(failed.code, 0);
	assert.match(failed.out + failed.err, /could not read the open issues: gh: HTTP 502/);
	assert.deepEqual(o.started(), ["spec12-owner", "spec14-owner"]);
});

const CARD = "ask-priorities-x";
const cards = (o: ReturnType<typeof org>) => o.started().filter((n) => n === CARD).length;
const UNSET: Open[] = [{ n: 2, title: "Two" }, { n: 3, priority: true }, { n: 4, parent: 3, parentPriority: true }, { n: 5, title: "Five", parent: 2 }];

test("dispatch.sh starts one card session at 10:00 for the open issues without their own or a parent's Priority", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T09:59:00");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.herdr(), []);
	o.at("2026-12-22T10:00:00");
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	const calls = o.herdr();
	assert.equal(calls[0], `tab create --workspace w1 --cwd ${o.repo} --label ask priorities --no-focus`);
	assert.equal(calls[1], `agent start ${CARD} --kind pi --pane w1:p9 -- --mcp-project-servers allow`);
	assert.match(calls[2], new RegExp(`^agent prompt ${CARD} Run \\S+/mail\\.sh claim ${CARD}, your inbox\\. `));
	assert.match(calls[2], /read \S+\/priority-card\.md and follow it/);
	assert.ok(calls[2].includes(o.card), "it names the file with the issues");
	assert.match(calls[2], /2 open issues have no Priority: none of their own, none from a parent spec and none from work they block\. The repo's Priority values: Now, Soon, Someday\./);
	assert.match(calls[2], /herr-nilsson-x/);
	const data = JSON.parse(fs.readFileSync(o.card, "utf8"));
	assert.equal(data.date, "2026-12-22");
	assert.equal(data.field.id, "F_prio");
	assert.deepEqual(data.field.options.map((v: { name: string; id: string }) => [v.name, v.id]), [["Now", "O_Now"], ["Soon", "O_Soon"], ["Someday", "O_Someday"]]);
	assert.deepEqual(data.issues, [{ number: 2, id: "I_2", title: "Two", parent: null }, { number: 5, id: "I_5", title: "Five", parent: 2 }]);
	assert.deepEqual(o.read().kids, [{ name: CARD, role: "ask", tab: "ask priorities", title: "priorities", inbox: CARD, state: "working" }]);
});

test("dispatch.sh starts at most one card a day, across restarts, and none while the last one is open", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T23:30:00"); // the machine slept through 10:00
	o.run();
	assert.equal(cards(o), 1);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: CARD }] });
	o.run(); // a new process
	assert.equal(cards(o), 1);
	o.at("2026-12-23T10:05:00");
	o.run();
	assert.equal(cards(o), 1, "yesterday's card is still open");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.name), [CARD]);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }] });
	o.at("2026-12-23T11:00:00");
	o.run();
	assert.equal(cards(o), 2, "asked again about what is still unset, once the old card closed");
	o.run(); // gone without an answer, the same day
	assert.equal(cards(o), 2);
});

test("dispatch.sh takes the card's time from the decisions file, and starts none when nothing is missing", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	const time = (priority_at: string) => fs.writeFileSync(o.decisions, JSON.stringify({ version: 1, repo: "o/x", priority_at }));
	time("14:30");
	o.at("2026-12-22T14:29:00");
	o.run();
	assert.equal(cards(o), 0);
	o.at("2026-12-22T14:30:00");
	o.run();
	assert.equal(cards(o), 1);
	time("soon");
	o.at("2026-12-23T10:00:00");
	o.run();
	assert.equal(cards(o), 2, "an unreadable time is 10:00");

	o.sweep({ issues: [{ n: 3, priority: true }], values: VALUES });
	o.at("2026-12-24T10:00:00");
	o.run();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-24T12:00:00");
	o.run();
	assert.equal(cards(o), 2, "nothing missing at the time: no card that day");

	const none = org();
	none.sweep({ issues: UNSET });
	none.at("2026-12-22T10:00:00");
	none.run();
	assert.deepEqual(none.herdr(), [], "no Priority field: no card");
});

test("dispatch.sh holds the card like any start: until an agent slot is free", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T10:00:00");
	o.machine({ agent: 1 });
	o.work([{ n: 14 }]);
	o.run();
	assert.deepEqual(o.started(), ["spec14-owner"], "the round's start took the free agent slot");
	o.set({ agents: live("spec14-owner") });
	o.run();
	assert.deepEqual(o.started(), ["spec14-owner", CARD]);
});

test("dispatch.sh reads the slots and GitHub's JSON past a warning on stderr", () => {
	const o = org();
	fs.writeFileSync(path.join(o.T, "gh-warns"), "");
	fs.writeFileSync(path.join(o.T, "machine.json"), "{ not json");
	o.work([{ n: 12 }]);
	o.set({ kids: [{ name: "spec30-owner", role: "implementation", issue: 30, state: "working" }] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started().sort(), owners(12, 30), r.out);
});

test("dispatch.sh holds the card while the order cannot be read, and the day stays open", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T10:00:00");
	fs.writeFileSync(path.join(o.T, "work-fail"), "");
	const r = o.run();
	assert.match(r.out, /could not read the order: .*HTTP 502/);
	assert.equal(cards(o), 0);
	assert.ok(!fs.existsSync(o.card), "not counted as sent");
	fs.rmSync(path.join(o.T, "work-fail"));
	o.at("2026-12-22T10:01:00");
	o.run();
	assert.equal(cards(o), 1);
});

test("dispatch.sh mails a failed card start and tries it again later the same day", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T10:00:00");
	o.failStart();
	o.run();
	o.run();
	assert.deepEqual(mails(o), [`from dispatcher: could not start ${CARD} for the Priority card: agent start: pane is not at a shell prompt`]);
	fs.rmSync(path.join(o.T, "start-fail"));
	o.at("2026-12-22T10:11:00");
	o.run();
	assert.equal(cards(o), 3, "the failed start, tried twice, and the later retry");
	assert.equal(o.read().kids[0].name, CARD);
});

const retroCalls = (o: ReturnType<typeof org>, verb: string) => (fs.existsSync(path.join(o.T, "retro.log")) ? fs.readFileSync(path.join(o.T, "retro.log"), "utf8").split("\n").filter((l) => l.startsWith(`${verb} `)) : []);

test("dispatch.sh runs the retro in the background when the check says run, and not while paused or with no free agent slot", async () => {
	const o = org();
	const state = path.join(path.dirname(o.decisions), "retro.json");
	o.run();
	assert.deepEqual(retroCalls(o, "check"), [`check --state ${state} --checkout ${o.repo}`]);
	await until(() => retroCalls(o, "measure").length > 0);
	assert.deepEqual(retroCalls(o, "measure"), [`measure --state ${state}`]);
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "run");
	o.pause();
	o.run();
	o.fillAgents();
	fs.rmSync(o.orders);
	o.run();
	o.machine();
	o.run();
	for (let i = 0; i < 100 && !retroCalls(o, "run").length; i++) await new Promise((done) => setTimeout(done, 50));
	assert.equal(retroCalls(o, "run").length, 1, "one run, none while held");
	assert.ok(retroCalls(o, "run")[0].startsWith(`run --state ${state} --checkout ${o.repo} --notify herr-nilsson`));
	assert.deepEqual(o.herdr(), [], "no tab for the models");
});

test("dispatch.sh measures in the background, holds neither the round nor the check, and says a failure the next round", async () => {
	const o = org();
	fs.writeFileSync(path.join(o.T, "measure-fail"), "");
	// the measure ends only once the round has
	fs.writeFileSync(path.join(o.T, "measure-slow"), "");
	const r = o.run();
	assert.equal(r.code, 0);
	assert.doesNotMatch(r.out, /retro measure/);
	assert.equal(retroCalls(o, "check").length, 1);
	fs.rmSync(path.join(o.T, "measure-slow"));
	await until(() => fs.readdirSync(o.T, { recursive: true }).some((f) => String(f).endsWith("retro-measure-err") && fs.statSync(path.join(o.T, String(f))).size > 0));
	assert.match(o.run().out, /retro measure: o\/x#430: HTTP 502/);
});

test("dispatch.sh says what a successful retro check wrote to stderr, and its verdict still counts", async () => {
	const o = org();
	fs.writeFileSync(path.join(o.T, "check-err"), "retro-check: the retro notes were not read: gh: HTTP 502\n");
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "run");
	const r = o.run();
	assert.equal(r.code, 0);
	assert.match(r.out, /retro check: retro-check: the retro notes were not read: gh: HTTP 502/);
	for (let i = 0; i < 100 && !retroCalls(o, "run").length; i++) await new Promise((done) => setTimeout(done, 50));
	assert.equal(retroCalls(o, "run").length, 1);
});

test("dispatch.sh opens one retro card session for an agreed suggestion, and none while it is open", () => {
	const o = org();
	const state = path.join(path.dirname(o.decisions), "retro.json");
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "card");
	o.pause();
	o.run();
	assert.deepEqual(o.herdr(), []);
	fs.rmSync(o.orders);
	fs.writeFileSync(path.join(o.T, "card-taken"), "");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), [], "another dispatcher has the card");
	fs.rmSync(path.join(o.T, "card-taken"));
	fs.rmSync(path.join(o.T, "retro.log"));
	assert.equal(o.run().code, 0);
	const calls = o.herdr();
	assert.equal(calls[0], `tab create --workspace w1 --cwd ${o.repo} --label ask retro --no-focus`);
	assert.match(calls[2], /^agent prompt ask-retro-x Run \S+\/mail\.sh claim ask-retro-x, your inbox\. Then read \S+\/retro-card\.md/);
	assert.ok(calls[2].includes(state));
	assert.deepEqual(retroCalls(o, "opened"), [`opened --state ${state}`]);
	assert.deepEqual(o.read().kids, [{ name: "ask-retro-x", role: "ask", tab: "ask retro", title: "retro suggestion", inbox: "ask-retro-x", state: "working" }]);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "ask-retro-x", tab_id: "w1:t9" }] });
	o.run();
	assert.equal(o.started().length, 1);
});


test("a parked session holds back its issue by its entry, whatever its name, also in --list, approved or not (#457)", () => {
	const o = org();
	o.work([{ n: 12, title: "Snapshot" }, { n: 14, title: "Search" }, { n: 16, title: "Export" }], { approved: false });
	o.set({ adopted: [{ name: "davids", issue: 12, state: "working" }] });
	const decided = JSON.parse(fs.readFileSync(o.decisions, "utf8"));
	fs.writeFileSync(o.decisions, JSON.stringify({ ...decided, parked: ["davids", "spec14-owner"].map((name) => ({ name, reason: "later" })) }));
	const r = o.run(["--list"]);
	assert.equal(r.code, 0, r.err);
	assert.match(r.out, /#16 Export/);
	assert.doesNotMatch(r.out, /#12|#14/);
	assert.equal(o.run(["--approve", "12", "14", "16"]).code, 0);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), owners(16));
});


// The proposal: the proposed spec's own session asks David, and builds only after a recorded yes.
const offer = (work: Work[] = [{ n: 12, title: "Snapshot view of the archive", priority: "High", tickets: [13] }, { n: 14, priority: "Low", tickets: [15] }]) => {
	const o = org();
	o.work(work, { approved: false });
	o.room();
	return o;
};
const round = (o: ReturnType<typeof org>, ...names: string[]) => {
	o.set({ agents: live(...names) });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	return r;
};
const answer = (o: ReturnType<typeof org>, ...numbers: number[]) => o.run(["--approve", ...numbers.map(String), "--proposal", "12", "--how", "picked on the card"]);

test("dispatch.sh opens one proposal when there is room: the best unapproved spec's own session, which asks first and takes no spec slot (#686)", () => {
	const o = offer();
	round(o);
	const calls = o.herdr();
	assert.equal(calls[0], `tab create --workspace w1 --cwd ${o.repo} --label #12 Snapshot view of --no-focus`);
	assert.match(calls[2], /^agent prompt spec12-owner (?!\/implement-spec ).*\/proposal-card\.md/);
	assert.deepEqual(o.started(), owners(12));
	assert.deepEqual(o.specSlots(), []);
	assert.deepEqual(o.entries(), []);
	assert.equal(o.proposed().issue, 12);
	assert.equal(o.proposed().starting, undefined);
	assert.deepEqual(o.read().kids, [{ name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view of the archive", tab: "#12 Snapshot view of", inbox: "spec12-owner", state: "working", proposal: true }]);
	round(o, "spec12-owner");
	round(o, "spec12-owner");
	assert.deepEqual(o.started(), owners(12));
	assert.deepEqual(o.specSlots(), []);
});

test("dispatch.sh proposes nothing without room: approved work ready, no spec slot, no agent slot, a pause, or a bad record (#686)", () => {
	const ready = offer();
	ready.approve([14]);
	round(ready);
	assert.deepEqual(ready.started(), owners(14));
	round(ready, "spec14-owner");
	assert.deepEqual(ready.started(), owners(14, 12), "nothing approved is left to start");

	const noSpec = offer();
	noSpec.machine({ spec: 1 });
	fs.writeFileSync(path.join(noSpec.state, "slots", "specs.json"), JSON.stringify([{ repo: "o/x", spec: 99, at: Date.now() }]));
	round(noSpec);
	const full = offer();
	full.fillAgents();
	round(full);
	const paused = offer();
	paused.pause();
	round(paused);
	const bad = offer();
	fs.writeFileSync(bad.record(), "{");
	round(bad);
	for (const o of [noSpec, full, paused, bad]) {
		assert.deepEqual(o.started(), []);
		assert.equal(o.proposed(), undefined);
	}
});

test("a proposal session that dies without a yes is dropped, never restarted, and the next proposal waits for a finished spec or --propose (#686)", () => {
	const o = offer();
	round(o);
	round(o);
	round(o);
	assert.deepEqual(o.started(), owners(12));
	assert.deepEqual(o.read().kids, []);
	assert.deepEqual(o.entries(), []);

	// A spec that finished before the proposal, or was only withdrawn, opens nothing.
	o.writeRecord([
		{ issue: 7, approved: LONG_AGO, how: "test", started: LONG_AGO, ended: LONG_AGO, end: "finished" },
		{ issue: 8, approved: LONG_AGO, how: "test", ended: "2999-01-01T00:00:00.000Z", end: "withdrawn" },
	]);
	round(o);
	assert.deepEqual(o.started(), owners(12));
	o.writeRecord([{ issue: 7, approved: LONG_AGO, how: "test", started: LONG_AGO, ended: "2999-01-01T00:00:00.000Z", end: "finished" }]);
	round(o);
	assert.deepEqual(o.started(), owners(12, 12), "it can be proposed again");

	const asked = offer();
	round(asked);
	round(asked);
	const r = asked.run(["--propose"]);
	assert.equal(r.code, 0, r.err);
	round(asked);
	assert.deepEqual(asked.started(), owners(12, 12));
});

test("a yes to the proposed spec records it, takes the spec slot, and the same session goes on (#686)", () => {
	const o = offer();
	round(o);
	o.set({ agents: live("spec12-owner") });
	const r = answer(o, 12);
	assert.equal(r.code, 0, r.err + r.out);
	const [entry] = o.entries();
	assert.deepEqual([entry.issue, entry.how, typeof entry.started], [12, "picked on the card", "string"]);
	assert.deepEqual(o.specSlots(), [12]);
	assert.equal(o.proposed(), undefined);
	o.machine({ spec: 1 });
	round(o, "spec12-owner");
	assert.deepEqual(o.started(), owners(12));
	assert.equal(o.read().kids[0].proposal, undefined);
	round(o);
	assert.deepEqual(o.started(), owners(12, 12), "from then on it restarts like any approved one");
});

test("a yes that cannot start yet keeps the approval, says so with exit 4, and is never restarted past the spec slot (#686)", () => {
	const o = offer();
	round(o);
	o.machine({ spec: 1 });
	const slots = path.join(o.state, "slots", "specs.json");
	fs.writeFileSync(slots, JSON.stringify([{ repo: "o/x", spec: 99, at: Date.now() }]));
	o.set({ agents: live("spec12-owner") });
	const r = answer(o, 12);
	assert.equal(r.code, 4, r.err + r.out);
	assert.match(r.out, /#12 is approved but cannot start yet/);
	assert.equal(o.entries()[0].started, undefined);
	round(o, "spec12-owner");
	assert.equal(o.read().kids[0].proposal, true);
	round(o);
	assert.deepEqual(o.started(), owners(12), "not while no spec slot is free");
	assert.deepEqual(o.read().kids, []);
	fs.writeFileSync(slots, "[]");
	round(o);
	assert.deepEqual(o.started(), owners(12, 12));
	assert.match(o.herdr().at(-1) ?? "", /^agent prompt spec12-owner \/implement-spec 12 /);

	const held = offer();
	round(held);
	fs.writeFileSync(held.orders, "- hold-spec: #12 wait\n");
	held.set({ agents: live("spec12-owner") });
	assert.equal(answer(held, 12).code, 4);
	assert.deepEqual(held.specSlots(), []);
	fs.rmSync(held.orders);
	assert.equal(answer(held, 12).code, 0, "asked again once it may");
	assert.deepEqual(held.specSlots(), [12]);
});

test("a picked alternative starts in its own tab with no card, and the proposed spec is neither restarted nor built (#686)", () => {
	const o = offer();
	round(o);
	o.set({ agents: live("spec12-owner") });
	const r = answer(o, 14);
	assert.equal(r.code, 0, r.err + r.out);
	assert.deepEqual(o.specSlots(), []);
	assert.equal(o.proposed().issue, 12, "he passed 12 over: it is not asked about again at once");
	round(o, "spec12-owner");
	assert.deepEqual(o.started(), owners(12, 14));
	assert.match(o.herdr().at(-1) ?? "", /^agent prompt spec14-owner \/implement-spec 14 /);
	round(o, "spec12-owner", "spec14-owner");
	assert.deepEqual(o.started(), owners(12, 14));
	round(o, "spec14-owner");
	round(o, "spec14-owner");
	assert.deepEqual(o.started(), owners(12, 14));
	assert.deepEqual(o.read().kids.map((k: Kid) => k.issue), [14]);
	o.writeRecord([{ issue: 14, approved: LONG_AGO, how: "test", started: LONG_AGO, ended: "2999-01-01T00:00:00.000Z", end: "finished" }]);
	round(o);
	assert.deepEqual(o.started(), owners(12, 14, 12), "it may be proposed again once a spec has finished");
});

test("dispatch.sh mails a failed proposal start, leaves the block as it was and tries the same one again later (#686)", () => {
	const o = offer();
	o.failStart();
	round(o);
	assert.equal(o.proposed(), undefined);
	assert.match(o.inbox()[0], /could not start spec12-owner/);
	assert.deepEqual(o.specSlots(), []);
	const tried = o.started().length;
	round(o);
	assert.equal(o.started().length, tried, "neither it nor another one at once");
	fs.rmSync(path.join(o.T, "start-fail"));
	o.at("2026-12-22T09:00:00");
	round(o);
	assert.deepEqual(o.started().slice(tried), owners(12));
	assert.equal(o.proposed().issue, 12);
});

test("dispatch.sh opens no proposal while the proposal file is unreadable, and says so (#686)", () => {
	for (const text of ["{", "{}", '{"opened": 1, "issue": 12}']) {
		const o = offer();
		fs.writeFileSync(o.proposal, text);
		assert.match(round(o).out, /proposing nothing: cannot read \S+o_x\.proposal\.json/, text);
		assert.deepEqual(o.started(), [], text);
	}
});

test("dispatch.sh opens the proposal of a repo whose name has capitals (#686)", () => {
	const o = offer();
	assert.equal(spawnSync("git", ["remote", "set-url", "origin", "https://github.com/O/X.git"], { cwd: o.repo }).status, 0);
	const file = path.join(o.T, "work.json");
	fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll('"o/x"', '"O/X"'));
	round(o);
	assert.deepEqual(o.started(), owners(12), o.inbox().join("\n"));
	assert.equal(o.proposed().issue, 12);
});

test("a yes to the proposed spec while the repo is paused is kept, but exits 4 and starts nothing (#686)", () => {
	const o = offer();
	round(o);
	o.pause();
	o.set({ agents: live("spec12-owner") });
	const r = answer(o, 12);
	assert.equal(r.code, 4, r.err + r.out);
	assert.match(r.out, /cannot start yet: the repo is paused/);
	assert.equal(o.entries()[0].started, undefined);
	assert.deepEqual(o.specSlots(), []);
});

test("dispatch.sh opens no second proposal while the last one's session lives, listed or not (#686)", () => {
	const o = offer();
	fs.writeFileSync(o.proposal, JSON.stringify({ opened: LONG_AGO, issue: 12 }));
	o.writeRecord([{ issue: 7, approved: LONG_AGO, how: "test", started: LONG_AGO, ended: "2999-01-01T00:00:00.000Z", end: "finished" }]);
	round(o, "spec12-owner");
	assert.deepEqual(o.started(), []);
	round(o);
	assert.deepEqual(o.started(), owners(12));
});

test("taking the gate into use never records a proposal session as approved (#686)", () => {
	const o = offer([{ n: 12 }, { n: 14 }]);
	fs.rmSync(o.taken);
	fs.rmSync(o.record());
	fs.writeFileSync(o.proposal, JSON.stringify({ opened: LONG_AGO, issue: 14 }));
	fs.writeFileSync(o.sessions, JSON.stringify({ version: 1, repo: "o/x", kids: [{ name: "spec12-owner", role: "implementation", issue: 12, state: "working", proposal: true }], owners: {} }));
	round(o, "spec12-owner", "spec14-owner");
	assert.deepEqual(o.entries(), []);
});

type Closed = { number: number; closed_at: string; state_reason?: string; parent?: number };

/** spec565-owner, alive here with a mailbox, and the closed issues GitHub answers with; the clock is 08:00 UTC. */
function building() {
	const o = org();
	o.set({ kids: [{ name: "spec565-owner", role: "implementation", issue: 565, state: "working" }], agents: live("spec565-owner"), prs: [] });
	const box = path.join(o.state, "herr-nilsson", "mail", "spec565-owner");
	const claim = () => {
		for (const d of ["new", "tmp", "cur"]) fs.mkdirSync(path.join(box, d), { recursive: true });
		fs.writeFileSync(path.join(box, "pane"), "w1:p3\n");
	};
	const closed = (...items: Closed[]) =>
		fs.writeFileSync(path.join(o.T, "closed.json"), JSON.stringify(items.map(({ parent, ...i }) => ({ state_reason: "not_planned", ...i, ...(parent ? { parent_issue_url: `https://api.github.com/repos/o/x/issues/${parent}` } : {}) }))));
	const got = () => (fs.existsSync(path.join(box, "new")) ? fs.readdirSync(path.join(box, "new")).sort().map((f) => fs.readFileSync(path.join(box, "new", f), "utf8")) : []);
	const once = () => {
		const r = o.run();
		assert.equal(r.code, 0, r.err);
		return r;
	};
	const issueIs = (n: number, issue: object) => fs.writeFileSync(path.join(o.T, `issue-${n}.json`), JSON.stringify(issue));
	return { ...o, claim, closed, got, once, issueIs };
}

const until = async (done: () => boolean) => {
	for (let i = 0; i < 1200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
	return done();
};

for (const [now, issue] of [
	["reopened", { state: "open", state_reason: "reopened", closed_at: null }],
	["closed as completed", { state: "closed", state_reason: "completed", closed_at: "2026-12-22T07:30:00Z" }],
	["closed again since", { state: "closed", state_reason: "not_planned", closed_at: "2026-12-22T07:45:00Z" }],
] as const)
	test(`dispatch.sh drops a failed stop mail whose issue is ${now} (#565)`, () => {
		const o = building();
		fs.writeFileSync(path.join(o.T, "prompt-fail"), "");
		const asClosed = { state: "closed", state_reason: "not_planned", closed_at: "2026-12-22T07:30:00Z" };
		o.closed({ number: 565, closed_at: asClosed.closed_at });
		o.issueIs(565, asClosed);
		o.once();
		o.claim();
		o.closed();
		o.issueIs(565, issue);
		o.once();
		// gone for good: not sent either when the issue reads as before
		o.issueIs(565, asClosed);
		o.once();
		assert.deepEqual(o.got(), []);
	});

test("dispatch.sh keeps a failed stop mail, unsent, while its issue cannot be read (#565)", () => {
	const o = building();
	fs.writeFileSync(path.join(o.T, "prompt-fail"), "");
	o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
	o.issueIs(565, { state: "closed", state_reason: "not_planned", closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	o.claim();
	o.closed();
	fs.writeFileSync(path.join(o.T, "issue-fail"), "");
	o.run();
	assert.deepEqual(o.got(), []);
	fs.rmSync(path.join(o.T, "issue-fail"));
	o.once();
	assert.equal(o.got().length, 1);
});

test("dispatch.sh still tells of work dropped while the closed issues could not be read (#565)", () => {
	const o = building();
	o.claim();
	o.once();
	o.at("2026-12-22T08:30:00");
	fs.writeFileSync(path.join(o.T, "closed-fail"), "");
	assert.match(o.once().out, /could not read the closed issues of o\/x/);
	fs.rmSync(path.join(o.T, "closed-fail"));
	o.at("2026-12-22T11:00:00");
	o.closed({ number: 565, closed_at: "2026-12-22T08:20:00Z" });
	o.once();
	assert.equal(o.got().length, 1);
});

test("dispatch.sh tells nobody and loses nothing while herdr cannot list the agents (#565)", () => {
	const o = building();
	o.claim();
	o.once();
	o.closed({ number: 565, closed_at: "2026-12-22T08:20:00Z" });
	o.at("2026-12-22T08:30:00");
	fs.writeFileSync(path.join(o.T, "list-fail"), "");
	o.run();
	assert.deepEqual(o.got(), []);
	fs.rmSync(path.join(o.T, "list-fail"));
	o.at("2026-12-22T11:00:00");
	o.once();
	assert.equal(o.got().length, 1);
});

test("dispatch.sh tells an adopted session, and one on another machine (#565)", () => {
	const o = building();
	o.set({ agents: live("davids"), adopted: [{ name: "davids", issue: 14, state: "working" }, { name: "laptops", machine: "laptop", issue: 16, state: "working" }] });
	const mail = path.join(o.state, "herr-nilsson", "mail");
	for (const name of ["davids", "laptops"]) {
		for (const d of ["new", "tmp", "cur"]) fs.mkdirSync(path.join(mail, name, d), { recursive: true });
		fs.writeFileSync(path.join(mail, name, "pane"), "w1:p3\n");
	}
	o.closed({ number: 14, closed_at: "2026-12-22T07:30:00Z" }, { number: 16, closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	for (const name of ["davids", "laptops"]) assert.equal(fs.readdirSync(path.join(mail, name, "new")).length, 1, name);
});

test("dispatch.sh stops a session live only by its published process, when its issue is dropped (#565)", () => {
	const o = building();
	o.claim();
	o.set({ agents: [] });
	publish(o, "3333.json", { name: "spec565-owner" });
	o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	assert.equal(o.got().length, 1);
});

test("dispatch.sh does not look for dropped work in a Gitea repo, which keeps no close reason (#565)", () => {
	const o = building();
	const listed = o.read();
	listed.kids[0].repo = "git.example.com/o/x";
	fs.writeFileSync(o.sessions, JSON.stringify(listed));
	const r = o.run();
	assert.doesNotMatch(r.out + r.err, /could not read the closed issues/);
	assert.doesNotMatch(o.ghLog(), /git\.example\.com\/o\/x\/issues\?state=closed/);
});

test("dispatch.sh withdraws all of a session's questions and stops it, once, when its issue is closed as not planned (#565)", () => {
	const o = building();
	o.claim();
	o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	o.once();
	assert.equal(o.got().length, 1);
	assert.match(o.got()[0], /^from dispatcher: urgent: withdraw all: #565 was closed as not planned\ninstruction( i\d+)?: stop all work on #565, .*mail herr-nilsson-x done: #565 dropped: <what had already run on a live system, else nothing>$/);
	assert.match(o.ghLog(), /^api repos\/o\/x\/issues\?state=closed&since=2026-12-22T07:00:00Z&per_page=100 --paginate$/m, "over REST");
	// reopened and dropped again is told again
	o.closed({ number: 565, closed_at: "2026-12-22T07:50:00Z" });
	o.once();
	assert.equal(o.got().length, 2);
});

test("dispatch.sh tells a session of a sub-issue dropped within the hour to go on with the rest, and nothing of an old or a completed one (#565)", () => {
	const o = building();
	o.claim();
	o.closed({ number: 570, parent: 565, closed_at: "2026-12-22T05:00:00Z" }, { number: 565, closed_at: "2026-12-22T07:30:00Z", state_reason: "completed" }, { number: 571, parent: 999, closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	assert.deepEqual(o.got(), []);
	o.closed({ number: 570, parent: 565, closed_at: "2026-12-22T07:30:00Z" });
	o.once();
	assert.equal(o.got().length, 1);
	assert.match(o.got()[0], /withdraw all: #570 [\s\S]*go on with the rest of #565/i);
});

test("dispatch.sh sends a failed stop mail again, also once its issue is out of the window (#565)", () => {
	const o = building();
	fs.writeFileSync(path.join(o.T, "prompt-fail"), ""); // no mailbox: mail.sh prompts the agent, which fails
	o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
	o.issueIs(565, { state: "closed", state_reason: "not_planned", closed_at: "2026-12-22T07:30:00Z" });
	assert.match(o.once().out, /could not mail spec565-owner/);
	o.claim();
	o.at("2026-12-22T11:00:00");
	o.closed();
	o.once();
	assert.equal(o.got().length, 1);
});

test("dispatch.sh looks for dropped work between rounds, before the interval ends (#565)", async () => {
	const o = building();
	o.claim();
	const child = spawn("bash", [SCRIPT, "--notify", NILSSON, "--decisions", o.decisions, "--sessions", o.sessions, "--interval", "600"], { cwd: o.repo, env: { ...o.env(), DISPATCH_DROPPED_S: "1" } });
	try {
		assert.ok(await until(() => o.ghLog().includes("states:OPEN")), "the first round ran");
		o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
		assert.ok(await until(() => o.got().length === 1), "told before the next round");
	} finally {
		child.kill();
	}
});

for (const [when, every, before] of [
	["before its round", "600", true],
	["while its round waits for a start", "1", false],
] as const)
	test(`dispatch.sh looks for dropped work ${when} (#565)`, async () => {
		const o = building();
		o.claim();
		o.work([{ n: 12, title: "Snapshot view" }]);
		const drop = () => o.closed({ number: 565, closed_at: "2026-12-22T07:30:00Z" });
		const hold = path.join(o.T, "hold-starts");
		fs.writeFileSync(hold, "");
		if (before) drop();
		const child = spawn("bash", [SCRIPT, ...args(o)], { cwd: o.repo, env: { ...o.env(), DISPATCH_DROPPED_S: every } });
		const exited = new Promise((r) => child.on("exit", r));
		try {
			assert.ok(await until(() => o.herdr().some((c) => c.startsWith("agent start spec12-owner "))), "the round is starting a session");
			if (!before) drop();
			assert.ok(await until(() => o.got().length === 1), "told while the start is still running");
		} finally {
			fs.rmSync(hold);
			await exited;
		}
	});

test("dispatch.sh does not restart a dead session with an open PR once its issue is closed (#565)", () => {
	const o = org();
	o.set({ kids: [{ name: "spec31-owner", role: "implementation", issue: 31, state: "working" }], prs: [{ number: 44, headRefName: "spec/31-x", state: "OPEN" }] });
	o.issue(31, { state: "closed" });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), []);
});
