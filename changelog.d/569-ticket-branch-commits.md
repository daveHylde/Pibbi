### Fixed

- **A spec session's ticket-branch commits count as movement (#569).** Tingfinn looked only at the session's own branch, so
  a spec whose tickets were committed in other worktrees was told in the digest, and by the stuck check, as not moving. A
  commit on a local branch built on the session's own commits now counts too. Verified by
  `tingfinn/internal/sessions/read_test.go`.
