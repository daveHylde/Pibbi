# shippediduda: failure branches

Reached from [`SKILL.md`](SKILL.md) when a step does not end the happy way. In the CI and merge-gate sections (steps
8–9), every retry and fix is a round under its **Bound the loop**; resolving a step 7 conflict is not.

## Conflicts

Step 7's merge of `<default>` conflicted. Resolve conflicts keeping both sides' intent — no refactors, formatting
sweeps or renames; regenerate lockfiles and generated files rather than hand-merging them — and finish the merge
rather than aborting it.

## CI

The step 8.1 watch ended other than green.

- **Network error** (`TLS handshake timeout`, `connection reset`, `could not resolve host`) from the watch or from any
  later `gh pr checks <n>`: it is no CI result. Rerun the reachability loop, then the same command.
- **"no checks reported"**: the watch already retried it for a minute, so no check registered on the head. Look
  for a run with `gh run list --commit <head>`: a run there means rerun the watch once; none is a blocker.
- **Timeout**: check the run before waiting again.
- **Failure**: `gh pr checks <n>` names the failed run; read its log (`gh run view <run> --log-failed`), fix the cause
  locally, commit, push, and wait again.

## Merge gate

A step 9 gate line fails:

| Gate state                                           | Action                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| CI pending                                           | one bounded wait (8.1)                                                                     |
| CI failing, or `UNSTABLE`                            | 8.1                                                                                        |
| New comments, unresolved threads                     | 8.2–8.5                                                                                    |
| The review bot (8.1) is not done                     | 8.1                                                                                        |
| `BEHIND` or `DIRTY`                                  | step 7's merge of `<default>`, check rerun if it touched PR files, gated push, one CI wait |
| `UNKNOWN` (GitHub still computing)                   | re-query after a minute; still unknown after 5 is a blocker                                |
| `BLOCKED` (required approval or rule you can't meet) | blocker                                                                                    |
| A decision only the user can make                    | blocker: leave the thread unresolved                                                       |
