# 441 experiments: holding back an agent's work

Run on **pi 1.10.0** (`/usr/lib/pi-coding-agent/pi`) with **pi-subagents 0.26.3**, 22 December 2026, isolated config dir and `HOME`, fake model (no real model called). Setup: a throwaway pi package `@acme/slotpkg` whose extension logged every event with a timestamp and could hold, throw or ignore abort in any handler until a file appeared. Typed input went through a pty, and through a herdr pane of its own for `herdr agent prompt`. Pibbi's other extensions were not loaded (except `tool-rows.ts` for question 9).

## Recommended hooks (replaces the recommendation in 441-findings.md)

| Step | Hook |
|---|---|
| Acquire and re-acquire | `context`, idempotent per session. It precedes every request of a run, retries and the post-overflow rerun included. Return at once if `ctx.signal.aborted` or the session has shut down; stop waiting on the signal. |
| Lend | Parent's `tool_execution_start` for `Agent` with `run_in_background: false` and for `get_subagent_result` with `wait: true`: release own slot, count the calls. `tool_execution_end` only counts down. |
| Release | `agent_settled` **and** `session_shutdown`, idempotent, without touching `ctx`. In `print`/`json` mode also `agent_end`. |
| Crash | A slot must die with its process (lock or pid check): `SIGKILL` fires no event. |

`context` beats `agent_start`: at `agent_start` the typed message is not on screen yet, there is no spinner and herdr reports the pane idle/done; at `context` the message shows, "Working" spins, herdr reports `working`, and Esc ends the wait just the same.

## 1. Holding `agent_start`, typed turn, main session

- Held 62 s: no request reached the model until release. No timeout seen.
- Esc: `ctx.signal` exists and aborts 13 ms after the key. The run then goes `turn_start`, `context` (signal already aborted), `turn_end`(aborted), `agent_end`, `agent_settled`. No request was sent. The next prompt worked.
- A handler that ignores the signal stays held after Esc until it returns itself; then the run ends as aborted.
- While held: the typed message is not drawn, no "Working" spinner, and a second typed message queues as `Steering:`.

**Design:** works, but use `context` (above). A handler must listen to the signal.

## 2. Subagents

- Foreground (held 62 s), background, foreground resume, background resume and a `SubagentWorkflow` child all fire our `agent_start`, are held by it and send nothing until release. Resume of a live agent fires `agent_start` again, with no new `session_start`.
- Each child loads its own module instance in the same process (`globalThis` is shared). It runs as `mode: "print"`, `hasUI: false`, **also under a TUI parent**, with session name `<type>#<id8>`.
- Esc on the parent aborts a held foreground child's `ctx.signal`; child and parent both end `aborted` and settle.

`extensions:` values that **load** an extension at `<package>/extensions/slot-probe.ts`, package `@acme/slotpkg`:

| Value | Loaded |
|---|---|
| key absent, `true` | yes |
| `[slot-probe]` (file basename; directory name for `dir/index.ts`) | yes, that file |
| `[slotpkg]` (package name without scope) | yes, all of the package |
| `["@acme/slotpkg"]`, `[slotpkg/slot-probe]`, full path | yes (read as paths; last segment matched) |
| `other, slot-probe` (comma string) | yes |
| `[slot-probe.ts]`, `[other]`, `false`, `isolated: true` | **no** |
| `tools: ext:slot-probe` with `extensions: [other]` | **no** |

**Design:** add `pibbi` (all of Pibbi) or the slot extension's own file name to each `agents/*.md`. A child that loads none sends requests with no slot.

## 3. A throwing handler

Thrown in `agent_start`, `context`, `before_agent_start`, `agent_settled`, `tool_execution_start`, and in a child's `agent_start`: each time pi printed `Extension "..." error: ...` and carried on. The request went out, the tool ran.

**Design:** it fails open. A throw in the acquire runs without a slot; a throw before the release or lend line leaks or holds the slot, so release first and catch inside.

## 4. Holding `context`

- The second request of a turn (after a tool) was held, 62 s in one run; nothing was sent until release.
- Esc during the hold: the signal aborts, the run ends `aborted`, `agent_settled` fires, the session stays usable.
- After an abort during a tool, `context` still fires once more, with `ctx.signal.aborted === true`: do not acquire then.

## 5. Events at the end of a turn

| Path | Observed order | `agent_settled` |
|---|---|---|
| Normal | `turn_end`, `agent_end`, `agent_before_settle`(completed), `agent_settled` | yes |
| Esc while streaming or in a tool | `turn_end`(aborted), `agent_end`, `agent_settled` (no `agent_before_settle`) | yes |
| Provider 400 | `agent_end`, `agent_before_settle`(error), `agent_settled` | yes |
| Retry (529) | `agent_end`, then `agent_start` again, per attempt; one settle at the end, also when retries run out | once |
| Esc during retry backoff | `agent_before_settle`(error), `agent_settled` | yes |
| Overflow | `agent_end`, `session_before_compact`, summary requests, `session_compact`, `agent_start`, ..., settle | once |
| Threshold compaction | `agent_end`, compaction, `agent_before_settle`, `agent_settled` | yes |
| Queued steer and follow-ups, typed or from an extension | run inside the same run | once |
| `/new`, `/quit` while the main session works; `SIGTERM`, `SIGHUP` | abort, `agent_settled`, `session_shutdown` | yes |
| `SIGKILL` | nothing | **no** |
| `/new`, `/quit`, `/reload` with a background child running or held | child gets `session_shutdown`; **then** `context` and/or `agent_settled` may fire with a stale `ctx` (any access throws), or nothing may | **unreliable** |

- `/reload` while the main session itself was working produced no shutdown or reload events.
- Manual `/compact` sends a model request with no `agent_start`, `context` or settle: it takes no slot.

**Design:** `agent_settled` alone is not enough. Release on `session_shutdown` too, mark the instance dead there so a late `context` never acquires, and never read `ctx` on the release path.

## 6. Telling a typed turn from others

| How it starts | `input` | `before_agent_start` |
|---|---|---|
| Typed in the editor, initial CLI argument, prompt template | `source: "interactive"` (raw text) | `messageType: "user"` |
| RPC | `"rpc"` | `user` |
| `sendUserMessage` (also from a slash command) | `"extension"` | `user` |
| `sendMessage` with `triggerTurn`, idle | none | `"custom"` |
| Finished-subagent notice, idle parent | none | `"custom"` |
| Same notice, parent busy | none | none (only `message_start` role `custom`) |
| Typed while working: Enter / Alt+Enter | `"interactive"`, `streamingBehavior: "steer"` / `"followUp"` | none |
| Subagent's own prompt | `"interactive"`, but `mode: "print"`, `hasUI: false` | `user` |
| `herdr agent prompt`, idle or busy | `"interactive"` | `user` |

- Extension slash commands fire no `input`; what they send shows as `extension`, so a turn David starts with such a command looks automatic.
- Typed = `source === "interactive" && ctx.mode === "tui"`.
- `herdr agent prompt` is identical at `input`. `ctx.ui.onTerminalInput` does see a difference: one bracketed-paste chunk (`ESC[200~text ESC[201~`, multi-line too), then a lone `\r` **300-302 ms** later (8 trials), no other keys. `herdr pane send-text` + `send-keys enter` arrived as one chunk per character, about 1 ms apart.

**Design:** that pattern is a fragile heuristic: David pasting and pressing Enter differs only in the delay. Prefer marking agent mail where it is sent (mailbox or a prefix).

## 7. Lending

- Foreground `Agent` (also resume): `tool_execution_start`, child `agent_start` ... `agent_settled`, `tool_execution_end`.
- `get_subagent_result` with `wait: true`: the child had already started; its settle came before `tool_execution_end`.
- Three parallel foreground calls: all three starts first, children after, each `end` right after its own child's settle. Count them.
- Background `Agent` and `SubagentWorkflow`: `end` comes at once, before the child starts.
- Nested: a foreground child that starts a background grandchild **settles** while the grandchild runs, then gets `agent_start` again. The main session's bracket covers both runs.
- Parent identity: same process, so `globalThis`; a top-level child's `ctx.sessionManager.getHeader().parentSession` is the parent's session file. The nested background grandchild had no `parentSession` and no session file. Lending needs neither: the parent releases its own slot.

## 8. Headless parent with background agents

`pi -p` and `--mode json`, background child and `SubagentWorkflow`, child held 8 s: the parent fired `agent_end` and **no** `agent_settled`; pi-subagents waits inside `agent_before_settle` ("Waiting for background work to finish"). After release: child settles, parent gets `agent_start`, settles.

**Design:** confirmed lock-out: such parents keep every slot while their children wait for one. Release at `agent_end` in `print`/`json` mode; `context` re-acquires for the continuation. Our own `agent_before_settle` handler runs after pi-subagents' wait, so it is too late. TUI and RPC parents settle.

## 9. Showing the wait

- Main session: `ctx.ui.setStatus` and `setWidget` both draw during a held `agent_start` or `context` (status in the footer, widget above the editor).
- Waiting subagent: looks like a running one. Foreground: `Agent probe` row with a ticking time, fleet line `○ Agent probe 8s · ↓ 0 tokens`; only the zero tokens hint at it. Background: the ordinary launch row, nothing says it waits. herdr shows the pane `idle`.

**Design:** a waiting state has to be published by us and drawn by our own row or widget.

## Claims in 441-findings.md

- **Held:** same process and fresh module per child; the allowlist gap; handlers awaited with no timeout (`agent_start`, `context`); Esc aborts `ctx.signal`; thrown errors swallowed; `input` sources and notices; herdr mail looks typed at `input`; commands calling `sendUserMessage` count as automatic; lending waits and nested parents; headless hold-open; spinner absent at `agent_start`.
- **Did not hold:** acquire in `agent_start` (works, but `context` is better); release in `agent_settled` alone (disposed children, headless parents); "background and workflow agents return at once, so `agent_settled` releases normally" (not headless).

## Not tested

- Scheduled and `@mention` agents, `pi-btw` and mention-clone side sessions, `steer_subagent` on a held child, `maxTurns` aborts.
- Frontmatter that overrides `run_in_background`; the limit of 6 background places; `subagents:*` events.
- Esc during `before_agent_start`; a long hold in `input`; compaction before a run starts; `tree` summaries.
- Esc during `get_subagent_result` wait with the child still held.
- David's real keyboard (typing was scripted), herdr over SSH to another machine.
- Load order against `herdr-agent-state.ts` and Pibbi's other extensions; drawing the wait in `tool-rows.ts`.
