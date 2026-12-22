# Resume: spec #437, slots and order

- Spec: https://github.com/daveHylde/Pibbi/issues/437, tickets #438 to #446
- Worktree: /home/david/repos/Pibbi.spec-437-slots-and-order
- Based on `spec/408-nilsson-in-control` (PR #421), by David's choice. Merge that branch in regularly, and main once #421 is merged. The PR for this branch is not merged before #421.
- Can start now: #438 and #439, then #440 to #443. #444 and #445 wait for #408, and #446 for both.
- #440 lands in dotfiles, not here.
- #441 starts with finding out whether an extension can hold back a subagent's start.
- Words: `GLOSSARY.md`. Why load is not measured: `docs/adr/0001-slots-decide-not-machine-load.md`.

## Design

- One command, `scripts/slots.ts`, owns the rules; `slots.ts <subcommand>`. Modules beside it hold the parts, so tickets do not overlap: `scripts/slots.ts` (CLI, machine file, slot store: #438), `scripts/work-order.ts` (the order: #439), `scripts/named-locks.ts` (named locks: #443), `scripts/spec-slots.ts` (spec slots and the count of unfinished specs: #442; a spec slot belongs to the spec, not a process). `slots.ts order` hands over to work-order.
- The order is a pure function of (issues, marks, holds, locks, clock); reading GitHub is a separate thin layer. #440 to #445 use the function, none copies a rule.
- A slot record names its holder by PID and process start time (`/proc/<pid>/stat`), so a killed holder and a reused PID both free it. Every change of the store happens under one `flock`.
- Heavy slots stay the flocks the dotfiles `heavy` script takes; the slot command only counts them and says who is next.
- Tests use a fake folder, clock and GitHub answers, never the live state dirs, `/run/heavy` or the installed scripts.
- spec408-owner owns `capacity.sh`, `dispatch.sh`, tingfinn's board code and `herr-nilsson/SKILL.md` until it mails that #415 and #416 landed. Mail it before changing what the two scripts print or accept.

## State

- Done: #438 (merged here)
- Done: #439, with its follow-up (merged here)
- Done: #440 (merged here; the script is on dotfiles main and live)
- In progress: #441 (worktree 441-agent-slots): hook points tested, results in 441-experiments.md on that branch; build started 22 December
- Done: #443 (merged here)
- In progress: #442 (worktree 442-spec-slots), beside #441, which records `who` and `subagent` on an agent slot; #442 does the rest of the spec-slot rules
- In progress: #445 (worktree 445-board-slots); David approves a picture of the board before it merges. #444 starts when #442 has landed. Then #446
- Built: #462, board columns, draft PR #473. David approved the picture on 22 December: merge right after #421, once green and through the verify gate
- Built: #472, tingfinn reads the project board's Priority, draft PR #474: merge right after #421, through the verify gate. Checked live on Pibbi and Jobbi

## Rulings

- Ticket code and its fixes go to subagents on `claude-bridge/claude-sonnet-5-6`; the owner session writes none (David).
- #437's builders may start while the heavy line is the only reason capacity.sh says hold; on CPU, memory or a pause they wait. Full test runs go through `heavy` (David: "Yes, do 437 now").
- This PR waits only for #421. #434 no longer comes first.
- `herr-nilsson/*.md` stays untouched until spec408-owner mails that #415 landed.
- #444 overlaps #468 (spec #463, rolling updates): one shared, checked session start the dispatcher should use. No blocker; whichever lands last adapts. Check #468's state before briefing #444.
- Agreed with spec463-owner: #468 owns how a session starts, #444 what starts and when. #468 lands first, after #421 with #415; #444 builds on it and waits for its "pushed" mail.
  - The start is one call: name, workspace, tab label, prompt, directory. 0 only when a turn has begun and the name is right; else non-zero, naming the failed check.
  - It retries once itself: never retry around it in the same round. It may be called several times a round.
  - #444's round must skip a session that carries a live restarting mark (the mark is #468's).
- Pibbi work has raised priority (David): its checks go first in the heavy line, and this PR comes right after #421.
- The desktop has 4 heavy slots, not the spec's 3 (dotfiles 0e435f1); #438's machine file uses 4.
- #440: heavy reads the number of slots again while it waits. Today a waiting job keeps the number it started with, and at the head of the line it blocks everyone behind it after a change. The machine file replaces heavy's default by thread count.
- Priority is read from the issue field, else from the item on the repo's lowest-numbered open linked project (Pibbi has only the project field). #439 does it for the order; spec408-owner is asked to do dispatch.sh. The board is private: no ids or contents in the repo.
- A spec ticket's own Priority does not lift its spec unless it blocks work outside it (the spec, read literally). Priority does not cross repos through blockers.
- The waiting line and its ranking are built once, in #440, for heavy and agents; #441 uses it.
- GitHub fails on Jobbi when a project is asked for its Priority field by name (`projectV2.field(name:)`): list the fields. `fieldValueByName` on an item works.
- #473 and #474 sit on #421's branch: once #421 is squashed into main, merge main in, set the base to main and run the gate on their own diff.
- spec408-owner has #475: Priority from the project board in dispatch.sh, priority-card.md and the digest, a PR of its own after #421 and #474, built on branch 472-project-priority. Leave those files alone; never rebase or delete that branch before #475 has moved off it. #444 and #446 change the same files: check #475's state before briefing them.
- #421's gate fixes also touch tingfinn/internal/gh/board.go: merge its branch into 472-project-priority when spec408-owner mails that they are pushed. #421's branch stays until #473 and #474 point at main.
- Draft PR #476, based on #421's branch until that merges. Tick its ticket list when a ticket lands.
- Report to herr-nilsson-pibbi (not herr-nilsson-jobbi), only `decide:`, `waiting:`, `stuck:` and `done:`. A decision of David's: mail `waiting:`, then a card in this tab. Priority, order and resources across specs come from it. David's questions open in this tab.
- #446 also covers the line of command, the `progress:` mail and a spec session updating its own board rows (comment on the issue). It needs #410's board commands from #421.
- Merge order (herr-nilsson, 22 December): #421, #461, #473, #474, #475, #460; #434 whenever ready. One not ready at its turn is passed. So have #473 and #474 through the gate quickly once #421 is in. This spec's PR comes after them.
- #461 changes how mail reaches a session's input field: #441 tells David's typing from mail, so read #461 before its build.
- Before a ticket subagent: `HEAVY_SLOTS=4 CAPACITY_RESERVE_PCT=0 capacity.sh --ticket`. Only CPU, memory or a pause stops one. A hold for the heavy line or the usage window, also a full one, does not (David never judges on AI usage). Always set Sonnet 5.6 explicitly; reviews stay on Opus.
- #443 is merged (named locks). #474 passed the gate; its digest finding (digest.go says "no Priority" in a repo with only the project field) belongs to #475.
- #474 is merged (0a3c5ae). #473 is through the gate and ready; squash-merge it once CI is green. The repo has no auto-merge.
- #441 design, from the test: take the slot in `context` (idempotent, stops waiting on `ctx.signal`), release on `agent_settled` and `session_shutdown`, and in print/json mode also on `agent_end` (else a headless parent waiting for its children locks them out). Lend on `tool_execution_start` of a foreground Agent call or a waiting get_subagent_result. A throwing handler fails open, so catch inside. Every agents/*.md must load the extension. Typed = `source: "interactive"` in tui mode; `herdr agent prompt` looks the same, so mark agent mail where it is sent, never guess from timing.
- #473 is merged (c3e9c8c) and installed. The new `heavy` finds no `slots.ts` in the installed Pibbi until this spec's PR merges, and is first come, first served until then: after the merge, run dotfiles' `tests/heavy/line` and watch one real line.
- Never write over `heavy` in place: waiting jobs are still reading it. Land it through git, which makes a new file.
- `status --json` has `unfinishedSpecs.limit` only; #442 adds `used`, which #445's card already looks for, and gives slot and limit waits as `waiting[].reason`.
- New order from David (through herr-nilsson, 22 December): finish #437 now, all Jobbi work is paused for it; build in parallel whatever can start.
- #444 no longer waits for #468: it calls today's session start through one function, and #468 replaces that function when it lands. Before briefing #444, check whether #475 (same files) is on main.
- When #476 is ready: `skills/pibbi/merge-train/ready-gate.sh 476` instead of merging; the train mails `merged` or `pulled`. (The repo has auto-merge off, as found on 22 December: if the gate cannot queue, mail `decide:`.)
- David approved #445's look on 22 December: it goes to main with this spec.
- The install hold is lifted (herr-nilsson-pibbi, 22 December). Still NEVER restart spec3303-owner or close tab wE:t9X (an open key wizard): any live rollout or restart test leaves them out.
- #445 is merged into the spec branch (80e810b), mark fix included; check:diff green.
- #444 brief, agreed with spec463-owner (#468 at f643903 on spec/463-rolling-updates, PR #471, lands with the whole of #463):
  - Leave `start()` in dispatch.sh with its signature, `start NAME WS LABEL PROMPT WHAT [DIR]`, and make every start go through it. #468 replaces exactly its body with a call to `start.sh <name> <workspace> <tab label> <prompt> [dir]`. Whoever merges second takes the conflict.
  - `start.sh` exits 0 only when a turn has begun under the right name, retries once itself, and can take minutes: a round that fills several slots must start different names in parallel, and count each result.
  - Do not build the restart mark in #444: #468 adds marked names to the herdr agent list in `round()`, so they count as alive. Keep every alive check on that one list. (Mark: `${XDG_STATE_HOME:-~/.local/state}/pibbi/restarting/<name>.json`, epoch ms, live while `expires` > now; an unnamed session is `restart-<pane>`.)
  - #469 also touches dispatch.sh, only for a clean stop after the current round.
- #444 waits for #442 (its formal blocker). #475 is PR #479, open and ready: check if it is on main before the brief, else build on its branch.
- #441 and #442 are merged into the spec branch. The stray copy of the #441 builder (15:20Z) only read; nothing of it landed.
- 22 December, evening: main (#478, #479) is merged in and #476 is mergeable. Three builders run: #444 (444-dispatch-order), #446 part 1 (446-remove-capacity; part 2, deleting capacity.sh, after #444 is merged), and a fix on 441-agent-slots: since the #441 merge, test/implementer.test.ts "a SubagentWorkflow script starts no Implementer…" fails, so check:diff is red on the spec branch until that lands.
- Then: verify_gate, David's yes to each repo's start list (#444), ready-gate.sh 476.
- 22 December: David is away 1-2 hours and herr-nilsson is in charge. Send `decide:` to it; open a card only for production, money, access, deleting data or changed scope. Finish what is in flight and commit often: a stall on the AI limit before 17:30 is expected, go on after it. The spec says David himself approves each repo's start list (#444): mail that as `decide:` and say so.
- The implementer.test.ts failure is fixed (4a48cf0, merged): the spec branch is green. Loose ends, not of this spec: pi-subagents can drop the notice of a workflow that ends just before `agent_before_settle`; tingfinn TestLoadTrainLock failed once under load.
- #444 is merged into the spec branch, check:diff green. A repo's new work starts only after `dispatch.sh --approve` in its checkout: that is David's own yes (spec #437), never run it without it. `dispatch.sh --list` shows the list and starts nothing. #446 part 2 can go: its branch conflicts with this one in tingfinn/main.go.
- Main with #481 and #486 (mail waits in the mailbox) is merged in, green. The only builder left is #446 (part 2 released: delete capacity.sh; its held mail must build on #486). The comments on #446 are part of the ticket.
- Asked herr-nilsson-pibbi (`decide:`): David's yes to the start lists when he is back, on-hold on #355, and no `progress:` mails (built so unless told otherwise).
- After #446: verify_gate, then `ready-gate.sh 476`.
- Decided by herr-nilsson, 22 December (replaces the two questions above):
  - `progress:` mails ARE built in #446, as its first comment says: a ticket lands, the PR merges, the plan changes; one line, no reply. Until #446 is installed, this session itself still mails only decide/waiting/stuck/done.
  - Start lists: once #476 is merged and no builder runs, make the list fresh (`dispatch.sh --list` in each checkout), mail `waiting:`, then ask David with a card in this tab. Only after his yes: `dispatch.sh --approve`. #354 and #355 are to be on-hold (David has not grilled them), #480 is blocked by #463.
  - DO NOT INSTALL #437 before the sessions for #482 and #484 have started (on the old plan at 17:32; check `herdr agent list` for spec482-owner and spec484-owner): the old plan stops with the install. Merging is fine any time.
- 22 December, 17:40: #446 is merged into the spec branch (0e17403), check green. One addition is being built in the 446 worktree: the digest goes out only when something is stuck (David's rule in #446 is later than #408's design); movement is kept for the next digest sent. Land it, then verify_gate, then `ready-gate.sh 476`.
- The install gate is open: spec482-owner and spec484-owner were both running at 17:37.
- After the install: capacity.sh rules in the orders files are obsolete (the "heavy line" rule in both, "Never judge on AI usage" in Jobbi's); suggested locks for Jobbi: `lock:infra`, `lock:keycloak-prod`. herr-nilsson is the orders' only writer, so tell it, do not edit them.
