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

What `land.sh` says, and what to do before running it again:

| It says                                              | Action                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `CI is red`                                          | **Failure** under [CI](#ci)                                                                |
| unresolved threads, `a review requests changes`      | 8.2–8.4                                                                                    |
| no review by the bot                                 | the bot did not run: blocker                                                               |
| `<default>` changed files of this PR                 | step 7's merge, step 4's gate, gated push                                                  |
| it conflicts                                         | step 7's merge and [Conflicts](#conflicts), step 4's gate, gated push                      |
| `<default>` moved during CI 3 times                  | blocker: ask the user to pause other merges                                                |
| someone pushed                                       | read the new commits; not this task's → blocker, else pull them                            |
| a branch rule blocks it                              | blocker                                                                                    |
| `on-hold` or `merge-later`                           | blocker naming the label; no merge until it is removed                                     |
| `needs-human`                                        | the verify round; no merge until approval removes the label                                |
| the forge does not let it merge: `UNKNOWN`           | it waited 5 minutes for the forge: blocker. Another state: 8.1                             |
| exit 2, a forge or network error                     | **Network error** or **Any other failed call** under [CI](#ci), then run it again          |
| exit 2, the forge refused the merge                  | squash disallowed (`forge repo view --json squashMergeAllowed`) → the allowed method with `--match-head-commit <head>`; else blocker |
| A decision only the user can make                    | blocker: leave the thread unresolved                                                       |
