### Changed

- **Shipping and spec instructions run the full check once, last (#619, spec #614).** The core rule asks for the tests of the piece while working. `/shippediduda` brings the default branch in before the gate, opens or readies a PR only for the state the gate passed, and merges again afterwards only on a conflict or when the default branch touched the branch's own files. A ticket under `/implement-spec` and `spec-branch` runs its tests and the targeted check; the full check runs on the integration branch. Verified by `test/prompts.test.ts` and `test/core-rules.test.ts`.
