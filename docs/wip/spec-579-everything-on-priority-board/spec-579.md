## Problem Statement

tingfinn's screen spreads the state of David's work over many sections: Waiting on you, Incidents, Rollout, the Priority board, Off board, Parked, Needs triage and Messages. To know what is going on with one issue he has to look in several places. In his words, about the section "Rollout · 2 sessions on old code":

> "What is this section? I don't want it. I want it to be visualized on the priority board. Just like I want everything to be visualized on the priority board. […] The only thing I want to see is the git status at top, like we have now, and the resource overview. And then the only thing else is the priority board. And the priority board should have the information about the sessions, the working state, the blocked, the waiting on me, the PR connections, all this stuff, and as well the rollout. If there's stuff that's being rolled out, or stuff that needs my attention, stuff that's pending, it should be visualized very, very easily with either an icon or something on the priority board."

## Solution

The screen has the cards Pull requests, Actions and Slots, the **Priority board**, and at the bottom the input field and the status line. Nothing else. All that the other sections told is an icon on a Priority board line, with its full text in `i`.

Approved by David as mockups (made-up issues):

```
Priority board · ▶ 2 · ! 1 · ↻ 1               done  session   PR
Urgent · 2
▶2  1  #101 spec: rebuild the import so it s…  3/8    [5] ▲    ◐
    2  #102 Fix the login page on small scre…        [12] ● ↻
High · 4
▶1  3  #110 Choose a date format                      [9] ▲
 !  4  #111 Clean up old exports                      [3] ○    ✘
    ⊘  #112 Export as CSV
    ◷  #113 Move the backups
```

```
Priority board · ▶ 1 · ! 1                     done  session   PR
No issue · 3
 !     Rollout stopped: the update failed
▶1     Pick a name for the new tool                  [14] ▲
       Search grilling                               [15] ●
Urgent · 2
    1  #101 spec: rebuild the import so it s…  3/8    [5] ●    ◐
    2  #102 Fix the login page on small scre…        [12] ●
…
No priority · 14
    ◇  #131 Exports are slow on large files
    ◇  #134 Wrong date in the footer
```

| Icon | Where | Means |
|---|---|---|
| `▶1`, `▶2` … | first on the line | waits on David, in the order to do them; red = holds up the release or running work, yellow = holds up something, grey = holds up nothing, no colour = urgency not set |
| dimmed `▶`, no number | first on the line | listed for him, but nothing is open for him to act on yet |
| red `!` | first on the line | needs attention: an incident, a stopped rollout, a tab without an owner |
| `1`, `2` … | the place | its place in the order, as today |
| `◇` | the place | needs triage |
| `⊘` | the place | blocked by another issue |
| `◷` | the place | pending: a date, a gate, a hold, a lock, a free slot, a missing Priority or the limit on unfinished specs |
| `↻` | after the session's status mark | the session still runs old Pibbi code: yellow = waits for its restart or restarts now, red = the rollout stopped there |
| `⏸` | instead of the session's status mark | the session is parked |

## User Stories

1. As David, I want only the cards and the Priority board on the screen, so that there is one place to look.
2. As David, I want each issue that waits on me marked `▶` on its line, so that I see it where the work is.
3. As David, I want the `▶` numbered in herr-nilsson's order, so that I know what to do first.
4. As David, I want the `▶` coloured by urgency, so that I see what holds up running work.
5. As David, I want lines to stay under their Priority when they start to wait on me, so that the board does not reshuffle.
6. As David, I want `tab` to take me to `▶1`, then `▶2`, also out of view, so that I never search for them.
7. As David, I want `enter` on such a line to open the tab where the question is, so that I can answer at once.
8. As David, I want `a` on such a line to answer the question, as today.
9. As David, I want a second thing that waits on me for the same issue on its own line under it, so that none is hidden.
10. As David, I want what tingfinn found itself to wait on me numbered after herr-nilsson's items, so that it is not lost.
11. As David, I want an item with nothing open for me yet dimmed and not counted, so that I do not go there in vain.
12. As David, I want counts of `▶`, `!` and `↻` in the heading, so that one look says whether anything needs me.
13. As David, I want things without an issue in a group No issue above Urgent, so that a stopped rollout or a machine problem is in view at once.
14. As David, I want that group gone when it is empty.
15. As David, I want a problem nobody solved marked `!` on the issue it is about.
16. As David, I want to see on a session that it still runs old code, and whether the rollout stopped there.
17. As David, I want to tell a blocked issue (`⊘`) from a pending one (`◷`).
18. As David, I want planned work without an issue on the board as pending, so that I see what is coming to me.
19. As David, I want a line for every issue that needs triage, so that nothing new is hidden.
20. As David, I want a parked session marked `⏸`, so that I do not take it for one that stands still.
21. As David, I want `i` to say in words what every icon on the line stands for, so that no information is lost.
22. As David, I want `?` to explain the icons.
23. As David, I want what waits on me visible also when GitHub cannot be read.
24. As David, I want the same pings as today.
25. As David in the designer role, I want what waits on me and what needs attention shown, whatever its labels.
26. As David, I want my messages to herr-nilsson and his replies kept visible, without a section for them.
27. As herr-nilsson, I want the `snapshot` output unchanged, so that my instructions and counts still hold.
28. As David, I want specs on the board and not their tickets, so that one line per session tells me what is being done and how far it is.
29. As herr-nilsson, I want my instructions to say what David sees now, so that I do not send him to a list that is gone.

## Implementation Decisions

**What each section becomes** (screen only; the `snapshot` output does not change):

| Section today | On the Priority board |
|---|---|
| Waiting on you | `▶<n>` on the line of its issue; without one, a line under No issue. "nothing waits on you" goes: no `▶` in the heading says it |
| Incidents | `!` on the line of the issue, session or PR it is about, else a No issue line; session logs that cannot be read on a machine are a No issue line each |
| Rollout | `↻` after the session's status mark; a stopped rollout also `!`, on the session's line when it stopped at one that has a line, else a No issue line |
| Off board | No issue |
| Parked | `⏸` in the session cell; without an issue or a tab, a No issue line |
| Needs triage | `◇`, a line for every one |
| Messages | under the line it is about and beside the field, as today; those that do not fit there are lines under No issue |
| Upcoming (never on the screen) | its issue's `⊘` or `◷`; an item without an issue on the board is a `◷` line under No issue |

- **Specs, not tickets** (David, 23 Dec 2026, after the mockups; it replaces every other text here that gives a ticket a line). On the screen a sub-issue has no line, whatever its state: its parent's `done` count is its progress. All that is about it (session, PR, `▶`, `!`, `↻`, `⏸`, message, selection) is on the line of its nearest ancestor that has one, and `i` there names the sub-issue. Exceptions: a sub-issue that has sub-issues of its own is a spec under a larger issue and keeps its nested line; one with no ancestor on the board stands by itself. An issue that belongs to no spec keeps its line. A ticket's own wait (`⊘`, `◷`) or triage (`◇`) is only in the parent's `i`, never the parent's place. `snapshot` still lists tickets.
- **Red error lines** (a board file, the project board or the PRs could not be read, messages) stay, directly under the board's heading.
- **Heading.** `Priority board`, then ` · ▶ n`, ` · ! n` and ` · ↻ n`, each left out at zero. `▶` counts the numbered items, `!` and `↻` the lines on the screen that have them. In the designer role `design only` stays. On a narrow pane the column names give way before the counts.
- **First column.** `▶<n>` and `!` may both stand on one line: `▶1!`. The column is only as wide as needed, and absent when no line uses it.
- **Numbering.** The ready items in herr-nilsson's order, then what tingfinn found itself. The number is the item's, so it is the same as the rank in `snapshot` for herr-nilsson's items.
- **Which line an item is on.** The issue the item is about, by today's rule; for a ticket, its spec's line. When that issue has no line of its own (closed, in another repo, not on the project, the project not read yet or not readable), the item is a No issue line, with its `#n` when known. No item is ever without a line.
- **Several items on one issue.** The first ready one is on the issue's line. Each further one is a line nested under it, with its action as the title and its own tab.
- **A line with `▶`** shows the item's tab in the session cell; `enter`, `a` and `i` act on the item, in any workspace, as on today's Waiting on you row. `i` gives the item in full and then the issue's own lines.
- **`tab`** goes to `▶1` when the selection is not on a numbered line, else to the next number, and round. In the input field `tab` keeps its meaning.
- **No issue** stands first, above Next and Urgent, headed `No issue · <n>`, in the board's columns, only when it has lines. Within it: `!`, then `▶` by number, dimmed `▶`, sessions, `◷`, messages, and finished sessions dimmed last.
- **A tab without an owner** has the `!` in the first column; its session cell then shows the agent's real state. This replaces the `!` that stood as the session's status mark.
- **Incidents and what they are about.** A problem of the watch keeps the session (with its machine), tab and PR it is about, in the watch file too, so the board can place it. One stored without it goes under No issue. When a problem becomes an incident does not change.
- **Rollout.** A session is matched by its pane, else its name, on this machine only. A session of another repo, or herr-nilsson's own, has no line here and is not counted. If a line stands for several sessions, `↻` shows when any of them has it, red before yellow; `i` says which, and why.
- **The place.** One of: the number, `◇`, `⊘`, `◷`, else empty; the first that applies. `–` is gone. An issue is `⊘` when the order says it is blocked by an issue, or its upcoming item still waits for a merge or an apply; every other wait is `◷`. The order command's JSON says whether an item is blocked by an issue, so tingfinn does not read it out of the reason's words. The yellow place of an issue marked next stays, and Next keeps its group.
- **Triage.** Every open issue labelled `needs-triage` has a line: on the project, under its Priority; as a sub-issue whose parent has a line, named in that line's `i`; else under No priority, after the others. One with a session has a line too. GitHub is asked for 100 of them; when there may be more, a dimmed last line says so.
- **Designer role.** The filter on the label `design` stays, also for triage. An issue with `▶` or `!` is shown whatever its labels, and No issue keeps its `▶` and `!` lines only.
- **Icons are one cell wide** in every terminal the current marks are chosen for.
- **Pings** do not change: they follow the items and the rollout file, not the sections. Neither do the watch, its mails, the digest, or the board files' formats apart from the watch file's addition.
- **herr-nilsson's instructions.** Snapshot sections and mail texts keep their names (`Waiting on you`, `Incidents`, `Needs triage`). Only the sentences that say what David sees on his screen change.
- **#572** comes first and changes the same layout. It removes the text column, and that text does not come back. Its table names Waiting on you and the Parked section as places to see some of it. After this spec those are: `with you` → `▶<n>` and `i`; `not ready for you` → dimmed `▶` and `i`; `waits on you, not in Waiting on you` → a numbered `▶` and `i`; `unaccounted: no owner` → `!` in the first column and `i`; `parked` → `⏸` and `i`; no free slot → `◷` and `i`.

## Testing Decisions

- A good test gives the board its files and answers (herdr, GitHub, slots, rollout state) and checks the lines on the screen, the `i` text or what a key does; never an internal function's result.
- One seam, the existing one: tingfinn's dashboard tests, which build a model from fixtures and read its rows and view. Prior art: the tests of the Priority board, Waiting on you, the rollout section, incidents and parked sessions there.
- The order command's new field is tested in the work-order tests.
- Tests of the removed sections are moved to the line, icon and `i` text that replace them, not dropped.
- The `snapshot` output is unchanged, and a test holds that for every section this spec takes off the screen.
- One test draws a board with everything on it at once and finds no heading but the cards, Priority board, No issue, Next and the Priority levels.
- Widths of 60, 130 and 200 cells: no line wider than the pane, and all icons still visible.

## Out of Scope

- The three cards, the input field and the status line
- The `snapshot` output, pings, the watch's rules, mails and the digest
- The rollout itself, and how the dispatcher orders work
- The Pull requests card's own `!` for a PR without an owner
- Setting a Priority or taking up triage issues from the board

## Footprint

An estimate, not a promise, compared with the other open specs on 23 December 2026.

- **Features:** tingfinn's Priority board takes over what Waiting on you, Off board, Incidents, Rollout, Parked, Needs triage and Messages told; `tab` between numbered items.
- **GUI areas:** tingfinn's screen below the cards, its `i` text and `?` help.
- **Configuration and infrastructure:** none. The watch file keeps what a problem is about; the order command's JSON gets one field.
- **Likely files:** `tingfinn/internal/dash/` (`waiting.go`, `priority.go`, `ledger.go`, `rollout.go`, `parked.go`, `field.go`, `rows.go`, `board.go`, `watch.go`, `actions.go`, `snapshot.go`, `model.go` and their tests), `tingfinn/README.md`, `scripts/work-order.ts`, `skills/pibbi/herr-nilsson/` (`SKILL.md`, `board.md`, `mail.md`, `work.md`), `GLOSSARY.md`, `CHANGELOG.md`, `test/work-order.test.ts`.

Overlaps:

- #589 (not started) changes the same board code and needs what this spec decides: this one goes first, and its ticket #598 is already blocked by this spec.
- #584 (started) adds a cached read to `scripts/work-order.ts` and edits `slots.go`; #582 adds one field to the same JSON. Harmless: whoever lands second merges, and an older cached order may lack the field.
- #573 (started) edits the `/tmp` line in the Slots card and the snapshot. Harmless: other code in the same files; #577 changes the snapshot there on purpose.
- #627, #588, #585, #603 and #614 edit other sentences of the same instruction files. #526 changes where changelog entries go. Harmless.

## Further Notes

- "Git status" is read as the Pull requests and Actions cards and "resource overview" as Slots.
- Decided by David on 23 Dec 2026: numbered `▶` with lines staying put; No issue first, above Urgent; a line for every issue that needs triage, except a spec's own tickets; planned work without an issue shown as `◷`.
- The tickets are a chain, as they change the same layout code.

