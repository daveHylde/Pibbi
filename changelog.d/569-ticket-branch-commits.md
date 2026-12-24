### Fixed

- **A spec session's ticket-branch commits count as movement (#569).** Tingfinn looked only at the session's own branch, so
  a spec whose tickets were committed in other worktrees was told in the digest, and by the stuck check, as not moving. On a
  `spec/*` branch, a commit on another local branch built on its own commits, other specs' branches aside, now counts too.
  Verified by
  `tingfinn/internal/sessions/read_test.go`.
