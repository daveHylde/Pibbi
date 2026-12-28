### Added

- **The waiting line uses the order already read (#584).** `slots.ts order --cached` answers from the stored work when it is under 6 minutes old, and reads GitHub and stores it otherwise; marks and locks are still read fresh. The waiting line reads a repo again after 6 minutes instead of 4.
- **The work order reads Priority from the project board too (#475, #472, spec #408).** In a user-owned repo the Priority is a field of the project board. The issue field counts first, else the Priority field of the issue's item on the board (another repo's item on that repo's own board).
- **The wizard skill and `/implement-spec` use wizard mode; the script template is gone (#371, spec #365).** The `wizard` skill now covers when to start a wizard with `wizard_start`, the plan and step rules, secrets and the rules only the prompts hold; `template.sh` is deleted. `/implement-spec` runs user steps and the verify round as wizards instead of running a script in a pane. A refresh of Matt Pocock's snapshot keeps the patched files (`THIRD-PARTY.md`).

### Fixed

- **A spec PR's body shows which tickets are merged (#496).** `/implement-spec` ticks each ticket in the spec PR's body at its merge.
- **A command typed while pi is busy no longer lands in your input field (#461).** `/wizard` messages and bare `/name` skill commands typed while pi is busy wait until it is idle instead of going into pi's queue, which an interrupt or the dequeue key puts in the input field, so they are no longer there to edit or cancel.
- **Diff coverage now judges Go and vendor patches.** The check judged only `extensions/` and `scripts/`, so untested guards in Go and a vendored catch path reached review (about 11 gate runs). `npm run check:diff` now also runs `go test -coverprofile` in `tmp-clean/` when Go is installed (without Go, Go lines are not judged), and `scripts/diff-coverage.ts` judges added `.go` lines from it and added lines in a top-level `vendor/` file the tests load (a vendor file no test loads is skipped). Branch-level `??` arms stay a coding-standards item.
- **Wizards no longer ask you to read a dashboard.** A wizard queries Grafana and other observability APIs itself.

### Breaking

- **An implementation session owns its spec PR, verify round and wizards.** It runs `ready-gate.sh` on its PR itself (queued; not-ready → fix; verify → its verify round), fixes and gates again after a pull, and after the merge removes its worktrees. Its local env runs in panes split off its own tab, never tabs of their own, and it runs its verify and user-step wizards in its own session. Part of #333.

### Changes

- **CI waits no longer spend model turns polling.** Sessions waited on CI with check-in rounds of agent turns. `ci-watch.sh` now waits for a PR's checks in one detached job (head's run first, `gh pr checks --watch`, the "no checks reported" retries), and the session checks in with `ci-watch.sh --wait <pr>`, calls of at most 5 minutes that print the result once it is in. `/shippediduda` 8.1, `spec-branch` § 4 and `/implement-spec` use it. Closes #319.
- **Subagents run on the least capable tier that fits.** The `subagent-dispatch` rule said to dispatch with no model override, so every subagent inherited the session's model and nearly all work ran on the largest one, routine work included (#326). Now it names the tiers: cheap for routine and mechanical work, standard for tickets, strong for design, hard bugs and review. When the active profile declares tiers, the rule lists each with its `provider/model` (and thinking), and a dispatch on that tier passes it as `model`; an undeclared tier still passes no override and inherits the session. A session started with an explicit `--model` now keeps it: the profile no longer replaces it on session start (`/pibbi profile <name>` still applies). A subagent keeps its tier model too: the profile now applies only on the process's first startup (then on every new session, reload, resume and fork), not on each subagent's. **What to do:** set a profile with `tiers` in settings, e.g. `"pibbi": { "profile": "work", "profiles": { "work": { "provider": "<provider>", "model": "<large model>", "tiers": { "cheap": { "model": "<small model>" }, "standard": { "model": "<mid model>" } } } } }`; with no tiers declared nothing changes.
- **`/implement-spec` holds each spec to one review.** The one review is `verify_gate`, with no review subagent per ticket or per fix. Closes #292.
- **The verify brief survives a reboot.** It lives under `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/verify-briefs/`, not in `/tmp`, so a reboot between writing it and verifying no longer loses it.
- **`/implement` settles a narrowed proposal before the first test (#231).** When it builds less than the ticket proposes, or picks one of its options, it asks whoever dispatched it and waits, instead of only telling them.

### Fixes

- **A wizard's leftover cleanup is a step of its own (#290).** Cleanup a step leaves (shredding a key backup, revoking a temporary token) is a wizard step that does it and checks it is gone.
