# shippediduda: cleanup mode (step 11)

The PR is the one named, else the current branch's (`forge pr view <n> --json number,state,headRefName,headRefOid`). Not `MERGED`: end the run with a note.

1. **Dev servers.** Stop the ones this session started from the worktree, by PID.
2. **Worktree.** Uncommitted changes, or commits missing from the merged head (`git log --oneline <headRefOid>..HEAD`): keep it, say why. Else remove it from the main checkout with the repo's worktree tool (or `git worktree remove` where there is none), force-deleting the branch: git doesn't see a squash merge as merged.
3. **Main checkout.** Pull it as in step 10.3 if the merge hasn't reached it.
