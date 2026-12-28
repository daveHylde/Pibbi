### Fixed

- **`/shippediduda` no longer stops at a review bot that skips drafts (#788).** PRs open as drafts, so a bot that reviews only ready PRs never came and the run ended as blocked. The session now marks the PR ready first, waits for that review, handles its findings and only then merges. `green` leaves the draft and says the review is still to come. Verified by reading: this is skill text.
