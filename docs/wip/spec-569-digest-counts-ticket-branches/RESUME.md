# Spec 569 (lone ticket)

- Issue: https://github.com/daveHylde/Pibbi/issues/569. Draft PR: #680. Session: `spec569-owner`, reports to herr-nilsson-pibbi.
- Integration worktree: `/home/david/repos/Pibbi.spec-569-digest-counts-ticket-branches`. Ticket worktree `/home/david/repos/Pibbi.569-ticket-branch-commits` is merged; remove it at cleanup.

## State

- In progress: #569 (merged here; verify_gate round 1 gave findings, targeted check passed; no fix written yet)

## Next

One fresh `Implementer` in the integration worktree for the fixes below (its dispatch was refused only because Pibbi was about to restart this session). Then delete this file, push, `verify_gate` again, post its report on the PR, mark it ready, CI, reread the standing orders, ready gate.

## Decided fixes

1. `tingfinn/internal/sessions/read.go`, `collect`: a session on a ticket or stacked branch is credited with its parent's and siblings' commits, since `first` is then the parent's first commit. Git's shape cannot tell the two apart, so go by Pibbi's branch names:
   - look past the branch's own tip only when `$branch` is `spec/*`;
   - among the branches containing `first`, newest committer date first, skip every other `spec/*` branch and take the first left.
   - A loop with `case` over `for-each-ref` output; no single quote, no new backslash, no `--exclude` (too new), bash 3.2 safe.
   - Limit to state in the comment: a spec stacked on another still counts the lower one's ticket branches.
2. `tingfinn/internal/dash/fix.go` about line 125: "once while its branch and PR (mark) stay as they are" is stale.
3. `for-each-ref` failing or printing nothing must leave the branch's own tip; `${new:-$head}` is a dead default. Test it with only `for-each-ref` failing.

Tests first, in `read_test.go`: a session on a ticket branch is not moved by its spec branch or a sibling; a spec is not moved by another spec stacked on it; the fallback. Rename branches in the existing cases to `spec/…` where they stand for a spec. Then recheck the claims in `read.go`, `ledger.go`, `tingfinn/README.md` and `changelog.d/569-ticket-branch-commits.md`.

Dismissed (SpecReviewer): ticket branches cut before the spec branch has a commit of its own. `spec-branch` opens every spec branch with a commit, before any ticket is cut.
