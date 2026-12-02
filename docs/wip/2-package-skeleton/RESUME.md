# 2-package-skeleton

- Issue: https://github.com/daveHylde/Pibbi/issues/2 (ticket of spec #1)
- Worktree: /home/david/repos/Pibbi.2-package-skeleton; work only there.
- State: implemented on branch `2-package-skeleton` (b61426c, review round applied); smoke green with system pi and npm `@earendil-works/pi-coding-agent@1.7.0` (= latest), plus negative check (broken extension → smoke fails). Not pushed/merged.
- Review rounds: 3 gate rounds + user trim — temp-dir cleanup in `finally`, `process.exitCode` instead of `process.exit`, bare vs slash `PI_BIN` handling, stderr surfaced on timeout, CI push filter (main + `N-*` ticket branches), concurrency keyed on head SHA, job `timeout-minutes`, `.pi/` ignored.
- Verified: `npm run smoke` (PATH pi + `PI_BIN=./node_modules/.bin/pi`), `npm run typecheck`, `pi install <local>` + `pi list` in an isolated `PI_CODING_AGENT_DIR`.
- Review: inline only — Verifier/CorrectnessReviewer/SpecReviewer subagents unreachable (Claude weekly quota; subagent dispatch routes via claude-bridge regardless of model override). Re-run the verify gate after 02:00 if desired.
- Next step: push branch (smoke.yml runs on every push), confirm Actions smoke passes on both matrix entries, then `pi install git:github.com/daveHylde/Pibbi` end-to-end and close #2.
- Open decisions: none.
