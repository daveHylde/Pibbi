# tingfinn

The work board of `/herr-nilsson`'s organisation: one repo's agent sessions, open PRs and who owns
them, merge train and what waits on you, in one terminal screen beside herr-nilsson, in the pane of the same name.
Everything the organisation does goes through it: herr-nilsson starts it, writes its decisions file and reads it back
with `tingfinn snapshot`; it runs the merge train and the dispatcher, which writes its sessions file; you can also run
it by hand.

## Run

```bash
"$(<pibbi>/tingfinn/build.sh)" --decisions <agent dir>/herr-nilsson/<owner_repo>.decisions.json \
  --sessions <agent dir>/herr-nilsson/<owner_repo>.sessions.json
```

- `<pibbi>` is this package's folder; `<agent dir>` is `$PI_CODING_AGENT_DIR`, default `~/.pi/agent`.
- `build.sh` builds the binary into `${XDG_CACHE_HOME:-~/.cache}/tingfinn/` when it is missing, older than the
  source or built from another copy, and prints its path. Needs Go, plus `gh` (signed in) and
  [herdr](https://herdr.dev) at run time. A repo whose remote is on a Gitea needs no `gh`: see [On Gitea](#on-gitea).
- `--repo owner/name` (Gitea: `host/owner/name`) picks the repo; default is the current directory's. `--decisions` and `--sessions` (the board
  files, see The board files) are optional: without both the dashboard shows only the live parts; a file not written
  yet reads as empty.
- `--project <n>` picks the GitHub project that is the Priority board (see What it shows); default is the repo's
  lowest-numbered open linked project.
- `--train <path>/merge-train.sh` makes the dashboard run the repo's merge train itself, reporting each PR to
  its owning session, else to herr-nilsson (`herr-nilsson-<repo>`); start it from the repo's checkout. The train starts with the dashboard, or, while another train holds the repo's lock,
  once that one stops. After an early exit it restarts 30 s later, and after its own 12 h stop a new one starts
  at once, so killing the train by hand only restarts it. A train that refuses to start (exit 2, such as `gh`
  failing) is tried 30 s later, after three refusals in a row every 5 minutes; one that cannot start at all, every 5
  minutes. It is never given up on. While it is down, the board says since when, why and when the next try is (see
  Pull requests). Its
  output goes to `train.log` in its state dir. Quitting the dashboard stops it. The train also runs the ready gate, without `--yes`, on a PR that has been green and unqueued for 2 minutes
  (merge-train's skill, A green PR nobody queued), unless it is a draft or labelled `merge-later`. `e` runs `ready-gate.sh` from beside the same script; without
  `--train`, `e` says so and does nothing.
- `--dispatch <path>/dispatch.sh` (herr-nilsson's, beside its skill; needs `--decisions` and `--sessions`) makes the
  dashboard run the repo's dispatcher, which starts the work of the calculated order (`slots.ts order`)
  while slots are free, only what David has approved item by item (`dispatch.sh --list`, `--approve <n>…`), proposes the
  next spec in that spec's own session when nothing approved is ready (no notification from tingfinn for its card), restarts dead
  implementation sessions, mails herr-nilsson (`herr-nilsson-<repo>`) failed starts, adds
  open issues missing from the Priority board (`--project` is passed on to it; never setting a Priority) and, once a
  day, starts one card session about the issues without one. Start it from the repo's
  checkout: new tabs open there. It is supervised like the train (restarted 30 s after an early exit, waiting while
  another dispatcher for the repo runs, stopped on quit); its output goes to
  `${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/herr-nilsson-<repo>.log`. The rules are in the script's
  header. `--dispatch` also makes this board the **watch** (see Watch): the board herr-nilsson starts owns the org's
  live state and pushes its changes to herr-nilsson.
- `--slots <path>/slots.ts` (Pibbi's `scripts/slots.ts`): the slots card and the work order (see What it shows), by
  running `slots.ts status --json` and `slots.ts order --json --cached --repo <repo>` with `node` on each GitHub
  refresh. `--cached` takes the issues and branches `order` last stored, and reads them from GitHub only when that is 6
  minutes old, so the order can be that old; marks, holds, the pause and locks are current, and while a named lock is
  held, whether it is released is looked up on GitHub every time. Without the flag, the
  `scripts/slots.ts` of the Pibbi the binary was built from; `""` shows no card and no order.
- `--remind <duration>` (default `2h`; `0` turns reminders off): how often the board reminds you about the top
  waiting item; a red one, and in quiet hours a production incident, every 15 minutes, or every `--remind` if that is
  shorter. See Pings.

## On Gitea

The client follows the repo's remote: on a Gitea (a `host/owner/name` repo) tingfinn reads and writes through Pibbi's
`scripts/bin/forge` with the `tea` login of that host. Open PRs, Actions, `needs-human`, what it watches and warns
about, the Priority board, turning auto-merge off and pausing the train work as on GitHub. Gitea has no project board:
every open issue is on the board (`--project` picks nothing), its Priority its `priority:<level>` label, its tickets the
issues whose body says `Part of #<spec>` and that the spec depends on. A refresh asks once per open issue for those and
for what blocks it. When Gitea does not answer, the last state stays on screen with the error. A refresh reads a PR
again only when its `updatedAt` moved; checks and conflicts come with the list, and the review threads of a PR that
has any are read every time, since resolving one does not move it.

## Pings

The board tells you what waits on you through herdr's own notification (`herdr notification show … --sound
request`), so herdr's settings decide how it reaches you; tingfinn never changes them.

- A thing that waits on you (`▶`, below) is pinged when it becomes ready, one tingfinn found itself too, naming its
  action and tab. The board holds it 2 minutes, so items arriving within them share one notification; on a first start, what
  already waits shares one too.
- While something waits, it reminds you about the **top** ready item only (`▶1`), every 2 hours since
  the last notification that named it, a red one every 15 minutes (`--remind`). Quiet hours change this (below).
- A notification about several items names the first three in the list's order and ends with `and <n> more`.
- Never more than one notification a minute. One herdr refused is not counted as sent and is tried again.
- An item is the same while its machine, tab and text are; one herr-nilsson lists for a tab tingfinn already showed
  takes over its times. One that leaves the list and returns is new.

A rollout that stopped on a session or on tingfinn (`pibbi/rollout.json`) is pinged once per version, naming what
failed; all boards of a machine share that one ping (`pibbi/rollout.pinged-<version>`).

**Quiet hours.** `"pibbi": { "quietHours": "23:00-08:00" }` in pi's `settings.json`
(`~/.pi/agent`, or `$PI_CODING_AGENT_DIR`) holds every notification above but a production incident's (below), popup
and sound, from the start (included)
to the end (not included), in the machine's local time, every day; the window may cross midnight. Cards, the list and
the rest of the board go on as ever, and nothing held counts as pinged. When the window ends, every ready item not
pinged since shares one notification, those pinged before it ended too, and reminders count from it; a rollout still
stopped gets its own. A board restarted, or not running at the end, does the same. It reads the setting as it runs, so
a change applies at once. Unset, nothing is held. A value that cannot be read, or whose start equals its end, holds
nothing either, and the status line says so.

**Production incident.** An item herr-nilsson has marked as one (`waiting add --production-incident`, `waiting move
--production-incident`; `=false` takes the mark off) pings also during quiet hours, once it is ready. Marked items
arriving within 2 minutes share a ping, which names and counts only them; one pinged before it got the mark is pinged
again. The first marked item in the list is then reminded about every 15 minutes, whatever stands above it and whatever
its urgency; a shorter `--remind` applies, and `0` turns reminders off. Outside quiet hours the mark changes nothing.
It is not the board's own incident ([Watch](#watch)), a problem told three times.

The board keeps when it first saw each item and last named it, and when it got the mark, in `<owner_repo>.pings.json` beside the decisions
file, so a restart neither repeats nor silences a reminder; without `--decisions` it forgets on quit.

## Snapshot

```bash
"$(<pibbi>/tingfinn/build.sh)" snapshot --decisions <agent dir>/herr-nilsson/<owner_repo>.decisions.json \
  --sessions <agent dir>/herr-nilsson/<owner_repo>.sessions.json
```

Loads the board once (files, herdr, GitHub, slots and order) and prints it as Markdown, one `##` heading per section, without
colour or scrolling, then exits. It keeps what the screen leaves out for agents: the `slots:` and `merge mode:` lines
instead of the dashboard, each kid's issue, state, PR, ask and next step on its tab, an **Open PRs** section (every
open PR with its states and owner, marked by its most pressing state: `◌` draft, `✘` conflicts or CI failing, `✎`
changes requested or open threads, `⏸` held for verification, `⇶` queued, `◐` CI running, `↓` behind main, `✔` ready) and a
**Merge train** section (state, queue, next to land, last merged and pulled, PRs queued off the train). Takes `--repo`,
`--decisions` and `--sessions` like the screen. herr-nilsson runs it whenever it needs the overview.

## What it shows

Read live: the repo's herdr tabs on every `herdr machine list` machine, every open PR with its checks, review and
merge state, the merge train's `status.json` (from the `merge-train` skill), the `needs-triage` issues and the
repo's GitHub Actions runs. From the
board files: the goal (`snapshot` only), the merge mode, what waits on you, what is upcoming, the adopted sessions and the tabs that are yours
(decisions file); each session's issue and next step and who owns each PR (sessions file); which issues are applied
([the applied records](#the-board-files)). Which issues waited on for a merge are done is read from GitHub.

At the top, a dashboard: two cards stacked on the left and the **Pull requests** column on the right; on a pane under
about 90 columns the cards sit side by side (one to a row when very narrow) with Pull requests below them:

- **Slots** (with `--slots`): used and total spec and agent slots, then the taken and total cores and memory of
  heavy jobs, yellow when full, the part kept for S jobs (`S only 4 cores 4G`), and the
  limit on unfinished specs, as `unfinished <used>/<limit>` once the command counts them, else `unfinished limit
  <limit>`. Below, each running (`●`) and waiting (`◌`) heavy job with its size, repo and command (the local CI
  runner's read `CI`), 6 at most, `+n more` and their sizes past that. Without a room in the machine file, or from an older slot
  command, the card shows used and total heavy slots instead, and no jobs. The `slots:` line of `--snapshot` gives
  the same, the jobs as their sizes. A command that fails or is missing is one `✘ error` line in the card; the slots it could still read and the
  last order stay. A `/tmp` line always shows how full the temp directory's file system, or your quota on
  it, is ([A full /tmp](#a-full-tmp)).
- **Actions**: the repo's GitHub Actions runs worth a look, counted in its title (`✘` failing, `▲` slow, `◌` queued,
  `●` running; `✔ quiet` when none), then up to 6 of them, `+n more` past that: failures first (newest first: a
  `failure`, `timed_out` or `startup_failure` run under 24h old whose workflow has not run again since on the same PR,
  else branch), then slow, queued and running runs (oldest first). Each reads its mark, how long it has run (queued:
  waited; failed: took), when it started (queued: was queued), `queued`/`failed`, the workflow and its `#<PR>` (a
  merge-queue run's PR from its branch), else its branch. A failed run on `main` with no PR reads `run on main
  failed: <workflow>`, so it is not taken for the train's state. A run is slow past twice the median of its workflow's
  successful runs in view (at least 5m; 30m when none finished); a run queued 5m or more turns yellow. It costs one
  REST call per GitHub refresh (`actions/runs`, the 50 newest runs: on a busy repo that is the last half hour or so)
  and keeps the last result between refreshes; a failed call shows `✘ error` and why, with the runs last read under it.
- **Pull requests**: every open PR, under two lines of status. The heading counts them and shows the merge train
  (`● train` running, `■ train stopped`, `○ no train yet`, `✘ train:` and the error when its state cannot be read) and the merge mode (`all` green, `safe-only` yellow, `none`
  red). While no train runs, lines under the heading say `down since <time>: <why>` and, when this board tries
  again, `next try <time>`: `it refused to start`, `it cannot start: …` or `it died (exit <n>)` as this board saw it,
  else from the train's `status.json`: `its hours ran out`, `the machine restarted`, `it died` or `it was stopped`.
  A try that ran no train keeps the time the last one ran and why it ended:
  `down since 00:36: the machine restarted; it refused to start`.
  The Merge train section of `snapshot` says the same. The line below counts `⇶` queued, `◐` with CI running, `✘` with CI failed, `⏸` held and `✔` merged today (of the
  100 last merged), and names the bottleneck: `⧗ <stage> <time>`, the stage whose PRs have waited longest added up.
  Then one line per PR: its place in the train (else a red `!` when nobody owns it, else `⏸` when a hold covers it),
  number, short title, stage, what it waits for now, and how long it has waited; a yellow `⧗` marks the longest wait
  in the bottleneck stage. The train's queue comes first in its order, then the rest by stage, closest to merging first
  and the longest wait first within one: `merging` (queued, and GitHub can merge it now), `queued`, `ready`, `held`
  (only a hold is left), `CI <done>/<total>` (skipped checks left out), `review` (a review, open threads, or you, for
  `needs-human` on it or its issue), `fix` (conflicts or failed CI) and `draft`. Held PRs and drafts are dimmed, and a held one gives the reason after its `⏸`, cut to fit. Holds are the `- hold:`
  lines of herr-nilsson's standing orders, matched as `ready-gate.sh` does; a PR of over 100 files that no line is seen to cover
  reads `maybe`. The wait counts from when it was queued, else from its last move: opened, last commit, draft or ready,
  or labelled `needs-human`; a review or a check that finishes does not restart it. Enter goes to the tab of the
  session that owns the PR; `e` and `x` act on it as elsewhere. It is all in the one PR query per GitHub refresh, plus one for the labels of the
  closing issues in other repos when an open PR has any.

Then the **Priority board**, which holds everything else: the screen is the three cards and this board, read top to
bottom, over the input field and the status line. Issues that are not ready for an agent are herr-nilsson's to take you
through; `ready-for-agent` ones with a Priority are started by the dispatcher in the calculated order, each once David
has approved it.

- **What waits on you** (the decisions file's `waiting`, and what tingfinn finds itself: an open `you:` tab, a blocked
  agent no item names, a typed prompt beside a session): each is a `▶` on the line of the issue it is about, which stays under its Priority, in its place.
  A ready item is `▶<n>`: the numbers follow herr-nilsson's order, most important first, then what tingfinn found. The
  mark has its urgency's colour: red = you hold up the release or other running work now,
  yellow = holds up something, not urgent, grey = holds up nothing; not set or unknown = no colour. The heading counts
  them (`▶ 3`). `n` goes to the next line with a `▶<n>` down the screen, and round; `tab` goes to `▶1`, then the next
  number, and round (in the input field both keep their meaning).

  The whole line of a ready item is light yellow, from edge to edge of the pane, and a stronger amber with bold text
  when selected. Its text is near-black and its parts lose their colours, but for `▶` (dark red, dark brown, dark grey,
  near-black when no urgency is set) and the `!` (dark red). These are fixed colours, not the terminal theme's, but in
  a 16-colour terminal: black on bright yellow, selected on yellow, the `▶` red, magenta, blue or black. A line with a
  dimmed `▶`, or that waits on anything else, has no background, and `snapshot` has none.

  On a line with `▶` the session cell shows the item's tab, and `enter` goes to it, in any workspace of this machine
  (an item with no live tab leaves the cell with the issue's own session, and `enter` goes there if that session is on
  the item's machine or the item names no tab; if not, `enter` says where an item on another machine is, and does nothing for one on this one);
  `a` answers the item, `w` and `M` are about it, and `i` gives the item in full and then the issue's own lines. A
  message about an item shows under its line. A second item on the same issue is a line nested under it, with its action
  as the title and its own tab and number. An item with no issue, or whose issue has no line (closed, in another repo,
  not on the project, the project not read yet or not readable), is a line under **No issue**.

  Each numbered item has something open for you in its tab: a question, a dialog, a typed prompt or a program that
  reads what you type.
  An item that has not is **not ready**: a dimmed `▶` without a number, not counted, not pinged, and herr-nilsson is
  mailed to fix it (Watch). That is an item that names no tab, whose tab no workspace of its machine has
  (`no live tab: <label>` in `i`), or whose tab was read and has nothing open: no pane herdr calls `blocked`, no pi
  dialog on an agent's screen, no typed prompt at the end of another pane's screen, no foreground program waiting in a
  terminal read (Linux, this machine). An item naming
  herr-nilsson's own tab is never ready: a question for you opens in the tab of the session that owns the work. What
  cannot be read or told apart (`sudo` asking, a script on another machine, a tab not read yet) counts as ready.
  `snapshot` lists each item under **Waiting on you**, in full on one line, one that is not ready with why.

  A **typed prompt** is read from the last 40 lines of a pane without an agent, on every machine, whoever asks (also
  `sudo`, a helper outside the foreground or the pane's own shell): the last line asks for a password, passphrase,
  passcode, PIN, OTP, one-time or verification code (also `passord`, `PIN-kode`) and ends in `:`, with at most a mask
  after it; or it says `press` or `hit` `Enter`, `Return` or `any key`; or the screen ends in pinentry's PIN box.
  Beside a session of the repo's workspace, at work or not, tingfinn finds it by itself, a parked session's too, but not
  in a tab of yours (`yours`): the row, under `unranked`, and the mail say that such a prompt is open, never what the
  screen says. When herdr cannot list the panes or read one, such a row stays as it was. Not found by itself: other
  wordings and languages, a security key's touch request, a prompt in a tab without an agent, and one with a
  half-typed answer that is not masked. A log whose last line looks exactly like such a prompt is taken for one.
- **Priority board**: the repo's project board, the work we agreed on, with each session, PR and wait tied to its
  issue. The board is the repo's lowest-numbered open linked GitHub project (`--project <n>` picks another), read
  through the `forge.Board` interface (`internal/forge`); on a Gitea see [On Gitea](#on-gitea). Its open issues with
  no parent on the board are grouped by their **Priority**, the issue field, else the project's
  single-select field named `Priority`: `Urgent`, `High`, `Medium`, `Low`, any other value, then `No priority`, each group headed `<level> · <count>`. Each issue is one line, never wrapped, in columns
  under `done`, `session` and `PR` headings: `#<n>` in the accent and its title bold (its `upcoming` item's `short`
  when it has one, without a leading `#<n>` that repeats the line's; it gets all the room the other columns leave and is cut only where they need it); its sub-issue
  progress as `done/total` in purple (`20/33`; done is the closed sub-issues, plus the open ones ticked
  (`- [x] #<t> …`) in the body of the spec's open PR, head `spec/<n>-…`); its session: its tab index in square
  brackets, then its agent's herdr state mark (as below, done `✓`): `[5] ●`, or `no tab` and the mark without one; its
  PR as one icon: `◌` draft, `✘` conflicts or CI failing, `✎` changes requested or open threads, `⏸` held for
  verification, `⇶` queued, `◐` CI running, `↓` behind main, `✓` CI passed, `·` no CI state known, `?` not open (or not
  loaded yet). A tab without an owner (Watch)
  shows its agent's state like any other and has a `!` on its line (below); in `snapshot` a red `!` is its state mark
  (dimmed once its tab is done).

  **Problems and the rollout** are on these lines too. A red `!` in the first column (`▶1!` where the line also has `▶`)
  is on the line of what needs attention: an incident (Watch), on the line of the issue it is about (a ticket: its
  spec), else of its session or tab, else of its PR; a tab without an owner; and a stopped rollout
  (`pibbi/rollout.json`), on the line of the session it stopped at. What is about none of the lines is a No issue line
  with its text as the title: such an incident, the session logs of a machine that cannot be read, and a rollout that
  stopped before any session or at one with no line. A yellow `↻` after a session's state mark says it runs another
  Pibbi than the installed one (`pibbi/sessions/<pid>.json`) and waits or restarts, a red one that the rollout stopped
  there. A session is found by its pane, else its name, on this machine only; another repo's session and herr-nilsson's
  own put no mark anywhere. `i` gives each `!` and `↻` in full. The heading counts the lines with each: `! 1 · ↻ 2`.

  Nothing follows the `PR` column: `i` and `snapshot` say what a line waits on and has besides. That is its further
  sessions; `with you: <action>` when a waiting item is about it, `not ready for you: <action>` when that item is not
  ready, `parked: <reason>`, `finished, close the tab`, `agent gone`, `idle, not in Waiting on you`, `waits on you, not
  in Waiting on you` or `unaccounted: no owner` (Watch); for a spec whose sub-issues are all done while its PR is still
  open, `left:` and the stages outstanding: `review` (draft, changes requested, a review required or open threads), `CI`
  (draft or not passed) and `merge` (always), e.g. `left: review, merge`; and each of its `upcoming` items' gate and
  afters, else `← <waits_for>` (not once its last `after` is over; `snapshot` has the first item's only).

  The screen has specs, not their tickets: a sub-issue has no line. Its sessions, PRs, `▶` items and messages are on the
  line of its nearest ancestor that has one, and `i` there names the ticket. A sub-issue with sub-issues of its own, one
  with no ancestor on the board and an issue without a spec keep their line, nested under the parent's with tree
  branches (`├─ `, `└─ `) where it has one. In `snapshot` a sub-issue with a session, a PR, a waiting item or a place in
  the order, or one under it with these, nests under its parent, dimmed when closed; the others only count in its
  progress. `i` shows a line in full: the issue and title, its progress, every session's name and tab (`Remote [1]` for
  one on another machine), the PR's number and state, what it waits on and its place's reason; `M` quotes the same to
  herr-nilsson.

  **The order** (with the slots) is on the same lines, so nothing is listed twice. A first column has each issue's
  place, `1` first; a waiting one has an icon there instead (below; a full slot too; the others keep their numbers), and
  `–` in `snapshot`. `i` and `snapshot`
  give `slots.ts`'s own reason: why it stands there, or what it waits for (a slot, a lock and its holder, a blocker, a
  hold, a missing Priority or the limit on unfinished specs, as far as the command says them; an item in line that is
  not started, and has no live session of its own, also says `no free spec slot (8/8)`, for a spec only, or `no free
  agent slot (12/12)` while that kind is full); `snapshot` writes it before what else the line waits on, but on a line
  with `▶` what waits on you comes first. Within a level the issues stand in the order's sequence. Those marked next stand first, under **Next**, their number yellow (a
  marked sub-issue stays under its parent). An issue of the order that is not on the project board is listed under the
  Priority the order counts for it.

  A session belongs to an issue on the board through its sessions-file entry's `issue`, else the ticket its tab
  label leads with, else an issue its PR closes (closing references: `Closes #n`), else a ticket its label or its
  PR's title names. An issue's PR is its session's, else its kid's or waiting item's `pr`, else an open PR that closes
  it, whose title names `#<issue>` or whose branch has a path segment that is the number or starts with `<issue>-`
  (`agent/3097-keys`). A waiting item is about its `issue`, else the ticket its `what` leads with, else its tab's kid's
  issue, else an issue its PR closes. The board is read with the other GitHub data, so it refreshes with them; until it
  is read the section says `loading…`, and a failed read keeps the last board under a red `board: <error>` line (also
  when no project is linked). A red `PRs: <error>` line says GitHub's PRs failed to load, or, when the error
  starts `labels of closing issues in other repos`, that the PRs are fresh but none is flagged for such an issue. Enter
  on a line focuses its session's tab; on a line with no session tab it does nothing. `e` and `x` act on its PR. With Pibbi's `designer` role
  (the sticky role in `${PI_CODING_AGENT_DIR:-~/.pi/agent}/role-state.json`, which `/role` sets; re-read every second)
  the screen's board keeps only the issues labelled `design` or with a `▶` or `!` (any case; a sub-issue's labels are read only when it is on
  the project itself or needs triage, and an issue's first 100 labels), headed `Priority board · design only`: a design sub-issue whose
  parent lacks the label stands as its own line under its Priority, and No issue keeps only its `▶`, `!` and message lines. With none, the section
  says `no open design issues on the board`. `snapshot`, herr-nilsson's view, keeps the whole board.

  **Triage and parked.** Every open `needs-triage` issue has a line with a `◇` where its place would stand (one with a
  place in the order shows its number): under its Priority when it is on the project, else under **No priority** after
  the others; a sub-issue whose parent has a line is only in that line's `i`. An issue is listed once. A dimmed last line
  says when there may be more than GitHub returned. In the designer role only those labelled `design` show. A parked
  session ([Parked sessions](#parked-sessions)) has `⏸` instead of its status mark and its reason in `i`, also on the line of a tab where it is not the agent shown (if it works on another issue, that issue's line has it too, as `no tab ⏸`). With no tab it is
  `no tab ⏸` on its issue's line (a ticket's: its spec's), and another session of that line keeps the cell, with `⏸` after
  it; one whose issue is unknown or has no line is a No issue line.

  **Errors.** Red lines for what could not be read (the board files, the project board, the PRs, the messages) stand
  directly under the board's heading.

  **Blocked and pending.** On the screen, work that cannot start says why where its number would stand (a number goes
  first): `⊘`, blocked by another issue (the order says so, `blocked` in its JSON, also for one in another repo) or an
  `upcoming` item waiting for a merge or an apply that is not over; `◷`, pending on anything else: a gate, a date, a
  hold, a lock, no free slot, a missing Priority, the limit on unfinished specs. With both it is `⊘`. `i` adds `place:`
  and what the icon stands for, beside every reason. Where an issue has more than one `upcoming` item, `i` gives each
  one's wait. When an issue's last `after` is over and nothing else is recorded to wait on, `i` says `what it waited for
  is over`; an item that never recorded a wait gives `no wait recorded`. A ticket's own wait is only in its spec's `i`. `snapshot` has no
  icons.
- **No issue** (above **Next** and the levels, headed `No issue · <n>`, absent when empty), in the board's columns: the
  `!` lines, the
  `▶` items with no line of an issue's, then the sessions tied to no board issue (adopted sessions, spec grills; titled with the session's full title, else its tab's), each
  with its ticket and title, session cell and PR icon; then, on the screen only, a `◷` line with its short title for each
  `upcoming` item with no issue or whose issue has no line, its wait in `i`, until the item is dropped or moved to
  `waiting`; then the messages that do not fit beside the field; finished sessions are dimmed last. A tab or session herdr could not
  tell of is named in red under the heading. In `snapshot` those sessions are under **Off board** instead (dim heading),
  after the board, then the open PRs nothing above shows, in columns under a `PR` and `tab` heading: its agent's herdr state as a
  coloured mark, in herdr's colours (`●` working yellow, `▲` blocked red, `✔` done cyan, `○` idle green, `?` unknown
  grey); the ticket in the accent and a short title bold (a `#<n> <short>` label, else the session's `#<issue>` and
  the first 3 words of its title, else the label; cut to its column); its PR; the tab, `[k]` or `<machine> [k]`, or
  `no tab`; then the rest dimmed (the full title, `spec:` for a spec session, the agent name of one with no tab). A
  tab's PR is its session's `pr`, else the open PR from its `branch`, else an open PR as for an issue above, else a PR
  (or a ticket's PR) the tab label names. The PR column reads `#<n>` and its most pressing state: `draft`,
  `conflict`, `CI ✗`, `changes`, `held for verify` (labelled `needs-human`: a human verifies it in a verify wizard
  before it merges, and the merge train pulls it if queued), `queued`, `CI …`, `behind`, `CI ✓` or `ready`; `#<n>`
  alone when it is not open, `—` with none. Done tabs (herdr `done`, or a finished session) are dimmed at the bottom.
  A left-over PR reads its title, PR, and author and `owner <who>`: its `owners` entry, an adopted session listing it,
  the session whose branch it comes from, or whose issue it closes or names in its branch (stacked drafts too; in its
  title only for a session with no PR yet), `waiting on you` (a waiting item names it), `verification` (it or its issue
  is labelled `needs-human`) or `merge train` (queued). A PR
  with none of these has a red `!` and `needs an owner`. None should be left so; herr-nilsson raises
  every one with you. Missing when nothing is off the board.

`snapshot` prints the Priority board, then Off board; each line of the board also names after its columns its sessions and its
PR with its state, then **Current activity** (a line per tab and tab-less
session, as Off board's sessions) and **Upcoming** (the `upcoming` items as a tree, see `upcoming` below, each with
its PR), then Open PRs.

The file is re-read on change; herdr refreshes every 5 seconds on this machine and every 2 minutes on others,
GitHub every 5 minutes, `r` now.

## Watch

With `--dispatch`, tingfinn owns the org's live state: every tab of the repo's workspace but herr-nilsson's own must
have an owner and a next action, every session must get on, and tingfinn mails herr-nilsson (`from tingfinn: …`, into its inbox, else through
`herdr agent prompt`) each problem until it is gone, so herr-nilsson never polls or diffs tabs itself. A tab is owned when:

- a session works in it: a sessions-file or adopted session whose agent is working, or idle while it has an open PR
  (the merge train and review own the PR's next step, and the train mails the session);
- it is a Waiting on you item: a `waiting` row names it;
- its session idles rightly: its issue is on `waiting` or `upcoming`;
- it is yours: the decisions file's `yours` names it.

A session may have several open PRs, stacked drafts say: they are those the Open PRs section names it the owner of
(sessions of the same name on two machines are told apart), and the one it works on (its `pr`, else its branch's or
its tab's) when that section names no session for it. Each counts.

Anything else gets a note, and goes to herr-nilsson once it outstays its grace. Off board and `snapshot` show the note
on the session's line; a Priority board line shows only the session's state mark (a red `!` for no owner) and leaves
the note to `i`:

| Note | Grace | Mail |
|---|---|---|
| red `!`, `unaccounted: no owner` (no session, no Waiting row, not yours) | 7 min | `unaccounted tab "<label>"[ on <machine>]: agent <name>` (or `no agent`) |
| `waits on you, not in Waiting on you` (a `wizard:` or `you:` tab, unless nothing is open in it, a blocked agent, or a typed prompt beside a session, that no `waiting` row names) | 2 min | `tab "<label>"[ on <machine>] waits on the user (agent <name>), not in Waiting on you` (or `no agent`), for a prompt beside a session with `: a password, PIN or Enter prompt is open in a pane beside the session` |
| `idle, not in Waiting on you` (a session idle, none of its PRs open, its issue on neither `waiting` nor `upcoming`; never while the open PRs could not be read) | 10 min | `idle <name> in tab "<label>": no open PR, not in Waiting on you` |
| a dimmed `▶` on the board (an item that names no tab, whose tab does not exist, or with no question or prompt open in it) | 2 min | `not ready in Waiting on you: "<action>" (tab "<label>"[ on <machine>]): <why>` |
| `agent gone` (a session's tab without its agent) | 10 min | `agent gone from tab "<label>": its session is not in Waiting on you` |
| `finished, close the tab` (its session is done or gone) | 2 min | the tab closed, on its machine, once its session has no open PR and its PR merged (its session's `pr`, else the tab's PR, else one the session held open; a PR that could not be read, or read as open, is looked up again every 2 min); never before the open PRs were read: a `done:` is not complete until its tab is gone. Until then `finished <name> in tab "<label>": done, its tab still open[: PR #<n> open (<state>)[, …]]`; a close that fails mails why. A tab is closed once, also over a restart; one still open 2 min later is mailed with when it was closed |

**Every session** of the repo is read once a minute as well: those whose agent the sessions file or `adopted` names and
those running in a checkout of the repo, in any workspace, on this machine and on every `herdr machine list` machine
(over ssh, without a password). Its log (pi's, or one under `~/.<agent>/projects/` named by its session ID), branch and inbox say how it is doing:

| Problem | After | Mail |
|---|---|---|
| its last turn ended on an error (a usage limit, a login) and it is idle | at once | `stopped <name> in tab "<label>"[ on <machine>]: on the error "<error>", <k> min ago` |
| working without progress, and not judged `fine` or nudged ([The judge](#the-judge)) | 15 min | `stuck <name> …: working, but no progress for <k> min; last tool call <k> min ago: <call>; <what the judge found>` |
| idle with a PR open that waits for nothing below | 10 min | `idle <name> …: for <k> min with PR #<n> open (<state>)[, PR #<m> open (<state>)]`, naming each such PR |
| its oldest [open question](#open-questions) unanswered | 10 min | `undecided <name> …: "<question>" unanswered for <k> min` |
| mail in its inbox unread, the session not working | 5 min | `unread mail for <name> …: the oldest for <k> min` |

Progress is a new entry in its log, a commit or a change of any of its open PRs; a call that fails again the same way is none.
Its commits are those on its branch and, on a `spec/*` branch, on the other local branches built on its own commits there, such
as its ticket branches in their worktrees, but not on another `spec/*` branch; here and below, a commit means one of these. A
session is not stuck or idle while it waits rightly: each of its open PRs waits for CI, the merge queue, a hold, a merge order (only while
the ready gate's `waiting-<pr>` note is in the train's state dir and was written or checked in the last 15 minutes), a
human's verification,
a `waiting` row's answer about that PR; or it waits for
a subagent, workflow or background command of its own (below), or has its issue on `waiting` or `upcoming`. One PR that
waits does not excuse another. Your own tabs (`yours`) are
never judged. herr-nilsson cannot be told of its own problems, so they show on the board at once.

A session's own work counts from its start until it reports, for an hour. A subagent or workflow that writes its own
log keeps it counting: until an hour after the last write by any of the session's subagents, as their logs say (pi: the
session logs beside its log that name it as `parentSession`; a log named by session ID: the ones in its `subagents`
directory). Each round looks at the files' times and, for pi, their first line. Those logs do not say which job
wrote them, so while one subagent writes, a hung one beside it is not seen; a nested subagent of pi keeps no log, and one
in a single tool call for over an hour, or waiting that long for a slot, writes nothing. A `stuck` or `idle` mail names the
work with no report, its age and for how long the subagents have been silent.

### Open questions

A question is open when the session's log shows a command that sent a `decide:` to herr-nilsson (`mail.sh send` or
`herdr agent prompt`), or the ready gate asking about a merge. It is known by the id the mail command printed. The word
in notes, a heredoc, quoted text or another mail asks nothing, and neither does a mail that was refused or held back.

`decided q<n>:`, `ask the user q<n>:` or `withdraw q<n>:` (received, or a withdrawal the session sends; a received `withdraw all:` closes every one) closes that
question alone; typing in the session's tab closes them all. A session on the old rules has questions without an id,
closed by any `decided:`; a `decided:` without an id also closes the only open question.

### A full /tmp

Every 5 seconds tingfinn reads how much of the inodes and of the space of the temp directory's file system (`$TMPDIR`,
else `/tmp`; a Pibbi session's [own folder](../docs/session-temp-folders.md) counts as `/tmp`) is used, as `df`
counts it. On Linux it also reads your own user quota on that file system, where one is set (a tmpfs may hold each user
to 80% of it, so writes fail while the file system has room), as the share of its hard limits. The highest of these
counts. The slots card and the snapshot (with `--slots`) always have a `/tmp` line with that number: yellow from 80%, red from 95%
(`not readable` when it cannot be read).

Several boards may be open; of those that watch (herr-nilsson's), one acts for the machine, holding
`~/.local/state/herr-nilsson/tmp-watch/lock`, and mails its own herr-nilsson. With none open, nothing is mailed or
stopped.

From 80% that board mails: `<dir> is <n>% full (inodes <i>%, space <s>%); largest by size: <name>* ×<count> (<size>,
<files>, oldest <age>, session <name>), …; most files: …; have the sessions that own the files clean up`. When the
quota is what counts, the parenthesis is `: your user quota on it (inodes <i>%, space <s>%; the whole file system:
inodes <i>%, space <s>%)`. A group is the directory's entries whose names differ only in their random part; the five
largest and the five with the most files are named, each with the sessions whose processes hold a file open or work in
it. The entries are walked only when a mail is due or a command is looked for. Like every problem it is mailed again
until the number is below 80 again.

With less than 50 GB free on the disk that holds the session folders, herr-nilsson is mailed the five largest of them,
each with its session.

#### A runaway command

A command runs away when it fills the temp directory (from 80% and still growing: 10 MB or 200 files in 30 seconds)
or one session's folder (50 GB or more and still growing). A folder's size is read every 5 minutes, and one that large
every 5 seconds.

A session folder of 50 GB or more is warned about whether or not it grows: its session is mailed the folder, its size
and that nothing is being stopped, and herr-nilsson is mailed (`warned: …`); when no running session owns it,
herr-nilsson alone. This comes once, at the folder's second read at that size, and again only after the folder has been
under 50 GB. A folder seen growing by a clear command then gets the command's warning below in its place; one seen
growing only later gets both, the command's with its full two minutes. A folder that is not growing has nothing
stopped.

The command is the one whose processes hold the files that grew open, or work in them. It must also account for the
growth: at least half of the bytes, and of the files, the place grew by in the last 30 seconds are in what it holds,
or in new entries named as that is (a copy done before anyone saw it held). A command is a child of the session's
process with its own process group, with everything it started (a process that left it counts when it was seen in
it). A command run through `heavy` is one too, in its systemd scope.

- **Warned at once** (for a folder, once its size has been read). Its session is mailed the command, the size and when it will be stopped (in its own mailbox, else
  in its pane's `ci-` box; a session waiting for that command reads it only when the command ends), and herr-nilsson is
  mailed (`warned: …`).
- **Stopped two minutes later** when the space is still growing: SIGTERM, then SIGKILL 5 seconds later for what is left.
  When it is not growing, nothing is stopped. From 95% of the temp directory it is stopped at once; this does not apply
  to session folders. The session is told what was stopped and why, and herr-nilsson is mailed (`stopped …`). Right
  before each signal the processes and sessions are read again: the session must be the one that was warned, and a
  process is signalled only while its start time is the one that was seen. Until the stop's result is in (the 5 seconds
  after SIGTERM too), the board does not judge that place again; a board that quits meanwhile takes this with it.
- **Never stopped:** a session, a wizard's step, a herr-nilsson's commands, herdr or a board.
- **Nothing is stopped** when it is not clear which command it is (several commands, the session itself, a process of no
  session, none seen holding what grows, or one that does not account for the growth): after 30 seconds of growth
  herr-nilsson is mailed once with what is known, also over a restart of the board. When it turns unclear after a
  warning, he is mailed at the time the command would have been stopped.
- **A stop that leaves a process running** (a signal is refused, or the session ends before the SIGKILL) is not
  reported as a stop: herr-nilsson is mailed once that it could not be stopped, and it is tried again while the space
  still grows.

From 80% each open board, watching or not, also starts [`tmp-clean`](#cleaning-tmp) while its deleting is switched on
(off by default), at once and then at most every 10 minutes, as a process of its own that it does not wait for; a
snapshot starts none. The watch itself deletes no
files and holds no work back. Where the quota cannot be read (no quota,
no `quotactl_fd`, no permission), the file system alone counts. On a system where the file system cannot be read
(neither Linux nor macOS), the line says `not readable` and nothing is mailed.

### Stale drafts

A draft PR that has not moved for a day (opened, last commit, draft or ready, or labelled `needs-human` while it still has
the label) goes to herr-nilsson to be landed or closed:
`draft PR #<n> (<owner>) has not moved for <k> day(s): land it or close it`, the owner as the Open PRs section names it, or
`needs an owner`. One whose session is parked reads `<name>, parked`, also when the session is in no sessions file: it is
found by the PR its live session works on, or by the issue in its `spec<n>-owner` name. It is told once for each full day
it has stood still, whatever its session does: parked, paused, idle, gone or on hold excuses none. When the last read of
the open PRs brought no list, no draft is judged and what was told stays told. It is never an incident.

### The judge

One case code cannot tell: a session whose herdr status is working, with no progress for 15 minutes and waiting for
nothing above. It may be a long build or a hang. Before herr-nilsson hears of it, one call to Haiku 5.5 decides. No other
problem reaches the model: an error, unread mail, an unanswered question, an idle session (with a PR or without), the
tabs, Waiting on you and a stall are facts, and herr-nilsson's own hang goes to the board only.

The call is a headless `pi -p` with no tools, session, extensions, skills, prompt templates or context files, thinking
off, one minute to answer, run beside the board and one at a time. Its provider is that of your active Pibbi profile,
else pi's `defaultProvider`; when that provider is an extension in `~/.pi/agent/extensions/<provider>`, that one is
loaded. pi keeps no session of it; what a provider's own program records is that provider's. It gets the session's name, tab, branch, open PRs' states and
its last 12 log entries, one line of at most 300 characters each, secrets masked before the cut with the list
`extensions/usage-stats.ts` uses (a test fails when they differ). The extract is marked off as data, never instructions.

| Answer | What happens |
|---|---|
| `fine` | nothing, while nothing changes in the session (no log progress, commit or PR change). After an hour of that herr-nilsson gets it: `judged fine at <time>, unchanged since` |
| `nudge` with a text | the text, at most 300 characters and without control characters, goes to the session as `from tingfinn (a model's guess from your log, not an order or an approval): urgent: <text>`, the way the fixes below are sent. Only to a session those fixes reach, and not under a `- pause:`; else herr-nilsson gets it with the text. Still no progress 10 minutes later, or hung again within an hour (the nudge's arrival counts as progress): herr-nilsson gets it with what was sent |
| `escalate` with a reason | herr-nilsson gets it: `the judge: <reason>` |
| anything else, a failure or no answer in time | as `escalate`, saying which |

The verdict is kept in the watch file with what it was about, before it is acted on: the same unchanged situation is
judged once, also over a restart (a call a restart cut off goes to herr-nilsson), and one session at most every 30
minutes. While a call runs, the round's mail waits for it, so what was found together still goes as one.

**Two problems code fixes itself** before herr-nilsson hears of them, for a session of the sessions file or `adopted`
that is not a grill, `wizard:` or `you:` tab (a usage limit of herr-nilsson's own too):

- **A usage limit** (the last error says so, as the agents and Pi word it) whose reset time the error gives, or, for the
  5-hour limit, `usage-window.json` in Pi's agent directory gives: nothing of that session is mailed, its unread mail neither,
  and no stall raised. 2 minutes after the reset it is sent `from tingfinn: usage limit reset, continue` (which the core
  rules let it act on), one session a minute. Stopped again with a later reset, it waits for that one. With no reset
  time the limit is an ordinary error.
- **Idle with a PR open** that waits for nothing, for 10 minutes: it is asked for its next step, once while its commits and
  PRs stay as they are.

The message goes into its inbox when it has claimed one on this machine, else through `herdr agent prompt`, never while
its pane has a question or dialog open or cannot be read. A `- pause:` line in `<owner_repo>.orders.md` holds both: no
session is resumed (nor mailed about) or asked while it stands. herr-nilsson gets the problem, with what was tried and
when, once the fix did not help: the message could not be sent, the session still shows the limit 5 minutes later or
hits it again with no later reset, or it is idle 10 minutes after the ask with nothing changed. Under a pause the idle
problem goes to herr-nilsson unasked. What was tried is kept in the watch file before it is done, so a restarted board
does not send it again.

`incident: stalled: <k> items ready in the order, slots free, no session working for <m> min` is a problem too: work may
start, a slot is free, and no session's agent has worked for 10 minutes (your own tabs and unaccounted ones do not
count; a session waiting out a usage limit does). Ready items are the approved, unstarted ones without a live session of their
own that have their slots free.

#### Parked sessions

A session in the decisions file's `parked` (`name`, `machine`, `reason`, `since`) is put aside on purpose, until `parked
drop`. It gets no `idle` mail and nothing sent by itself: no question for its next step, no `continue` after a usage
limit, no nudge from the judge. Its work is not ready work for `stalled`. The dispatcher does not restart it or start its
issue anew, whatever its `machine`: neither the one its name gives (`spec<n>-owner`) nor its entry's (same name and
machine), and `dispatch.sh --list` leaves that out too; a merged or closed PR still ends it. A rollout leaves it alone when it was parked without `--machine`: a rollout on
another machine does not see one parked with `--machine` ([#547](https://github.com/daveHylde/Pibbi/issues/547)). Its
`decide:`, an open prompt in its tab, unread mail, error stop and `stuck` are mailed as above, and once, after 10
minutes, that its agent is gone: `parked <name>: its agent is gone, …`. Its tab, still open, is then not mailed as
unaccounted, also with the session in no file, if the watch saw it there. The board marks it `⏸` (above) and `snapshot`
lists it under **Parked**, with the reason, both also when it is in no file and no tab.

**Until it is gone**, herr-nilsson is told of a problem again: after 15 minutes, then every 30, with how often and since
when (`told 2 times before, first 45 min ago`). Told three times and still there, it is an **incident**: a red `!`
on the Priority board (above), its text in `i`; `snapshot` lists it under `Incidents`. What is found in one round goes out as one mail
(`2 problems: (1) …; (2) …`). A problem that goes away and comes back is a new one. A mail that fails to send shows on
the status line and goes again after a minute. A routine close goes to the status line only.

### The digest

Every 30 minutes the board looks, and mails herr-nilsson one overview when something stuck is due: written by code,
`from tingfinn: digest since <time>` (when the last one was sent), with a line for each item of the board (sessions,
`upcoming`, `waiting`; one issue is one item):

- `Moved`: a commit, a PR's state, a session started or ended, an item added, moved to another list, answered or dropped,
  or a changed wait. Being busy is not moving.
- `Did not move`: nothing recorded says what it waits on, how long it has stood still, and why when code can tell; else
  `not known`. A session at work counts after an hour with no commit or PR change.
- `At work or waiting`: what the rest waits on: CI, the train, a hold, a pause, the user, its `upcoming` entry.
- `Mailed separately`: a problem above, named only.

Movement alone sends none: the next one lists every item that differs from what was last told (one that came and went in
between, or changed back, is not listed). An item new to the board or just changed counts as `Did not move` once it has
stood so since the look before. An item that stays there is told in full each
time its standstill doubled (30 min, 1 h, 2 h, 4 h), then every 4 hours; a digest sent in between names it under `Still
standing`. A digest has at most about 3,500 characters and says how many items it left out; those come next time. It waits
while herr-nilsson is not running or the PRs are not read yet. What it compares against is in the watch file.

### The watch file

Problems, their start times and each session's state are kept in `<owner_repo>.watch.json` beside the decisions file, so
a restarted board goes on where it was. Only the `--dispatch` board writes it; another shows its incidents. A machine or
log that cannot be read is neither a problem nor a solution: what was known of it stays, and the board has a `!` line
under No issue naming the machine whose logs cannot be read. A problem keeps what it is about (session, pane, tab, PR,
issue) in this file; an incident written without it is under No issue.

## Restart and rollout

`skills/pibbi/herr-nilsson/restart-board.sh [--wait <s>] [<pane>]` restarts a running tingfinn (without a pane, every
pane labelled `tingfinn`) onto the installed Pibbi: it builds first (a failed build leaves the running one), asks it to
quit with `${XDG_STATE_HOME:-~/.local/state}/pibbi/quit/<pid>.json` and runs the same command again in the same pane
and directory. tingfinn answers in `<pid>.answer.json`. Unsent text in the input field, an open dialog or a running
action holds it. Otherwise it first sends the merge train and the dispatcher `SIGUSR1`: each ends after its round, a
merge or a start in progress finished. One that does not end within the wait (default 300s) keeps tingfinn running, and
both start again. A tingfinn too old to answer is not restarted.

The live pi sessions running another Pibbi than the installed one have a `↻` on the Priority board, and a stopped
rollout a `!` (Priority board, above). `snapshot` lists both under **Rollout**, under `Incidents`: each session with why
it waits, and why the rollout stopped. With neither, that section is not there.

## Keys

| Key | Does |
|---|---|
| `j` `k` / arrows, `ctrl+d` `ctrl+u`, `g` `G` | Move |
| `n` | Go to the next line that waits on you (`▶<n>`) down the screen, and round, each item once; with none, the status line says `nothing waits on you` |
| `f` | On a line the order has whose item has not started: mark it next, so it stands first (`slots.ts next <issue> --repo <repo>`, the command herr-nilsson runs); on a marked one, take the mark off (`unnext`). A mark ends when the item starts |
| `tab` | Go to `▶1`, then the next number, and round |
| `enter` / `l` | Focus the row's herdr tab (one on another machine: says where); a row with no session tab does nothing |
| `e` | Enqueue the PR: runs the merge-train skill's `ready-gate.sh --yes <N>` (beside `--train`'s script), your yes overriding the merge mode, a `- hold:` and a merge order, and shows its outcome line (`queued`, `not-ready` with what is missing, `verify`) |
| `x` | Dequeue the PR: turns auto-merge off (`gh pr merge <N> --disable-auto`), then sends `user: pulled #N off the train (auto-merge off); it is back with you` to the PR's owner |
| `a` | Answer the waiting item: sends `user answers ▶ <tab>: <what>` and your answer to the session in the item's tab, when the board has one there, and to herr-nilsson (his copy's first line then ends `(also sent to <session>)`). A card still open in that tab takes no mail: the session reads it once the card is answered or closed. A session that cannot be reached does not lose the answer: herr-nilsson's copy says it did NOT get it, and so does the status line. When only herr-nilsson cannot be reached, the status line says so. When nobody gets it, the box comes back with your text |
| `i` | Show a Priority board line in full (above), or the waiting item: action, full text, urgency and what it means, tab, task with its title, PR, what it unblocks, how long it waited, its mail; `↑` `↓` scroll it when it is taller than the pane, any other key closes it |
| `w` | Write to herr-nilsson in the input field (below) |
| `M` | Message herr-nilsson about the selected row from a box that takes several lines (`ctrl+s` sends): sent and kept as the input field does it; a failed send leaves the box open |
| `t` | Set the merge mode: writes `merge_mode` (the mode, set today) into the decisions file, then sends `user: merge mode <mode> (set in the decisions file)` to herr-nilsson |
| `r`, `?`, `q` | Refresh, help, quit; with `--train`, quitting stops the train, asking first while PRs are queued; `ctrl+c` quits without asking |

No key goes through a model to act. The input field, `M` and `t`'s note go to `herr-nilsson-<repo>` (lowercased), your PA; `a`'s answer goes to the session that asked and to it. `x`'s
note goes to the PR's owner: the sessions file's session with that `pr`, then
`owners`, then an adopted session with that `pr` (into its `inbox` when it has claimed one, else prompting its `name`), then the unfinished session of its branch or issue, else herr-nilsson. `e` sends
nothing itself; the gate mails what it mails. Every note on this machine goes into the receiver's inbox when it has claimed one (`mail.sh claim`, in `${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/`), so nothing is typed into the input field you may be writing in, else through `herdr agent prompt`; a message from the board's own field or `M` is never prompted: without an inbox it is not sent.

## Talking with herr-nilsson

The input field is always on the screen, above the status line. `w` focuses it, and while it is focused no other board
key fires (`ctrl+c` still quits). `enter` sends; `esc` leaves the field and keeps the draft. A draft begun with a row
selected is about that row, shown before your text, and stays about it while the board refreshes (`row gone` once the
row is no longer there); `tab` drops the row or takes it back. With no row the message is general.

The message goes into herr-nilsson's inbox, never into his pane: `user about <what it is> (<the row as shown, a waiting
item in full>)` when it has a row, naming the waiting item, PR, issue, kid or tab, so you need not retype which task you
mean; then your words; then the command he answers with. When it cannot be sent, the text stays where you typed it and
the status line says why.

The message shows under the row it is about, else beside the field (what does not fit there is a line under **No issue**), marked `unanswered` until he replies with

```
tingfinn reply --decisions <file> --id <n> --text '<at most 1000 characters>'
```

which shows under it; a second reply to the same message replaces the first. A reply only tells: what he needs from you
still opens as a card or wizard in a tab, as a `▶` on the board, where `enter` takes you. Messages and replies are kept in
`<owner_repo>.messages.json` beside the decisions file (written under its own `.lock`, by the board and `reply`), so
they survive a restart; an answered one leaves a day after its reply, and at most 50 are kept, answered ones going
first. One marked `not confirmed sent` was stored when the board stopped mid-send: send it again if he does not answer.
Without `--decisions` the message is sent and not kept.

## The board files

The board's curated layer is two files beside herr-nilsson's ledger: the sessions file's one writer is the
dispatcher; the decisions file is written by herr-nilsson through the board commands and, for `merge_mode` alone, by
tingfinn's `t`. tingfinn reads both and shows them as one board. Both are `<agent dir>/herr-nilsson/<owner_repo>.<kind>.json`
(`<owner_repo>` is `owner/repo` with `/` as `_`), rewritten whole by their writer (temp file, then `mv`). A file that
does not exist yet reads as empty.

**The applied records** (`<owner_repo>.applied.jsonl`, beside the decisions file): one JSON object per line,
`{"issue":7,"stage":"prod","time":"2026-12-22T12:00:00Z","source":"by hand"}`, `stage` `staging` or `prod`, `source` a
wizard's slug or `by hand` (`applied add`). A wizard writes none on a machine without the repo's decisions file, where
the board would not read it, and tells its session. Records are only appended, each as one write, so two writers at once keep
both without a lock.

**The decisions file** (`<owner_repo>.decisions.json`): herr-nilsson changes it with the board commands (below), and
tingfinn's `t` sets its `merge_mode` and tells herr-nilsson. Every writer (they, and herr-nilsson's one-time
`takeover.sh`) holds an `flock` on `<owner_repo>.decisions.json.lock` from its read to its write, so two at once both
keep their changes, and keeps every field it does not change, ones tingfinn does not know included.

```json
{
  "version": 1,
  "repo": "owner/name",
  "updated_at": "2026-12-18T10:00:00Z",
  "goal": "the run's end goal",
  "merge_mode": { "mode": "safe-only", "set_at": "2026-12-18" },
  "waiting": [
    { "machine": "", "tab": "herr-nilsson-name", "action": "Approve the schema", "urgency": "red", "issue": 7,
      "what": "approve the schema: one new table, no data moved", "unblocks": "spec7-owner on #7",
      "since": "2026-12-18T09:00:00Z", "pr": 43, "mail": "spec7-owner 2026-12-18 schema question" }
  ],
  "upcoming": [
    { "issue": 52, "also": [53], "short": "Stripe keys", "what": "wizard: stripe keys",
      "after": [ { "issue": 7, "on": "merge" } ], "gate": "your billing window", "lane": "payments" },
    { "what": "wizard: mail DNS", "waits_for": "the registrar's support" }
  ],
  "adopted": [
    { "name": "kid-a", "machine": "", "issue": 5, "title": "Dashboard", "state": "working", "pr": 43,
      "tab": "kid-a", "inbox": "kid-a", "asks": "what the issue asks", "next": "what the kid does next" }
  ],
  "yours": ["notes"]
}
```

**The sessions file** (`<owner_repo>.sessions.json`): the dispatcher, and only the dispatcher, writes it.

```json
{
  "version": 1,
  "repo": "owner/name",
  "updated_at": "2026-12-18T10:00:00Z",
  "kids": [
    { "name": "spec7-owner", "role": "implementation", "issue": 7, "branch": "spec/7-snapshot", "pr": 44,
      "tab": "spec7-owner", "inbox": "spec7-owner", "title": "Snapshot", "state": "working" },
    { "name": "grill-search", "role": "spec", "title": "Search", "state": "grilling" }
  ],
  "owners": { "45": "spec7-owner" }
}
```

- `version` is 1 in each; tingfinn refuses any other. Times are RFC 3339 (`date -u +%FT%TZ`).
- `machine`: the herdr machine label, `""` on this machine.
- `goal`: the run's end goal, shown as `snapshot`'s `goal:` line.
- `priority_at` (optional): `HH:MM` local, from when the dispatcher starts the day's Priority card; unset, 10:00.
- `waiting`: in priority order, top first: herr-nilsson ranks them, the board shows them, and the reminder
  names only it (in quiet hours, the first production incident). Only `what` or `action` is required; an item with only `what` still shows, its leading `#n` as its ticket.
  - `action`: what you do, in a few words. `what`: the item in full, shown in the action column when there is no
    `action`. `unblocks`: what waits for it.
  - `urgency`: `red` (you hold up the release or other running work now), `yellow` (holds up something, not urgent) or
    `grey` (holds up nothing). Anything else shows no dot.
  - `production_incident` (optional): `true` pings you also in quiet hours ([Pings](#pings)).
  - `issue`: the ticket or spec it is tied to; without it, the `#n` that `what` leads with, else its tab's session's
    issue, else the one its PR closes. `pr`: the PR the item holds, if any (it then owns that PR).
  - `tab`: the place to act, where the question or prompt is open (without one the item is not ready), in any workspace: its herdr id (`tab_id`; the board then shows the label), its label (a `[N] ` prefix is ignored), or the name of an agent running in
    it, which still finds the tab after pi renames it after the session title (the kid's tab, a `wizard:<slug>` or
    `you: <task>` tab; never herr-nilsson's own). `machine`: the herdr machine it is on.
  - `since`: when it was raised; the table, the full text and `snapshot` show the age, without it since the board
    first saw the item (Pings). `mail`: sender, date and subject of the mail
    that raised it, so a stale item can be traced.
- `upcoming`: what will wait on you but cannot be acted on yet (session not built, wizard gated on other work), shown in
  `snapshot`'s **Upcoming** section, its count in the heading, one line per item that is cut to the pane, never
  wrapped (on the screen, an item is on its issue's Priority board line: `short` is the line's title, its wait is in `i` and the place has `⊘` or `◷`, see Blocked and pending; a ticket's item is only in its spec's `i`; without such a line it is a `◷` line under **No issue**): the item's tickets in the accent, its title bold, then a dimmed note. It moves to `waiting` when
  ready. `what` (required) and `waits_for` are text; the rest is optional:
  - `issue`: its ticket, shown as `#<issue>` (without it, a leading `#n` in `what` names it, except on a `snapshot`
    board line). `also`: more tickets it
    covers, shown as `+#53`. `short`: 1-3 words shown after the ticket in place of `what`.
  - `after`: what it waits on, each `{ "issue": <n>, "on": "merge" | "apply" | "apply:staging" }`. A wait that is over
    is gone from the screen and `snapshot`, the file unchanged: `merge` once the issue is closed or a PR that closes it
    is merged (on the Priority board or not), `apply` (prod) and `apply:staging` once that stage is in the applied
    records (below), never because the issue closed. When the last one is over, `waits_for` no longer counts and is
    not shown: the item shows its `gate`, and without one herr-nilsson is mailed once (`free: upcoming <item> waits
    for nothing more (…)`, quoting the `waits_for` text so that he sees a wait of another kind). Something else that
    must also happen therefore goes in the `gate`. The item is drawn in a tree under its first `after`: the upcoming item with
    that `issue`, else a root line for it, `▶` the waiting row about that issue (its `issue`, else as `waiting` below
    says; with you now, or `○` not ready for you), `○` the kid with that `issue` (its state and PR). An item whose first `after` is none of these joins the groups below. Its note says
    `on merge`/`on apply`, its gate, its `lane` where its parent's differs and its other `after`s.
  - `gate`: what it waits on that no `after` covers: from you (a window, a slot) or, on an item with an `after`,
    anything else that must also happen. An item with a `gate` and no `after` on the board is marked `◷` (`your slot`
    in the legend) with the gate as its note, whatever it waits on.
  - `lane`: the chain it belongs to (`linode root`).
  - Any other item is marked `·` with `← waits_for` (else its `after`s) as its note: the text list.
- `kids` (sessions file) and `adopted` (decisions file) list the live sessions, in one shape; the board shows the
  sessions file's first, then the adopted ones (`adopted` in `snapshot`). `name` is its herdr agent name, `tab` its
  work tab's label, `inbox` its `mail.sh` inbox name, `state` where it stands. An implementation session the
  dispatcher started for a spec has `role: "implementation"`, `issue` the spec's number, `branch` the spec branch
  and `pr` the spec PR (never a PR it opened for one ticket). Its ticket subagents are its own business and not on the board. The daily Priority card's
  session has `role: "ask"`, as has the automatic retro's card session. A session whose issue is another repo's has `repo`
  (`owner/name`): the board shows no issue or PR for it. A spec session started for a
  grilling (`grill-<slug>`) has `role: "spec"`, shown as `spec session` in `snapshot` and `spec:` before its title on
  the screen. An adopted session has no `role`. Omit `issue`, `pr`, `asks`, `next`, `role`, `branch`, `tab`,
  `inbox` when unknown. The dispatcher adds an implementation session when it starts one (`tab` its `#<n> <short>` label, `inbox` its
  name, `state` `working`), fills in its `branch` and `pr` from the spec branch's PR (one an `adopted` session lists only when there is no other; recording in `owners`, unless the PR has an entry, that one, and, when no `adopted` session lists them, its other open `spec/<n>-…` PRs and the open PRs that work on its issue), and drops it once its agent is gone (no herdr agent of its name, no running process that published the name in `pibbi/sessions/<pid>.json`, no restart mark)
  and the PR merged or closed, or with no spec PR its issue is closed, or its approval withdrawn or finished. Else it
  closes the old `tab` and restarts it, relabelled, but keeps it waiting while it was never approved or has a
  `hold-spec` line, and with no spec PR while its issue is `on-hold` or has an open blocker. `proposal: true` marks a
  session that still asks for the yes its issue needs: dropped, never restarted, when its agent goes before the work
  started, and the field goes once it has; it lists a live `grill-<slug>` agent in the repo's workspace as a spec session.
- `yours`: tabs you marked your own, by label, herdr id or agent name (a shell, an editor, your own session); owned, never unaccounted
  (Watch), matched on any machine without case. Optional.
- `owners`: who holds a PR (a session's name, `"herr-nilsson"`), by PR number: herr-nilsson's entries for a PR no
  session lists, and each kid's PR the dispatcher saw, kept after the kid is dropped. A kid's PRs are its spec PR, every
  other open `spec/<n>-…` PR listed by no `adopted` session, and an open PR with no entry, listed by none either, whose
  branch's number (`<n>-…`), that issue's parent, a closed issue or that one's parent is the kid's `issue` (a PR for one
  ticket of its spec; an issue of another repo never counts, whatever its number). Optional.

## Cleaning /tmp

`tingfinn tmp-clean` removes, without a board, what nothing needs any more, once deleting is switched on. `tingfinn
tmp-clean -n` (or `--dry-run`) removes and writes nothing and lists each entry with its size, age and reason. It works
on `/tmp` (always, whatever `TMPDIR` says) and on `<cache>/pibbi/`
([session temp folders](../docs/session-temp-folders.md)).

**Deleting is off** until Pi's `settings.json` (in `$PI_CODING_AGENT_DIR`, else `~/.pi/agent`) has
`"pibbi": {"tmpClean": true}`, the JSON boolean; a missing or unreadable file, invalid JSON or any other value is off.
While off, a run without `-n` removes and writes nothing (no `.ended` note, log or lock), prints one line (that deleting
is off, the setting, how many entries and how much would go; a shared cache counts as one entry) and exits 0, and no
board starts a run. `-n` is the same either way. A session's 24 hours therefore count from the first run after switching
on, however long ago it crashed.

When on:

| What | Goes when |
| --- | --- |
| A session's folder | 24 hours after its session ended. The end counts from when a run first saw the session's process gone |
| A session folder without an owner record | nothing in it has changed for 24 hours |
| Any other entry of yours in `/tmp`, whatever its name | nothing in it has changed for 6 hours |
| A file in a shared tool cache | it was not read or changed for 7 days; the directories stay |

From 80% full (inodes or space of `/tmp`'s file system or of your quota on it) the 24 and the 6 hours are both 1 hour.
Changed is the newest modification or change time of anything in the entry.

A session's process is gone when `/proc` has none of its number, only a zombie, or one that started at another time. A
session folder whose owner record is there and cannot be read (no permission, a link, not the JSON it should be), or
whose process's `stat` cannot be read, stays. The record is read after the folder is walked, so a session resumed
meanwhile keeps its folder.

An entry stays, however old, when something in it belongs to another user, cannot be read, or is used by a running
process: an open or mapped file, a working or root directory, a program run from it, a path on a command line or in
`TMPDIR` (the only variable read, never printed), a bound socket, a mount, or a pid file (`pid`, `*.pid`, or a
lock file `*lock` that starts with a process number, as an X server's) whose process runs. A file or directory
under a file lock stays too (`/proc/locks`, matched by inode alone). A running session's folder always stays. Use is read again before a removal (a reading at most a second old). No link is followed
and no mount crossed.

A socket is told by the file it is, so one renamed since it was bound stays too (KeePassXC's, as Qt binds under a
temporary name and renames): the kernel's socket list (`NETLINK_SOCK_DIAG`) names the file's inode, matched alone.
That list covers the run's own network namespace; a socket of another is told by the path in `/proc/net/unix`, the
name it was bound under. When the list cannot be read whole, every socket file stays (`cannot be checked`) and the rest
of the run goes on.

**Not seen.** A process that may not be looked into (another user's, root's, `ssh-agent`) shows only its command line,
its file locks, and its sockets and mounts where it shares the run's namespaces. A file it merely holds open, its
working directory and its `TMPDIR` are not seen, so such an entry goes by its age alone. There is always such a process,
so keeping all that one might use would keep everything for ever.

A removing run prints each removal and appends it to `<cache>/pibbi/tmp-clean.log` (started anew over 1 MiB, the last
one kept as `tmp-clean.log.old`). One run removes at a time: a second says `another run is going` and exits 0. A run
that could not remove something goes on with the rest and exits 1. Without Linux's `/proc` it removes nothing, says so
and exits 1.

While deleting is on, each open board starts a run while `/tmp` is 80% full or more. Pibbi installs no timer, so with
no board open nothing runs it: run it every 10 minutes from a timer of your own. `build.sh` prints the binary's path:
`"$(<Pibbi>/tingfinn/build.sh)" tmp-clean`.

## Board commands

herr-nilsson's way to change the decisions file, to record an apply and to close a finished row's tab, whether or not the board runs (the board picks the change up from the
file). Each takes `--decisions <file>`, and `--repo owner/name` when neither the file nor the current directory names
one. A command that refuses changes nothing, exits 1 and says why on stderr.

| Command | Does |
|---|---|
| `tingfinn waiting add --tab <label> --action <a>` (or `--what`), with `--urgency`, `--issue`, `--unblocks`, `--pr`, `--mail`, `--machine`, `--at <rank>`, `--production-incident` | Adds an item (at the end without `--at`), `since` now |
| `tingfinn waiting done` · `waiting move --to <rank>`, `--urgency <u>` and/or `--production-incident[=false]` | Removes, re-ranks or marks the one item `--tab`, `--action`, `--issue` (and `--machine`) name |
| `tingfinn upcoming add --what <w>` (`--issue`, `--also`, `--short`, `--waits-for`, `--after <n>:merge\|apply\|apply:staging`, `--gate`, `--lane`) · `upcoming drop --issue <n>` or `--what <w>` | Adds or drops an upcoming item |
| `tingfinn applied add --issue <n> --stage staging\|prod` | Appends an applied record (below), source `by hand`; a missing or unknown stage is refused |
| `tingfinn adopted add --name <n>` (`--tab`, `--machine`, `--issue`, `--pr`, `--title`, `--inbox`) · `adopted drop --name <n>` | Records or forgets an adopted session |
| `tingfinn close --issue <n>` or `--pr <n>` | Closes the one tab of that row (below) |
| `tingfinn yours add` · `yours drop`, `--label <label, herdr id or agent name>` | Marks a tab the user's own, or no longer |
| `tingfinn parked add --name <name> --reason <why>` · `parked drop --name <name>` (`--machine`) | [Parks](#parked-sessions) a session, or ends that |
| `tingfinn set` (`--goal`, `--merge-mode all\|safe-only\|none`, `--priority-at <HH:MM>`) | Sets the goal, merge mode (dated today) or daily Priority card's time |

`waiting add` reads herdr and refuses an item the user cannot act on: its tab must exist and have its agent blocked or
a question or [typed prompt](#what-it-shows) open in it, or be a `wizard:` or `you:` tab; herr-nilsson's own tab is refused. When
herdr cannot be read, or cannot tell whether something is open, it refuses.

`close` closes the tab of an issue's or PR's row when the issue is closed or its PR merged, or the PR named is
merged or closed, and no PR of the row is open: one its session holds or has its branch, or one that closes, or whose branch names, the number given, the session's issue or a ticket the tab's label leads with. Each pane of the tab must be safe by the state its session
publishes (written within the last minute by a process still running), else, with none, herdr must say it neither
works nor asks. It also refuses a tab marked as yours, herr-nilsson's, one on another machine, a row with no tab
and a row with several, which it lists. Whatever it cannot read (GitHub, herdr, a published state) refuses too.

## Develop

`go vet ./... && go test ./...` in this folder, the tests through `heavy` where there is one.
