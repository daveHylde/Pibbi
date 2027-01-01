# shippediduda: cleanup (steps 10 and 11)

The PR is the one named, else the current branch's (`forge pr view <n> --json number,state,headRefName,headRefOid,closingIssuesReferences,mergeCommit`). Not `MERGED`: end the run with a note.

1. **Dev servers.** Stop the ones this session started from the worktree, by PID.
2. **Issues and machine label.** Check every `closingIssuesReferences` issue and the session's linked issue is closed; close any the merge left open with `forge issue close <N> --comment "Fixed by <merge commit URL>"`. Other referenced issues close only if fully resolved, else get a progress comment. A post-deploy issue stays open, merge commit filled in. For the session's linked issue, find its local issue-mark records, `~/.local/state/pibbi/issue-mark/<pid>-<owner_repo>-<N>.json` (a set `XDG_STATE_HOME` replaces `~/.local/state`) ([`README.md`](../../../README.md#issue-mark)); this session's is the one whose `<pid>` is the bash tool's `PPID`. A `<pid>-unchecked-…-<N>.json` counts too when its `repo` is this one, or empty and its `cwd` a checkout of this one. Unless another record's process is alive (`kill -0 <pid>`), remove the record's `label` (`on:<machine>`) from the issue: `forge issue edit <N> --remove-label <label>`. Then delete this session's record. Status stays. The tab stays open.
3. **Worktree and branch.** Fetch first: a train may have updated the branch on the server, and `<headRefOid>` may not exist locally yet. From the worktree:

   ```bash
   if e=$(LC_ALL=C git fetch origin <headRefName> 2>&1); then echo present; else case $e in *"couldn't find remote ref"*) echo deleted;; *) echo "$e" >&2; false;; esac; fi
   ```

   A failed command: keep the worktree and branch and say why. Uncommitted changes (`git status --porcelain` prints any): keep them, say why.
   - `present`: commits missing from the merged head (`git log --oneline <headRefOid>..HEAD` prints any, or fails) → keep them, say why.
   - `deleted` (the forge removed the branch at the merge): nothing on the server holds the work, so `git rev-parse HEAD` must equal `<headRefOid>`, else keep them, say why.

   Else remove the worktree from the main checkout with the repo's worktree tool (or `git worktree remove` where there is none), force-deleting the local branch: git doesn't see a squash merge as merged. When `present`, delete the remote branch only if its tip is still `<headRefOid>` (`git rev-parse origin/<headRefName>` equals `<headRefOid>`): `git push origin --delete <headRefName>`. A push that landed after the merge keeps its branch; so does any error reading the remote tip, with the reason. Never use the merge command's `--delete-branch`: it checks out `<default>` in the main checkout.
4. **Main checkout.** If the merge hasn't reached it, pull the checkout first in `git worktree list` when clean and on `<default>`: `git -C <main checkout> pull --ff-only`; else leave it and say so.
5. **Report.** A few lines: PR and merge commit, issues closed or commented, machine label removed or kept for another session, worktree and local/remote branches removed, dev servers stopped, and anything kept with its reason. The tab stays open.
