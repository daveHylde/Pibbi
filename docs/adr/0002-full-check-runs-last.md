# The full check runs last

In a repo that names a targeted check, the verify gate runs that and the reviewers first, and the full check once, when no finding is open. Before, the full check ran in every round, so a one-line fix to a finding repeated it, and parallel sessions slowed each other down (spec #614).

In the seven days to 23 December 2026, 387 gate runs were on a branch whose check had already passed. 35 failed, none on how a product behaves, apart from one merge that left conflict marks. A targeted check alone would have missed 16 of them: 10 lines no test ran, 3 repo-wide tests and 3 merge faults. So the full check is not dropped but moved to where it decides something: right before the push that opens a PR, on exactly the state pushed.

## Considered options

- **Full check first, in every round.** It spends most of the time on repeats that find little.
- **Targeted check only, and CI as the full check.** Those 16 would have been red PRs.

## Consequences

- A fault only the full check finds shows after the review. Its fix needs a targeted check and a review of the fix before the full check runs again.
- A targeted pass is no permission to push, except on a branch with a recorded full pass and an open PR that is not a draft, or in a repo that sets `fullCheckInCi` (below): CI runs the full check there and nothing merges until it is green. The report names which check ran.
- A repo that names no targeted check keeps the full check in every round.
- So does a branch in the strict group (production, databases, login and access, secrets, deletion of data), where a late fault costs more than the repeats (#616).
- Where a repo names `ciChecks`, `verify_gate` does not repeat locally a full check CI passed on HEAD, on a draft PR or none too (#733): with nothing uncommitted and no workflow file changed on the branch, CI's green runs are the pass. In doubt it runs locally.
- There the targeted check is not run either (#766): it is part of what CI runs, so the round goes straight to the reviewers. That pass records no full pass; the full check still waits for a round with no open finding.
- A repo can choose the second option above with `fullCheckInCi`: CI runs the full check from the first push on. It suits a repo whose full check takes far longer than a red PR costs. Strict branches and branches that change a workflow file keep the local full check.
