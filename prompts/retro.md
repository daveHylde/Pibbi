---
description: "Conduct a retrospective on a coding session."
argument-hint: "[flush|all|note] [context]"
---

Arguments: $ARGUMENTS

First word `note` runs **Note**; `all` runs **Flush** for every repo; `flush` or anything else (bare `/retro` is `flush`) runs **Flush** for this `<repo>` only. The rest is context.

Use the `retro` skill: read its `SKILL.md` for its candidate categories and Reference; neither mode follows its Steps. Notes live in `<dir>/<repo>/`. `<dir>` is `pibbi.retroNotes.dir` from Pi's settings (project over global; `true` or no setting means the default `~/.local/share/retro-notes`):

```bash
dir=$(cat "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" .pi/settings.json 2>/dev/null | jq -rs '[.[] | .pibbi.retroNotes? | select(. != null)] | last | objects | .dir? // empty'); dir=${dir:-$HOME/.local/share/retro-notes}; dir=${dir/#\~/$HOME}
```

**Sync.** When `<dir>` is the top of a git repo (`git -C "$dir" rev-parse --show-prefix` prints nothing), each mode starts with `git -C "$dir" pull --rebase --autostash` and ends with `git -C "$dir" add <files it wrote, merged or deleted> && git -C "$dir" commit -m "<mode>: <repo>: <summary>" && git -C "$dir" push origin HEAD:main` (`all` commits as `flush: all: <summary>`), never `add -A`: it sweeps in another session's half-written note. A rejected push pulls with rebase again and retries. A rebase that conflicts is aborted (`git rebase --abort`), then `git -C "$dir" reset --keep origin/main` and the write redone on top; a lost append is fine. Not a git repo: notes stay local.

**`<repo>`** is the verify gate's key for the repo: the origin remote's repo name without `.git` (`basename "$(git remote get-url origin)" .git`), else the main checkout's folder name (`basename "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`); outside a repo, `global`. Pi and Claude Code share the directory and format.

## Note

First print this session's friction summary: `node --experimental-strip-types <retro skill dir>/../../../scripts/friction-summary.ts`. It lists gate verdicts (two or more mean extra review rounds), reviewer findings, tool errors with commands failing 3+ times, compactions and handoffs. Never copy raw command detail into a note beyond what the summary shows.

Then check failure memory. Hermes saves lessons as `failure` entries in `<agent dir>/pi-hermes-memory/failures.md` (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`). Entries are split by `§`, and each ends `<!-- created=<date>, last=<date>, project64=<base64 of the repo folder name> -->`; an entry without `project64` is global. Read this repo's and the global entries whose `created` or `last` is today, and run `memory_search` (target `failure`) for each snag the summary shows. A lesson this session learned or hit again is a retro-worthy item, its entry text cited as evidence.

Write one retro note per retro-worthy item from that summary and what this session already knows: a mistake a check would catch, a missing or wrong rule or doc, a wasteful tool. Do not reread the transcript, show no card, write no code, open no PR or issue, use no subagent. Nothing worth noting: say so in one line.

Pull first when `<dir>` is a git repo. Then list the repo's open note titles: `grep -L '^status:' "$dir"/<repo>/*.md 2>/dev/null | xargs -r grep -H '^title:'`. Read nothing else but a note you merge into.

- **A title already covers the snag:** merge into that note. Append a `## <YYYY-MM-DD> <session>` block with this session's evidence and bump its `seen` by one.
- **Otherwise** write `<dir>/<repo>/<YYYY-MM-DD>-<session>-<slug>.md`: local date, the first 8 characters of `$PI_SESSION_ID`, at most six kebab-case words; `-2`, `-3` on a clash. Keys in this order:

```markdown
---
title: <one line naming the snag>
kind: check            # check | rule | doc | tool
big: false             # true when it needs its own spec, not one PR item
seen: 1
session: <full $PI_SESSION_ID>
evidence:
  - <file:line, log path, PR or issue URL, transcript path ($PI_SESSION_FILE)>
---
What went wrong or cost time, and the change that would prevent it, with evidence: log lines, diff hunks, file:line.
```

Only flush adds `status` and `pr`.
Last, commit and push when `<dir>` is a git repo.

## Flush

The real retro. Run it only when the user invokes `/retro`, `/retro flush` or `/retro all`; nothing runs it on its own. Pull first when `<dir>` is a git repo. The scope is this `<repo>`'s open notes in `<dir>/<repo>/`, or every repo directory under `<dir>` for `all`; every step stays inside it. Each repo's cutoff is the later `pi <ISO-8601 UTC>` line of `<dir>/<repo>/.last-flush` and `<dir>/.last-flush` (global entries: `<dir>/.last-flush` alone); no line anywhere means all. The `claude` line is Claude Code's.

1. In-scope `status: in-pr` notes whose `pr` merged (`gh pr view <url> --json state`) → `status: built`.
2. Delete in-scope `built` and `dropped` notes.
3. **Repeated reviewer findings.** From this harness's stats only: `pibbi-stats.jsonl` in the agent dir (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`), lines whose `ts` is after their repo's cutoff. `"kind": "findings"` lines are gate rounds with problems: `name` the repo (only in-scope repos count), `findings` the `{reviewer, text}` list. Group findings describing the same mistake (same kind of problem, not the same wording or line) across two or more gate runs; a repeat within one run doesn't count. Each group becomes a `kind: check` note, written or merged as in **Note**: one deterministic check (lint rule, test, or script in the repo's check command or CI) that would catch every finding in it, citing repo, reviewer, count, two or three texts, first and last date. No check possible → a coding-standards line. A repeated reviewer timeout or rate limit is no code mistake: propose a bigger reviewer budget or smaller diffs.
4. **Failure memory.** Hermes' `failure` entries, read as in **Note**, of the in-scope repos (global entries only for `all`) whose `last` is after their repo's cutoff. Each entry a check, rule, doc or tool change would have prevented becomes a note in its repo's directory (global entries: `global`), written or merged as in **Note**, citing the entry text and its dates. Entries for the same lesson merge into one note, `seen` counting them.
5. Take the in-scope status-less notes, highest `seen` first: drop what main already has, merge duplicates, open a cited transcript only when a note needs it. For a `kind: tool` note on context cost, measure: `node --experimental-strip-types <retro skill dir>/../../../scripts/context-report.ts <session.jsonl>` (or `--cwd <repo> --last 3`). Context and jump totals are tokens; tool-result sizes are characters.
6. Grill the user in rounds, in `seen` order: one card per note or group, options build / reword / drop / mark big, recommended first. A note depending on another waits for a later round.
7. Build every confirmed note, following the skill's Reference for where each change goes (the `writing-for-agents` skill before editing steering files):
   - a code repo: one worktree and one PR per repo, shipped via `/shippediduda`;
   - `dotfiles`: one commit on `main`.

   Then set `status: in-pr` and `pr: <url>` (a dotfiles commit: `status: built`), `status: dropped` on dropped ones; `big` notes keep no status. Rewrite only the `pi` line to `pi <now, ISO-8601 UTC>` in each in-scope repo's `<dir>/<repo>/.last-flush`, and for `all` in `<dir>/.last-flush` too. Last, commit and push every status change, deletion and `.last-flush` when `<dir>` is a git repo.
