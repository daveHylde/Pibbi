# RESUME — retro-2026-12-20

- Brief (lille-gubben-jobbi, from David): the Pibbi retro set ships as ONE PR from this branch. Session spec326-owner; report via ~/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send lille-gubben-jobbi 'from spec326-owner: …'; never ask the user.
- Worktree: ~/repos/Pibbi.retro-2026-12-20. PR: see `gh pr list --head retro-2026-12-20` (draft).
- Order (one ticket subagent at a time, each ticket its own commit, capacity.sh --ticket before each): #326 #320 | High #316 #322 #317 #304 #267 #299 #296, then #302 #305 #306 #297 #298 (share code where they overlap) | Medium #318 #321 #313 #324 #325 #303 #266 #281 #309 #310 | Low #307 #308 #311 #312. Not #300 #301.
- Per ticket: verify_gate on the branch (reviewers time out on big diffs; split review by ticket, never the PR); tick PR checklist; mail 'retro pibbi n/28 in (#<t>)'.
- End: final verify_gate on whole PR, threads resolved, delete this RESUME, gh pr ready, mail 'ready #<PR>'.
- After merge (decided A, lille-gubben reminds): cp ~/.pi/agent/settings.json{,.bak-326}; set pibbi.profile="bridge", profiles.bridge = {provider claude-bridge, model claude-opus-5-5, tiers {cheap {model claude-haiku-5-5}, standard {model claude-sonnet-5-5}}}; jq .; mail diff with 'cleaned'. Restart no sessions. Then wt remove -D retro worktree, and spec/326 worktree + 326-model-tiers.
- Done: #326 (squashed from spec/326-everything-runs-on-opus; its PR #329 closed).
- #320 design (from spec320-owner WIP, spec/320-orchestrator-mail-ping-pong@34b6500, design only): herr-nilsson writes standing orders (rules, pause) to `<agent dir>/herr-nilsson/<owner_repo>.orders.md`; capacity.sh holds on a pause line (--ticket included); drive-check.sh wakes on orders change (fingerprint); lille-gubben reads orders each Drive pass, batches mail up; herr-nilsson batches decided: into one mail. Left: red tests (capacity.test.ts pause with/without --ticket via CAPACITY_ORDERS; drive-check.test.ts orders change; prompts.test.ts wording), capacity.sh, drive-check.sh, lille-gubben/herr-nilsson SKILL.md, README, CHANGELOG.
- Next: #320.
- Note: brief says n/30 but lists 28 tickets; using 28 (told lille-gubben).
