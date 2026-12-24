### Fixed

- **The load smoke no longer fails now and then on "Extension Updates" (#685).** Killing the first pi while it saved left `settings.json.lock` behind, so the next pi started without its settings and packages. Verified by `test/interactive-launch.test.ts`.

### Changed

- **Pibbi's CI is split, so a PR is checked sooner (#685).** The node tests run in 4 parallel jobs, the Go tests in their own, and diff coverage is judged once on all of their coverage. A PR and a push run the tests on pi 1.7.0 only, with the load smoke on 1.7.0 and `latest`; the daily and hand-started runs run the tests on both. A new push to a PR cancels that PR's older runs. The required checks keep their names, `pi 1.7.0` (now the final job) and `pi latest`. Every test's time is recorded in a junit report. Verified by `test/ci-workflow.test.ts`, `test/diff-coverage.test.ts` and `test/targeted-check.test.ts`.
- **No test checks the wording of a skill, prompt or rule any more (#685).** Rewriting a sentence no longer breaks CI. Older entries that name `test/prompts.test.ts` or `test/core-rules.test.ts` may refer to such a test, now gone. The tests that stay check that skills and prompt templates load, that their links and script paths lead to files, and that the shell snippets work when run. The reviewers now report a test of wording instead of asking for one. Verified by `test/prompts.test.ts` and `test/skill-refs.test.ts`.
