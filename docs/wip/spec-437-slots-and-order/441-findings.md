**Yes, an extension can do it**, for every subagent that loads that extension. `extensions: false` and `isolated` agents load none, so covering them needs a patch. Paths: `S/` = `node_modules/@tintinweb/pi-subagents/src/`, `P/` = `node_modules/@earendil-works/pi-coding-agent/dist/core/`. `P/` is pi **1.7.0**; the running pi 1.10.0 is a binary without JS source, so re-check it there with a spike.

**1. How subagents run**
- In-process, same PID: `createAgentSession` + `bindExtensions` (`S/agent-runner.ts:1373,1390`). Handlers fire, with no UI bound. Each load is a fresh module (`P/extensions/loader.js:504`), so share state through `globalThis`.
- **Gap:** all 7 `agents/*.md` set an `extensions:` allowlist (e.g. `[pi-lsp]`), which drops Pibbi's handlers. Add the slot extension's name (or `pibbi`, meaning all of Pibbi) to each (`S/agent-runner.ts:1032-1056`, names `:95-143`).

**2–3. Hook points**
- Handlers are awaited, with no timeout (`P/extensions/runner.js:827-833`, `971-976`, `1135-1155`). `input`, `before_provider_request` and `turn_start` are awaited too.
- **Acquire in `agent_start`** (`agent-loop.js:55,73`): it precedes the first request, and Esc or stop aborts `ctx.signal` (`P/agent-session.js:~770`). The handler must listen to that signal.
- **Not `before_agent_start`:** Esc only sets a flag there and waits for the handler; there is no signal to observe (`P/agent-session.js:1496-1561,2082`).
- **Re-acquire in `context`** (every request, `agent-loop.js:268`) after lending. **Release in `agent_settled`**, not `agent_end`.
- A thrown error in these handlers is swallowed, so the request goes ahead without a slot.
- This covers background, foreground, resumed, scheduled and workflow agents, which all go through `session.prompt` (`S/agent-runner.ts:1444,1518`). A steered running agent already holds its slot.
- Not covered: compaction before a run; `pi-btw` and mention-clone side sessions (not checked).

**4. Queue, events, patching**
- Background limit is 6 here (`~/.pi/agent/subagents.json`); foreground is unlimited; nested and workflow agents take no place (`S/agent-manager.ts:536-545`). An agent waiting for our slot still occupies one of the 6.
- `subagents:created/started/completed/failed/steered` events and `Symbol.for("pi-subagents:manager")` exist; none can delay a start.
- It is **not vendored or patched**: exact npm pin 0.26.3 (`THIRD-PARTY.md:418`). A patch means vendoring it; the gate would go before `session.prompt`.

**5. What started the turn**
- `input.source` is `interactive`, `rpc` or `extension`. Nilsson mail and auto-continue use `sendUserMessage`, so `extension` (`extensions/nilsson-inbox.ts:203`).
- Finished-subagent notices use `sendMessage`: no `input`, and `before_agent_start` has `messageType: "custom"` (`S/index.ts:~446`).
- Subagent prompts also default to `interactive`, so check `ctx.hasUI`/`ctx.mode` first.
- **Gap (inferred):** `herdr agent prompt` types into the editor, so it looks like David. Fix: send that mail through the mailbox, or mark it with a prefix.
- **Gap:** commands David types that call `sendUserMessage` (wizard, skill commands) would count as automatic.

**6. Lending**
- Waits: a foreground `Agent` call, including foreground resume, and `get_subagent_result` with `wait: true` (`S/index.ts:3168-3175`). Lend on `tool_execution_start`; end on `tool_execution_end`, with a count for parallel calls.
- Do not trust the `run_in_background` argument alone (inferred: agent settings can override it). Confirm with the child's record.
- Background agents and `SubagentWorkflow` return at once, so `agent_settled` releases normally.
- A nested parent waiting on background children has settled, then is prompted again (`S/agent-runner.ts:730-760`).
- Headless parents can hold a run open for background agents (`S/index.ts:~1537`, partly read). Test this for lock-out.
- A child can find its record by the `#<id>` in its session name (`S/agent-runner.ts:1381`).

**7. Showing the wait**
- Main session: `ctx.ui.setStatus`. The "Working" spinner only appears at `turn_start`, so it will not show yet.
- Subagent: its own UI is a no-op. Publish the state on `globalThis` and have `extensions/tool-rows.ts` draw it in the agent row (`:476`, inferred to work for foreground rows too).
- The package's widget and fleet list would need a patch.

**Recommendation:** build it as an extension, list it in every agent definition, and patch only if `isolated` or `extensions: false` agents must be counted. Holding the parent's `tool_call` instead would miss scheduled, workflow and resumed-by-mention agents, and risks lock-out.