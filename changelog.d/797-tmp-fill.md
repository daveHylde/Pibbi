### Added

- **A command that fills `/tmp` is stopped (#797).** While a bash command, gate check or wizard step runs, Pi watches
  how full a tmpfs `/tmp` is, in space and in files. At 90%, the command that is clearly filling it is stopped and told
  why; its files stay for you to delete. With no clear one, nothing is stopped and the sessions running a command are
  warned once. Nothing to do. Verified by `test/command-cap.test.ts`.
