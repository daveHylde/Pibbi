# Changelog

## [Unreleased]

### Breaking

- **`/hr-nilson`'s overview pane is now a dashboard: nilson-dash.** nilson-dash is a terminal UI shipped in the package's `nilson-dash/` folder; hr-nilson builds it on start with `nilson-dash/build.sh` and runs `<dash> --nilson <agent dir>/hr-nilson/<owner_repo>.nilson.json` in the pane. It reads the repo's herdr tabs, open PRs, the merge train's `status.json` and the needs-triage issues live; hr-nilson writes only its judgement (merge mode, waiting on you, each kid's next step, the plan) to that JSON, whose schema is in `nilson-dash/README.md`. Tabs carry each agent's herdr state as a coloured mark; open PRs are one line each, cut to fit, with a coloured mark for their most pressing state. From the dashboard the user enqueues and dequeues PRs, sets the merge mode, answers waiting items and messages kids, and hr-nilson handles the `user: …` prompts that result. `overview.md` and `overview.sh` are gone. Closes #265. Verified by `test/prompts.test.ts`, `test/nilson-dash.test.ts` and its Go tests, which `test/nilson-dash.test.ts` runs when Go is installed. **What to do:** install Go 1.24 or newer (without it hr-nilson runs without the dashboard pane); restart `/hr-nilson` to get the new pane.
- **`/pibbi-daddy` is now `/hr-nilson`.** The skill, its agent name (`hr-nilson-<repo>`), its tab label, its ledger and overview (`<agent dir>/hr-nilson/<owner_repo>.md`) and its wizard files (`/tmp/hr-nilson-<repo>-<slug>.*`) all take the new name. A live `daddy-<repo>` session keeps its old name until restarted; hr-nilson refuses to start beside a live `daddy-<repo>`, and restarts a merge train still reporting to the old name. Move an old ledger from `<agent dir>/daddy/` to keep its history.
- **`/hr-nilson` oversees one repo and owns its merge train.** HR-Nilson adopted every herdr session on every machine into one ledger, and kids shipped their own PRs, racing each other back behind main. Now hr-nilson runs from a repo's checkout as `hr-nilson-<repo>` (a second hr-nilson for the repo refuses and says where the live one runs) and adopts only the agents in that repo's herdr workspace, labelled `<repo>`, one per device, which hr-nilson creates if missing; an agent in the repo outside it is reported as misplaced. It never spawns kids. The ledger moved from `~/.pi/agent/hr-nilson/ledger.md` to `<agent dir>/hr-nilson/<owner_repo>.md`. At start hr-nilson asks the merge mode (`all`, `safe-only` or `none`); the roll call tells kids to report `ready #N` once green and resolved and to stop watching the PR; hr-nilson then queues it with `gh pr merge --auto` as the mode allows and runs `merge-train.sh --notify hr-nilson-<repo>` in its own tab in the workspace, telling the kid to remove its worktree and exit on `merged` and handing the PR back on `pulled`. The `designer` role, which ships hr-nilson, now ships `merge-train` too. Closes #251. Verified by `test/prompts.test.ts` and `test/role.test.ts`. **What to do:** run one `/hr-nilson` per repo from its checkout, with its kids in the repo's workspace; move any open sections of the old `ledger.md` to the repo's ledger, then delete it.
- **Retro notes with no issues to write to stay local.** Outside a repo, or where issues are off or you lack write access (a machine with no dotfiles repo), `/retro note` writes `~/.retro-notes/<repo folder or global>/<slug>.md` instead of opening an issue in Pibbi's repo; Clibbi uses the same folder. Flush reads them too and deletes a note once built or dropped. Verified by `test/prompts.test.ts`.
- **Retro notes are `retro-note` issues, written to be public.** Notes lived as Markdown files in a private notes repo that each machine had to clone and every developer had to be given. Now `/retro note` opens or merges into an issue labelled `retro-note` in the session's repo (outside one, `daveHylde/Pibbi`): a matching open title gets a dated evidence comment and its `Seen` bumped. Every note is written as a proper public issue: no session ids, transcript or home paths, hostnames, secrets, raw commands or another repo's private data. Flush works the open issues: its PRs say `Fixes` so the merge closes them, drop and duplicates close as not planned, and the stats cutoff moves to `<agent dir>/retro-last-flush`, per repo, since the stats are per machine. `pibbi.retroNotes.dir` is unused; an old `{ "dir" }` object still turns the rule on, and the rule now says "never a side PR or another issue". Verified by `test/prompts.test.ts` and `test/core-rules.test.ts`. **What to do:** move open notes from your notes repo to issues with `/retro note`, then retire the repo; set `pibbi.retroNotes` to `true`.
- **Bare `/retro` flushes the current repo; `/retro all` flushes every repo; `note` must be named.** Flushing meant typing `flush` and grilling every repo's notes at once. Now bare `/retro` (or `/retro flush`) runs the flush on the current repo's open notes, findings and failure memory only, and `/retro all` keeps the old every-repo sweep; this replaces the `note` default in the entry below. Each scope keeps its own `.last-flush` (`<dir>/<repo>/.last-flush`, `<dir>/.last-flush` for `all`), and a repo's cutoff is the later of the two, so neither mode re-proposes what the other already grilled. `/shippediduda` now names `/retro note` for the session sweep. Verified by `test/prompts.test.ts`. **What to do:** type `/retro note` for a note by hand; the `retro-notes` rule already does.
- **`/retro` is split into `note` and `flush`; bare `/retro` now only writes notes.** A retro ran as one long session per finished task and stalled on its own PR. Now `/retro note` (the default) writes one Markdown note per retro-worthy item from what the session already knows, to `<dir>/<repo>/<date>-<session>-<slug>.md` (shared with Clibbi, same format; `<dir>` defaults to `~/.local/share/retro-notes`, and a git `<dir>` is pulled first and pushed to `main` after, so notes travel between machines): no transcript reread, no card, no code, no PR. It greps open notes' titles first, and a matching note gets the evidence appended and its `seen` count bumped instead of a new file. `/retro flush` is the real retro, run only by hand: it settles notes whose PR merged, deletes built and dropped ones, turns repeated reviewer findings since `.last-flush` into check notes, ranks the rest by `seen`, grills you on the survivors in rounds and builds every confirmed note as one PR per repo (dotfiles: one commit on `main`). Matt's `retro` skill stays verbatim and gives both modes their categories. A new opt-in core rule, `retro-notes`, tells sessions to sweep their notes once with `/retro note` when the goal is done or before a handoff, and to send process improvements to a note, never an issue or a side PR; it ships only with `"pibbi": { "retroNotes": true }` or `{ "retroNotes": { "dir": "<path>" } }` and is in the `developer` role. Verified by `test/prompts.test.ts` and `test/core-rules.test.ts`. **What to do:** run `/retro flush` where you ran `/retro`; set `pibbi.retroNotes` to `true` to have sessions sweep notes at their end.
- **remote-pi is gone; `/pibbi-daddy` runs on herdr.** herdr is now the one channel between agent sessions, any harness, any machine, so Pibbi no longer bundles remote-pi: the agent mesh, its `agent_send`/`list_peers`/`agent_request` tools and `agent-network` skill, the `/remote-pi` commands and the phone relay are removed, with slim's `remote` tool group, the footer's remote-pi glyph (pi-starship patch P3; the coloured-status patch is now P3), task-name's `/remote-pi rename` (herdr pane and tab labels stay) and the dependencies only remote-pi used (`@modelcontextprotocol/sdk`, `@napi-rs/keyring`, `@noble/ed25519`, `croner`, `qrcode-terminal`, `ws`). `/pibbi-daddy` finds kids with `herdr agent list` on each machine, messages them with `herdr agent prompt`, and takes replies as `herdr agent prompt` back (cross-machine: `--wait`, then `agent read`). Verified by `test/starship.test.ts`, `test/task-name.test.ts`, `test/slim.test.ts` and `test/slim-compose.test.ts`. **What to do:** run kids inside herdr for `/pibbi-daddy` to reach them; a `remote` left in `pibbi-host.json` `lazyGroups` is ignored.
- **Roles are files, and `/role` replaces `/pibbi role`.** Pibbi now runs Jobbi's role engine as its only role system. A role is a Markdown file — `roles/*.md` in the package (the `developer` and `designer` presets), `~/.pi/agent/roles/*.md` (yours) and `<repo>/.pi/roles/*.md` (the repository's), a later one replacing a same-named role whole. Besides selecting `skills` (names or `suite:<suite>`), `rules`, `extensions` and `prompts`, a role can remove tools, drop system-prompt sections, set `thinkingLevel`, use `context: minimal`, carry instructions in its body and be a repo's `default: true`. Commands: `/role` rotates, `/role <name>` picks, `/role list` shows all and any problem, and `/role-session` (tool `role_session`) starts a clean session from a file with a role, model and thinking floor pinned to it. Closes #154. Verified by `test/role.test.ts`, `test/onboard.test.ts` and `smoke.ts`.
  - **Moving over:** `pibbi.role` is moved into `~/.pi/agent/role-state.json` on the first start and then ignored (Pibbi removes it from `settings.json`); `/role <name>` and `/pibbi onboard` write that file now. `pibbi.roles.<name>` settings are no longer read — a start warns about them. Move each into `~/.pi/agent/roles/<name>.md` as frontmatter (`skills: suite:engineering, code-review`, `rules: output-style`, `extensions: icons`); a role that only tweaked a preset must now spell out every field it wants, since files are not merged with the preset. A project `.pi/settings.json` `pibbi.role` no longer picks a role: mark a `.pi/roles/<name>.md` `default: true` instead.

### Changes

- **hr-nilson cleans up after finished work.** hr-nilson told a kid with a merged PR to remove its worktree and exit, then removed nothing itself, so worktrees, idle sessions and their tabs piled up whenever a kid skipped the step. Now the roll call tells kids to `wt remove -D`, report `cleaned #<PR>` and exit once merged, and a new Cleanup step checks every done or gone kid, read ticket tab and returned wizard: it re-prompts a lingering session, removes a leftover local worktree itself when its PR is merged or closed and it holds no uncommitted change (else puts it on Waiting on you), closes the tab, and deletes the ticket's and wizard's `/tmp` files. Drive flags leftovers and Finish waits for Cleanup. Verified by `test/prompts.test.ts`.
- **hr-nilson's dashboard runs the merge train.** hr-nilson started the train as a hidden background process that outlived it. Now nilson-dash takes `--train <merge-train.sh>` and runs the train as its child with `--notify hr-nilson-<repo>`, logging to `train.log` in the train's state dir: it restarts a train that exits early, waits while another train holds the repo's lock, lets a train that stopped after its 12 h stay stopped, and gives up after three refusals in a row. Quitting the dashboard stops the train; with PRs queued, `q` asks first. hr-nilson starts the dashboard with `--train` and keeps the background start only for when the dashboard cannot build. Verified by `test/prompts.test.ts`.
- **The merge train writes `status.json`.** `merge-train.sh` writes its state to `status.json` in its state dir at start, after each round and on exit: running, the queue in landing order with each PR's merge state, CI and report target, the next to land, the last merged and pulled. nilson-dash shows it, keeping the last known queue when `gh pr list` fails. Closes #264. Verified by `test/merge-train.test.ts`.
- **`/hr-nilson`'s overview lists every open PR with its state and next step.** Open PRs showed only as a kid's PR in its tab entry, so one no kid held, or one stuck on a review, went unseen. Now the overview lists every open PR in the repo after the tabs: its state (draft, CI, review, threads, behind, ready, queued) and the next step and who takes it. Verified by `test/prompts.test.ts`.
- **`/hr-nilson` leads its overview with what waits on you, and every wait has a place to act.** Waits on the user sat fourth in the overview, a blocked kid was mentioned once, and the user had to find out what they owed some other way. Now Waiting on you comes right after the title, one `▶ [N] <tab>: <what to do>` per item: a decision is asked in hr-nilson's tab and asked again each turn until answered, a kid blocked on its user points to its own tab, and user steps get a wizard tab. Each new item pings; every reply ends with what still waits and where; a Drive scan gives any wait without a place one. Verified by `test/prompts.test.ts`.
- **HR-Nilson's overview pane renders in your Omarchy theme.** `overview.sh` always ran `glow -s dark`, so the overview ignored the desktop's palette. Now glow uses `$PIBBI_GLOW_STYLE` (a style name or JSON style file) if set, else the current Omarchy theme's `glow.json` (`${XDG_STATE_HOME:-~/.local/state}/omarchy/current/theme/glow.json`), else `dark`, and the pane redraws when that file changes, so a theme switch recolours it. Verified by `test/prompts.test.ts`. **What to do:** on Omarchy, add a glamour style template at `~/.config/omarchy/themed/glow.json.tpl` (Omarchy renders it on every theme switch), or set `PIBBI_GLOW_STYLE`.
- **`/hr-nilson` hands the user's own steps to a wizard in a tab of its own, and pings.** A click, a sign-in, an approval in a UI or a check by eye sat as a chat card in hr-nilson's tab, and the user had to notice it and then tell hr-nilson it was done. Now kids report such steps as `steps: …`, and hr-nilson batches every waiting step into one wizard (the `wizard` skill, at `/tmp/hr-nilson-<repo>-<slug>.sh`), runs it in a `wizard: <slug>` tab in the repo's workspace, and pings with `herdr notification show`. When the wizard exits it prompts `hr-nilson-<repo>` with its exit code: on `0` hr-nilson reads the answers from the wizard's result file (secrets never go there), checks what it can, relays each to its kid and closes the tab; any other exit, Ctrl-C included, gets the remaining steps relaunched. HR-Nilson also pings on every decision batch and blocked kid, and the overview lists open wizards under Waiting on you. The `designer` role, which ships hr-nilson, now ships `wizard`. Verified by `test/prompts.test.ts` and `test/role.test.ts`.
- **`/hr-nilson` holds tab one of the repo's workspace, labelled `hr-nilson-<repo>`; every other pane gets a tab of its own.** HR-Nilson's tab sat wherever it was started and task-name relabelled it for each task, so the user had to hunt for hr-nilson, and kids shared tabs. Now hr-nilson moves itself into the repo's workspace, empties the tabs ahead of it (herdr cannot reorder tabs), labels its tab and pane `hr-nilson-<repo>`, splits any tab with two panes, and restores this layout when a Drive scan finds it broken. task-name no longer relabels the pane or tab of a named herdr agent (hr-nilson, ticket agents), whatever the task, and a pane moved to another tab labels the tab it sits in now (`herdr pane current`), not the one its env still names. Verified by `test/prompts.test.ts` and `test/task-name.test.ts`.
- **`/hr-nilson` keeps a live overview pane on the right of its tab.** The user had to ask hr-nilson, or read its ledger, to see where a run stood. Now hr-nilson records the run's end goal at the ledger's top (asking it with the merge mode when unclear), splits an `overview` pane off its own (hr-nilson keeps 60%) and runs `overview.sh` there, which redraws `<agent dir>/hr-nilson/<owner_repo>.overview.md`, rendered by `glow` (else highlighted by `bat`, else `fold`), whenever the file or the pane width changes. HR-Nilson rewrites that file after every ledger write and train report: title with end goal and merge mode, each tab's kid, issue, state, PR and next step, the plan ahead, what waits on the user, the merge train's queue, and issues needing triage. The overview pane is the one pane hr-nilson's tab may hold beside hr-nilson; a Drive scan restores it when missing. The merge train no longer gets a tab: hr-nilson starts it as its own background process (`setsid nohup`, logging to `/tmp/merge-train-<repo>.log`, which the overview reads), and closes a `merge-train` tab left by an older hr-nilson. **What to do:** `sudo pacman -S glow` (or your OS's package) for rendered markdown. Verified by `test/prompts.test.ts`.
- **The verify gate re-reviews a follow-up that grows past the review: `pibbi.verifyGate.rereviewLines`.** A branch got one review round; later rounds ran only the check. On Jobbi PR #2717 two features were added after round 1 and shipped unreviewed, and the PR review then found 9 issues, most in that new code. Now the task and the `pibbi-reviewed` marker keep the reviewed state, and a later `verify_gate` or `/verify` round whose diff since it changed more than `rereviewLines` lines of non-test code (default 150) re-runs the reviewers on that follow-up diff alone, sized over it; the default branch merged in or rebased onto since is not counted. The report says why: `re-reviewed (N lines changed since the last review, over 150)` or `reviewed earlier (N lines changed since; re-review over 150)`; when the default branch's changes conflict with the reviewed state the follow-up cannot be sized apart from them, so the round does not re-review and says `reviewed earlier (follow-up not sized: …)`. The default comes from the session logs to 2026-12-16: after 275 review rounds the main agent's later edits to non-test code had median 0, p90 102 and p95 177 lines; over 150 re-reviews about 6% of them (16). Closes #225. Verified by `test/verify-gate.test.ts`.
- **The verify gate's spec review sees the decisions posted on the spec and ticket issues.** The SpecReviewer judged a branch only against the user's messages, so owner decisions already posted as issue comments came back as spec departures (two of four findings on spec #186, repeated in 4 gate runs). On a branch named `<n>-<slug>` or `spec/<n>-<slug>`, the SpecReviewer's and CombinedReviewer's spec now also holds issue `<n>` and its sub-issues with their comments, read through `gh` and bounded (3000 characters per issue, newest comments kept; 20000 in all), provided issue `<n>`'s title fits the branch's slug (at least half its words start like a title word), so a branch like `2-column-layout` does not pull in an unrelated issue; without `gh`, on another branch, when the issue does not fit or when the read fails, the prompts are unchanged and the gate still runs. Closes #196. Verified by `test/verify-gate.test.ts` (the `spec/<n>-<slug>` branch, unfitting issue, failing or missing gh, `branchIssue`, `issueFits` and `issuesText` tests). Nothing to do.
- **A test fails on backticked repo paths that don't exist.** A moved or deleted file left stale path claims in the docs, found only by hand-grepping (spec #186's moves) or by the verify gate's reviewers. Now a backticked span in `README.md`, `THIRD-PARTY.md`, `AGENTS.md`, `docs/` (not `docs/specs/` or `docs/wip/`), `skills/pibbi/` or `prompts/` that starts with a top-level folder of the repo must exist (a `:line` suffix is stripped); placeholder and glob spans, Matt Pocock's suites, CHANGELOG.md, `.pi/` (a user repo's config), spans under `docs/wip/` (per-branch scratch, deleted before merge) and one spin-up-local example of a user-repo doc are skipped. Today's prose had no stale path. Closes #197. Verified by `test/stale-paths.test.ts`. Nothing to do.
- **`/implement` creates the worktree lazily for investigate-only tickets.** A Jobbi investigation ticket (Jobbi #2393) made a worktree whose only file was `RESUME.md`, then removed it with no repo file changed; on Jobbi the worktree's post-start hook also runs an install. A ticket whose output is not a code change (investigation, measurement, triage) now works read-only from the current checkout and creates the branch and worktree at its first file change; until then its resume state goes in the report or an issue comment. Tickets that change code, and an existing branch or worktree, behave as before. Closes #209. Verified by `test/prompts.test.ts`. Nothing to do.
- **The OpenCode Go rotation re-sync recipe three-way merges the patches.** `vendor/pi-opencode-go-rotation/PATCHES.md` said to diff the new upstream `dist/index.js` and re-apply nine hand patches. It now runs `git merge-file` with the vendored release's tarball as base, the vendored file as ours and the new tarball as theirs, which carried every patch over to 1.6.0 with one conflict, where upstream's new behaviour met a patch. A new step checks each new upstream feature against each patch even when the merge is clean: 1.6.0's home key silently undid the stall rotation until patch 9 was added. Closes #255. Verified by `test/opencode-rotation.test.ts`, shown to fail on the old recipe. Nothing to do.
- **Vendored pi-starship 0.70.2, OpenCode Go rotation 1.6.0 and pi-typesafe 0.19.0.** Each copy was behind upstream (vendor drift #245). The footer gains upstream's editor-border styles and profile list; its three patches (P1–P3) re-apply unchanged, and `@narumitw/pi-tui-kit` moves to `^0.78.0`. Key rotation gains `/opencode home <n>`, which keeps it on key n while that key is free; the watchdog patches carry over, completions offer `home`, and a new patch 9 keeps a stall on a free home key on that key ("using k1; continuing.") instead of claiming a rotation back to it. jev's typesafe client takes 0.19.0 with the modules it now imports, and `@typesafe-ai/sdk` is pinned to 0.7.0. Closes #245. Verified by `test/opencode-rotation.test.ts`; jev's existing tests pass on 0.19.0. Nothing to do.
- **New skill `/merge-train` lands several PRs one at a time where main requires up-to-date branches and there is no merge queue.** Every PR's own update raced the others back behind main. `skills/pibbi/merge-train/merge-train.sh`, a script with no model, runs per repo in the background: each minute it brings the oldest BEHIND auto-merge PR level with main, only while no other queued PR has CI running, reruns a failed check once, and pulls a PR (auto-merge off) that fails twice, conflicts or stays blocked 3 rounds, reporting pulled and merged PRs over `herdr agent prompt`. The skill says when to queue a PR and how to act on each report. Verified by `test/merge-train.test.ts`. Nothing to do.
- **`/retro` also reads Hermes' failure memory.** Lessons Hermes saved as `failure` entries never reached a retro. `/retro note` now reads today's entries for the repo and the global ones, and runs a `memory_search` per snag. A lesson the session learned or hit again becomes a note. `/retro flush` turns every failure entry since the last flush that a check, rule, doc or tool would have prevented into a note, with entries for one lesson merged and counted in `seen`. Verified by `test/prompts.test.ts`.
- **Specs and tickets list their tests as given/when/then scenarios under the seam they run through.** Seams alone said where tests attach but not which behaviours they prove. `/to-spec` now writes its seams and Testing Decisions as a test plan. Each seam gets a `Tested through: <public interface> (existing|new seam; what is faked)` line, and under it come the agreed scenarios, each a `given …, when …, then …` test name with one line on what it proves, why it matters and how it fits. `/spec-n-ticket` copies into each ticket the scenarios it covers. `/implement` takes them as the `tdd` skill's pre-agreed seams and proposes any extra seam in the same format. Matt's skills are unchanged. Verified by `test/prompts.test.ts`.
- **The verify gate fails an untested added line and a stale "Verified by".** `npm run check:diff`, now the gate's check after typecheck, runs the tests with Node's coverage and fails when a line the branch adds under `extensions/` or `scripts/` never ran (a trailing `// coverage-ignore: <reason>` opts a line out), or when an added Unreleased entry names a test after "Verified by" the branch leaves unchanged. Reviewers caught both by hand. `npm test` now runs every `test/*.test.ts`, so a new test file can no longer be left out of the list. Verified by `test/diff-coverage.test.ts` and `test/changelog-verified.test.ts`. Nothing to do.
- **Pibbi's own skills, prompts and agents are trimmed to Matt Pocock's rhythm.** The seven `skills/pibbi/` skills, the five `prompts/` wrappers and the seven `agents/` lose about 30% of their words: no preamble, no restated core rules (catch's ask-user paragraph), no synonym stacks. Steps, modes, guardrails and snippets keep their meaning; catch now names the `grilling`, `to-spec` and `to-tickets` skills instead of `~/.agents/skills/` paths. Matt's skills stay verbatim. Verified by `test/prompts.test.ts` and `test/provider-agnostic.test.ts`.
- **A tool error's logged detail masks secrets.** The `detail` that a `tool_error` stats line keeps (the first 100 characters of the failing command or input) could hold a token or a password typed into a command. Common secret shapes are now replaced with `***` before the cut: `Bearer <x>`, the value after `…TOKEN=`, `…PASSWORD=`, `…SECRET=` or `…KEY=` (any case), `-p<x>`, `--password <x>` (a quoted value whole), strings starting `ghp_`, `gho_`, `ghs_`, `github_pat_`, `sk-` or `xox`, and the password in `user:pass@` URLs. Clibbi masks the same list. Verified by `test/usage-stats.test.ts`.
- **`/retro note` opens with the session's friction summary, and tool errors record what failed.** A note written from memory alone at the session's end misses the extra review rounds and the command that kept failing. `/retro note` now first runs `scripts/friction-summary.ts`, which prints about ten lines from the usage stats for `$PI_SESSION_ID`: gate verdicts in order, reviewer findings, tool errors per tool with the commands that failed 3+ times, compactions and handoffs (Clibbi prints the same lines, without findings). For that, a `tool_error` stats line gains `detail`, the first 100 characters of the failing command or input: a second exception to the stats file's "no content", still local only. Verified by `test/friction-summary.test.ts`, `test/usage-stats.test.ts` and `test/prompts.test.ts`.
- **`/implement` settles a narrowed proposal before the first test, and hr-nilson's issues keep proposal and acceptance criteria in step.** Pibbi #231's proposal named a trigger its acceptance criteria left out; the kid built the criteria, only told hr-nilson, and the spec review flagged the narrowing, costing a gate round and a blocking question. `/implement` now asks the dispatcher and waits when it builds less than the ticket proposes or picks one of its options, and `hr-nilson` says an issue's acceptance criteria are its scope, with undecided alternatives under `## Open decisions`. Retro of Pibbi #231. Verified by `test/prompts.test.ts`, shown to fail before the change. Nothing to do.
- **`handoff_session` never commits the handoff doc on the default branch.** A Jobbi kid still in the primary checkout on `main` handed off, the tool committed `docs/wip/main/RESUME.md` on local `main`, and the orchestrator's next `git pull --ff-only` failed. On the default branch (`origin/HEAD`, else `main` or `master`) the doc now stays untracked, the tool's result says so, and the kickoff tells the new session where the doc is and to move it into its worktree's branch. Closes #231. Verified by `test/handoff.test.ts`, both new tests shown to fail before the fix. Nothing to do.
- **Every `/shippediduda` snippet sets the shell variables it reads.** Agents run each snippet in its own shell, so a variable set in one snippet is empty in the next: #229's first draft read as "no overlap" that way, and step 7's overlap check had the same flaw (`fork=…` in one snippet, `$fork` in another). The fork-point check is now one snippet, and `test/prompts.test.ts` fails on any shippediduda snippet that reads a variable it does not set; its snippet runs share one throwaway git identity. The merge-gate table in `FAILURES.md` names the check rerun for `BEHIND`/`DIRTY`. Retro of Pibbi #229. Verified by `test/prompts.test.ts`, shown to fail on the old fork snippet. Nothing to do.
- **`/shippediduda` reruns the check when merging `<default>` touched the PR's own files.** A Jobbi night run merged `main` in step 7, which changed files its PR also changed, and pushed unchecked; CI caught it a round trip later, and a clean merge can also break code without conflicting. Step 7 now compares the files the merge commit brought in (`HEAD^1..HEAD`) with the files the PR changed before it (`origin/<default>...HEAD^1`), read from the merge commit's parents so the check holds in a fresh shell and after a conflict resolved over several calls; when they share a file it reruns the check (`verify_gate` again where it exists) before the push, and no shared file means no rerun. Closes #229. Verified by `test/prompts.test.ts`, which runs the merge and the check in separate shells on a scratch repo for an overlapping, a non-overlapping and a conflicting merge, shown to fail on a planted bug. Nothing to do.
- **Tests run `/shippediduda`'s other shell snippets, and the CHANGELOG check catches a blank line inside a list.** Prose-matching tests could not tell a snippet that does the wrong thing (Pibbi #226), so `test/prompts.test.ts` now also runs the reachability loop, the overlap check's fork point and the CI check-in, against a fake `gh` and `sleep` and a scratch repo. Reviewers had flagged CHANGELOG layout by hand twice; `test/changelog.test.ts` now fails on a blank line between one section's bullets (it already failed on a repeated entry title). Retro of Pibbi #226. Verified by both tests, each shown to fail on a planted bug. Nothing to do.
- **`/shippediduda` pushes only through the "`<default>` moved" gate, and its CI watch rides out "no checks reported".** A Jobbi night run read step 7's `is-ancestor` check as advice and pushed a branch behind `main`; the push now runs in the same call as the check (`git fetch … && git merge-base --is-ancestor origin/<default> HEAD && git push -u origin HEAD`), so a moved `<default>` stops it, and only the user can override. The step 8.1 watch failed with gh's "no checks reported" right after the run registered; it now retries that message for a minute before reporting it. Closes #226. Verified by `test/prompts.test.ts`, which runs both snippets against a scratch repo and a fake `gh`. Nothing to do.
- **CI fails a pull request into `main` that leaves files in `docs/wip/`.** Nine finished tickets had left their `RESUME.md` on `main`, and one run's glob edit for its own resume doc rewrote all nine (retro of Pibbi #222). They are deleted, and `/shippediduda` now deletes every resume or handoff doc under `docs/wip/` in its ship commit, a spec's ticket docs included, so a normal ship never trips the check. Verified by `test/prompts.test.ts` (the skill's rule) and the `no-wip` job in `.github/workflows/smoke.yml`. Nothing to do.
- **The verify gate's check cap is configurable: `pibbi.verifyGate.checkTimeoutMinutes`.** The check was killed at a hard-coded 10 minutes, so on a busy Jobbi night two gates whose check waited behind other agents' integration-test runs ended not verified with nothing wrong (Pibbi #221). The setting sets the cap in minutes for the check and the prove-it-works agent; reviewers keep 10. A value that is not a positive number up to 35791 (Node's timer limit) keeps 10 and the report says so. Verified by `test/verify-gate.test.ts`. **What to do:** a repo whose check can wait on shared resources sets it in `.pi/settings.json` (Jobbi: 25).
- **`/implement` settles a brief that disagrees with its ticket before the first test; prompt tests match skill text across line wraps.** A night-run brief for Pibbi #205 narrowed the ticket's blocking rule, the session built the ticket's version, and the verify-gate reviewer caught the mismatch a round later. `/implement` now has the session settle which wins with whoever dispatched it before writing the first test. The same session hit two red runs from assertions that spanned a wrapped line, so `test/prompts.test.ts` matches skill and agent phrases on whitespace-collapsed text (`flat()`). Retro of Pibbi #218. Verified by `test/prompts.test.ts`.
- **`/shippediduda`'s overlap check blocks only on overlapping hunks.** A file shared with an open or freshly merged PR was always a blocker, so one Jobbi night run asked its owner three times about PRs that edited other sections of the same README (`k8s/cloud/README.md`, `libs/dotnet/README.md`). Step 7 now compares the shared file's hunks (`git diff -U0` against `gh pr diff <n>`) and blocks only when they overlap or lie within 3 lines; otherwise the shared file is a note in the report, naming each hunk's Markdown section, and the run goes on. Closes #205. Verified by `test/prompts.test.ts`.
- **`/shippediduda` waits for the PR head's CI before watching it.** Step 8.1 started `gh pr checks <n> --watch` 20 s after a push and it exited green on the previous head's checks while the new Jobbi CI run was still pending (Jobbi #2673). The detached watch now first looks up `headRefOid` (a failed lookup ends it with gh's error) and polls `gh run list --commit <head>` for up to 3 minutes, then watches every check as before. Verified by `test/prompts.test.ts`.
- **A review reply or thread resolve waits for the push.** A new hook blocks a bash call that replies to a PR review comment (REST `…/comments/<id>/replies` or GraphQL `addPullRequestReviewThreadReply`) or resolves a review thread while the branch it runs in, taken from the last `cd` before it, has commits its pushed copy (`@{push}`, else `origin/<branch>`) lacks, or was never pushed. Only a `gh api` call counts, so a grep or commit message naming the mutations passes. The verify gate and the guard now share one `cd` parser (`extensions/shell-cd.ts`), so the gate now resolves a relative `cd` from the `cd` before it rather than from the session cwd. In Jobbi #2641 a failed `git fetch` skipped the push through `&&`, and the `;` after it still posted a reply citing the unpushed commit and resolved the thread. Verified by `test/review-push-guard.test.ts`.
- **Retro of #211: stale docs, a sealed remote-pi test, a mesh repro recipe.** AGENTS.md's stale-claims rule now asks for a top-to-bottom re-read of every edited doc and a search for the old behaviour, not only its phrasing; gate reviewers had flagged stale claims in 7 Pibbi runs, two of them in #211. `test/remote-pi.test.ts` no longer passes a cwd by default and points remote-pi's home and relay at a temp dir and a refused port, so no test can join the real mesh or phone relay. `THIRD-PARTY.md` gains a two-peer repro recipe that stays off the relay and a pointer to Pi's steering code, and the agent-network skill keeps `agent_request` for a question that blocks work. Verified by `test/remote-pi.test.ts`.
- **StandardsReviewer and CombinedReviewer name every new guard without a test.** A `catch`, `when` filter, `if` or early return the change adds needs a test that reaches it, and the repo's testing rules count as coding standards. In Jobbi #2392 the local gate passed a new `catch … when` with no test; Jobbi's PR bot then flagged it under AGENTS.md's "a guard without a test is unfinished", which cost an extra fix commit and CI round. Verified by `test/prompts.test.ts`.
- **`/implement` writes RESUME.md right after creating the worktree; standards reviewers name dead code; `/shippediduda` reads comments with `--json comments`.** RESUME.md is no longer kept "at some point": it is the first thing written, since two Jobbi sessions in one night (#2580, #2562) hit the usage limit with their state only in context. StandardsReviewer and CombinedReviewer name for deletion code that has no callers after the change, after #2562 left a caller-less wrapper that only the repo's PR bot caught. `gh pr view <n> --comments` cannot take `--json`, so step 8.2 now gives the jq-friendly form. Retro of Jobbi #2562 (PR #2630). Verified by `test/prompts.test.ts`.
- **`/implement-spec` tells implementers to commit the red check, and for manifests and config that check is a lasting invariant test.** Each implementer prompt says to commit the failing check before the change that makes it pass; for Kubernetes manifests or config the check is a test in the repo's own suite, never a `/tmp` script or a validator run by hand. Retro of Jobbi spec #2576, whose ticket sessions validated manifests with throwaway scripts, so the reviewer had to ask for real tests. Verified by `test/prompts.test.ts`.
- **`/hr-nilson` has a how-to for running a ticket in its own herdr tab.** It covers `tab create --label`, `agent start --kind pi`, `agent prompt` and `agent wait`. The tab writes its final report to a file the owner reads instead of TUI scrollback, and tabs are tracked by pane id, since the agent's title overwrites the label. `/implement-spec` stays herdr-free (#186). Retro of Jobbi spec #2576.
- **`/implement` takes a ticket's acceptance criteria as its tdd seams and leaves review to the verify gate; `/spec-n-ticket` keeps test layers out of acceptance criteria.** `/implement` asks the user only about seams beyond the acceptance criteria, and it skips the skill's `code-review` step when the branch ships through `verify_gate`, which runs the same standards and spec review. `/spec-n-ticket` writes acceptance criteria that name the behaviour to prove, never the test layer. These come from the retro of a Jobbi session (#2561) that reviewed the same diff twice and got an acceptance criterion demanding a unit test that only an integration test could satisfy. Verified by `test/prompts.test.ts`.
- **A CI workflow change always gets both reviewers.** Any file under `.github/workflows/` (a nested repo's too) sends the diff to `StandardsReviewer` and `SpecReviewer`, however small: a few workflow lines carry secrets, permissions and failure modes a single combined pass missed.
- **`/shippediduda` keeps its happy path in `SKILL.md`.** The conflict, CI-failure and merge-gate branches moved to `FAILURES.md` and cleanup mode to `CLEANUP.md`, each reached by a link from the step that needs it.
- **`/implement` loads the repo's testing skill, fixes core-goal findings and takes the issue link from `gh`.** Before the first test it loads the testing skill the repo's `AGENTS.md` names for each touched layer; a review finding that the change may miss the ticket's goal is fixed in the same pass whenever code or a test can settle it, parking only a check that needs a human; RESUME.md's issue link comes from `gh issue view <n> --json url`. Retro of a Jobbi session that parked a fixable finding, guessed the test-runner syntax and the repo owner. Part of #202. Verified by `test/prompts.test.ts`.
- **Matt Pocock's skills are his latest text again, verbatim, with Pibbi's changes in wrappers.** `skills/engineering`, `productivity`, `misc` and `in-progress` are now byte for byte upstream commit `dc4eb4d` (main after v1.3.2, 32 commits newer than the last snapshot), so his full descriptions, the newer `implement-spec` PR-report step and every other upstream fix arrive, and a refresh re-applies nothing by hand. Pibbi's delta moved out of his folders:
  - **Own skills in `skills/pibbi/`.** `shippediduda`, `spin-up-local`, `stop-local`, `auto-handoff`, `catch`, `hr-nilson` and `spec-branch` left his `engineering/` and `productivity/` folders (whose refresh `rm -rf` used to delete them silently); `skills/pibbi/README.md` lists them. The `developer` role gains `suite:pibbi` and `designer` names the four it had through `productivity/`.
  - **Descriptions whole.** Slim no longer cuts skill descriptions to 120 characters (parameter descriptions are still cut); a skill description fails `test/prompts.test.ts` only above 500 characters, and the 120-character note is gone from `writing-for-agents`.
  - **Grilling as cards from the rule, not the skill.** The `pibbi_user_input` rule says a skill's markdown question format (grilling's `❓ Q1 … ➡️`) is asked one card per question, recommended answer first; subagents keep the rule. To stay under the 4 KB rule budget, eight other rules are reworded more tightly with no change in meaning.
  - **Wrappers keep only what Pibbi adds.** `/to-tickets` is Matt's skill as written, quiz step included (`prompts/to-tickets.md` is gone). `/spec-n-ticket` runs the `/to-spec` template, then the `to-tickets` skill on the published spec. `/implement` drops "Main thread implements". `/implement-spec` keeps the published-spec gate, integration branch, resume, `RESUME.md` and `verify_gate` in place of the skill's `code-review` step, also posting the gate's report where the skill posts code-review reports; its herdr `window`/`owner`/`subagents` modes are gone. Wrappers name his steps instead of numbering them.
  - **`THIRD-PARTY.md`** records the commit, claims verbatim, lists where Pibbi's delta lives and ends its refresh recipe with checks only.

  Closes #186, #187, #188, #189, #191 and #192. Verified by `diff -r -x deprecated -x pibbi <upstream>/skills skills` printing only `Only in skills: LICENSE`, `test/prompts.test.ts` (wrapper descriptions equal their skills', no Pibbi skill or text in his folders), `test/core-rules.test.ts`, `test/slim-compose.test.ts`, `test/role.test.ts`, `test/provider-agnostic.test.ts` and `smoke.ts`. **Moving over:** names and slash commands are unchanged; a custom role that reached Pibbi's seven skills through `suite:engineering` or `suite:productivity` must add `suite:pibbi` or their names. `/implement-spec <n>` now always runs tickets in subagents and never opens herdr workspaces or tabs.
- **`npm test` fails on a duplicated changelog entry.** `CHANGELOG.md` merges with `merge=union`, which never conflicts but keeps both the old and the new text of an entry one branch rewrote; a merge of main left two contradictory `!!` panel entries that only review caught. No release section may now repeat an entry title. Verified by `test/changelog.test.ts`. Nothing to do.
- **A weekly check flags vendored packages behind upstream.** The new `vendor-drift` workflow runs `scripts/vendor-drift.ts` every Monday (and on demand): for each `THIRD-PARTY.md` section with a `Vendored into:` line it compares the recorded npm version, or the `upstream vX` release tag, with upstream's latest, and checks every GitHub issue or PR the section or the package's `PATCHES.md` links. While anything is behind, or a patch's upstream issue has closed as completed or its PR merged, it keeps one open "Vendor drift" issue (label `ready-for-agent`) with a checklist line per package: current → latest, the changelog link and the patches that can be dropped. It closes that issue when nothing has drifted. Closes #177. Verified by `test/vendor-drift.test.ts`. Nothing to do.
- **`/shippediduda`'s overlap check ignores merged PRs the branch already contains.** It flagged every PR merged in the last 24 hours that shared a file, so on a small repo it blocked nearly every ship on the work the branch builds on (16 false hits on #179). A merged PR now counts only when it merged after the branch forked (the fork point is taken from the first-parent history, so a later merge of the default branch does not hide it), which is the case where two parallel sessions duplicate each other. Verified by `test/prompts.test.ts`. Nothing to do.
- **`!!` output shows in a dismissable panel.** `!!cmd` no longer leaves a card in the chat: a new `bang-panel` extension takes the submit, runs the command through Pi's local bash backend and streams the last 15 output lines into a panel above the editor. While the panel is open the first Esc is its own, even with an agent turn streaming: it aborts the running command or closes the finished panel, and never also interrupts the turn (the next Esc does). A picker or autocomplete list keeps the key. The command still goes into the editor history; nothing is saved to the session. Single `!cmd` is unchanged. Verified by `test/bang-panel.test.ts`. Nothing to do.
- **The verify gate reviews a branch once, not once per task.** A passing round ended the task and freed its review round, so a ship agent that fixed CI review comments and called `verify_gate` again got every reviewer again; two sessions reviewed the same branch twice, 13 minutes apart. A spent review round now also adds the branch to a `pibbi-reviewed` file in the worktree's own git dir (one line per branch), and `verify_gate` runs the checks only on a branch listed there, across tasks and sessions. A detached HEAD or the default branch gets no marker; `/verify` still reviews (and writes it). Verified by `test/verify-gate.test.ts`. Nothing to do.
- **`/shippediduda` refuses a PR that overlaps another.** Parallel sessions built three RESUME.md checkers in one repo and two copies of one fix in another. Before `gh pr create`, step 7 now intersects the branch's changed files with those of open PRs and PRs merged in the last 24 hours (ignoring the branch's own PR, `CHANGELOG.md` and lockfiles); any overlap is a blocker reported with the PR numbers, and no PR is created. Verified by `test/prompts.test.ts`. Nothing to do.
- **`/shippediduda` states the review-bot rule once.** The "done after its first review, never re-requested" rule lived in 8.1 and was restated in "Done means", the merge gate, its gate table and the report; those now point to 8.1. Step 4 now says `verify_gate`'s reviewers run once per branch. Verified by `test/prompts.test.ts`. Nothing to do.
- **`/retro` measures context load from real token usage.** Pibbi ships `scripts/context-report.ts`, and the `/retro` template runs it for the Tool economy candidate (Matt's retro skill stays verbatim): for a session file, or `--cwd <repo> --last N`, it prints one line per item — the starting context, every jump of 5k+ tokens with the tool calls, results and user `!` commands that caused it (plus the previous reply's output and any unlogged remainder), the five largest tool results and each compaction. Context and jump totals are real tokens from each request's `usage`, not prompt text in the log (which Pibbi trims after logging), so baselines are no longer inflated; tool-result and cause sizes are in characters, since usage is recorded per request only. A malformed line is skipped, as Pi's loader does. Verified by `test/context-report.test.ts` and `test/prompts.test.ts`. Nothing to do.
- **`/shippediduda` runs one review round, not a loop.** A session dispatched the PR review workflow by hand on each fix push, which forces a re-review, so one PR went through several bot review rounds; and step 8 only capped bots its docs called once-per-PR. Now any review bot is done after its first review of the PR, it is never re-requested by any means (manual dispatch included), the skill states that `verify_gate`'s reviewers run once per task, and a finding one fix pass can't settle is a blocker for the user rather than another round. Verified by `test/prompts.test.ts`. Nothing to do.
- **`/shippediduda` stops waiting for a re-review from a once-per-PR review bot.** Step 8 waited for the review bot to review every new head, so a bot that reviews a PR once (later pushes only on request) left a session waiting 15 minutes for a review that never came. When the repo's docs say the bot reviews once per PR or only on request, its first review now counts: after a fix push the agent skips the wait, the merge gate accepts any review, and the report names the fix commits the bot did not review. Verified by `test/prompts.test.ts`. Nothing to do.
- **Sitrep style survives compaction.** Replies drifted to prose after every compaction, because the pi-vcc summary drops the earlier sitrep replies the model copied. `pibbi_output_style` now carries a sample reply that stays in the system prompt, and tells the agent to keep the shape whatever earlier replies did. Nothing to do.
- **CI waits survive a GitHub network blip.** `/shippediduda` step 8.1 (and `spec-branch`'s watch) now checks `gh api zen` up to six times 30s apart before watching (exiting non-zero when GitHub never answers), discards only stdout so gh's errors stay visible, and treats a network error (`TLS handshake timeout` and the like) from the watch or a later `gh pr checks` as "retry", not as a CI result, with those retries bounded. A session had hidden the watch's stderr and reported a bare TLS timeout as the outcome. Verified by `test/prompts.test.ts`. Nothing to do.
- **`/shippediduda` labels rollout issues that wait on a production release.** When the repo has a post-deploy label (found with `gh label list` and its issue-tracker docs, e.g. `after-prod-deploy`), a rollout issue the ship opens for steps that need the change live gets that label and the body format the repo documents, naming the PR; it is opened once the PR exists and linked from the PR body, and stays open with its label after an auto merge. Repos without such a label see no change. Verified by `test/prompts.test.ts`.
- **Herdr tab and pane names are at most three words.** Auto task names are now 1–3 words (an issue number counts as one), and the herdr pane and tab label is the session name's first three words, so a long `/name` stays short in the tab bar too; the session name itself is kept whole. Verified by `test/task-name.test.ts`. Nothing to do.
- **The context gauge turns yellow and red again.** Patch P4 read the colour context-nudge's `theme.fg` writes only after pi-starship's render step had already stripped it, so the gauge (and every coloured extension status) drew in the module's plain style, bold white in most configs. The render step now hands the raw statuses along and P4 reads the colour from them. Verified by `test/starship.test.ts`, which now renders through the footer's own `renderStatusline`. Nothing to do.
- **The Diagnoser bounds its command output.** A session retro found one Diagnoser run pulling two unbounded Loki group-bys through curl (75 KB, ~43k tokens) where a `topk` would have answered the same question. Its brief now says to count or aggregate first and read a few samples. Nothing to do.
- **Explore, Diagnoser and Researcher reports stay short.** The same retro found Explore reports of 8–18 KB (up to ~5k tokens) landing in the main session, though core rules ask for 12 lines. Each brief now caps its report at 12 lines unless the caller sets a length; detail stays one `resume` away. Nothing to do.
- **Fresh worktrees and merged branches have current dependencies.** Pibbi's `.config/wt.toml` runs `bun install --frozen-lockfile` (in place of `npm ci`) as a blocking `pre-start` hook instead of a background `post-start` one, so tests run right after `wt switch --create` no longer meet a half-installed `node_modules`. `/shippediduda` reinstalls when merging `<default>` changed a lockfile, before any check runs. Nothing to do.
- **Bash survives a vanished session cwd.** When the session's working directory is deleted or renamed mid-session (a worktree removed under a running session), pi's bash tool refused every command until a fresh session. It now runs the command in the nearest existing ancestor (else `$HOME`) and prefixes a one-line warning naming the dead path and the fallback. Verified by `test/cwd-fallback.test.ts`. Nothing to do.
- **A timed-out or throttled reviewer gets one retry with a fresh budget.** On larger diffs the verify gate's Standards and Spec reviewers kept running out of their 10 minutes while the checks passed, so every round came back not verified and the work stayed unreviewed. Each such reviewer is now launched once more; a refused spawn (an agent type a package update removed) is not retried — restarting pi is the fix. Even a round that ends not verified now logs its findings line, with each reviewer that never reported marked by its timeout report, so `/retro` keeps history for runs the reviewers never finished. Verified by `test/verify-gate.test.ts`. Nothing to do.
- **Sessions name themselves after their task, in herdr and on the mesh.** Each typed prompt asks the session's model in the background whether it starts a new task; a new one becomes the session name. A name change, auto or `/name`, relabels the herdr pane and tab and renames the remote-pi mesh agent to a slug of it once the agent is idle, so an orchestrator addresses a session by what you see. A `/name` of your own stops auto-naming for that session. Verified by `test/task-name.test.ts`. Nothing to do.
- **The ➜ line says where the session stands.** The ➜ line no longer carries a bare command: it states the session's status in a few words, then the suggested next step as a command you could send (`PR merged, worktree kept for review — next /retro`). Verified by `test/core-rules.test.ts`. Nothing to do.
- **Retro guards: vendor baseline and stale-install doctor note.** `test/vendor-baseline.json` hashes the third-party files under `vendor/`, so a patch fails the tests until THIRD-PARTY.md records it and the baseline is regenerated with `UPDATE_VENDOR_BASELINE=1`. `/pibbi doctor` names a git-installed Pibbi that is behind its upstream (run `pi update --extensions`) or carries local edits; the lockfile Pi's install rewrites is ignored. Verified by `test/provider-agnostic.test.ts` and `test/host-setup.test.ts`. Nothing to do.
- **`/shippediduda auto` keeps the worktree.** Auto now ends at the squash-merge, closed issues and the pulled main checkout; the worktree, its branch and its dev servers stay, so `/retro` can read the session first. A new `cleanup` mode (`/shippediduda cleanup #N`) removes them for a merged PR, keeping a worktree with uncommitted changes or unmerged commits. Verified by `test/prompts.test.ts`. Nothing to do.
- **Hand-kept skill lists are tested.** A new `test/provider-agnostic.test.ts` case checks that THIRD-PARTY.md's list of Pibbi's own skills matches `PIBBI_SKILLS`, and that the README's skill totals and suite rows match the skills on disk. It caught `spin-up-local` and `stop-local` missing from both lists (so the Claude-free check skipped them) and a wrong README total, all fixed. `CHANGELOG.md` merges with git's union driver, so parallel PRs adding bullets no longer conflict. A repo `AGENTS.md` asks every change to fix the claims it makes stale, the most repeated reviewer finding. Verified by `test/provider-agnostic.test.ts`. Nothing to do.
- **`/shippediduda` waits for the review bot and fixes only real findings.** When a repo's docs describe a review bot that posts outside the required checks, green CI no longer ships the PR: shippediduda waits for that bot's review of the head commit (requesting one the documented way when missing), and `auto` refuses to merge until it covers the head. Review findings each get a verdict against the code: real ones are fixed without asking, wrong ones get a reply with the evidence and no code change, and the report lists the dismissed ones. Verified by `test/prompts.test.ts`. Nothing to do.
- **New `/hr-nilson` skill orchestrates your other sessions.** Run it in one session and it roll-calls every remote-pi peer, ties each to a GitHub issue (a kid without one creates it or defends why none is needed), keeps a ledger at `~/.pi/agent/hr-nilson/ledger.md`, answers questions against the issue and comments every decision on it, relays decisions only you can make in one batched card, and nudges each kid until its goal is confirmed done. Peers need nothing set up: the roll-call message tells them to report to hr-nilson. Verified by `test/prompts.test.ts` and `smoke.ts`. Nothing to do.
- **LSP queries wait for the project to load.** Definition, references, hover, symbols and rename wait until the language server has ended its work-done progress (up to two minutes), so the first query of a session no longer gets a partial answer such as only the definition as the sole reference. The TypeScript profile turns the syntax server off for both `typescript-language-server` (initialization options) and `vtsls` (a new per-profile `settings` object that answers the server's `workspace/configuration` requests). A query stops waiting when the server dies or the tool call is cancelled. Verified by `test/lsp-ready.test.ts`. Nothing to do.
- **Explore asks the language server for types and callers.** Explore gets `lsp_definition`, `lsp_references`, `lsp_hover` and `lsp_symbols` for types, outlines and callers in large C#/TypeScript code; grep stays first for definitions, usages and strings, and confirms any LSP reference list. pi-lsp now shares its servers across the sessions of one process, so a subagent reuses the main session's warm server (a cold Roslyn takes a minute or more and returns partial references meanwhile); the last session to close stops them. Verified by `test/lsp-pool.test.ts`. Nothing to do.
- **`context7-mcp` skill removed.** Pibbi ships the Context7 MCP server and the Researcher calls it directly; the slash-only skill only restated the server's own tool descriptions.
- **Human-steps rule covers relabelling.** A `ready-for-agent` issue that turns human-only moves to `ready-for-human` with a comment on why, matching the triage skill. Users no longer need their own AGENTS.md line for it, which used to switch the rule off through its `ready-for-human` marker. Verified by `test/core-rules.test.ts`.
- **Slash-only skills are named after the skill index.** Pi leaves `disable-model-invocation` skills out of `<available_skills>`, so rules citing `/shippediduda`, `/grill-me` or `/to-spec` pointed at nothing the model could see. Slim now adds one line after the index naming them (hidden skills stay out). Verified by `test/slim-compose.test.ts`.
- **`enable_tools` offers only lazy groups.** Its description and snippet used to list `lsp` and `dbg` too, which are already active; the `group` schema still accepts every group, since a host may make one lazy mid-session. Verified by `test/slim-compose.test.ts`.
- **Main-thread rule: web and long docs go to the Researcher.** Quick library API lookups for code main writes stay in main, matching the repos that say to delegate only long pages.
- **Core rules shed two lines.** The user-input rule's card-contents line repeated the `ask_user_question` description, and the rebuild-a-local-binary-after-merge line only fits repos that install one; it belongs in that repo's or the user's own `AGENTS.md`. Frees room under the 4 KB rule budget.

### Fixes

- **`verify_gate` re-called with nothing new names the round it reused.** After a round whose findings were all dismissed, calling `verify_gate` again said `no changes on this branch to verify`, which read as if the gate saw an empty branch. A ship that already ran round N now says `verify-gate: no new changes since round N; checks reused — passed.`; the old wording stays for a branch empty against its fork point. Closes #206. Verified by `test/verify-gate.test.ts`.
- **Vendor refresh recipes keep `package-lock.json` tab-indented.** npm 11 rewrites the lockfile with two spaces, so the pi-starship re-vendor in #253 churned all of it for one bumped dependency. The pi-starship and rpiv-ask-user-question recipes in `THIRD-PARTY.md` now put the tabs back right after `npm install`; they keep npm because `bun install` writes `bun.lock` and leaves `package-lock.json` stale. Closes #254. Verified by `test/package-lock.test.ts`, shown to fail on the old recipes. Nothing to do.
- **Smoke's "Extension Updates" check no longer fails now and then.** The update-path check killed only script(1), which starts Pi in a session of its own, so the first launch's Pi kept running and could save its settings again after the check rewound the recorded changelog version; the second launch then saw the version already recorded and drew no update block (about 1 run in 40 under load). The launch helper now kills Pi's own process group and returns only once Pi is gone, and the second launch waits for the new version on disk as well as the block. Closes #198. Verified by `test/interactive-launch.test.ts`.
- **Agent's `schedule` parameter says the job dies with the session.** pi-subagents keeps scheduled timers inside the running session, yet agents told users a scheduled job would still fire after the session was deleted. Slim now describes `schedule` as session-scoped, points to a `systemd-run --user` timer running `pi -p` for jobs that must outlive it, and keeps the accepted formats its 160-character clip used to cut. Verified by `test/slim-compose.test.ts`.
- **`friction-summary.ts --help` prints usage.** An argument starting with `-` was taken as a session id, so `--help` printed an empty summary for session `--help`. It now prints the usage line and exits 2. Verified by `test/friction-summary.test.ts`.
- **A session name another extension sets no longer counts as your `/name`.** Task naming took every name it had not set itself for a `/name`: Jobbi's project extension names each new session after its git branch, so every Jobbi session stopped auto-naming for good and relabelled its herdr tab and pane `main`, overwriting a `herdr tab create --label`. Pi runs `/name` before any extension event sees the prompt, so a `/name` is now recognised by the editor text at the submitting keypress; any other foreign name leaves auto-naming on and leaves herdr alone. Sessions already marked manual by the bug stay so. Verified by `test/task-name.test.ts`. Nothing to do.
- **Mesh messages reach a busy Pi agent after its next tool call.** remote-pi held every incoming `agent_send` message until the receiving agent's run ended, so an agent running a long implement-and-ship turn saw none of its peers' replies until it stopped, even across `sleep` calls. In Jobbi #2392 that made an implementer ask daddy the same question four times. Pibbi now patches its vendored remote-pi (R4 in `THIRD-PARTY.md`) to steer them into the run, and the agent-network skill says when a message arrives. Closes #211. Verified by `test/remote-pi.test.ts` and a two-peer repro: a reply sent during a looping peer's second `sleep 30` reached it after that call, not after the run.
- **LSP type errors now match the repo's `tsc` under vtsls.** vtsls ran its bundled TypeScript (5.9) instead of the workspace's, so on a TypeScript 6 repo it flagged `NodeListOf … [Symbol.iterator]()` errors `tsc` accepts. The `typescript` profile's default settings add `vtsls.autoUseWorkspaceTsdk`, and the client pushes a profile's settings with `workspace/didChangeConfiguration` after `initialized`, since vtsls applies that one only when pushed. Part of #202. Verified by `test/lsp-ready.test.ts` and a vtsls run on Jobbi's `review-form.component.spec.ts` (errors before, none after).
- **Spec review checks behaviour a change keeps from before.** SpecReviewer and CombinedReviewer passed a change that sent new per-field data through an old name-level dedup, which dropped fields the spec asked for; only the CI review caught it. Their briefs now check kept behaviour (dedup, collapsing, filtering) against the spec's wording.
- **`/shippediduda` CI waits survive the harness's tool-call limit.** Step 8.1 ran `gh pr checks --watch` as one foreground call of up to 30 minutes, which the harness aborted. The watch now runs detached and writes its exit code to a file, and the agent checks in on it in calls of at most 5 minutes.
- **`/remote-pi` commands work after a subagent ran.** Every in-process subagent reused remote-pi's module and left it holding the subagent's disposed `pi`, so the next `/remote-pi` command (usually Pibbi's automatic `/remote-pi rename`) failed with "This extension ctx is stale…". The subagent's turns also reached the phone as the main session's, and its shutdown closed the main session's mesh and relay. Pibbi now vendors remote-pi 0.7.0 into `vendor/remote-pi/` with three patches (in `THIRD-PARTY.md`): the session with the UI owns remote-pi and only its events reach the relay, only its shutdown tears down, and notices tolerate a stale `pi`. They go once upstream jacobaraujo7/remote_pi#363 ships. Closes #174. Verified by `test/remote-pi.test.ts` and `smoke.ts`.
  - **Moving over:** if you ran `/remote-pi install` from Pibbi's bundled copy, its service and `~/.local/bin/remote-pi` link point into the removed `node_modules/remote-pi/`: run `/remote-pi install` again. A separate `remote-pi` package in `settings.json` can load first and shadow the patched copy; `/pibbi doctor` reports it as a twin to remove.
- **The context budget gauge turns yellow and red again.** pi-starship strips the escape codes from every extension status, so `ctx-budget` always drew in the module style. New patch P4 turns a status's first truecolor or 256-colour foreground into its style, unless `[extension_status.styles]` styles that key. Verified by `test/starship.test.ts`.

## [3.9.0] - 2026-12-09

### Changes

- **The ask card opens with the free-text editor live.** The first row of every question is now `Type something.` — preselected, numbered 1, and accepting input from the first keystroke, so dictating a custom answer needs no navigation. Authored options are rows 2 and up (their digit hotkeys and multi-select checkbox mapping shifted with them, converted through `optionIndexOfRow` rather than assumed offsets), the multi-select `Next` sentinel still trails, previews still hang under their options, and the RPC fallback lists the free-text row first and reads replies as line indexes. Re-entering a custom-answered question restores the draft live; an option-answered one lands on that option. Verified by `test/ask-user.test.ts`.
- **The active role shows in the footer.** A dim status (`pibbi-role`) left of the fill names the role the session runs under — at session start, on every run and right after a `/pibbi role` switch, in every role including the shipped default. Headless sessions (subagents, workflows) get none. Verified by `test/role.test.ts`.

### Fixes

- **The automatic slim-sync fix is silent.** When upstream text drifts and a dev checkout starts `scripts/slim-sync` in the background at session start, slim no longer announces it — the fix is automatic, so the session's first look at the transcript is not slim's bookkeeping. It still notifies when it cannot act: a plain package install, a retry that stayed dirty past the 6-hour cooldown, or a fix that fails to start. Verified by the existing slim tests.

## [3.8.0] - 2026-12-09

### Changes

- **`/pibbi onboard` asks the role first.** The first question is who this machine is for: every known role — the shipped `developer` and `designer` presets plus the settings-defined ones — with a pick making the same write as `/pibbi role` (switches the session, saves `pibbi.role`). The model-profile question follows. A role already set in settings is reported, never asked again; a skipped one leaves the default active; both steps share the skip / "never ask again" / `--again` rules, and one run's two declines both survive in `pibbi.onboard.declined`. Verified by `test/onboard.test.ts`.

## [3.7.0] - 2026-12-08

### Changes

- **One ship skill, one trigger.** `/shippediduda [green|auto|draft] [#PR] [extra guidance]` ships in `engineering/`, generalized from Jobbi's repo-local skill: mode table, invocation-authorizes scope (deployment stays unauthorized), explicit staging, the branch rule, the verify gate (`verify_gate` where the harness provides it), issue matching and tracker curation, conventional commits, merging the default branch instead of rebasing, a dense PR body, the bounded green loop with the four comment places and GraphQL thread resolution, the merge gate on one head SHA, squash with `--match-head-commit`, issue closing, the fast-forwarded main checkout, worktree removal and the full report. Green is generic: all GitHub checks green plus — only when feedback exists — zero unresolved threads and no `CHANGES_REQUESTED`; a zero-feedback PR ships straight after its checks. Loop bounds: the 3rd failed round on one cause or the 6th overall is a named blocker. Deliberately absent: PR labels, any review-bot contract (a repo's bot is a required check the CI wait covers), configure mode, repo config, hardcoded owner/repo (derived from the origin remote), generated-path special cases and design machinery. `autoship` is deleted outright; its README and gate mentions now point at `/shippediduda`. Closes #137. Verified by `test/prompts.test.ts`. Nothing to do.
- **spin-up-local and stop-local ship as engineering skills.** Running the current branch locally for the user to test (deps, backends, frontend) and tearing that run down, keeping data, are vendored from the personal copies; each defers to a repo's own skill of the same name. The productivity and engineering skill READMEs and the root README's suite table list the shipped-but-unlisted `catch`, `spec-branch` and `auto-handoff` alongside them. Closes #136. Verified by `test/prompts.test.ts`.
- **Bare `/name` skill commands are on by default.** A fresh install gets them without editing settings: the host-setup defaults now write `enableSkillCommands: true` into machines that have no opinion, and `pibbi-setup` writes the key only when you explicitly toggle the commands off (then it writes `false` — a host's own value is never overwritten). The runtime gate is untouched: unset means on, and an explicit `false` still keeps bare `/name` commands and their argument hints out of autocomplete. Closes #135. Verified by `test/host-setup.test.ts` and `test/skill-commands.test.ts`.

## [3.6.0] - 2026-12-08

### Changes

- **One review round per task, ship included.** `verify_gate` no longer starts a fresh review round when `/verify` already reviewed the task: the ship runs the checks only. A round that ends not verified (no check configured, say) keeps the review round spent once its reviewers reported, so a repo without a check is no longer re-reviewed every other round. Closes #112. Verified by `test/verify-gate.test.ts`. Nothing to do.

### Fixes

- **The check-failure cap counts per repo.** A `verify_gate` ship in one repo reset every repo's failing-round count, so another repo's failing `task_done` check could dodge the 3-round cap. Each repo now keeps its own count. Verified by `test/verify-gate.test.ts`. Nothing to do.
- **A fork point's `proveItWorks` survives when it has no check.** `verify_gate` fell back to the task-start or working-tree config and dropped the fork point's skill, so a branch could remove it. Verified by `test/verify-gate.test.ts`. Nothing to do.

## [3.5.3] - 2026-12-08

### Fixes

- **The verify gate asks for a restart when Pibbi was updated under the session.** pi-subagents reads the agent definitions from disk before each launch, but the gate's reviewer names were loaded at session start, so after an update that renamed reviewers every `verify_gate` and `/verify` round failed with "Unknown or disabled agent type" and counted as findings, spending the review round. Such a round is now not verified, says "Pibbi was updated under this session; restart pi", and leaves the review round for after the restart. Closes #114. Verified by `test/verify-gate.test.ts`. Nothing to do.

## [3.5.2] - 2026-12-08

### Fixes

- **The verify gate no longer reviews pi's own package installs.** A task that `cd`s into a package checkout under `<agent dir>/git` (to run `pi update`, say) had that checkout tracked as the task's work. The update then counted as a change, and the repo's check ran there without its dev dependencies, failing every round (`TS2688: Cannot find type definition file for 'node'`) with nothing to fix. Repos under `<agent dir>/git` and a project's `.pi/git` are now never tracked, including when the agent dir is a symlink (stowed dotfiles) or `PI_CODING_AGENT_DIR` starts with `~`. Verified by `test/verify-gate.test.ts`. Nothing to do.

## [3.5.1] - 2026-12-08

### Fixes

- **An inline ask card may use nearly the full terminal height.** The card's cap was 70% of the terminal's rows, so tall cards started scrolling with a third of the screen left over. It is now the terminal height less 6 rows for the rest of Pi's dock (status line, widgets, footer), still at least 12. On a 24-row terminal that is 18 rows instead of 16; on 50 rows, 44 instead of 35. Short cards stay short. Closes #119. Verified by `test/ask-user.test.ts`. Nothing to do.

## [3.5.0] - 2026-12-08

### Improvements

- **One review per ticket or spec, not per `task_done`.** `task_done` now runs only the repo's check. The LLM reviewers run once, when the whole ticket or spec is done: on `verify_gate` (autoship, PR flows) or `/verify`. `/implement-spec` implementers no longer run their own reviewer, and the spec's single review is `verify_gate` on the integration branch, in place of the skill's `code-review` step. Nothing to do.
- **Checks stay out of the context.** A passing check adds only its status line to the gate report. A failing one adds its last 1500 characters plus the path of a log file holding the full output, instead of the last 4000 characters every time. Verified by `test/verify-gate.test.ts`.

## [3.4.0] - 2026-12-08

### Improvements

- **Ask card questions come in paragraphs.** The `question` field's description now tells the agent to write one paragraph per idea, split by a blank line, never one block. The card already rendered line breaks, but agents wrote the background, choices and ask as a single wall of text. Verified by `test/core-rules.test.ts`. Nothing to do.

## [3.3.4] - 2026-12-08

### Fixes

- **An option taller than the ask card can now be read to its bottom.** When the focused option's description and preview don't fit in the card, ↑/↓ scroll through it half a window at a time, and focus moves on once its edge is in view. Before, the arrows only moved between options, so the bottom of a tall preview could never be scrolled into view (#118). Verified by `test/ask-user.test.ts`. Nothing to do.

## [3.3.3] - 2026-12-08

### Improvements

- **An ask card's question is no longer bold.** The question now carries its full background, so a long body set in bold was hard to read. It renders in normal weight, and the focused option and the active tab keep their accent. Verified by `test/ask-user.test.ts`. Nothing to do.

## [3.3.2] - 2026-12-08

### Improvements

- **The ➜ line only suggests the agent's next step.** It was "next action (who does what)", so replies ended in chores for the user ("You do the #2452 ops steps, then…", "Restart Pi"). Now ➜ is a command the user could send back (`Kickoff #1234`, `/to-spec`, `Merge the PR`), never a task for the user; with no such step there is no ➜. To stay under the 4 KB rule budget, a few other lines are reworded more tightly, with no change in meaning. Verified by `test/core-rules.test.ts`. Nothing to do.

## [3.3.1] - 2026-12-08

### Improvements

- **Every ask card is headed `Q<n>`, never a title.** The tab bar reads `Q1 · Q2 · … · Submit` on every ask call, not only grilling rounds; the question text names the topic. The `pibbi_user_input` rule, the `ask_user_question` description and its `header` field say so. Short chips keep the tab bar to one row, leaving the card's rows for options. Verified by `test/core-rules.test.ts`. Nothing to do.

## [3.3.0] - 2026-12-08

### New Features

- **`/implement-spec` inside herdr offers subagents or a new window.** Inside herdr (`HERDR_ENV=1`) it asks once, unless the arguments say `subagents` or `window`. _Subagents_ keeps the 3.2.0 flow: this session owns the spec and runs each ticket in a subagent. _New window_ opens a herdr workspace `spec #<n> <slug>` with an `owner` tab running `/implement-spec <n> owner`, or focuses that workspace if it already exists. The owner opens one tab `#<t> <slug>` per ready ticket (at most six), each running `/implement <t>`, which reports back to the owner when done. The owner reviews and merges each ticket, closes its tab and opens the tickets it unblocked. `auto-handoff` asks the same question before an `/implement-spec` handoff in herdr when a user is present, and _New window_ launches from the planning session without handing off. Outside herdr nothing changes. Verified by `test/prompts.test.ts`. Nothing to do.

## [3.2.0] - 2026-12-08

### Improvements

- **`/implement-spec` runs every ticket in a subagent it owns.** Each ticket goes to one fresh background `general-purpose` subagent with no model override, a twin of the session, never a herdr tab or new session. The session tracks the frontier, answers and reviews implementers, gets their work merged and writes no ticket code itself. Implementers may run their own Explore, Researcher, Diagnoser and reviewer subagents. The `pibbi_main_thread_writes` rule lets general-purpose subagents take `/implement-spec` tickets. `/to-tickets` self-lint adds a fifth check: every ticket is self-sufficient for one fresh subagent. `/implement` says outright that the main thread writes the ticket's code. Verified by `test/prompts.test.ts` and `test/core-rules.test.ts`. Nothing to do.

## [3.1.0] - 2026-12-08

### New Features

- **Ask-user cards show everything needed to decide.** Every option shows its description, focused or not, on single- and multi-select cards, and multi-select labels wrap instead of ending in `…`. Every option's preview renders in full in its own box under its description, at the card's width; the focused-option side pane, the 15–20-row preview cap and the 10-row option window are gone. The card grows to fit its content (still one height for the round) and scrolls only when taller than the terminal, keeping the focused option in view under the question. Verified by `test/ask-user.test.ts`. Nothing to do.
- **Up to 12 questions per ask call, no length caps.** `ask_user_question` takes 1–12 questions (was 4; options stay 2–4), and `header` and `label` have no length limit. The tab bar wraps between tabs so every header shows in full. Verified by `test/ask-user.test.ts` (12 accepted, 13 rejected, long header and label accepted, wrapped tab bar). Nothing to do.
- **Grilling rounds live only in the ask-user tool.** `grilling` asks each round as cards, never in the message: header `Q<n>`, the question title and full body as the question, the recommended answer first with its reasoning as the description, each other choice in full; up to 12 per call, a bigger frontier continuing in the next call. The `pibbi_user_input` rule and the `ask_user_question` description now put background, choices and reasoning in the cards' question text and option descriptions, for every ask call; the message may be empty. This replaces 3.0.1's "full round in the message first". `catch` follows suit. Nothing to do.

## [3.0.3] - 2026-12-08

### Fixes

- **A final reply's bottom line shows the green ✔, not the blue progress-note icon.** A sitrep that opens with an unmarked bottom line ("Yes, we're done.") and carries status marks below rendered that line like a progress note: blue ⓘ, blue text. The bottom line now renders as a ✔ line (green icon, bold first sentence); a reply with no marks still gets the blue icon. While a reply streams, its lead stays blue until the first mark arrives. Verified by `test/status-icons.test.ts`. Nothing to do.

## [3.0.2] - 2026-12-08

### Fixes

- **A scripted pi run no longer changes your default model.** `last-model` saved every model selection as `defaultProvider`/`defaultModel`, including an RPC `set_model` or a `pi -p --model` run. So a probe against a stub provider that forgot `PI_CODING_AGENT_DIR` set the user's default to `pibbi-smoke/stub` (#115). It now saves only selections made in the interactive TUI (`ctx.mode === "tui"`). Verified by `test/last-model.test.ts`. Nothing to do.

## [3.0.1] - 2026-12-07

### Fixes

- **Grilling rounds keep their explanations when asked through the ask-user tool.** Short question cards had been replacing the round's background, choices and reasoning. `grilling` now writes the full round in the message first, then puts it in the tool as one card per question (header `Q<n>`, recommended option first, four per call). The `pibbi_user_input` rule and the `ask_user_question` description say cards never cut context: background, choices and reasoning go above the call in full sentences, explicitly exempt from sitrep style. Nothing to do.

## [3.0.0] - 2026-12-07

### New Features

- **Breaking:** **The verify gate runs the repo's check command before any reviewer.** Set `pibbi.verifyGate.check` in the repo's `.pi/settings.json` (e.g. `"npm run typecheck && npm test"`); it runs first on `task_done`, `/verify` and `verify_gate`, with the changed code files (no deletions, no docs) as its arguments `"$@"`, which it may ignore. A failing check launches no reviewer: its output goes back to the agent, which must fix it (it cannot be dismissed) until 3 rounds have failed it. A check past 10 minutes is killed and the round is not verified. The command is read when the task starts, so edits made during the task do not change it; `verify_gate` reads it as committed at the branch's fork point, so a branch cannot weaken its own check. **What to do:** add a `check` to each repo; without one the reviewers still run but every round ends "not verified, no checks configured". A repo that ignores `.pi/` can commit just this file with `.pi/*` plus `!.pi/settings.json` in `.gitignore`, as Pibbi now does (its check is `bun run typecheck && bun run test`). A docs-only change runs no check and can still pass; one that only deletes code runs it with no arguments.
- **Prove it works on `verify_gate`.** Name a skill in `pibbi.verifyGate.proveItWorks` (e.g. one that builds the app, starts it and screenshots the changed page). Every `verify_gate` round whose check ran and passed then has one agent follow that skill against the real build, beside the reviewers, and end with its evidence (commands run, output, screenshot paths) and `VERDICT: PASS` or `VERDICT: FAIL`. Anything but PASS, including a missing verdict line, is a failing check: it cannot be dismissed and counts toward the 3-round cap. Past 10 minutes it is not verified. `task_done` and `/verify` never run it; unset, it is skipped silently. Verified by `test/verify-gate.test.ts` (configured, unconfigured, failing check, FAIL loop and cap, timeout, missing verdict; verdict parsing table).
- **Reviewer findings are logged, and `/retro` turns repeats into checks.** Every verify-gate round whose reviewers found problems (from `task_done`, `/verify` or `verify_gate`) adds a `findings` line to `pibbi-stats.jsonl`, named after the repo (its origin remote's name, else the main worktree's folder, so worktrees group together), listing each finding's reviewer and short text (the `<file>:<line> — <short text>` line; at most 20, each cut to 200 characters). `/retro` now reads those lines, groups findings repeated across gate runs and proposes a deterministic check (lint rule, test or script) for each group instead of a new prose rule; `/skill:retro` alone skips that step. Check failures are not logged as findings. Verified by `test/verify-gate.test.ts` (findings parsing table; logged with repo and reviewer from all three entry points; nothing logged when clean or a check failed) and `test/usage-stats.test.ts` (recorded, capped, malformed dropped).
- **The stats log now holds some content.** It promised "never content"; the finding texts above are the one exception. They stay in the local file and are never sent anywhere. Nothing to do; the README's Usage stats section and the stats extension's header say so.

### Improvements

- **Modes are `on` and `off`.** `light` reads as `on`, and `full` as `on` with the full review on every `task_done`; nothing to change. With `off`, `task_done` skips the gate and `/verify` now still runs it (before, only `/verify full` did).
- `quickTest` and `.pi/verify-gate.json` `{"command"}` still work as the check, with a deprecation note in the report; move them to `check` (`quickTest` took the files appended: write `"$@"` yourself). `.pi/verify-gate.json` is now read when the task starts and receives the files too.
- **The diff's size picks the reviewers.** Under 50 changed lines in at most 2 code files (docs and lockfiles not counted) gets one `CombinedReviewer` (standards and spec; it runs nothing). Anything larger gets `StandardsReviewer` (bugs, callers, coding standards, skipping what tooling enforces) and `SpecReviewer` (the spec only, quoting the spec line behind each finding) in parallel; their reports are posted side by side, unmerged. `verify_gate` sizes over the whole branch diff instead of always running the full set, and no longer launches the Verifier. Mode `full` and `/verify full` force the two reviewers. Reviewer timeout is 10 minutes. Nothing to do.
- **One review round per task.** After the reviewers report, the agent fixes or dismisses each finding with a reason and calls `task_done` (or `verify_gate`) again; that round and later ones re-run only the check. Each `verify_gate` ship reviews the whole branch with a round of its own, even after `task_done` spent one. A failing check still loops back until 3 rounds have failed it and then goes to you with its output. Before, light-mode findings went straight to you and full mode reviewed twice. Nothing to do.
- **Review happens only in the gate.** The "Main thread writes" core rule no longer tells the agent to launch reviewers after code changes; it says to run the repo's checks while working, and the verify gate reviews at `task_done` and ship. Autoship no longer runs the repo's checks before `verify_gate`, which now runs them; without `verify_gate` it still runs them itself. Nothing to do; `test/core-rules.test.ts` pins the new line and that the old one is gone.
- **Breaking:** **Agents renamed:** `LightReviewer` is now `CombinedReviewer` and `CorrectnessReviewer` is now `StandardsReviewer`; `SpecReviewer` checks the spec only and no longer loads the `code-review` skill. Reviewers no longer triage with `jev`, and list each finding as `- <file>:<line> — <short text>`. **What to do:** if you launch these agents yourself, use the new names.
- **Breaking:** **The Verifier agent is gone.** Its definition and every gate path that launched it are deleted; the repo's check command and the prove-it-works stage replace it. **What to do:** if you launched `Verifier` yourself, run the repo's checks directly or use `general-purpose`.

Verified by `test/verify-gate.test.ts` (check before reviewers on all three entry points, failing check blocks reviewers and cannot be dismissed, file arguments, task-start capture, missing config, legacy keys, modes, timeout, docs-only, deletion-only, a not verified round freeing the review round, `verify_gate` taking the check from the fork point and reviewing each ship once; size-rule, next-step, check-description, prompt and report tables, small vs large diffs, reviewer prompts, findings per reviewer, checks-only follow-ups, dismissal, check-failure cap, `verify_gate` over the branch diff).

## [2.22.0] - 2026-12-07

### Changes

- **Every skill answers to a bare `/name`.** A new `skill-commands` extension registers each loaded skill — Pibbi's, the repo's and your own — as a `/name` command that runs exactly what `/skill:name` does, arguments included, with the skill's description in autocomplete; typed mid-run it queues as a follow-up, in typed order, and during compaction it runs once Pi is idle. Names Pi's built-in commands hold are skipped, and `pi -p "/tdd foo"` and RPC prompts, steers and follow-ups work. The argument hint above the editor now covers `/name` and `/skill:name`: a skill's `argument-hint` frontmatter, else `[context]`. With `enableSkillCommands: false` the bare names stay out of autocomplete but still work when typed. A name a prompt template or another command holds stays theirs, a skill the active role drops gets the usual `/skill:` note, and the system prompt is unchanged. The 41 thin prompt wrappers in `prompts/` are gone; `/implement`, `/implement-spec`, `/to-spec` and `/to-tickets` stay as templates because they add Pibbi's own steps. A repo can delete its own thin wrappers too. Verified by `test/skill-commands.test.ts`.

## [2.21.0] - 2026-12-07

### New Features

- `/spec-n-ticket [context]` runs `/to-spec`, then `/to-tickets` on the spec it just published, in one command. The editor review stays: _Cancel_ stops before any tickets. Both commands still work alone and are unchanged. Nothing to do; `test/prompts.test.ts` pins the order, the Cancel stop, the single arguments slot and that the chain copies neither template; the smoke check reads the chain from the template itself.

## [2.20.0] - 2026-12-07

### Changes

- **Long sessions compact at 150k instead of being nudged to hand off.** The context nudge no longer tells the agent to hand off at 150k and 175k; it compacts at 150k (was 250k) once a run settles, with pi-vcc as the compactor. The footer gauge turns yellow at 100k and red at 125k (was 150k and 175k). Handing off is now only for the move from planning to implementation: the `auto-handoff` skill runs once `/to-tickets` has published tickets, kicked off with `/implement` or `/implement-spec`. `/marathon` now only skips threshold compaction. Nothing to do. Verified by `test/context-nudge.test.ts`.

## [2.19.3] - 2026-12-07

### Changes

- **Pibbi stands alone from Clibbi.** Comments no longer describe Pibbi code as mirroring Clibbi, and Clibbi no longer runs a parity check against Pibbi's rules, so the two setups may diverge. Nothing to do.

## [2.19.2] - 2026-12-07

### Fixes

- **The ask-user rule offers `/grill-me` instead of `/skill:grill-me`.** Pibbi ships `grill-me` as a prompt, so `/grill-me` works whether or not skill commands are enabled; `/skill:grill-me` failed with `enableSkillCommands: false`. Nothing to do.
- **Docs and tests no longer name work projects.** The 2.0 spec and two tests used employer repo and host names as examples; they now use neutral ones. Nothing to do.

## [2.19.1] - 2026-12-06

### Fixes

- **The verify gate no longer misses an edit made in the same second git last wrote the index.** Its working-tree snapshot copied the index into a throwaway file with a fresh mtime, which hid git's "racy" check: a same-size edit in that second kept its old content, the gate saw no change and passed without launching a reviewer. The copy now keeps the real index's mtime. Nothing to do. Verified by a new `test/verify-gate.test.ts` case that fakes the racy timing with fixed mtimes; it also fixes the once-flaky "verify_gate and /verify full launch the full set" test.

## [2.19.0] - 2026-12-06

### Fixes

- **The doctor's extension check no longer runs extensions inside your session.** The startup check and `/pibbi doctor` used to load every global extension a second time inside the live pi (their timers, child processes and file writes included). A separate offline pi process from the agent dir now loads them, packages included, and is killed with its whole process group after 30 seconds. Nothing to do. Verified by `test/doctor.test.ts` (stub `pi` and `systemctl` on PATH, startup hookup).
- **`/pibbi doctor` refreshes the startup check's daily cache**, so a problem you fixed stops warning at the next start.
- **New doctor finding: a disabled core rule nobody states.** A rule in `pibbi.coreRules.disabled` that the global `AGENTS.md` does not state (same marker check as the dedup) reaches no session; `/pibbi doctor` names it and the startup warning counts it. **Action:** restate the rule in `~/.pi/agent/AGENTS.md` or remove it from the disabled list. Verified by `test/core-rules.test.ts` and `test/doctor.test.ts`.
- **A timed-out quickTest or fixed gate leaves no processes behind.** The command runs in its own process group and the timeout kills the whole group, not just `bash`. Deleted files no longer reach `quickTest` as arguments; a deletion-only diff is still reviewed. Verified by `test/verify-gate.test.ts`.
- **`/pibbi prune` lists every planned deletion by path**, grouped by rule, and never plans sessions of any existing git worktree, main checkouts included (they used to age out). Verified by `test/prune.test.ts`.
- **Usage stats count only handoffs that proceeded**, not refused `handoff_session` calls. Verified by `test/usage-stats.test.ts` and `test/handoff.test.ts`.
- The `SubagentWorkflow` tool description no longer points at pi-subagents' `workflow-authoring` skill file.

## [2.18.0] - 2026-12-06

### New Features

- **Doctor startup check.** An interactive pi start now runs a cheap doctor check in the background and shows one warning line when it finds failed user systemd units named `pi-*`, extensions that fail to load, skill collisions or broken skill links, or a pi version outside Pibbi's tested range (`^1.7.0`). It never delays startup, and its result is cached for the day in `~/.pi/agent/pibbi-startup-check.json`, so later starts that day probe nothing. `/pibbi doctor` lists the same findings in detail. Extension loading is checked through pi's own loader for the agent dir's `extensions/` and `settings.extensions`; project extensions are skipped. Nothing to do. Verified by `npm test` (one warning line per problem type, silence on a clean state, cache reuse on a second same-day start) and `npm run smoke`.

## [2.17.0] - 2026-12-06

### Changes

- **The verify gate reviews light by default, full on ship.** `task_done` with a diff now launches one combined `LightReviewer` subagent (new agent definition, no model pin) that checks correctness and spec in one pass: 1 round, 5-minute timeout, no Verifier. Problems found hand over to you instead of looping. Full review (Verifier, CorrectnessReviewer, SpecReviewer in parallel, up to 2 rounds, 10-minute timeout) runs on the ship path: the `verify_gate` tool and `/verify full`. The diff-size tiering (`SMALL_DIFF_LINES`) is gone. A repo's `.pi/settings.json` sets `pibbi.verifyGate.mode` (`light`, `full` or `off`; `/verify` runs it) and an optional `pibbi.verifyGate.quickTest` command the light review runs first on the changed code files, capped at 3 minutes (past that: not verified). A `task_done` skipped by `mode: off` records `gate off` in usage stats. **Action:** set `mode: full` in repos that want the old every-task full review. Verified by `test/verify-gate.test.ts` (gate driven through a fake host with real git) and `npm run smoke`.

## [2.16.0] - 2026-12-06

### Changes

- **`/pibbi stats` looks back 60 days and shows last-used dates.** The default window grows from 14 to 60 days. Every skill, tool and command now shows its last-used date over the whole stats file (`never` if unused; never-used and oldest first), and gate verdict and `task_done` counts are also listed per session as the outcome proxy. The command only reports: it never deletes, hides or rewrites anything. Verified by `npm test` (new tests: the 60-day default, last-used dates, per-session outcomes, and that the stats file and its directory are untouched) and `npm run smoke`.

## [2.15.0] - 2026-12-06

### Features

- **`/to-tickets` self-lints its breakdown before publishing.** Before publishing it checks that every ticket has acceptance criteria, blocking edges reference real tickets and are acyclic, every user story in the spec is covered by some ticket, and no ticket is obviously larger than one context window; it fixes failures itself (adds or splits tickets, repairs edges) without asking. Nothing to do. Verified by `test/prompts.test.ts`.

### Changes

- **`/to-spec` and `/to-tickets` keep drafts out of the feed; `/to-tickets` publishes without asking.** `/to-spec` still opens the spec in your editor with Publish / Edit again / Cancel, but no reply prints the spec body; the final reply gives title and link. When `/to-tickets` breaks down a published spec, it skips the breakdown quiz and the editor and publishes straight away, since the spec is where you review. Any other source gets a single Publish / Cancel question first. Its final reply lists one line per ticket (title, link, blockers). Nothing to do.

## [2.14.0] - 2026-12-06

### Changes

- **Pibbi is provider-agnostic.** The vendored Anthropic subscription bridge, the account indicator extension and their dependencies (`@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk`, `cc-session-io`) leave the package; that provider is now account-bound config you host yourself (the maintainer's dotfiles carry it as one extension with the account indicator and usage bars). The bridge's shipped profile is gone too: two relay defaults remain, `opencode-go` and `openai`. `/pibbi onboard` no longer probes another harness's binary or login; readiness comes from pi's `auth.json` and key variables only. Pibbi-owned rules, skills, docs and code no longer name that harness or its context file; the verify gate counts only `AGENTS.md`, skills and agent definitions as agent prompts. Vendored Pocock skills are unchanged. **Action:** if you ran the bundled bridge, install it yourself before updating (`pi install npm:pi-claude-bridge`, or a local extension), otherwise its models disappear. Verified by `npm test` (a new test fails if any Pibbi-owned file names the vendor, Pocock snapshot and third-party `vendor/` trees excluded) and `npm run smoke`.

## [2.13.0] - 2026-12-06

### Features

- **Local usage stats and `/pibbi stats [days]`.** Pibbi appends one line per usage event to `pibbi-stats.jsonl` in the agent dir (timestamp, session id, kind, name; no content, no network): tool calls and errors, skill loads, slash commands, compactions, handoffs, verify-gate verdicts, `task_done` outcomes and subagent edit/write counts. `/pibbi stats` prints zero-use skills, tools and commands, top tool errors, verdict counts and sessions where general-purpose subagents made more than 3 writes, over the last 14 days or the days given. Nothing to do; recording starts on update. Verified by `test/usage-stats.test.ts` and `npm run smoke`.

## [2.12.0] - 2026-12-06

### Changes

- **Leaner skill index.** `kickoff` (skill and `/kickoff` prompt), `pibbi-setup` (skill and `/pibbi-setup` prompt), pi-subagents' `workflow-authoring` and pi-starship's `configure-pi-starship` are gone from the index; `scripts/pibbi-setup` itself stays, and `/starship`'s settings chat still works. Exactly one `btw` skill loads, from pi-btw. The workflow tool's description now names the authoring guide's file instead of the skill. Run `scripts/pibbi-setup` directly where you used `/pibbi-setup`.
- **`/pibbi doctor` names skill collisions and broken skill links.** It scans every skill root (user, `~/.agents/skills`, project, `settings.skills`, Pibbi's manifest, and each loaded skill's directory) and reports a skill name found in more than one place, and a dangling symlink inside a skill root. Nothing to do. Verified by `test/doctor.test.ts` and `npm run smoke`.

## [2.11.0] - 2026-12-06

### Features

- **`/pibbi prune` clears session and memory debris, dry run first.** It lists session dirs of folders gone 14+ days (deleted worktrees), child sessions older than 30 days, root sessions older than 90 days, memory recovery snapshots older than a day, and exact-duplicate failure-memory entries; `/pibbi prune --apply` deletes and merges exactly that list. Sessions of live linked worktrees and the current session are never touched. Nothing to do; run the dry run, then `--apply` when the list looks right. Verified by `test/prune.test.ts`.

## [2.10.0] - 2026-12-06

### Improvements

- **The verify gate fires on any `task_done` that left a diff, scaled to it.** No todo plan needed any more; with no diff the gate is skipped silently. Docs-only diffs get only the SpecReviewer, small code diffs (up to `SMALL_DIFF_LINES`, 50 changed lines) only the Verifier, anything larger all three in parallel. At most 2 rounds (was 3) and a 10-minute reviewer timeout (was 15). Each round ends in one verdict: passed, problems found, or not verified, where a timed-out or throttled reviewer is reported as not verified instead of failing or passing; run `/verify` later to review that work. Nothing to do. Verified by `test/verify-gate.test.ts`.

## [2.9.0] - 2026-12-06

### Changes

- **One way to fetch a page.** pi-web-access no longer registers `fetch_content` or `source_check`; `web_fetch` fetches pages, and `web_search`, `get_search_content` and the `web_enable` loader stay. Debugger, LSP, remote and browser tools keep their `enable_tools` groups. Optional: remove `fetch_content` and `source_check` from any `toolGroups` entry in `pibbi-host.json`. Verified by `test/web-access.test.ts` and `npm run smoke`.

## [2.8.0] - 2026-12-06

### Improvements

- **Core rules carry the whole generic global rule set, under 4 KB.** Pibbi's core rules now hold everything a personal global `AGENTS.md` used to repeat: worktrees (the repo's worktree tool, rebuild a local binary after a merge), process waits, ask-user, sitrep output, delegation, one slice per session, smallest change, and a new `human-steps` rule (work only you can do becomes a `ready-for-human` issue). The delegation rule is tighter: general-purpose subagents only make small, fully specified mechanical writes; open reading goes to Explore or Researcher. The whole rendered set stays under 4 KB, and a rule your `AGENTS.md` already states is still skipped. To do: trim your global `AGENTS.md` to personal rules; disable `human-steps` via `pibbi.coreRules.disabled` if you do not want it. Verified by `test/core-rules.test.ts`.

## [2.7.0] - 2026-12-06

### Changes

- **A repo can set where the handoff doc goes.** `pibbi.handoff.path` in the repo's `.pi/settings.json` (e.g. `docs/wip/<branch>/RESUME.md`, `/` in the branch becomes `-`) makes `handoff_session` move the doc there, commit it on the branch and start the new session from it; `pibbi.handoff.kickoff` sets that session's first message (`<doc>` is the path). Repos without it keep the temp doc. The context nudge no longer stands down for a repo's `/<name>-marathon` command or listens for `context:marathon`: one nudge serves every repo. To use it, add the keys to the repo's `.pi/settings.json` and drop any repo-specific handoff extension. Verified by `test/handoff.test.ts` and `test/context-nudge.test.ts`.

## [2.6.4] - 2026-12-06

### Changes

- **Finished subagents and progress notes stack as rows.** A background agent's completion notice is one row per agent (✓/✗, description, status; time, duration and spend in the gutter) instead of a multi-line block; its result and transcript path show when expanded. A progress note (ⓘ) loses the blank lines around it, so it sits between tool rows as densely as they do. Nothing to do. Verified by `test/tool-rows.test.ts`.

## [2.6.3] - 2026-12-06

### Changes

- **Tool rows and progress notes read in their icon's colour.** A tool row's label takes its icon's colour (cyan reads, yellow edits, magenta commands and other tools), and a progress note's paragraph takes the blue of its ⓘ. Replies with status marks keep their colours; tool summaries (`+12/-0`, `22 lines`) are unchanged. Nothing to do. Verified by `test/tool-rows.test.ts`.

## [2.6.2] - 2026-12-06

### Fixes

- **The ask-user card no longer hides the newest transcript rows.** It sits in Pi's editor slot, so the transcript shrinks to fit above it; a second question asked in parallel, or one opened over `/btw`, still stacks as an overlay. Nothing to do.
- **The ask-user card holds one height for the whole round.** Moving between options, onto "Type something." or to another question no longer resizes it: the card reserves the tallest question in any focus state. Nothing to do.
- **Every key hint shows.** The hint row wraps between hints instead of cutting the last ones off with `…`. Nothing to do. Verified by `test/ask-user.test.ts`.

## [2.6.1] - 2026-12-05

### Fixes

- **Skill triggers reach the agent again.** The skill index clips descriptions to 120 characters, which cut the "Use when…" trigger off 22 skills (codebase-design, diagnosing-bugs, grilling, autoship and more). Their descriptions, and the matching `/name` prompt templates, now fit whole; the rule is documented in `writing-for-agents/SKILL-MECHANICS.md`. Nothing to do. Verified by `test/prompts.test.ts`.
- **`handoff_session` defers to a repo's own handoff tool.** Its description now says to use the repo skill's tool where one exists. Nothing to do.

## [2.6.0] - 2026-12-05

### New Features

- **`/sessions`: resume a main session.** Lists this folder's sessions without the subagent ones (`<type>#<id>` children), newest first, each with a title and how long ago it was last active; enter switches to it. A session's name is its title; unnamed ones (and the stray "main" name) show their first message, with skill and handoff boilerplate trimmed to what it was about. It is `/sessions`, not `/resume`: pi handles `/resume` itself before any extension command can. Verified by `test/session-index.test.ts`, `test/resume-picker.test.ts` and smoke.

## [2.5.0] - 2026-12-05

### Improvements

- **No more "Claude rate limit warning: N% used" toasts.** The vendored claude-bridge now keeps the usage-percent warning off by default (third local patch, see `THIRD-PARTY.md`); `{"provider":{"warnings":{"rateLimit":true}}}` in `~/.pi/agent/claude-bridge.json` brings it back. The "rate limit reached" notice still shows. Verified by smoke.
- **Running indicators bounce.** A running row's three shaded icons now sweep back and forth instead of only toward the text, at the settled icon's size (a space after each, so Ghostty draws them two cells wide, not squeezed), and pi's working indicator in the editor border is three accent dots with the same bouncing shade. Verified by `test/tool-rows.test.ts`.

### Fixes

- **Status-mark lines hang straight again.** A bold head that wraps, and the detail lines under it, now start in the head text's column instead of 3 cells to its right (Pi's Markdown reopens the bold before the hanging indent, which the reply placement didn't expect). Verified by `test/tool-rows.test.ts`.

## [2.4.1] - 2026-12-05

### Fixes

- **Background agent rows stay live.** A background `Agent` launch's row no longer freezes at `0s` looking finished: while the subagent runs it pulses, counts its elapsed time up, and updates tokens, tool calls and the latest activity; when the agent ends it holds the final duration and totals. Nothing to do. Verified by `test/tool-rows.test.ts` and smoke.

## [2.4.0] - 2026-12-05

### New Features

- **`/pibbi onboard`, the first-run wizard.** It detects Claude Code's login, the providers pi holds credentials for and the set key variables (names only, never a value), recommends the first ready profile and asks once; the pick goes through `/pibbi profile`, and the question names the `settings.json` it writes. A missing or logged-out `claude` is reported with the exact command to run. "Skip, never ask again" is remembered (`--again` re-offers); a second run reports "already set" and writes nothing; `--check` prints the plan only. The report also names a duplicate pi-starship install and points at `/pibbi doctor`. Verified by `test/onboard.test.ts` and smoke. (#18)

### Improvements

- **Subagents start lighter.** A subagent's system prompt now carries only the core rules about doing the work (worktree changes, process waits, user input, smallest change), no pi docs block and no memory policy (main owns memory). Verifier, CorrectnessReviewer, Researcher and Browser also drop the skill index. Measured: Verifier 18.8k → 0.9k characters, general-purpose 22.2k → 14.7k. Nothing to do. Verified by `test/core-rules.test.ts`, `test/slim-compose.test.ts` and a smoke check of a real subagent's first request. (#58)
- **Footer packaging check names pi-starship.** The tarball smoke check now asserts `vendor/pi-starship/` ships; the footer itself shipped in 1.7.0. (#25)

## [2.3.0] - 2026-12-05

### Improvements

- **A lighter first request.** The turn-1 prompt drops from about 17k to 14.7k tokens. slim now leaves out pi's `<tools>` list (the tool schemas carry it), the "Be concise" line, and all but the paths of the `<docs>` block; drops todo's `owner`, `metadata` and `includeDeleted` parameters and its repeated `tasks[]` field descriptions; shortens the Agent description; and empties the ask-user, memory and Agent rule bullets that the core rules and memory policy already state. The same trims apply to the system update pi sends after `enable_tools`. Nothing to do. Verified by `test/slim-compose.test.ts`, smoke and a measured `pi -p` run.
- **Shorter `reasoning` argument.** The contract every row tool repeats is one line now, and slim's bash rule no longer restates it.
- **Group skills follow their group.** `workflow-authoring` and `agent-network` stay out of the skill index until `enable_tools` declares `workflow` or `remote`; the enable result names the skill's file, since the index only updates on the next prompt.
- **Skill descriptions fit the index.** code-review, tdd, perfect-docs, git-guardrails-claude-code, auto-handoff, pibbi-setup and spec-branch are rewritten to 120 characters or fewer, so slim's index cap no longer cuts their triggers.
- **Core rules match AGENTS.md wording.** The ➜ closing line is allowed, ℹ means warning, `wt` is preferred over raw `git worktree`, and the garbled tier lines are gone.

## [2.2.1] - 2026-12-04

### Fixes

- **slim's request trims work under claude-bridge.** The vendored bridge now runs pi's `before_provider_request` hook on the prompt and tools it hands Claude Code, so slim's schema trims, compact memory policy and chrome-primer drop apply there too (second local patch, see `THIRD-PARTY.md`). Nothing to do. Verified by `test/bridge-payload.test.ts` and smoke.

## [2.2.0] - 2026-12-04

### Improvements

- **`/to-spec` and `/to-tickets` open the draft in your editor before publishing.** The draft (the spec, or every ticket in one file) opens in `$VISUAL`/`$EDITOR` in a new terminal window; your edits win, then a card asks Publish / Edit again / Cancel. The final reply shows everything published in full, with links. Nothing to do. Verified by the prompt-template tests.

## [2.1.0] - 2026-12-04

### New Features

- **Clibbi's combined rule set.** Three more core rules ship, matching Clibbi's `style` plugin: `main-thread-writes`, `one-slice` and `smallest-change` (developer role). Each is skipped when a loaded context file already carries its markers. (#39)

## [2.0.0] - 2026-12-03

### Breaking Changes

- **The local Pi setup lives in Pibbi.** Extensions, agents, prompts, the theme and skills that were kept in `~/dotfiles/pi` and `~/.agents` move into this package: `extensions/` (slim, auto-continue, context-nudge, verify-gate, handoff, rewind, queued-messages, warning-box, wrap-75, slash-arg-hint, hide-thinking, last-model, remote-pi-autoconfig, chrome-defaults, anthropic-account), `agents/` (Browser, CorrectnessReviewer, Diagnoser, Explore, Researcher, SpecReviewer, Verifier), `prompts/` and `skills/productivity/` (autoship, catch, kickoff, spec-branch, auto-handoff, pibbi-setup), `themes/matte-black.json`. Personal residue stays in dotfiles (see `docs/specs/pibbi-2.0.md`).
- **Dotfiles `settings.json` declares `pibbi@2.0.0` only.** Per-file `extensions` entries and their `extensionChangelogVersions` are gone.

### New Features

- **Anthropic account indicator.** With the claude-bridge provider active, the status line shows the claude.ai account it bills, read from `.claude.json` in `CLAUDE_CONFIG_DIR` (default `~/.claude`, then `~/.claude.json`). Hidden for other providers or when no account record is readable.
- **Host config: `pibbi-host.json`.** Machine-specific behaviour (hidden skills, Chrome hosts, loose resources the host keeps on purpose, `lazyGroups`) is read from `pibbi-host.json` in the Pi agent directory, or the file `PI_PIBBI_HOST` names. A missing file means published defaults; a malformed one is reported once per session. Example: `config/pibbi-host.example.json`.
- **`/pibbi doctor` pin-drift and loose-resource checks.** Host setup merges Pibbi's defaults into `~/.pi/agent` config without clobbering the user's keys, reports exact-pin drift against `package.json`, and flags loose extension/agent files that are not listed in `allowLooseResources`.
- **`scripts/pibbi-setup`.** Wizard for LSP binary paths, jev's Requesty endpoint, provider login and keys, per-host provider entries and omarchy presence. Writes into `~/.pi/agent`, never commits, never touches auth beyond prompting. Run it with the `/pibbi-setup` prompt.
- **OpenCode Go key rotation ships with Pibbi.** `vendor/pi-opencode-go-rotation/` is lnilluv's [`@lnilluv/pi-opencode-go-rotation`](https://www.npmjs.com/package/@lnilluv/pi-opencode-go-rotation) 1.5.3 with the stall-watchdog patches the local fork carried (see [`THIRD-PARTY.md`](THIRD-PARTY.md)). On by default, toggleable in `pi config`. `/pibbi doctor` reports a second copy — the npm package or the old local path package — as a twin.
- **`context7-mcp` skill and `/context7-mcp` prompt.** Library and framework questions are answered from current Context7 docs through the bundled `context7` MCP server. Ships in `skills/engineering/`, role-gated and toggleable like the rest of the suite.
- **`jev` ships with Pibbi.** The TypeSafe Jev classifier tool, routed through Requesty, is `extensions/jev.ts` on the vendored pi-typesafe client (`vendor/pi-typesafe`). It registers only when `REQUESTY_API_KEY` is set; without it `/pibbi doctor` reports jev as disabled. The endpoint comes from `pibbi-host.json` `jev.endpoint` (default `https://router.requesty.ai`), which the wizard's new jev step writes. Role id `jev`: on for `developer`, off for `designer`. CorrectnessReviewer and SpecReviewer list `ext:jev` again.
- **Slim fixes drift through a PR; its personal lists live in `pibbi-host.json`.** From a dev checkout, `scripts/slim-sync` fixes upstream drift on a `slim-sync/*` branch and opens a PR, never committing to main; a plain install only reports. `/pibbi doctor` names a leftover agent-dir `slim.ts`. See [Request cost](README.md#request-cost-slim).

### Improvements

- **Every message in sitrep form.** The output-style rule now covers every message, progress notes included, and ➜ names only what the agent does next; anything the user must do goes through the ask-user tool.
- **Merge-write defaults.** Shipped config (`subagents.json`, `pi-vcc-config.json`, `hermes-memory-config.json`, `mcp-adapter.json`) is merged into the host's copy: keys the user set win, new keys arrive.
- **Pinned dependencies.** Absorbed packages are exact-pinned (see [`THIRD-PARTY.md`](THIRD-PARTY.md)); `pi-rtk-optimizer` is an opt-in install, not a dependency; `pi-typesafe`'s library is vendored for jev.
- **Lazy tool groups default to chrome, remote, workflow, jev and memory.** `lsp` and `dbg` are eager so the developer role keeps its LSP and DAP tools. Set `lazyGroups` in `pibbi-host.json` to change the set.
- **Filled status icons.** The ✔ ℹ ✘ ➜ marks render as filled-circle Nerd Font icons instead of outlined ones; the README's `font-codepoint-map` line carries the new codepoints.
- **Slim keeps the `reasoning` contract whole.** Parameter-description trimming no longer clips the injected `reasoning` property, so its guidance reaches the model intact.
## [1.13.1] - 2026-12-03

### Fixes

- **No colon in a sitrep mark line.** The output-style rule now says a mark line is one sentence with no colon; what would follow a colon is detail, on an indented line below. Replies were packing detail after `Thing done:` on the mark line itself.

## [1.13.0] - 2026-12-03

### Improvements

- **`/implement` and `/implement-spec` set up their own branch and resume it.** The prompt templates add Pibbi's delta on top of the vendored skills, which stay verbatim: work only from a published ticket or spec (else `/to-spec`, `/to-tickets`); a ticket gets branch `<n>-<slug>` in its own worktree, based on its spec's `spec/<n>-<slug>` branch when one exists; a spec gets `spec/<n>-<slug>` from `origin/main`; an existing branch is resumed from its `docs/wip/<branch>/RESUME.md`, never restarted; and that file is kept current at every stop and deleted in the finishing commit. This replaces the separate kickoff step.

## [1.12.0] - 2026-12-03

### New Features

- **Pasted images preview above the editor.** Each `[imgN]` the draft still holds gets a 20×6-cell thumbnail in a row above the input, its label dim underneath, so what goes out is checked before it is sent. Deleting a label drops its thumbnail and submitting clears the row. One `Image` is kept per file, so its kitty placement is replaced rather than stacked as you type. iTerm2 stacks the thumbnails (it cannot share a row), and a terminal without image support shows nothing extra.

## [1.11.0] - 2026-12-03

### Improvements

- **Context-nudge: hand off before a session degrades.** `extensions/context-nudge.ts` tracks the context size the provider last reported and shows it in the footer as `Nk/<compaction point>k` (yellow from 100k, red from 175k). Past 100k it stores one hidden note asking the agent to hand off at the next natural break; past 175k, and every further 25k, a firm one. Notes are stored in the session, never injected per request, so the prompt cache stays intact. `/marathon` turns it off for one session (and skips threshold compaction); a repo's own `/<name>-marathon` makes it stand down. Headless sessions get nothing.

## [1.10.2] - 2026-12-03

### Fixes

- **Reply status icons sit in the icon column again.** `status-icons.ts` wrote the icon plus one space, but the transcript places a status line only when the icon is followed by a space and a no-break space, so every ✔/ℹ/✘/➜ reply drew three cells right of the tool-row icons, with its text one cell off its own hanging indent. The icon now carries the no-break space, and the layout test builds its status line from `transformStatusMarks` itself, so the two cannot drift again.
- **A subagent's completion notice lines up with the rest.** Its leading ✓ takes the icon column and its two-space continuation lines collapse onto the text column, like a status reply.

## [1.10.1] - 2026-12-03

### Fixes

- **Extension messages drawn as plain text sit in the center column.** A custom message whose renderer returns a plain `Text` — a subagent's completion notice from `@tintinweb/pi-subagents` — rendered flush left at full width, because only bare `Text` children of the transcript were centered. They now go through the same icon column + center as Pi's warnings and replies; renderers that lay themselves out (Pibbi's `/diff`) are untouched.

## [1.10.0] - 2026-12-03

### Improvements

- **remote-pi is one glyph in the bar.** A third vendored pi-starship patch (P3) folds remote-pi's session, relay and peer statuses into one `remote-pi` status key and draws it as nf-md-access_point with no text, coloured by state: dim when only the local session runs, yellow while the relay waits for pairing, green when paired, cyan while a device is active. `📡 local` is gone; pin the glyph with `${extension_status.remote-pi}`.
- **Directory and branch use Material Design glyphs** (nf-md-folder, nf-md-source_branch), matching the thinking brain and the other md icons in the bar.

## [1.9.0] - 2026-12-02

### New Features

- **The ask-user card is Pibbi's.** Pi 1.7.0 gives an extension no hook into another extension's dialog, so the card that `ask_user_question` shows is now a fork Pibbi owns: `vendor/rpiv-ask-user-question/`, upstream 2.16.0's published tree with four patches recorded in [`THIRD-PARTY.md`](THIRD-PARTY.md). The card is a **band across the whole terminal** like Pi's dock — rules edge to edge, no closing border — while its text keeps the transcript's 3-cell icon column and 75-cell center, so labels start where reply text starts and the leftover columns become padding. Option numbers sit in that icon column as plain digits, accented on the live row, with `→` for the unnumbered `Next` row: the digit is what the user presses, and a Nerd Font digit-in-box glyph reads as an anonymous square in any font that has the family but not the detail. The pointer, the inline `1.` prefixes and the per-option description rows are gone, so one option is one row; the tab bar is one plain line (`Layout ✓ · Glyphs · Submit`), the footer is one dim hint, and a preview fills the band's column instead of hugging its widest line. The overlay asks for the terminal's width rather than a number captured at mount, so the band follows a resize, and a card opened over another overlay (`/btw`) collapses to one row instead of hiding — pi-tui would otherwise pop the wrong overlay and leave the question's promise unsettled. Keys, notes, collapse, custom answers and the submit tab are upstream's code, untouched. **If `npm:@juicesharp/rpiv-ask-user-question` is installed, remove it first** (`pi remove npm:@juicesharp/rpiv-ask-user-question`): Pi keeps the first registration of a tool name, so the npm card would win and Pibbi's layout would never show.
- **`/pibbi doctor` spots the older ask-user package.** The npm `@juicesharp/rpiv-ask-user-question` is now a twin alongside `tool-rows` and `pi-starship`: the report names it, says why the icon-column band never shows while it is installed, and prints the `pi remove` line — read from `settings.packages`, never at load.

### Improvements

- **The card's geometry is asserted, not eyeballed.** `test/ask-user.test.ts` pins the band's padding and text block to the same `layout()` the transcript uses at several widths, pins `frameBand()` to redraw the dialog's rule rows edge to edge at full width, pins the markers to plain digits in the 3-cell icon column, and pins the chrome the redesign kept — one row per option with the description on the live row, one plain tab line, a preview box that fills its column — so a width or a row change on either side fails the suite. The smoke run starts a real Pi and fails if `ask_user_question` is not offered from the vendored entry, or if `vendor/rpiv-ask-user-question/` misses the tarball.

## [1.8.0] - 2026-12-02

### New Features

- **Every skill has a short command.** `prompts/` — empty since 1.0.0 — now holds one template per shipped skill, so the 40 skills answer to `/<name>` as well as `/skill:<name>`: `/grill-me`, `/to-spec`, `/code-review`, `/tdd`. Each template is three lines: the skill's own `description` as the command description, and a body that points at the skill rather than copying it, so both spellings run the same instructions and the skill stays the single home of the text. Templates are resources like skills and rules — a role picks them by name (`"prompts": ["code-review"]`), `pi config` toggles each one, and `test/prompts.test.ts` fails the suite when a skill ships without its template or a template's description drifts from its skill.

## [1.7.0] - 2026-12-02

### New Features

- **Pibbi owns the footer.** The statusline Pi shows under the editor is now Pibbi's too: `pi install git:github.com/daveHylde/Pibbi` brings upstream [`@narumitw/pi-starship`](https://github.com/narumiruna/pi-starship) 0.68.1's published tree in `vendor/pi-starship/`, so a machine that installs Pibbi renders a bar with **no `pi-starship.toml` at all** — the provider as one Nerd Font glyph, the model's own registry name, the thinking level in a dim brain, context used as `percent(window)` tinted green then yellow at 60% then red at 80%, the working directory and the git branch right-aligned, and any other extension's status in between. It is vendored, not reimplemented: `dist/` ships generated, the two behaviour changes are patches recorded in [`THIRD-PARTY.md`](THIRD-PARTY.md) and re-applied by `scripts/patch-starship.mjs`, and a `pi-starship.toml` you already have is yours byte for byte — Pibbi patches only the built-in config that renders when that file is absent. **If `npm:@narumitw/pi-starship` is installed, remove it first** (`pi remove npm:@narumitw/pi-starship`): both copies call `ctx.ui.setFooter()` and register `/starship`, so the bar is whichever loaded last.
- **The model card reads the registry's name.** Learning a model's display name used to mean writing `[model.model_aliases]` into `pi-starship.toml` by hand — the `/pibbi model-names` table's whole purpose. The model module now asks the same registry the rest of Pibbi asks, so `Claude Opus 5.5` and `MiMo V2.6 Flash` render from an empty config; an explicit alias still wins, and a model with no registry name falls back to its id exactly as upstream has it. `/pibbi model-names --write` still exists for stock npm pi-starship.

### Improvements

- **`/pibbi doctor` spots a duplicate statusline.** A pi-starship installed as a package never lands in `~/.pi/agent/extensions/`, where 1.6.0's twin check looked, so the check now also reads `settings.packages` (string, pinned and `{source}` forms, skipping non-npm sources and entries with `extensions: []`) and reports the duplicate by install name — `npm:@narumitw/pi-starship` — with `pi remove …` as the remedy, alongside the footer twin (`/starship:1`, last-footer-wins) in an extensions directory.
- **The vendored tree is checked, not trusted.** `scripts/patch-starship.mjs` applies both patches by content — upstream's `dist/` chunk names are hashed, so no filename is ever matched — and `node scripts/patch-starship.mjs --check` asserts the checked-in tree is patched. `test/starship.test.ts` proves it: apply-twice is byte-stable, reverse-then-apply reproduces the shipped bytes exactly, a moved anchor throws with the file and count, and the model-card order holds against the real chunk. The unit suite is 105 cases over seven files, all still run by `npm test`.
- **The README says what the bar is:** a new "Footer" section shows the bar, the remove-the-npm-copy command, what each of the two patches does and which file is whose, and the Mono Nerd Font requirement; "Model names" is rewritten for a world where the registry — not an alias table — names the model, and `THIRD-PARTY.md` carries the source, the MIT notice, the upstream commit and the refresh recipe (`npm pack`, three gates).

## [1.6.0] - 2026-12-02

### Improvements

- **Hr. Nilson is removed.** The animated mascot widget above the editor — and the tiny monkey it put in the spinner slot — was a novelty painted in hand-placed ASCII: 196 lines of frame tables and a component whose only job was to draw an ape, with no behaviour behind it. The file, its six-case test and its manifest entry are gone, so a session is the transcript, the editor and the footer and nothing else. Nothing to do on a machine that had him: the manifest no longer lists the extension and no Pibbi setting, rule or skill named it. The unit suite is 99 cases over six files, all still run by `npm test`.
- **`/pibbi doctor` no longer calls a leftover directory a twin.** 1.5.0's twin check matched on install name alone, so a `tool-rows/` directory with only helper files left in it — the state this machine actually ended up in — was reported as a second registration that would fail Pi. A twin is now an entry Pi would load: a `.ts`/`.js`/`.mjs` file, or a directory with an `index.*`. An entry under a different name still goes unreported; Pi's own duplicate-registration error is the check that catches that one.

## [1.5.0] - 2026-12-02

### New Features

- **Pibbi owns the transcript.** `pi install git:github.com/daveHylde/Pibbi` now brings the row timeline this machine used to keep in its dotfiles: one icon-led row per tool call (`<icon> <reasoning>` with the summary right-aligned), user messages and replies framed in the same icon column, a dim `HH:MM:SS  duration` gutter and a file-name column on a wide terminal, `ctrl+o` expansion for bash command+output, write content and edit diffs, and `/diff` (also `ctrl+shift+o`) for the last turn's diffs. Every built-in tool Pibbi re-registers — `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` — carries a required `reasoning` string described to the model as the goal of the call, so the row says why the tool ran; `codemode` states its goal in a leading `// @reasoning:` line. It is a port of [`@mobrienv/pi-tidy-tools`](https://github.com/mikeyobrien/pi-tidy-tools) 0.5.4 (MIT, notice in [`THIRD-PARTY.md`](THIRD-PARTY.md)), not a vendored copy: the omp, `/tidy`, pi-fff, mode and imagegen branches are gone, and the pure half lives in `extensions/tool-rows-lib.ts` where it is unit-tested. **A second `tool-rows` cannot coexist** — Pi fails the second registration of a tool name — so delete any personal copy; `/pibbi doctor` now names the twin when one is installed, and the smoke asserts the seven tools, their `reasoning` schema and the absence of a duplicate registration.

### Improvements

- **The README says what the transcript is and what it requires:** a new "Transcript" section describes the row, the frames, `ctrl+o`, `/diff`, the Mono Nerd Font requirement and the delete-the-twin rule, and states why `extensions/tool-rows.ts` sits outside `npm run typecheck` while its pure half does not.
- **`agentDirPath` is one function:** the `PI_CODING_AGENT_DIR`-else-`~/.pi/agent` resolution that profiles, roles and model names each spelled out now lives in `extensions/settings-file.ts`, and `/pibbi doctor` uses it to find the extensions directory it checks for twins.

## [1.4.0] - 2026-12-02

### New Features

- **Named models in the statusline, on one command:** `/pibbi model-names --write` runs the derivation Pibbi already ships over every enabled model and regenerates [pi-starship](https://www.npmjs.com/package/@narumitw/pi-starship)'s `[model.model_aliases]` table in `~/.pi/agent/pi-starship.toml` — the only thing its model card reads, which is why the statusline has been showing raw ids. The write patches that one table and leaves every other line of the config byte-identical, refuses to create a `pi-starship.toml` that is not there, and never fires on its own; `--check` reports drift without writing and `--all` widens the set from the current model, the settings' default and the session's scoped models to every available chat model. Table keys are bare ids because pi-starship cannot see the provider, so a collision is ranked rather than last-wins: a `provider/id` override, then a real registry name over one that merely repeats the id, then provider order.

### Improvements

- **The README says what it does and why it is a workaround:** the model-names section documents the three flags, the merge rule and the collision ranking, and states plainly that the generated table is the interim answer, not the design — the derivation belongs beside the model registry, in pi-starship's model card, and `--write` retires when that upstream ask lands.

## [1.3.0] - 2026-12-02

### New Features

- **Claude on your own subscription, bundled:** `pi install git:github.com/daveHylde/Pibbi` now brings [`pi-claude-bridge`](https://github.com/elidickinson/pi-claude-bridge) — vendored verbatim under `vendor/pi-claude-bridge/` at upstream `bc46bc86459a00a93d9486d5d2626d64345af0c0` (v0.13.2, MIT, notices in [`THIRD-PARTY.md`](THIRD-PARTY.md)) — so `claude-bridge/claude-sonnet-4-5`, `claude-bridge/claude-opus-5-5` and the rest of the catalog appear with no second install, in the `claude-bridge` profile that already shipped. The bridge drives Claude Code as the provider, so a request spends the Claude subscription you logged in with (`claude auth login`), not a pi API key; its three runtime deps (`@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk`, `cc-session-io`) are declared in the manifest so Pi installs them with the package. No keys, no account data, no rotation machinery: Pibbi ships the transport and the docs, your Claude Code login stays yours.
- **The "billed to Extra Usage" noise is off by default:** that notice fires when a request is billed to overage with no plan window rejected, and blames Anthropic reading the system prompt as a third-party app — which is what pi always looks like through the bridge, so it is noise by construction, not a finding (upstream [#286](https://github.com/elidickinson/pi-claude-bridge/issues/286) is the same complaint from Enterprise seats). Upstream 0.13.2 has no knob for it, so Pibbi's vendored copy reads one: the notice shows only when `provider.warnings.extraUsage` is `true` in `~/.pi/agent/claude-bridge.json`, and Pibbi ships nothing there, so the default is silence. Re-enable it with that one line. The "rate limit reached — requests are now billed to Extra Usage" notice stays on: it means real money against the plan limit and belongs to the user.

### Improvements

- **One patch, recorded, and dropped when upstream grows a knob:** Pibbi's only delta inside the vendored tree is that gate — a `warnings.extraUsage` field in `vendor/pi-claude-bridge/src/config.ts` and the `&& providerSettings.warnings?.extraUsage === true` it adds to the notice at `src/index.ts`. Both files and this entry name it, the smoke fails if a refresh loses it, and the refresh procedure in `THIRD-PARTY.md` says to drop the patch the moment upstream ships the knob it proposed. No fork: the upstream repository is untouched, and Pibbi tracks a commit.
- **Docs for the login, not a setup ritual:** the README's new "Claude through the bridge" section covers the one command that matters (`claude auth login`, which is Claude Code's login and *not* pi's `/login`), picking a `claude-bridge/…` model instead of pi's own `anthropic/…` one, where the Extra Usage switch lives, and how to take the bridge out (`pi config`).
- **Smoke covers the bundle:** the package-load smoke asserts `claude-bridge` registers its models from `vendor/` inside the package with no separate install (17 today, none of them pi's `anthropic` ids), that the tarball carries the whole vendored tree (`package.json`, `LICENSE`, every source), that the vendored patch is still in place and that the rate-limit notice survived it. Registration needs no Claude Code CLI — the bridge bundles one — so those checks run in CI; a host with `claude` on PATH also proves the CLI the bridge drives answers (`claude --version`), and one without reports that live path as `SKIP` rather than failing.

## [1.2.0] - 2026-12-02

### New Features

- **Model names derived, not tabled:** `extensions/model-names.ts` exports the pure `modelDisplayName({ provider, id, name })` — no I/O, no network, and nothing derived at load. Order: an override keyed `provider/id` (so a hand-written short alias like `Opus 5.5` keeps working and cannot leak to another provider serving the same id), then the registry's own name normalized, then the id derived. The rules earn their place one at a time: parentheticals and context badges dropped, dated and build tails dropped, one separator style, version tokens merged, acronyms and brand capitals kept, everything else Title Case — so `claude-opus-5-5` → `Claude Opus 5.5`, `minimax-m3` → `MiniMax M3`, `hy4-flash` → `Hy4 Flash`, and a brand-new model is right with no edit anywhere.
- **`/pibbi model-names`** shows the name the current model would carry on a statusline, plus which overrides are in effect — the derivation working before anything renders it.

### Improvements

- **Statusline gap recorded, not hidden:** pi-starship's `[model]` module renders the raw id and reads only its own provider-blind alias table, so a statusline cannot call Pibbi's helper yet. Rather than generate that table — a hand-kept list that rots on every release and cannot let two providers disagree — the README documents the rules and the override key, and the derivation waits for the statusline to ask for a name.
- **Unit-tested at the ticket's rule table:** `npm test` has one case per rule for registry names and for derived ids, plus the provider rule (one id, two names) and the override rule (wins, and only for its provider). The smoke asserts the module adds no extension to the manifest, that mounting `/pibbi` derives nothing, and that the subcommand reports the derived name.

## [1.1.0] - 2026-12-02

### New Features

- **Copy-last:** `extensions/copy-last.ts` makes the assistant's last text reply copyable and editable without re-running anything. `/copy-last` and `ctrl+shift+y` put it on the clipboard; `/edit-last` and `ctrl+shift+e` open it in Pi's popup editor and copy what `ctrl+s` saves, cancelling copying nothing. The reply is captured on `message_end`, so a compaction or a scrolled transcript never loses it.
- **Clipboard tool per session, no configuration:** `wl-copy` on Wayland, `xclip` on X11, `pbcopy` on macOS, `clip.exe` on WSL (including WSLg, where `DISPLAY` is set but `xclip` is not installed) and `termux-clipboard-set` on Termux. Each is spawned detached, fed on stdin and unref'd — the tool has to outlive the copy to own the selection — so only its spawn is awaited, which turns a missing tool into a clear notification instead of a crash.

### Improvements

- **Unit-tested at the two seams that decide the result:** `npm test` covers what counts as the model's answer (text parts joined, thinking and tool-call parts dropped, user turns and blank output ignored) and which tool each session gets (the five cases above, plus headless), then the copy itself through a stubbed spawn — a started tool is fed and unref'd, a tool that will not start reports it, no tool spawns nothing.
- **Load smoke covers copy-last:** it checks the extension is in the manifest, that Pi loads the file alone with no warnings, that both commands and both shortcuts register with a description, and that the commands answer "No output yet." before a capture and hand the captured answer to the editor afterwards.

## [1.0.0] - 2026-12-02

### New Features

- **Gallery listing:** `package.json` carries the `pi-package` keyword and a `pi.image` preview (`assets/preview.png`) at a stable raw GitHub URL on `main`, so the package card shows Pibbi's role output and status-icon reply rather than a bare title.
- **v1.0.0:** the manifest version and this entry are the release; Pi matches a package changelog entry against `version`, shows the entries newer than the version it last saw under "Extension Updates" on the next fresh launch, and records the new version there.

### Improvements

- **README finalized for a first release:** it now opens with what Pibbi is opinionated about and what it deliberately is not, the install/update/remove commands and requirements (Pi 1.7.0 or newer, a Mono Nerd Font for the status icons, optional LSP/DAP deps that `/pibbi doctor` reports), and how to take pieces apart — `pi config`, `/pibbi role`, per-rule settings and Pi's own package filters.
- **Update path verified:** the package-load smoke declares Pibbi in a temp agent directory with edited Pibbi settings, launches Pi in a pty twice — once at the current version and once with the recorded changelog version rewound to the previous release — and asserts the second launch shows `Extension Updates` with this entry while the user's Pibbi settings and package declaration stay as written.
- **A failed language-server start names the program:** the vendored `pi-lsp` reported only "language server go is not running" when the spawn failed before the process error landed, which hid the missing `gopls` the user has to install; the message now carries the command it tried to run.

## [0.10.0] - 2026-12-02

### New Features

- **Profiles:** a `profile` setting read at startup names the model layer a session runs on — provider, model id and thinking level — and `/pibbi profile` shows the active one and switches it. `/pibbi profile <name>` applies the choice to the running session and persists `pibbi.profile` in the agent directory's `settings.json`, so the choice survives restarts. Roles pick the flow, profiles pick the model; any role runs on any profile.
- **The main session runs the profile:** `extensions/profiles.ts` resolves the choice through Pi's model registry at `session_start` and sets it with `pi.setModel()` and `pi.setThinkingLevel()`. Subagents then follow, because the shipped policy inherits the session. Every session start rests on the profile — fresh, new, reload, resume and fork — while `/model` inside a session still wins for that session: the profile is a starting point, not a lock.
- **Three thin relay defaults:** `claude-bridge` (`claude-sonnet-4-5`, thinking `high`), `opencode-go` (`glm-4.6`, `medium`) and `openai` (`gpt-5.4`, `medium`) ship as provider, model id and thinking level only — no keys, no rotation machinery, no other provider opinions. With no `pibbi.profile` set, Pi's own model and thinking level stand untouched.
- **User-defined profiles and dispatch tiers:** `pibbi.profiles.<name>` declares a provider, model, thinking level and per-tier overrides. `cheap`, `standard` and `strong` resolve through the active profile: a tier settings do not override inherits the profile's model, and a declared tier diverges only in the fields it sets. A malformed entry never breaks a run — the profile simply does not apply and a warning says why.

### Improvements

- **One settings write path:** `extensions/settings-file.ts` owns the settings shape and the write, and both `pibbi.role` and `pibbi.profile` go through it — a switch patches one key under `pibbi` and leaves Pi's settings, the user's resource filters and the other Pibbi settings exactly as written. The roles module keeps its thin wrappers, so nothing about role behaviour changed.
- **The subagent-dispatch rule states the tier default:** a tier settings do not override inherits the active profile's model, so dispatch language never names a provider; an override lives in `pibbi.profiles.<name>.tiers` when a task needs a different one.
- **Verification:** the unit suite grows to 51 tests (20 for profiles: the shipped defaults, the settings merge, tier inheritance and divergence, the settings write, the apply path and the `/pibbi profile` command); the package-load smoke adds 7 checks — a profile applied at startup carries the session's model and thinking level, `/pibbi profile` and a switch are handled without a model run, and the switch applies live while persisting the user's profile definitions.

## [0.9.0] - 2026-12-02

### New Features

- **Roles:** a `role` setting read at startup decides which of Pibbi's skills, extensions and core-rule sections a session gets, and `/pibbi role` shows the active role and switches it. `/pibbi role <name>` persists `pibbi.role` in the agent directory's `settings.json`, so the choice survives restarts.
- **`developer` is the default role:** Matt Pocock's engineering flow, the full five core rules, and the bundled LSP/DAP tools — today's behaviour, now named and switchable.
- **`designer` ships as the second preset:** status icons and the light `productivity`/`misc` skills, with the engineering and in-progress suites, three of the five rule sections, and the LSP/DAP tools off.
- **User-defined roles:** `pibbi.roles.<name>` maps a role name to a `skills`/`rules`/`extensions`/`prompts` selection, using Pi's filter idiom (positive pattern, `!pattern` excludes, `*` wildcard, `[]` selects nothing). The shipped presets are editable starting points: an entry with a preset's name merges field by field over it, so a designer can gain the engineering flow and keep its shipped rule subset, and the edit survives role switches because it lives in the user's settings.

### Improvements

- **Roles compose with Pi's native filters:** Pi loads what its `packages`/`extensions`/`skills`/`prompts` settings allow and the role narrows that set — it never resurrects a resource Pi filtered out, never touches skills outside the package, and `/pibbi role` writes only `pibbi.role`, so native filters and edited role definitions are never clobbered.
- **Role selection reaches every surface:** unselected skills leave the model's prompt skills section and an out-of-role `/skill:<name>` is answered with a note instead of expanding; a role without `lsp`/`dap` leaves their tools out of the request and the prompt; the core-rules extension skips sections the role does not select (same per-section diff as `disabled`), and the status-icon transformer renders plain marks when a role turns icons off.
- **One `/pibbi` command surface:** doctor and role share one registrar in `extensions/pibbi.ts` (`doctor.ts` keeps the probe/install engine, `roles.ts` applies and switches) — two extensions registering `pibbi` would have surfaced as `/pibbi:1` and `/pibbi:2`.
- **Verification:** the unit suite covers the role model, pattern matching, preset editing, the settings write and the extension hooks (30 tests total); the package-load smoke adds 14 role checks — the designer preset, a settings-defined role, and a live `/pibbi role` switch that persists while keeping the user's edited preset — and its doctor check now loads `extensions/pibbi.ts` and asserts both subcommands.

## [0.8.0] - 2026-12-02

### Improvements

- **Subagent model policy:** subagents inherit the main session — dispatch passes no model override, so they run on the session's provider/profile and its custom thinking level, and an opencode/GLM session never spends Anthropic quota. The `subagent-dispatch` rule now says that outright, forbids provider-tier fuzzy names (`haiku`/`sonnet`/`opus`) and literal model pins (including `model:`/`thinking:` left in a copied agent definition, since frontmatter beats the dispatch), and picks the least capable tier that fits the task — cheap, standard or strong — resolved through the active profile.
- **Agent overrides cannot ship in a package:** Pi's manifest carries extensions, skills, prompts and themes only, and agent definitions load from `.pi/agents/` (project) or `~/.pi/agent/agents/` (global) — there is no package `agents` resource. The policy therefore lands as the shipped rule plus README guidance, and the README tells anyone ejecting an agent to drop its `model:`/`thinking:` pins so it inherits. Recorded with ticket #7 as the documented fallback.

## [0.7.0] - 2026-12-02

### Improvements

- **Ask-user icon column recorded as an upstream gap:** ticket #9 wanted the ask-user card's option numbers in the same icon column as the status marks, shipped only if an extension can do it. It cannot: the card belongs to the extension that provides the tool (`@juicesharp/rpiv-ask-user-question` mounts it through `ctx.ui.custom()` with its own components), `registerToolRenderer` draws transcript tool rows only, `ui_prompt_start`/`ui_prompt_end` are notification-only, themes carry colours but no glyphs, and duplicate tool registration keeps the first extension's tool — so taking the card over is a fork, not a tweak. [earendil-works/pi#12778](https://github.com/earendil-works/pi/issues/12778) asks for the smallest hook that would unblock it (a dialog renderer symmetric to `registerToolRenderer`, or row-prefix theme tokens, or a core questionnaire component); the README documents the gap until it lands.
- **Smoke harness keeps a shell on the stripped PATH:** the missing-deps run died with exit 127 before any assertion, because Pi spawns `env bash` at startup and that PATH held only a `node` symlink. It now symlinks bash too — only the language servers and debug adapters are meant to be missing there.

## [0.6.0] - 2026-12-02

### New Features

- **`/pibbi doctor`:** `extensions/doctor.ts` probes `dlv`, `gopls`, `debugpy`, `lldb-dap` and `bash-language-server` — the deps the bundled LSP/DAP profiles run on — and reports found/missing with a path for each. The probe is a pure function of the environment: PATH resolution plus one Python import for `debugpy`, which has no executable of its own.
- **Consent-gated installs:** the report names every command the doctor would run and asks once. Only a yes runs them, through the first package manager the probe finds on PATH (`go`, `npm`, `python3 -m pip`, `brew`, `apt-get`, `dnf`, `pacman`, `zypper`, `apk`), with `sudo` prepended for a root-requiring manager only when it is on PATH. A declined answer, a UI-less mode or a dep no detected manager covers installs nothing and reports the commands instead. The probe runs again afterwards, so a rerun reports the deps found — and a dep installed outside PATH says so rather than claiming success.
- **README:** documents the five deps, their install commands and the consent rule.

### Improvements

- **Unit-tested at the agreed seam:** `npm test` runs the probe against stubbed PATH directories — found/missing/path, the executable bit, `debugpy`'s interpreter-plus-module rule, package-manager and `sudo` selection — plus the consent gate: a declined or UI-less run never calls the installer, a confirmed one runs exactly the planned commands and re-probes.
- **Load smoke covers doctor:** it checks the extension is in the manifest, that Pi loads the file alone with no warnings, that `/pibbi` registers with its `doctor` subcommand, and that the probe resolves a dep on a stubbed PATH without running an installer.

## [0.5.0] - 2026-12-02

### New Features

- **Status icons:** `extensions/status-icons.ts` renders the output-style status marks as outlined-circle Nerd Font icons in green/yellow/red/blue — ✔ done, ℹ be aware, ✘ not done, ➜ next action. A display-only Markdown transformer swaps them on assistant replies, so the session and the model context keep the plain Unicode marks and non-Pi clients still read normally. Models cannot emit private-use glyphs, which is why the swap happens at render time.
- **Portable by default:** the only requirement is a Nerd Font, documented in the README. No terminal configuration ships — a terminal that draws the icons two cells wide (Ghostty's `font-codepoint-map`) stays a user-side tweak, and each icon is followed by a plain space so, with a Mono Nerd Font, the replacement keeps the original cell width.

### Improvements

- **Load smoke asserts the extension registers:** it checks the extension is in the package manifest, calls the factory, and asserts the registered transformer runs on assistant replies only and maps each mark to its colored icon — leaving a mark inside a sentence, other Markdown and Nerd-Font-free text untouched.

## [0.4.0] - 2026-12-02

### New Features

- **Bundled LSP and DAP:** `pi-lsp` and `pi-dap` now ship inside Pibbi. Both live in `vendor/`, load through the root manifest, and are published in the tarball, so `pi install git:github.com/daveHylde/Pibbi` alone gives you the six `lsp_*` tools with diagnostics after every edit/write, the ten `dbg_*` debugging tools, `/lsp` and `/dbg`. Both run on their documented defaults — typescript/rust/lua/go/python/bash for LSP, dlv/debugpy/lldb-dap for DAP — with `~/.pi/agent/pi-lsp.json` and `pi-dap.json` merging over them.
- **Host packages stay peers:** `@earendil-works/pi-coding-agent` and `typebox` are declared in `peerDependencies` and not bundled, so both packages share Pi's module root instead of loading a second copy of its classes and registries.

### Improvements

- **Load smoke covers both bundles:** the smoke asserts `/lsp` and `/dbg` register from `vendor/` inside the package and that all 16 bundled tools reach the model, then drives one tool per bundle on a PATH with no `gopls`/`lldb-dap` and asserts each answers with the clear error naming the missing program and that Pi survives it. It also runs `npm pack --dry-run` and asserts the tarball carries every packaged file, both bundles included — the publisher-side half of "one install".

## [0.3.0] - 2026-12-02

### New Features

- **Vendored skills:** Matt Pocock's entire maintained skills suite now ships inside Pibbi — `engineering/` (20), `productivity/` (7), `misc/` (4) and `in-progress/` (9), 40 skills in total, vendored verbatim from [`mattpocock/skills`](https://github.com/mattpocock/skills) at commit `fe3b143d813e0d9f0b22531e4e4c5f239745d643` (upstream v1.3.2, 2026-11-30). His flow — grill → to-spec → to-tickets → implement → code-review → retro — works out of the box on a fresh install, as `/skill:<name>` and, for model-invocable skills, straight from the model's prompt.
- **Upstream `deprecated/` excluded:** dead workflows are not shipped, so the model never picks one up.
- **Attribution:** [`THIRD-PARTY.md`](THIRD-PARTY.md) records the upstream repo, commit, scope and refresh steps; upstream's MIT license ships verbatim at `skills/LICENSE`.

### Improvements

- **Load smoke asserts skills:** the smoke now asks pi for its discoverable commands and checks that every vendored skill is registered and resolves inside the package's `skills/` dir, that the six flow skills are all present, that nothing comes from `deprecated/`, and that model-invocable skills reach the system prompt.

## [0.2.0] - 2026-12-02

### New Features

- **Core rules:** `extensions/core-rules.ts` appends Pibbi's five curated rule sections to the system prompt every run — worktree-only repo changes, wait-only-on-own-PIDs, ask-user for all user input, sitrep output style, and no model override on subagent dispatch. Sections are mutated through `before_agent_start`, so Pi patches only what changed and the prompt cache survives.
- **Per-rule config:** `pibbi.coreRules` in Pi settings disables individual sections (`disabled`), all of them (`enabled`), or the overlap check (`dedup`). By default a section is skipped when your own `AGENTS.md` already carries its rule, so Pibbi never duplicates your wording.
- **README:** documents exactly which five rules ship and how to switch each one off.

### Improvements

- **Load smoke asserts behaviour:** the smoke now runs pi against a local stub provider (no model, no network) and checks that every rule section reaches the built system prompt, that a disabled section drops while the rest survive, and that an overlapping `AGENTS.md` leaves exactly one copy of the rule.

## [0.1.0] - 2026-12-02

### New Features

- **Package skeleton:** Pibbi installs as a native Pi package (`pi install git:github.com/daveHylde/Pibbi`) with conventional resource directories (`extensions/`, `skills/`, `prompts/`, `themes/`) and no resources yet.
- **Load smoke CI:** CI runs a package-load smoke on every push — once against the pinned upstream pi release and once against the latest — so an upstream release that breaks the manifest is caught immediately.
