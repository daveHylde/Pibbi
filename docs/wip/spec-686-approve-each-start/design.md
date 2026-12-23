# Design for #686

The issue holds the requirements and acceptance criteria. This says how. A better way found in the code: take it, say so in the report.

## Part 1: gate and restarts

### Store: `scripts/approvals.ts`

- File `${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/<owner_repo>.approvals.json`, `{version: 1, repo, entries: [{issue, approved, how, started?, ended?, end?}]}`, dates ISO. Written under `locked()` (`scripts/lock.ts`), replaced through a rename.
- An entry without `ended` is active: at most one per issue. Ended entries stay as history (measured runs). A finished or withdrawn issue needs a new entry.
- A malformed file (JSON, version, any entry's shape) is an error for every reader and writer: never repaired or overwritten. A missing one reads as "no record"; approving creates it.
- Exports for work-order.ts, a small CLI for the shell scripts. Repo: `--repo`, else the checkout's origin.

### Commands: `dispatch.sh`

- `--approve <n>… [--how <text>]`: refuses with nothing recorded when no number is given, the order cannot be read, or any number is not in `.order` or `.waiting` (closed, not ready-for-agent, a ticket: name its spec if known). Prints each item and what it waits for. Works under a pause line. Approving an active one changes nothing.
- `--withdraw <n>…`: ends the entry, `end: "withdrawn"`. `--finish <n>`: ends it, `end: "finished"`.
- `--list`: approved items in order, approved ones that wait and why, and those waiting for a yes.
- `.start-approved` is read nowhere any more.

### Order: `scripts/work-order.ts`

- Each printed `Item` gets `approved: boolean`, read fresh also with `--cached`; an unreadable record gives false for all and an `approvals` error text on the result, never a failed order. The text output shows who is approved. `orderWork` keeps its order. No change in `slots.ts` or `slot-line.ts` (#640 changes them).
- New `work-order.ts holds [--repo]`: the `- hold-spec:` lines as JSON, no GitHub read.

### Starts: `candidates()`

- Only approved items. A merged spec PR excludes an item only when it closed after the latest approval (add `closedAt` to the PR query).
- An approved item that counts as `started` (a branch is left) but has no session, live agent, adopted or parked entry starts too, or a re-approved item never would. Check that `slots.ts claim spec` accepts it.
- `started` is recorded when start.sh succeeds.
- `start.sh` refuses `spec<n>-owner` without an active approval in the repo of its directory. Check what other callers this meets (takeover.sh, restart.sh).

### Restarts: `round()`

A gone implementation session, `repo` ones by their own repo's record:

- **Finished** (spec PR merged or closed after the latest approval; issue closed; entry ended as finished) → entry ended, session dropped.
- **Withdrawn** → dropped.
- **Never approved, or the record cannot be read** → kept, not restarted. Approving it later restarts it.
- **Held** → kept: parked, a `- hold-spec:` line with or without a PR, holds that cannot be read; and with no spec PR, `on-hold` or an open blocker (`gh issue view --json blockedBy`, `{nodes, totalCount}`; an open one counts).
- Otherwise restarted, whatever slots and a `- pause:` line say, as today.

An active entry with no session also ends when its PR (after the approval) or its issue closed, so a reopened issue needs a new yes. A parked session is never dropped for being gone, as today, but its entry ends the same way.

### Record missing or bad

Nothing new starts, no restart, herr-nilsson told once; told again only after it was fine in between.

### Taking it into use, once

One marker file per dispatcher in the state folder. Without it: live implementation sessions (sessions file entries with a live agent, a restart mark counting as alive, and live `spec<n>-owner` agents of the repo's workspace) get an entry, `how: "was running"`, `started` set. Not those parked, held (`hold-spec`, `on-hold`), or finished. Entries first, then the marker, so a crash between repeats it safely. The record's file is then created even when empty, and herr-nilsson told once that nothing new starts without David's yes. A record lost later is "missing", never adopted again.

### Kickoff

Add: ending without a PR, run `dispatch.sh --finish <n>` (absolute path) before the `done:` mail.

### tingfinn

`incident: stalled` counts only items with `approved`. Its test: unapproved only → silent; approved → alarms.

### Docs in part 1

Every place in the issue's list, except what describes the proposal. The yes is David's own: herr-nilsson never records one David did not give.

## Part 2: the proposal

- `propose` step in dispatch.sh after the round, modelled on `priority_card` and `retro_step`. Agent `ask-start-<repo>`, tab `ask start`, part file `proposal-card.md`, listed with `list_ask`.
- **When:** `may_start`; a free spec slot; the order holds an unapproved candidate; no approved candidate is ready to start or was started this round; the card's agent does not live; no block.
- **Block:** `<owner_repo>.proposal.json` beside the decisions file, `{opened}`, written before the start and restored when it fails. It holds until an entry with `started` ends as finished after `opened`. A pick (`--approve <n>… --proposal`) and `dispatch.sh --propose` (David asks) remove it. Unreadable → blocked, logged. So none, a closed card and a dead card session all stay quiet.
- **The card** (`proposal-card.md`): requirements 10 to 13. The session reads the order (approved false), the footprints of started specs (**Comparing footprints** in `prompts/to-spec.md`), measured times (history in the record: `started` to `ended`; else first commit on the spec branch to the merge of its PR, waiting included, said on the card; fewer than three similar specs → "no basis"). Start from the calculated order, say why when it proposes another. One question, multiSelect off cannot take several: let David type several numbers, and say so in the question. Options: proposal, two alternatives, "None now"; a third alternative in the text. Mails `waiting:` first; on an answer runs `--approve … --proposal --how "<his words>"`, only for numbers David named. Silence or a closed card records nothing. Then reports and closes its tab.
- **Added 23 December** (requirements 10 and 12 as now in the issue):
  - The question itself explains the proposed spec: what it does, its goal, what it fixes, time and resources as estimates, the check result, what it needs from David. Nothing David needs stands only in prose outside the card.
  - Right before the card opens, read the running work again (sessions, started specs, their footprints, locks). An item that would block it or race with it is no proposal, and as an alternative it carries that warning. None left → open no card, mail herr-nilsson why.
  - The ping is herdr's own, from the session waiting on `ask_user_question`. No `herdr notification`, no sound, no focus change.
  - The card session only asks. On a yes the dispatcher starts the approved spec in a session and tab of its own, since David may pick another item or several.
- Docs: the proposal in every place of the issue's list, `CHANGELOG.md` included.
