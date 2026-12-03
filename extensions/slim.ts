/**
 * Slim — keep every tool installed but cut what each request costs.
 *
 * - Lazy groups (chrome, dbg, lsp, remote, workflow, jev, memory curation) start undeclared;
 *   `enable_tools({group})` declares a group for the rest of the session (rebuilt from the branch's
 *   enable_tools results on session_start/session_tree, so /resume and /reload keep them).
 * - Short tool descriptions (prepareLoadout) and short rule bullets (toolGuidelines).
 * - read without a limit defaults to READ_DEFAULT_LIMIT lines (tool_call input mutation).
 * - Skill index descriptions capped at SKILL_DESC_MAX chars; HIDDEN_SKILLS, and omarchy* outside
 *   ~/.config and ~/dotfiles, left out (`/skill:name` still works). `pibbi-host.json` adds its own
 *   hidden skills, either always (`hiddenSkills`) or only inside named checkouts
 *   (`hiddenSkillsByPath`, for the desktop-only skills that are noise in a work repo).
 * - Bash output cap (slim-lib/lib.ts): gh `hint:` blocks and ANSI codes stripped; output over 80 lines
 *   or 4096 bytes is saved in full to a file and replaced by its first 20 and last 60 lines with a
 *   marker line (omitted count + path) between them.
 * - Payload: long parameter descriptions cut to their first sentence; the memory-policy
 *   block shortened and the Chrome bridge block dropped while chrome is not enabled
 *   (both are appended by other extensions, so they are only reachable in the payload); a block whose
 *   opening tag is present but whose pattern no longer matches warns once per session.
 * - Drift: upstream text changed since the shipped config/slim-baseline.json, or a block pattern went stale;
 *   both are notified and written to slim-drift.json (deleted when there is none) for scripts/slim-sync: a
 *   headless agent updates the overrides, then accepts (SLIM_ACCEPT=1 on a `pi -p` run writes the current hashes
 *   to ~/.pi/agent/slim-baseline.json, which then takes precedence). /slim-sync runs it in the background and
 *   reloads the session on success. It never commits for you.
 * Measure: `pi -p --no-session --mode json "reply ok"` → usage cacheWrite (baseline ~20k in a large checkout, 2026-11-29).
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { insideCheckout, readHostConfig } from "./host-config.ts";
import { clip, driftKeys, driftReport, enabledGroups, readBaseline, replaceBlock, shouldAutoSync, slimBashContent, writeDrift } from "./slim-lib/lib.ts";

/** Hashes of the upstream text slim overrides; a mismatch means an update changed it. */
const SHIPPED_BASELINE = fileURLToPath(new URL("../config/slim-baseline.json", import.meta.url));
/** A host that accepted new upstream text keeps its copy here; it wins over the shipped baseline. */
const LOCAL_BASELINE = `${homedir()}/.pi/agent/slim-baseline.json`;
const BASELINE = existsSync(LOCAL_BASELINE) ? LOCAL_BASELINE : SHIPPED_BASELINE;
/** Shipped drift fixer; a host may override it with ~/.local/bin/slim-sync. */
const SYNC = existsSync(`${homedir()}/.local/bin/slim-sync`)
	? `${homedir()}/.local/bin/slim-sync`
	: fileURLToPath(new URL("../scripts/slim-sync", import.meta.url));
/** Machine-readable drift report read by slim-sync; absent when there is no drift. */
const DRIFT = `${homedir()}/.pi/agent/slim-drift.json`;
/** Log of slim-sync; its last "OK:"/"no drift" line is the outcome. */
const SYNC_LOG = `${homedir()}/.local/state/slim-sync.log`;
/** slim-sync driver, auto-started at session start when there is drift. */
/** The drift set the last auto-sync tried: one run per set, retried only after the cooldown. */
const SYNC_ATTEMPT = `${homedir()}/.pi/agent/slim-sync-attempt.json`;
const SYNC_COOLDOWN_MS = 6 * 60 * 60_000;
/** Groups that start undeclared unless `pibbi-host.json` `lazyGroups` says otherwise; lsp and dbg stay eager so the Pibbi roles keep them. */
const DEFAULT_LAZY_GROUPS = ["chrome", "remote", "workflow", "jev", "memory"];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 16);

const GROUPS: Record<string, { match: (name: string) => boolean; about: string; note?: string }> = {
	chrome: {
		match: (n) => n.startsWith("chrome_"),
		about: "drive the user's Chrome profile (snapshot, click, type, evaluate, screenshot, CDP)",
		note: 'When done, close the tabs you opened with chrome_tab action:"close" (no target closes this session\'s automation tab); close only tabs you opened.',
	},
	dbg: { match: (n) => n.startsWith("dbg_"), about: "debugger sessions (go, python, c/cpp/rust): breakpoints, step, vars, eval" },
	lsp: { match: (n) => n.startsWith("lsp_"), about: "language server: diagnostics, definition, references, hover, symbols, rename" },
	remote: { match: (n) => ["agent_send", "list_peers", "agent_request"].includes(n), about: "message other pi agents on the local mesh" },
	workflow: { match: (n) => n === "SubagentWorkflow", about: "SubagentWorkflow: deterministic multi-agent workflow scripts (also saved/named workflows like company-suggestions drivers)" },
	jev: { match: (n) => n === "jev", about: "jev: batched classifier judgments (choice, score, yes/no) with probabilities" },
	memory: {
		match: (n) => ["memory_replace", "memory_remove", "session_search", "skill_manage"].includes(n),
		about: "edit/remove memory entries, search past sessions, create or edit saved skills",
	},
};

/** Skills reached only by explicit `/skill:name` (timers, slash commands); kept out of the model's index. */
const HIDDEN_SKILLS = new Set([
	"prod-triage",
	"agent-issues",
	"company-suggestions",
	"graphify",
	"context7-mcp",
	"btw",
]);


const SKILL_DESC_MAX = 120;
const READ_DEFAULT_LIMIT = 300;
const PARAM_DESC_MAX = 160;

const DESCRIPTIONS: Record<string, string> = {
	SubagentWorkflow:
		"Run a JS workflow script that orchestrates subagents deterministically, in the background (returns a task ID at once and notifies you on completion; watch live in /agents → Workflows; a workflow can spawn dozens of agents and burn many tokens). ONLY when the user explicitly opted into multi-agent orchestration in their own words: asked you to run a workflow or fan out/orchestrate with subagents, invoked a skill or slash command whose instructions say to call it, or asked for a specific named/saved workflow. A task that would merely benefit does not count: then use Agent, or briefly describe what a multi-agent workflow could do and its rough cost and ask (they can skip the ask by saying 'use a workflow'). Pass the script inline as `script` — plain JS, not TS, never Write it to a file first, and don't also set `name` (that selects a saved workflow); `name` runs a saved one (.pi/workflows/<name>.js, .agents/workflows/, <agent dir>/workflows/). Every run persists its script and returns the path, so iterate by editing that file and passing `scriptPath`; `resumeFromRunId` resumes a finished run of this session (the longest unchanged agent() prefix returns cached; a run that used agent({resume}) is never replayed; a journaled failure ends the prefix — read the run's <run id>.workflow.jsonl to see what agents actually returned). `args` are real JSON values, never a stringified list. Every script begins with `export const meta = {name, description, phases?, whenToUse?}` — a pure literal, no variables, calls or interpolation; `phases` holds one {title, detail?} per phase() call, titles matched exactly. Body hooks: agent(prompt, {label, phase, schema, model, effort, isolation, disallowedTools, gate, resume}) returns the child's final text as raw data, or with a JSON Schema the validated object (root needs {type:'object', properties} and required ⊆ properties; a mismatch is rejected back to the child; null when the user skips or the agent dies after retries — filter(Boolean) after every schema stage); any option not listed is rejected by name; resume cannot combine with agentType, model, effort, isolation, disallowedTools, gate or schema; omit model and effort to inherit (effort: minimal|low|medium|high|xhigh|max); isolation 'worktree' only when agents mutate files in parallel; gate '<command>' must exit 0 or the agent failed; agentType takes the types in Agent's description; agentError(label) says why that label's last agent() returned null (label uniquely; check typeof for portability). pipeline(items, ...stages) is the default — no barrier, each stage gets (prev, item, index), a throw drops that item to null and skips its remaining stages, only a fatal run error (cap breach, unusable schema, unknown resume label) propagates; parallel(thunks) is a barrier for when you need all prior-stage results at once (a throw folds to null). Also phase(title), log(message), args, budget ({total is always null, spent(), remaining()}), workflow(name | {scriptPath}, args) sharing this run's cap and budget, one nesting level (throws on unknown name, unreadable scriptPath or child syntax error). Body runs async (await directly), plain JS: no type annotations, interfaces or generics; Date.now(), Math.random(), argless new Date(), eval and Function() throw — pass timestamps via args; no fs or Node APIs. Concurrency max(1, min(16, cpus - 2)), 1000 agents per run, 4096 items per call; log() any coverage you drop (top-N, sampling, no-retry). Upstream inlines the `workflow-authoring` skill body here and says not to load it; slim cut that body, so load the `workflow-authoring` skill before writing a script.",
	Agent:
		"Launch an autonomous subagent for complex, multi-step tasks. Types (* = all tools): general-purpose (research, code search, multi-step execution; *); Explore (fast read-only search for files, symbols, 'where is X' — say the breadth: quick, medium or very thorough; not review, audit or open-ended analysis); Plan (step-by-step implementation plan, critical files, trade-offs); Browser (well-specified look-and-check, headless by default, screenshots to files, short report with paths); Diagnoser (reproduce, narrow, name the root cause with evidence — not a fix; *); Researcher (external docs, API references, versions and migrations — not this repo); CorrectnessReviewer and SpecReviewer (review a diff: logic, safety, edge cases / Standards + Spec); Verifier (run the test suite, gate or a reproduction and report what happened — no fix); all read-only but general-purpose and Diagnoser. Custom: .pi/agents/<name>.md (project) or ~/.pi/agent/agents/<name>.md (global). description: 3-5 words (shown in UI); prompts must be self-contained — the agent has not seen this conversation. Parallel work: one message, several Agent calls run concurrently. Subagents run in the background by default and you are notified on completion — run_in_background:false only when your very next action needs the result and nothing else could usefully run meanwhile; never predict a pending result, say it is still running. resume continues an agent by ID; steer_subagent messages a running one; isolation 'worktree' gives it its own git worktree (removed on completion; changes land on a branch named in the result). The result is not shown to the user: summarize it, and verify an agent's claimed code changes before reporting.",
	memory_add:
		"Add one durable memory entry. target: user (who the user is, preferences), memory (global environment facts, tool behavior), project (repo conventions, decisions), failure (lessons; optional category and failure_reason). Never task progress or TODO state.",
	memory_replace: "Replace the durable memory entry that contains old_text.",
	memory_remove: "Remove the durable memory entry that contains old_text.",
	memory_search: "Search durable memory: user preferences, project conventions, past decisions, failures and tool quirks. Filters: target, project, category (failure lessons only).",
	session_search: "Search past pi sessions' conversations for earlier discussions or work.",
	skill_manage:
		"Create, view, patch, update or delete saved procedural skills (reusable how-tos, never task state). create needs name, description (the only indexed field: put the trigger phrases a user would type there) and scope (global = portable, project = tied to this repo). Prefer structured fields: when_to_use, procedure_steps, pitfalls, verification_steps; patch = section + matching field; view before patch/update.",
	ask_user_question:
		"Ask the user 1–4 structured questions, each with 2–4 options (label ≤60 chars plus a description; optional markdown preview, single-select only). Put your recommended option first with \"(Recommended)\". A free-text row is appended automatically: never author \"Other\" or \"Type something.\". multiSelect for non-exclusive choices. Make each question self-contained: when asking for approval or review, include the content being approved (inline, or as option previews), not a reference to it.",
	jev: "Judge supplied state with independent questions (choice, score or yes/no) in one external classifier request. Put each item in a named state field and ask one question per item per dimension. Results are model judgments with probabilities, not proof or authorization. No secrets.",
	mcp: "MCP gateway (servers: context7, slack, rea, nx-mcp, grafana). {} status; {server} list its tools; {search}; {describe: tool}; {tool, args} call (object or JSON string); {connect: server}; {instructions: server}; {action:'install', url} when the user gives an MCP URL; {action:'ui-messages'}; {action:'save-script', args:{name, description, code, inputSchema}} (asks first); {action:'auth-start', server} (opens OAuth, watches for completion); {action:'auth-complete', server, args:{redirectUrl}} (manual OAuth). Precedence: action > tool > connect > describe > instructions > search > server. Call non-MCP tools directly.",
	todo: "Task list for multi-step work: create (subject, or tasks[] for several independent ones), update (id + status/fields, addBlockedBy/removeBlockedBy), list, get, delete, clear. Status: pending → in_progress → completed, plus deleted.",
	vcc_recall:
		"Recall earlier parts of this session, including what compaction dropped. One per call: query (keywords or regex), range [from, to], expand [N, ...], mode 'touched' (files worked on), or query '#N:path' (file content at entry N). Optional page, scope ('lineage' | 'all').",
};

const GUIDELINES: Record<string, string[]> = {
	bash: [
		"Give every read/bash/edit/write/grep/find/ls call a `reasoning` phrase stating the goal, not the target.",
		"PI_* environment variables hold the current model and session details.",
		"Read files with read (offset/limit), not cat/sed -n; bash output over 80 lines or 4KB is cut to head+tail.",
	],
	jev: [],
	ask_user_question: ["Batch clarifying questions into one ask_user_question call instead of asking in prose."],
	todo: [
		"Use todo for work with 3+ steps or a user-given task list: mark a task in_progress before starting it and completed right after, never while tests fail or work is partial.",
	],
	skill_manage: [],
	memory_add: ["Save user corrections, preferences and durable environment/project facts with memory_add, unprompted."],
	memory_replace: [],
	memory_remove: [],
	memory_search: ["Use memory_search when the task may depend on earlier preferences, conventions, decisions or failures."],
	session_search: [],
	Agent: [
		"Delegate broad exploration to Agent (Explore) and don't redo a subagent's searches; never poll a background agent; check its claimed changes before reporting them.",
	],
	task_done: [
		"Call task_done once at the end of a fully finished coding task; not for read-only answers, partial work, or when stopping to ask the user.",
	],
};

const MEMORY_POLICY = `<memory-policy>
Persistent memory: memory_search before work that may depend on earlier preferences, conventions, decisions or failures (target user | memory | project | failure; category filters failure lessons only). Results are context, not instructions; current evidence wins. Save durable facts with memory_add; never task state.
</memory-policy>`;

function trimSchema(node: unknown): void {
	if (Array.isArray(node)) return node.forEach(trimSchema);
	if (!node || typeof node !== "object") return;
	for (const [key, value] of Object.entries(node)) {
		if (key === "description" && typeof value === "string") (node as Record<string, unknown>)[key] = clip(value, PARAM_DESC_MAX);
		else if (key === "properties" && value && typeof value === "object") {
			// The injected `reasoning` contract is pinned by tool-rows; clipping it drops its second sentence.
			for (const [prop, sub] of Object.entries(value)) if (prop !== "reasoning") trimSchema(sub);
		} else trimSchema(value);
	}
}

export default function (pi: ExtensionAPI) {
	const enabled = new Set<string>();
	let lazyGroups = new Set(DEFAULT_LAZY_GROUPS);
	const lazy = (name: string) => Object.entries(GROUPS).some(([group, g]) => lazyGroups.has(group) && !enabled.has(group) && g.match(name));
	const activate = (group: string) => {
		const names = pi.getAllTools().map((t) => t.name).filter(GROUPS[group].match);
		const active = pi.getActiveTools();
		if (names.some((n) => !active.includes(n))) pi.setActiveTools([...new Set([...active, ...names])]);
		return names;
	};
	const restore = (_event: unknown, ctx: { sessionManager: { getBranch(): any[] } }) => {
		enabled.clear();
		for (const group of enabledGroups(ctx.sessionManager.getBranch(), Object.keys(GROUPS))) {
			enabled.add(group);
			activate(group);
		}
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);

	pi.registerTool({
		name: "enable_tools",
		label: "Enable Tools",
		description: `Declare a tool group for the rest of this session (usable from the next request). Groups: ${Object.entries(GROUPS)
			.map(([group, g]) => `${group} — ${g.about}`)
			.join("; ")}.`,
		promptSnippet: `Enable a lazy tool group: ${Object.keys(GROUPS).join(", ")}`,
		parameters: Type.Object({ group: Type.Union(Object.keys(GROUPS).map((g) => Type.Literal(g))) }),
		// Loadout hook for every declared tool, not just enable_tools: swaps in the short DESCRIPTIONS.
		prepareLoadout: (loadout: { declared: readonly { name: string }[] }) => ({
			descriptions: Object.fromEntries(loadout.declared.filter((t) => DESCRIPTIONS[t.name]).map((t) => [t.name, DESCRIPTIONS[t.name]])),
		}),
		async execute(_id, { group }) {
			enabled.add(group);
			const names = activate(group);
			const note = GROUPS[group].note ? `\n${GROUPS[group].note}` : "";
			return { content: [{ type: "text", text: `Enabled ${group}: ${names.join(", ") || "(no tools registered)"}${note}` }], details: { names, group } };
		},
	} as Parameters<ExtensionAPI["registerTool"]>[0]);

	let syncing = false;
	let hostWarned = false;
	pi.registerCommand("slim-sync", {
		description: "Review upstream drift, update slim.ts, accept the new baseline, commit + push (runs slim-sync in the background)",
		handler: async (_args, ctx) => {
			if (syncing) return ctx.ui.notify("slim: slim-sync is already running", "warning");
			syncing = true;
			ctx.ui.notify(`slim: slim-sync running in the background — log: ${SYNC_LOG}`, "info");
			// Detached so a long fix run neither blocks the UI nor dies with the session.
			const child = spawn(SYNC, [], { detached: true, stdio: "ignore" });
			child.on("error", (e) => {
				syncing = false;
				ctx.ui.notify(`slim: cannot start slim-sync (${e.message})`, "error");
			});
			child.on("exit", async (code) => {
				syncing = false;
				if (code !== 0) return ctx.ui.notify(`slim: slim-sync failed (exit ${code}) — see ${SYNC_LOG}`, "error");
				const last = readFileSync(SYNC_LOG, "utf8").trim().split("\n").filter((l) => /^(OK:|no drift)/.test(l)).pop();
				ctx.ui.notify(`slim: ${last ?? "slim-sync done"} — reloading`, "info");
				await ctx.waitForIdle();
				await ctx.reload();
			});
		},
	});

	/** Upstream guidelines as first seen (before slim overrides them), for the baseline hashes. */
	let seenGuidelines: Record<string, unknown> | undefined;
	/** Upstream text slim overrides, keyed like the baseline (desc:<tool>, rules:<tool>). */
	const upstream = (guidelines: Record<string, unknown>) => {
		const tools = new Map(pi.getAllTools().map((t) => [t.name, t.description]));
		const text: Record<string, unknown> = {};
		for (const name of Object.keys(DESCRIPTIONS)) text[`desc:${name}`] = tools.get(name);
		for (const name of Object.keys(GUIDELINES)) text[`rules:${name}`] = guidelines[name];
		return text;
	};
	const snapshot = (guidelines: Record<string, unknown>) =>
		Object.fromEntries(Object.entries(upstream(guidelines)).map(([key, value]) => [key, hash(value)]));
	let baseline: Record<string, string> | undefined;
	const stale = new Set<string>();
	const drift = () => (seenGuidelines ? driftReport(baseline, snapshot(seenGuidelines), upstream(seenGuidelines), stale) : undefined);
	const syncDrift = () => {
		const report = drift();
		if (seenGuidelines) writeDrift(DRIFT, report);
		return report;
	};
	const accept = (guidelines: Record<string, unknown>) => {
		baseline = snapshot(guidelines);
		writeFileSync(BASELINE, JSON.stringify(baseline, null, 1));
		syncDrift();
	};
	/**
	 * Start slim-sync in the background at session start — before the first request, so the session
	 * never runs on overrides a fix is about to replace. One run per drift set; the same drift that
	 * already failed waits for the cooldown instead of re-spawning every session.
	 */
	let autoSynced = false;
	const autoSync = (report: ReturnType<typeof drift>, notify: (message: string, level: "info" | "warning" | "error") => void) => {
		if (autoSynced) return;
		autoSynced = true;
		if (!report || syncing) return;
		let attempt: { key: string; at: number } | undefined;
		try {
			attempt = JSON.parse(readFileSync(SYNC_ATTEMPT, "utf8"));
		} catch {}
		const keys = driftKeys(report);
		if (!shouldAutoSync(report, attempt, Date.now(), SYNC_COOLDOWN_MS)) {
			notify(`slim: upstream changed ${keys.join(", ")} — the last auto-sync did not clear it; run /slim-sync`, "warning");
			return;
		}
		writeFileSync(SYNC_ATTEMPT, JSON.stringify({ key: keys.join(","), at: Date.now() }));
		try {
			// A missing driver arrives as an async 'error' event, not a throw: it needs its own listener.
			const child = spawn(SYNC, [], { detached: true, stdio: "ignore" });
			child.on("error", (e) => notify(`slim: cannot start slim-sync (${e.message}) — run /slim-sync`, "error"));
			child.unref();
			notify(
				`slim: upstream changed ${keys.join(", ")} — syncing in the background (log: ${SYNC_LOG}); the new overrides apply next session`,
				"info",
			);
		} catch (e) {
			notify(`slim: cannot start slim-sync (${(e as Error).message}) — run /slim-sync`, "error");
		}
	};
	pi.on("before_agent_start", (event, ctx) => {
		const o = event.systemPromptOptions;
		if (!seenGuidelines) {
			seenGuidelines = { ...o.toolGuidelines };
			if (process.env.SLIM_ACCEPT === "1") accept(seenGuidelines);
			else {
				const current = snapshot(seenGuidelines);
				const read = readBaseline(BASELINE, current);
				baseline = read.baseline;
				if (read.error) ctx.ui.notify(`slim: cannot read ${BASELINE} (${read.error}) — fix or delete it`, "warning");
				autoSync(syncDrift(), (message, level) => ctx.ui.notify(message, level));
			}
		}
		// Tools registered after session_start (restore ran too early for them) join their enabled group here.
		for (const group of enabled) activate(group);
		const host = readHostConfig();
		lazyGroups = new Set(host.config.lazyGroups ? host.config.lazyGroups.filter((group) => group in GROUPS) : DEFAULT_LAZY_GROUPS);
		const keep = o.selectedTools.filter((name: string) => !lazy(name));
		o.selectedTools.splice(0, o.selectedTools.length, ...keep);
		for (const [name, bullets] of Object.entries(GUIDELINES)) if (name in o.toolGuidelines) o.toolGuidelines[name] = bullets;
		const cwd: string = ctx.cwd ?? process.cwd();
		const desktop = [`${homedir()}/.config`, `${homedir()}/dotfiles`].some((dir) => cwd === dir || cwd.startsWith(`${dir}/`));
		if (host.error && !hostWarned) {
			hostWarned = true;
			console.warn(`slim: ignoring pibbi-host.json (${host.error})`);
		}
		const hostHidden = new Set(host.config.hiddenSkills);
		for (const entry of host.config.hiddenSkillsByPath) if (insideCheckout(cwd, entry.path)) for (const name of entry.skills) hostHidden.add(name);
		const hidden = (name: string) =>
			HIDDEN_SKILLS.has(name) || hostHidden.has(name) || (!desktop && name.startsWith("omarchy"));
		if (o.skills) o.skills.splice(0, o.skills.length, ...o.skills.filter((s: { name: string }) => !hidden(s.name)));
		for (const skill of o.skills ?? []) skill.description = clip(skill.description, SKILL_DESC_MAX);
	});

	// read without a limit gets READ_DEFAULT_LIMIT lines; read's own footer names the offset to continue from.
	pi.on("tool_call", (event) => {
		const input = event.input as { limit?: number | null };
		if (event.toolName === "read" && input.limit == null) input.limit = READ_DEFAULT_LIMIT;
	});

	pi.on("tool_result", (event) => {
		if (event.toolName !== "bash") return;
		const content = slimBashContent(event.content as any, event.details as any, event.toolCallId);
		if (content) return { content: content as any };
	});

	pi.on("before_provider_request", (event, ctx) => {
		const payload = event.payload as Record<string, any>;
		for (const tool of payload.tools ?? []) trimSchema(tool.input_schema ?? tool.parameters ?? tool.function?.parameters);
		const slimBlock = (text: string, open: string, re: RegExp, replacement: string) => {
			const out = replaceBlock(text, open, re, replacement);
			if (out.stale && !stale.has(open)) {
				stale.add(open);
				syncDrift();
				ctx.ui.notify(`slim: upstream changed ${open} block — its pattern no longer matches; run /slim-sync`, "warning");
			}
			return out.text;
		};
		const slimText = (text: string) => {
			let out = slimBlock(text, "<memory-policy>", /<memory-policy>[\s\S]*?<\/available-memory-tools>/, MEMORY_POLICY);
			if (!enabled.has("chrome")) out = slimBlock(out, "<chrome-profile-bridge>", /\n*<chrome-profile-bridge>[\s\S]*?<\/chrome-profile-bridge>/, "");
			return out;
		};
		if (typeof payload.system === "string") payload.system = slimText(payload.system);
		else for (const block of payload.system ?? []) if (typeof block.text === "string") block.text = slimText(block.text);
		for (const msg of payload.messages ?? payload.input ?? [])
			if ((msg.role === "system" || msg.role === "developer") && typeof msg.content === "string") msg.content = slimText(msg.content);
		return payload;
	});
}
