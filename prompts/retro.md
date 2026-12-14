---
description: "Conduct a retrospective on a coding session."
argument-hint: "[note|flush] [context]"
---

Arguments: $ARGUMENTS

The first word picks the mode: `flush` runs **Flush**; `note`, any other word or nothing runs **Note** (bare `/retro` is `note`), with the rest as context.

Use the `retro` skill: read its `SKILL.md` for its candidate categories and its Reference, in both modes; neither mode follows its Steps. Notes live in `<dir>/<repo>/`. `<dir>` is `pibbi.retroNotes.dir` from Pi's settings (project over global; `true` or no setting means the default `~/.local/share/retro-notes`), with `~` expanded:

```bash
dir=$(cat "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" .pi/settings.json 2>/dev/null | jq -rs '[.[] | .pibbi.retroNotes? | select(. != null)] | last | objects | .dir? // empty'); dir=${dir:-$HOME/.local/share/retro-notes}; dir=${dir/#\~/$HOME}
```

When `<dir>` is the top of a git repo (`git -C "$dir" rev-parse --show-prefix` succeeds and prints nothing), notes travel between machines through it: each mode below starts with `git -C "$dir" pull --rebase --autostash` and ends by committing its own changes and pushing to `main`: `git -C "$dir" add <the files it wrote, merged or deleted> && git -C "$dir" commit -m "<mode>: <repo>: <title or summary>" && git -C "$dir" push origin HEAD:main`, never `add -A`, which would sweep in another session's half-written note. A rejected push pulls with rebase again and retries. A rebase that conflicts (two machines merged into one note) is aborted (`git rebase --abort`), then `git -C "$dir" reset --keep origin/main` and the write or merge is redone on top; a lost append is acceptable. Not a git repo: notes stay local, with no pull or push. `<repo>` is the name the verify gate gives the repo's findings lines, so notes and findings share one key across worktrees: the origin remote's repo name without `.git` (`basename "$(git remote get-url origin)" .git`), else the main checkout's folder name (`basename "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`); outside a repo, `global`. Pi and Claude Code share this directory and the note format.

## Note

First print this session's friction summary from Pibbi's usage stats: `node --experimental-strip-types <retro skill dir>/../../../scripts/friction-summary.ts` (Pibbi's `scripts/` directory, three levels above the `retro` skill's directory). In about ten lines it gives the gate verdicts in order (two or more mean extra review rounds; `not verified` means a timeout or similar), the reviewer findings, tool errors per tool with the commands that failed 3+ times, compactions and handoffs. Never copy raw command detail into a note beyond what the summary shows.

Write one retro note per retro-worthy item from that summary and what this session already knows: a mistake a check would catch, a missing or wrong rule or doc, a slow or wasteful tool. Do not reread the transcript, show no card, write no code, open no PR or issue, use no subagent. Nothing worth noting: say so in one line.

Pull first when `<dir>` is a git repo. Then list the titles of the repo's open notes (no `status`), one line each: `grep -L '^status:' "$dir"/<repo>/*.md 2>/dev/null | xargs -r grep -H '^title:'`. That grep and the summary are all you read, apart from a note you merge into.

- **A title already covers the snag:** merge into that note. Append a `## <YYYY-MM-DD> <session>` block with this session's evidence to its body and bump its `seen` by one; leave its other frontmatter as it is. A rare lost append between concurrent writers is acceptable.
- **Otherwise** write a new file `<dir>/<repo>/<YYYY-MM-DD>-<session>-<slug>.md`: the local date, `<session>` the first 8 characters of `$PI_SESSION_ID`, and at most six kebab-case words; when that name exists, append `-2`, `-3`. Keys in this order:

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
What went wrong or cost time, and the change that would prevent it. As much evidence as useful: log lines, diff hunks, file:line.
```

A new note has no `status` and no `pr`; only the flush adds them, after `evidence`. Last, commit and push when `<dir>` is a git repo.

## Flush

The real retro. Run it only when the user invokes `/retro flush`; nothing runs it on its own (no rule, orchestrator or daddy session). Pull first when `<dir>` is a git repo. Work through every repo directory under `<dir>`.

1. For each note with `status: in-pr`, check its `pr` (`gh pr view <url> --json state`). Merged: set `status: built`.
2. Delete the notes whose `status` is `built` or `dropped`.
3. **Repeated reviewer findings.** From this harness's stats only: `pibbi-stats.jsonl` in the agent dir (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`), only lines whose `ts` is after the `pi <ISO-8601 UTC>` line of `<dir>/.last-flush` (all lines when the file or that line is missing; the `claude` line is Claude Code's and stays untouched). Each line is JSON; the `"kind": "findings"` lines are verify-gate rounds whose reviewers found problems: `name` is the repo, `findings` lists `{reviewer, text}`, `ts` dates it. Group findings that describe the same mistake across two or more gate runs (same kind of problem, not the same wording or line number). A group repeated within one run is not a repeat. Each group becomes a `kind: check` note, written or merged as **Note** says: one deterministic check that would have caught every finding in it (a lint rule, a test, or a script wired into the repo's check command, `pibbi.verifyGate.check` in `.pi/settings.json`, or CI), citing the repo, reviewer, count, two or three finding texts and first and last date. Only when no check could catch it, propose the coding-standards line instead. A finding whose text is the reviewer's own timeout or throttle report (`(<Reviewer> timed out after …)`, a rate or usage limit) is not a code mistake: when it repeats, propose raising the reviewer budget or splitting the diffs, never a check.
4. Take the notes with no `status`, highest `seen` first: drop what main already has, merge duplicates, and open a cited session transcript only when a note needs more detail. **Measured context load**, for a `kind: tool` note about context or tool cost: Pibbi's script lives in its `scripts/` directory, three levels above the `retro` skill's directory: run `node --experimental-strip-types <retro skill dir>/../../../scripts/context-report.ts <session.jsonl>` (or `--cwd <repo> --last 3`). It prints the start context, jumps of 5k+ tokens with their causes, the largest tool results and compactions. Context and jump totals are real tokens from request usage; tool-result and cause sizes are characters, since usage is recorded per request only.
5. Grill the user on the survivors in rounds of ask-user cards, in `seen` order: one card per note or merged group, options build / reword / drop / mark big, recommended answer first with the reason. A note that depends on another goes in a later round, after the one it depends on is settled.
6. After the user confirms, build every confirmed note, with no cap, following the skill's Reference for where each change goes (call the `writing-for-agents` skill before editing steering files):
   - a code repo (e.g. Jobbi, Pibbi): one worktree and one PR per repo for all its notes, shipped via `/shippediduda`;
   - `dotfiles`: one commit on `main`.

   Then set `status: in-pr` and `pr: <url>` on built notes (a dotfiles commit: `status: built`), `status: dropped` on dropped ones; `big` notes stay without a status. Rewrite only the `pi` line of `<dir>/.last-flush` to `pi <now, ISO-8601 UTC>`, keeping the `claude` line. Last, commit and push every status change, deletion and `.last-flush` when `<dir>` is a git repo.
