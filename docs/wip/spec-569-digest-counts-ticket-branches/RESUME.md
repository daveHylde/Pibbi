# Spec 569 (lone ticket): paused

Paused by herr-nilsson's instruction i731263 (fewer sessions at once). Start nothing until he mails.

- Issue: https://github.com/daveHylde/Pibbi/issues/569. Draft PR: #680. Session: `spec569-owner`, reports to herr-nilsson-pibbi.
- Worktrees: `/home/david/repos/Pibbi.spec-569-digest-counts-ticket-branches` (integration), `/home/david/repos/Pibbi.569-ticket-branch-commits` (ticket, no changes yet).
- Left to do per triage: commits on ticket branches count as the session's movement. The subagent half shipped in #528.

## State

- Not started: #569 (code read, nothing written; no test run)

## Design

In `collect` (`tingfinn/internal/sessions/read.go`), so the digest, stuck, fix and judge code all get it:

- `head` = the newest commit by committer date among the session's branch and the local branches containing its first own commit: last line of `git rev-list --first-parent refs/remotes/origin/HEAD..refs/heads/$branch`, then `git for-each-ref --contains <first> --sort=-committerdate --count=1 --format="%(objectname)" refs/heads`.
- No origin/HEAD, no own commit, the default branch or a git error: the branch's own tip, as today. A missing branch: "".
- Newest commit, not a hash of all tips: creating or deleting a merged ticket branch is not movement.
- No single quote or backslash in the script; still 7 output fields.
- Known limit, for a comment: a spec stacked on another's branch counts for the lower one too.

Tests in `read_test.go`, real git repos, explicit GIT_COMMITTER_DATE: a commit on a ticket branch in a second worktree changes Head; an unrelated newer branch does not; creating or deleting a merged ticket branch does not; the fallbacks.

Claims to fix: `read.go` 37 and 88-98, `ledger.go` 80, `digest.go` 26-27, `tingfinn/README.md` 276, 335, 393, 396; CHANGELOG entry under Fixed.

## Next

Reread the standing orders; fresh Implementer on the ticket branch (failing test committed first; merge this branch in); merge; verify_gate; PR ready; CI; ready gate. Delete this file in the finishing commit.
