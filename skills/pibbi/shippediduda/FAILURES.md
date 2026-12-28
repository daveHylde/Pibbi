# shippediduda: failure branches

CI and merge-gate retries are rounds under **Bound the loop**; resolving a conflict is not.

## Conflicts

Keep both sides' intent. No refactors, formatting sweeps or renames. Regenerate lockfiles and generated files, never hand-merge them. Finish the merge; don't abort it.

## CI

- **Network error** (`TLS handshake timeout`, `connection reset`, `could not resolve host`), from the watch or any later `forge pr checks <n>`: it is no CI result. Rerun the reachability loop, then the same command.
- **"no checks reported"** after the watch's minute of retries: `forge run list --commit <head>` shows a run → rerun the watch once; none → blocker.
- **Any other failed call** (`unknown (exit 75)`, such as a rate limit): no CI result. Clear or wait out what the error names, then start the watch again; a third failed call in a row is a blocker.
- **Timeout** (`unknown (exit 124)`): check the run before waiting again.
- **Failure** (`red`): `forge pr checks <n>` names the run; read `forge run view <run> --log-failed`, fix locally, commit, pass step 4's gate, push, wait again.

## Merge gate

| Gate state                                           | Action                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| CI pending                                           | one bounded wait (8.1)                                                                     |
| CI failing, or `UNSTABLE`                            | 8.1                                                                                        |
| New comments, unresolved threads                     | 8.2–8.5                                                                                    |
| The review bot (8.1) is not done                     | 8.1; it skips drafts → its wait comes after step 9 marks the PR ready                      |
| `BEHIND` or `DIRTY` (direct path)                    | step 7's merge, step 4's gate if it touched PR files, gated push, one CI wait               |
| `UNKNOWN` (the forge still computing)                | re-query after a minute; still unknown after 5 is a blocker                                |
| `BLOCKED` (required approval or rule you can't meet) | blocker                                                                                    |
| `on-hold` or `merge-later`                           | blocker naming the label; no merge until it is removed                                     |
| `needs-human`                                        | the verify round (the ready gate) or a hold for it (the merge check); no merge until approval removes the label |
| A decision only the user can make                    | blocker: leave the thread unresolved                                                       |
