### Added

- **A job known to be light can ask for a smaller size (#714).** `heavy --max <size> CMD` caps the size the earlier runs give, and `heavy` says both sizes; the job is held to the cores of the size it got. A job is not held to its size's memory, so too low a maximum can overfill the machine. `heavy` itself comes from dotfiles, which has to be updated first. The throwaway Gitea of the tests now asks for at most S. Verified by `test/heavy-size.test.ts` and `test/gitea-helper.test.ts`.
