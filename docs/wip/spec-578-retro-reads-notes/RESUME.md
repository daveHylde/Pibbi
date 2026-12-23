# Spec 578: the automatic retro also reads the open retro notes

Lone ticket: https://github.com/daveHylde/Pibbi/issues/578 (it is the spec and its only ticket).
Integration worktree: `~/repos/Pibbi.spec-578-retro-reads-notes`; ticket worktree: `~/repos/Pibbi.578-retro-notes-source`.

## State

- In progress: #578 (being built)

Next: merge the ticket branch here, `verify_gate`, ready gate.

## Design (`scripts/retro-check.ts`)

- **Reading.** One `gh search issues --label needs-triage --state open --owner <each owner of ownRepos> --json repository,number,title,body,labels` call. Keep those in an `ownRepos` repo, body starting `**Kind:**`, not labelled `ready-for-agent`, not in `state.notes`. A failed call means no notes: said on stderr, exit code unchanged, the friction path goes on. Never one call per repo: `check` runs in the dispatcher's round, and a hanging GitHub must cost one timeout (give this call a short one).
- **`check`** takes `--checkout <dir>` (`dispatch.sh` passes it, as it does for `run`). It looks for notes only when a run is allowed (`ran` a day ago, nothing running, no suggestion), friction found nothing and the hourly look is due, so GitHub is asked at most about once an hour. No model.
- **`run`** reads the notes itself and goes on with friction, notes or both. With no friction, the history title comes from the first note.
- **Prompts.** Notes go in their own `<notes>` block, each with `owner/name#n`, title and body, through `clean`, highest `**Seen:**` first, at most 20, each body at most 4000 characters (the prompt is one argv string, 128 KB at most). A closing tag inside a note must not end the block. `RULES` covers both blocks as data. The proposer may answer `"note": "owner/name#n"`; the challenger gets that note's text too, is told the suggestion comes from it, and the note is left out of its list of open issues.
- **A suggestion from a note stays in the note's repo**: a proposal naming another repo is an error, as is a note that was not offered. This keeps a private repo's note out of a public one.
- **Suggestion.** `note?: number`. `problems` is what the proposer picked, possibly none (the fall back to all problems is only for a suggestion without a note). `Seen` adds the note's. The body names `#n` near the top and ends with the note's own text, so nothing is lost when it replaces the note's body.
- **Suggested once.** `state.notes["owner/name#n"] = now` when the suggestion is made; never pruned, unlike `handled`. A note the models dropped was not suggested, so it may come back another day.
- **Yes.** The note becomes the work issue: read it first; closed, or no longer `needs-triage` → file nothing, record it as dropped with the reason, print that. Else title, body and `ready-for-agent` first, `needs-triage` removed last, so a failure in between can be retried by the same command. Then Priority as today. No second issue.
- **Measuring.** Only a suggestion with `problems` enters `changes`: without measured friction there is nothing to compare.
- Two dispatchers on one machine keep separate state until #607 shares it.
