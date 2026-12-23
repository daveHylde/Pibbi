# Resume: spec 640, heavy job sizes

- Spec: https://github.com/daveHylde/Pibbi/issues/640 (owner `spec640-owner`, reports to herr-nilsson-pibbi)
- Worktree: /home/david/repos/Pibbi.spec-640-heavy-job-sizes, branch `spec/640-heavy-job-sizes`
- `heavy` and its tests are in ~/dotfiles (`bin/.local/bin/heavy`, `tests/heavy/`), pushed straight to `main`
- ADR of this spec is 0003 (0002 belongs to #588)
- Next: merge #642, #643, #644 (contract /tmp/640-contract.md; branches 642-…, 643-…; dotfiles clones /tmp/dotfiles-<ticket>, not pushed); then #645; #646 needs #549

## State

- Done: #641 (live in the dotfiles)
- In progress: #642
- In progress: #643
- In progress: #644
- Not started: #645
- Not started: #646

## Open decisions

Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
