# Spec #759: a runaway command is stopped by itself

- Spec: https://github.com/daveHylde/Pibbi/issues/759 (approved by David 25 Dec 13:09)
- Worktree: /home/david/repos/Pibbi.spec-759-runaway-command-caps; dotfiles part: branch `wip/pibbi-759` in ~/dotfiles.wip-pibbi-759, landed on dotfiles main at the end
- Notes for implementers: /home/david/.pi/agent/herr-nilsson/spec-759-notes/design.md
- Last local check: typecheck and the 143 tests of the cap, bang-panel, verify-gate, wizard-step and tool-rows files, on the #762 merge
- Next step: waiting for the verify_gate turn (q731898, asked 25 Dec 14:2x; the mail from herr-nilsson-pibbi ends it), then verify_gate, then the finishing commit removes this folder. #775 merges without conflict with #776 and #777
- Pause (David, 25 Dec, standing orders): delete no branch or worktree, close no PR or issue. Ticket branches stay
- Open decisions: when dotfiles `heavy` goes live (ask herr-nilsson)

## State

- Done: #760
- Done: #761
- Done: #762
- Done: #763 (on dotfiles wip/pibbi-759, not live)
- Done: #764 (heavy on dotfiles wip/pibbi-759, not live)
