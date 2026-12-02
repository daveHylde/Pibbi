# 2-package-skeleton

- Issue: https://github.com/daveHylde/Pibbi/issues/2 (ticket of spec #1)
- Worktree: /home/david/repos/Pibbi.2-package-skeleton; work only there.
- State: implemented on branch `2-package-skeleton` (commit 79850dd + skeleton commit); smoke green with system pi and npm `@earendil-works/pi-coding-agent@1.7.0` (= latest). Not pushed/merged.
- Verified: `npm run smoke` (PATH pi + `PI_BIN=./node_modules/.bin/pi`), `npm run typecheck`, `pi install <local>` + `pi list` in an isolated `PI_CODING_AGENT_DIR`.
- Next step: push branch, confirm GitHub Actions smoke passes on both matrix entries, then `pi install git:github.com/daveHylde/Pibbi` end-to-end and close #2.
- Open decisions: none.
