import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tmpDir } from "./sandbox.ts";

// herr-nilsson's dispatch.sh, one round at a time (--once), with herdr, gh and capacity.sh faked on PATH and the
// real mail.sh delivering into a temp state dir, where herr-nilsson's inbox is read back.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../skills/pibbi/herr-nilsson/dispatch.sh");
const NILSSON = "herr-nilsson-x";

type Agent = { name?: string; workspace_id?: string; tab_id?: string; pane_id?: string };
type Kid = { name: string; role?: string; issue?: number; branch?: string; pr?: number; tab?: string; inbox?: string; title?: string; state: string };
// `items` and `parentItems`: the issue's (its parent's) items by project, each with its Priority on that board or null.
type Items = Record<string, string | null>;
type Open = { n: number; title?: string; on?: string[]; priority?: boolean; parent?: number; parentPriority?: boolean; items?: Items; parentItems?: Items };
// A linked project; `priority` is its Priority field's values, when it has one.
type Project = { id: string; number?: number; closed?: boolean; priority?: string[] };
type Pr = { number: number; headRefName: string; state: "OPEN" | "MERGED" | "CLOSED" };

function org() {
	const T = tmpDir("dispatch-");
	const bin = path.join(T, "bin");
	const repo = path.join(T, "repo");
	const state = path.join(T, "state");
	const board = path.join(T, "board");
	for (const d of [bin, repo, board, path.join(state, "herr-nilsson", "mail", NILSSON, "new"), path.join(state, "herr-nilsson", "mail", NILSSON, "tmp"), path.join(state, "herr-nilsson", "mail", NILSSON, "cur")]) fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(state, "herr-nilsson", "mail", NILSSON, "pane"), "w1:p1\n");
	const decisions = path.join(board, "o_x.decisions.json");
	const sessions = path.join(board, "o_x.sessions.json");
	const calls = path.join(T, "herdr.log");
	fs.writeFileSync(
		path.join(bin, "herdr"),
		`#!/usr/bin/env bash
case "$1 $2" in
  "agent list") cat "${T}/agents.json" ;;
  "workspace list") echo '{"result":{"workspaces":[{"workspace_id":"w1","label":"[1] X"},{"workspace_id":"w2","label":"other"}]}}' ;;
  "tab list") echo '{"result":{"tabs":[{"tab_id":"w1:t1","label":"[1] herr-nilsson-x"},{"tab_id":"w1:t3","label":"[3] kid tab"},{"tab_id":"w1:t4","label":"grill search"},{"tab_id":"w1:t5","label":"[5] spec12-owner"}]}}' ;;
  "tab create") rm -f "${T}/started" "${T}/prompted"; printf '%s\\n' "$*" >>"${calls}"; echo '{"result":{"tab":{"tab_id":"w1:t9"},"root_pane":{"pane_id":"w1:p9"}}}' ;;
  "agent start") printf '%s\\n' "$*" >>"${calls}"; [ -f "${T}/start-fail" ] && { echo "pane is not at a shell prompt" >&2; exit 1; }; echo "$3" >"${T}/started" ;;
  "agent get") [ -f "${T}/started" ] || exit 1 # the started agent, working once it has its prompt
    status=idle; [ -f "${T}/prompted" ] && status=working
    echo "{\\"result\\":{\\"agent\\":{\\"agent\\":\\"pi\\",\\"name\\":\\"$(cat "${T}/started")\\",\\"agent_status\\":\\"$status\\"}}}" ;;
  "agent prompt") touch "${T}/prompted"; printf '%s\\n' "$*" >>"${calls}" ;;
  *) printf '%s\\n' "$*" >>"${calls}" ;;
esac
`,
		{ mode: 0o755 },
	);
	fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${T}/gh.log"
case "$1 $2" in
  "pr list") case "$*" in *"-R o/tools"*) cat "${T}/prs-tools.json" 2>/dev/null || echo "[]" ;; *) cat "${T}/prs.json" ;; esac ;;
  "api graphql") # the board add and the sweep first, then the Priority query
    # GitHub refuses a query whose braces do not pair up, so the fake does too.
    for a in "$@"; do case "$a" in query=*) grep -o '[{}]' <<<"$a" | awk '{ d += $0 == "{" ? 1 : -1 } d < 0 { bad = 1 } END { exit bad || d != 0 }' || { echo "gh: Expected one of SCHEMA" >&2; exit 1; } ;; esac; done
    case "$*" in
      *addProjectV2ItemById*) [ -f "${T}/add-fail" ] && grep -qw "content=I_$(cat "${T}/add-fail")" <<<"$*" && { echo "gh: was submitted too quickly" >&2; exit 1; }; echo '{}'; exit 0 ;;
      *'issues(first:100'*) [ -f "${T}/sweep-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }
        cat "${T}/sweep.json" 2>/dev/null || echo '{"data":{"repository":{"issueFields":{"nodes":[]},"projectsV2":{"nodes":[]},"issues":{"nodes":[]}}}}'; exit 0 ;;
    esac # the Priority query: one i<n> alias per issue, answered from priority.json (absent: no Priority field)
    [ -f "${T}/priority-fail" ] && { echo "gh: HTTP 502" >&2; exit 1; }
    f=priority.json; case "$*" in *"name=tools"*) f=priority-tools.json ;; esac
    p=$(cat "${T}/$f" 2>/dev/null || echo '{}')
    out=$(jq -nc --arg q "$*" --argjson p "$p" '
      def items($i): if $p.noItems then null else {pageInfo: {hasNextPage: ($p.more // false)}, nodes: [($i // {}) | to_entries[]
        | {project: (if .key == "hidden" then null else {id: .key} end), fieldValueByName: (if .value then {name: .value} else null end)}]} end;
      def issue($level; $on): {issueFieldValues: {nodes: (if $level then [{}, {field: {name: "Priority"}}] else [{}] end)}, projectItems: items($on)};
      def project: {id, number, closed: (.closed // false), fields: (if .unread then null else {nodes: [{}, (if .priority then {name: "Priority"} else empty end)]} end)};
      [$q | scan("i([0-9]+):issue")[0]] as $ns
      | ([$ns[] | {key: "i\\(.)", value: (if . as $n | $p.missing // [] | index($n | tonumber) then null
          else . as $n | issue($p.own[$n]; $p.items[$n]) + {parent: (if $p.parent[$n] != null then issue($p.parent[$n] | select(. != "") // null; $p.parentItems[$n]) else null end)} end)}]) as $issues
      | {data: {repository: ({issueFields: {nodes: (if $p.field then [{name: "Priority"}, {}] else [{}] end)},
            projectsV2: (if $p.noProjects then null else {nodes: [($p.projects // [])[] | if . == null then null else project end]} end)}
          + (if $p.picked then {picked: ($p.picked | project)} else {} end) + ($issues | from_entries))}}
        + (([$issues[] | select(.value == null) | {path: ["repository", .key], message: "Could not resolve to an Issue"}]
          + [($p.errors // [])[] | {path: ["repository", "i\\(.)", "projectItems"], message: "Something went wrong"}]) | if . == [] then {} else {errors: .} end)')
    echo "$out"
    jq -e '.errors | not' <<<"$out" >/dev/null || { echo "gh: Could not resolve to an Issue" >&2; exit 1; } ;;
  "api repos/{owner}/{repo}/issues/"*"/dependencies/blocked_by?per_page=100") n=\${2#*/issues/}; n=\${n%%/*}
    [ -f "${T}/blockers-fail" ] && { echo "HTTP 502" >&2; exit 1; }
    cat "${T}/blockers-$n.json" 2>/dev/null || echo "[]" ;;
  "api repos/o/tools/issues/"*) n=\${2#*/issues/}; n=\${n%%/*}; cat "${T}/blockers-tools-$n.json" 2>/dev/null || echo "[]" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
	// The automatic retro's script, faked: what \`check\` answers is retro-verdict; its other calls are logged.
	const retro = path.join(T, "retro.sh");
	fs.writeFileSync(retro, `#!/usr/bin/env bash
echo "$*" >>"${T}/retro.log"
case $1 in
  check) cat "${T}/retro-verdict" 2>/dev/null || echo none ;;
  measure) [ ! -f "${T}/measure-fail" ] || { echo "o/x#430: HTTP 502" >&2; exit 1; } ;;
  repo-dir) [ -d "${T}/tools" ] && echo "${T}/tools" ;;
esac
`, { mode: 0o755 });
	const capacity = path.join(T, "capacity.sh");
	fs.writeFileSync(capacity, `#!/usr/bin/env bash\nv=$(cat "${T}/verdict"); echo "sessions 0/3 · verdict: $v"; [ "$v" = go ]\n`, { mode: 0o755 });
	const set = (s: { agents?: Agent[]; prs?: Pr[]; verdict?: string; plan?: (string | { item: string; short?: string })[]; adopted?: Kid[]; kids?: Kid[]; owners?: Record<string, string> }) => {
		if (s.agents) fs.writeFileSync(path.join(T, "agents.json"), JSON.stringify({ result: { agents: s.agents.map((a) => ({ agent: "pi", workspace_id: "w1", tab_id: "w1:t3", pane_id: "w1:p3", ...a })) } }));
		if (s.prs) fs.writeFileSync(path.join(T, "prs.json"), JSON.stringify(s.prs));
		if (s.verdict) fs.writeFileSync(path.join(T, "verdict"), s.verdict);
		if (s.plan || s.adopted)
			fs.writeFileSync(decisions, JSON.stringify({ version: 1, repo: "o/x", merge_mode: { mode: "all", set_at: "2026-12-20" }, waiting: [], plan: (s.plan ?? []).map((p) => (typeof p === "string" ? { item: p } : p)), adopted: s.adopted ?? [] }));
		if (s.kids) fs.writeFileSync(sessions, `${JSON.stringify({ version: 1, repo: "o/x", updated_at: "2026-12-20T10:00:00Z", kids: s.kids, owners: s.owners ?? { "45": "spec7-owner" } }, null, 2)}\n`);
	};
	const env = () => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, DISPATCH_CAPACITY: capacity, DISPATCH_RETRO: retro, TZ: "UTC", DISPATCH_NOW: String(Date.parse(`${clock}Z`) / 1000) });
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
	set({ agents: [{ name: NILSSON, tab_id: "w1:t1", pane_id: "w1:p1" }], prs: [], verdict: "go", plan: [] });
	// Every issue's Priority, for a repo that has the field: own and parent are {"<n>": "High"}, "" a parent without one.
	const priority = (p: { field?: boolean; own?: Record<string, string>; parent?: Record<string, string>; missing?: number[]; projects?: (Project & { unread?: boolean } | null)[]; picked?: Project; items?: Record<string, Items>; parentItems?: Record<string, Items>; more?: boolean; noItems?: boolean; noProjects?: boolean; errors?: number[] }, file = "priority.json") => fs.writeFileSync(path.join(T, file), JSON.stringify({ field: true, ...p }));
	const gh = () => (fs.existsSync(path.join(T, "gh.log")) ? fs.readFileSync(path.join(T, "gh.log"), "utf8").split("\n").filter((l) => l.startsWith("api ") && !l.includes("issues(first:100") && !l.includes("addProjectV2ItemById")) : []);
	const started = () => herdr().filter((c) => c.startsWith("agent start")).map((c) => c.split(" ")[2]);
	const asked = path.join(board, "o_x.unprioritized.json");
	return { env, at, sweep, added, ghLog, card, priority, gh, started, asked, state, T, repo, sessions, decisions, set, run, herdr, inbox, read, failStart: () => fs.writeFileSync(path.join(T, "start-fail"), ""), block: (n: number, blockers: { number: number; state: string }[]) => fs.writeFileSync(path.join(T, `blockers-${n}.json`), JSON.stringify(blockers)), failBlockers: () => fs.writeFileSync(path.join(T, "blockers-fail"), "") };
}

test("dispatch.sh starts the next plan item on go: a tab labelled #<n> <short>, the agent, the kickoff, and it lists it in the sessions file", () => {
	const o = org();
	o.set({ plan: [{ item: "Snapshot view (#12)", short: "Snapshot" }, "Search the archive by date (#14, parallel with #12)"] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	const calls = o.herdr();
	assert.equal(calls[0], `tab create --workspace w1 --cwd ${o.repo} --label #12 Snapshot --no-focus`, "the plan item's short, the agent name unchanged");
	assert.equal(calls[1], "agent start spec12-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
	assert.match(calls[2], /^agent prompt spec12-owner \/implement-spec 12 — started by the dispatcher for herr-nilsson-x: /);
	assert.match(calls[2], /mail\.sh claim spec12-owner/);
	assert.match(calls[2], /you report to herr-nilsson-x with \/\S+\/mail\.sh send herr-nilsson-x 'from spec12-owner: …'/);
	assert.match(calls[2], /a decision that is the user's you open yourself as a card \(ask_user_question\) in your own tab/);
	assert.match(calls[2], /decide: is for what herr-nilsson-x can settle/);
	assert.doesNotMatch(calls[2], /never ask the user/);
	assert.equal(calls.length, 3, "one start a round");
	const s = o.read();
	assert.equal(s.version, 1);
	assert.equal(s.repo, "o/x");
	assert.deepEqual(s.kids, [{ name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view", tab: "#12 Snapshot", inbox: "spec12-owner", state: "working" }]);
	assert.match(s.updated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

	// Next round the started item is live: it is not started again, and #14 goes next.
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec12-owner", tab_id: "w1:t9" }] });
	assert.equal(o.run().code, 0);
	assert.equal(o.herdr().filter((c) => c.startsWith("agent start")).length, 2);
	assert.equal(o.herdr().at(-2), "agent start spec14-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
	assert.equal(o.herdr().at(-3), `tab create --workspace w1 --cwd ${o.repo} --label #14 Search the archive --no-focus`, "no short: the title's first 3 words");
	assert.deepEqual(
		o.read().kids.map((k: Kid) => [k.name, k.tab]),
		[
			["spec12-owner", "#12 Snapshot"],
			["spec14-owner", "#14 Search the archive"],
		],
	);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh tells a new and a restarted session to read the standing orders first, naming the file before it exists too", () => {
	const o = org();
	const orders = o.decisions.replace(".decisions.json", ".orders.md").replaceAll(".", "\\.");
	const kickoff = () => o.herdr().filter((c) => c.startsWith("agent prompt")).at(-1)!;
	const first = (n: number) => new RegExp(`^agent prompt spec${n}-owner .*: first read the standing orders in ${orders} if it exists \\([^)]*\\), then run \\S+/mail\\.sh claim spec${n}-owner`);
	o.set({ plan: ["Snapshot view (#12)"] });
	assert.equal(o.run().code, 0);
	assert.match(kickoff(), first(12));
	assert.equal(o.run().code, 0); // spec12-owner is not among the live agents: restarted
	assert.equal(o.herdr().filter((c) => c.startsWith("agent prompt spec12-owner")).length, 2);
	assert.match(kickoff(), first(12));
});

test("dispatch.sh takes a plan item's issue from its last (#<n>), not from an issue its title names", () => {
	const o = org();
	const started = () => o.herdr().filter((c) => c.startsWith("agent start")).map((c) => c.split(" ")[2]);
	o.set({ plan: ["Follow-up to #9 without its own number", "Finish #11 after the cutover (#10) (#12, parallel with #13)"] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(started(), ["spec12-owner"]);
});

test("dispatch.sh labels a tab #<n> alone with no short or title, and skips a short that is not a string", () => {
	const o = org();
	o.set({ kids: [{ name: "spec60-owner", role: "implementation", issue: 60, state: "working" }], prs: [{ number: 61, headRefName: "spec/60-x", state: "OPEN" }] });
	assert.equal(o.run().code, 0);
	assert.ok(o.herdr().includes(`tab create --workspace w1 --cwd ${o.repo} --label #60 --no-focus`), "no plan item, no title: the bare #<n>");
	assert.equal(o.read().kids[0].tab, "#60");
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec60-owner" }] });
	fs.writeFileSync(o.decisions, JSON.stringify({ version: 1, repo: "o/x", plan: [{ item: "Odd short here (#62)", short: 3 }] }));
	assert.equal(o.run().code, 0);
	assert.ok(o.herdr().includes(`tab create --workspace w1 --cwd ${o.repo} --label #62 Odd short here --no-focus`), "a number short is ignored: the title's words");
});

test("dispatch.sh skips a plan item with an open blocker for the next one, and starts it once its blockers close", () => {
	const o = org();
	const started = () => o.herdr().filter((c) => c.startsWith("agent start")).map((c) => c.split(" ")[2]);
	o.set({ plan: ["Blocked (#12)", "Free (#14)"] });
	o.block(12, [{ number: 11, state: "closed" }, { number: 14, state: "open" }]);
	assert.equal(o.run().code, 0);
	assert.deepEqual(started(), ["spec14-owner"]);

	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec14-owner" }] });
	assert.match(o.run().err, /#12 waits: blocked by #14\n/);
	assert.deepEqual(started(), ["spec14-owner"], "only a blocked item is left: nothing starts");

	o.block(12, [{ number: 11, state: "closed" }, { number: 14, state: "closed" }]);
	assert.equal(o.run().code, 0);
	assert.deepEqual(started(), ["spec14-owner", "spec12-owner"]);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh starts no plan item whose blockers it cannot read, and restarts a dead session whatever blocks it", () => {
	const o = org();
	o.set({ plan: ["Search (#14)"] });
	o.failBlockers();
	const r = o.run();
	assert.equal(r.code, 0);
	assert.match(r.err, /could not read the blockers of #14: HTTP 502/);
	fs.rmSync(path.join(o.T, "blockers-fail"));
	fs.writeFileSync(path.join(o.T, "blockers-14.json"), "a warning, not JSON");
	assert.match(o.run().err, /could not read the blockers of #14: a warning/);
	assert.deepEqual(o.herdr(), []);
	o.failBlockers();

	o.set({ kids: [{ name: "spec14-owner", role: "implementation", issue: 14, state: "working" }] });
	assert.equal(o.run().code, 0);
	assert.ok(o.herdr().some((c) => c.startsWith("agent start spec14-owner")));
});

test("dispatch.sh starts no spec a `- hold-spec:` standing order names, takes the next one, and starts it once the line is gone", () => {
	const o = org();
	const orders = o.decisions.replace(".decisions.json", ".orders.md");
	const started = () => o.herdr().filter((c) => c.startsWith("agent start ")).map((c) => c.split(" ")[2]);
	o.set({ plan: ["Snapshot view (#12)", "Search (#14)"] });
	fs.writeFileSync(orders, "- hold-spec: #12 waits for the new schema, see #14\n- hold-spec: #140 later\n");
	assert.equal(o.run().code, 0);
	assert.deepEqual(started(), ["spec14-owner"], "only the first number is held, and #140 is not #14");
	fs.rmSync(orders);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec14-owner" }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(started(), ["spec14-owner", "spec12-owner"]);
});

test("dispatch.sh holds on hold: nothing starts and the sessions file is unchanged", () => {
	const o = org();
	const kid = { name: "spec7-owner", role: "implementation", issue: 7, branch: "spec/7-snapshot", pr: 44, tab: "spec7-owner", inbox: "spec7-owner", state: "working" };
	o.set({ verdict: "hold", plan: ["Search (#14)"], kids: [kid], owners: { "44": "spec7-owner" }, agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec7-owner" }], prs: [{ number: 44, headRefName: "spec/7-snapshot", state: "OPEN" }] });
	const before = fs.readFileSync(o.sessions, "utf8");
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.herdr(), []);
	assert.equal(fs.readFileSync(o.sessions, "utf8"), before);
});

test("dispatch.sh restarts a dead session whose spec is unmerged, and drops one whose PR merged", () => {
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
		plan: ["Search (#7)", "Later (#20)"],
	});
	assert.equal(o.run().code, 0);
	const calls = o.herdr();
	assert.equal(calls[0], "tab close w1:t5", "the dead session's old tab is closed first");
	assert.match(calls[1], /^tab create .* --label #12 Snapshot view --no-focus$/, "relabelled from its title");
	assert.equal(calls[2], "agent start spec12-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
	assert.match(calls[3], /^agent prompt spec12-owner \/implement-spec 12 — /);
	assert.equal(calls.length, 4, "the restart is this round's start");
	assert.deepEqual(o.read().kids, [
		{ name: "spec12-owner", role: "implementation", issue: 12, title: "Snapshot view", branch: "spec/12-snapshot-view", pr: 50, tab: "#12 Snapshot view", inbox: "spec12-owner", state: "working" },
	]);
	// Each kid's PR is recorded in owners, so the train still finds who to tell "merged #N" once the kid is dropped.
	assert.deepEqual(o.read().owners, { "45": "spec7-owner", "50": "spec12-owner", "44": "spec7-owner" }, "owners are kept, and kid PRs added");
	// #7's spec merged: its plan item is not started again; #20 is.
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec12-owner" }] });
	o.run();
	assert.equal(o.herdr().at(-2), "agent start spec20-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
});

test("dispatch.sh records a kid's PR in owners without overriding an entry herr-nilsson set", () => {
	const o = org();
	o.set({
		kids: [
			{ name: "spec7-owner", role: "implementation", issue: 7, state: "working" },
			{ name: "spec8-owner", role: "implementation", issue: 8, state: "working" },
		],
		owners: { "45": "herr-nilsson" },
		agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec7-owner" }, { name: "spec8-owner" }],
		prs: [
			{ number: 44, headRefName: "spec/7-search", state: "OPEN" },
			{ number: 45, headRefName: "spec/8-other", state: "OPEN" },
		],
		plan: ["Search (#7)", "Other (#8)"],
	});
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.read().owners, { "44": "spec7-owner", "45": "herr-nilsson" });
});

test("dispatch.sh restarts a dead session with no spec PR only while its issue is on plan, and drops it once it is off", () => {
	const o = org();
	o.set({
		kids: [
			{ name: "spec30-owner", role: "implementation", issue: 30, tab: "gone-tab", state: "working" },
			{ name: "spec31-owner", role: "implementation", issue: 31, state: "working" },
		],
		plan: [{ item: "Planned (#31)", short: "" }],
	});
	assert.equal(o.run().code, 0);
	assert.deepEqual(
		o.herdr().filter((c) => c.startsWith("agent start")),
		["agent start spec31-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow"],
		"#31 is on plan: restarted; #30 is not: never restarted",
	);
	assert.ok(!o.herdr().some((c) => c.startsWith("tab close")), "no tab labelled gone-tab: nothing to close");
	assert.ok(o.herdr().some((c) => c.endsWith("--label #31 Planned --no-focus")), "relabelled from its plan item");
	assert.deepEqual(
		o.read().kids.map((k: Kid) => [k.name, k.tab]),
		[["spec31-owner", "#31 Planned"]],
		"#30 is dropped from the sessions file",
	);
	// herr-nilsson drops #31 from plan: the dead session is dropped too, not restarted.
	o.set({ plan: [] });
	assert.equal(o.run().code, 0);
	assert.equal(o.herdr().filter((c) => c.startsWith("agent start")).length, 1);
	assert.deepEqual(o.read().kids, []);
});

test("dispatch.sh skips a plan entry with no string item, and still starts the next one", () => {
	const o = org();
	fs.writeFileSync(o.decisions, JSON.stringify({ version: 1, repo: "o/x", plan: ["Bare (#40)", {}, { item: 41 }, { item: null }, { item: "Good (#42)" }] }));
	const r = o.run();
	assert.equal(r.code, 0, r.out + r.err);
	assert.equal(o.herdr()[1], "agent start spec42-owner --kind pi --pane w1:p9 -- --mcp-project-servers allow");
	assert.deepEqual(o.read().kids.map((k: Kid) => k.title), ["Good"]);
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
		verdict: "hold",
	});
	assert.equal(o.run().code, 0);
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.inbox(), []);
	// A spec session herr-nilsson started is listed, not reported.
	assert.deepEqual(o.read().kids.at(-1), { name: "grill-search", role: "spec", title: "search", tab: "grill search", state: "grilling" });
});

test("dispatch.sh mails a failed start and leaves the item on plan; the sessions file is rewritten whole", () => {
	const o = org();
	o.failStart();
	o.set({ plan: ["Snapshot view (#12)"], kids: [], prs: [{ number: 44, headRefName: "spec/7-snapshot", state: "OPEN" }] });
	const ino = fs.statSync(o.sessions).ino;
	const decisions = fs.readFileSync(o.decisions, "utf8");
	assert.equal(o.run().code, 0);
	const mail = o.inbox();
	assert.equal(mail.length, 1);
	assert.match(mail[0], /^from dispatcher: could not start spec12-owner for #12: agent start: pane is not at a shell prompt$/);
	assert.ok(o.herdr().includes("tab close w1:t9"), "the half-made tab is closed");
	assert.deepEqual(o.read().kids, []);
	assert.equal(fs.readFileSync(o.decisions, "utf8"), decisions, "the dispatcher never writes the decisions file");
	// The sessions file was untouched (nothing changed); a later change replaces it whole by rename.
	assert.equal(fs.statSync(o.sessions).ino, ino);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "grill-x", tab_id: "w1:t4" }] });
	o.run();
	assert.notEqual(fs.statSync(o.sessions).ino, ino);
	assert.deepEqual(fs.readdirSync(path.dirname(o.sessions)).sort(), ["o_x.decisions.json", "o_x.sessions.json"]);
	assert.equal(o.inbox().length, 1, "a failed start is not retried, and mailed, every round");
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
		plan: ["Snapshot view (#12)"],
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

const NO_PRIORITY = (issues: string) => `from dispatcher: ${issues} not started: no Priority, its own or its parent spec's. The user sets it, in the daily Priority card or on the board, and the next round starts it`;
const mails = (o: ReturnType<typeof org>) => o.inbox().map((m) => m.match(/from dispatcher: .*/)![0]);

test("dispatch.sh starts plan items as before in a repo whose issues have no Priority field", () => {
	const o = org();
	o.set({ plan: ["Snapshot view (#12)", "Search (#14)"] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), ["spec12-owner"]);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh starts an issue with a Priority of its own or its parent spec's, and skips one with neither for the next", () => {
	const o = org();
	o.priority({ own: { "14": "Low" }, parent: { "12": "", "16": "Urgent" } });
	o.set({ plan: ["Unset (#12)", "Own (#14)", "Parent's (#16)"] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.match(r.out + r.err, /#12 waits: no Priority\n/);
	assert.deepEqual(o.started(), ["spec14-owner"]);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec14-owner" }] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), ["spec14-owner", "spec16-owner"]);
});

test("dispatch.sh mails herr-nilsson once per item without a Priority, across restarts, and again only once it had one and lost it", () => {
	const o = org();
	o.priority({});
	o.set({ plan: ["Snapshot view (#12)", "Search (#14)"] });
	assert.equal(o.run().code, 0);
	assert.equal(o.run().code, 0); // a new process: what was mailed is on disk, beside the decisions file
	assert.deepEqual(o.started(), []);
	assert.deepEqual(mails(o), [NO_PRIORITY("#12, #14")]);
	assert.deepEqual(JSON.parse(fs.readFileSync(o.asked, "utf8")), [12, 14]);

	o.set({ plan: ["Snapshot view (#12)", "Search (#14)", "Later (#20)"] });
	assert.equal(o.run().code, 0);
	assert.deepEqual(mails(o), [NO_PRIORITY("#12, #14"), NO_PRIORITY("#20")], "only the new item");

	// #14 gets one and starts in the next round; #12 gets one while capacity holds nothing back, then loses it.
	o.priority({ own: { "14": "High" } });
	assert.equal(o.run().code, 0);
	assert.deepEqual(o.started(), ["spec14-owner"]);
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec14-owner" }] });
	o.priority({ own: { "12": "High" }, missing: [20] });
	o.block(12, [{ number: 1, state: "open" }]);
	assert.equal(o.run().code, 0);
	o.priority({});
	assert.equal(o.run().code, 0);
	assert.deepEqual(mails(o).slice(2), [NO_PRIORITY("#12")]);
});

test("dispatch.sh retries the Priority mail next round when it could not be sent", () => {
	const o = org();
	o.priority({});
	o.set({ plan: ["Search (#14)"] });
	const box = path.join(o.state, "herr-nilsson", "mail", NILSSON);
	fs.rmdirSync(path.join(box, "tmp")); // the message cannot be written: mail.sh send fails
	assert.match(o.run().out, /could not mail herr-nilsson-x/);
	fs.mkdirSync(path.join(box, "tmp"));
	assert.equal(o.run().code, 0);
	assert.deepEqual(mails(o), [NO_PRIORITY("#14")]);
});

test("dispatch.sh starts nothing whose Priority it cannot read, says why, and mails no 'not set'", () => {
	const o = org();
	o.priority({ own: { "14": "High" } });
	o.set({ plan: ["Search (#14)"] });
	fs.writeFileSync(path.join(o.T, "priority-fail"), "");
	const r = o.run();
	assert.equal(r.code, 0);
	assert.match(r.out + r.err, /could not read the Priority of the plan's issues: gh: HTTP 502/);
	assert.deepEqual(o.started(), []);
	assert.deepEqual(o.inbox(), []);
	fs.rmSync(path.join(o.T, "priority-fail"));

	// One issue unreadable: it alone waits.
	o.priority({ own: { "14": "High" }, missing: [12] });
	o.set({ plan: ["Gone (#12)", "Search (#14)"] });
	const one = o.run();
	assert.match(one.out + one.err, /could not read the Priority of #12: Could not resolve to an Issue/);
	assert.deepEqual(o.started(), ["spec14-owner"]);
	assert.deepEqual(o.inbox(), []);
});

test("dispatch.sh reads Priority in one call a round, only for items that could start, and not to restart a dead session", () => {
	const o = org();
	o.priority({});
	o.set({ verdict: "hold", plan: ["Snapshot view (#12)", "Search (#14)"] });
	o.run();
	assert.deepEqual(o.gh(), [], "capacity holds: nothing is read");
	o.set({ verdict: "go" });
	o.run();
	assert.equal(o.gh().length, 1, "one query for both, and no blockers of an item that cannot start");
	o.set({ kids: [{ name: "spec12-owner", role: "implementation", issue: 12, state: "working" }] });
	o.run();
	assert.deepEqual(o.started(), ["spec12-owner"], "restarted without a Priority");
	assert.equal(o.gh().length, 1);
});

const BOARD: Project = { id: "P_3", number: 3, priority: ["Now"] };

test("dispatch.sh takes the Priority of an issue without the issue field from its item on the board, its parent's too", () => {
	const o = org();
	o.priority({ field: false, projects: [BOARD], parent: { "12": "", "16": "" }, items: { "12": { P_3: null }, "14": { P_3: "Now" } }, parentItems: { "16": { P_3: "Now" } } });
	o.set({ plan: ["Unset (#12)", "Own (#14)", "Parent's (#16)"] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), ["spec14-owner"]);
	assert.match(r.out + r.err, /#12 waits: no Priority\n/);
	assert.deepEqual(mails(o), [NO_PRIORITY("#12")]);
	o.set({ plan: ["Parent's (#16)"] });
	o.run();
	assert.deepEqual(o.started(), ["spec14-owner", "spec16-owner"]);
	assert.match(o.ghLog(), /fieldValueByName\(name:"Priority"\)/);
	assert.doesNotMatch(o.ghLog(), /field\(name:/, "a project is never asked for one field by name: its fields are listed");
});

test("dispatch.sh needs a Priority when the issue field or the board has it, and none when neither does", () => {
	const neither = org();
	neither.priority({ field: false, projects: [{ id: "P_3", number: 3 }] });
	neither.set({ plan: ["Unset (#12)"] });
	neither.run();
	assert.deepEqual(neither.started(), ["spec12-owner"]);

	// The issue field wins without a look at the board; a board without the field adds nothing.
	const both = org();
	both.priority({ projects: [{ id: "P_3", number: 3 }], own: { "14": "Low" } });
	both.set({ plan: ["Unset (#12)", "Own (#14)"] });
	both.run();
	assert.deepEqual(both.started(), ["spec14-owner"]);
	assert.deepEqual(mails(both), [NO_PRIORITY("#12")]);
});

test("dispatch.sh reads the lowest-numbered open linked board, else --project's, and another repo's own board", () => {
	const o = org();
	const projects = [{ id: "P_1", number: 1, closed: true, priority: ["Now"] }, BOARD, { id: "P_5", number: 5, priority: ["Now"] }];
	const items = { "12": { P_1: "Now", P_3: null, P_5: "Now", P_7: "Now" } };
	o.priority({ field: false, projects, items });
	o.set({ plan: ["Snapshot (#12)"] });
	o.run();
	assert.deepEqual(o.started(), []);
	o.priority({ field: false, projects, items, picked: { id: "P_7", number: 7, priority: ["Now"] } });
	const args = (of: ReturnType<typeof org>) => ["--notify", NILSSON, "--decisions", of.decisions, "--sessions", of.sessions, "--project", "7", "--once"];
	o.run(args(o));
	assert.deepEqual(o.started(), ["spec12-owner"]);
	assert.match(o.ghLog(), /picked:projectV2\(number:7\)/);

	const other = org();
	fs.mkdirSync(path.join(other.T, "tools"));
	other.priority({ field: false, projects: [BOARD], picked: { id: "P_7", number: 7, priority: ["Now"] }, items: { "12": { P_9: "Now" } } }, "priority-tools.json");
	other.set({ plan: ["Stale lock (#12 in o/tools)"] });
	other.run(args(other));
	assert.deepEqual(other.started(), [], "its item is not on the other repo's board P_3");
	other.priority({ field: false, projects: [BOARD], items: { "12": { P_3: "Now" } } }, "priority-tools.json");
	other.run(args(other));
	assert.deepEqual(other.started(), ["spec12-tools-owner"]);
	assert.doesNotMatch(other.ghLog().split("\n").filter((l) => l.includes("name=tools")).join("\n"), /picked:/);
});

test("dispatch.sh holds an item whose board or item it cannot read as unread, not unset", () => {
	for (const [what, p] of [
		["a project it cannot see", { projects: [null, BOARD] }],
		["a board whose fields it cannot read", { projects: [{ ...BOARD, unread: true }] }],
		["an item of a project it cannot see", { projects: [BOARD], items: { "12": { hidden: "Now" } } }],
		["more items than were listed", { projects: [BOARD], more: true }],
	] as const) {
		const o = org();
		o.priority({ field: false, ...(p as object) });
		o.set({ plan: ["Snapshot (#12)"] });
		const r = o.run();
		assert.equal(r.code, 0, `${what}: ${r.err}`);
		assert.match(r.out + r.err, /could not read the Priority of #12: /, what);
		assert.deepEqual(o.started(), [], what);
		assert.deepEqual(o.inbox(), [], what);
	}
	// A Priority the issue itself has needs no board.
	const o = org();
	o.priority({ projects: [null], own: { "12": "Low" } });
	o.set({ plan: ["Snapshot (#12)"] });
	o.run();
	assert.deepEqual(o.started(), ["spec12-owner"]);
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

test("dispatch.sh reads an unanswered part of the board as unread, never as no Priority or none needed", () => {
	const unread = (what: string, p: object, args: string[] = []) => {
		const o = org();
		o.priority({ field: false, ...p });
		o.set({ plan: ["Snapshot (#12)"] });
		const r = o.run(["--notify", NILSSON, "--decisions", o.decisions, "--sessions", o.sessions, ...args, "--once"]);
		assert.match(r.out + r.err, /could not read the Priority of #12: /, what);
		assert.deepEqual(o.started(), [], what);
		assert.deepEqual(o.inbox(), [], what);
	};
	unread("an error on an issue GitHub still answered for", { projects: [BOARD], errors: [12] });
	unread("--project's board is null", { projects: [BOARD] }, ["--project", "7"]);
	unread("no list of projects", { noProjects: true });
	unread("no list of the issue's items", { projects: [BOARD], noItems: true });

	// A Priority that was read wins despite an error on its issue.
	const o = org();
	o.priority({ field: false, projects: [BOARD], items: { "12": { P_3: "Now" } }, errors: [12] });
	o.set({ plan: ["Snapshot (#12)"] });
	o.run();
	assert.deepEqual(o.started(), ["spec12-owner"]);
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
	const rounds = () => o.ghLog().split("\n").filter((l) => l.includes("issues(first:100")).length;
	try {
		for (let i = 0; i < 200 && rounds() < 3; i++) await new Promise((done) => setTimeout(done, 50));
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
	assert.equal(o.run(["--notify", NILSSON, "--decisions", o.decisions, "--sessions", o.sessions, "--project", "7", "--once"]).code, 0);
	assert.deepEqual(o.added(), [2]);
	assert.match(o.ghLog(), /picked:projectV2\(number:7\)/);
	assert.match(o.ghLog(), /-f project=P_7 /);
});

test("dispatch.sh logs a failed add and retries it later, and neither it nor a failed sweep holds up the starts", () => {
	const o = org();
	o.sweep({ projects: P3, issues: [{ n: 2 }, { n: 4 }] });
	fs.writeFileSync(path.join(o.T, "add-fail"), "2");
	o.set({ plan: ["Snapshot view (#12)"] });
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
	o.set({ plan: ["Snapshot view (#12)", "Search (#14)"] });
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
	assert.match(calls[2], /2 open issues have no Priority, their own or a parent spec's\. The repo's Priority values: Now, Soon, Someday\./);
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
	const time = (priority_at: string) => fs.writeFileSync(o.decisions, JSON.stringify({ version: 1, repo: "o/x", plan: [], priority_at }));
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

test("dispatch.sh holds the card like any start: on a pause, and after the round's own start", () => {
	const o = org();
	o.sweep({ issues: UNSET, values: VALUES });
	o.at("2026-12-22T10:00:00");
	o.set({ verdict: "hold" });
	o.run();
	assert.deepEqual(o.herdr(), []);
	o.set({ verdict: "go", kids: [{ name: "spec14-owner", role: "implementation", issue: 14, state: "working" }], plan: ["Search (#14)"] });
	o.run();
	assert.deepEqual(o.started(), ["spec14-owner"], "one start a round");
	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec14-owner" }] });
	o.run();
	assert.deepEqual(o.started(), ["spec14-owner", CARD]);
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

test("dispatch.sh runs the retro in the background on new friction, and only while the capacity check says go", async () => {
	const o = org();
	const state = o.decisions.replace(".decisions.json", ".retro.json");
	o.run();
	assert.deepEqual(retroCalls(o, "check"), [`check --state ${state}`]);
	assert.deepEqual(retroCalls(o, "measure"), [`measure --state ${state}`]);
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "run");
	o.set({ verdict: "hold" });
	o.run();
	o.set({ verdict: "go" });
	o.run();
	for (let i = 0; i < 100 && !retroCalls(o, "run").length; i++) await new Promise((done) => setTimeout(done, 50));
	assert.deepEqual(retroCalls(o, "run"), [`run --state ${state} --checkout ${o.repo}`], "one run, none on hold");
	assert.deepEqual(o.herdr(), [], "no tab for the models");
});

test("dispatch.sh asks for the measurements before the check, and a failing one does not hold the check back", () => {
	const o = org();
	fs.writeFileSync(path.join(o.T, "measure-fail"), "");
	const r = o.run();
	assert.equal(r.code, 0);
	assert.match(r.out, /retro measure: o\/x#430: HTTP 502/);
	assert.match(fs.readFileSync(path.join(o.T, "retro.log"), "utf8"), /^measure [^\n]*\ncheck /m);
});

test("dispatch.sh opens one retro card session for an agreed suggestion, and none while it is open", () => {
	const o = org();
	const state = o.decisions.replace(".decisions.json", ".retro.json");
	fs.writeFileSync(path.join(o.T, "retro-verdict"), "card");
	o.set({ verdict: "hold" });
	o.run();
	assert.deepEqual(o.herdr(), []);
	o.set({ verdict: "go" });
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

test("dispatch.sh starts a plan item of another repo in that repo's checkout, judged by that repo's blockers, Priority and PRs", () => {
	const o = org();
	const other = path.join(o.T, "tools");
	o.set({ plan: ["Stale lock (#12 in o/tools)", "Snapshot (#12)"] });
	const r = o.run();
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(o.started(), [], "no checkout of o/tools yet");
	assert.match(o.inbox().join(), /could not start spec12-tools-owner .*no checkout of o\/tools/);

	fs.mkdirSync(other);
	fs.rmSync(path.join(o.state, "herr-nilsson", "dispatch", `${NILSSON}.failed`));
	fs.writeFileSync(path.join(o.T, "priority-tools.json"), JSON.stringify({ field: true }));
	assert.match(o.run().out, /o\/tools#12 waits: no Priority/);
	assert.deepEqual(o.started(), ["spec12-owner"], "the home #12 is another issue");

	o.set({ agents: [{ name: NILSSON, tab_id: "w1:t1" }, { name: "spec12-owner", tab_id: "w1:t9" }] });
	fs.writeFileSync(path.join(o.T, "priority-tools.json"), JSON.stringify({ field: true, own: { "12": "High" } }));
	fs.writeFileSync(path.join(o.T, "blockers-tools-12.json"), JSON.stringify([{ number: 3, state: "open" }]));
	assert.match(o.run().err, /o\/tools#12 waits: blocked by #3/);
	fs.rmSync(path.join(o.T, "blockers-tools-12.json"));
	fs.writeFileSync(o.decisions.replace(".decisions.json", ".orders.md"), "- hold-spec: #12 this repo's, not the other's\n");
	o.run();
	assert.deepEqual(o.started(), ["spec12-owner", "spec12-tools-owner"]);
	assert.ok(o.herdr().includes(`tab create --workspace w1 --cwd ${other} --label #12 Stale lock --no-focus`));
	assert.match(o.herdr().at(-1)!, /^agent prompt spec12-tools-owner \/implement-spec 12 — .*o\/tools#12.*mail\.sh claim spec12-tools-owner/);
	const kid = o.read().kids.find((k: Kid) => k.name === "spec12-tools-owner");
	assert.equal(kid.repo, "o/tools");

	// Its PR is that repo's: merged and the session gone, it is dropped, and never an owner entry of this repo's train.
	fs.writeFileSync(path.join(o.T, "prs-tools.json"), JSON.stringify([{ number: 45, headRefName: "spec/12-lock", state: "MERGED" }]));
	o.run();
	assert.ok(!o.read().kids.some((k: Kid) => k.name === "spec12-tools-owner"));
	assert.equal(o.read().owners?.["45"], undefined);
	assert.equal(o.started().length, 2);
});
