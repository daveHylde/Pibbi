# shippediduda: cleanup mode (step 11)

The PR is the one named, else the current branch's (`gh pr view <n> --json number,state,headRefName,headRefOid`). It
must be `MERGED`; anything else ends the run with a note. Steps 1–10 do not run.

1. **Dev servers.** Stop the dev servers and watchers this session started from the worktree, by their PIDs.
2. **Worktree.** When the worktree has uncommitted changes, or commits missing from the merged head
   (`git log --oneline <headRefOid>..HEAD` is not empty), keep it and report why. Otherwise remove it from the main
   checkout with the repo's worktree tool (or `git worktree remove` where there is none), deleting the branch with
   force: git does not see a squash merge as merged.
3. **Main checkout.** Pull it as in [`SKILL.md`](SKILL.md) step 10.3 when the merge has not reached it yet.

Done when the worktree is removed or kept with a reason.
